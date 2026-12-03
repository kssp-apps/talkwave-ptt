package app.talkwave.walkie;

import android.content.Context;
import android.database.Cursor;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.AudioPlaybackConfiguration;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;

// When the phone may be in call audio mode while the radio is on.
// Call mode makes the phone act as if a call is going on: Samsung Clock skips alarms ("unable to play during
// call") and Android Auto shows "on call" and holds music. So it is only used where it is needed:
// - App on screen: call mode stays on, so Talk goes live instantly (Instant talk). Not while another app plays
//   music, a video, a podcast or directions: call mode would move a Bluetooth headset from its music link to its
//   call link (a dropout, then call-quality sound at another level). Then the screen stays in normal mode like
//   off screen, so the audio sounds the same in and out of the app.
// - Someone talks (or you do): other apps' audio is ducked (turned down) until the channel is quiet again.
// - App off screen (screen off, another app, overnight): normal audio mode. Received voice plays as media,
//   on the loudspeaker or headset, and the mic opens without any mode switch.
// - Android Auto: normal audio mode while nobody talks. Call audio while voice flows
//   (the car shows "on call") until the channel has been quiet for a moment.
final class CarVoice {
    private static final Uri CAR_CONNECTION = Uri.parse("content://androidx.car.app.connection");
    private static final Handler handler = new Handler(Looper.getMainLooper());
    private static volatile boolean voiceOn = false; // someone talks, or you talk
    private static volatile boolean talking = false; // you talk (mic in use)
    private static volatile boolean background = true; // the app is not on screen (true until the screen first shows)
    private static volatile Boolean lastCar = null;
    private static volatile Context app;

    private CarVoice() {}

    /** True while the phone is connected to Android Auto (same check as androidx CarConnection). */
    static boolean inCar(Context context) {
        try (Cursor cursor = context.getContentResolver().query(CAR_CONNECTION, new String[] { "CarConnectionState" }, null, null, null)) {
            if (cursor == null || !cursor.moveToFirst()) return false;
            return cursor.getInt(0) > 0;
        } catch (RuntimeException notAvailable) {
            return false;
        }
    }

    /** Called every few seconds; tells the app when Android Auto connects or disconnects. */
    static void poll(Context context) {
        boolean car = inCar(context);
        if (lastCar != null && lastCar == car) return;
        lastCar = car;
        MainActivity.notifyApp(car ? "caron" : "caroff");
        if (car && !voiceOn) AudioRoutePlugin.release(context); // leave call mode while nobody talks
        if (!car && AudioRoutePlugin.radioOn) AudioRoutePlugin.apply(context); // left the car: back to the phone's route
    }

    static boolean car() { return Boolean.TRUE.equals(lastCar); }

    /** In the car with nobody talking: keep normal audio mode (no call shown). */
    static boolean idleInCar() { return car() && !voiceOn; }

    // Nearby mode plays voice as call audio (not media): it needs call mode, or it would play on the earpiece.
    private static volatile boolean nearby = false;

    /** Nearby mode started or stopped. */
    static void setNearby(Context context, boolean on) {
        nearby = on;
        if (on) {
            handler.removeCallbacks(settle);
            if (AudioRoutePlugin.radioOn) AudioRoutePlugin.rerouteSoon(context);
        } else settleLater(context);
    }

    /**
     * Off screen on the phone (or in the car): stay in normal audio mode. Received voice plays as media and the mic
     * works without call mode, so nothing switches when voice starts or you press Talk. The first press after
     * leaving the screen opens the mic a little slower (the phone sets the mic up again for normal mode).
     */
    static boolean quietInBackground(AudioManager audio) {
        return (background || otherAudioPlaying(audio)) && !car() && !nearby;
    }

