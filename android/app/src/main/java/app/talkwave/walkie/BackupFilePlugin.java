package app.talkwave.walkie;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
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

    private String saveMediaStore(byte[] bytes) throws Exception {
        Context context = getContext();
        ContentResolver resolver = context.getContentResolver();
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String saved = prefs.getString("uri", null);
        if (saved != null) {
            // Overwrite the file this install created earlier.
            try (OutputStream out = resolver.openOutputStream(Uri.parse(saved), "wt")) {
                if (out != null) { out.write(bytes); return "Documents/" + FOLDER + "/" + prefs.getString("name", NAME); }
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
