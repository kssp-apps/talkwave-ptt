package app.talkwave.walkie;

import android.content.Context;
import android.database.Cursor;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;

// When the phone may be in call audio mode while the radio is on.
// Call mode makes the phone act as if a call is going on: Samsung Clock skips alarms ("unable to play during
// call") and Android Auto shows "on call" and holds music. So it is only used where it is needed:
// - App on screen: call mode stays on, so Talk goes live instantly (Instant talk).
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
        return background && !car() && !nearby;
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
        // Only our own call mode: a real phone call (or ringing) is left alone.
        if (audio != null && audio.getMode() == AudioManager.MODE_IN_COMMUNICATION) AudioRoutePlugin.release(context);
    };

    static void settleLater(Context context) {
        app = context.getApplicationContext();
        handler.removeCallbacks(settle);
        if (canLeaveCallMode()) handler.postDelayed(settle, 1500);
    }

    /** The app came on screen (false) or left it (true). Coming back, MainActivity re-applies the route. */
    static void setBackground(Context context, boolean off) {
        background = off;
        if (off) settleLater(context);
        else handler.removeCallbacks(settle);
    }

    /** Voice starts or stops: someone talks (on), you talk (talk), or the channel goes quiet. */
    static void voiceActive(Context context, boolean on, boolean talk) {
        voiceOn = on;
        talking = talk;
        app = context.getApplicationContext();
        handler.removeCallbacks(settle);
        // Call audio for voice in the car. On the phone nothing switches when voice starts (no added delay).
        if (car() && on) AudioRoutePlugin.apply(app);
        else settleLater(app);
    }

}
