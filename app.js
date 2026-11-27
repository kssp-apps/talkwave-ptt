// Talkwave-PTT — push-to-talk only. No text chat, no recordings: voice is live while the button is held.
const config = window.TALKWAVE_CONFIG || {};
// Inside the Android/iOS app there is no keyboard hint to show.
if (window.Capacitor?.isNativePlatform?.()) document.documentElement.classList.add("native-app");
// Inside the installed app, site pages open in the phone's browser instead of replacing the radio.
if (window.Capacitor?.isNativePlatform?.()) {
  const site = (window.TALKWAVE_CONFIG?.publicUrl || "https://kssp-apps.github.io/talkwave-ptt/").replace(/\/?$/, "/");
  document.querySelectorAll(".site-links a").forEach((a) => {
    const path = a.getAttribute("href");
    if (path.startsWith("download")) { a.nextSibling?.remove?.(); a.remove(); return; }
    a.href = site + path;
    a.target = "_blank";
    a.rel = "noopener";
  });
}
const audioRoute = window.Capacitor?.Plugins?.AudioRoute;
if (audioRoute) document.documentElement.classList.add("has-audio-route");
const backend = window.talkwaveBackend;
const $ = (selector) => document.querySelector(selector);
const radio = $("#radio");
const ptt = $("#ptt");
const pttLabel = $("#ptt-label");
const MAX_TALK_SECONDS = 60;

const state = {
  name: localStorage.getItem("talkwave-display-name") || config.displayName || "Guest",
  channels: loadChannels(),
  current: null,
  members: [],
  talkers: new Map(), // senderId -> { name, at, timer }
  mode: "idle", // idle | connecting | talking
  holding: false,
  spaceDown: false,
  beeps: localStorage.getItem("talkwave-beeps") !== "off",
  stream: null,
  talkStarted: 0,
  power: localStorage.getItem("talkwave-power") !== "off",
  ticker: null,
  meter: null,
};
let audioContext;
let toastTimer;

window.TALKWAVE_DISPLAY_NAME = state.name;

