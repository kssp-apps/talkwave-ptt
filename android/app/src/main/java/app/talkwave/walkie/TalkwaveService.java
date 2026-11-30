package app.talkwave.walkie;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

// Keeps Talkwave-PTT running while the radio is switched ON: the app keeps listening to the channel
// with the screen off or another app open. Shows an ongoing notification with a "Turn off" action.
public class TalkwaveService extends Service {
    static final String ACTION_START = "app.talkwave.walkie.START";
    static final String ACTION_STOP = "app.talkwave.walkie.STOP";
    static final String ACTION_TALK = "app.talkwave.walkie.TALK";
    /** Power key on the widget: switch the radio on without opening the app. */
    static final String ACTION_POWER_ON = "app.talkwave.walkie.POWER_ON";
    private static final android.os.Handler main = new android.os.Handler(android.os.Looper.getMainLooper());
    static final String ACTION_PREV = "app.talkwave.walkie.PREV";
    static final String ACTION_NEXT = "app.talkwave.walkie.NEXT";
    private static final String SOS_CHANNEL_ID = "talkwave_sos";
    /** True while the app is transmitting, so the notification shows "Stop talking". */
    static volatile boolean talking = false;
    private static volatile String lastChannel = "your channel";
    static final String EXTRA_CHANNEL = "channel";
    private static final String CHANNEL_ID = "talkwave_on";
    private static final int NOTIFICATION_ID = 7;

    /** True while the radio is on, so the activity keeps the WebView running in the background. */
    static volatile boolean active = false;
    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;

    /** Set when Android refused to start the service from the background; started on next resume. */
    static volatile String pendingChannel = null;

