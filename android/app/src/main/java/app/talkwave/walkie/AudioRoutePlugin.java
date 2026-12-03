package app.talkwave.walkie;

import android.content.Context;
import android.content.SharedPreferences;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

// Received voice always plays out loud: on a connected Bluetooth or wired headset, otherwise on the
// loudspeaker. The earpiece is never used (a walkie-talkie is heard from the hand or the pocket).
@CapacitorPlugin(name = "AudioRoute")
public class AudioRoutePlugin extends Plugin {
    private static final String PREFS = "talkwave";
    private static final Handler main = new Handler(Looper.getMainLooper());

    static boolean headsetConnected(AudioManager audio) {
        for (AudioDeviceInfo device : audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
            int type = device.getType();
            if (type == AudioDeviceInfo.TYPE_WIRED_HEADSET || type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES
                    || type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP
                    || type == AudioDeviceInfo.TYPE_USB_HEADSET || type == AudioDeviceInfo.TYPE_BLE_HEADSET) {
                return true;
            }
        }
        return false;
    }

    /** True while the radio is switched on. Call audio mode is only ever used while it is. */
    static volatile boolean radioOn = false;

    // The phone's volume is not changed here: Android remembers it, separately for the speaker and each headset.
    static void setRadioOn(Context context, boolean on) {
        radioOn = on;
        watchRoute(context, on);
        watchOtherAudio(context, on);
        if (!on) { CarVoice.duck(context, false); release(context); }
        MainActivity.radioChanged();
    }

    // The web view's own audio code changes the call audio route whenever the mic opens or closes
    // (Talk on the widget or notification, Instant talk when the app comes back). The phone then falls
    // back to the earpiece. While the radio is on, put voice straight back on the loudspeaker or headset.
    // Nothing on the voice path waits for this: it only corrects the output device.
    private static Context appContext;
    private static volatile long bluetoothAskedAt = -10000;
    private static Object deviceWatch, modeWatch; // Android 12+ listeners (Object: not loaded on older phones)
    private static final Runnable reassert = () -> {
        Context context = appContext;
        if (context == null || !radioOn) return;
        MainActivity.routeChanged(apply(context));
    };

    static volatile long routedAt = -10000;
    static void rerouteSoon(Context context) {
        routedAt = SystemClock.elapsedRealtime();
        appContext = context.getApplicationContext();
        main.removeCallbacks(reassert);
        main.postDelayed(reassert, 120);
    }