/* ---------- helpers ---------- */
function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
function initial(name) { return escapeHTML((String(name).trim()[0] || "G").toUpperCase()); }
function notify(message) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 2600);
}
function newCode() {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  const chars = [];
  // Rejection sampling avoids modulo bias in the random code.
  while (chars.length < 8) {
    for (const b of crypto.getRandomValues(new Uint8Array(16))) {
      if (b < 248 && chars.length < 8) chars.push(alphabet[b % alphabet.length]);
    }
  }
  return `${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
}
function cleanCode(value) { return String(value || "").toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 24); }
function formatTime(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/* ---------- channels ---------- */
function loadChannels() {
  try {
    const saved = JSON.parse(localStorage.getItem("talkwave-channels") || "[]");
    if (Array.isArray(saved) && saved.length) return saved.filter((c) => c && c.code && c.name);
  } catch { /* ignore broken storage */ }
  return [{ name: "My channel", code: newCode() }];
}
function saveChannels() { localStorage.setItem("talkwave-channels", JSON.stringify(state.channels)); }

function renderChannels() {
  const index = state.channels.findIndex((c) => c.code === state.current?.code);
  $("#ch-num").textContent = String(index + 1).padStart(2, "0");
  const list = $("#console-channels");
  if (!list) return;
  list.innerHTML = state.channels.map((c, i) => {
    const current = c.code === state.current?.code;
    return `<li><button data-code="${escapeHTML(c.code)}" aria-current="${current}"><span class="num">${String(i + 1).padStart(2, "0")}</span><span>${escapeHTML(c.name)}</span>${current && state.talkers.size ? '<span class="live" aria-label="live"></span>' : ""}<span class="code">${escapeHTML(c.code)}</span></button></li>`;
  }).join("");
  list.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => selectChannel(b.dataset.code)));
}
function stepChannel(delta) {
  if (state.channels.length < 2) { notify("Only one channel. Press NEW to add or join another."); return; }
  const index = state.channels.findIndex((c) => c.code === state.current?.code);
  const next = state.channels[(index + delta + state.channels.length) % state.channels.length];
  beep("key");
  selectChannel(next.code);
}

function selectChannel(code) {
  const channel = state.channels.find((c) => c.code === code);
  if (!channel || channel.code === state.current?.code) return;
  stopTalking();
  state.current = channel;
  localStorage.setItem("talkwave-last-channel", code);
  state.talkers.forEach((t) => clearTimeout(t.timer));
  state.talkers.clear();
  state.members = [];
  $("#channel-name").textContent = channel.name.toUpperCase();
  $("#channel-code").textContent = channel.code;
  renderChannels();
  render();
  connect();
  if (state.power && typeof keepAlive === "function") keepAlive(true);
}

function addChannel(name, code) {
  code = cleanCode(code) || newCode();
  name = String(name || "").trim().slice(0, 28) || `Channel ${code.slice(0, 4)}`;
  let channel = state.channels.find((c) => c.code === code);
  if (!channel) {
    channel = { name, code };
    state.channels.push(channel);
    saveChannels();
  }
  selectChannel(channel.code);
  return channel;
}

/* ---------- connection ---------- */
function setStatus(kind, text) {
  const pill = $("#status-pill");
  pill.className = `lcd-tag ${kind === "live" ? "" : "off"}`;
  $("#status-text").textContent = text.replace("…", "").toUpperCase().slice(0, 6);
  state.statusKind = kind;
  renderSoon?.();
}

function connect() {
  if (!state.power) return;
  state.connectAt = Date.now();
  if (!backend?.configured()) {
    setStatus("warn", "Demo");
    state.members = [{ id: "me", name: state.name, self: true }];
    render();
    return;
  }
  setStatus("", "Connecting…");
  backend.connect(state.current.code, state.current.name, {
    onStatus: (status) => {
      if (status === "connected") setStatus("live", "Live");
      else if (status === "error") setStatus("warn", "Reconnecting");
    },
    onPresence: (members) => {
      state.members = members;
      // A speaker who left the channel no longer holds it.
      const ids = new Set(members.map((m) => m.id));
      for (const id of [...state.talkers.keys()]) if (!ids.has(id)) releaseTalker(id);
      render();
    },
    onTalking: ({ senderId, name, on, at }) => (on ? addTalker(senderId, name, at) : releaseTalker(senderId)),
    onLinks: () => renderSoon(),
    onError: (message) => notify(message),
    onVoicePlaybackBlocked: () => { state.audioBlocked = true; renderSoon(); },
  });
}

/* ---------- who is talking ---------- */
function addTalker(id, name, at) {
  const wasClear = state.talkers.size === 0;
  clearTimeout(state.talkers.get(id)?.timer);
  // Safety net in case the "released" signal is lost.
  const timer = setTimeout(() => releaseTalker(id), (MAX_TALK_SECONDS + 5) * 1000);
  state.talkers.set(id, { name, at, timer });
  // Two people pressed at once: whoever started first keeps the channel.
  if (state.mode !== "idle") {
    const mine = backend?.talkStartedAt?.() || state.talkStarted;
    const myId = backend?.clientId?.() || "";
    if (at < mine || (at === mine && id < myId)) {
      stopTalking();
      notify(`${name} got the channel first.`);
    }
  }
  if (wasClear && state.mode === "idle") beep("in");
  backend?.resumeAudio?.(); // make sure the speaker's voice is actually playing
  render();
}
function releaseTalker(id) {
  const talker = state.talkers.get(id);
  if (!talker) return;
  clearTimeout(talker.timer);
  state.talkers.delete(id);
  if (state.talkers.size === 0 && state.mode === "idle") beep("out");
  render();
}

/* ---------- rendering ---------- */
let renderQueued = false;
function renderSoon() {
  if (renderQueued) return;
  renderQueued = true;
  setTimeout(() => { renderQueued = false; render(); }, 0);
}
function linkTag(member) {
  if (member.self || !backend?.isConnected()) return "ONLINE";
  const link = backend.links().find((l) => l.id === member.id);
  if (!link || link.state === "new" || link.state === "connecting") return "LINKING…";
  if (link.state === "connected") return "ONLINE";
  return "NO VOICE";
}
function render() {
  backend?.setAudible?.([...state.talkers.keys()]);
  const others = [...state.talkers.values()];
  const busy = others.length > 0 && state.mode === "idle";
  radio.classList.toggle("talking", state.mode === "talking");
  radio.classList.toggle("connecting", state.mode === "connecting");
  radio.classList.toggle("receiving", busy);
  radio.classList.toggle("busy", busy);

  const name = (n) => String(n).toUpperCase();
  if (state.mode === "talking") {
    $("#speaker-name").textContent = `TX ▸ ${name(state.name)}`;
  } else if (state.mode === "connecting") {
    $("#speaker-name").textContent = "OPENING MIC";
    $("#speaker-sub").textContent = "KEEP HOLDING";
  } else if (busy) {
    $("#speaker-name").textContent = `RX ◂ ${name(others[0].name)}`;
    $("#speaker-sub").textContent = state.audioBlocked ? "TAP SCREEN FOR SOUND" : "CHANNEL BUSY";
  } else {
    $("#speaker-name").textContent = "READY";
    $("#speaker-sub").textContent = state.audioBlocked ? "TAP SCREEN FOR SOUND" : backend?.configured() ? "HOLD PTT TO TALK" : "DEMO · NO SERVER";
  }
  pttLabel.textContent = state.mode === "talking" ? "ON AIR" : state.mode === "connecting" ? "WAIT" : busy ? "BUSY" : "HOLD TO TALK";
  const modeTag = $("#mode-tag");
  modeTag.textContent = state.mode === "talking" ? "TX" : "RX";
  modeTag.classList.toggle("tx", state.mode === "talking");
  $("#beep-tag").classList.toggle("off", !state.beeps);
  // Signal bars: share of channel members with a working voice link.
  const links = backend?.isConnected() ? backend.links() : [];
  const ok = links.filter((l) => l.state === "connected").length;
  const bars = !backend?.isConnected() ? 0 : links.length === 0 ? 4 : Math.max(1, Math.round((ok / links.length) * 4));
  $("#signal").className = `signal s${bars}`;

  const count = state.members.length;
  $("#online-count").textContent = `${count} ON`;
  const talkingIds = new Set(state.talkers.keys());
  const list = $("#member-list");
  list.innerHTML = count
    ? [...state.members].sort((a, b) => (b.self - a.self) || a.name.localeCompare(b.name)).map((m) => {
      const speaking = talkingIds.has(m.id) || (m.self && state.mode === "talking");
      return `<li class="${speaking ? "speaking" : ""}"><span class="avatar">${initial(m.name)}</span><span>${escapeHTML(m.name)}${m.self ? " (you)" : ""}</span><span class="tag">${speaking ? "TALKING" : linkTag(m)}</span></li>`;
    }).join("")
    : '<li class="empty">Nobody else is here yet. Share the invite code.</li>';
  $("#console-members").innerHTML = list.innerHTML;
  $("#console-count").textContent = `· ${count}`;

  $("#me-avatar").textContent = (state.name[0] || "G").toUpperCase();
  const toggle = $("#sound-toggle");
  toggle.setAttribute("aria-checked", String(state.beeps));
  toggle.textContent = "BEEP";
  renderChannels();
}

/* ---------- sounds ---------- */
// Radio-style sounds, chosen per moment from the BEEP key. Each step: [Hz (0 = squelch noise), length s, gap s, wave].
const SOUND_OPTIONS = {
  start: { title: "Press to talk", options: [
    ["Talk-permit chirps", [[1200, 0.045, 0.03], [1200, 0.045, 0.03], [1600, 0.07, 0]]],
    ["Single beep", [[1000, 0.08, 0]]],
    ["Quick double beep", [[910, 0.06, 0.04], [910, 0.06, 0]]],
    ["Rising chirp", [[800, 0.04, 0], [1100, 0.04, 0], [1500, 0.05, 0]]],
    ["Soft blip", [[1300, 0.07, 0, "sine"]]],
    ["None", []],
  ] },
  end: { title: "Release (roger beep)", options: [
    ["High-low two-tone", [[1800, 0.06, 0], [1150, 0.11, 0]]],
    ["Classic roger beep", [[1500, 0.15, 0]]],
    ["Low-high two-tone", [[1000, 0.07, 0], [1600, 0.09, 0]]],
    ["Quindar tone", [[2525, 0.25, 0, "sine"]]],
    ["Static tail", [[0, 0.22, 0]]],
    ["None", []],
  ] },
  in: { title: "Someone starts talking", options: [
    ["Static burst + click", [[0, 0.07, 0], [1000, 0.05, 0]]],
    ["Static burst", [[0, 0.09, 0]]],
    ["Soft double beep", [[880, 0.05, 0.03], [1320, 0.06, 0, "sine"]]],
    ["None", []],
  ] },
  out: { title: "Someone stops talking", options: [
    ["Static tail", [[0, 0.22, 0]]],
    ["Roger beep + static", [[1500, 0.1, 0], [0, 0.18, 0]]],
    ["Short static", [[0, 0.1, 0]]],
    ["None", []],
  ] },
};
const KEY_CLICK = [[2000, 0.025, 0]];
const soundChoice = (() => { try { return JSON.parse(localStorage.getItem("talkwave-sounds")) || {}; } catch { return {}; } })();
function soundSteps(kind) {
  if (kind === "key") return KEY_CLICK;
  const group = SOUND_OPTIONS[kind];
  if (!group) return KEY_CLICK;
  return (group.options[soundChoice[kind] ?? 0] || group.options[0])[1];
}
let noiseBuffer = null;
function beep(kind, force = false) {
  if (!state.beeps && !force) return;
  playSteps(soundSteps(kind));
}
function playSteps(steps) {
  try {
    audioContext ||= new (window.AudioContext || window.webkitAudioContext)();
    const ctx = audioContext;
    if (!noiseBuffer) {
      noiseBuffer = ctx.createBuffer(1, ctx.sampleRate * 0.4, ctx.sampleRate);
      const data = noiseBuffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    }
    let t = ctx.currentTime + 0.01;
    for (const [freq, len, gap, wave] of steps) {
      const gain = ctx.createGain();
      let src;
      if (freq) {
        src = ctx.createOscillator();
        src.type = wave || "square";
        src.frequency.value = freq;
        const level = wave ? 0.12 : 0.035;
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.linearRampToValueAtTime(level, t + 0.004);
        gain.gain.setValueAtTime(level, t + len - 0.008);
        gain.gain.linearRampToValueAtTime(0.0001, t + len);
      } else {
        src = ctx.createBufferSource();
        src.buffer = noiseBuffer;
        const band = ctx.createBiquadFilter();
        band.type = "bandpass"; band.frequency.value = 2500; band.Q.value = 0.6;
        src.connect(band); band.connect(gain);
        gain.gain.setValueAtTime(0.09, t);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + len);
      }
      if (freq) src.connect(gain);
      gain.connect(ctx.destination);
      src.start(t);
      src.stop(t + len + 0.01);
      t += len + gap;
    }
  } catch { /* audio unavailable */ }
}

/* ---------- microphone ---------- */
const micLive = () => Boolean(state.stream?.getAudioTracks().some((t) => t.readyState === "live"));
// The mic is opened once and kept attached (muted) to every voice link while the app is in the
// foreground, so pressing the button is instant. It is fully released when the app is backgrounded.
let micPromise = null;
async function getMic() {
  if (micLive()) return state.stream;
  micPromise ||= navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } })
    .then(async (stream) => {
      state.stream = stream;
      await backend?.setMic?.(stream);
      return stream;
    })
    .finally(() => { micPromise = null; });
  return micPromise;
}
function releaseMic() {
  backend?.setMic?.(null);
  state.stream?.getTracks().forEach((t) => t.stop());
  state.stream = null;
}
async function warmMic() {
  if (micLive() || document.hidden || !navigator.mediaDevices?.getUserMedia) return;
  try { await getMic(); } catch { /* asked again on first press */ }
}
function startMeter(stream) {
  try {
    audioContext ||= new (window.AudioContext || window.webkitAudioContext)();
    const analyser = audioContext.createAnalyser();
    analyser.fftSize = 256;
    const source = audioContext.createMediaStreamSource(stream);
    source.connect(analyser);
    const data = new Uint8Array(analyser.fftSize);
    const bar = $("#level-bar");
    const tick = () => {
      analyser.getByteTimeDomainData(data);
      let peak = 0;
      for (const v of data) peak = Math.max(peak, Math.abs(v - 128));
      bar.style.width = `${Math.min(100, (peak / 64) * 100)}%`;
      state.meter.frame = requestAnimationFrame(tick);
    };
    state.meter = { source, frame: requestAnimationFrame(tick) };
  } catch { /* meter is optional */ }
}
function stopMeter() {
  if (!state.meter) return;
  cancelAnimationFrame(state.meter.frame);
  state.meter.source.disconnect();
  state.meter = null;
  $("#level-bar").style.width = "0";
}

/* ---------- push to talk ---------- */
async function beginTalking() {
  if (state.mode !== "idle") return;
  if (!state.power) { notify("The radio is off. Tap the power button to turn it on."); return; }
  if (state.talkers.size) {
    notify(`${[...state.talkers.values()][0].name} is talking — wait for them to release.`);
    if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.(60);
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    notify("This browser can't use the microphone. Use HTTPS or the Talkwave-PTT app.");
    return;
  }
  state.holding = true;
  if (!micLive()) {
    state.mode = "connecting";
    render();
  }
  try {
    const stream = await getMic();
    if (!state.holding) { state.mode = "idle"; render(); return; }
    // Go live first, before any UI work, so the first word is not lost.
    backend?.transmit?.(true);
    state.mode = "talking";
    state.talkStarted = Date.now();
    beep("start");
    if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.(30);
    startMeter(stream);
    $("#speaker-sub").textContent = "0:00";
    state.ticker = setInterval(() => {
      const elapsed = (Date.now() - state.talkStarted) / 1000;
      $("#speaker-sub").textContent = `${formatTime(elapsed)} · max ${formatTime(MAX_TALK_SECONDS)}`;
      if (elapsed >= MAX_TALK_SECONDS) { stopTalking(); notify("Released automatically after 60 seconds."); }
    }, 250);
    render();
    $("#speaker-sub").textContent = `0:00 · max ${formatTime(MAX_TALK_SECONDS)}`;
  } catch (error) {
    state.mode = "idle";
    state.holding = false;
    render();
    notify(error.name === "NotAllowedError" ? "Allow microphone access to talk." : "Couldn't open the microphone.");
  }
}

function stopTalking() {
  state.holding = false;
  if (state.mode === "idle") return;
  const wasTalking = state.mode === "talking";
  state.mode = "idle";
  clearInterval(state.ticker);
  stopMeter();
  backend?.transmit?.(false);
  if (wasTalking) beep("end");
  render();
}

ptt.addEventListener("pointerdown", (event) => {
  if (event.button !== 0) return;
  event.preventDefault();
  ptt.setPointerCapture?.(event.pointerId);
  beginTalking();
});
["pointerup", "pointercancel", "lostpointercapture"].forEach((type) => ptt.addEventListener(type, stopTalking));
ptt.addEventListener("contextmenu", (event) => event.preventDefault());
const sidePtt = $("#side-ptt");
// Position of the side key (percent of screen height), saved per device so it sits exactly at the
// phone's physical Volume-down button. Default suits the right-hand volume rocker on most phones and foldables.
const SIDE_DEFAULT = 30;
let aligning = false;
function setSideTop(percent) {
  const value = Math.min(90, Math.max(8, percent));
  document.documentElement.style.setProperty("--side-top", `${value}%`);
  return value;
}
setSideTop(Number(localStorage.getItem("talkwave-side-top")) || SIDE_DEFAULT);
// Which screen edge the key sits on: right (default) or left for phones with the volume rocker on the left.
function setSideEdge(edge) {
  document.documentElement.classList.toggle("side-left", edge === "left");
  localStorage.setItem("talkwave-side-edge", edge);
}
setSideEdge(localStorage.getItem("talkwave-side-edge") === "left" ? "left" : "right");
$("#brand").addEventListener("click", () => {
  aligning = !aligning;
  sidePtt.classList.toggle("aligning", aligning);
  notify(aligning ? "Drag the orange side key next to your Volume-down button. Drag it across the screen to switch it to the left or right edge. Tap the name again when done." : "Side key position saved.");
});
sidePtt.addEventListener("pointermove", (event) => {
  if (!aligning || !event.buttons) return;
  const value = setSideTop((event.clientY / window.innerHeight) * 100);
  localStorage.setItem("talkwave-side-top", value.toFixed(1));
  const edge = event.clientX < window.innerWidth / 2 ? "left" : "right";
  if (document.documentElement.classList.contains("side-left") !== (edge === "left")) setSideEdge(edge);
});
sidePtt.addEventListener("pointerdown", (event) => {
  if (aligning) { event.preventDefault(); sidePtt.setPointerCapture?.(event.pointerId); return; }
  event.preventDefault();
  sidePtt.setPointerCapture?.(event.pointerId);
  beginTalking();
});
["pointerup", "pointercancel", "lostpointercapture"].forEach((type) => sidePtt.addEventListener(type, () => { if (!aligning) stopTalking(); }));
// Android app: the hardware Volume-down key is a push-to-talk button (sent from MainActivity).
window.addEventListener("hardwarepttdown", () => { sidePtt.classList.add("pressed"); beginTalking(); });
window.addEventListener("hardwarepttup", () => { sidePtt.classList.remove("pressed"); stopTalking(); });
sidePtt.addEventListener("pointerdown", () => { if (!aligning) sidePtt.classList.add("pressed"); });
["pointerup", "pointercancel"].forEach((t) => sidePtt.addEventListener(t, () => sidePtt.classList.remove("pressed")));
$("#ch-up").addEventListener("click", () => stepChannel(1));
$("#console-new").addEventListener("click", () => $("#add-channel").click());
// Desktop shortcuts (Mac, Windows, iPad with keyboard).
document.addEventListener("keydown", (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
  if (document.querySelector("dialog[open]") || ["INPUT", "TEXTAREA"].includes(event.target.tagName)) return;
  const actions = { ArrowRight: () => stepChannel(1), ArrowLeft: () => stepChannel(-1), n: () => $("#add-channel").click(), i: () => $("#invite-button").click(), b: () => $("#sound-toggle").click() };
  const action = actions[event.key] || actions[event.key.toLowerCase?.()];
  if (action) { event.preventDefault(); action(); }
});
$("#ch-down").addEventListener("click", () => stepChannel(-1));
$("#members-key").addEventListener("click", () => { render(); $("#members-dialog").showModal(); });
ptt.addEventListener("keydown", (event) => { if ((event.key === "Enter") && !event.repeat) beginTalking(); });
ptt.addEventListener("keyup", (event) => { if (event.key === "Enter") stopTalking(); });

document.addEventListener("keydown", (event) => {
  if (event.code !== "Space" || event.repeat || state.spaceDown) return;
  if ($("#channel-dialog").open || ["INPUT", "TEXTAREA"].includes(event.target.tagName)) return;
  event.preventDefault();
  state.spaceDown = true;
  beginTalking();
});
document.addEventListener("keyup", (event) => {
  if (event.code !== "Space" || !state.spaceDown) return;
  event.preventDefault();
  state.spaceDown = false;
  stopTalking();
});
window.addEventListener("blur", () => { state.spaceDown = false; stopTalking(); });
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) return;
  stopTalking();
  releaseMic(); // never keep the microphone open in the background
});
document.addEventListener("visibilitychange", () => { if (!document.hidden) warmMic(); });
// Browsers only allow audio after a user gesture; resume on the first tap.
document.addEventListener("pointerdown", () => {
  warmMic();
  backend?.resumeAudio?.();
  if (state.audioBlocked) { state.audioBlocked = false; renderSoon(); }
  audioContext?.state === "suspended" && audioContext.resume();
  document.querySelectorAll("audio").forEach((a) => a.paused && a.play().catch(() => {}));
}, { capture: true });

/* ---------- controls ---------- */
$("#me-button").addEventListener("click", () => {
  const next = window.prompt("Your name on the channel", state.name)?.trim().slice(0, 32);
  if (!next || next === state.name) return;
  state.name = next;
  window.TALKWAVE_DISPLAY_NAME = next;
  localStorage.setItem("talkwave-display-name", next);
  const current = state.current;
  state.current = null;
  selectChannel(current.code);
  notify(`You're now ${next}.`);
});

