package app.talkwave.walkie;

import android.Manifest;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.AudioTrack;
import android.media.MediaRecorder;
import android.os.Build;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.google.android.gms.nearby.Nearby;
import com.google.android.gms.nearby.connection.AdvertisingOptions;
import com.google.android.gms.nearby.connection.ConnectionInfo;
import com.google.android.gms.nearby.connection.ConnectionLifecycleCallback;
import com.google.android.gms.nearby.connection.ConnectionOptions;
import com.google.android.gms.nearby.connection.ConnectionResolution;
import com.google.android.gms.nearby.connection.ConnectionType;
import com.google.android.gms.nearby.connection.ConnectionsClient;
import com.google.android.gms.nearby.connection.DiscoveredEndpointInfo;
import com.google.android.gms.nearby.connection.DiscoveryOptions;
import com.google.android.gms.nearby.connection.EndpointDiscoveryCallback;
import com.google.android.gms.nearby.connection.Payload;
import com.google.android.gms.nearby.connection.PayloadCallback;
import com.google.android.gms.nearby.connection.PayloadTransferUpdate;
import com.google.android.gms.nearby.connection.Strategy;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

/** Android nearby voice transport. No IP network, Supabase, or TURN service is used while active. */
@CapacitorPlugin(name = "OfflineRadio", permissions = {
        @Permission(alias = "nearbyLegacy", strings = {
                Manifest.permission.ACCESS_COARSE_LOCATION,
                Manifest.permission.BLUETOOTH,
                Manifest.permission.BLUETOOTH_ADMIN
        }),
        @Permission(alias = "nearbyQ", strings = {
                Manifest.permission.ACCESS_COARSE_LOCATION,
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.BLUETOOTH,
                Manifest.permission.BLUETOOTH_ADMIN
        }),
        @Permission(alias = "nearbyS", strings = {
                Manifest.permission.ACCESS_COARSE_LOCATION,
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.BLUETOOTH_ADVERTISE,
                Manifest.permission.BLUETOOTH_CONNECT,
                Manifest.permission.BLUETOOTH_SCAN
        }),
        @Permission(alias = "nearbyT", strings = {
                Manifest.permission.BLUETOOTH_ADVERTISE,
                Manifest.permission.BLUETOOTH_CONNECT,
                Manifest.permission.BLUETOOTH_SCAN,
                Manifest.permission.NEARBY_WIFI_DEVICES
        }),
        @Permission(alias = "microphone", strings = { Manifest.permission.RECORD_AUDIO })
})
public class OfflineRadioPlugin extends Plugin {
    private static final String SERVICE_ID = "app.talkwave.walkie.offline";
    private static final int SAMPLE_RATE = 8000;
    private static final int FRAME_SAMPLES = 160; // 20 ms of G.711 μ-law speech.
    private static final int HEADER_SIZE = 17;
    private static final int MAX_HOPS = 4;
    private final Set<String> endpoints = ConcurrentHashMap.newKeySet();
    private final Set<String> requested = ConcurrentHashMap.newKeySet();
    private final Set<String> seen = ConcurrentHashMap.newKeySet();
    private final ArrayDeque<String> seenOrder = new ArrayDeque<>();
    private final Map<String, String> speakers = new ConcurrentHashMap<>();
    private final Map<Long, String> peerNames = new ConcurrentHashMap<>();
    private final AtomicBoolean recording = new AtomicBoolean(false);
    private final AtomicInteger sequence = new AtomicInteger();
    private final ConnectionOptions offlineConnectionOptions = new ConnectionOptions.Builder()
            .setLowPower(true)
            .setConnectionType(ConnectionType.NON_DISRUPTIVE)
            .build();
    private ConnectionsClient client;
    private String roomTag;
    private String peerId;
    private String displayName = "Guest";
    private long originId;
    private Thread audioThread;
    private AudioRecord recorder;
    private android.media.audiofx.AcousticEchoCanceler echoOff; // held so the canceller stays off while recording