    // Other apps' audio starting or stopping (music, video, podcasts, directions): the screen then leaves or
    // re-enters call mode, so a Bluetooth headset doesn't switch between its music and call links.
    private static android.os.HandlerThread watchThread;
    private static Object playbackWatch; // AudioManager.AudioPlaybackCallback (Object: not loaded on old phones)
    private static synchronized void watchOtherAudio(Context context, boolean on) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return;
        Context app = context.getApplicationContext();
        AudioManager audio = (AudioManager) app.getSystemService(Context.AUDIO_SERVICE);
        if (audio == null) return;
        if (on && playbackWatch == null) {
            // Fires on every player start/stop (this app's own voice too): checked on its own thread, never the main one.
            if (watchThread == null) { watchThread = new android.os.HandlerThread("TalkwaveAudioWatch"); watchThread.start(); }
            AudioManager.AudioPlaybackCallback callback = new AudioManager.AudioPlaybackCallback() {
                @Override public void onPlaybackConfigChanged(java.util.List<android.media.AudioPlaybackConfiguration> configs) {
                    CarVoice.otherAudioChanged(app);
                }
            };
            audio.registerAudioPlaybackCallback(callback, new Handler(watchThread.getLooper()));
            playbackWatch = callback;
        } else if (!on && playbackWatch != null) {
            audio.unregisterAudioPlaybackCallback((AudioManager.AudioPlaybackCallback) playbackWatch);
            playbackWatch = null;
        }
    }

    private static synchronized void watchRoute(Context context, boolean on) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return;
        appContext = context.getApplicationContext();
        // Always the app's own AudioManager: listeners belong to the instance they were added on, and removing
        // them through another one (the radio is switched off by the service or a closing screen) throws.
        AudioManager audio = (AudioManager) appContext.getSystemService(Context.AUDIO_SERVICE);
        if (audio == null) return;
        if (on && deviceWatch == null) {
            AudioManager.OnCommunicationDeviceChangedListener device = changed -> rerouteSoon(appContext);
            AudioManager.OnModeChangedListener mode = changed -> rerouteSoon(appContext);
            audio.addOnCommunicationDeviceChangedListener(appContext.getMainExecutor(), device);
            audio.addOnModeChangedListener(appContext.getMainExecutor(), mode);
            deviceWatch = device;
            modeWatch = mode;
        } else if (!on && deviceWatch != null) {
            audio.removeOnCommunicationDeviceChangedListener((AudioManager.OnCommunicationDeviceChangedListener) deviceWatch);
            audio.removeOnModeChangedListener((AudioManager.OnModeChangedListener) modeWatch);
            deviceWatch = null;
            modeWatch = null;
            main.removeCallbacks(reassert);
        }
    }

    // Radio off: give the phone's audio back to normal so other apps sound as usual.
    static void release(Context context) {
        AudioManager audio = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
        if (audio == null) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) audio.clearCommunicationDevice();
        else { audio.setBluetoothScoOn(false); audio.stopBluetoothSco(); audio.setSpeakerphoneOn(false); }
        audio.setMode(AudioManager.MODE_NORMAL);
    }

    // Puts voice on the headset when one is connected, otherwise on the loudspeaker.
    // Returns what is connected: "bluetooth", "bluetooth-wired" (both), "headset" (wired), "speaker" or "car".
    // A Bluetooth headset is used for both voice out and its microphone whenever one is connected.
    // Only changes what is wrong: re-setting the same device makes the phone re-route audio for nothing.
    static String apply(Context context) {
        AudioManager audio = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
        if (audio == null) return "speaker";
        if (CarVoice.idleInCar()) return "car"; // call audio only while voice is flowing
        // Radio off: only report where voice would play. Call mode here would make the phone act as if on a call.
        // A real phone call (or ringing) owns the audio: leave it alone, the watcher re-routes when it ends.
        if (radioOn) CarVoice.settleLater(context); // off screen: back to normal mode once voice stops
        int mode = audio.getMode();
        boolean live = radioOn && (mode == AudioManager.MODE_NORMAL || mode == AudioManager.MODE_IN_COMMUNICATION);
        // Off screen: stay in normal mode (alarms ring, the car shows no call) and only report the route.
        // Checked whatever the mode reads now: just after leaving call mode the phone can still report it, and
        // setting a call route then would hold the phone in call audio and slow every later mic open.
        if (live && CarVoice.quietInBackground(audio)) live = false;
        else if (live && mode == AudioManager.MODE_NORMAL) audio.setMode(AudioManager.MODE_IN_COMMUNICATION);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            AudioDeviceInfo bluetooth = null, wired = null, speaker = null;
            for (AudioDeviceInfo device : audio.getAvailableCommunicationDevices()) {
                int type = device.getType();
                if (type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || type == AudioDeviceInfo.TYPE_BLE_HEADSET) bluetooth = device;
                else if (type == AudioDeviceInfo.TYPE_WIRED_HEADSET || type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES || type == AudioDeviceInfo.TYPE_USB_HEADSET) wired = device;
                else if (type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) speaker = device;
            }
            // Bluetooth first, then a wired headset, then the loudspeaker, unless another was chosen on the SPKR key.
            String out = voiceOut(context);
            AudioDeviceInfo target = "speaker".equals(out) && speaker != null ? speaker
                    : "wired".equals(out) && wired != null ? wired
                    : bluetooth != null ? bluetooth : wired != null ? wired : speaker;
            if (live && target != null) {
                AudioDeviceInfo current = audio.getCommunicationDevice();
                boolean wrong = current == null || current.getId() != target.getId();
                // Headset audio takes a moment to connect and can fail: don't ask again and again.
                boolean asked = target == bluetooth && SystemClock.elapsedRealtime() - bluetoothAskedAt < 4000;
                if (wrong && asked) { main.removeCallbacks(reassert); main.postDelayed(reassert, 4000); }
                else if (wrong) {
                    if (target == bluetooth) bluetoothAskedAt = SystemClock.elapsedRealtime();
                    android.util.Log.i("TalkwaveAudio", "voice route fixed: " + (current == null ? "none" : current.getType()) + " -> " + target.getType());
                    audio.setCommunicationDevice(target);
                }
            }
            String route = bluetooth != null ? (wired != null ? "bluetooth-wired" : "bluetooth") : wired != null ? "headset" : "speaker";
            // Earbuds Android lists only as media devices (no call profile) or hearing aids: call audio can't use
            // them, so on screen voice stays where the route says, but off screen (normal mode) sound goes to them.
            // "-media" tells the app, which then leaves out beeps off screen. Routing is unchanged.
            if (bluetooth == null) {
                for (AudioDeviceInfo device : audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
                    int type = device.getType();
                    if (type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP || type == AudioDeviceInfo.TYPE_BLE_HEADSET
                            || type == AudioDeviceInfo.TYPE_HEARING_AID) return route + "-media";
                }
            }
            return route;
        }
        // Android 11 and older
        boolean bluetoothAvailable = false;
        for (AudioDeviceInfo device : audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
            if (device.getType() == AudioDeviceInfo.TYPE_BLUETOOTH_SCO) bluetoothAvailable = true;
        }
        if (!live) return bluetoothAvailable ? "bluetooth" : headsetConnected(audio) ? "headset" : "speaker";
        if ("speaker".equals(voiceOut(context))) {
            if (audio.isBluetoothScoOn()) { audio.setBluetoothScoOn(false); audio.stopBluetoothSco(); }
            if (!audio.isSpeakerphoneOn()) audio.setSpeakerphoneOn(true);
            return bluetoothAvailable ? "bluetooth" : headsetConnected(audio) ? "headset" : "speaker";
        }
        if (bluetoothAvailable) {
            audio.setSpeakerphoneOn(false);
            if (!audio.isBluetoothScoOn()) { audio.startBluetoothSco(); audio.setBluetoothScoOn(true); }
            return "bluetooth";
        }
        boolean headset = headsetConnected(audio);
        if (audio.isSpeakerphoneOn() == headset) audio.setSpeakerphoneOn(!headset);
        return headset ? "headset" : "speaker";
    }

    /** Which hardware key is push-to-talk: "down" (default), "up" or "off". */
    static int pttKeyCode(Context context) {
        String key = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("pttKey", "down");
        if ("up".equals(key)) return android.view.KeyEvent.KEYCODE_VOLUME_UP;
        if ("off".equals(key)) return -1;
        return android.view.KeyEvent.KEYCODE_VOLUME_DOWN;
    }

    @PluginMethod
    public void setPttKey(PluginCall call) {
        String key = call.getString("key", "down");
        if (!"up".equals(key) && !"off".equals(key)) key = "down";
        getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("pttKey", key).apply();
        JSObject result = new JSObject();
        result.put("key", key);
        call.resolve(result);
    }

    /** SPKR key with a headset in: "headset" (default: Bluetooth, else wired), "wired" or "speaker". */
    static String voiceOut(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("voiceOut", "headset");
    }

    @PluginMethod
    public void setVoiceOut(PluginCall call) {
        String asked = call.getString("out");
        String out = "speaker".equals(asked) || "wired".equals(asked) ? asked : "headset";
        getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("voiceOut", out).apply();
        if (radioOn) rerouteSoon(getContext());
        JSObject result = new JSObject();
        result.put("out", out);
        call.resolve(result);
    }

    @PluginMethod
    public void getRoute(PluginCall call) {
        JSObject result = new JSObject();
        result.put("route", apply(getContext()));
        call.resolve(result);
    }

    // The mic just opened or closed, or the app came back on screen: check the voice route shortly after.
    // Answers at once; the check runs on its own and only corrects the output device.
    @PluginMethod
    public void ensureRoute(PluginCall call) {
        if (radioOn) rerouteSoon(getContext());
        call.resolve();
    }

    @PluginMethod
    public void setTalking(PluginCall call) {
        TalkwaveService.setTalking(getContext(), Boolean.TRUE.equals(call.getBoolean("on", false)));
        call.resolve();
    }

    // Widget power key pressed while the app was closed: the app switches the radio on once it starts.
    @PluginMethod
    public void takeWidgetPowerOn(PluginCall call) {
        JSObject result = new JSObject();
        result.put("on", MainActivity.widgetPowerOn);
        MainActivity.widgetPowerOn = false;
        call.resolve(result);
    }

    // Invite link the app was opened with (see MainActivity.handleJoinIntent); taken once.
    @PluginMethod
    public void takeJoinLink(PluginCall call) {
        JSObject result = new JSObject();
        String url = MainActivity.pendingJoinUrl;
        MainActivity.pendingJoinUrl = null;
        if (url != null) result.put("url", url);
        call.resolve(result);
    }

    // Home / lock screen widget: what the radio display shows right now.
    @PluginMethod
    public void widget(PluginCall call) {
        TalkwaveWidget.setReady(getContext(), Boolean.TRUE.equals(call.getBoolean("ready", false)));
        TalkwaveWidget.save(getContext(), call.getString("mode", "idle"), call.getString("ch", ""), call.getString("main", ""),
                call.getString("name", ""), call.getString("count", ""), call.getLong("txStart", 0L), Boolean.TRUE.equals(call.getBoolean("multi", false)));
        call.resolve();
    }

    // ---------- volume bar ----------
    /** What the bar and the volume keys change: media audio, or call audio in nearby mode. */
    static volatile int volumeStream = AudioManager.STREAM_MUSIC;

    static JSObject volume(Context context) {
        JSObject result = new JSObject();
        AudioManager audio = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
        if (audio == null) return result;
        int stream = volumeStream, index = audio.getStreamVolume(stream), min = minVolume(audio, stream), max = audio.getStreamMaxVolume(stream);
        result.put("level", max > min ? (double) (index - min) / (max - min) : 1.0);
        result.put("index", index);
        result.put("stream", stream);
        return result;
    }

    private static int minVolume(AudioManager audio, int stream) {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? audio.getStreamMinVolume(stream) : 0;
    }

    private static void setIndex(AudioManager audio, int stream, int index) {
        try { audio.setStreamVolume(stream, index, 0); } catch (SecurityException notAllowed) { /* Do Not Disturb policy */ }
    }

    // Radio on, volume changed outside the app (keys off screen, a headset's own buttons, the system panel): the
    // other volume is moved to the same level, so media and call volume stay tied.
    static void followVolume(Context context, android.content.Intent intent) {
        if (!radioOn) return;
        if (SystemClock.elapsedRealtime() - routedAt < 1500) return; // another output's volume, not a key press
        if (SystemClock.elapsedRealtime() - tiedAt < 800) return; // we moved it ourselves
        int type = intent.getIntExtra("android.media.EXTRA_VOLUME_STREAM_TYPE", -1);
        int now = intent.getIntExtra("android.media.EXTRA_VOLUME_STREAM_VALUE", -1), before = intent.getIntExtra("android.media.EXTRA_PREV_VOLUME_STREAM_VALUE", -1);
        AudioManager audio = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
        if (audio == null || now < 0 || before < 0 || now == before) return;
        if (type == volumeStream) { tieVolumes(audio); return; }
        // In call mode Android gives keys and headset buttons to call volume, but voice is media audio.
        if (volumeStream == AudioManager.STREAM_MUSIC && type == AudioManager.STREAM_VOICE_CALL) {
            tiedAt = SystemClock.elapsedRealtime();
            setIndex(audio, AudioManager.STREAM_MUSIC, sameLevel(audio, AudioManager.STREAM_VOICE_CALL, now, AudioManager.STREAM_MUSIC));
        }
    }

    // The bar and the volume keys move media and call volume together, on every output (speaker, headset,
    // Bluetooth) and in nearby mode. Voice is media audio, nearby voice is call audio, and in call mode a headset's
    // own volume follows call audio; tied, the bar always changes what is heard.
    static volatile long tiedAt = 0;
    static void tieVolumes(AudioManager audio) {
        int from = volumeStream, to = from == AudioManager.STREAM_MUSIC ? AudioManager.STREAM_VOICE_CALL : AudioManager.STREAM_MUSIC;
        int level = sameLevel(audio, from, audio.getStreamVolume(from), to);
        if (audio.getStreamVolume(to) == level) return;
        tiedAt = SystemClock.elapsedRealtime();
        setIndex(audio, to, level);
    }

    /** The index on stream "to" that matches "index" on stream "from" (same place on the scale; only bottom is bottom). */
    private static int sameLevel(AudioManager audio, int from, int index, int to) {
        int fmin = minVolume(audio, from), fmax = Math.max(fmin + 1, audio.getStreamMaxVolume(from));
        int tmin = minVolume(audio, to), tmax = audio.getStreamMaxVolume(to);
        int level = tmin + Math.round((index - fmin) * (float) (tmax - tmin) / (fmax - fmin));
        if (index > fmin && level == tmin) level = Math.min(tmax, tmin + 1);
        return Math.max(tmin, Math.min(tmax, level));
    }

    // Invite: opens Android's share sheet (WhatsApp, Messages, …) with the text and, when given, the QR code as a
    // PNG image ("image": base64). The app's web view has no share sheet of its own.
    @PluginMethod
    public void shareInvite(PluginCall call) {
        String text = call.getString("text", "");
        String image = call.getString("image");
        try {
            android.content.Intent send = new android.content.Intent(android.content.Intent.ACTION_SEND);
            send.putExtra(android.content.Intent.EXTRA_TEXT, text);
            send.putExtra(android.content.Intent.EXTRA_SUBJECT, call.getString("title", "TALKWAVE-PTT invite"));
            if (image != null && !image.isEmpty()) {
                java.io.File dir = new java.io.File(getContext().getCacheDir(), "share");
                if (!dir.isDirectory() && !dir.mkdirs()) throw new java.io.IOException("no share folder");
                java.io.File file = new java.io.File(dir, "talkwave-invite.png");
                try (java.io.FileOutputStream out = new java.io.FileOutputStream(file)) {
                    out.write(android.util.Base64.decode(image, android.util.Base64.DEFAULT));
                }
                android.net.Uri uri = androidx.core.content.FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
                send.setType("image/png");
                send.putExtra(android.content.Intent.EXTRA_STREAM, uri);
                send.setClipData(android.content.ClipData.newRawUri("", uri)); // lets the chosen app read the image
                send.addFlags(android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION);
            } else {
                send.setType("text/plain");
            }
            android.content.Intent chooser = android.content.Intent.createChooser(send, "Share invite");
            chooser.addFlags(android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION);
            if (getActivity() != null) getActivity().startActivity(chooser);
            else { chooser.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK); getContext().startActivity(chooser); }
            call.resolve();
        } catch (Exception error) {
            call.reject("Couldn't open sharing: " + error.getMessage());
        }
    }

    // With "level" (0 to 1): sets the phone's volume. Always answers with what it is now.
    @PluginMethod
    public void phoneVolume(PluginCall call) {
        Double level = call.getDouble("level");
        AudioManager audio = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
        if (level != null && audio != null) {
            int stream = volumeStream, min = minVolume(audio, stream), max = audio.getStreamMaxVolume(stream);
            int index = min + (int) Math.round(Math.max(0, Math.min(1, level)) * (max - min));
            if (level > 0 && index == min) index = Math.min(max, min + 1); // only 0 is silent
            setIndex(audio, stream, index);
            tieVolumes(audio);
        }
        call.resolve(volume(getContext()));
    }

    // An SOS is heard even when the phone is turned down: 70% for the length of the alarm, then back,
    // unless the volume was changed meanwhile.
    private static int sosBefore = -1, sosRaised = -1;
    @PluginMethod
    public void sosLoud(PluginCall call) {
        Context context = getContext().getApplicationContext();
        main.post(() -> {
            AudioManager audio = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
            if (audio == null) return;
            int now = audio.getStreamVolume(AudioManager.STREAM_MUSIC), loud = (int) Math.ceil(audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC) * 0.7);
            if (sosBefore < 0) {
                if (now >= loud) return;
                sosBefore = now;
                setIndex(audio, AudioManager.STREAM_MUSIC, loud);
                sosRaised = audio.getStreamVolume(AudioManager.STREAM_MUSIC);
            }
            main.removeCallbacks(sosRestore);
            main.postDelayed(sosRestore, 5000);
            sosAudio = audio;
        });
        call.resolve();
    }
    private static AudioManager sosAudio;
    private static final Runnable sosRestore = () -> {
        AudioManager audio = sosAudio;
        if (audio != null && sosBefore >= 0 && audio.getStreamVolume(AudioManager.STREAM_MUSIC) == sosRaised) setIndex(audio, AudioManager.STREAM_MUSIC, sosBefore);
        sosBefore = sosRaised = -1;
    };

    // Widget opacity, 0 to 100. Without a value it only reads the current one.
    @PluginMethod
    public void widgetOpacity(PluginCall call) {
        Integer value = call.getInt("value");
        if (value != null) TalkwaveWidget.setOpacity(getContext(), value);
        JSObject result = new JSObject();
        result.put("value", TalkwaveWidget.opacity(getContext()));
        call.resolve(result);
    }

    // Someone started or stopped talking (on), or you did (talking). Decides when call audio mode is needed.
    @PluginMethod
    public void voiceActive(PluginCall call) {
        CarVoice.voiceActive(getContext(), Boolean.TRUE.equals(call.getBoolean("on", false)), Boolean.TRUE.equals(call.getBoolean("talking", false)));
        JSObject result = new JSObject();
        result.put("car", CarVoice.car());
        call.resolve(result);
    }

    @PluginMethod
    public void sosAlert(PluginCall call) {
        TalkwaveService.sosAlert(getContext(), call.getString("title", "SOS"), call.getString("text", ""));
        call.resolve();
    }

    // Radio power: ON keeps the app running in the background (foreground service), OFF stops it.
    @PluginMethod
    public void keepAlive(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", true));
        JSObject result = new JSObject();
        setRadioOn(getContext(), on);
        if (on) {
            result.put("running", TalkwaveService.start(getContext(), call.getString("channel", "your channel")));
            result.put("route", apply(getContext())); // back to voice routing after a power cycle
        }
        else { TalkwaveService.stop(getContext()); result.put("running", false); }
        call.resolve(result);
    }
}
