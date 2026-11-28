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
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            active = false;
            MainActivity.notifyApp("poweroff"); // the radio turns itself off in the app
            stopForeground(true);
            stopSelf();
            return START_NOT_STICKY;
        }
        String channel = intent != null ? intent.getStringExtra(EXTRA_CHANNEL) : null;
        Notification notification = buildNotification(channel == null ? "your channel" : channel);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
        acquireLocks();
        active = true;
        return START_STICKY;
    }

    private Notification buildNotification(String channel) {
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && manager.getNotificationChannel(CHANNEL_ID) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "Radio on", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("Shown while Talkwave-PTT is on and listening");
            ch.setShowBadge(false);
            manager.createNotificationChannel(ch);
        }
        int immutable = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0;
        PendingIntent open = PendingIntent.getActivity(this, 0,
                new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), immutable);
        PendingIntent turnOff = PendingIntent.getService(this, 1,
                new Intent(this, TalkwaveService.class).setAction(ACTION_STOP), immutable);
        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(this, CHANNEL_ID) : new Notification.Builder(this);
        return builder
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle("Talkwave-PTT is on")
                .setContentText("Listening to " + channel)
                .setOngoing(true)
                .setContentIntent(open)
                .addAction(new Notification.Action.Builder(null, "Turn off", turnOff).build())
                .build();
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
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        if (wifiLock != null && wifiLock.isHeld()) wifiLock.release();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