    @PluginMethod
    public void start(PluginCall call) {
        String nearbyPermission = Build.VERSION.SDK_INT >= 33 ? "nearbyT" : Build.VERSION.SDK_INT >= 31 ? "nearbyS" : Build.VERSION.SDK_INT >= 29 ? "nearbyQ" : "nearbyLegacy";
        if (getPermissionState(nearbyPermission) != PermissionState.GRANTED) {
            requestPermissionForAlias(nearbyPermission, call, "startPermissionResult");
            return;
        }
        String code = call.getString("channelCode", "").trim().toLowerCase(java.util.Locale.ROOT);
        if (code.length() < 6) { call.reject("This channel code is too short for nearby mode."); return; }
        try {
            roomTag = hash(code).substring(0, 24);
        } catch (Exception error) { call.reject("Couldn't prepare the nearby channel."); return; }
        displayName = call.getString("name", "Guest").trim();
        if (displayName.isEmpty()) displayName = "Guest";
        if (displayName.length() > 32) displayName = displayName.substring(0, 32);
        originId = new SecureRandom().nextLong();
        // A fixed-width unsigned representation gives both phones the same stable
        // ordering for this session, so only one side initiates each peer link.
        peerId = String.format(Locale.US, "%016x", originId);
        sequence.set(0);
        client = Nearby.getConnectionsClient(getContext());
        AdvertisingOptions advertising = new AdvertisingOptions.Builder().setStrategy(Strategy.P2P_CLUSTER).build();
        DiscoveryOptions discovery = new DiscoveryOptions.Builder().setStrategy(Strategy.P2P_CLUSTER).build();
        client.startAdvertising(endpointName(), SERVICE_ID, lifecycle, advertising)
                .continueWithTask(task -> {
                    if (!task.isSuccessful()) throw task.getException();
                    return client.startDiscovery(SERVICE_ID, discoveryCallback, discovery);
                }).addOnSuccessListener(ignored -> {
                    JSObject result = new JSObject(); result.put("state", "searching"); volumeKeys(android.media.AudioManager.STREAM_VOICE_CALL); call.resolve(result); emitState("searching");
                }).addOnFailureListener(error -> { stopNetwork(); call.reject("Nearby radio couldn't start: " + error.getMessage()); });
    }

    @PermissionCallback
    private void startPermissionResult(PluginCall call) {
        String alias = Build.VERSION.SDK_INT >= 33 ? "nearbyT" : Build.VERSION.SDK_INT >= 31 ? "nearbyS" : Build.VERSION.SDK_INT >= 29 ? "nearbyQ" : "nearbyLegacy";
        if (getPermissionState(alias) == PermissionState.GRANTED) start(call);
        else call.reject("Nearby devices permission is needed for nearby mode.");
    }

