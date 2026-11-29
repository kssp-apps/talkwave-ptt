package app.talkwave.walkie;

import android.content.Context;
import android.content.SharedPreferences;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.os.Build;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

// Lets the app switch received voice between the loudspeaker and the earpiece.
// A connected wired or Bluetooth headset always takes priority.
@CapacitorPlugin(name = "AudioRoute")
public class AudioRoutePlugin extends Plugin {
    private static final String PREFS = "talkwave";
    private static final String KEY_SPEAKER = "speaker";

    static boolean speakerPreferred(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY_SPEAKER, true);
    }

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

    // Radio off: give the phone's audio back to normal so other apps sound as usual.
    static void release(Context context) {
        AudioManager audio = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
        if (audio == null) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) audio.clearCommunicationDevice();
        else { audio.setBluetoothScoOn(false); audio.stopBluetoothSco(); audio.setSpeakerphoneOn(false); }
        audio.setMode(AudioManager.MODE_NORMAL);
    }

    // Applies the saved choice. Returns the route in use: "bluetooth", "headset", "speaker" or "earpiece".
    // A Bluetooth headset is used for both voice out and its microphone whenever one is connected.
    static String apply(Context context) {
        AudioManager audio = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
        if (audio == null) return "speaker";
        if (CarVoice.idleInCar()) return "car"; // call audio only while voice is flowing
        audio.setMode(AudioManager.MODE_IN_COMMUNICATION);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            AudioDeviceInfo bluetooth = null, wired = null, speakerDevice = null, earpiece = null;
            for (AudioDeviceInfo device : audio.getAvailableCommunicationDevices()) {
                int type = device.getType();
                if (type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || type == AudioDeviceInfo.TYPE_BLE_HEADSET) bluetooth = device;
                else if (type == AudioDeviceInfo.TYPE_WIRED_HEADSET || type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES || type == AudioDeviceInfo.TYPE_USB_HEADSET) wired = device;
                else if (type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) speakerDevice = device;
                else if (type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE) earpiece = device;
            }
            if (bluetooth != null) { audio.setCommunicationDevice(bluetooth); return "bluetooth"; }
            if (wired != null) { audio.setCommunicationDevice(wired); return "headset"; }
            boolean speaker = speakerPreferred(context);
            if (!speaker && earpiece != null) { audio.setCommunicationDevice(earpiece); return "earpiece"; }
            if (speakerDevice != null) audio.setCommunicationDevice(speakerDevice);
            return "speaker"; // also when the device has no earpiece (tablets, some foldables)
        }
        // Android 11 and older
        boolean bluetoothAvailable = false;
        for (AudioDeviceInfo device : audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
            if (device.getType() == AudioDeviceInfo.TYPE_BLUETOOTH_SCO) bluetoothAvailable = true;
        }
        if (bluetoothAvailable) {
            audio.setSpeakerphoneOn(false);
            audio.startBluetoothSco();
            audio.setBluetoothScoOn(true);
            return "bluetooth";
        }
        if (headsetConnected(audio)) { audio.setSpeakerphoneOn(false); return "headset"; }
        boolean speaker = speakerPreferred(context);
        audio.setSpeakerphoneOn(speaker);
        return speaker ? "speaker" : "earpiece";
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

    @PluginMethod
    public void setSpeaker(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", true));
        SharedPreferences prefs = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        prefs.edit().putBoolean(KEY_SPEAKER, on).apply();
        JSObject result = new JSObject();
        result.put("route", apply(getContext()));
        call.resolve(result);
    }

    @PluginMethod
    public void getRoute(PluginCall call) {
        JSObject result = new JSObject();
        result.put("speaker", speakerPreferred(getContext()));
        result.put("route", apply(getContext()));
        call.resolve(result);
    }

    @PluginMethod
    public void setTalking(PluginCall call) {
        TalkwaveService.setTalking(getContext(), Boolean.TRUE.equals(call.getBoolean("on", false)));
        call.resolve();
    }

    // Android Auto: someone started or stopped talking.
    @PluginMethod
    public void voiceActive(PluginCall call) {
        CarVoice.voiceActive(getContext(), Boolean.TRUE.equals(call.getBoolean("on", false)));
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
        if (on) {
            result.put("running", TalkwaveService.start(getContext(), call.getString("channel", "your channel")));
            result.put("route", apply(getContext())); // back to voice routing after a power cycle
        }
        else { TalkwaveService.stop(getContext()); result.put("running", false); }
        call.resolve(result);
    }
}
