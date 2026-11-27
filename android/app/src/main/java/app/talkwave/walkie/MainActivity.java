package app.talkwave.walkie;

import android.view.KeyEvent;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    // While the app is in the foreground, the hardware Volume-down key works as push-to-talk:
    // pressing it starts transmitting and releasing it stops. Volume-up still changes the volume.
    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (event.getKeyCode() == KeyEvent.KEYCODE_VOLUME_DOWN && getBridge() != null) {
            if (event.getAction() == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0) {
                getBridge().triggerWindowJSEvent("hardwarepttdown");
            } else if (event.getAction() == KeyEvent.ACTION_UP) {
                getBridge().triggerWindowJSEvent("hardwarepttup");
            }
            return true; // consume so the volume does not change
        }
        return super.dispatchKeyEvent(event);
    }
}
