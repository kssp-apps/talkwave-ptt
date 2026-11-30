package app.talkwave.walkie;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.SystemClock;
import android.view.View;
import android.widget.RemoteViews;

/**
 * Home and lock screen widget: the radio display (channel, status, people online) and a talk key.
 * Widgets can't detect press-and-hold, so the key is tap to talk / tap to stop (the same action as
 * Talk on the "Radio on" notification). With the radio off, the key opens the app.
 */
public class TalkwaveWidget extends AppWidgetProvider {
    private static final String PREFS = "talkwave_widget";

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        render(context, manager, ids);
    }

    /** Settings, Widget: 0 (no frame) to 100 (solid). */
    static int opacity(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getInt("opacity", 100);
    }

    static void setOpacity(Context context, int value) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putInt("opacity", Math.max(0, Math.min(100, value))).apply();
        refresh(context);
    }

    /** Called by the app whenever what the widget shows changes. */
    static void save(Context context, String mode, String ch, String main, String name, String count, long txStart, boolean multi) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .putString("mode", mode).putString("ch", ch).putString("main", main)
                .putString("name", name).putString("count", count).putBoolean("multi", multi).putLong("txStart", txStart).apply();
        refresh(context);
    }

    /** Signed in and set up: the widget may switch the radio on by itself. */
    static void setReady(Context context, boolean ready) {
        SharedPreferences p = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        if (p.getBoolean("ready", false) == ready) return;
        p.edit().putBoolean("ready", ready).apply();
        refresh(context);
    }

    static void starting(Context context) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("mode", "wait").putString("main", "STARTING").apply();
    }

    /** The radio was switched off (app or notification). */
    static void radioOff(Context context) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("mode", "off").apply();
        refresh(context);
    }

    static void refresh(Context context) {
        Context app = context.getApplicationContext();
        AppWidgetManager manager = AppWidgetManager.getInstance(app);
        int[] ids = manager.getAppWidgetIds(new ComponentName(app, TalkwaveWidget.class));
        if (ids.length > 0) render(app, manager, ids);
    }

    private static void render(Context context, AppWidgetManager manager, int[] ids) {
        SharedPreferences p = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        // Live only while the radio service AND the app that runs the radio are both up.
        boolean live = TalkwaveService.active && MainActivity.instance != null;
        String mode = live ? p.getString("mode", "idle") : "off";
        int immutable = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0;
        PendingIntent open = PendingIntent.getActivity(context, 20,
                new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), immutable);
        PendingIntent talk = PendingIntent.getService(context, 21,
                new Intent(context, TalkwaveService.class).setAction(TalkwaveService.ACTION_TALK), immutable);

        // Power on never shows the app: the service wakes it if it is still in memory, otherwise it starts and goes
        // straight to the back. Signed out: open the app, because sign-in has to be done there.
        PendingIntent powerOn;
        if (!p.getBoolean("ready", false)) powerOn = open;
        else if (MainActivity.instance == null) powerOn = PendingIntent.getActivity(context, 22, MainActivity.quietStart(context), immutable | PendingIntent.FLAG_UPDATE_CURRENT);
        else {
            Intent wake = new Intent(context, TalkwaveService.class).setAction(TalkwaveService.ACTION_POWER_ON);
            powerOn = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O ? PendingIntent.getForegroundService(context, 26, wake, immutable) : PendingIntent.getService(context, 26, wake, immutable);
        }
        PendingIntent powerOff = PendingIntent.getService(context, 23,
                new Intent(context, TalkwaveService.class).setAction(TalkwaveService.ACTION_STOP), immutable);

        boolean mic = Build.VERSION.SDK_INT < Build.VERSION_CODES.M
                || context.checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) == android.content.pm.PackageManager.PERMISSION_GRANTED;
        RemoteViews v = new RemoteViews(context.getPackageName(), R.layout.widget_radio);
        // Power key (left): green while the radio is on (tap to turn off), grey while off (tap to open and turn on).
        boolean on = !"off".equals(mode);
        v.setImageViewResource(R.id.w_power_bg, on ? R.drawable.widget_key_power_on : R.drawable.widget_key_off);
        v.setInt(R.id.w_power_icon, "setColorFilter", on ? 0xFF3DDC6A : 0xFF9AA0A6);
        v.setContentDescription(R.id.w_power, on ? "Turn radio off" : "Turn radio on");
        v.setOnClickPendingIntent(R.id.w_power, on ? powerOff : powerOn);
        v.setOnClickPendingIntent(R.id.w_lcd, open);
        v.setTextViewText(R.id.w_ch, p.getString("ch", "CH --"));
        v.setTextViewText(R.id.w_name, p.getString("name", "TALKWAVE-PTT"));
        // Radio off: the screen goes dark, like a set that is switched off.
        v.setImageViewResource(R.id.w_lcd_bg, on ? R.drawable.widget_lcd : R.drawable.widget_lcd_off);
        int ink = on ? 0xFF1F2A12 : 0xFF9AA19D;
        for (int id : new int[] { R.id.w_ch, R.id.w_name, R.id.w_main, R.id.w_count, R.id.w_timer }) v.setTextColor(id, ink);
        // Channel keys: live only while the radio is on, idle or receiving, and there is another channel to go to.
        boolean step = on && !"tx".equals(mode) && p.getBoolean("multi", false);
        int[] keys = { R.id.w_prev, R.id.w_next };
        String[] actions = { TalkwaveService.ACTION_PREV, TalkwaveService.ACTION_NEXT };
        for (int i = 0; i < 2; i++) {
            v.setTextColor(keys[i], step ? 0xFF1F2A12 : on ? 0x331F2A12 : 0x337C8480);
            v.setOnClickPendingIntent(keys[i], step ? PendingIntent.getService(context, 24 + i,
                    new Intent(context, TalkwaveService.class).setAction(actions[i]), immutable) : open);
        }
        v.setTextViewText(R.id.w_count, "off".equals(mode) ? "" : p.getString("count", ""));
        v.setViewVisibility(R.id.w_timer, View.GONE);

        switch (mode) {
            case "tx": {
                v.setTextViewText(R.id.w_main, "TX");
                long started = p.getLong("txStart", System.currentTimeMillis());
                v.setChronometer(R.id.w_timer, SystemClock.elapsedRealtime() - Math.max(0, System.currentTimeMillis() - started), null, true);
                v.setViewVisibility(R.id.w_timer, View.VISIBLE);
                key(v, R.drawable.widget_key_tx, R.drawable.ic_w_stop, "STOP", 0xFFFFFFFF);
                v.setOnClickPendingIntent(R.id.w_key, talk);
                break;
            }
            case "busy":
                v.setTextViewText(R.id.w_main, p.getString("main", "BUSY"));
                key(v, R.drawable.widget_key_busy, R.drawable.ic_w_speaker, "BUSY", 0xFF9AA0A6);
                v.setOnClickPendingIntent(R.id.w_key, open);
                break;
            case "opening":
                v.setTextViewText(R.id.w_main, p.getString("main", "OPENING MIC"));
                key(v, R.drawable.widget_key_busy, R.drawable.ic_w_stop, "STOP", 0xFF9AA0A6);
                v.setOnClickPendingIntent(R.id.w_key, talk);
                break;
            case "wait": // not connected, locked, muted or listen-only: talking isn't possible, the display says why
                v.setTextViewText(R.id.w_main, p.getString("main", "LINKING"));
                key(v, R.drawable.widget_key_off, R.drawable.ic_w_mic, "TALK", 0xFF8A9196);
                v.setOnClickPendingIntent(R.id.w_key, open);
                break;
            case "idle":
                v.setTextViewText(R.id.w_main, p.getString("main", "READY"));
                key(v, R.drawable.widget_key_talk, R.drawable.ic_w_mic, "TALK", 0xFF1B1D1B);
                // Without the microphone permission a press must open the app: Android can only ask for it there.
                v.setOnClickPendingIntent(R.id.w_key, mic ? talk : open);
                break;
            default:
                v.setTextViewText(R.id.w_main, "RADIO OFF");
                key(v, R.drawable.widget_key_off, R.drawable.ic_w_mic, "TALK", 0xFF6F757A); // dimmed: opens the app
                v.setOnClickPendingIntent(R.id.w_key, open);
        }
        // Opacity: the frame fades all the way; screen and keys only to 65 %, so the text stays readable on any wallpaper.
        int opacity = opacity(context);
        v.setInt(R.id.w_bg, "setImageAlpha", 255 * opacity / 100);
        int panel = 255 * (65 + 35 * opacity / 100) / 100;
        for (int id : new int[] { R.id.w_power_bg, R.id.w_lcd_bg, R.id.w_key_bg }) v.setInt(id, "setImageAlpha", panel);
        for (int id : ids) {
            manager.updateAppWidget(id, v);
        }
    }

    private static void key(RemoteViews v, int background, int icon, String label, int color) {
        v.setImageViewResource(R.id.w_key_bg, background);
        v.setImageViewResource(R.id.w_icon, icon);
        v.setInt(R.id.w_icon, "setColorFilter", color);
        v.setTextViewText(R.id.w_label, label);
        v.setTextColor(R.id.w_label, color);
    }
}
