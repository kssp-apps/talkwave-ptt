(() => {
  const config = window.TALKWAVE_CONFIG || {};
  let client;
  let activeChannel;
  let clientId;
  let callbacks = {};
  let sdkPromise;
  let roomConnected = false;
  let talkingStream;
  let peerConnections = new Map();
  let remoteAudio = new Map();
  let pendingCandidates = new Map();
  let talkGeneration = 0;
  let audibleIds = new Set();

  function setAudible(ids) {
    audibleIds = new Set(ids);
    remoteAudio.forEach((audio, id) => { audio.muted = !audibleIds.has(id); });
  }

  const configured = () => Boolean(config.supabaseUrl && config.supabasePublishableKey);

  function loadSdk() {
    if (window.supabase?.createClient) return Promise.resolve(window.supabase);
    if (sdkPromise) return sdkPromise;
    sdkPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "vendor/supabase.js"; // bundled copy, no third-party CDN at runtime
      script.async = true;
      script.onload = () => window.supabase?.createClient ? resolve(window.supabase) : reject(new Error("Supabase client did not load."));
      script.onerror = () => reject(new Error("Couldn’t load the realtime client."));
      document.head.append(script);
    });
    return sdkPromise;
  }

  async function disconnect() {
    roomConnected = false;
    talkingStream?.getTracks().forEach((track) => track.stop());
    talkingStream = undefined;
    peerConnections.forEach((connection) => connection.close());
    peerConnections.clear();
    pendingCandidates.clear();
    remoteAudio.forEach((audio) => audio.remove());
    remoteAudio.clear();
    const channel = activeChannel;
    activeChannel = undefined;
    if (channel && client) await client.removeChannel(channel);
  }

  async function sendSignal(to, signal) {
    if (!activeChannel) return;
    await activeChannel.send({ type: "broadcast", event: "rtc-signal", payload: { from: clientId, to, signal } });
  }

  const shouldOffer = (peerId) => clientId.localeCompare(peerId) > 0;

  function createPeer(peerId) {
    if (peerConnections.has(peerId)) return peerConnections.get(peerId);
    const connection = new RTCPeerConnection({
      iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
    });
    // Only the offering side creates the audio line; the answering side reuses the one from the offer.
    if (shouldOffer(peerId)) connection.addTransceiver("audio", { direction: "sendrecv" });
    connection.onicecandidate = ({ candidate }) => {
      if (candidate) sendSignal(peerId, { type: "ice", candidate: candidate.toJSON() }).catch((error) => callbacks.onError?.(error.message));
    };
    connection.ontrack = (event) => {
      let audio = remoteAudio.get(peerId);
      if (!audio) {
        audio = document.createElement("audio");
        audio.autoplay = true;
        audio.playsInline = true;
        audio.setAttribute("aria-label", "Live channel voice");
        document.body.append(audio);
        remoteAudio.set(peerId, audio);
      }
      audio.srcObject = event.streams[0] || new MediaStream([event.track]);
      // Only the person who currently holds the channel is audible; this stops anyone streaming past the speaker lock.
      audio.muted = !audibleIds.has(peerId);
      audio.play().catch(() => callbacks.onVoicePlaybackBlocked?.());
    };
    connection.onconnectionstatechange = () => {
      if (connection.connectionState === "failed") callbacks.onError?.("Peer voice connection failed. Try again on another network.");
      if (["closed", "failed"].includes(connection.connectionState)) {
        connection.close();
        peerConnections.delete(peerId);
        remoteAudio.get(peerId)?.remove();
        remoteAudio.delete(peerId);
      }
    };
    if (talkingStream) {
      const track = talkingStream.getAudioTracks()[0];
      if (track) connection.getSenders().find((sender) => sender.track?.kind === "audio" || sender.track === null)?.replaceTrack(track).catch((error) => callbacks.onError?.(error.message));
    }
    peerConnections.set(peerId, connection);
    return connection;
  }

  async function handleSignal({ from, to, signal }) {
    if (to !== clientId || !from || !signal) return;
    const connection = createPeer(from);
    try {
      if (signal.type === "offer") {
        await connection.setRemoteDescription(signal.description);
        // Answer as send-and-receive so both people can talk on this connection.
        connection.getTransceivers().forEach((transceiver) => { transceiver.direction = "sendrecv"; });
        if (talkingStream) {
          const track = talkingStream.getAudioTracks()[0];
          const sender = connection.getTransceivers()[0]?.sender;
          if (track && sender) await sender.replaceTrack(track);
        }
        await flushCandidates(from, connection);
        const answer = await connection.createAnswer();
        await connection.setLocalDescription(answer);
        await sendSignal(from, { type: "answer", description: connection.localDescription });
      } else if (signal.type === "answer" && connection.signalingState === "have-local-offer") {
        await connection.setRemoteDescription(signal.description);
        await flushCandidates(from, connection);
      } else if (signal.type === "ice" && signal.candidate) {
        if (connection.remoteDescription) await connection.addIceCandidate(signal.candidate);
        else pendingCandidates.set(from, [...(pendingCandidates.get(from) || []), signal.candidate]);
      }
    } catch (error) {
      callbacks.onError?.(`Voice connection setup failed: ${error.message}`);
    }
  }

  async function flushCandidates(peerId, connection) {
    const candidates = pendingCandidates.get(peerId) || [];
    pendingCandidates.delete(peerId);
    for (const candidate of candidates) await connection.addIceCandidate(candidate);
  }

  async function syncPeers(channel) {
    if (channel !== activeChannel || !roomConnected) return;
    const peerIds = Object.keys(channel.presenceState()).filter((id) => id !== clientId);
    for (const [peerId, connection] of peerConnections) {
      if (!peerIds.includes(peerId)) {
        connection.close();
        peerConnections.delete(peerId);
        remoteAudio.get(peerId)?.remove();
        remoteAudio.delete(peerId);
        pendingCandidates.delete(peerId);
      }
    }
    for (const peerId of peerIds) {
      const connection = createPeer(peerId);
      // One side offers based on the stable client IDs, avoiding simultaneous initial offers.
      if (shouldOffer(peerId) && connection.signalingState === "stable" && !connection.localDescription && !connection.offerStarting) {
        connection.offerStarting = true;
        try {
          const offer = await connection.createOffer();
          await connection.setLocalDescription(offer);
          await sendSignal(peerId, { type: "offer", description: connection.localDescription });
        } catch (error) {
          callbacks.onError?.(`Couldn’t start voice connection: ${error.message}`);
        } finally {
          connection.offerStarting = false;
        }
      }
    }
  }

  async function connect(roomId, roomName, listeners = {}) {
    callbacks = listeners;
    if (!configured()) {
      callbacks.onStatus?.("demo");
      return false;
    }
    try {
      await disconnect();
      const sdk = await loadSdk();
      client ||= sdk.createClient(config.supabaseUrl, config.supabasePublishableKey, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      });
      clientId = crypto.randomUUID ? crypto.randomUUID() : `guest-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const channel = client.channel(`talkwave:${roomId}`, {
        config: { broadcast: { self: false }, presence: { key: clientId }, private: false },
      });
      activeChannel = channel;
      channel
        .on("broadcast", { event: "talking" }, ({ payload }) => {
          if (!payload || typeof payload.senderId !== "string" || payload.senderId === clientId) return;
          // Ignore senders who are not in the channel's presence list (spoofed IDs).
          if (!channel.presenceState()[payload.senderId]) return;
          const now = Date.now();
          const at = Number(payload.at);
          payload.at = Number.isFinite(at) && Math.abs(now - at) < 10000 ? at : now;
          callbacks.onTalking?.({ senderId: payload.senderId, name: String(payload.name || "Guest").slice(0, 32), on: Boolean(payload.on), at: Number(payload.at) || Date.now() });
        })
        .on("broadcast", { event: "rtc-signal" }, ({ payload }) => { if (payload && channel.presenceState()[payload.from]) handleSignal(payload); })
        .on("presence", { event: "sync" }, () => {
          if (channel !== activeChannel) return;
          const state = channel.presenceState();
          const members = Object.entries(state).map(([id, metas]) => ({ id, name: String(metas[0]?.name || "Guest").slice(0, 32), self: id === clientId }));
          callbacks.onPresence?.(members);
          syncPeers(channel);
        })
        .subscribe(async (status, error) => {
          // Ignore late callbacks from a room the user already left.
          if (channel !== activeChannel) return;
          if (status === "SUBSCRIBED") {
            roomConnected = true;
            callbacks.onStatus?.("connected");
            try {
              await channel.track({ name: window.TALKWAVE_DISPLAY_NAME || "Guest", online_at: new Date().toISOString() });
            } catch (trackError) {
              callbacks.onError?.(trackError.message || "Couldn’t join the room presence.");
            }
          } else if (["CHANNEL_ERROR", "TIMED_OUT", "CLOSED"].includes(status)) {
            roomConnected = false;
            callbacks.onStatus?.("error");
            callbacks.onError?.(error?.message || `Realtime connection ${status.toLowerCase().replaceAll("_", " ")}.`);
          }
        });
      return true;
    } catch (error) {
      callbacks.onStatus?.("error");
      callbacks.onError?.(error.message || "Couldn’t connect to the realtime service.");
      return false;
    }
  }

  let talkStartedAt = 0;
  function sendTalking(on) {
    if (!activeChannel || !roomConnected) return Promise.resolve();
    if (on) talkStartedAt = Date.now();
    return activeChannel.send({ type: "broadcast", event: "talking", payload: { senderId: clientId, name: window.TALKWAVE_DISPLAY_NAME || "Guest", on, at: talkStartedAt } });
  }

  async function startTalking(stream) {
    if (!roomConnected) return false;
    sendTalking(true).catch(() => {});
    const generation = ++talkGeneration;
    talkingStream = stream;
    const track = stream.getAudioTracks()[0];
    if (!track) return false;
    await Promise.all([...peerConnections.values()].map((connection) => {
      const sender = connection.getSenders().find((item) => item.track?.kind === "audio" || item.track === null);
      return sender ? sender.replaceTrack(track) : Promise.resolve();
    }));
    if (generation !== talkGeneration) {
      await Promise.all([...peerConnections.values()].map((connection) => {
        const sender = connection.getSenders().find((item) => item.track === track);
        return sender ? sender.replaceTrack(null) : Promise.resolve();
      }));
      return false;
    }
    return true;
  }

  async function stopTalking() {
    talkGeneration++;
    talkingStream = undefined;
    sendTalking(false).catch(() => {});
    await Promise.all([...peerConnections.values()].map((connection) => {
      const sender = connection.getSenders().find((item) => item.track?.kind === "audio");
      return sender ? sender.replaceTrack(null) : Promise.resolve();
    }));
  }

  window.talkwaveBackend = { configured, setAudible, connect, disconnect, startTalking, stopTalking, isConnected: () => roomConnected, peers: () => [...peerConnections.entries()].map(([id, c]) => ({ id, state: c.connectionState, senders: c.getSenders().map((s) => s.track?.readyState || "none") })), clientId: () => clientId, talkStartedAt: () => talkStartedAt };
})();