    static boolean start(Context context, String channel) {
        Intent intent = new Intent(context, TalkwaveService.class).setAction(ACTION_START).putExtra(EXTRA_CHANNEL, channel);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(intent);
            else context.startService(intent);
            pendingChannel = null;
            return true;
        } catch (IllegalStateException | SecurityException refused) {
            // Android 12+ does not allow starting a foreground service while the app is in the
            // background (for example turning the radio on with the screen off). Start it as soon
            // as the app is opened again instead of crashing.
            pendingChannel = channel;
            return false;
        }
    }

    static void stop(Context context) {
        pendingChannel = null;
        context.stopService(new Intent(context, TalkwaveService.class));
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) {
            // Android restarted this service on its own after the app's process was killed. The radio
            // itself (the app) isn't running, so don't pretend to be on: stop and show the radio as off.
            active = false;
            AudioRoutePlugin.setRadioOn(this, false);
            TalkwaveWidget.radioOff(this);
            stopForeground(true);
            stopSelf();
            return START_NOT_STICKY;
        }
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            active = false;
            AudioRoutePlugin.setRadioOn(this, false);
            TalkwaveWidget.radioOff(this);
            MainActivity.notifyApp("poweroff"); // the radio turns itself off in the app
            stopForeground(true);
            stopSelf();
            return START_NOT_STICKY;
        }
        boolean widgetKey = ACTION_PREV.equals(intent.getAction()) || ACTION_NEXT.equals(intent.getAction()) || ACTION_TALK.equals(intent.getAction());
        if (widgetKey && (!active || MainActivity.instance == null)) {
            // A key on an out-of-date widget: the radio isn't running, so show that instead of staying started.
            TalkwaveWidget.radioOff(this);
            if (!active) stopSelf();
            return START_NOT_STICKY;
        }
        if (intent != null && ACTION_TALK.equals(intent.getAction())) {
            // Talk / Stop talking from the notification, also on the lock screen.
            MainActivity.notifyApp("notiftalk");
            return START_STICKY;
        }
        if (ACTION_PREV.equals(intent.getAction()) || ACTION_NEXT.equals(intent.getAction())) {
            // Channel keys on the widget.
            MainActivity.notifyApp(ACTION_NEXT.equals(intent.getAction()) ? "widgetnext" : "widgetprev");
            return START_STICKY;
        }
        String channel = intent != null ? intent.getStringExtra(EXTRA_CHANNEL) : null;
        if (channel != null) lastChannel = channel;
        Notification notification = buildNotification(this, lastChannel);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            // Microphone type lets the app open the mic with the screen locked (Talk on the notification).
            int types = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK;
            if (checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) == android.content.pm.PackageManager.PERMISSION_GRANTED) {
                types |= ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
            }
            try { startForeground(NOTIFICATION_ID, notification, types); }
            catch (RuntimeException refused) { startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK); }
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
        acquireLocks();
        active = true;
        if (ACTION_POWER_ON.equals(intent.getAction())) powerOnFromWidget();
        TalkwaveWidget.refresh(this);
        return START_STICKY;
    }

    // The radio itself runs in the app's web view. Still in memory: it is switched on there, unseen. Otherwise the
    // app is started and sent straight to the back. If it doesn't come on, the service stops again.
    private void powerOnFromWidget() {
        TalkwaveWidget.starting(this);
        if (MainActivity.instance != null) MainActivity.powerOnInBackground();
        else {
            try { startActivity(MainActivity.quietStart(this).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); }
            catch (RuntimeException notAllowed) { /* handled by the check below */ }
        }
        main.postDelayed(() -> {
            if (!active || AudioRoutePlugin.radioOn) return;
            active = false;
            TalkwaveWidget.radioOff(this);
            stopForeground(true);
            stopSelf();
        }, 20000);
    }

    static Notification buildNotification(Context ctx, String channel) {
        NotificationManager manager = ctx.getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && manager.getNotificationChannel(CHANNEL_ID) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "Radio on", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("Shown while Talkwave-PTT is on and listening");
            ch.setShowBadge(false);
            manager.createNotificationChannel(ch);
        }
        int immutable = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0;
        PendingIntent open = PendingIntent.getActivity(ctx, 0,
                new Intent(ctx, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), immutable);
        PendingIntent turnOff = PendingIntent.getService(ctx, 1,
                new Intent(ctx, TalkwaveService.class).setAction(ACTION_STOP), immutable);
        PendingIntent talk = PendingIntent.getService(ctx, 2,
                new Intent(ctx, TalkwaveService.class).setAction(ACTION_TALK), immutable);
        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(ctx, CHANNEL_ID) : new Notification.Builder(ctx);
        return builder
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(talking ? "Talking on " + channel : "TALKWAVE-PTT is on")
                .setContentText(talking ? "Tap Stop talking when you're done" : "Listening to " + channel)
                .setOngoing(true)
                .setVisibility(Notification.VISIBILITY_PUBLIC) // Talk works from the lock screen
                .setContentIntent(open)
                .addAction(new Notification.Action.Builder(null, talking ? "Stop talking" : "Talk", talk).build())
                .addAction(new Notification.Action.Builder(null, "Turn off", turnOff).build())
                .build();
    }

    /** Refreshes the ongoing notification after talking starts or stops. */
    static void setTalking(Context context, boolean on) {
        talking = on;
        if (!active) return;
        Context app = context.getApplicationContext();
        NotificationManager manager = app.getSystemService(NotificationManager.class);
        manager.notify(NOTIFICATION_ID, buildNotification(app, lastChannel));
    }

    /** Emergency alert from another member: a loud, high-priority notification. */
    static void sosAlert(Context context, String title, String text) {
        Context app = context.getApplicationContext();
        NotificationManager manager = app.getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && manager.getNotificationChannel(SOS_CHANNEL_ID) == null) {
            NotificationChannel ch = new NotificationChannel(SOS_CHANNEL_ID, "Emergency SOS", NotificationManager.IMPORTANCE_HIGH);
            ch.setDescription("SOS alerts from people on your channels");
            ch.enableVibration(true);
            ch.setVibrationPattern(new long[] { 0, 600, 200, 600, 200, 600 });
            manager.createNotificationChannel(ch);
        }
        int immutable = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0;
        PendingIntent open = PendingIntent.getActivity(app, 3,
                new Intent(app, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), immutable);
        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(app, SOS_CHANNEL_ID) : new Notification.Builder(app);
        manager.notify(8, builder.setSmallIcon(R.mipmap.ic_launcher).setContentTitle(title).setContentText(text)
                .setCategory(Notification.CATEGORY_ALARM).setVisibility(Notification.VISIBILITY_PUBLIC)
                .setPriority(Notification.PRIORITY_MAX).setAutoCancel(true).setContentIntent(open).build());
    }

    private void acquireLocks() {
        if (wakeLock == null) {
            PowerManager power = (PowerManager) getSystemService(POWER_SERVICE);
            wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Talkwave:radio");
            wakeLock.setReferenceCounted(false);
            wakeLock.acquire();
        }
        if (wifiLock == null) {
            WifiManager wifi = (WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE);
            int mode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY : WifiManager.WIFI_MODE_FULL_HIGH_PERF;
            wifiLock = wifi.createWifiLock(mode, "Talkwave:radio");
            wifiLock.setReferenceCounted(false);
            wifiLock.acquire();
        }
    }

    @Override
    public void onDestroy() {
        active = false;
        TalkwaveWidget.radioOff(this);
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        if (wifiLock != null && wifiLock.isHeld()) wifiLock.release();
        if (!AudioRoutePlugin.radioOn) AudioRoutePlugin.release(this); // a quick off/on must not undo the new voice route
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
