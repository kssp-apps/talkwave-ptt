package app.talkwave.walkie;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.media.AudioDeviceCallback;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.content.ComponentName;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.KeyEvent;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    private MediaSession mediaSession;
    private AudioManager audioManager;
    private final Handler handler = new Handler(Looper.getMainLooper());
    static volatile MainActivity instance; // also read by the widget: the radio is live only while the app runs

    // Lets the background service talk to the app (e.g. "Turn off" from the notification).
    static void notifyApp(String event) {
        MainActivity activity = instance;
        if (activity != null && activity.getBridge() != null) {
            activity.handler.post(() -> activity.getBridge().triggerWindowJSEvent(event));
        }
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(AudioRoutePlugin.class);
        registerPlugin(OfflineRadioPlugin.class);
        registerPlugin(BackupFilePlugin.class);
        registerPlugin(GoogleSignInPlugin.class);
        super.onCreate(savedInstanceState);
        allowMicWhileHidden();
        refreshWebAssetsAfterUpgrade();
        // Keep the radio's web view at full priority when it is not on screen, so Android
        // does not throttle or kill it while the radio is listening in the background.
        if (Build.VERSION.SDK_INT >= 26 && getBridge() != null && getBridge().getWebView() != null) {
            getBridge().getWebView().setRendererPriorityPolicy(android.webkit.WebView.RENDERER_PRIORITY_IMPORTANT, false);
        }
        // Received voice plays as media audio: the volume keys change its loudness.
        setVolumeControlStream(AudioManager.STREAM_MUSIC);
        audioManager = (AudioManager) getSystemService(AUDIO_SERVICE);
        audioManager.registerAudioDeviceCallback(deviceCallback, handler);
        setUpBluetoothButton();
        setUpBackKey();
        androidx.core.content.ContextCompat.registerReceiver(this, volumeReceiver,
                new android.content.IntentFilter("android.media.VOLUME_CHANGED_ACTION"), androidx.core.content.ContextCompat.RECEIVER_NOT_EXPORTED);
        instance = this;
        handler.post(carPoll);
        handleAuthIntent(getIntent());
        handleWidgetIntent(getIntent());
        handleJoinIntent(getIntent());
        // Android 13+: allow the "Talkwave-PTT is on" notification.
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, 42);
        }
    }

    // Capacitor asks Android for the mic on every page request, and that prompt waits until the app is on
    // screen. When the permission is already granted, answer at once so Talk on the notification (screen
    // locked or another app open) opens the mic straight away.
    private void allowMicWhileHidden() {
        if (getBridge() == null || getBridge().getWebView() == null) return;
        getBridge().getWebView().setWebChromeClient(new com.getcapacitor.BridgeWebChromeClient(getBridge()) {
            @Override
            public void onPermissionRequest(android.webkit.PermissionRequest request) {
                boolean audioOnly = java.util.Arrays.equals(request.getResources(), new String[] { android.webkit.PermissionRequest.RESOURCE_AUDIO_CAPTURE });
                if (audioOnly && checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                    request.grant(request.getResources());
                    return;
                }
                super.onPermissionRequest(request);
            }
        });
    }

    private void refreshWebAssetsAfterUpgrade() {
        if (getBridge() == null || getBridge().getWebView() == null) return;
        long versionCode;
        try {
            android.content.pm.PackageInfo info = getPackageManager().getPackageInfo(getPackageName(), 0);
            versionCode = Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
        } catch (PackageManager.NameNotFoundException ignored) { return; }
        android.content.SharedPreferences prefs = getSharedPreferences("talkwave_web_assets", MODE_PRIVATE);
        if (prefs.getLong("version_code", -1L) == versionCode) return;
        android.webkit.WebView webView = getBridge().getWebView();
        webView.clearCache(true);
        prefs.edit().putLong("version_code", versionCode).apply();
        webView.post(webView::reload);
    }

    // The volume bar follows the phone's volume.
    private final android.content.BroadcastReceiver volumeReceiver = new android.content.BroadcastReceiver() {
        @Override
        public void onReceive(android.content.Context context, android.content.Intent intent) {
            AudioRoutePlugin.followVolume(context, intent);
            sendVolume();
        }
    };
    private final Runnable volumeSend = () -> {
        if (getBridge() != null) getBridge().triggerWindowJSEvent("phonevolume", AudioRoutePlugin.volume(this).toString());
    };
    private void sendVolume() {
        handler.removeCallbacks(volumeSend);
        handler.postDelayed(volumeSend, 60);
    }

    // Back closes the open panel; on the radio it only sends the app to the background. The radio stays on.
    private void setUpBackKey() {
        getOnBackPressedDispatcher().addCallback(this, new androidx.activity.OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (getBridge() == null || getBridge().getWebView() == null) { moveTaskToBack(true); return; }
                Runnable away = () -> moveTaskToBack(true);
                handler.postDelayed(away, 400); // the page didn't answer
                getBridge().getWebView().evaluateJavascript("!!(window.talkwaveBack && window.talkwaveBack())", closed -> {
                    handler.removeCallbacks(away);
                    if (!"true".equals(closed)) moveTaskToBack(true);
                });
            }
        });
    }

    private String pendingAuthUrl;

    // Google sign-in returns here from the system browser: app.talkwave.walkie://auth-callback?code=...
    @Override
    protected void onNewIntent(android.content.Intent intent) {
        super.onNewIntent(intent);
        handleAuthIntent(intent);
        handleWidgetIntent(intent);
        handleJoinIntent(intent);
    }

    /** Invite link (https://kssp-apps.github.io/talkwave-ptt/join/?join=CODE&name=NAME) opened in the app.
     *  Kept until the app takes it: at start (cold start, maybe before sign-in) or on the "talkwavejoin" event. */
    static volatile String pendingJoinUrl = null;

    private void handleJoinIntent(android.content.Intent intent) {
        if (intent == null || intent.getData() == null) return;
        android.net.Uri uri = intent.getData();
        if (!"https".equals(uri.getScheme()) || uri.getPath() == null || !uri.getPath().startsWith("/talkwave-ptt/join")) return;
        pendingJoinUrl = uri.toString();
        intent.setData(null); // a later resume or rotation must not join again
        notifyApp("talkwavejoin");
    }

    /** Power key on the widget while the radio was off: open the app and switch the radio on. */
    static volatile boolean widgetPowerOn = false;
    static final String EXTRA_WIDGET_POWER = "widget_power_on";
    static Intent quietStart(android.content.Context context) {
        return new Intent(context, MainActivity.class).putExtra(EXTRA_WIDGET_POWER, true)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_NO_ANIMATION);
    }

    /** Widget power key while the app is in memory: switch the radio on without showing the app. */
    static void powerOnInBackground() {
        MainActivity activity = instance;
        if (activity == null) return;
        activity.handler.post(() -> {
            activity.keepRadioRunning(); // the web view may be paused: the radio was off
            widgetPowerOn = true;
            notifyApp("widgetpoweron");
        });
    }

    private void handleWidgetIntent(android.content.Intent intent) {
        if (intent == null || !intent.getBooleanExtra(EXTRA_WIDGET_POWER, false)) return;
        intent.removeExtra(EXTRA_WIDGET_POWER);
        widgetPowerOn = true; // picked up by the app at start (cold start) ...
        // Run in the background: the power key must not open the app. The service keeps the web view going.
        TalkwaveService.start(this, "your channel");
        moveTaskToBack(true);
        notifyApp("widgetpoweron"); // ... or right away if it is already running
    }

    private void handleAuthIntent(android.content.Intent intent) {
        if (intent == null || intent.getData() == null) return;
        android.net.Uri uri = intent.getData();
        if (!"app.talkwave.walkie".equals(uri.getScheme()) || !"auth-callback".equals(uri.getHost())) return;
        pendingAuthUrl = uri.toString();
        deliverAuthUrl();
    }

    private void deliverAuthUrl() {
        if (pendingAuthUrl == null) return;
        String url = pendingAuthUrl;
        handler.postDelayed(() -> {
            if (getBridge() == null) return;
            getBridge().triggerWindowJSEvent("authcallback", "{\"url\":" + org.json.JSONObject.quote(url) + "}");
            pendingAuthUrl = null;
        }, 400);
    }

    @Override
    public void onResume() {
        super.onResume();
        if (mediaSession != null) mediaSession.setActive(AudioRoutePlugin.radioOn);
        CarVoice.setBackground(this, false); // on screen: Instant talk audio again
        applyRoute();
        TalkwaveWidget.refresh(this); // the microphone permission may have changed
        String pending = TalkwaveService.pendingChannel;
        if (pending != null) TalkwaveService.start(this, pending);
    }

    // A walkie-talkie must keep listening with the screen off: while the radio is on, undo the
    // WebView pause that Android applies when the activity leaves the screen.
    private void keepRadioRunning() {
        if (!TalkwaveService.active || getBridge() == null || getBridge().getWebView() == null) return;
        android.webkit.WebView webView = getBridge().getWebView();
        webView.onResume();
        webView.resumeTimers();
    }

    @Override
    public void onPause() {
        super.onPause();
        keepRadioRunning();
    }

    @Override
    public void onStop() {
        super.onStop();
        keepRadioRunning();
        CarVoice.setBackground(this, true); // off screen: leave call mode so alarms and car music work
    }

    @Override
    public void onDestroy() {
        if (audioManager != null) audioManager.unregisterAudioDeviceCallback(deviceCallback);
        handler.removeCallbacks(carPoll);
        handler.removeCallbacks(volumeSend);
        unregisterReceiver(volumeReceiver);
        if (mediaSession != null) mediaSession.release();
        if (instance == this) {
            instance = null;
            // The radio lives in this screen's web view: when it is gone (app swiped away), stop the service and leave call mode.
            if (!isChangingConfigurations()) {
                AudioRoutePlugin.setRadioOn(getApplicationContext(), false);
                TalkwaveService.stop(getApplicationContext());
            }
        }
        TalkwaveWidget.refresh(this);
        super.onDestroy();
    }

    // Re-route voice when a Bluetooth or wired headset connects/disconnects, and tell the app.
    private final AudioDeviceCallback deviceCallback = new AudioDeviceCallback() {
        @Override
        public void onAudioDevicesAdded(AudioDeviceInfo[] added) { AudioRoutePlugin.routedAt = android.os.SystemClock.elapsedRealtime(); handler.postDelayed(MainActivity.this::applyRoute, 600); }
        @Override
        public void onAudioDevicesRemoved(AudioDeviceInfo[] removed) { AudioRoutePlugin.routedAt = android.os.SystemClock.elapsedRealtime(); handler.postDelayed(MainActivity.this::applyRoute, 300); }
    };

    // Android Auto: check the car connection every few seconds (works while the app is in the background).
    private final Runnable carPoll = new Runnable() {
        @Override
        public void run() {
            if (AudioRoutePlugin.radioOn) CarVoice.poll(MainActivity.this);
            handler.postDelayed(this, 4000);
        }
    };

    // Radio switched on or off: claim the headset / media buttons only while it is on, so they work in music apps otherwise.
    static void radioChanged() {
        MainActivity activity = instance;
        if (activity == null) return;
        activity.handler.post(() -> {
            if (activity.mediaSession != null && instance == activity) activity.mediaSession.setActive(AudioRoutePlugin.radioOn);
            if (AudioRoutePlugin.radioOn) CarVoice.poll(activity);
        });
    }

    private void applyRoute() {
        routeChanged(AudioRoutePlugin.apply(this));
    }

    // Tells the app where voice plays now (display tag, headset connected/disconnected notices).
    static void routeChanged(String route) {
        MainActivity activity = instance;
        if (activity == null || activity.getBridge() == null) return;
        activity.handler.post(() -> {
            activity.sendVolume(); // each output has its own volume
            if (activity.getBridge() != null) activity.getBridge().triggerWindowJSEvent("audioroutechange", "{\"route\":\"" + route + "\"}");
        });
    }

    // Bluetooth headset / earbud button (call or play/pause) works as push-to-talk while the app is open.
    private void setUpBluetoothButton() {
        mediaSession = new MediaSession(this, "TalkwavePTT");
        mediaSession.setCallback(new MediaSession.Callback() {
            @Override
            public boolean onMediaButtonEvent(Intent intent) {
                KeyEvent event = intent.getParcelableExtra(Intent.EXTRA_KEY_EVENT);
                return event != null && handleHeadsetKey(event);
            }
            // Car steering-wheel and Android Auto media buttons arrive as play / pause / next / previous:
            // one press starts talking, the next press stops.
            @Override public void onPlay() { tapTalk(); }
            @Override public void onPause() { tapTalk(); }
            @Override public void onSkipToNext() { tapTalk(); }
            @Override public void onSkipToPrevious() { tapTalk(); }
        });
        mediaSession.setPlaybackState(new PlaybackState.Builder()
                .setActions(PlaybackState.ACTION_PLAY_PAUSE | PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE
                        | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS)
                .setState(PlaybackState.STATE_PLAYING, 0, 1f)
                .build());
        mediaSession.setActive(AudioRoutePlugin.radioOn);
    }

    private void tapTalk() {
        if (getBridge() == null || !AudioRoutePlugin.radioOn) return;
        getBridge().triggerWindowJSEvent("btpttdown");
        getBridge().triggerWindowJSEvent("btpttup");
    }

    private static boolean isHeadsetKey(int code) {
        return code == KeyEvent.KEYCODE_HEADSETHOOK || code == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE
                || code == KeyEvent.KEYCODE_MEDIA_PLAY || code == KeyEvent.KEYCODE_MEDIA_PAUSE
                || code == KeyEvent.KEYCODE_MEDIA_NEXT || code == KeyEvent.KEYCODE_MEDIA_PREVIOUS;
    }

    private boolean handleHeadsetKey(KeyEvent event) {
        if (!AudioRoutePlugin.radioOn || !isHeadsetKey(event.getKeyCode()) || getBridge() == null) return false;
        if (event.getAction() == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0) {
            getBridge().triggerWindowJSEvent("btpttdown");
        } else if (event.getAction() == KeyEvent.ACTION_UP) {
            getBridge().triggerWindowJSEvent("btpttup");
        }
        return true;
    }

    // Chosen volume key (down by default, up, or none) = push-to-talk (hold). Headset buttons may also arrive here instead of the media session.
    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (event.getKeyCode() == AudioRoutePlugin.pttKeyCode(this) && getBridge() != null) {
            if (event.getAction() == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0) {
                applyRoute();
                getBridge().triggerWindowJSEvent("hardwarepttdown");
            } else if (event.getAction() == KeyEvent.ACTION_UP) {
                getBridge().triggerWindowJSEvent("hardwarepttup");
            }
            return true; // consume so the volume does not change
        }
        if (AudioRoutePlugin.radioOn && (event.getKeyCode() == KeyEvent.KEYCODE_VOLUME_UP || event.getKeyCode() == KeyEvent.KEYCODE_VOLUME_DOWN)) {
            // In call audio mode Android gives the volume keys to the call volume, but voice is media audio.
            if (event.getAction() == KeyEvent.ACTION_DOWN) {
                try {
                    audioManager.adjustStreamVolume(AudioRoutePlugin.volumeStream,
                            event.getKeyCode() == KeyEvent.KEYCODE_VOLUME_UP ? AudioManager.ADJUST_RAISE : AudioManager.ADJUST_LOWER, AudioManager.FLAG_SHOW_UI);
                    AudioRoutePlugin.tieVolumes(audioManager); // media and call volume move together
                } catch (SecurityException notAllowed) { /* Do Not Disturb policy */ }
            }
            return true;
        }
        if (isHeadsetKey(event.getKeyCode()) && handleHeadsetKey(event)) return true;
        return super.dispatchKeyEvent(event);
    }
}