function setBeeps(on) {
  state.beeps = on;
  localStorage.setItem("talkwave-beeps", on ? "on" : "off");
  render();
}
function renderSoundDialog() {
  $("#sounds-on").checked = state.beeps;
  const box = $("#sound-groups");
  box.replaceChildren();
  for (const [kind, group] of Object.entries(SOUND_OPTIONS)) {
    const section = document.createElement("fieldset");
    const legend = document.createElement("legend");
    legend.textContent = group.title;
    section.append(legend);
    group.options.forEach(([label], index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.setAttribute("aria-pressed", String((soundChoice[kind] ?? 0) === index));
      button.addEventListener("click", () => {
        soundChoice[kind] = index;
        localStorage.setItem("talkwave-sounds", JSON.stringify(soundChoice));
        section.querySelectorAll("button").forEach((b, i) => b.setAttribute("aria-pressed", String(i === index)));
        beep(kind, true);
      });
      section.append(button);
    });
    box.append(section);
  }
}
// Android app: pick which volume key works as push-to-talk.
let pttKey = localStorage.getItem("talkwave-ptt-key") || "down";
function renderPttKey() {
  document.querySelectorAll("#ptt-key-choice button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.key === pttKey)));
}
document.querySelectorAll("#ptt-key-choice button").forEach((button) => button.addEventListener("click", async () => {
  pttKey = button.dataset.key;
  localStorage.setItem("talkwave-ptt-key", pttKey);
  renderPttKey();
  try { await audioRoute?.setPttKey?.({ key: pttKey }); } catch { /* older app */ }
  notify(pttKey === "off" ? "Volume keys change the volume again." : `Volume ${pttKey} is now push-to-talk.`);
}));
if (audioRoute) audioRoute.setPttKey?.({ key: pttKey }).catch?.(() => {});
$("#sound-toggle").addEventListener("click", () => {
  renderSoundDialog();
  renderPttKey();
  $("#sound-dialog").showModal();
});
$("#sounds-on").addEventListener("change", (event) => { setBeeps(event.target.checked); if (state.beeps) beep("start"); });
$("#sound-done").addEventListener("click", () => $("#sound-dialog").close());

$("#invite-button").addEventListener("click", async () => {
  const { name, code } = state.current;
  const base = config.publicUrl || (location.protocol.startsWith("http") ? `${location.origin}${location.pathname}` : "");
  const link = base ? `${base}?join=${encodeURIComponent(code)}&name=${encodeURIComponent(name)}` : "";
  const text = `Join "${name}" on Talkwave-PTT — invite code: ${code}${link ? `\n${link}` : ""}`;
  try {
    if (navigator.share) await navigator.share({ title: "Talkwave-PTT invite", text });
    else { await navigator.clipboard.writeText(text); notify("Invite copied."); }
  } catch (error) {
    if (error.name !== "AbortError") notify(`Invite code: ${code}`);
  }
});

const dialog = $("#channel-dialog");
$("#add-channel").addEventListener("click", () => {
  $("#new-channel-name").value = "";
  $("#new-channel-code").value = "";
  dialog.showModal();
  $("#new-channel-name").focus();
});
$("#channel-cancel").addEventListener("click", () => dialog.close("cancel"));
$("#channel-form").addEventListener("submit", (event) => {
  event.preventDefault();
  document.activeElement?.blur();
  dialog.close("ok");
});
dialog.addEventListener("close", () => {
  if (dialog.returnValue !== "ok") return;
  const joining = cleanCode($("#new-channel-code").value);
  if (joining && joining.replace(/-/g, "").length < 6) {
    notify("Invite codes are at least 6 characters.");
    return;
  }
  const channel = addChannel($("#new-channel-name").value, joining);
  notify(joining ? `Joined ${channel.name}.` : `Created ${channel.name}. Tap Invite to add people.`);
});

/* ---------- start ---------- */
(function start() {
  const params = new URLSearchParams(location.search);
  let join = cleanCode(params.get("join"));
  if (join.replace(/-/g, "").length < 6) join = "";
  const last = localStorage.getItem("talkwave-last-channel");
  if (join) {
    history.replaceState(null, "", location.pathname);
    addChannel(params.get("name") || "", join);
    notify(`Joined ${state.current.name}.`);
  } else {
    selectChannel((state.channels.find((c) => c.code === last) || state.channels[0]).code);
  }
  saveChannels();
})();

// If microphone access was granted before, get the mic ready right away.
navigator.permissions?.query({ name: "microphone" }).then((status) => { if (status.state === "granted") warmMic(); }).catch(() => {});

/* ---------- loudspeaker / earpiece (Android app) ---------- */
let speakerChoice = true;
function showRoute(route, speaker = speakerChoice) {
  speakerChoice = speaker;
  const tag = $("#route-tag");
  tag.textContent = { bluetooth: "BT", headset: "HDST", earpiece: "EAR" }[route] || "SPK";
  const key = $("#speaker-toggle");
  key.setAttribute("aria-checked", String(speaker));
  key.textContent = speaker ? "SPKR" : "EAR";
}
if (audioRoute) {
  audioRoute.getRoute().then(({ speaker, route }) => showRoute(route, speaker)).catch(() => {});
  $("#speaker-toggle").addEventListener("click", async () => {
    const on = $("#speaker-toggle").getAttribute("aria-checked") !== "true";
    try {
      const { route } = await audioRoute.setSpeaker({ on });
      showRoute(route, on);
      beep("key");
      notify(route === "bluetooth" ? "Bluetooth headset connected — voice plays in the headset." : route === "headset" ? "Headset connected — voice plays in the headset." : on ? "Loudspeaker on." : route === "speaker" ? "This device has no earpiece, so the loudspeaker stays on." : "Earpiece — hold the phone to your ear.");
    } catch { notify("Couldn't switch the speaker."); }
  });
}

// A Bluetooth or wired headset was connected/disconnected (sent by the Android app).
let lastRoute = null;
window.addEventListener("audioroutechange", (event) => {
  const route = event.route || event.detail?.route;
  if (!route) return;
  showRoute(route);
  if (lastRoute && route !== lastRoute) notify(route === "bluetooth" ? "Bluetooth headset connected." : lastRoute === "bluetooth" ? "Bluetooth headset disconnected." : route === "headset" ? "Headset connected." : "Playing on " + (route === "earpiece" ? "the earpiece." : "the loudspeaker."));
  lastRoute = route;
});

// Bluetooth headset button: hold to talk, or tap to start and tap again to stop.
let btDownAt = 0;
let btStartedTalking = false;
window.addEventListener("btpttdown", () => {
  btDownAt = Date.now();
  if (state.mode === "idle") { btStartedTalking = true; sidePtt.classList.add("pressed"); beginTalking(); }
  else { btStartedTalking = false; sidePtt.classList.remove("pressed"); stopTalking(); }
});
window.addEventListener("btpttup", () => {
  // Held longer than half a second: treat as press-and-hold and stop on release.
  if (btStartedTalking && Date.now() - btDownAt > 500) { sidePtt.classList.remove("pressed"); stopTalking(); }
  btStartedTalking = false;
});

/* ---------- power: ON keeps the radio connected (and running in the background on Android) ---------- */
function keepAlive(on) {
  audioRoute?.keepAlive?.({ on, channel: state.current ? `CH ${$("#ch-num").textContent} · ${state.current.name}` : "your channel" }).catch(() => {});
}
function setPower(on, { fromNotification = false } = {}) {
  state.power = on;
  localStorage.setItem("talkwave-power", on ? "on" : "off");
  document.documentElement.classList.toggle("powered-off", !on);
  const key = $("#power-key");
  key.setAttribute("aria-pressed", String(on));
  key.setAttribute("aria-label", on ? "Turn radio off" : "Turn radio on");
  if (on) {
    beep("in");
    connect();
    warmMic();
    keepAlive(true);
  } else {
    stopTalking();
    releaseMic();
    backend?.disconnect?.();
    state.talkers.forEach((t) => clearTimeout(t.timer));
    state.talkers.clear();
    state.members = [];
    setStatus("", "OFF");
    if (!fromNotification) keepAlive(false);
    beep("out");
    render();
  }
}
$("#power-key").addEventListener("click", () => {
  setPower(!state.power);
  notify(state.power ? "Radio on." : "Radio off. You won't hear the channel until you turn it on.");
});
// "Turn off" pressed in the Android notification.
window.addEventListener("poweroff", () => { if (state.power) setPower(false, { fromNotification: true }); notify("Radio turned off."); });
// Stay connected: reconnect after the network comes back or when the app returns to the screen.
function ensureConnected() {
  // Give a connection attempt 20 s before retrying.
  if (state.power && backend?.configured() && !backend.isConnected() && Date.now() - (state.connectAt || 0) > 20000) connect();
}
window.addEventListener("online", ensureConnected);
document.addEventListener("visibilitychange", () => { if (!document.hidden) ensureConnected(); });
setInterval(ensureConnected, 15000);
// Apply the saved power state on launch.
if (state.power) keepAlive(true);
else { document.documentElement.classList.add("powered-off"); setPower(false); }

/* ---------- web: speaker on / mute (browsers can't pick the earpiece) ---------- */
if (!audioRoute) {
  let speakerOn = localStorage.getItem("talkwave-speaker") !== "off";
  const applyWebSpeaker = () => {
    backend?.setOutputMuted?.(!speakerOn);
    $("#route-tag").textContent = speakerOn ? "SPK" : "MUTE";
    const key = $("#speaker-toggle");
    key.setAttribute("aria-checked", String(speakerOn));
    key.setAttribute("aria-label", speakerOn ? "Mute channel voice" : "Turn speaker on");
    key.textContent = speakerOn ? "SPKR" : "MUTE";
  };
  applyWebSpeaker();
  $("#speaker-toggle").addEventListener("click", () => {
    speakerOn = !speakerOn;
    localStorage.setItem("talkwave-speaker", speakerOn ? "on" : "off");
    applyWebSpeaker();
    backend?.resumeAudio?.();
    beep("key");
    notify(speakerOn ? "Speaker on." : "Channel voice muted.");
  });
}

// keep the desktop console the same size as the radio beside it
(() => {
  const device = document.querySelector(".device");
  const root = document.getElementById("radio");
  if (!device || !root || !window.ResizeObserver) return;
  new ResizeObserver(() => {
    const r = device.getBoundingClientRect();
    root.style.setProperty("--device-h", `${Math.round(r.height)}px`);
    root.style.setProperty("--device-w", `${Math.round(r.width)}px`);
  }).observe(device);
})();
