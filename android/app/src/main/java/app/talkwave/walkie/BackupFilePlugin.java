package app.talkwave.walkie;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

/** Keeps Documents/Talkwave/talkwave-backup.json up to date so a fresh install can restore channels. */
@CapacitorPlugin(name = "BackupFile")
public class BackupFilePlugin extends Plugin {
    private static final String FOLDER = "Talkwave";
    private static final String NAME = "talkwave-backup.json";
    private static final String PREFS = "talkwave_backup";

    @PluginMethod
    public void save(PluginCall call) {
        String data = call.getString("data");
        if (data == null) { call.reject("Nothing to save."); return; }
        byte[] bytes = data.getBytes(StandardCharsets.UTF_8);
        try {
            String where = Build.VERSION.SDK_INT >= 29 ? saveMediaStore(bytes) : saveLegacy(bytes);
            JSObject result = new JSObject();
            result.put("path", where);
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Couldn't save the backup file: " + error.getMessage());
        }
    }

    /**
     * "Save backup file": the user picks the file in Android's own save screen (and may replace an old
     * talkwave-backup.json, which an app can't overwrite on its own after a reinstall). Automatic backups
     * then keep writing to that same file.
     */
    @PluginMethod
    public void saveAs(PluginCall call) {
        if (call.getString("data") == null) { call.reject("Nothing to save."); return; }
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("application/json");
        intent.putExtra(Intent.EXTRA_TITLE, NAME);
        if (Build.VERSION.SDK_INT >= 26) {
            // Start in Documents/Talkwave (or next to the file picked last time).
            String saved = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("uri", null);
            Uri start = saved != null && saved.startsWith("content://com.android.externalstorage.documents/")
                ? Uri.parse(saved)
                : Uri.parse("content://com.android.externalstorage.documents/document/primary%3ADocuments%2F" + FOLDER);
            intent.putExtra(android.provider.DocumentsContract.EXTRA_INITIAL_URI, start);
        }
        startActivityForResult(call, intent, "saveAsResult");
    }

    @ActivityCallback
    private void saveAsResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result.getData();
        Uri uri = data == null ? null : data.getData();
        if (result.getResultCode() != android.app.Activity.RESULT_OK || uri == null) { call.reject("Cancelled"); return; }
        Context context = getContext();
        ContentResolver resolver = context.getContentResolver();
        try {
            try { resolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION); } catch (Exception ignored) { }
            try (OutputStream out = resolver.openOutputStream(uri, "wt")) {
                if (out == null) throw new IllegalStateException("storage unavailable");
                out.write(call.getString("data").getBytes(StandardCharsets.UTF_8));
            }
            String name = NAME;
            try (android.database.Cursor c = resolver.query(uri, new String[] { android.provider.OpenableColumns.DISPLAY_NAME }, null, null, null)) {
                if (c != null && c.moveToFirst()) name = c.getString(0);
            }
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("uri", uri.toString()).putString("name", name).apply();
            JSObject out = new JSObject();
            out.put("path", name);
            call.resolve(out);
        } catch (Exception error) {
            call.reject("Couldn't save the backup file: " + error.getMessage());
        }
    }

    private String saveMediaStore(byte[] bytes) throws Exception {
        Context context = getContext();
        ContentResolver resolver = context.getContentResolver();
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String saved = prefs.getString("uri", null);
        if (saved != null) {
            // Overwrite the file this install created earlier.
            try (OutputStream out = resolver.openOutputStream(Uri.parse(saved), "wt")) {
                if (out != null) { out.write(bytes); return prefs.getString("name", NAME); }
            } catch (Exception ignored) { /* deleted by the user: create a new one */ }
        }
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, NAME);
        values.put(MediaStore.MediaColumns.MIME_TYPE, "application/json");
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOCUMENTS + "/" + FOLDER);
        Uri uri = resolver.insert(MediaStore.Files.getContentUri("external"), values);
        if (uri == null) throw new IllegalStateException("storage unavailable");
        try (OutputStream out = resolver.openOutputStream(uri, "wt")) {
            if (out == null) throw new IllegalStateException("storage unavailable");
            out.write(bytes);
        }
        // A file left by an earlier install can't be replaced, so Android may name this one "talkwave-backup (1).json".
        String name = NAME;
        try (android.database.Cursor c = resolver.query(uri, new String[] { MediaStore.MediaColumns.DISPLAY_NAME }, null, null, null)) {
            if (c != null && c.moveToFirst()) name = c.getString(0);
        }
        prefs.edit().putString("uri", uri.toString()).putString("name", name).apply();
        return "Documents/" + FOLDER + "/" + name;
    }

    @SuppressWarnings("deprecation")
    private String saveLegacy(byte[] bytes) throws Exception {
        File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOCUMENTS), FOLDER);
        if (!dir.exists() && !dir.mkdirs()) throw new IllegalStateException("can't create folder");
        try (FileOutputStream out = new FileOutputStream(new File(dir, NAME))) { out.write(bytes); }
        return "Documents/" + FOLDER + "/" + NAME;
    }
}
