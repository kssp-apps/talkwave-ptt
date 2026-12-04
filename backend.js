// Talkwave-PTT realtime + voice engine.
// Supabase Realtime carries presence, "who is talking" and WebRTC signalling; voice flows peer to peer.
// The microphone is attached only during push-to-talk and detached again in RX mode.
// One instance per channel connection. The selected channel uses window.talkwaveBackend; channels you only
// listen to use extra instances from talkwaveBackend.createListener(). All instances share the sign-in client,
// relay credentials and audio engine.
const talkwaveShared = (window.__talkwaveShared ||= {});
const makeTalkwaveBackend = (options = {}) => {
  const presenceMode = options.listener ? "listen" : "talk"; // shown to others: talking on the channel or only listening
  const config = window.TALKWAVE_CONFIG || {};
  const STUN_SERVERS = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }];
  let iceServers = STUN_SERVERS;
  let iceExpires = 0;
  let relayAvailable = false;

  // Short-lived TURN relay credentials (Cloudflare, via our Supabase function). The relay carries voice
  // when phones can't reach each other directly (mobile data, strict Wi-Fi). Falls back to STUN only.
  async function loadIceServers() {
    // Local test builds only (scripts/local-config.js): a relay on this machine so emulators can reach each other.
    if (Array.isArray(config.localIceServers) && config.localIceServers.length) { iceServers = config.localIceServers; return iceServers; }
    if (Date.now() < iceExpires) return iceServers;
    // Relay credentials are limited to one request per account per minute: share them across channel connections.
    if (talkwaveShared.iceExpires > Date.now()) {
      ({ iceServers, relayAvailable, iceExpires } = talkwaveShared);
      return iceServers;
    }
    if (talkwaveShared.icePromise) {
      await talkwaveShared.icePromise;
      ({ iceServers, relayAvailable, iceExpires } = talkwaveShared);
      return iceServers;
    }
    let done;
    talkwaveShared.icePromise = new Promise((r) => { done = r; });
    try {
      const session = await currentSession();
      if (!session) throw new Error("Sign in to use the relay.");
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      let response;
      try {
        response = await fetch(`${config.supabaseUrl}/functions/v1/turn-credentials`, {
          method: "POST",
          headers: {
            apikey: config.supabasePublishableKey,
            Authorization: `Bearer ${session.access_token}`,
            "Content-Type": "application/json",
          },
          body: "{}",
          signal: controller.signal,
        });
      } finally { clearTimeout(timer); }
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
    Object.assign(talkwaveShared, { iceServers, relayAvailable, iceExpires });
    talkwaveShared.icePromise = null;
    done();
    return iceServers;
  }
  const LINK_TIMEOUT_MS = 8000;
  const SIGNAL_HOLD_MS = 10000;
  // A link that keeps failing is retried less often (8 s, 16 s, 32 s … up to 2 min), so one stuck member can't
  // flood the channel with setup messages. Back to fast retries once it connects or the member rejoins.
  const MAX_REPAIR_WAIT_MS = 120000;
  const repairs = new Map(); // peerId -> { tries, onlineAt }
  function repairWait(id) {
    const onlineAt = activeChannel?.presenceState()[id]?.[0]?.online_at || "";
    let r = repairs.get(id);
    if (!r || r.onlineAt !== onlineAt) { r = { tries: 0, onlineAt }; repairs.set(id, r); }
    return Math.min(LINK_TIMEOUT_MS * 2 ** r.tries, MAX_REPAIR_WAIT_MS);
  }

  let client;
  let activeChannel;
  let clientId;
  let callbacks = {};
  let sdkPromise;
  let roomConnected = false;
  let roomLocked = false;
  let roomOwnerId = null;
  let roster = new Map(); // id -> { role, muted, teamName } from room_roster()
  let privateTo = null; // while talking to one member only
  const rosterOf = (id) => roster.get(id) || { role: "member", muted: false, teamName: "" };
  const silenced = (id) => { const r = rosterOf(id); return r.muted || r.role === "listener"; };
  const managerLevel = () => (roomOwnerId === clientId ? 2 : rosterOf(clientId).role === "cohost" ? 1 : 0);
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

  // Your name here: the name you set for this channel, else your account display name.
  let nameRoom = null;
  function myName() {
    const own = typeof window.TALKWAVE_NAME_FOR === "function" ? window.TALKWAVE_NAME_FOR(nameRoom) : "";
    return String(own || window.TALKWAVE_DISPLAY_NAME || "Guest").slice(0, 32);
  }
  function presencePayload() {
    return { name: myName(), online_at: ownOnlineAt, mode: presenceMode, ices: 1 }; // ices: understands bundled network addresses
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

  // Supabase Auth keeps the signed-in account identity used for channel membership and host checks.
  /* ---------- Google sign-in (required) ---------- */
  const isNative = () => Boolean(window.Capacitor?.isNativePlatform?.());
  async function getClient() {
    if (client) return client;
    if (talkwaveShared.client) return (client = talkwaveShared.client);
    const sdk = await loadSdk();
    client = talkwaveShared.client ||= sdk.createClient(config.supabaseUrl, config.supabasePublishableKey, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: !isNative(), flowType: "pkce", storageKey: "talkwave-auth" },
      // Heartbeats run in a Web Worker so a backgrounded or screen-off app keeps its channel connection.
      realtime: { worker: true, heartbeatIntervalMs: 15000 },
    });
    return client;
  }
  const signedIn = (session) => Boolean(session && session.user && !session.user.is_anonymous);
  async function currentSession() {
    const c = await getClient();
    const { data } = await c.auth.getSession();
    return signedIn(data.session) ? data.session : null;
  }
  function profileName(...profiles) {
    for (const profile of profiles) {
      if (!profile) continue;
      const candidate = profile.full_name || profile.name || [profile.given_name, profile.family_name].filter(Boolean).join(" ");
      const name = String(candidate || "").trim().replace(/\s+/g, " ").slice(0, 32);
      if (name) return name;
    }
    return "";
  }
  function googleProfileFromToken(token) {
    try {
      const payload = String(token).split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
      const padded = payload.padEnd(Math.ceil(payload.length / 4) * 4, "=");
      const bytes = Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
      return JSON.parse(new TextDecoder().decode(bytes));
    } catch { return {}; }
  }
  function userInfo(session, googleProfile = null) {
    if (!session) return null;
    const user = session.user;
    const metadata = user.user_metadata || {};
    const googleIdentity = user.identities?.find((identity) => identity.provider === "google")?.identity_data || {};
    return {
      id: user.id,
      email: user.email || metadata.email || "",
      name: profileName(googleProfile, googleIdentity, metadata),
      avatar: googleProfile?.picture || googleIdentity.picture || metadata.avatar_url || metadata.picture || "",
      provider: googleProfile ? "google" : user.app_metadata?.provider || "",
    };
  }
  const GOOGLE_CLIENT_ID = "423179142525-kt54q98tbuaqstvoki2cggo1vls3728g.apps.googleusercontent.com";
  const SITE = (config.publicUrl || location.origin + location.pathname).replace(/\/?$/, "/");
  async function makeNonce() {
    const raw = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, "0")).join("");
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
    const hashed = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
    return { raw, hashed };
  }
  async function signInWithGoogleToken(idToken, nonce) {
    const c = await getClient();
    const { data, error } = await c.auth.signInWithIdToken({ provider: "google", token: idToken, nonce });
    if (error) throw error;
    return userInfo(data.session, googleProfileFromToken(idToken));
  }
  function friendly(error) {
    const m = String(error?.message || error || "");
    if (/invalid login credentials/i.test(m)) return "Wrong email or password.";
    if (/email not confirmed/i.test(m)) return "Confirm your email first: tap the link we emailed you.";
    if (/already registered|already been registered/i.test(m)) return "That email already has an account. Sign in instead.";
    if (/password should be|weak/i.test(m)) return "Choose a longer password (at least 8 characters).";
    if (/rate limit|too many/i.test(m)) return "Too many tries. Wait a minute and try again.";
    return m || "Something went wrong. Try again.";
  }
  let gisPromise;
  function loadGis() {
    if (window.google?.accounts?.id) return Promise.resolve();
    gisPromise ||= new Promise((resolve, reject) => {
      const s = Object.assign(document.createElement("script"), { src: "https://accounts.google.com/gsi/client", async: true });
      s.onload = resolve; s.onerror = () => reject(new Error("Couldn't load Google sign-in."));
      document.head.append(s);
    });
    return gisPromise;
  }
  const auth = {
    async user() { return userInfo(await currentSession()); },
    /** Load the auth client and open a connection to the server before the user taps sign-in. */
    warmUp() {
      getClient().catch(() => {});
      fetch(`${config.supabaseUrl}/auth/v1/health`, { headers: { apikey: config.supabasePublishableKey } }).catch(() => {});
      if (!isNative()) loadGis().catch(() => {});
    },
    isNative,
    /** Android: the native Google account sheet (Credential Manager), no browser. */
    async signInWithGoogleNative({ full = false } = {}) {
      const plugin = window.Capacitor?.Plugins?.GoogleSignIn;
      if (!plugin) throw new Error("Google sign-in isn't available in this app version.");
      const nonce = await makeNonce();
      const [res] = await Promise.all([plugin.signIn({ serverClientId: GOOGLE_CLIENT_ID, nonce: nonce.hashed, full }), getClient()]);
      window.dispatchEvent(new CustomEvent("talkwave-google-account"));
      return signInWithGoogleToken(res.idToken, nonce.raw);
    },
    /** Android fallback when Google's sheet doesn't answer: sign in in the phone's browser, which returns to the app. */
    async googleBrowserUrl(redirectTo = "app.talkwave.walkie://auth-callback") {
      const c = await getClient();
      const { data, error } = await c.auth.signInWithOAuth({ provider: "google", options: { redirectTo, skipBrowserRedirect: true, queryParams: { prompt: "select_account" } } });
      if (error) throw new Error(friendly(error));
      return data.url;
    },
    async finishBrowserSignIn(url) {
      const params = new URL(url).searchParams;
      if (params.get("error")) throw new Error(params.get("error_description") || "Google sign-in was cancelled.");
      const code = params.get("code");
      if (!code) throw new Error("Google sign-in didn't finish. Try again.");
      const c = await getClient();
      const { data, error } = await c.auth.exchangeCodeForSession(code);
      if (error) throw new Error(friendly(error));
      return userInfo(data.session);
    },
    /** Web: Google's own "Sign in with Google" button and popup. */
    async renderGoogleButton(container, onSignedIn, onError) {
      await loadGis();
      const nonce = await makeNonce();
      window.google.accounts.id.initialize({
        client_id: GOOGLE_CLIENT_ID,
        nonce: nonce.hashed,
        ux_mode: "popup",
        use_fedcm_for_prompt: true,
        callback: async ({ credential }) => {
          try { await onSignedIn(await signInWithGoogleToken(credential, nonce.raw)); }
          catch (error) { onError(friendly(error)); }
        },
      });
      container.innerHTML = "";
      window.google.accounts.id.renderButton(container, { theme: "filled_black", size: "large", shape: "pill", text: "continue_with", width: Math.min(360, container.clientWidth || 320) });
    },
    async signInWithEmail(email, password) {
      const c = await getClient();
      const { data, error } = await c.auth.signInWithPassword({ email: email.trim().toLowerCase(), password });
      if (error) throw new Error(friendly(error));
      return userInfo(data.session);
    },
    /** Makes an account and emails a confirmation link. Returns null until the email is confirmed. */
    async createEmailAccount(email, password) {
      const c = await getClient();
      const { data, error } = await c.auth.signUp({ email: email.trim().toLowerCase(), password, options: { emailRedirectTo: SITE } });
      if (error) throw new Error(friendly(error));
      if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) throw new Error("That email already has an account. Sign in instead.");
      return data.session ? userInfo(data.session) : null;
    },
    async resendConfirmation(email) {
      const c = await getClient();
      const { error } = await c.auth.resend({ type: "signup", email: email.trim().toLowerCase(), options: { emailRedirectTo: SITE } });
      if (error) throw new Error(friendly(error));
    },
    async resetPassword(email) {
      const c = await getClient();
      const { error } = await c.auth.resetPasswordForEmail(email.trim().toLowerCase(), { redirectTo: SITE });
      if (error) throw new Error(friendly(error));
    },
    async setNewPassword(password) {
      const c = await getClient();
      const { error } = await c.auth.updateUser({ password });
      if (error) throw new Error(friendly(error));
    },
    async signOut() {
      await disconnect();
      const c = await getClient();
      await c.auth.signOut();
      window.Capacitor?.Plugins?.GoogleSignIn?.signOut?.().catch?.(() => {});
      window.google?.accounts?.id?.disableAutoSelect?.();
    },
    async deleteAccount() {
      await disconnect();
      const c = await getClient();
      const { error } = await c.rpc("delete_my_account");
      if (error) throw error;
      await c.auth.signOut({ scope: "local" });
      window.Capacitor?.Plugins?.GoogleSignIn?.signOut?.().catch?.(() => {});
    },
    async onChange(callback) {
      const c = await getClient();
      c.auth.onAuthStateChange((event, session) => callback(userInfo(signedIn(session) ? session : null), event));
    },
  };

  // Account channel list (Settings → Channels): the same channels on every device signed in to this account.
  let channelFeed = null;
  const accountChannels = {
    async list() {
      const session = await currentSession();
      if (!session) return null;
      const c = await getClient();
      const { data, error } = await c.from("account_channels").select("code,name,my_name,position,deleted,updated_at").eq("user_id", session.user.id);
      if (error) throw error;
      return data || [];
    },
    async save(rows) {
      const session = await currentSession();
      if (!session || !rows.length) return;
      const c = await getClient();
      const { error } = await c.from("account_channels").upsert(rows.map((r) => ({ ...r, user_id: session.user.id })), { onConflict: "user_id,code" });
      if (error) throw error;
    },
    /** Calls back whenever another device changes the list. */
    async watch(callback) {
      const session = await currentSession();
      if (!session) return;
      const c = await getClient();
      if (channelFeed) c.removeChannel(channelFeed);
      channelFeed = c.channel(`account-channels-${session.user.id}`)
        .on("postgres_changes", { event: "*", schema: "public", table: "account_channels", filter: `user_id=eq.${session.user.id}` }, () => callback())
        .subscribe();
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
    if (text.includes("not_member")) return "not_member";
    return text || "error";
  }

  function emitPresence(channel = activeChannel) {
    if (!channel || channel !== activeChannel) return;
    const snapshot = roomSnapshot(channel);
    const members = snapshot.entries.map(({ id, meta }) => {
      const r = rosterOf(id);
      return { id, name: String(meta.name || "Guest").slice(0, 32), self: id === clientId, admin: id === roomOwnerId, mode: meta.mode === "listen" ? "listen" : "talk", role: id === roomOwnerId ? "host" : r.role, muted: r.muted, teamName: r.teamName };
    });
    const me = rosterOf(clientId);
    callbacks.onPresence?.(members, { ownerId: roomOwnerId, locked: roomLocked, canManage: managerLevel() > 0, isHost: roomOwnerId === clientId, selfRole: roomOwnerId === clientId ? "host" : me.role, selfMuted: me.muted });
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
  let voiceContext = null;
  const appleWeb = !window.Capacitor?.isNativePlatform?.() && (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));
  function getVoiceContext() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    voiceContext ||= talkwaveShared.voiceContext ||= new Ctx({ latencyHint: "interactive" });
    if (voiceContext.state === "suspended") voiceContext.resume().catch(() => {});
    return voiceContext;
  }
  function routeVoice(peer, stream) {
    const ctx = getVoiceContext();
    try { peer.voiceSource?.disconnect(); peer.voiceGain?.disconnect(); peer.voiceSink?.disconnect(); } catch { /* already gone */ }
    peer.voiceSource = null;
    peer.voiceGain = null;
    if (!ctx) { peer.audio.muted = false; return; } // no Web Audio: fall back to the element
    // iPad/iPhone web: Safari's Web Audio can play remote voice as silence once the mic is in voice mode,
    // so voice plays through the element there. The meter listens only (not connected to the speaker).
    if (appleWeb) {
      peer.audio.muted = false;
      peer.voiceSource = ctx.createMediaStreamSource(stream);
      peer.voiceMeter = ctx.createAnalyser();
      peer.voiceMeter.fftSize = 256;
      peer.voiceGain = null;
      const sink = ctx.createGain(); // Safari only runs nodes that lead to the speaker: silent path
      sink.gain.value = 0;
      peer.voiceSource.connect(peer.voiceMeter).connect(sink).connect(ctx.destination);
      peer.voiceSink = sink;
      return;
    }
    peer.voiceSource = ctx.createMediaStreamSource(stream);
    peer.voiceGain = ctx.createGain();
    peer.voiceSource.connect(peer.voiceGain).connect(ctx.destination);
    peer.voiceMeter = ctx.createAnalyser();
    peer.voiceMeter.fftSize = 256;
    peer.voiceGain.connect(peer.voiceMeter);
  }
  // Diagnostics: how loud each member's voice is right now at the speaker (0 = silent), and the engine state.
  function voiceLevels() {
    const out = { engine: voiceContext?.state || "none" };
    const data = new Uint8Array(256);
    peers.forEach((peer, id) => {
      if (!peer.voiceMeter) { out[id] = -1; return; }
      peer.voiceMeter.getByteTimeDomainData(data);
      out[id] = Math.max(...data.map((v) => Math.abs(v - 128)));
    });
    return out;
  }
  function applyAudible() {
    peers.forEach((peer, id) => {
      const audible = !outputMuted && !(audibleIds.size > 0 && !audibleIds.has(id)) && !(silenced(id) && id !== roomOwnerId);
      if (peer.voiceGain) peer.voiceGain.gain.value = audible ? outputVolume : 0;
      else if (peer.audio) { peer.audio.muted = !audible || outputVolume === 0; peer.audio.volume = outputVolume; } // iPad/iPhone ignore volume: fully left mutes
    });
  }
  let outputMuted = false;
  let outputVolume = 1; // this channel's volume, 0..1 (Settings → Volume per channel)
  function setVolume(volume) {
    outputVolume = Math.max(0, Math.min(1, Number(volume)));
    if (!Number.isFinite(outputVolume)) outputVolume = 1;
    applyAudible();
  }
  let playbackBlocked = false;
  // Try to (re)start every incoming voice stream. Browsers only allow this after the user has tapped the page.
  function resumeAudio() {
    if (voiceContext?.state === "suspended") voiceContext.resume().then(() => { playbackBlocked = false; }).catch(() => {});
    peers.forEach((peer) => {
      if (!peer.audio || !peer.audio.paused) return;
      peer.audio.play().then(() => { playbackBlocked = false; }).catch(() => {
        if (peer.voiceGain && voiceContext?.state === "running") return; // voice already plays through Web Audio
        playbackBlocked = true;
        callbacks.onVoicePlaybackBlocked?.();
      });
    });
  }
  // Emergency call to everyone in this channel. Location is included only when the sender allowed it.
  async function sendSos({ lat = null, lon = null, cancel = false } = {}) {
    if (!activeChannel || !roomConnected) throw new Error("Not connected");
    const payload = { senderId: clientId, name: myName(), cancel };
    if (Number.isFinite(lat) && Number.isFinite(lon)) Object.assign(payload, { lat, lon });
    return activeChannel.send({ type: "broadcast", event: "sos", payload });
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
  // Real-time voice: 10 ms Opus packets (default 20 ms) with in-band error correction.
  function lowLatency(desc) {
    if (!desc?.sdp) return desc;
    const opus = desc.sdp.match(/a=rtpmap:(\d+) opus\/48000/i)?.[1];
    if (!opus) return desc;
    let sdp = desc.sdp.replace(new RegExp(`(a=fmtp:${opus} [^\r\n]*)`), (line) => {
      let out = line;
      if (!/minptime=/.test(out)) out += ";minptime=10";
      else out = out.replace(/minptime=\d+/, "minptime=10");
      if (!/useinbandfec=/.test(out)) out += ";useinbandfec=1";
      // Silence suppression: a muted (idle) mic sends ~2 packets/s instead of 100, which keeps Wi-Fi and
      // the CPU asleep between transmissions. Speech still goes out at once in 10 ms packets.
      if (!/usedtx=/.test(out)) out += ";usedtx=1";
      else out = out.replace(/usedtx=\d/, "usedtx=1");
      return out;
    });
    sdp = sdp.replace(/a=ptime:\d+\r\n/g, "").replace(/a=maxptime:\d+\r\n/g, "");
    sdp = sdp.replace(new RegExp(`(a=fmtp:${opus} [^\r\n]*\r\n)`), "$1a=ptime:10\r\n");
    return { type: desc.type, sdp };
  }
  async function voicePriority(sender) {
    try {
      const params = sender.getParameters();
      if (!params.encodings?.length) return;
      params.encodings.forEach((e) => { e.priority = "high"; e.networkPriority = "high"; });
      await sender.setParameters(params);
    } catch { /* optional */ }
  }
  function audioSender(pc) {
    return pc.getTransceivers().find((t) => t.receiver.track?.kind === "audio")?.sender || pc.getSenders()[0];
  }
  // Parked: the mic is open but detached from the links, so an idle radio sends no voice packets at all (a muted
  // track still sends ~9 a second to every member). A press re-attaches it while the track is being unmuted.
  let micParked = true;
  let parkTimer = null;
  // A break in the packet stream shorter than ~2 s makes the listener's jitter buffer add up to a second of lag
  // (it takes the break for network delay). So: park only after a long quiet time, never between replies.
  const PARK_AFTER_MS = 120000;
  // So where a link must not carry the mic for a moment (direct talk to someone else, mic just closed) it carries a
  // generated silent track instead of nothing. It has no microphone behind it.
  let silent = null;
  function silentTrack() {
    if (silent && silent.readyState === "live") return silent;
    const ctx = getVoiceContext();
    if (!ctx) return null;
    const out = ctx.createMediaStreamDestination(), gain = ctx.createGain(), source = ctx.createOscillator();
    gain.gain.value = 0;
    source.connect(gain).connect(out); // a running (muted) source: without one the stream produces no audio frames at all
    source.start();
    return (silent = out.stream.getAudioTracks()[0]);
  }
  const attachAll = () => Promise.all([...peers.values()].map((peer) => attachMic(peer.pc)));
  function parkMicSoon() {
    if (micParked) return;
    clearTimeout(parkTimer);
    parkTimer = setTimeout(() => { if (!transmitting) { micParked = true; attachAll().catch(() => {}); } }, PARK_AFTER_MS);
  }
  const wantedTrack = new WeakMap(); // sender → track it was last told to send
  async function attachMic(pc) {
    const sender = audioSender(pc);
    const peerId = [...peers.entries()].find(([, p]) => p.pc === pc)?.[0];
    const track = micParked ? null : !micTrack || privateTo && peerId !== privateTo ? silentTrack() : micTrack; // a direct call reaches one member only
    // Compare with the last requested track: sender.track lags while an earlier replaceTrack is still running.
    const current = wantedTrack.has(sender) ? wantedTrack.get(sender) : sender?.track;
    if (sender && current !== track) {
      wantedTrack.set(sender, track);
      await sender.replaceTrack(track).catch(() => { if (wantedTrack.get(sender) === track) wantedTrack.delete(sender); });
    }
    if (sender && micTrack) voicePriority(sender);
  }

  function dropPeer(peerId) {
    const peer = peers.get(peerId);
    if (!peer) return;
    peer.pc.onconnectionstatechange = null;
    clearTimeout(peer.iceTimer);
    peer.pc.close();
    peer.drop();
    try { peer.voiceSource?.disconnect(); peer.voiceGain?.disconnect(); peer.voiceSink?.disconnect(); } catch { /* already gone */ }
    peer.audio?.remove();
    peers.delete(peerId);
    callbacks.onLinks?.();
  }

  function createPeer(peerId) {
    if (peers.has(peerId)) return peers.get(peerId);
    const pc = new RTCPeerConnection({ iceServers, bundlePolicy: "max-bundle" });
    const peer = { pc, audio: null, created: Date.now(), lastRepair: 0, candidates: [] };
    // Browsers never finish a WebRTC step whose link is closed meanwhile. gone ends those waits, so a drop in the
    // middle of one can't block every later signal from that person (LINKING… until the app was restarted).
    peer.gone = new Promise((_, reject) => { peer.drop = () => reject(new Error("link closed")); });
    peer.gone.catch(() => {});
    peers.set(peerId, peer);
    // Only the offering side creates the audio line; the answering side reuses the one from the offer.
    if (shouldOffer(peerId)) {
      pc.addTransceiver("audio", { direction: "sendrecv" });
      attachMic(pc);
    }
    pc.onicecandidate = ({ candidate }) => {
      if (!candidate) return;
      // Members on newer versions get the addresses found within 100 ms in one message; older ones one each.
      if (!activeChannel?.presenceState()[peerId]?.[0]?.ices) { sendSignal(peerId, { type: "ice", candidate: candidate.toJSON(), id: peer.linkId }).catch(() => {}); return; }
      peer.iceOut = peer.iceOut || [];
      peer.iceOut.push(candidate.toJSON());
      if (!peer.iceTimer) peer.iceTimer = setTimeout(() => {
        peer.iceTimer = null;
        const list = peer.iceOut.splice(0);
        if (list.length && peers.get(peerId) === peer) sendSignal(peerId, { type: "ices", candidates: list, id: peer.linkId }).catch(() => {});
      }, 100);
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
      const stream = event.streams[0] || new MediaStream([event.track]);
      peer.audio.srcObject = stream;
      // Voice plays through a shared, already-running audio engine (the same one that keeps beeps working),
      // so a link created while the phone was locked or not recently tapped is never left silent.
      // The element stays attached but muted: Chrome only feeds remote WebRTC audio to Web Audio when it is.
      peer.audio.muted = true;
      routeVoice(peer, stream); // on iPad/iPhone web this unmutes the element instead
      applyAudible();
      if (voiceContext && voiceContext.state !== "running") {
        voiceContext.resume().catch(() => {});
        setTimeout(() => { if (voiceContext.state !== "running") { playbackBlocked = true; callbacks.onVoicePlaybackBlocked?.(); } }, 500);
      }
      peer.audio.play().catch(() => {});
    };
    pc.onconnectionstatechange = () => callbacks.onLinks?.();
    callbacks.onLinks?.();
    return peer;
  }

  const whileOpen = (peer, step) => Promise.race([step, peer.gone]);

  async function sendOffer(peerId, peer) {
    if (peer.pc.signalingState !== "stable" || peer.offering) return;
    peer.offering = true;
    try {
      // Each offer gets an id; only the answer to this offer is used (a reply to an older offer would
      // connect to a link the other side already closed: "connected" but no voice).
      peer.linkId = Math.random().toString(36).slice(2, 10);
      await whileOpen(peer, peer.pc.setLocalDescription(lowLatency(await whileOpen(peer, peer.pc.createOffer()))));
      await sendSignal(peerId, { type: "offer", description: peer.pc.localDescription, id: peer.linkId });
    } catch (error) {
      if (peers.get(peerId) === peer) callbacks.onError?.(`Couldn’t start voice link: ${error.message}`); // a replaced link is not an error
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

  // Signals from one peer are handled one at a time: two answers arriving together (after a repair and a
  // presence refresh) would otherwise both pass the state check and the second would fail as "stable".
  const signalQueues = new Map();
  function handleSignal(message) {
    const from = message?.from;
    const next = (signalQueues.get(from) || Promise.resolve()).then(() => handleSignalNow(message));
    signalQueues.set(from, next);
    next.finally(() => { if (signalQueues.get(from) === next) signalQueues.delete(from); });
    return next;
  }

  async function handleSignalNow({ from, signal }) {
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
        peer.linkId = signal.id || null;
        await whileOpen(peer, peer.pc.setRemoteDescription(lowLatency(signal.description)));
        peer.pc.getTransceivers().forEach((t) => { t.direction = "sendrecv"; });
        await whileOpen(peer, attachMic(peer.pc));
        await whileOpen(peer, flushCandidates(peer));
        await whileOpen(peer, peer.pc.setLocalDescription(lowLatency(await whileOpen(peer, peer.pc.createAnswer()))));
        await sendSignal(from, { type: "answer", description: peer.pc.localDescription, id: signal.id });
      } else if (signal.type === "answer") {
        const peer = peers.get(from);
        if (signal.id && peer?.linkId && signal.id !== peer.linkId) { console.warn("talkwave: ignored answer to an older offer"); return; }
        if (peer?.pc.signalingState === "have-local-offer") {
          await whileOpen(peer, peer.pc.setRemoteDescription(lowLatency(signal.description)));
          await whileOpen(peer, flushCandidates(peer));
        }
      } else if (signal.type === "ice" && signal.candidate || signal.type === "ices" && Array.isArray(signal.candidates)) {
        const peer = peers.get(from) || createPeer(from);
        if (signal.id && peer.linkId && signal.id !== peer.linkId) return; // candidate of a closed link
        const list = signal.type === "ices" ? signal.candidates.slice(0, 50) : [signal.candidate];
        for (const candidate of list) {
          if (peer.pc.remoteDescription) await whileOpen(peer, peer.pc.addIceCandidate(candidate).catch(() => {}));
          else peer.candidates.push(candidate);
        }
      }
    } catch (error) {
      // An out-of-date answer or offer that lost a race is harmless: the newer link is already set up.
      if (/wrong state|stable|link closed/i.test(error?.message || "")) { console.warn("talkwave: ignored stale signal", error.message); return; }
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
    if (voiceContext && voiceContext.state !== "running") voiceContext.resume().catch(() => {});
    peers.forEach((peer) => { if (peer.audio?.paused && peer.audio.srcObject) peer.audio.play().catch(() => {}); });
    const now = Date.now();
    peers.forEach((peer, id) => {
      const state = peer.pc.connectionState;
      const healthy = state === "connected" || state === "connecting" && now - peer.created < LINK_TIMEOUT_MS;
      if (state === "connected") { repairs.delete(id); return; }
      if (healthy || now - Math.max(peer.created, peer.lastRepair) < repairWait(id)) return;
      peer.lastRepair = now;
      repairs.get(id).tries++;
      if (shouldOffer(id)) restartPeer(id);
      else {
        // Start clean: a setup step that hangs here would block the new offer too. A link that is only
        // "disconnected" stays, as it can still come back by itself.
        if (state !== "disconnected") { dropPeer(id); createPeer(id).lastRepair = now; }
        sendSignal(id, { type: "request-offer" }).catch(() => {});
      }
    });
  }

  /* ---------- channel ---------- */
  async function disconnect() {
    connectGen++; // stops any connect() still in progress
    return leaveRoom();
  }
  async function leaveRoom() {
    roomConnected = false;
    roomLocked = false;
    roomOwnerId = null;
    roster = new Map();
    privateTo = null;
    ownOnlineAt = null;
    clearInterval(watchdog);
    repairs.clear();
    [...peers.keys()].forEach(dropPeer);
    heldSignals = [];
    const channel = activeChannel;
    activeChannel = undefined;
    if (channel && client) await client.removeChannel(channel);
  }

  // Each connect() gets a number; a newer call (quick channel switch) makes older ones stop where they are,
  // so an old room can never be left subscribed in the background.
  let connectGen = 0;
  async function connect(roomId, roomName, listeners = {}, memberKey = null) {
    callbacks = listeners;
    nameRoom = roomId;
    if (!configured()) {
      callbacks.onStatus?.("demo");
      return false;
    }
    const gen = ++connectGen; // any older connect() still running is now stale
    const stale = () => gen !== connectGen;
    try {
      await leaveRoom();
      if (stale()) return false;
      await getClient();
      clientId = await ensureUser();
      await loadIceServers();
      if (stale()) return false;
      const topic = `talkwave:${roomId}`;
      const access = await client.rpc("join_room", memberKey ? { p_topic: topic, p_key: memberKey } : { p_topic: topic });
      if (stale()) return false;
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
          if (payload.on && !isPresent(payload.senderId)) return; // ignore spoofed sender IDs (a stop is always safe)
          if (payload.to && payload.to !== clientId) return; // a direct call between two other members
          if (payload.on && silenced(payload.senderId) && payload.senderId !== roomOwnerId) return; // muted or listen-only
          if (!transmitting) parkMicSoon(); // a conversation is going on: stay attached for the reply
          const now = Date.now();
          const at = Number(payload.at);
          callbacks.onTalking?.({
            senderId: payload.senderId,
            name: String(payload.name || "Guest").slice(0, 32),
            on: Boolean(payload.on),
            direct: Boolean(payload.to),
            at: Number.isFinite(at) && Math.abs(now - at) < 10000 ? at : now,
          });
        })
        .on("broadcast", { event: "direct" }, ({ payload }) => {
          if (!payload || typeof payload.senderId !== "string" || payload.senderId === clientId || payload.to !== clientId) return;
          if (payload.on && !isPresent(payload.senderId)) return;
          callbacks.onDirect?.({ senderId: payload.senderId, name: String(payload.name || "Guest").slice(0, 32), on: Boolean(payload.on) });
        })
        .on("broadcast", { event: "rtc-signal" }, ({ payload }) => receiveSignal(payload))
        .on("broadcast", { event: "member-update" }, () => { if (channel === activeChannel) refreshRosterSoon(); })
        .on("broadcast", { event: "sos" }, ({ payload }) => {
          if (!payload || typeof payload.senderId !== "string" || payload.senderId === clientId || !isPresent(payload.senderId)) return;
          const lat = Number(payload.lat), lon = Number(payload.lon);
          const located = Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
          callbacks.onSos?.({
            senderId: payload.senderId,
            name: String(payload.name || "Guest").slice(0, 32),
            lat: located ? lat : null,
            lon: located ? lon : null,
            cancel: Boolean(payload.cancel),
          });
        })
        .on("broadcast", { event: "location" }, ({ payload }) => {
          if (!payload || typeof payload.senderId !== "string" || payload.senderId === clientId || !isPresent(payload.senderId)) return;
          if (payload.stop) return callbacks.onLocation?.({ senderId: payload.senderId, stop: true });
          const lat = Number(payload.lat), lon = Number(payload.lon), acc = Number(payload.acc);
          if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return;
          callbacks.onLocation?.({ senderId: payload.senderId, lat, lon, acc: Number.isFinite(acc) ? acc : null });
        })
        .on("broadcast", { event: "room-control" }, ({ payload }) => {
          if (!payload || channel !== activeChannel) return;
          refreshRosterSoon(); // the lock state is read back from the server

        })
        .on("broadcast", { event: "remove-member" }, async ({ payload }) => {
          if (!payload || channel !== activeChannel) return;
          if (payload.senderId !== roomOwnerId && rosterOf(payload.senderId).role !== "cohost") return;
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
        // Someone joined while we are talking: tell them at once instead of at the next heartbeat.
        .on("presence", { event: "join" }, ({ key }) => {
          if (channel === activeChannel && key !== clientId && !roster.has(key)) refreshRosterSoon(); // a new member's role
          if (channel !== activeChannel || !transmitting || key === clientId) return;
          sendTalking(true, true).catch(() => {});
        })
        .subscribe(async (status, error) => {
          if (channel !== activeChannel) { client.removeChannel(channel).catch?.(() => {}); return; } // a room we already left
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
              loadRoster(channel).catch(() => {});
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

  // Roles, mutes and team names come from the server, never from a message payload.
  let rosterTimer = null;
  async function loadRoster(channel = activeChannel) {
    if (!channel || channel !== activeChannel || !client) return;
    const result = await client.rpc("room_roster", { p_topic: channel.subTopic || channel.topic.replace(/^realtime:/, "") });
    if (result.error || channel !== activeChannel) return;
    roster = new Map((result.data?.members || []).map((m) => [m.id, { role: m.role || "member", muted: Boolean(m.muted), teamName: String(m.team_name || "").slice(0, 24) }]));
    roomOwnerId = result.data?.host || roomOwnerId;
    roomLocked = Boolean(result.data?.locked);
    // The removed list can shrink too (let back in): voice links follow it from the next sync.
    if (Array.isArray(result.data?.banned)) {
      const before = banned;
      banned = new Set(result.data.banned.filter((id) => typeof id === "string"));
      // Someone let back in who is already here gets a voice link now (links are otherwise only built on joins and leaves).
      if ([...before].some((id) => !banned.has(id))) syncPeers();
    }
    applyAudible();
    if (transmitting && silenced(clientId) && roomOwnerId !== clientId) callbacks.onSilenced?.();
    emitPresence(channel);
  }
  function refreshRosterSoon() {
    clearTimeout(rosterTimer);
    rosterTimer = setTimeout(() => loadRoster().catch(() => {}), 150);
  }
  async function manage(rpc, args, targetId) {
    if (!activeChannel || !roomConnected) throw new Error("Join the channel first.");
    const channel = activeChannel;
    if (managerLevel() === 0) throw new Error("Only the host or a co-host can do that.");
    const result = await client.rpc(rpc, { p_topic: channel.subTopic || channel.topic.replace(/^realtime:/, ""), p_user: targetId, ...args });
    if (result.error) throw new Error(rpcError(result.error) === "not_host" ? "Only the host can change that member." : result.error.message);
    await loadRoster(channel);
    await channel.send({ type: "broadcast", event: "member-update", payload: { senderId: clientId } });
  }
  const setMemberRole = (id, role) => manage("set_member_role", { p_role: role }, id);
  const setMemberMuted = (id, muted) => manage("set_member_muted", { p_muted: Boolean(muted) }, id);
  const setTeamName = (id, name) => manage("set_team_name", { p_name: String(name || "").slice(0, 24) }, id);

  async function setRoomLocked(locked) {
    if (!activeChannel || !roomConnected) throw new Error("Join the channel before changing its lock.");
    const channel = activeChannel;
    if (managerLevel() === 0) throw new Error("Only the host or a co-host can change the lock.");
    const result = await client.rpc("set_room_lock", { p_topic: channel.subTopic || channel.topic.replace(/^realtime:/, ""), p_locked: Boolean(locked) });
    if (result.error) throw new Error(rpcError(result.error) === "not_host" ? "Only the host or a co-host can change the lock." : result.error.message);
    roomLocked = Boolean(locked);
    emitPresence(channel);
    await channel.send({ type: "broadcast", event: "room-control", payload: { senderId: clientId, locked: roomLocked } });
    return roomLocked;
  }

  async function removeMember(targetId) {
    if (!activeChannel || !roomConnected) throw new Error("Join the channel before removing a member.");
    const channel = activeChannel;
    const snapshot = roomSnapshot(channel);
    if (managerLevel() === 0) throw new Error("Only the host or a co-host can remove members.");
    const entry = snapshot.entries.find(({ id }) => id === targetId);
    if (!targetId || targetId === clientId || !entry) throw new Error("That member is no longer in the channel.");
    // The name kept for the host's removed list (team name first, as the host saw it).
    const shown = String(roster.get(targetId)?.teamName || entry.meta?.name || "").slice(0, 32);
    const result = await client.rpc("remove_member", { p_topic: channel.subTopic || channel.topic.replace(/^realtime:/, ""), p_user: targetId, p_name: shown || null });
    if (result.error) throw new Error(rpcError(result.error) === "not_host" ? "Only the host can remove that member." : result.error.message);
    banned.add(targetId);
    dropPeer(targetId);
    emitPresence(channel);
    await channel.send({ type: "broadcast", event: "remove-member", payload: { senderId: clientId, targetId } });
  }

  // Removed people of this channel, newest first (host and co-hosts): [{ id, name, at }].
  async function removedMembers() {
    if (!activeChannel || !roomConnected) throw new Error("Join the channel first.");
    if (managerLevel() === 0) throw new Error("Only the host or a co-host can see who was removed.");
    const channel = activeChannel;
    const result = await client.rpc("removed_members", { p_topic: channel.subTopic || channel.topic.replace(/^realtime:/, "") });
    if (result.error) throw new Error(rpcError(result.error) === "not_host" ? "Only the host or a co-host can see who was removed." : result.error.message);
    return (Array.isArray(result.data) ? result.data : []).filter((m) => m && typeof m.id === "string")
      .map((m) => ({ id: m.id, name: String(m.name || "Member").slice(0, 32), at: m.at || null }));
  }

  // Let a removed person back in: they can join again with the same code.
  async function letBackIn(targetId) {
    if (!activeChannel || !roomConnected) throw new Error("Join the channel first.");
    if (managerLevel() === 0) throw new Error("Only the host or a co-host can let someone back in.");
    const channel = activeChannel;
    const result = await client.rpc("let_back_in", { p_topic: channel.subTopic || channel.topic.replace(/^realtime:/, ""), p_user: targetId });
    if (result.error) throw new Error(rpcError(result.error) === "not_host" ? "Only the host or a co-host can let someone back in." : result.error.message);
    banned.delete(targetId);
    syncPeers();
    await loadRoster(channel);
    await channel.send({ type: "broadcast", event: "room-control", payload: { senderId: clientId, locked: roomLocked } });
  }

  /* ---------- microphone and talking ---------- */
  // Attach during transmission, or detach completely in RX mode.
  async function setMic(stream) {
    const track = stream?.getAudioTracks()[0] || null;
    if (track) track.enabled = transmitting;
    micTrack = track;
    if (!track) parkMicSoon(); // links stay on silence for a while, then send nothing
    await attachAll();
  }

  function sendTalking(on, heartbeat = false) {
    if (!activeChannel || !roomConnected) return Promise.resolve();
    if (on && !heartbeat) talkStartedAt = Date.now();
    const payload = { senderId: clientId, name: myName(), on, at: talkStartedAt };
    if (privateTo) payload.to = privateTo;
    return activeChannel.send({ type: "broadcast", event: "talking", payload });
  }

  // Direct call start / hang-up, sent only to tell the other member (voice still flows only while talking).
  function sendDirect(to, on) {
    if (!activeChannel || !roomConnected || !to) return Promise.resolve();
    return activeChannel.send({ type: "broadcast", event: "direct", payload: { senderId: clientId, name: myName(), to, on } });
  }

  // Instant: no renegotiation, just unmute the already-attached track.
  // While talking, repeat the "talking" signal so a lost start or stop message heals within seconds
  // (listeners drop a speaker they haven't heard from for 4 s).
  let talkHeartbeat = null;
  // to: a member id for a direct call (only they get the voice), or null for the whole channel.
  let transmitGen = 0; // newest press or release wins, also while a direct press is still re-routing the mic
  async function transmit(on, to = null) {
    const gen = ++transmitGen;
    clearTimeout(parkTimer);
    if (on) {
      const next = to && isPresent(to) ? to : null;
      const reroute = next !== privateTo;
      const wasParked = micParked;
      privateTo = next;
      micParked = false;
      if (reroute) await attachAll();
      else if (wasParked) attachAll().catch(() => {}); // nothing to wait for: runs while the mic is unmuted below
      if (gen !== transmitGen) return; // released (or pressed again) meanwhile: never open the mic late
    }
    transmitting = on;
    if (micTrack) micTrack.enabled = on;
    clearInterval(talkHeartbeat);
    talkHeartbeat = on ? setInterval(() => { if (transmitting) sendTalking(true, true).catch(() => {}); }, 1500) : null;
    sendTalking(on).catch(() => {});
    if (!on) parkMicSoon();
    if (!on) setTimeout(() => {
      if (transmitting || gen !== transmitGen) return;
      sendTalking(false).catch(() => {}); // repeat the stop once
      if (privateTo) { privateTo = null; attachAll().catch(() => {}); }
    }, 400);
  }

  // Diagnostics: which network routes (ICE candidates) each link found and whether any pair works.
  async function linkStats() {
    const out = [];
    for (const [id, peer] of peers) {
      const report = await peer.pc.getStats();
      const local = [], remote = [], pairs = [];
      let inBytes = 0, inPackets = 0, outPackets = 0;
      report.forEach((s) => {
        if (s.type === "local-candidate") local.push(`${s.candidateType}/${s.protocol}`);
        if (s.type === "remote-candidate") remote.push(`${s.candidateType}/${s.protocol}`);
        if (s.type === "candidate-pair") pairs.push(s.state);
        if (s.type === "inbound-rtp" && s.kind === "audio") { inBytes = s.bytesReceived; inPackets = s.packetsReceived; }
        if (s.type === "outbound-rtp" && s.kind === "audio") outPackets = s.packetsSent;
      });
      const sender = audioSender(peer.pc), track = sender?.track;
      out.push({ id, state: peer.pc.connectionState, ice: peer.pc.iceConnectionState, local, remote, pairs, inBytes, inPackets, outPackets, sending: track ? (track === micTrack ? "mic" : "silence") : "nothing" });
    }
    return out;
  }

  // Link health for each member: round-trip time, packet loss and whether voice goes through the relay.
  const lossBase = new Map(); // peerId -> { lost, received } at the previous check
  async function linkHealth() {
    const out = [];
    for (const [id, peer] of peers) {
      if (peer.pc.connectionState !== "connected") { out.push({ id, state: peer.pc.connectionState }); continue; }
      const report = await peer.pc.getStats();
      let pair = null, lost = 0, received = 0;
      const byId = new Map();
      report.forEach((s) => {
        byId.set(s.id, s);
        if (s.type === "transport" && s.selectedCandidatePairId) pair = s.selectedCandidatePairId;
        if (s.type === "inbound-rtp" && s.kind === "audio") { lost += s.packetsLost || 0; received += s.packetsReceived || 0; }
      });
      let selected = pair ? byId.get(pair) : null;
      if (!selected) report.forEach((s) => { if (s.type === "candidate-pair" && s.nominated && s.state === "succeeded") selected = s; });
      const rtt = Number.isFinite(selected?.currentRoundTripTime) ? Math.round(selected.currentRoundTripTime * 1000) : null;
      const local = selected ? byId.get(selected.localCandidateId) : null;
      const remote = selected ? byId.get(selected.remoteCandidateId) : null;
      const relay = local?.candidateType === "relay" || remote?.candidateType === "relay";
      const prev = lossBase.get(id) || { lost: 0, received: 0 };
      lossBase.set(id, { lost, received });
      const dLost = Math.max(0, lost - prev.lost), dRecv = Math.max(0, received - prev.received);
      const loss = dLost + dRecv > 20 ? Math.round((dLost / (dLost + dRecv)) * 100) : null;
      const quality = (rtt != null && rtt > 400) || (loss != null && loss > 8) ? "poor" : (rtt != null && rtt > 180) || (loss != null && loss > 2) ? "fair" : "good";
      out.push({ id, state: "connected", rtt, loss, relay, quality });
    }
    return out;
  }

  // Diagnostics: where voice delay goes on this phone. For each member we hear: the jitter buffer (average ms
  // held before playing), arrival jitter and round trip; plus this phone's audio engine delay (base and output).
  async function voiceDelay() {
    const ms = (v) => (Number.isFinite(v) ? Math.round(v * 1000) : null);
    const out = { engine: voiceContext ? { base: ms(voiceContext.baseLatency), out: ms(voiceContext.outputLatency) } : null, members: [] };
    for (const [id, peer] of peers) {
      if (peer.pc.connectionState !== "connected") continue;
      const report = await peer.pc.getStats();
      let buf = null, target = null, jitter = null, rtt = null;
      report.forEach((s) => {
        if (s.type === "inbound-rtp" && s.kind === "audio" && s.jitterBufferEmittedCount > 0) {
          buf = ms(s.jitterBufferDelay / s.jitterBufferEmittedCount);
          if (s.jitterBufferTargetDelay) target = ms(s.jitterBufferTargetDelay / s.jitterBufferEmittedCount);
          jitter = ms(s.jitter);
        }
        if (s.type === "candidate-pair" && s.nominated && s.state === "succeeded") rtt = ms(s.currentRoundTripTime);
      });
      out.members.push({ id: id.slice(0, 6), buf, target, jitter, rtt });
    }
    return out;
  }

  // Opt-in live location for the member map. Sent only while sharing is on, never stored by the server.
  async function sendLocation({ lat, lon, acc = null, stop = false }) {
    if (!activeChannel || !roomConnected) return;
    const payload = stop ? { senderId: clientId, stop: true } : { senderId: clientId, lat, lon, acc: Number.isFinite(acc) ? Math.round(acc) : null };
    return activeChannel.send({ type: "broadcast", event: "location", payload });
  }

  function links() {
    return [...peers.entries()].map(([id, peer]) => ({ id, state: peer.pc.connectionState }));
  }

  // Re-announce presence after you change your name in this channel.
  async function refreshName() {
    try { if (activeChannel) await activeChannel.track(presencePayload()); } catch {}
  }

  return {
    refreshName,
    auth,
    accountChannels,
    configured,
    connect,
    disconnect,
    setRoomLocked,
    removeMember,
    removedMembers,
    letBackIn,
    setMemberRole,
    setMemberMuted,
    setTeamName,
    setMic,
    transmit,
    sendDirect,
    setAudible,
    links,
    linkStats,
    linkHealth,
    voiceDelay,
    sendLocation,
    relayAvailable: () => relayAvailable,
    resumeAudio,
    setOutputMuted,
    setVolume,
    sendSos,
    playbackBlocked: () => playbackBlocked,
    voiceLevels,
    isConnected: () => roomConnected,
    clientId: () => clientId,
    talkStartedAt: () => talkStartedAt,
  };
};
window.talkwaveBackend = makeTalkwaveBackend();
window.talkwaveBackend.createListener = () => makeTalkwaveBackend({ listener: true });
