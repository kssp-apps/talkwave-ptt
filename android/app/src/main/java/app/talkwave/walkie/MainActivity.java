package app.talkwave.walkie;

import android.content.Context;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.os.Build;
import android.view.KeyEvent;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onResume() {
        super.onResume();
        routeVoiceToSpeaker();
    }

    // Voice calls on Android default to the quiet earpiece. A walkie-talkie should play out loud,
    // unless a wired or Bluetooth headset is connected (then Android routes to the headset).
    private void routeVoiceToSpeaker() {
        AudioManager audio = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        if (audio == null) return;
        setVolumeControlStream(AudioManager.STREAM_VOICE_CALL);
        for (AudioDeviceInfo device : audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
            int type = device.getType();
            if (type == AudioDeviceInfo.TYPE_WIRED_HEADSET || type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES
                    || type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP
                    || type == AudioDeviceInfo.TYPE_USB_HEADSET || type == AudioDeviceInfo.TYPE_BLE_HEADSET) {
                return;
            }
        }
        audio.setMode(AudioManager.MODE_IN_COMMUNICATION);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            for (AudioDeviceInfo device : audio.getAvailableCommunicationDevices()) {
                if (device.getType() == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) {
                    audio.setCommunicationDevice(device);
                    return;
                }
            }
        } else {
            audio.setSpeakerphoneOn(true);
        }
    }

    // While the app is in the foreground, the hardware Volume-down key works as push-to-talk:
    // pressing it starts transmitting and releasing it stops. Volume-up still changes the volume.
    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (event.getKeyCode() == KeyEvent.KEYCODE_VOLUME_DOWN && getBridge() != null) {
            if (event.getAction() == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0) {
                routeVoiceToSpeaker();
                getBridge().triggerWindowJSEvent("hardwarepttdown");
            } else if (event.getAction() == KeyEvent.ACTION_UP) {
                getBridge().triggerWindowJSEvent("hardwarepttup");
            }
            return true; // consume so the volume does not change
        }
        return super.dispatchKeyEvent(event);
    }
}
