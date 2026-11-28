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
import android.nfc.NfcAdapter;
import android.nfc.Tag;
import android.content.ComponentName;
import android.nfc.cardemulation.CardEmulation;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.KeyEvent;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    private MediaSession mediaSession;
    private AudioManager audioManager;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private static MainActivity instance;
    private NfcAdapter nfcAdapter;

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
        registerPlugin(NfcPairingPlugin.class);
        registerPlugin(BackupFilePlugin.class);
        registerPlugin(GoogleSignInPlugin.class);
        super.onCreate(savedInstanceState);
        refreshWebAssetsAfterUpgrade();
        setVolumeControlStream(AudioManager.STREAM_VOICE_CALL);
        audioManager = (AudioManager) getSystemService(AUDIO_SERVICE);
        audioManager.registerAudioDeviceCallback(deviceCallback, handler);
        setUpBluetoothButton();
        instance = this;
        nfcAdapter = NfcAdapter.getDefaultAdapter(this);
        handleAuthIntent(getIntent());
        // Android 13+: allow the "Talkwave-PTT is on" notification.
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, 42);
        }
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

    private String pendingAuthUrl;

    // Google sign-in returns here from the system browser: app.talkwave.walkie://auth-callback?code=...
    @Override
    protected void onNewIntent(android.content.Intent intent) {
        super.onNewIntent(intent);
        handleAuthIntent(intent);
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

    void startNfcReader() {
        if (nfcAdapter == null) return;
        nfcAdapter.enableReaderMode(this, tag -> {
            handler.post(this::stopNfcReader);
            NfcPairingPlugin.readTag(tag, this);
        }, NfcAdapter.FLAG_READER_NFC_A | NfcAdapter.FLAG_READER_NFC_B | NfcAdapter.FLAG_READER_SKIP_NDEF_CHECK, null);
    }

    void stopNfcReader() {
        if (nfcAdapter != null) nfcAdapter.disableReaderMode(this);
    }

    void emitNfcChannel(String name, String code) {
        handler.post(() -> {
            if (getBridge() != null) getBridge().triggerWindowJSEvent("nfcpairingchannel", "{\"name\":" + org.json.JSONObject.quote(name) + ",\"code\":" + org.json.JSONObject.quote(code) + "}");
        });
    }

    void emitNfcError(String message) {
        handler.post(() -> {
            if (getBridge() != null) getBridge().triggerWindowJSEvent("nfcpairingerror", "{\"message\":" + org.json.JSONObject.quote(message) + "}");
        });
    }

    @Override
    public void onResume() {
        super.onResume();
        if (mediaSession != null) mediaSession.setActive(true);
        applyRoute();
    }

    @Override
    public void onDestroy() {
        if (audioManager != null) audioManager.unregisterAudioDeviceCallback(deviceCallback);
        if (mediaSession != null) mediaSession.release();
        if (instance == this) instance = null;
        super.onDestroy();
    }

    // Re-route voice when a Bluetooth or wired headset connects/disconnects, and tell the app.
    private final AudioDeviceCallback deviceCallback = new AudioDeviceCallback() {
        @Override
        public void onAudioDevicesAdded(AudioDeviceInfo[] added) { handler.postDelayed(MainActivity.this::applyRoute, 600); }
        @Override
        public void onAudioDevicesRemoved(AudioDeviceInfo[] removed) { handler.postDelayed(MainActivity.this::applyRoute, 300); }
    };

    private void applyRoute() {
        String route = AudioRoutePlugin.apply(this);
        if (getBridge() != null) getBridge().triggerWindowJSEvent("audioroutechange", "{\"route\":\"" + route + "\"}");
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
        });
        mediaSession.setPlaybackState(new PlaybackState.Builder()
                .setActions(PlaybackState.ACTION_PLAY_PAUSE | PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE)
                .setState(PlaybackState.STATE_PLAYING, 0, 1f)
                .build());
        mediaSession.setActive(true);
    }

    private static boolean isHeadsetKey(int code) {
        return code == KeyEvent.KEYCODE_HEADSETHOOK || code == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE
                || code == KeyEvent.KEYCODE_MEDIA_PLAY || code == KeyEvent.KEYCODE_MEDIA_PAUSE;
    }

    private boolean handleHeadsetKey(KeyEvent event) {
        if (!isHeadsetKey(event.getKeyCode()) || getBridge() == null) return false;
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
        if (isHeadsetKey(event.getKeyCode()) && handleHeadsetKey(event)) return true;
        return super.dispatchKeyEvent(event);
    }
}