    @PermissionCallback
    private void transmitPermissionResult(PluginCall call) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) transmit(call);
        else call.reject("Microphone permission is needed to talk.");
    }

    // SPKR / MUTE key.
    private volatile boolean muted = false;
    @PluginMethod
    public void setMuted(PluginCall call) {
        muted = Boolean.TRUE.equals(call.getBoolean("on", false));
        call.resolve();
    }

    // Nearby voice plays as call audio, internet voice as media audio: the volume keys follow the one in use.
    private void volumeKeys(int stream) {
        AudioRoutePlugin.volumeStream = stream;
        CarVoice.setNearby(getContext(), stream == android.media.AudioManager.STREAM_VOICE_CALL);
        if (getActivity() != null) getActivity().runOnUiThread(() -> { if (getActivity() != null) getActivity().setVolumeControlStream(stream); });
    }

    @PluginMethod
    public void stop(PluginCall call) {
        stopNetwork();
        stopAudio();
        stopPlayer();
        volumeKeys(android.media.AudioManager.STREAM_MUSIC);
        JSObject result = new JSObject(); result.put("state", "off"); call.resolve(result); emitState("off");
    }

    @PluginMethod
    public void transmit(PluginCall call) {
        boolean on = call.getBoolean("on", false);
        if (on && client == null) { call.reject("Start nearby mode first."); return; }
        if (on && getPermissionState("microphone") != PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call, "transmitPermissionResult");
            return;
        }
        if (on) {
            if (!startAudio()) { call.reject("Couldn't open nearby microphone audio on this device."); return; }
        } else stopAudio();
        byte kind = (byte) (on ? 2 : 3);
        byte[] name = on ? displayName.getBytes(StandardCharsets.UTF_8) : new byte[0];
        sendPacket(makePacket(kind, sequence.incrementAndGet(), MAX_HOPS, name));
        JSObject result = new JSObject(); result.put("transmitting", on); call.resolve(result);
    }

    private final EndpointDiscoveryCallback discoveryCallback = new EndpointDiscoveryCallback() {
        @Override public void onEndpointFound(String id, DiscoveredEndpointInfo info) {
            String remotePeerId = endpointPeerId(info.getEndpointName());
            if (remotePeerId == null || peerId.compareTo(remotePeerId) >= 0) return;
            if (endpoints.contains(id) || !requested.add(id)) return;
            // The remote side receives this value in ConnectionInfo.getEndpointName();
            // keep it in the same format as the advertised name so it can validate
            // the room and peer before accepting the connection.
            client.requestConnection(endpointName(), id, lifecycle, offlineConnectionOptions)
                    .addOnFailureListener(error -> requested.remove(id));
        }
        @Override public void onEndpointLost(String id) { requested.remove(id); }
    };

    private final ConnectionLifecycleCallback lifecycle = new ConnectionLifecycleCallback() {
        @Override public void onConnectionInitiated(String id, ConnectionInfo info) {
            if (endpointPeerId(info.getEndpointName()) != null) client.acceptConnection(id, payloadCallback);
            else client.rejectConnection(id);
        }
        @Override public void onConnectionResult(String id, ConnectionResolution result) {
            requested.remove(id);
            if (result.getStatus().isSuccess()) {
                endpoints.add(id);
                byte[] hello = makePacket((byte) 4, sequence.incrementAndGet(), MAX_HOPS, displayName.getBytes(StandardCharsets.UTF_8));
                remember(originId + ":" + sequence.get() + ":4");
                client.sendPayload(id, Payload.fromBytes(hello));
                emitState("connected");
            }
            else { client.disconnectFromEndpoint(id); emitState("searching"); }
        }
        @Override public void onDisconnected(String id) {
            endpoints.remove(id); requested.remove(id); emitState(endpoints.isEmpty() ? "searching" : "connected");
        }
    };

    private final PayloadCallback payloadCallback = new PayloadCallback() {
        @Override public void onPayloadReceived(String endpoint, Payload payload) {
            if (payload.getType() != Payload.Type.BYTES) return;
            byte[] bytes = payload.asBytes();
            if (bytes == null || bytes.length < HEADER_SIZE || bytes[0] != 0x54 || bytes[1] != 0x57 || bytes[2] != 1) return;
            processPacket(endpoint, bytes);
        }
        @Override public void onPayloadTransferUpdate(String endpoint, PayloadTransferUpdate update) { }
    };

    private void processPacket(String from, byte[] packet) {
        ByteBuffer header = ByteBuffer.wrap(packet).order(ByteOrder.BIG_ENDIAN);
        header.position(3);
        byte kind = header.get();
        long origin = header.getLong();
        int seq = header.getInt();
        int hops = header.get() & 0xff;
        String key = origin + ":" + seq + ":" + kind;
        if (!remember(key)) return;
        byte[] body = new byte[packet.length - HEADER_SIZE];
        System.arraycopy(packet, HEADER_SIZE, body, 0, body.length);

        if (kind == 4) {
            peerNames.put(origin, new String(body, StandardCharsets.UTF_8));
            emitState("connected");
        } else if (kind == 2 || kind == 3) {
            String who = Long.toUnsignedString(origin, 36);
            if (kind == 2) speakers.put(who, new String(body, StandardCharsets.UTF_8));
            else speakers.remove(who);
            JSObject event = new JSObject(); event.put("id", who); event.put("name", speakers.getOrDefault(who, "Guest")); event.put("on", kind == 2);
            notifyListeners("talker", event);
        } else if (kind == 1 && body.length > 0) {
            playFrame(body);
        } else return;

        // Explicit hop-by-hop relay makes the Nearby cluster useful beyond one direct link.
        if (hops > 0 && !endpoints.isEmpty()) {
            packet[16] = (byte) (hops - 1);
            List<String> peers = new ArrayList<>(endpoints); peers.remove(from);
            if (!peers.isEmpty()) client.sendPayload(peers, Payload.fromBytes(packet));
        }
    }

    private boolean remember(String key) {
        synchronized (seenOrder) {
            if (!seen.add(key)) return false;
            seenOrder.addLast(key);
            while (seenOrder.size() > 2048) seen.remove(seenOrder.removeFirst());
            return true;
        }
    }

    private void sendPacket(byte[] packet) {
        if (client == null || endpoints.isEmpty()) return;
        ByteBuffer header = ByteBuffer.wrap(packet).order(ByteOrder.BIG_ENDIAN); header.position(4);
        long origin = header.getLong(); int seq = header.getInt(); byte kind = packet[3];
        remember(origin + ":" + seq + ":" + kind);
        client.sendPayload(new ArrayList<>(endpoints), Payload.fromBytes(packet));
    }

    private byte[] makePacket(byte kind, int seq, int hops, byte[] body) {
        ByteBuffer b = ByteBuffer.allocate(HEADER_SIZE + body.length).order(ByteOrder.BIG_ENDIAN);
        b.put((byte) 0x54).put((byte) 0x57).put((byte) 1).put(kind).putLong(originId).putInt(seq).put((byte) hops).put(body);
        return b.array();
    }

    private boolean startAudio() {
        if (!recording.compareAndSet(false, true)) return true;
        int min = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
        if (min <= 0) { recording.set(false); return false; }
        if (getContext().checkSelfPermission(Manifest.permission.RECORD_AUDIO) != android.content.pm.PackageManager.PERMISSION_GRANTED) { recording.set(false); return false; }
        try {
            recorder = new AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION, SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, Math.max(min, FRAME_SAMPLES * 4));
        } catch (SecurityException | IllegalArgumentException error) { recorder = null; recording.set(false); return false; }
        if (recorder.getState() != AudioRecord.STATE_INITIALIZED) { recorder.release(); recorder = null; recording.set(false); return false; }
        // No echo cancellation: push to talk is one way at a time. The call-style source stays for headset mics.
        try { if (android.media.audiofx.AcousticEchoCanceler.isAvailable()) { android.media.audiofx.AcousticEchoCanceler aec = android.media.audiofx.AcousticEchoCanceler.create(recorder.getAudioSessionId()); if (aec != null) { aec.setEnabled(false); echoOff = aec; } } } catch (Exception ignored) { }
        try { recorder.startRecording(); }
        catch (Exception error) { recorder.release(); recorder = null; recording.set(false); return false; }
        AudioRecord input = recorder;
        audioThread = new Thread(() -> {
            short[] samples = new short[FRAME_SAMPLES]; byte[] encoded = new byte[FRAME_SAMPLES];
            while (recording.get() && !Thread.currentThread().isInterrupted()) {
                int count = 0;
                while (count < samples.length && recording.get()) {
                    int n = input.read(samples, count, samples.length - count);
                    if (n < 0) { notifyError("Microphone capture stopped."); recording.set(false); break; }
                    count += n;
                }
                if (count != samples.length || !recording.get()) break;
                for (int i = 0; i < count; i++) encoded[i] = encodeMuLaw(samples[i]);
                sendPacket(makePacket((byte) 1, sequence.incrementAndGet(), MAX_HOPS, encoded));
            }
        }, "Talkwave-offline-audio");
        audioThread.start();
        return true;
    }

    private void stopAudio() {
        recording.set(false);
        AudioRecord input = recorder; recorder = null;
        if (input != null) { try { input.stop(); } catch (Exception ignored) { } }
        Thread t = audioThread; audioThread = null;
        if (t != null) { t.interrupt(); try { t.join(250); } catch (InterruptedException e) { Thread.currentThread().interrupt(); } }
        if (input != null) input.release();
        android.media.audiofx.AcousticEchoCanceler aec = echoOff; echoOff = null;
        if (aec != null) { try { aec.release(); } catch (Exception ignored) { } }
    }

    // Nearby voice plays on its own thread, not on the main thread where Nearby hands over packets: a busy main
    // thread (screen, route or volume work) can no longer break the voice or push it behind. A short cushion
    // (40 ms) is gathered when a talk starts, and when more than 120 ms piles up the oldest is dropped, so the voice
    // stays real time even when packets arrive in bursts.
    private static final int CUSHION_FRAMES = 2;
    private static final int MAX_QUEUED_FRAMES = 6;
    private final java.util.concurrent.LinkedBlockingDeque<byte[]> playQueue = new java.util.concurrent.LinkedBlockingDeque<>();
    private volatile Thread playThread;
    private volatile AudioTrack playTrack;
    private volatile long playWritten = 0; // samples written to playTrack
    private final java.util.concurrent.atomic.AtomicLong framesIn = new java.util.concurrent.atomic.AtomicLong(), framesDropped = new java.util.concurrent.atomic.AtomicLong(), breaks = new java.util.concurrent.atomic.AtomicLong();
    private volatile int mostQueued = 0;

    private synchronized void stopPlayer() {
        Thread t = playThread; playThread = null;
        if (t != null) { t.interrupt(); try { t.join(300); } catch (InterruptedException e) { Thread.currentThread().interrupt(); } }
        playQueue.clear();
    }

    private void playFrame(byte[] muLaw) {
        if (muted) return;
        framesIn.incrementAndGet();
        playQueue.offerLast(muLaw);
        int queued = playQueue.size();
        if (queued > mostQueued) mostQueued = queued;
        // Fallen behind (packets came in a burst): drop the oldest audio, back to the cushion.
        if (queued > MAX_QUEUED_FRAMES) while (playQueue.size() > CUSHION_FRAMES && playQueue.pollFirst() != null) framesDropped.incrementAndGet();
        if (playThread == null) startPlayer();
    }

    private synchronized void startPlayer() {
        if (playThread != null) return;
        Thread t = new Thread(this::playLoop, "Talkwave-nearby-play");
        t.setPriority(Thread.MAX_PRIORITY);
        playThread = t;
        t.start();
    }

    private AudioTrack buildTrack() {
        int min = AudioTrack.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT);
        if (min <= 0) return null;
        try {
            AudioTrack.Builder builder = new AudioTrack.Builder()
                    .setAudioAttributes(new android.media.AudioAttributes.Builder()
                            .setUsage(android.media.AudioAttributes.USAGE_VOICE_COMMUNICATION) // call audio, as before
                            .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SPEECH).build())
                    .setAudioFormat(new AudioFormat.Builder().setSampleRate(SAMPLE_RATE)
                            .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
                    .setBufferSizeInBytes(Math.max(min, FRAME_SAMPLES * 2 * 3))
                    .setTransferMode(AudioTrack.MODE_STREAM);
            if (Build.VERSION.SDK_INT >= 26) builder.setPerformanceMode(AudioTrack.PERFORMANCE_MODE_LOW_LATENCY);
            AudioTrack track = builder.build();
            if (track.getState() == AudioTrack.STATE_INITIALIZED) return track;
            track.release();
        } catch (Exception ignored) { }
        return null;
    }

    private void playLoop() {
        AudioTrack track = buildTrack();
        if (track == null) { playThread = null; return; }
        playTrack = track; playWritten = 0;
        int minBytes = AudioTrack.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT);
        long fillSamples = Math.max(FRAME_SAMPLES * 2L, minBytes / 2); // at least 40 ms, or what the phone needs
        try {
            track.play();
            byte[] pcm = new byte[FRAME_SAMPLES * 2];
            boolean idle = true;
            long lastFrame = 0, behindSince = 0;
            while (playThread == Thread.currentThread()) {
                byte[] frame;
                if (idle) {
                    frame = playQueue.pollFirst(1, java.util.concurrent.TimeUnit.SECONDS);
                    if (frame == null) continue;
                    long gap = android.os.SystemClock.elapsedRealtime() - lastFrame;
                    if (lastFrame > 0 && gap < 1000) breaks.incrementAndGet(); // voice stopped and came back within a talk
                    long until = android.os.SystemClock.elapsedRealtime() + 20L * CUSHION_FRAMES;
                    while (playQueue.size() < CUSHION_FRAMES - 1 && android.os.SystemClock.elapsedRealtime() < until) Thread.sleep(4);
                    idle = false;
                } else {
                    frame = playQueue.pollFirst(60, java.util.concurrent.TimeUnit.MILLISECONDS);
                    if (frame == null) { idle = true; continue; }
                }
                lastFrame = android.os.SystemClock.elapsedRealtime();
                // Still behind after a burst (more than the cushion waiting for 400 ms): catch up to the cushion.
                if (playQueue.size() > CUSHION_FRAMES) {
                    if (behindSince == 0) behindSince = lastFrame;
                    else if (lastFrame - behindSince > 400) {
                        while (playQueue.size() > CUSHION_FRAMES - 1 && playQueue.pollFirst() != null) framesDropped.incrementAndGet();
                        behindSince = 0;
                    }
                } else behindSince = 0;
                if (muted) continue;
                int n = Math.min(frame.length, FRAME_SAMPLES);
                for (int i = 0; i < n; i++) { short sample = decodeMuLaw(frame[i]); pcm[i * 2] = (byte) sample; pcm[i * 2 + 1] = (byte) (sample >> 8); }
                // Keep the speaker buffer at its minimum fill: any backlog waits in the queue, where it is trimmed.
                while (playThread == Thread.currentThread() && playWritten - (track.getPlaybackHeadPosition() & 0xffffffffL) > fillSamples) Thread.sleep(2);
                int w = track.write(pcm, 0, n * 2);
                if (w > 0) playWritten += w / 2;
            }
        } catch (InterruptedException ignored) {
        } finally {
            playTrack = null;
            try { track.pause(); track.flush(); track.stop(); } catch (Exception ignored) { }
            track.release();
        }
    }

    /** Diagnostics: how nearby voice is playing (frames heard, dropped to stay real time, breaks, delay now). */
    @PluginMethod
    public void stats(PluginCall call) {
        JSObject r = new JSObject();
        r.put("peers", endpoints.size()); r.put("framesIn", framesIn.get()); r.put("dropped", framesDropped.get());
        r.put("breaks", breaks.get()); r.put("mostQueuedMs", mostQueued * 20); r.put("delayMs", playDelayMs());
        call.resolve(r);
    }

    /** Audio queued and in the speaker buffer right now, in ms. */
    private int playDelayMs() {
        AudioTrack t = playTrack;
        long inTrack = 0;
        if (t != null) { try { inTrack = Math.max(0, playWritten - (t.getPlaybackHeadPosition() & 0xffffffffL)); } catch (Exception ignored) { } }
        return (int) ((inTrack * 1000 / SAMPLE_RATE) + playQueue.size() * 20L);
    }

    // Test builds only: play a tone through the nearby player as if packets came in, with an optional stall of the
    // main thread, and report the delay. Not available in release builds.
    @PluginMethod
    public void testFeed(PluginCall call) {
        if ((getContext().getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) == 0) { call.reject("Not available."); return; }
        int frames = call.getInt("frames", 150), stallAt = call.getInt("stallAt", -1), stallMs = call.getInt("stallMs", 0);
        boolean legacy = Boolean.TRUE.equals(call.getBoolean("legacy", false));
        android.os.Handler main = new android.os.Handler(android.os.Looper.getMainLooper());
        byte[] tone = new byte[FRAME_SAMPLES];
        for (int i = 0; i < FRAME_SAMPLES; i++) tone[i] = encodeMuLaw((short) (8000 * Math.sin(2 * Math.PI * 500 * i / SAMPLE_RATE)));
        final AudioTrack[] old = new AudioTrack[1]; final long[] oldWritten = new long[1];
        if (legacy) {
            int min = AudioTrack.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT);
            old[0] = new AudioTrack(android.media.AudioManager.STREAM_VOICE_CALL, SAMPLE_RATE, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT, Math.max(min, SAMPLE_RATE), AudioTrack.MODE_STREAM);
            old[0].play();
        }
        long start = android.os.SystemClock.uptimeMillis();
        List<Integer> delays = new ArrayList<>();
        for (int k = 0; k < frames; k++) {
            final int i = k;
            main.postAtTime(() -> {
                if (i == stallAt && stallMs > 0) android.os.SystemClock.sleep(stallMs); // the main thread is busy
                if (legacy) { // 2.1.2 and older: decode and write on the main thread into a 500 ms buffer
                    byte[] pcm = new byte[FRAME_SAMPLES * 2];
                    for (int j = 0; j < FRAME_SAMPLES; j++) { short v = decodeMuLaw(tone[j]); pcm[j * 2] = (byte) v; pcm[j * 2 + 1] = (byte) (v >> 8); }
                    old[0].write(pcm, 0, pcm.length); oldWritten[0] += FRAME_SAMPLES;
                } else playFrame(tone);
                if (i % 10 == 9) delays.add(legacy ? (int) ((oldWritten[0] - (old[0].getPlaybackHeadPosition() & 0xffffffffL)) * 1000 / SAMPLE_RATE) : playDelayMs());
            }, start + 20L * k);
        }
        main.postAtTime(() -> {
            if (old[0] != null) { old[0].stop(); old[0].release(); }
            JSObject r = new JSObject(); r.put("delays", new org.json.JSONArray(delays)); r.put("dropped", framesDropped.get()); r.put("breaks", breaks.get());
            call.resolve(r);
        }, start + 20L * frames + 400);
    }

    private void stopNetwork() {
        ConnectionsClient c = client; client = null;
        if (c != null) { c.stopAdvertising(); c.stopDiscovery(); c.stopAllEndpoints(); }
        endpoints.clear(); requested.clear(); speakers.clear(); peerNames.clear(); seen.clear();
        synchronized (seenOrder) { seenOrder.clear(); }
    }

    private void emitState(String state) {
        JSObject data = new JSObject(); data.put("state", state); data.put("count", endpoints.size());
        List<JSObject> people = new ArrayList<>(); speakers.forEach((id, name) -> { JSObject p = new JSObject(); p.put("id", id); p.put("name", name); people.add(p); });
        data.put("speakers", new org.json.JSONArray(people)); // a plain List would reach the app as text
        List<JSObject> members = new ArrayList<>();
        JSObject self = new JSObject(); self.put("id", "offline-self"); self.put("name", displayName); self.put("self", true); members.add(self);
        peerNames.forEach((id, name) -> { JSObject p = new JSObject(); p.put("id", Long.toUnsignedString(id, 36)); p.put("name", name); p.put("self", false); members.add(p); });
        data.put("members", new org.json.JSONArray(members)); data.put("count", peerNames.size()); notifyListeners("offlineState", data);
    }

    private void notifyError(String message) { JSObject data = new JSObject(); data.put("message", message); notifyListeners("offlineError", data); }

    private String endpointName() { return "TW1:" + roomTag + ":" + peerId; }

    private String endpointPeerId(String name) {
        String prefix = "TW1:" + roomTag + ":";
        if (name == null || !name.startsWith(prefix)) return null;
        String id = name.substring(prefix.length());
        return id.matches("[0-9a-f]{16}") && !id.equals(peerId) ? id : null;
    }

    private static String hash(String value) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8));
        return Base64.encodeToString(digest, Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
    }

    private static byte encodeMuLaw(short pcm) {
        final int BIAS = 0x84, CLIP = 32635;
        int sign = (pcm >> 8) & 0x80; int sample = Math.abs((int) pcm);
        if (sample > CLIP) sample = CLIP; sample += BIAS;
        int exponent = 7; for (int mask = 0x4000; exponent > 0 && (sample & mask) == 0; exponent--, mask >>= 1) { }
        int mantissa = (sample >> (exponent + 3)) & 0x0f;
        return (byte) ~(sign | (exponent << 4) | mantissa);
    }

    private static short decodeMuLaw(byte value) {
        int u = (~value) & 0xff; int t = ((u & 0x0f) << 3) + 0x84; t <<= (u & 0x70) >> 4;
        return (short) ((u & 0x80) != 0 ? 0x84 - t : t - 0x84);
    }

    @Override protected void handleOnDestroy() { stopNetwork(); stopAudio(); stopPlayer(); super.handleOnDestroy(); }
}
