package app.talkwave.walkie;

import android.nfc.cardemulation.HostApduService;
import android.os.Bundle;
import java.nio.charset.StandardCharsets;

public class ChannelHceService extends HostApduService {
    static final String PREFS = "talkwave_nfc";
    static final String AID = "A00000024757415645";
    private static final byte[] SELECT = hex("00A4040009" + AID + "00");
    private static final byte[] GET = hex("80CA000000");

    @Override public byte[] processCommandApdu(byte[] command, Bundle extras) {
        if (matches(command, SELECT)) return hex("9000");
        if (matches(command, GET)) {
            android.content.SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
            String channel = System.currentTimeMillis() < prefs.getLong("expires_at", 0L) ? prefs.getString("payload", "") : "";
            if (channel.isEmpty()) return hex("6A82");
            byte[] body = channel.getBytes(StandardCharsets.UTF_8);
            byte[] response = new byte[body.length + 2];
            System.arraycopy(body, 0, response, 0, body.length);
            response[body.length] = (byte) 0x90;
            response[body.length + 1] = 0;
            return response;
        }
        return hex("6D00");
    }

    @Override public void onDeactivated(int reason) { }
    private static boolean matches(byte[] a, byte[] b) {
        if (a == null || a.length != b.length) return false;
        for (int i = 0; i < a.length; i++) if (a[i] != b[i]) return false;
        return true;
    }
    static byte[] hex(String value) {
        byte[] out = new byte[value.length() / 2];
        for (int i = 0; i < out.length; i++) out[i] = (byte) Integer.parseInt(value.substring(i * 2, i * 2 + 2), 16);
        return out;
    }
}
