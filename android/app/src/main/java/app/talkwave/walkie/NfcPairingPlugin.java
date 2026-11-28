package app.talkwave.walkie;

import android.content.Context;
import android.nfc.NfcAdapter;
import android.nfc.Tag;
import android.nfc.tech.IsoDep;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;

@CapacitorPlugin(name = "NfcPairing")
public class NfcPairingPlugin extends Plugin {
    private static final byte[] SELECT = ChannelHceService.hex("00A4040009" + ChannelHceService.AID + "00");
    private static final byte[] GET = ChannelHceService.hex("80CA000000");
    private NfcAdapter adapter;

    @Override public void load() { adapter = NfcAdapter.getDefaultAdapter(getContext()); }

    @PluginMethod public void getStatus(PluginCall call) {
        JSObject result = new JSObject();
        boolean available = adapter != null && getContext().getPackageManager().hasSystemFeature(android.content.pm.PackageManager.FEATURE_NFC_HOST_CARD_EMULATION);
        result.put("available", available);
        result.put("enabled", adapter != null && adapter.isEnabled());
        call.resolve(result);
    }

    @PluginMethod public void startSharing(PluginCall call) {
        if (!ready(call)) return;
        String name = call.getString("name", "Channel").replace("\n", " ").replace("\r", " ").trim();
        String code = call.getString("code", "").replace("\n", "").replace("\r", "").trim();
        if (code.replace("-", "").length() < 6) { call.reject("Channel code is invalid."); return; }
        // Reader mode disables card emulation on this device. Always leave scan mode
        // before advertising a channel so the phone can act as the NFC tag.
        ((MainActivity) getActivity()).stopNfcReader();
        getContext().getSharedPreferences(ChannelHceService.PREFS, Context.MODE_PRIVATE).edit()
                .putString("payload", name + "\n" + code)
                .putLong("expires_at", System.currentTimeMillis() + 45_000L).apply();
        call.resolve();
    }

    @PluginMethod public void startScanning(PluginCall call) {
        if (!ready(call)) return;
        ((MainActivity) getActivity()).startNfcReader();
        call.resolve();
    }

    @PluginMethod public void stop(PluginCall call) {
        if (getActivity() instanceof MainActivity) ((MainActivity) getActivity()).stopNfcReader();
        getContext().getSharedPreferences(ChannelHceService.PREFS, Context.MODE_PRIVATE).edit().remove("payload").apply();
        call.resolve();
    }

    private boolean ready(PluginCall call) {
        if (!(getActivity() instanceof MainActivity) || adapter == null || !getContext().getPackageManager().hasSystemFeature(android.content.pm.PackageManager.FEATURE_NFC_HOST_CARD_EMULATION)) { call.reject("NFC channel pairing needs a phone with NFC card emulation support."); return false; }
        if (!adapter.isEnabled()) { call.reject("Turn on NFC in Android settings and try again."); return false; }
        return true;
    }

    static void readTag(Tag tag, MainActivity activity) {
        IsoDep iso = IsoDep.get(tag);
        if (iso == null) { activity.emitNfcError("This NFC device cannot share a Talkwave channel."); return; }
        new Thread(() -> {
            try {
                iso.connect(); iso.setTimeout(5000);
                byte[] selected = iso.transceive(SELECT);
                if (!success(selected)) throw new IllegalStateException("The other phone is not sharing a channel yet.");
                byte[] response = iso.transceive(GET);
                if (!success(response) || response.length <= 2) throw new IllegalStateException("No Talkwave channel was shared.");
                String value = new String(response, 0, response.length - 2, StandardCharsets.UTF_8);
                String[] parts = value.split("\n", 2);
                if (parts.length != 2 || parts[1].length() < 6) throw new IllegalStateException("The shared channel details were invalid.");
                activity.emitNfcChannel(parts[0], parts[1]);
            } catch (Exception error) { activity.emitNfcError(error.getMessage() == null ? "NFC pairing failed. Hold the phones together and try again." : error.getMessage()); }
            finally { try { iso.close(); } catch (Exception ignored) { } }
        }, "Talkwave-NFC").start();
    }

    private static boolean success(byte[] response) {
        return response != null && response.length >= 2 && response[response.length - 2] == (byte) 0x90 && response[response.length - 1] == 0;
    }
}
