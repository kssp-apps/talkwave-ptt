// Talkwave-PTT realtime + voice engine.
// Supabase Realtime carries presence, "who is talking" and WebRTC signalling; voice flows peer to peer.
// The microphone is attached only during push-to-talk and detached again in RX mode.
(() => {
  const config = window.TALKWAVE_CONFIG || {};
  const STUN_SERVERS = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }];
  let iceServers = STUN_SERVERS;
  let iceExpires = 0;
  let relayAvailable = false;

  // Short-lived TURN relay credentials (Cloudflare, via our Supabase function). The relay carries voice
  // when phones can't reach each other directly (mobile data, strict Wi-Fi). Falls back to STUN only.
  async function loadIceServers() {
    if (Date.now() < iceExpires) return iceServers;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const response = await fetch(`${config.supabaseUrl}/functions/v1/turn-credentials`, {
        method: "POST",
        headers: { apikey: config.supabasePublishableKey, "Content-Type": "application/json" },
        body: "{}",
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!response.ok) throw new Error(`relay ${response.status}`);
      const data = await response.json();
      const servers = (data.iceServers ? [].concat(data.iceServers) : [])
        .map((s) => ({ ...s, urls: [].concat(s.urls).filter((u) => !/:53(\?|$)/.test(u)) })) // browsers block port 53
        .filter((s) => s.urls.length);
      if (!servers.length) throw new Error("no relay servers");
      iceServers = [...STUN_SERVERS, ...servers];
      relayAvailable = servers.some((s) => s.urls.some((u) => u.startsWith("turn")));
      iceExpires = Date.now() + Math.max(60, (Number(data.ttl) || 3600) - 300) * 1000;
    } catch {
      iceServers = STUN_SERVERS;
      relayAvailable = false;
      iceExpires = Date.now() + 60 * 1000; // retry in a minute
    }
    return iceServers;
  }
  const LINK_TIMEOUT_MS = 8000;
  const SIGNAL_HOLD_MS = 10000;

  let client;
  let activeChannel;
  let clientId;
  let callbacks = {};
  let sdkPromise;
  let roomConnected = false;
  let roomLocked = false;
  let roomOwnerId = null;
  let ownOnlineAt = null;
  let micTrack = null; // attached to all peers; enabled only while transmitting
  let transmitting = false;
  let talkStartedAt = 0;
  let watchdog = null;
  const peers = new Map(); // peerId -> { pc, audio, created, lastRepair, candidates: [] }
  let heldSignals = []; // signals from peers we have not seen in presence yet
  let audibleIds = new Set();

  const configured = () => Boolean(config.supabaseUrl && config.supabasePublishableKey);
  // Plain string comparison (same rule in the Swift app).
  const shouldOffer = (peerId) => clientId > peerId;
  let banned = new Set(); // members the host removed: never linked, never heard
  const isPresent = (id) => !banned.has(id) && Boolean(activeChannel?.presenceState()[id]);

  function roomSnapshot(channel = activeChannel) {
    const entries = Object.entries(channel?.presenceState?.() || {}).filter(([id]) => !banned.has(id)).map(([id, metas]) => {
      const meta = metas?.[0] || {};
      const time = Date.parse(meta.online_at || "");
      return { id, meta, time: Number.isFinite(time) ? time : Number.MAX_SAFE_INTEGER };
    }).sort((a, b) => a.time - b.time || a.id.localeCompare(b.id));
    return { entries, ownerId: roomOwnerId, locked: roomLocked };
  }

  function presencePayload() {
    return { name: String(window.TALKWAVE_DISPLAY_NAME || "Guest").slice(0, 32), online_at: ownOnlineAt };
  }

  async function denyJoin(channel, message) {
    if (channel !== activeChannel) return;
    roomConnected = false;
    clearInterval(watchdog);
    activeChannel = undefined;
    callbacks.onStatus?.("locked");
    callbacks.onAccessDenied?.(message);
    if (client) await client.removeChannel(channel);
  }

  // Anonymous Supabase sign-in: a stable per-install identity the server uses for host and lock checks.
  /* ---------- Google sign-in (required) ---------- */
  const isNative = () => Boolean(window.Capacitor?.isNativePlatform?.());
  const NATIVE_REDIRECT = "app.talkwave.walkie://auth-callback";
  async function getClient() {
    if (client) return client;
    const sdk = await loadSdk();
    client ||= sdk.createClient(config.supabaseUrl, config.supabasePublishableKey, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: !isNative(), flowType: "pkce", storageKey: "talkwave-auth" },
    });
    return client;
  }
  const signedIn = (session) => Boolean(session && session.user && !session.user.is_anonymous);
  async function currentSession() {
    const c = await getClient();
    const { data } = await c.auth.getSession();
    return signedIn(data.session) ? data.session : null;
  }
  function userInfo(session) {
    if (!session) return null;
    const m = session.user.user_metadata || {};
    return { id: session.user.id, email: session.user.email || m.email || "", name: m.full_name || m.name || "", avatar: m.avatar_url || m.picture || "" };
  }
  const auth = {
    async user() { return userInfo(await currentSession()); },
    async signInWithGoogle() {
      const c = await getClient();
      if (!isNative()) {
        const redirectTo = location.origin + location.pathname;
        const { error } = await c.auth.signInWithOAuth({ provider: "google", options: { redirectTo } });
        if (error) throw error;
        return;
      }
      // Google blocks sign-in inside app web views, so it opens in the system browser and comes back by deep link.
      const { data, error } = await c.auth.signInWithOAuth({ provider: "google", options: { redirectTo: NATIVE_REDIRECT, skipBrowserRedirect: true } });
      if (error) throw error;
      const a = Object.assign(document.createElement("a"), { href: data.url, target: "_blank", rel: "noopener" });
      document.body.append(a); a.click(); a.remove();
    },
    async finishNativeSignIn(url) {
      const c = await getClient();
      const parsed = new URL(url);
      const params = new URLSearchParams(parsed.search || parsed.hash.replace(/^#/, ""));
      if (params.get("error")) throw new Error(params.get("error_description") || params.get("error"));
      const code = params.get("code");
      if (!code) throw new Error("Google sign-in did not return a code.");
      const { data, error } = await c.auth.exchangeCodeForSession(code);
      if (error) throw error;
      return userInfo(data.session);
    },
    async signOut() {
      await disconnect();
      const c = await getClient();
      await c.auth.signOut();
    },
    async deleteAccount() {
      await disconnect();
      const c = await getClient();
      const { error } = await c.rpc("delete_my_account");
      if (error) throw error;
      await c.auth.signOut({ scope: "local" });
    },
    async onChange(callback) {
      const c = await getClient();
      c.auth.onAuthStateChange((_event, session) => callback(userInfo(signedIn(session) ? session : null)));
    },
  };

  async function ensureUser() {
    const session = await currentSession();
    if (!session) throw new Error("Sign in with Google to use Talkwave.");
    await client.realtime.setAuth(session.access_token);
    return session.user.id;
  }

  function rpcError(error) {
    const text = String(error?.message || "");
    if (text.includes("locked")) return "locked";
    if (text.includes("removed")) return "removed";
    if (text.includes("not_host")) return "not_host";
    return text || "error";
  }

  function emitPresence(channel = activeChannel) {
    if (!channel || channel !== activeChannel) return;
    const snapshot = roomSnapshot(channel);
    const members = snapshot.entries.map(({ id, meta }) => ({ id, name: String(meta.name || "Guest").slice(0, 32), self: id === clientId, admin: id === roomOwnerId }));
    callbacks.onPresence?.(members, { ownerId: roomOwnerId, locked: roomLocked, canManage: roomOwnerId === clientId });
  }

  function loadSdk() {
    if (window.supabase?.createClient) return Promise.resolve(window.supabase);
    if (sdkPromise) return sdkPromise;
    sdkPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "vendor/supabase.js"; // bundled copy, no third-party CDN at runtime
      script.async = true;
      script.onload = () => (window.supabase?.createClient ? resolve(window.supabase) : reject(new Error("Supabase client did not load.")));
      script.onerror = () => reject(new Error("Couldn’t load the realtime client."));
      document.head.append(script);
    });
    return sdkPromise;
  }

  /* ---------- audio output ---------- */
  // While someone holds the channel only they are audible (stops anyone streaming over the lock).
  // When the channel is clear everyone is audible, so the first syllable is never cut off waiting for a signal.
  function applyAudible() {
    peers.forEach((peer, id) => {
      if (peer.audio) peer.audio.muted = outputMuted || (audibleIds.size > 0 && !audibleIds.has(id));
    });
  }
  let outputMuted = false;
  let playbackBlocked = false;
  // Try to (re)start every incoming voice stream. Browsers only allow this after the user has tapped the page.
  function resumeAudio() {
    peers.forEach((peer) => {
      if (!peer.audio || !peer.audio.paused) return;
      peer.audio.play().then(() => { playbackBlocked = false; }).catch(() => {
        playbackBlocked = true;
        callbacks.onVoicePlaybackBlocked?.();
      });
    });
  }
  function setOutputMuted(muted) {
    outputMuted = muted;
    applyAudible();
  }

  function setAudible(ids) {
    audibleIds = new Set(ids);
    applyAudible();
  }

  /* ---------- peer links ---------- */
  function audioSender(pc) {
    return pc.getTransceivers().find((t) => t.receiver.track?.kind === "audio")?.sender || pc.getSenders()[0];
  }
  async function attachMic(pc) {
    const sender = audioSender(pc);
    if (sender && sender.track !== micTrack) await sender.replaceTrack(micTrack).catch(() => {});
  }

  function dropPeer(peerId) {
    const peer = peers.get(peerId);
    if (!peer) return;
    peer.pc.onconnectionstatechange = null;
    peer.pc.close();
    peer.audio?.remove();
    peers.delete(peerId);
    callbacks.onLinks?.();
  }

  function createPeer(peerId) {
    if (peers.has(peerId)) return peers.get(peerId);
    const pc = new RTCPeerConnection({ iceServers, bundlePolicy: "max-bundle" });
    const peer = { pc, audio: null, created: Date.now(), lastRepair: 0, candidates: [] };
    peers.set(peerId, peer);
    // Only the offering side creates the audio line; the answering side reuses the one from the offer.
    if (shouldOffer(peerId)) {
      pc.addTransceiver("audio", { direction: "sendrecv" });
      attachMic(pc);
    }
    pc.onicecandidate = ({ candidate }) => {
      if (candidate) sendSignal(peerId, { type: "ice", candidate: candidate.toJSON() }).catch(() => {});
    };
    pc.ontrack = (event) => {
      // Play incoming voice as soon as it arrives: no extra jitter buffering.
      try { event.receiver.jitterBufferTarget = 0; } catch { /* not supported */ }
      try { event.receiver.playoutDelayHint = 0; } catch { /* not supported */ }
      if (!peer.audio) {
        peer.audio = document.createElement("audio");
        peer.audio.autoplay = true;
        peer.audio.playsInline = true;
        peer.audio.setAttribute("aria-label", "Live channel voice");
        document.body.append(peer.audio);
      }
      peer.audio.srcObject = event.streams[0] || new MediaStream([event.track]);
      applyAudible();
      peer.audio.play().then(() => { playbackBlocked = false; }).catch(() => { playbackBlocked = true; callbacks.onVoicePlaybackBlocked?.(); });
    };
    pc.onconnectionstatechange = () => callbacks.onLinks?.();
    callbacks.onLinks?.();
    return peer;
  }

  async function sendOffer(peerId, peer) {
    if (peer.pc.signalingState !== "stable" || peer.offering) return;
    peer.offering = true;
    try {
      await peer.pc.setLocalDescription(await peer.pc.createOffer());
      await sendSignal(peerId, { type: "offer", description: peer.pc.localDescription });
    } catch (error) {
      callbacks.onError?.(`Couldn’t start voice link: ${error.message}`);
    } finally {
      peer.offering = false;
    }
  }

  async function restartPeer(peerId) {
    dropPeer(peerId);
    const peer = createPeer(peerId);
    peer.lastRepair = Date.now();
    await sendOffer(peerId, peer);
  }

  async function sendSignal(to, signal) {
    if (!activeChannel) return;
    await activeChannel.send({ type: "broadcast", event: "rtc-signal", payload: { from: clientId, to, signal } });
  }

  async function handleSignal({ from, signal }) {
    try {
      if (signal.type === "request-offer") {
        if (shouldOffer(from)) await restartPeer(from);
        return;
      }
      if (signal.type === "offer") {
        // A fresh offer always replaces whatever link we had with that peer.
        const existing = peers.get(from);
        if (existing && (existing.pc.signalingState !== "stable" || existing.pc.remoteDescription)) dropPeer(from);
        const peer = createPeer(from);
        await peer.pc.setRemoteDescription(signal.description);
        peer.pc.getTransceivers().forEach((t) => { t.direction = "sendrecv"; });
        await attachMic(peer.pc);
        await flushCandidates(peer);
        await peer.pc.setLocalDescription(await peer.pc.createAnswer());
        await sendSignal(from, { type: "answer", description: peer.pc.localDescription });
      } else if (signal.type === "answer") {
        const peer = peers.get(from);
        if (peer?.pc.signalingState === "have-local-offer") {
          await peer.pc.setRemoteDescription(signal.description);
          await flushCandidates(peer);
        }
      } else if (signal.type === "ice" && signal.candidate) {
        const peer = peers.get(from) || createPeer(from);
        if (peer.pc.remoteDescription) await peer.pc.addIceCandidate(signal.candidate).catch(() => {});
        else peer.candidates.push(signal.candidate);
      }
    } catch (error) {
      callbacks.onError?.(`Voice link setup failed: ${error.message}`);
    }
  }

  async function flushCandidates(peer) {
    const list = peer.candidates.splice(0);
    for (const candidate of list) await peer.pc.addIceCandidate(candidate).catch(() => {});
  }

  function receiveSignal(payload) {
    if (!payload || payload.to !== clientId || typeof payload.from !== "string" || !payload.signal) return;
    // Presence can arrive a moment after a new member's first signals: hold them briefly instead of dropping.
    if (isPresent(payload.from)) handleSignal(payload);
    else heldSignals.push({ payload, at: Date.now() });
  }
  function releaseHeldSignals() {
    const now = Date.now();
    const keep = [];
    for (const item of heldSignals) {
      if (isPresent(item.payload.from)) handleSignal(item.payload);
      else if (now - item.at < SIGNAL_HOLD_MS) keep.push(item);
    }
    heldSignals = keep;
  }

  function syncPeers() {
    if (!activeChannel || !roomConnected) return;
    const ids = Object.keys(activeChannel.presenceState()).filter((id) => id !== clientId && !banned.has(id));
    for (const id of [...peers.keys()]) if (!ids.includes(id)) dropPeer(id);
    for (const id of ids) {
      const peer = createPeer(id);
      if (shouldOffer(id) && !peer.pc.localDescription) sendOffer(id, peer);
    }
    releaseHeldSignals();
  }

  // Repairs links that never connected or dropped (lost signal, network change, peer restarted).
  function checkLinks() {
    if (!activeChannel || !roomConnected) return;
    releaseHeldSignals();
    const now = Date.now();
    peers.forEach((peer, id) => {
      const state = peer.pc.connectionState;
      const healthy = state === "connected" || state === "connecting" && now - peer.created < LINK_TIMEOUT_MS;
      if (healthy || now - Math.max(peer.created, peer.lastRepair) < LINK_TIMEOUT_MS) return;
      peer.lastRepair = now;
      if (shouldOffer(id)) restartPeer(id);
      else sendSignal(id, { type: "request-offer" }).catch(() => {});
    });
  }

  /* ---------- channel ---------- */
  async function disconnect() {
    roomConnected = false;
    roomLocked = false;
    roomOwnerId = null;
    ownOnlineAt = null;
    clearInterval(watchdog);
    [...peers.keys()].forEach(dropPeer);
    heldSignals = [];
    const channel = activeChannel;
    activeChannel = undefined;
    if (channel && client) await client.removeChannel(channel);
  }

  async function connect(roomId, roomName, listeners = {}, memberKey = null) {
    callbacks = listeners;
    if (!configured()) {
      callbacks.onStatus?.("demo");
      return false;
    }
    try {
      await disconnect();
      await loadIceServers();
      await getClient();
      clientId = await ensureUser();
      const topic = `talkwave:${roomId}`;
      const access = await client.rpc("join_room", memberKey ? { p_topic: topic, p_key: memberKey } : { p_topic: topic });
      if (access.error) {
        const reason = rpcError(access.error);
        if (reason === "removed") { callbacks.onStatus?.("locked"); callbacks.onRemovedFromChannel?.(); return false; }
        if (reason === "locked") { callbacks.onStatus?.("locked"); callbacks.onAccessDenied?.("This channel is locked by its host."); return false; }
        throw new Error(access.error.message);
      }
      roomOwnerId = access.data?.host || null;
      roomLocked = Boolean(access.data?.locked);
      banned = new Set(Array.isArray(access.data?.banned) ? access.data.banned : []);
      const channel = client.channel(topic, {
        config: { broadcast: { self: false, ack: false }, presence: { key: clientId }, private: true },
      });
      activeChannel = channel;
      channel
        .on("broadcast", { event: "talking" }, ({ payload }) => {
          if (!payload || typeof payload.senderId !== "string" || payload.senderId === clientId) return;
          if (!isPresent(payload.senderId)) return; // ignore spoofed sender IDs
          const now = Date.now();
          const at = Number(payload.at);
          callbacks.onTalking?.({
            senderId: payload.senderId,
            name: String(payload.name || "Guest").slice(0, 32),
            on: Boolean(payload.on),
            at: Number.isFinite(at) && Math.abs(now - at) < 10000 ? at : now,
          });
        })
        .on("broadcast", { event: "rtc-signal" }, ({ payload }) => receiveSignal(payload))
        .on("broadcast", { event: "room-control" }, ({ payload }) => {
          if (!payload || payload.senderId !== roomOwnerId || channel !== activeChannel) return;
          roomLocked = Boolean(payload.locked);
          emitPresence(channel);
        })
        .on("broadcast", { event: "remove-member" }, async ({ payload }) => {
          if (!payload || channel !== activeChannel || payload.senderId !== roomOwnerId) return;
          if (payload.targetId !== clientId) {
            // Everyone cuts the removed member off at once: no voice link, no talking state.
            banned.add(payload.targetId);
            dropPeer(payload.targetId);
            emitPresence(channel);
            return;
          }
          callbacks.onRemovedFromChannel?.();
          await disconnect();
        })
        .on("presence", { event: "sync" }, () => {
          if (channel !== activeChannel) return;
          emitPresence(channel);
          if (roomConnected) syncPeers();
        })
        .subscribe(async (status, error) => {
          if (channel !== activeChannel) return; // late callback from a room we left
          if (status === "SUBSCRIBED") {
            ownOnlineAt = new Date().toISOString();
            try {
              await channel.track(presencePayload());
              if (channel !== activeChannel) return;
              roomConnected = true;
              callbacks.onStatus?.("connected");
              clearInterval(watchdog);
              watchdog = setInterval(checkLinks, 2000);
              emitPresence(channel);
              syncPeers();
            } catch (trackError) {
              callbacks.onError?.(trackError.message || "Couldn’t join the room presence.");
            }
          } else if (status === "CHANNEL_ERROR" && /unauthori[sz]ed|denied/i.test(error?.message || "")) {
            await denyJoin(channel, "You no longer have access to this channel.");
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

  async function setRoomLocked(locked) {
    if (!activeChannel || !roomConnected) throw new Error("Join the channel before changing its lock.");
    const channel = activeChannel;
    if (roomOwnerId !== clientId) throw new Error("Only the channel host can change its lock.");
    const result = await client.rpc("set_room_lock", { p_topic: channel.subTopic || channel.topic.replace(/^realtime:/, ""), p_locked: Boolean(locked) });
    if (result.error) throw new Error(rpcError(result.error) === "not_host" ? "Only the channel host can change its lock." : result.error.message);
    roomLocked = Boolean(locked);
    emitPresence(channel);
    await channel.send({ type: "broadcast", event: "room-control", payload: { senderId: clientId, locked: roomLocked } });
    return roomLocked;
  }

  async function removeMember(targetId) {
    if (!activeChannel || !roomConnected) throw new Error("Join the channel before removing a member.");
    const channel = activeChannel;
    const snapshot = roomSnapshot(channel);
    if (roomOwnerId !== clientId) throw new Error("Only the channel host can remove members.");
    if (!targetId || targetId === clientId || !snapshot.entries.some(({ id }) => id === targetId)) throw new Error("That member is no longer in the channel.");
    const result = await client.rpc("remove_member", { p_topic: channel.subTopic || channel.topic.replace(/^realtime:/, ""), p_user: targetId });
    if (result.error) throw new Error(result.error.message);
    banned.add(targetId);
    dropPeer(targetId);
    emitPresence(channel);
    await channel.send({ type: "broadcast", event: "remove-member", payload: { senderId: clientId, targetId } });
  }

  /* ---------- microphone and talking ---------- */
  // Attach during transmission, or detach completely in RX mode.
  async function setMic(stream) {
    const track = stream?.getAudioTracks()[0] || null;
    if (track) track.enabled = transmitting;
    micTrack = track;
    await Promise.all([...peers.values()].map((peer) => attachMic(peer.pc)));
  }

  function sendTalking(on) {
    if (!activeChannel || !roomConnected) return Promise.resolve();
    if (on) talkStartedAt = Date.now();
    return activeChannel.send({ type: "broadcast", event: "talking", payload: { senderId: clientId, name: window.TALKWAVE_DISPLAY_NAME || "Guest", on, at: talkStartedAt } });
  }

  // Instant: no renegotiation, just unmute the already-attached track.
  function transmit(on) {
    transmitting = on;
    if (micTrack) micTrack.enabled = on;
    sendTalking(on).catch(() => {});
  }

  // Diagnostics: which network routes (ICE candidates) each link found and whether any pair works.
  async function linkStats() {
    const out = [];
    for (const [id, peer] of peers) {
      const report = await peer.pc.getStats();
      const local = [], remote = [], pairs = [];
      let inBytes = 0, inPackets = 0;
      report.forEach((s) => {
        if (s.type === "local-candidate") local.push(`${s.candidateType}/${s.protocol}`);
        if (s.type === "remote-candidate") remote.push(`${s.candidateType}/${s.protocol}`);
        if (s.type === "candidate-pair") pairs.push(s.state);
        if (s.type === "inbound-rtp" && s.kind === "audio") { inBytes = s.bytesReceived; inPackets = s.packetsReceived; }
      });
      out.push({ id, state: peer.pc.connectionState, ice: peer.pc.iceConnectionState, local, remote, pairs, inBytes, inPackets });
    }
    return out;
  }

  function links() {
    return [...peers.entries()].map(([id, peer]) => ({ id, state: peer.pc.connectionState }));
  }

  window.talkwaveBackend = {
    auth,
    configured,
    connect,
    disconnect,
    setRoomLocked,
    removeMember,
    setMic,
    transmit,
    setAudible,
    links,
    linkStats,
    relayAvailable: () => relayAvailable,
    resumeAudio,
    setOutputMuted,
    playbackBlocked: () => playbackBlocked,
    isConnected: () => roomConnected,
    clientId: () => clientId,
    talkStartedAt: () => talkStartedAt,
  };
})();
