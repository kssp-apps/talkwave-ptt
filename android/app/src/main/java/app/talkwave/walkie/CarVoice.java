package app.talkwave.walkie;

import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;

// Android Auto support.
// Idle: the phone stays in normal audio mode, so the car does not show an ongoing call.
// Someone talks: voice switches to call audio
// (the car shows "on call") until the channel has been quiet for a moment.
final class CarVoice {
    private static final Uri CAR_CONNECTION = Uri.parse("content://androidx.car.app.connection");
    private static final Handler handler = new Handler(Looper.getMainLooper());
    private static boolean voiceOn = false;
    private static Boolean lastCar = null;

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
        if (!car && AudioRoutePlugin.radioOn) AudioRoutePlugin.apply(context); // left the car: back to the instant-talk route
    }

    static boolean car() { return Boolean.TRUE.equals(lastCar); }

    /** In the car with nobody talking: keep normal audio mode (no call shown). */
    static boolean idleInCar() { return car() && !voiceOn; }

    /** Voice starts (someone talks, or you talk) or the channel goes quiet. */
    static void voiceActive(Context context, boolean on) {
        Context app = context.getApplicationContext();
        handler.removeCallbacksAndMessages(null);
        if (on) {
            voiceOn = true;
            AudioRoutePlugin.apply(app);
        } else {
            voiceOn = false;
            if (!car()) return; // on the phone itself keep the instant-talk audio mode
            handler.postDelayed(() -> { if (!voiceOn) AudioRoutePlugin.release(app); }, 1500);
        }
    }

}