    /** Another app plays music, a video, a podcast or directions (Android 11+; older phones keep the old behaviour). */
    static boolean otherAudioPlaying(AudioManager audio) {
        if (audio == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return false;
        try {
            for (AudioPlaybackConfiguration config : audio.getActivePlaybackConfigurations()) {
                // Paused or stopped players stay listed; only one that is playing counts. Its state is public only
                // in its text ("state:started", as the system's audio dump shows it).
                String text = config.toString();
                if (text.contains("state:") && !text.contains("state:started")) continue;
                AudioAttributes attributes = config.getAudioAttributes();
                int usage = attributes.getUsage();
                boolean media = usage == AudioAttributes.USAGE_MEDIA || usage == AudioAttributes.USAGE_GAME
                        || usage == AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE;
                // This app's own sound (web view voice and beeps) is marked "unknown" content; Nearby voice is call audio.
                if (media && attributes.getContentType() != AudioAttributes.CONTENT_TYPE_UNKNOWN) return true;
            }
        } catch (RuntimeException ignored) { /* audio service busy: treat as nothing playing */ }
        return false;
    }

    // Another app's audio started or stopped (watched while the radio is on).
    private static volatile boolean lastOther = false;
    private static final Runnable backToCallMode = () -> {
        Context context = app;
        if (context != null && AudioRoutePlugin.radioOn && !background) AudioRoutePlugin.rerouteSoon(context);
    };
    static void otherAudioChanged(Context context) {
        app = context.getApplicationContext();
        boolean other = otherAudioPlaying((AudioManager) app.getSystemService(Context.AUDIO_SERVICE));
        if (other == lastOther) return;
        lastOther = other;
        android.util.Log.i("TalkwaveAudio", "other app audio " + (other ? "playing" : "stopped") + (background ? " (off screen)" : " (on screen)"));
        handler.removeCallbacks(backToCallMode);
        if (other) {
            // Leave call mode at once (not while voice flows: that waits for the channel to go quiet).
            handler.removeCallbacks(settle);
            if (canLeaveCallMode()) handler.post(settle);
        } else if (!background) {
            // On screen: back to call mode for Instant talk, after a moment so a quick pause/skip doesn't switch twice.
            handler.postDelayed(backToCallMode, 3000);
        }
    }

    // Ducking: while voice flows, ask other apps to turn their audio down (Android lowers music by itself).
    private static Object duckRequest; // AudioFocusRequest (Object: not loaded on Android 7)
    private static volatile boolean ducking = false;
    static void duck(Context context, boolean on) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || on == ducking) return;
        AudioManager audio = (AudioManager) context.getApplicationContext().getSystemService(Context.AUDIO_SERVICE);
        if (audio == null) return;
        if (duckRequest == null) {
            duckRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                    .setAudioAttributes(new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                    .setOnAudioFocusChangeListener(change -> { }, handler)
                    .build();
        }
        ducking = on;
        if (on) audio.requestAudioFocus((AudioFocusRequest) duckRequest);
        else audio.abandonAudioFocusRequest((AudioFocusRequest) duckRequest);
    }

    /** Nothing needs call audio right now. Never switches while voice is flowing. */
    private static boolean canLeaveCallMode() {
        if (idleInCar()) return true;
        Context context = app;
        if (context == null || voiceOn || talking) return false;
        return quietInBackground((AudioManager) context.getSystemService(Context.AUDIO_SERVICE));
    }

    // Runs a moment after voice stops or the app leaves the screen, so quick back-and-forth talk keeps its audio mode.
    private static final Runnable settle = () -> {
        Context context = app;
        if (context == null || !AudioRoutePlugin.radioOn || !canLeaveCallMode()) return;
        AudioManager audio = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
        // Our own call mode, or normal mode with our call route still held (the web view can put the mode back to
        // normal by itself when the mic closes, and the route we set stays until cleared: with a Bluetooth headset
        // that keeps its call link open, so other apps' music can't play on it). A real phone call or ringing is left alone.
        int mode = audio == null ? AudioManager.MODE_INVALID : audio.getMode();
        if (mode == AudioManager.MODE_IN_COMMUNICATION || mode == AudioManager.MODE_NORMAL) AudioRoutePlugin.release(context);
    };

    static void settleLater(Context context) {
        app = context.getApplicationContext();
        handler.removeCallbacks(settle);
        if (canLeaveCallMode()) handler.postDelayed(settle, 1500);
    }

    /** The app came on screen (false) or left it (true). Coming back, MainActivity re-applies the route. */
    static void setBackground(Context context, boolean off) {
        background = off;
        handler.removeCallbacks(backToCallMode);
        if (off) settleLater(context);
        else handler.removeCallbacks(settle);
    }

    /** Voice starts or stops: someone talks (on), you talk (talk), or the channel goes quiet. */
    static void voiceActive(Context context, boolean on, boolean talk) {
        voiceOn = on;
        talking = talk;
        app = context.getApplicationContext();
        duck(app, on && !car()); // someone talks or you do (less music in your mic on the loudspeaker); in the car call audio takes over
        handler.removeCallbacks(settle);
        // Call audio for voice in the car. On the phone nothing switches when voice starts (no added delay).
        if (car() && on) AudioRoutePlugin.apply(app);
        else settleLater(app);
    }

}
