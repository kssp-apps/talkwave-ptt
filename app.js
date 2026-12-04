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
// A cached older backend.js next to this app.js would drop new features (like your name per channel): reload once with fresh files.
if (backend && typeof backend.refreshName !== "function" && !sessionStorage.getItem("talkwave-reloaded")) {
  sessionStorage.setItem("talkwave-reloaded", "1");
  location.replace(location.pathname + "?fresh=" + Date.now() + location.hash);
}
const offlineRadio = window.Capacitor?.Plugins?.OfflineRadio;
const $ = (selector) => document.querySelector(selector);
const radio = $("#radio");
const ptt = $("#ptt");
const pttLabel = $("#ptt-label");
const MAX_TALK_SECONDS = 60;

const state = {
  name: localStorage.getItem("talkwave-display-name") || config.displayName || "Guest",
  setupComplete: false,
  channels: loadChannels(),
  current: null,
  members: [],
  talkers: new Map(), // senderId -> { name, at, timer }
  health: new Map(), // peerId -> { quality, rtt, loss, relay }
  locations: new Map(), // senderId -> { lat, lon, acc, at } (members who share their location)
  myLocation: null,
  mode: "idle", // idle | connecting | talking
  offlineMode: false,
  offlineStarting: false,
  offlineStatus: "off",
  roomLocked: false,
  roomAdmin: false,
  connectionBlockedCode: null,
  holding: false,
  spaceDown: false,
  beeps: localStorage.getItem("talkwave-beeps") !== "off",
  stream: null,
  talkStarted: 0,
  power: localStorage.getItem("talkwave-restore-radio") !== "off" && localStorage.getItem("talkwave-power") !== "off",
  ticker: null,
  meter: null,
};
// One audio engine for voice, beeps, the mic meter and the keep-awake tone: each extra one keeps its own audio output awake.
function sharedAudio() {
  const shared = (window.__talkwaveShared ||= {});
  return (shared.voiceContext ||= new (window.AudioContext || window.webkitAudioContext)({ latencyHint: "interactive" }));
}
// Radio off: let the audio output sleep once the power-off beep has played. Radio on: wake it at once.
let audioSleepTimer = null;
function audioAwake(on) {
  clearTimeout(audioSleepTimer);
  if (on) { const ctx = sharedAudio(); if (ctx.state !== "running") ctx.resume().catch(() => {}); return; }
  audioSleepTimer = setTimeout(() => { if (!state.power && !state.offlineMode) window.__talkwaveShared?.voiceContext?.suspend().catch(() => {}); }, 1500);
}
let audioContext;
// Diagnostics: a short in-memory log of mic, audio and press events (no audio, no names). Settings → Copy diagnostics.
const diag = [];
const diagStart = performance.now();
function dlog(msg) {
  diag.push(`${((performance.now() - diagStart) / 1000).toFixed(2)} ${msg}`);
  if (diag.length > 300) diag.shift();
  if (window.__twVerbose) { try { console.log("[tw]", msg); } catch { /* console gone */ } }
  if (window.__powerOpen && typeof renderPowerLog === "function") renderPowerLog();
}
let toastTimer;

window.TALKWAVE_DISPLAY_NAME = state.name;

/* ---------- helpers ---------- */
function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
function initial(name) { return escapeHTML((String(name).trim()[0] || "G").toUpperCase()); }
// Nicknames you give other members. Kept only on this device, keyed by account id.
const nicknames = (() => { try { return JSON.parse(localStorage.getItem("talkwave-nicknames") || "{}") || {}; } catch { return {}; } })();
let editingNick = null;
function teamNameOf(id) { return (id && state.members?.find?.((m) => m.id === id)?.teamName) || ""; }
function nickFor(id, fallback) { return (id && nicknames[id]) || teamNameOf(id) || String(fallback || state.members?.find((m) => m.id === id)?.name || "Guest"); }
function setNickname(id, value) {
  const nick = String(value || "").trim().slice(0, 24);
  if (nick) nicknames[id] = nick; else delete nicknames[id];
  localStorage.setItem("talkwave-nicknames", JSON.stringify(nicknames));
}
function memberName(member) { return member?.self ? String(state.current?.myName || member?.teamName || member?.name || "Guest") : nickFor(member?.id, member?.name); }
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
    if (Array.isArray(saved) && saved.length) return saved.filter((c) => c && c.code && c.name).map(withKey);
  } catch { /* ignore broken storage */ }
  return [withKey({ name: "My channel", code: newCode() })];
}
// Each channel keeps a private device key (in the backup file) so membership and host rights survive a reinstall.
function newKey() { return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join(""); }
function withKey(channel) { if (!channel.key || String(channel.key).length < 16) channel.key = newKey(); return channel; }
window.TALKWAVE_NAME_FOR = (code) => state.channels.find((c) => c.code === code)?.myName || "";
function saveChannels() { localStorage.setItem("talkwave-channels", JSON.stringify(state.channels)); scheduleBackup(); pushChannelsSoon(); }

/* ---------- account channel sync: the same channels on every device signed in to one account ---------- */
// The server keeps one row per channel (name, your name in it, order); a removal stays as a "deleted" row so
// other devices remove it too. Keys, listening and every other setting stay on each device.
let syncUser = null;         // signed-in account id, once sync has started
let syncKnown = new Map();   // code → the row as the server last had it
let syncPushTimer = null, syncPullTimer = null, syncPushing = null;
const syncRow = (c, i) => ({ code: c.code, name: String(c.name || "").slice(0, 64), my_name: String(c.myName || "").slice(0, 64), position: i, deleted: false });
const sameRow = (a, b) => a && b && a.name === b.name && a.my_name === b.my_name && a.position === b.position && Boolean(a.deleted) === Boolean(b.deleted);
function syncStore() { if (syncUser) localStorage.setItem(`talkwave-channel-sync-${syncUser}`, JSON.stringify([...syncKnown.values()])); }
function pushChannelsSoon() {
  if (!syncUser) return;
  clearTimeout(syncPushTimer);
  syncPushTimer = setTimeout(() => { pushChannels().catch((e) => dlog(`channel sync: save failed ${e?.message || e}`)); }, 600);
}
async function pushChannels() {
  if (!syncUser) return;
  if (syncPushing) await syncPushing.catch(() => {});
  const rows = state.channels.map(syncRow).filter((r) => !sameRow(r, syncKnown.get(r.code)));
  const here = new Set(state.channels.map((c) => c.code));
  for (const [code, row] of syncKnown) if (!row.deleted && !here.has(code)) rows.push({ ...row, deleted: true });
  if (!rows.length) return;
  syncPushing = backend.accountChannels.save(rows);
  try { await syncPushing; } finally { syncPushing = null; }
  rows.forEach((r) => syncKnown.set(r.code, r));
  syncStore();
  dlog(`channel sync: saved ${rows.length}`);
}
async function pullChannels() {
  if (!syncUser) return;
  clearTimeout(syncPushTimer);
  const firstSync = !syncKnown.size;
  if (!firstSync) await pushChannels(); // this device's own changes first, so they aren't undone
  const rows = await backend.accountChannels.list();
  if (!rows) return;
  const server = new Map(rows.map((r) => [r.code, { code: r.code, name: r.name, my_name: r.my_name, position: r.position, deleted: r.deleted }]));
  let changed = false;
  // A new device starts with one empty "My channel": when the account already has channels, use those instead.
  const live = rows.filter((r) => !r.deleted);
  if (firstSync && live.length && state.channels.length === 1 && state.channels[0].name === "My channel" && !server.has(state.channels[0].code)) {
    state.channels = [];
    changed = true;
  }
  // Removed on another device.
  const before = state.channels.length;
  state.channels = state.channels.filter((c) => !server.get(c.code)?.deleted);
  if (state.channels.length !== before) changed = true;
  // Added or renamed on another device.
  for (const row of server.values()) {
    if (row.deleted) continue;
    const local = state.channels.find((c) => c.code === row.code);
    if (!local) { state.channels.push(withKey({ name: row.name || `Channel ${row.code.slice(0, 4)}`, code: row.code, ...(row.my_name ? { myName: row.my_name } : {}) })); changed = true; continue; }
    if (row.name && local.name !== row.name) { local.name = row.name; changed = true; }
    if ((local.myName || "") !== row.my_name) { if (row.my_name) local.myName = row.my_name; else delete local.myName; changed = true; }
  }
  // The account's order; channels only on this device go last (and are saved next).
  const pos = (c) => server.get(c.code)?.deleted === false ? server.get(c.code).position : 1e6 + state.channels.indexOf(c);
  const sorted = [...state.channels].sort((a, b) => pos(a) - pos(b));
  if (sorted.some((c, i) => c !== state.channels[i])) { state.channels = sorted; changed = true; }
  syncKnown = server;
  syncStore();
  if (!state.channels.length) state.channels.push(withKey({ name: "My channel", code: newCode() }));
  localStorage.setItem("talkwave-channels", JSON.stringify(state.channels));
  scheduleBackup();
  await pushChannels(); // channels only on this device
  if (!changed) return;
  dlog("channel sync: updated from account");
  syncMonitors();
  renderChannels();
  if (state.current && !state.channels.some((c) => c.code === state.current.code)) { state.current = null; selectChannel(state.channels[0].code); }
  else if (state.current) { const cur = state.channels.find((c) => c.code === state.current.code); if (cur) { state.current = cur; $("#channel-name").textContent = cur.name.toUpperCase(); } render(); }
}
function pullChannelsSoon(ms = 300) {
  if (!syncUser) return;
  clearTimeout(syncPullTimer);
  syncPullTimer = setTimeout(() => { pullChannels().catch((e) => dlog(`channel sync: load failed ${e?.message || e}`)); }, ms);
}
function startChannelSync(user) {
  if (!user?.id || !backend?.accountChannels || syncUser === user.id) return;
  syncUser = user.id;
  try { syncKnown = new Map((JSON.parse(localStorage.getItem(`talkwave-channel-sync-${user.id}`) || "[]")).map((r) => [r.code, r])); } catch { syncKnown = new Map(); }
  pullChannelsSoon(0);
  backend.accountChannels.watch(() => pullChannelsSoon()).catch(() => {});
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) pullChannelsSoon(); });

function renderChannels() {
  const index = state.channels.findIndex((c) => c.code === state.current?.code);
  $("#ch-num").textContent = String(index + 1).padStart(2, "0");
  renderChannelManager();
  const list = $("#console-channels");
  if (!list) return;
  list.innerHTML = state.channels.map((c, i) => {
    const current = c.code === state.current?.code;
    const info = channelStatus(c);
    return `<li><button data-code="${escapeHTML(c.code)}" aria-current="${current}"><span class="num">${String(i + 1).padStart(2, "0")}</span><span class="ch-main"><span class="ch-title">${escapeHTML(c.name)}${info.live ? '<span class="live" aria-label="live"></span>' : ""}</span><small class="ch-status${info.live ? " tx" : ""}">${escapeHTML(info.text)}</small></span><span class="you-mode ${info.mode}">${info.mode === "talk" ? "TALK" : info.mode === "listen" ? "LISTEN" : "OFF"}</span><span class="remove-channel" data-delete="${escapeHTML(c.code)}" role="button" tabindex="0" aria-label="Delete ${escapeHTML(c.name)}">×</span></button></li>`;
  }).join("");
  list.querySelectorAll("button[data-code]").forEach((b) => b.addEventListener("click", (event) => {
    const remove = event.target.closest("[data-delete]");
    if (remove) { event.stopPropagation(); deleteChannel(remove.dataset.delete); return; }
    selectChannel(b.dataset.code);
  }));
  list.querySelectorAll("[data-delete]").forEach((button) => button.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); event.stopPropagation(); deleteChannel(button.dataset.delete); }
  }));
}

// Removed or locked out: try once more (the host may have let you back in, or unlocked).
function retryBlocked({ quiet = false } = {}) {
  if (!blockedHere() || !state.power) return;
  // Quiet: ask the server again without changing the screen; it stays REMOVED or LOCKED unless you're let in.
  if (quiet) { connect({ recheck: true }); return; }
  state.connectionBlockedCode = null;
  state.blockedReason = "";
  connect();
  render();
}
function blockedHere() {
  return !state.offlineMode && Boolean(state.connectionBlockedCode) && state.connectionBlockedCode === state.current?.code;
}
// Status line for a channel on the wide console: members, who talks, who only listens, who transmits.
function channelStatus(channel) {
  const current = channel.code === state.current?.code;
  const entry = monitors?.get(channel.code); // var: may run before the listen code below is set up
  if (!current && !entry) return { mode: "off", text: "Not connected", live: false };
  // The host removed you, or locked the channel: say so instead of "Connecting…" (no retry happens).
  if (current && blockedHere()) return { mode: "off", text: state.blockedReason === "removed" ? "Removed by the host" : "Locked by the host", live: false };
  const members = current ? state.members : entry.members || [];
  const talkerIds = current ? [...state.talkers.keys()].concat(state.mode === "talking" ? ["self"] : []) : [...entry.talkers.keys()];
  const connected = current ? backend?.isConnected() : entry.conn.isConnected();
  if (!connected && !(current && state.offlineMode)) return { mode: current ? "talk" : "listen", text: "Connecting…", live: false };
  const listen = members.filter((m) => m.mode === "listen").length;
  const parts = [`${members.length} ${members.length === 1 ? "member" : "members"}`, `${members.length - listen} talk`, `${listen} listen`];
  let activity = "idle";
  if (talkerIds.length) {
    const id = talkerIds[0];
    const who = id === "self" ? "You" : nickFor(id, (current ? state.talkers.get(id) : entry.talkers.get(id))?.name);
    activity = `${who} transmitting`;
  }
  return { mode: current ? "talk" : "listen", text: `${parts.join(" · ")} · ${activity}`, live: talkerIds.length > 0 };
}

// One handler per member list (USERS dialog and the wide console): nickname pencil, save, remove.
function bindMemberList(list) {
  if (!list) return;
  const save = (id, input) => { setNickname(id, input?.value); editingNick = null; render(); };
  list.addEventListener("click", async (event) => {
    const edit = event.target.closest("[data-nick-id]");
    if (edit) {
      editingNick = edit.dataset.nickId;
      render();
      list.querySelector(".nick-input")?.focus();
      return;
    }
    const ok = event.target.closest("[data-nick-save]");
    if (ok) { save(ok.dataset.nickSave, list.querySelector(".nick-input")); return; }
    const more = event.target.closest("[data-member-menu]");
    if (more) openMemberMenu(more.dataset.memberMenu);
  });
  list.addEventListener("keydown", (event) => {
    const input = event.target.closest(".nick-input");
    if (!input) return;
    if (event.key === "Enter") { event.preventDefault(); save(input.dataset.nickInput, input); }
    if (event.key === "Escape") { event.preventDefault(); editingNick = null; render(); }
  });
}

bindMemberList(document.getElementById("member-list"));
bindMemberList(document.getElementById("console-members"));

function renderChannelManager() {
  const list = $("#manage-channels");
  if (!list) return;
  list.innerHTML = state.channels.map((channel, index) => {
    const current = channel.code === state.current?.code;
    const listen = `<button type="button" class="saved-channel-listen${current ? " is-talk" : ""}" data-listen="${escapeHTML(channel.code)}" aria-pressed="${current || Boolean(channel.listen)}" ${current ? "disabled" : ""} aria-label="${current ? "You talk on this channel" : `Listen to ${escapeHTML(channel.name)} too`}">${current ? "TALK" : channel.listen ? "LISTEN ✓" : "LISTEN"}</button>`;
    const edit = `<span class="saved-channel-edit" data-edit="${escapeHTML(channel.code)}" role="button" tabindex="0" aria-label="Rename or change the code of ${escapeHTML(channel.name)}" title="Edit"><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25Zm17.71-10.21a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83Z"/></svg></span>`;
    const grip = state.channels.length > 1 ? `<span class="channel-grip" data-grip role="button" tabindex="0" aria-label="Drag to move ${escapeHTML(channel.name)} (arrow keys also move it)" title="Drag to reorder">⠿</span>` : "";
    return `<li data-order="${escapeHTML(channel.code)}" class="${channel.code === editingCode ? "editing" : ""}">${grip}<button type="button" class="saved-channel" data-select="${escapeHTML(channel.code)}" aria-current="${current}" aria-label="Talk on ${escapeHTML(channel.name)}"><span class="ch-no">${String(index + 1).padStart(2, "0")}</span><span class="ch-text"><b>${escapeHTML(channel.name)}</b><small>${escapeHTML(channel.code)}</small></span>${edit}</button>${listen}<button type="button" class="saved-channel-delete" data-delete="${escapeHTML(channel.code)}" aria-label="Delete ${escapeHTML(channel.name)}">×</button></li>`;
  }).join("");
  list.querySelectorAll("[data-edit]").forEach((pencil) => {
    const edit = (event) => { event.preventDefault(); event.stopPropagation(); startEditChannel(pencil.dataset.edit); };
    pencil.addEventListener("click", edit);
    pencil.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") edit(event); });
  });
  list.querySelectorAll("[data-listen]").forEach((button) => button.addEventListener("click", () => toggleListen(button.dataset.listen)));
  list.querySelectorAll("[data-select]").forEach((button) => button.addEventListener("click", () => {
    selectChannel(button.dataset.select);
    if (dialog.open) dialog.close("selected");
  }));
  list.querySelectorAll("[data-delete]").forEach((button) => button.addEventListener("click", () => deleteChannel(button.dataset.delete)));
  enableReorder(list);
}

// Drag the grip (mouse or finger) to change the channel order; arrow keys on the grip do the same.
function applyOrder(codes) {
  const byCode = new Map(state.channels.map((c) => [c.code, c]));
  const next = codes.map((code) => byCode.get(code)).filter(Boolean);
  if (next.length !== state.channels.length || next.every((c, i) => c === state.channels[i])) return false;
  state.channels = next;
  saveChannels();
  renderChannels();
  return true;
}
function enableReorder(list) {
  list.querySelectorAll("[data-grip]").forEach((grip) => {
    const item = grip.closest("li");
    grip.addEventListener("keydown", (event) => {
      const step = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
      if (!step) return;
      event.preventDefault();
      const codes = state.channels.map((c) => c.code);
      const from = codes.indexOf(item.dataset.order), to = from + step;
      if (to < 0 || to >= codes.length) return;
      codes.splice(to, 0, codes.splice(from, 1)[0]);
      if (applyOrder(codes)) list.querySelector(`li[data-order="${CSS.escape(item.dataset.order)}"] [data-grip]`)?.focus();
    });
    grip.addEventListener("pointerdown", (event) => {
      if (event.button > 0) return;
      event.preventDefault();
      item.classList.add("dragging");
      document.body.classList.add("reordering");
      const move = (e) => {
        const over = [...list.children].find((li) => li !== item && (() => { const r = li.getBoundingClientRect(); return e.clientY >= r.top && e.clientY <= r.bottom; })());
        if (!over) return;
        const r = over.getBoundingClientRect();
        list.insertBefore(item, e.clientY < r.top + r.height / 2 ? over : over.nextSibling);
      };
      const end = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", end);
        window.removeEventListener("pointercancel", end);
        item.classList.remove("dragging");
        document.body.classList.remove("reordering");
        if (!applyOrder([...list.children].map((li) => li.dataset.order))) renderChannels();
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", end);
      window.addEventListener("pointercancel", end);
    });
  });
}

function deleteChannel(code) {
  const channel = state.channels.find((item) => item.code === code);
  if (!channel || !window.confirm(`Delete “${channel.name}”? It is removed from all devices signed in to your account.`)) return;
  const wasCurrent = state.current?.code === code;
  stopMonitor(code);
  if (editingCode === code) setAddMode(false);
  state.channels = state.channels.filter((item) => item.code !== code);
  if (!state.channels.length) state.channels.push(withKey({ name: "My channel", code: newCode() }));
  saveChannels();
  if (wasCurrent) {
    state.current = null;
    selectChannel(state.channels[0].code);
  } else renderChannels();
  notify(`Deleted ${channel.name}.`);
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
  if (!channel) return;
  if (channel.code === state.current?.code) { if (blockedHere()) retryBlocked(); return; } // tap again: maybe let back in
  stopTalking();
  state.current = channel;
  if (state.connectionBlockedCode !== code) state.connectionBlockedCode = null;
  state.roomLocked = false;
  state.roomAdmin = false;
  state.removed = [];
  removedFor = "";
  renderRemoved();
  localStorage.setItem("talkwave-last-channel", code);
  state.talkers.forEach((t) => clearTimeout(t.timer));
  state.talkers.clear();
  state.members = [];
  state.locations.clear();
  state.health = new Map();
  lastSent = null;
  $("#channel-name").textContent = channel.name.toUpperCase();
  $("#channel-code").textContent = channel.code;
  renderChannels();
  render();
  if (state.offlineMode) restartOfflineChannel();
  else connect();
  syncMonitors();
  if (state.power && typeof keepAlive === "function") keepAlive(true);
}

function addChannel(name, code) {
  code = cleanCode(code) || newCode();
  name = String(name || "").trim().slice(0, 28) || `Channel ${code.slice(0, 4)}`;
  let channel = state.channels.find((c) => c.code === code);
  if (!channel) {
    channel = withKey({ name, code });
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

function connect({ recheck = false } = {}) {
  if (!state.power || !state.current) return;
  if (state.offlineMode) return;
  if (state.connectionBlockedCode === state.current?.code && !recheck) return;
  state.connectAt = Date.now();
  state.presenceReady = false; // no "joined" lines for the people already there
  if (state.directTo) endDirect("ended");
  if (!backend?.configured()) {
    setStatus("warn", "Demo");
    state.members = [{ id: "me", name: state.name, self: true }];
    render();
    return;
  }
  if (!recheck) setStatus("", "Connecting…");
  backend.connect(state.current.code, state.current.name, {
    onStatus: (status) => {
      if (status === "connected") {
        // Let back in (or the channel was unlocked): you're in again without tapping anything.
        if (blockedHere()) { state.connectionBlockedCode = null; state.blockedReason = ""; notify("You're back in the channel."); }
        setStatus("live", "Live"); lastSent = null; if (state.myLocation) locationFix({ coords: { latitude: state.myLocation.lat, longitude: state.myLocation.lon, accuracy: state.myLocation.acc } }); }
      else if (status === "locked") setStatus("warn", "Locked");
      else if (status === "error") setStatus("warn", "Reconnecting");
    },
    onPresence: (members, room = {}) => {
      const before = new Map(state.members.map((m) => [m.id, m]));
      if (state.presenceReady) {
        for (const m of members) if (!before.has(m.id) && !m.self) logActivity(`${nickFor(m.id, m.name)} joined`);
        for (const [id, m] of before) if (!members.some((x) => x.id === id) && !m.self) logActivity(`${nickFor(id, m.name)} left`);
      }
      state.presenceReady = true;
      state.members = members;
      state.roomLocked = Boolean(room.locked);
      state.roomAdmin = Boolean(room.canManage);
      state.roomHost = Boolean(room.isHost);
      state.selfRole = room.selfRole || "member";
      state.selfMuted = Boolean(room.selfMuted);
      if (state.roomAdmin && removedFor !== state.current?.code) loadRemoved();
      else if (!state.roomAdmin && state.removed.length) { state.removed = []; removedFor = ""; renderRemoved(); }
      if (state.directTo && !members.some((m) => m.id === state.directTo)) endDirect("left the channel");
      // A speaker who left the channel no longer holds it.
      const ids = new Set(members.map((m) => m.id));
      for (const id of [...state.talkers.keys()]) if (!ids.has(id)) releaseTalker(id);
      render();
    },
    onAccessDenied: (message) => {
      const again = blockedHere() && state.blockedReason === "locked"; // a quiet recheck: say it only once
      state.connectionBlockedCode = state.current?.code || null;
      state.blockedReason = "locked";
      state.roomLocked = true;
      state.roomAdmin = false;
      state.members = [];
      setStatus("warn", "Locked");
      render();
      if (!again) notify(message || "You can't join this channel.");
    },
    onRemovedFromChannel: () => {
      const again = blockedHere() && state.blockedReason === "removed";
      state.connectionBlockedCode = state.current?.code || null;
      state.blockedReason = "removed";
      state.roomAdmin = false;
      state.members = [];
      setStatus("warn", "Out");
      render();
      if (!again) notify("The channel host removed you from this channel.");
    },
    onDirect: () => { /* direct PTT needs no call setup; older apps still send this */ },
    onTalking: ({ senderId, name, on, at, direct }) => {
      if (on) { const link = backend?.links?.().find((l) => l.id === senderId)?.state || "no link"; dlog(`rx: ${String(senderId).slice(0, 6)} talking (${link})`); }
      return on ? addTalker(senderId, name, at, 4000, direct) : releaseTalker(senderId);
    },
    onSilenced: () => { stopTalking(); notify(state.selfMuted ? "The host muted you." : "You're listen-only on this channel."); },
    onLinks: () => { noteLinksUp(); renderSoon(); },
    // Low-level connection errors mean nothing to users; the app reconnects by itself.
    onError: (message) => notify(/key|jwt|token|socket|realtime|fetch|network|timed out|closed/i.test(String(message)) ? "Connection problem. Reconnecting…" : message),
    onVoicePlaybackBlocked: () => { state.audioBlocked = true; renderSoon(); },
    onSos: (sos) => receiveSos(sos, state.current),
    onLocation: receiveLocation,
  }, state.current.key);
}

function offlineMembers(members = []) {
  if (!Array.isArray(members)) members = [];
  state.members = members.length ? members : [{ id: "offline-self", name: state.name, self: true }];
  render();
}
async function startOfflineChannel() {
  if (!offlineRadio || !state.current || !state.power) return;
  await offlineRadio.start({ channelCode: state.current.code, name: state.name });
  state.offlineMode = true;
  state.offlineStatus = "searching";
  offlineMembers([{ id: "offline-self", name: state.name, self: true }]);
  setStatus("", "Nearby");
  updateOfflineButton();
}
async function restartOfflineChannel() {
  try {
    await offlineRadio?.stop?.();
    if (state.power) await startOfflineChannel();
  } catch (error) {
    state.offlineMode = false;
    state.offlineStatus = "off";
    updateOfflineButton();
    setStatus("warn", "Retry");
    notify(error.message || "Nearby mode couldn't restart for this channel.");
    connect();
  }
}
function updateOfflineButton() {
  const button = $("#offline-radio-toggle");
  if (!button) return;
  button.textContent = state.offlineStarting ? "Starting nearby mode…" : state.offlineMode ? "Return to internet mode" : "Start nearby mode";
  button.disabled = state.offlineStarting;
  button.setAttribute("aria-pressed", String(state.offlineMode));
}
async function toggleOfflineMode() {
  if (!offlineRadio) return;
  if (!state.power) { notify("Turn the radio on before starting nearby mode."); return; }
  if (state.offlineStarting) return;
  if (state.offlineMode) {
    stopTalking();
    await offlineRadio.stop();
    state.offlineMode = false;
    state.offlineStatus = "off";
    state.roomLocked = false;
    state.roomAdmin = false;
    state.talkers.forEach((talker) => clearTimeout(talker.timer));
    state.talkers.clear();
    state.members = [];
    updateOfflineButton();
    connect();
    syncMonitors();
    notify("Internet radio mode restored.");
    return;
  }
  state.offlineStarting = true;
  updateOfflineButton();
  state.roomLocked = false;
  state.roomAdmin = false;
  stopTalking();
  releaseMic("nearby mode");
  [...monitors.keys()].forEach(stopMonitor);
  await backend?.disconnect?.();
  try {
    await startOfflineChannel();
    notify("Nearby mode on. Mobile data and internet are not used.");
  } catch (error) {
    state.offlineMode = false;
    state.offlineStatus = "off";
    updateOfflineButton();
    notify(error.message || "Nearby mode couldn't start.");
    connect();
  } finally {
    state.offlineStarting = false;
    updateOfflineButton();
  }
}
if (offlineRadio) {
  $("#offline-radio-settings").hidden = false;
  offlineRadio.addListener("offlineState", ({ state: status, members = [] }) => {
    readPhoneVolume();
    if (!state.offlineMode && status !== "off") return;
    state.offlineStatus = status;
    offlineMembers(members);
    setStatus(status === "connected" ? "live" : "", "Nearby");
  });
  offlineRadio.addListener("offlineError", ({ message }) => notify(message || "Nearby voice encountered an error."));
  offlineRadio.addListener("talker", ({ id, name, on }) => {
    if (on) addTalker(id, name || "Nearby user", Date.now(), (MAX_TALK_SECONDS + 5) * 1000);
    else releaseTalker(id);
  });
  $("#offline-radio-toggle").addEventListener("click", toggleOfflineMode);
}

/* ---------- listening to more channels ---------- */
// Channels marked "Listen" are joined receive-only (the mic is never attached), so you hear them while you
// talk on the selected channel. The selected channel has priority: other channels go quiet while it is busy
// or while you transmit.
const MAX_MONITORS = 5;
var monitors = new Map(); // code -> { conn, talkers: Map(id -> { name, timer }), connectAt }
function monitoredChannels() {
  return state.channels.filter((c) => c.listen && c.code !== state.current?.code).slice(0, MAX_MONITORS);
}
function toggleListen(code) {
  const channel = state.channels.find((c) => c.code === code);
  if (!channel || code === state.current?.code) return;
  if (!channel.listen && monitoredChannels().length >= MAX_MONITORS) { notify(`You can listen to up to ${MAX_MONITORS} other channels.`); return; }
  channel.listen = !channel.listen;
  saveChannels();
  syncMonitors();
  renderChannels();
  notify(channel.listen ? `Listening to ${channel.name} too. You still talk on ${state.current?.name || "the selected channel"}.` : `Stopped listening to ${channel.name}.`);
}
function syncMonitors() {
  const want = new Set(state.power && !state.offlineMode && state.setupComplete && backend?.configured() ? monitoredChannels().map((c) => c.code) : []);
  for (const code of [...monitors.keys()]) if (!want.has(code)) stopMonitor(code);
  for (const code of want) if (!monitors.has(code)) startMonitor(code);
  renderScanTag();
}
function startMonitor(code) {
  const channel = state.channels.find((c) => c.code === code);
  if (!channel || !backend?.createListener) return;
  const entry = { conn: backend.createListener(), talkers: new Map(), connectAt: Date.now() };
  monitors.set(code, entry);
  dlog(`listen: joining ${code}`);
  entry.callbacks = {
    onStatus: (status) => { if (status === "connected") dlog(`listen: ${code} connected`); renderScanTag(); },
    onPresence: (members) => {
      entry.members = members;
      const ids = new Set(members.map((m) => m.id));
      for (const id of [...entry.talkers.keys()]) if (!ids.has(id)) monitorTalker(code, id, null, false);
      renderSoon();
    },
    onAccessDenied: (message) => { notify(`${channel.name}: ${message || "you can't listen to this channel."}`); channel.listen = false; saveChannels(); stopMonitor(code); renderChannels(); },
    onRemovedFromChannel: () => { notify(`The host removed you from ${channel.name}.`); channel.listen = false; saveChannels(); stopMonitor(code); renderChannels(); },
    onTalking: ({ senderId, name, on }) => monitorTalker(code, senderId, name, on),
    onLinks: () => {},
    onError: () => {},
    onVoicePlaybackBlocked: () => { state.audioBlocked = true; renderSoon(); },
    onSos: (sos) => receiveSos(sos, channel),
  };
  entry.conn.connect(code, channel.name, entry.callbacks, channel.key).catch?.(() => {});
  applyMonitorAudio();
}
function stopMonitor(code) {
  const entry = monitors.get(code);
  if (!entry) return;
  entry.talkers.forEach((t) => clearTimeout(t.timer));
  monitors.delete(code);
  entry.conn.disconnect().catch?.(() => {});
  dlog(`listen: left ${code}`);
  renderScanTag();
  render();
}
function monitorTalker(code, id, name, on) {
  const entry = monitors.get(code);
  if (!entry) return;
  const had = entry.talkers.get(id);
  if (on) {
    clearTimeout(had?.timer);
    entry.talkers.set(id, { name, timer: setTimeout(() => monitorTalker(code, id, null, false), 4000) });
    if (had) return;
    if (state.mode === "idle" && state.talkers.size === 0) { beep("in"); buzz(40); }
  } else {
    if (!had) return;
    clearTimeout(had.timer);
    entry.talkers.delete(id);
    logActivity(`${nickFor(id, had.name)} talked`, code);
    if (state.mode === "idle" && state.talkers.size === 0 && !scanTalker()) beep("out");
  }
  applyMonitorAudio();
  render();
}
// The first person talking on a listened channel: { code, name, channel }.
function scanTalker() {
  for (const [code, entry] of monitors) {
    const first = entry.talkers.values().next().value;
    if (first) return { code, name: nickFor(entry.talkers.keys().next().value, first.name), channel: state.channels.find((c) => c.code === code) };
  }
  return null;
}
// Selected channel first: other channels are muted while it is busy or while you talk.
function applyMonitorAudio() {
  applyVolumes();
  const quiet = state.mode !== "idle" || state.talkers.size > 0;
  monitors.forEach((entry) => {
    entry.conn.setAudible([...entry.talkers.keys()]);
    entry.conn.setOutputMuted(quiet || speakerMuted());
  });
}
function speakerMuted() { return localStorage.getItem("talkwave-speaker") === "off"; }
function renderScanTag() {
  const tag = $("#scan-tag");
  if (!tag) return;
  const count = monitors.size;
  tag.hidden = count === 0;
  tag.textContent = `+${count}`;
  tag.classList.toggle("off", ![...monitors.values()].some((m) => m.conn.isConnected()));
}
// Reconnect listened channels that dropped.
setInterval(() => {
  monitors.forEach((entry, code) => {
    if (entry.conn.isConnected() || Date.now() - entry.connectAt < 20000) return;
    entry.connectAt = Date.now();
    const channel = state.channels.find((c) => c.code === code);
    if (channel) entry.conn.connect(code, channel.name, entry.callbacks, channel.key).catch?.(() => {});
  });
}, 15000);

/* ---------- who is talking ---------- */
function addTalker(id, name, at, ttlMs = 4000, direct = false) {
  const wasClear = state.talkers.size === 0;
  const known = state.talkers.has(id);
  clearTimeout(state.talkers.get(id)?.timer);
  // Speakers repeat their "talking" signal every 1.5 s, so one lost "released" message only holds the line for 4 s.
  const timer = setTimeout(() => releaseTalker(id), ttlMs);
  state.talkers.set(id, { name, at, timer, direct, started: state.talkers.get(id)?.started || Date.now() });
  // Two people pressed at once: whoever started first keeps the channel.
  if (state.mode !== "idle") {
    const mine = backend?.talkStartedAt?.() || state.talkStarted;
    const myId = backend?.clientId?.() || "";
    if (at < mine || (at === mine && id < myId)) {
      stopTalking();
      notify(`${name} got the channel first.`);
    }
  }
  if (known) return; // heartbeat from a speaker we already show
  if (wasClear && state.mode === "idle") { beep("in"); buzz(40); }
  backend?.resumeAudio?.(); // make sure the speaker's voice is actually playing
  render();
}
function releaseTalker(id) {
  const talker = state.talkers.get(id);
  if (!talker) return;
  clearTimeout(talker.timer);
  state.talkers.delete(id);
  const secs = Math.round((Date.now() - (talker.started || Date.now())) / 1000);
  logActivity(`${nickFor(id, talker.name)} talked${talker.direct ? " to you directly" : ""} · ${Math.max(1, secs)} s`);
  if (talker.direct) touchDirect();
  if (state.talkers.size === 0 && state.mode === "idle") { beep("out"); buzz([20, 60, 20]); }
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
  if (link.state !== "connected") return "NO VOICE";
  const h = state.health.get(member.id);
  if (!h?.quality) return "ONLINE";
  const parts = [h.quality.toUpperCase()];
  if (h.rtt != null) parts.push(`${h.rtt} MS`);
  if (h.loss) parts.push(`${h.loss}% LOSS`);
  if (h.relay) parts.push("RELAY");
  return parts.join(" ");
}
// Link health: refreshed every few seconds while the channel is open and the app is on screen.
async function pollHealth() {
  if (document.hidden || state.offlineMode || !backend?.isConnected?.() || !backend.linkHealth) return;
  try {
    const list = await backend.linkHealth();
    const next = new Map(list.map((h) => [h.id, h]));
    const changed = list.some((h) => JSON.stringify(state.health.get(h.id)) !== JSON.stringify(h)) || next.size !== state.health.size;
    state.health = next;
    if (changed) renderSoon();
  } catch {}
}
setInterval(() => { pollHealth(); syncLocationSharing(); }, 4000);

/* ---------- Member map (opt-in live location, never stored) ---------- */
const shareLocationOn = () => localStorage.getItem("talkwave-share-location") === "on";
let locationWatch = null, lastSent = null;
function locationFix(pos) {
  const fix = { lat: Math.round(pos.coords.latitude * 1e5) / 1e5, lon: Math.round(pos.coords.longitude * 1e5) / 1e5, acc: pos.coords.accuracy, at: Date.now() };
  state.myLocation = fix;
  const moved = !lastSent || distanceM(lastSent, fix) > 20 || Date.now() - lastSent.at > 30000;
  if (moved && backend?.isConnected?.()) { lastSent = fix; backend.sendLocation?.(fix).catch?.(() => {}); }
  if ($("#map-dialog")?.open) renderMap();
}
function syncLocationSharing() {
  const want = shareLocationOn() && state.power && !state.offlineMode && navigator.geolocation;
  if (want && locationWatch == null) {
    locationWatch = navigator.geolocation.watchPosition(locationFix, (error) => {
      if (error.code === 1) { localStorage.setItem("talkwave-share-location", "off"); $("#share-location").checked = false; syncLocationSharing(); notify("Location permission is off, so the map can't show you."); }
    }, { enableHighAccuracy: true, maximumAge: 15000, timeout: 20000 });
  } else if (!want && locationWatch != null) {
    navigator.geolocation.clearWatch(locationWatch);
    locationWatch = null; lastSent = null; state.myLocation = null;
    backend?.sendLocation?.({ stop: true })?.catch?.(() => {});
  }
}
// New members need our position too: repeat it every 30 s while sharing.
setInterval(() => { if (locationWatch != null && state.myLocation && backend?.isConnected?.()) { lastSent = { ...state.myLocation, at: Date.now() }; backend.sendLocation?.(state.myLocation)?.catch?.(() => {}); } }, 30000);
function receiveLocation({ senderId, lat, lon, acc, stop }) {
  if (stop) state.locations.delete(senderId); else state.locations.set(senderId, { lat, lon, acc, at: Date.now() });
  if ($("#map-dialog")?.open) renderMap();
  renderDeskMap();
}
function distanceM(a, b) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function formatDistance(m) { return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`; }
function bearingName(a, b) {
  const rad = Math.PI / 180, y = Math.sin((b.lon - a.lon) * rad) * Math.cos(b.lat * rad);
  const x = Math.cos(a.lat * rad) * Math.sin(b.lat * rad) - Math.sin(a.lat * rad) * Math.cos(b.lat * rad) * Math.cos((b.lon - a.lon) * rad);
  return ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(((Math.atan2(y, x) / rad + 360) % 360) / 45) % 8];
}
// A plain radar view centred on you (or on the group when you don't share), with north up.
function renderMap() {
  const now = Date.now();
  for (const [id, loc] of state.locations) if (now - loc.at > 180000 || !state.members.some((m) => m.id === id)) state.locations.delete(id);
  const points = [...state.locations].map(([id, loc]) => ({ id, ...loc, name: nickFor(id, state.members.find((m) => m.id === id)?.name), talking: state.talkers.has(id) }));
  const me = state.myLocation;
  const all = me ? [...points, { ...me, self: true, name: "You" }] : points;
  const svg = $("#map-view"), list = $("#map-list"), note = $("#map-note");
  note.textContent = shareLocationOn() ? (me ? "You're sharing your location with this channel." : "Finding your location…") : "You're not sharing your location. Turn it on in Settings → Member map.";
  if (!all.length) { svg.innerHTML = '<text x="150" y="150" text-anchor="middle" class="map-empty">Nobody is sharing a location</text>'; list.innerHTML = ""; return; }
  const centre = me || { lat: all.reduce((t, p) => t + p.lat, 0) / all.length, lon: all.reduce((t, p) => t + p.lon, 0) / all.length };
  const far = Math.max(50, ...all.map((p) => distanceM(centre, p)));
  const scale = 120 / far, rad = Math.PI / 180;
  const xy = (p) => [150 + (p.lon - centre.lon) * 111320 * Math.cos(centre.lat * rad) * scale, 150 - (p.lat - centre.lat) * 110540 * scale];
  let html = '<circle cx="150" cy="150" r="120" class="ring"/><circle cx="150" cy="150" r="60" class="ring"/><text x="150" y="22" text-anchor="middle" class="map-n">N</text>';
  html += `<text x="150" y="286" class="map-scale" text-anchor="middle">${formatDistance(far)}</text>`;
  for (const p of all) {
    const [x, y] = xy(p);
    html += `<g class="pin${p.self ? " self" : ""}${p.talking ? " tx" : ""}"><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${p.self ? 7 : 6}"/><text x="${x.toFixed(1)}" y="${(y - 10).toFixed(1)}" text-anchor="${x > 210 ? "end" : x < 90 ? "start" : "middle"}">${escapeHTML(p.name).slice(0, 14)}</text></g>`;
  }
  svg.innerHTML = html;
  list.innerHTML = points.length ? points.sort((a, b) => distanceM(centre, a) - distanceM(centre, b)).map((p) => {
    const where = me ? `${formatDistance(distanceM(me, p))} ${bearingName(me, p)}` : "";
    const age = Math.round((now - p.at) / 1000);
    return `<li><span class="member-name">${escapeHTML(p.name)}<small>${escapeHTML([where, age < 45 ? "just now" : `${Math.round(age / 60) || 1} min ago`].filter(Boolean).join(" · "))}</small></span></li>`;
  }).join("") : '<li class="empty">Nobody else is sharing a location.</li>';
}
function openMap() { renderMap(); $("#map-dialog").showModal(); }
// Desk console pages: swipe (trackpad or touch), drag with the mouse, or tap the dots.
function setUpPager(pager) {
  if (!pager || pager.dataset.ready) return;
  pager.dataset.ready = "1";
  const dots = document.createElement("div");
  dots.className = "pager-dots";
  const pages = [...pager.children];
  pages.forEach((page, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("aria-label", `Page ${i + 1}`);
    b.addEventListener("click", () => pager.scrollTo({ left: i * pager.clientWidth, behavior: "smooth" }));
    dots.append(b);
  });
  if (pager.parentElement.classList.contains("console")) {
    const wrap = document.createElement("div");
    wrap.className = "console-wrap";
    pager.before(wrap);
    wrap.append(pager);
  }
  pager.after(dots);
  const mark = () => {
    const i = Math.round(pager.scrollLeft / Math.max(1, pager.clientWidth));
    [...dots.children].forEach((d, n) => d.setAttribute("aria-current", String(n === i)));
    if (pages[i]?.classList.contains("desk-map")) renderDeskMap();
  };
  pager.addEventListener("scroll", () => requestAnimationFrame(mark), { passive: true });
  // Mouse drag to swipe.
  let startX = null, startLeft = 0;
  pager.addEventListener("pointerdown", (e) => { if (e.pointerType !== "mouse" || e.target.closest("button,input,a")) return; startX = e.clientX; startLeft = pager.scrollLeft; });
  window.addEventListener("pointerup", (e) => {
    if (startX == null) return;
    const dx = e.clientX - startX; startX = null;
    if (Math.abs(dx) < 40) return;
    const i = Math.round(startLeft / pager.clientWidth) + (dx < 0 ? 1 : -1);
    pager.scrollTo({ left: Math.max(0, Math.min(pages.length - 1, i)) * pager.clientWidth, behavior: "smooth" });
  });
  mark();
}
document.querySelectorAll(".pager").forEach(setUpPager);
// Wide desks show the same radar on the people column's second page.
function renderDeskMap() {
  const desk = $("#desk-map-view");
  if (!desk || !desk.getClientRects().length) return;
  renderMap();
  desk.innerHTML = $("#map-view").innerHTML;
  $("#desk-map-note").textContent = $("#map-note").textContent;
}
setInterval(renderDeskMap, 4000);
// Android home / lock screen widget: send the display state when it changes.
let lastWidget = "";
// Online and linked, but nobody else is in the channel: READY stays, and the display says so (2.1.0).
function aloneInChannel() {
  return !state.offlineMode && state.power && Boolean(backend?.configured() && backend.isConnected()) && state.members.length <= 1;
}

function syncWidget() {
  if (!audioRoute?.widget) return;
  const index = state.channels.findIndex((c) => c.code === state.current?.code);
  const first = [...state.talkers.entries()][0];
  // Why a press on the widget's TALK key couldn't go on air right now; shown instead of doing nothing.
  const wait = state.offlineMode ? "" : state.roomLocked && state.connectionBlockedCode === state.current?.code ? "LOCKED"
    : backend?.configured() && !backend.isConnected() ? "LINKING"
    : !state.roomHost && state.selfMuted ? "MUTED" : !state.roomHost && state.selfRole === "listener" ? "LISTEN ONLY" : "";
  const mode = !state.power ? "off" : state.mode === "talking" ? "tx" : state.mode === "connecting" ? "opening" : first ? "busy" : wait ? "wait" : "idle";
  const data = {
    mode,
    multi: state.channels.length > 1,
    ready: state.setupComplete,
    ch: `CH ${String(Math.max(0, index) + 1).padStart(2, "0")}`,
    main: mode === "busy" ? `RX ◂ ${String(nickFor(first[0], first[1].name)).toUpperCase()}`.slice(0, 18) : mode === "opening" ? (state.linking ? "LINKING" : "OPENING MIC") : wait || "READY",
    name: String(state.current?.name || "TALKWAVE-PTT").toUpperCase(),
    count: `${aloneInChannel() ? "ONLY YOU" : `${state.members.length || 1} ON`}${speakerMuted() ? " · MUTE" : ""}`,
    txStart: mode === "tx" ? state.talkStarted || Date.now() : 0,
  };
  const key = JSON.stringify(data);
  if (key === lastWidget) return;
  lastWidget = key;
  audioRoute.widget(data).catch?.(() => {});
}
function render() {
  syncWidget();
  backend?.setAudible?.([...state.talkers.keys()]);
  applyMonitorAudio();
  const others = [...state.talkers.values()];
  const busy = others.length > 0 && state.mode === "idle";
  const scan = state.mode === "idle" && !busy ? scanTalker() : null;
  radio.classList.toggle("scan-rx", Boolean(scan));
  radio.classList.toggle("talking", state.mode === "talking");
  radio.classList.toggle("connecting", state.mode === "connecting");
  radio.classList.toggle("receiving", busy);
  radio.classList.toggle("busy", busy);

  const name = (n) => String(n).toUpperCase();
  if (state.mode === "talking") {
    $("#speaker-name").textContent = state.directTo ? `DIRECT ▸ ${name(nickFor(state.directTo))}`.slice(0, 24) : `TX ▸ ${name(state.name)}`;
  } else if (state.mode === "connecting") {
    $("#speaker-name").textContent = state.linking ? "LINKING" : "OPENING MIC";
    $("#speaker-sub").textContent = "KEEP HOLDING";
  } else if (busy) {
    $("#speaker-name").textContent = `RX ◂ ${name(nickFor([...state.talkers.keys()][0], others[0].name))}`;
    $("#speaker-sub").textContent = state.audioBlocked ? "TAP SCREEN FOR SOUND" : others[0].direct ? "DIRECT · ONLY YOU HEAR" : "CHANNEL BUSY";
  } else if (state.directTo && !(state.block && Date.now() < state.block.until)) {
    $("#speaker-name").textContent = `DIRECT ▸ ${name(nickFor(state.directTo))}`.slice(0, 24);
    $("#speaker-sub").textContent = "ONLY THEY HEAR YOU · TAP TO END";
  } else if (state.block && Date.now() < state.block.until) {
    $("#speaker-name").textContent = state.block.main;
    $("#speaker-sub").textContent = state.block.sub;
  } else if (scan) {
    const index = state.channels.findIndex((c) => c.code === scan.code);
    $("#speaker-name").textContent = `RX ◂ ${name(scan.name)}`;
    $("#speaker-sub").textContent = state.audioBlocked ? "TAP SCREEN FOR SOUND" : `ON CH ${String(index + 1).padStart(2, "0")} · ${name(scan.channel?.name || "")}`.slice(0, 32);
  } else if (blockedHere()) {
    const removed = state.blockedReason === "removed";
    $("#speaker-name").textContent = removed ? "REMOVED" : "LOCKED";
    $("#speaker-sub").textContent = removed ? "ASK THE HOST TO LET YOU BACK IN" : "LOCKED BY THE HOST";
  } else {
    $("#speaker-name").textContent = "READY";
    $("#speaker-sub").textContent = state.offlineMode
      ? state.offlineStatus === "connected" ? "NEARBY · NO INTERNET" : "FINDING NEARBY DEVICES"
      : state.audioBlocked ? "TAP SCREEN FOR SOUND" : aloneInChannel() ? "NO ONE ELSE HERE · TAP INVITE" : backend?.configured() ? "HOLD PTT TO TALK" : "DEMO · NO SERVER";
  }
  pttLabel.textContent = state.mode === "talking" ? "ON AIR" : state.mode === "connecting" ? "WAIT" : busy ? "BUSY" : "HOLD TO TALK";
  const modeTag = $("#mode-tag");
  modeTag.textContent = state.mode === "talking" ? "TX" : "RX";
  modeTag.classList.toggle("tx", state.mode === "talking");
  $("#beep-tag").classList.toggle("off", !state.beeps);
  $("#sounds-on").checked = state.beeps;
  // Signal bars: share of channel members with a working voice link.
  const links = !state.offlineMode && backend?.isConnected() ? backend.links() : [];
  const ok = links.filter((l) => l.state === "connected").length;
  const bars = !backend?.isConnected() ? 0 : links.length === 0 ? 4 : Math.max(1, Math.round((ok / links.length) * 4));
  $("#signal").className = `signal s${bars}`;

  const count = state.members.length;
  $("#online-count").textContent = aloneInChannel() ? "ONLY YOU" : `${count} ON`;
  const talkingIds = new Set(state.talkers.keys());
  const list = $("#member-list");
  const typing = editingNick && document.activeElement?.matches?.(".nick-input");
  const html = count
    ? [...state.members].sort((a, b) => (Number(Boolean(b.self)) - Number(Boolean(a.self))) || memberName(a).localeCompare(memberName(b))).map((m) => {
      const speaking = talkingIds.has(m.id) || (m.self && state.mode === "talking");
      const name = memberName(m);
      const real = String(m.name || "Guest");
      const removeButton = !state.offlineMode ? `<button type="button" class="member-more" data-member-menu="${escapeHTML(m.id)}" aria-label="${m.self ? "Your name in this channel" : `More for ${escapeHTML(name)}`}">⋯</button>` : "";
      const mode = speaking ? ["tx", "TX NOW"] : m.muted ? ["muted", "MUTED"] : m.role === "listener" ? ["listen", "LISTEN ONLY"] : m.mode === "listen" ? ["listen", "LISTEN"] : ["talk", "TALK"];
      const roleTag = m.role === "host" || m.admin ? "HOST" : m.role === "cohost" ? "CO-HOST" : "";
      const sub = [m.self ? (state.current?.myName && state.current.myName !== state.name ? state.name : "") : name !== real ? real : "", roleTag, state.directTo === m.id ? "DIRECT" : "", linkTag(m)].filter(Boolean).join(" · ");
      const pencil = "";
      const body = editingNick === m.id
        ? `<span class="member-name"><input class="nick-input" data-nick-input="${escapeHTML(m.id)}" maxlength="24" value="${escapeHTML(nicknames[m.id] || "")}" placeholder="${escapeHTML(real)}" aria-label="Nickname for ${escapeHTML(real)}"></span><button type="button" class="nick-edit save" data-nick-save="${escapeHTML(m.id)}" aria-label="Save nickname">✓</button>`
        : `<span class="member-name">${escapeHTML(name)}${m.self ? " (you)" : ""}<small>${escapeHTML(sub)}</small></span>${pencil}`;
      const txHere = state.mode === "talking" && state.directTo === m.id;
      const callButton = !directButtonsOn() ? "" : !m.self && !state.offlineMode && m.mode !== "listen" ? `<button type="button" class="member-ptt${txHere ? " on" : ""}" data-dptt="${escapeHTML(m.id)}" aria-label="Hold to talk only to ${escapeHTML(name)}" title="Hold to talk only to ${escapeHTML(name)}">${MIC_SVG}<b>${txHere ? "TX" : "HOLD"}</b></button>` : '<span class="member-ptt-gap" aria-hidden="true"></span>';
      return `<li class="${speaking ? "speaking" : ""}"><span class="avatar">${initial(name)}</span>${body}${callButton}${removeButton}<span class="mode-pill ${mode[0]}">${mode[1]}</span></li>`;
    }).join("")
    : '<li class="empty">Nobody else is here yet. Share the invite code.</li>';
  if (!typing) {
    list.innerHTML = html;
    $("#console-members").innerHTML = html;
  }
  $("#console-count").textContent = `· ${count}`;
  // Lock control: same row in USERS and on the Channels screen. Shown to everyone, usable only by the host.
  const canLock = state.roomAdmin && !state.offlineMode && backend?.isConnected();
  const lockTitle = `${state.roomLocked ? "Locked" : "Open"} · ${state.current?.name || "channel"}`;
  const lockStatus = state.offlineMode ? "Not available in nearby mode."
    : !backend?.isConnected() ? "Available when connected."
    : !state.roomAdmin ? "Only the host or a co-host can lock."
    : state.roomLocked ? "New members can't join." : "Anyone with the code can join.";
  for (const [title, status, button] of [["#room-lock-title", "#room-lock-status", "#room-lock-toggle"], ["#channel-lock-title", "#channel-lock-status", "#channel-lock-toggle"]]) {
    $(title).textContent = lockTitle;
    $(status).textContent = lockStatus;
    const b = $(button);
    b.hidden = false;
    b.disabled = !canLock;
    b.setAttribute("aria-pressed", String(state.roomLocked));
    b.textContent = state.roomLocked ? "UNLOCK" : "LOCK";
  }

  $("#me-avatar").textContent = (state.name[0] || "G").toUpperCase();
  renderChannels();
  syncNotificationTalk();
  renderVolBar();
  syncCarVoice();
  renderActivity();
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
// Settings → Audio → Beep volume, 0 to 1 (default 35%). Voice has its own volume bar.
// On a wired or Bluetooth headset there are no beeps at all: only voice plays in the ear. Beeps come back when the
// headset is unplugged, or on screen with the SPKR choice (voice on the loudspeaker). Off screen the phone stays in
// normal audio mode, so sound goes to the headset whatever the choice: no beeps then either. SOS alarm still sounds.
let voiceRoute = "speaker"; // what is connected: speaker, headset, bluetooth or car (Android tells us)
const headsetIn = () => voiceRoute === "bluetooth" || voiceRoute === "headset";
// SPKR key with a headset in: "headset" (default) or "speaker" (voice on the loudspeaker anyway).
let wiredToo = false; // a wired headset is also in while Bluetooth is connected
const voiceOut = () => ({ speaker: "speaker", wired: "wired" })[localStorage.getItem("talkwave-voice-out")] || "headset";
const onHeadset = () => headsetIn() && voiceOut() !== "speaker";
// Which headset voice is in: Bluetooth first, then wired, unless wired was picked on the key.
const onWired = () => voiceRoute === "headset" || (wiredToo && voiceOut() === "wired");
// Android reports "bluetooth-wired" when both are in, and adds "-media" for earbuds it lists only as media
// devices (no call profile): voice can't use them on screen, but off screen sound goes to them.
let mediaEarbuds = false;
function takeRoute(route) {
  mediaEarbuds = route.endsWith("-media");
  const base = mediaEarbuds ? route.slice(0, -6) : route;
  wiredToo = base === "bluetooth-wired";
  return wiredToo ? "bluetooth" : base;
}
// Settings → Audio → Beeps on Bluetooth (Android app, off by default): on, beeps play in Bluetooth earphones too.
const btBeepsOn = () => localStorage.getItem("talkwave-bt-beeps") === "on";
const btBeepsAllowed = () => btBeepsOn() && ((voiceRoute === "bluetooth" && !onWired()) || mediaEarbuds);
const beepsInEar = () => !btBeepsAllowed() && ((headsetIn() && (voiceOut() !== "speaker" || document.hidden)) || mediaEarbuds);
// Media earbuds: no beeps on screen either. Phone sound can go to them, and while earbuds connect Android can
// list them only as media for a moment: beeps then played in the ear on screen (heard now and then on 2.1.7).
function beepSetting() {
  const value = Number(localStorage.getItem("talkwave-beep-volume") ?? 35);
  return Number.isFinite(value) ? Math.max(0, Math.min(100, value)) / 100 : 0.35;
}
function beepVolume() {
  return beepsInEar() ? 0 : beepSetting();
}
function beep(kind, force = false) {
  if (!state.beeps && !force) return;
  if (!state.power) audioAwake(false); // a preview while the radio is off: back to sleep afterwards
  const ctxState = audioContext?.state;
  if (ctxState && ctxState !== "running") {
    dlog(`beep ${kind}: audio ${ctxState}, resuming`);
    audioContext.resume().then(() => playSteps(soundSteps(kind))).catch(() => dlog("audio resume failed"));
    return;
  }
  playSteps(soundSteps(kind));
}
function playSteps(steps, volume = beepVolume() * masterVolume()) {
  if (volume <= 0) return;
  try {
    audioContext ||= sharedAudio();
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
        const level = (wave ? 0.2 : 0.07) * volume;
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
        gain.gain.setValueAtTime(Math.max(0.0002, 0.09 * volume), t);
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
const appleTouch = !audioRoute && (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));
const micLive = () => Boolean(state.stream?.getAudioTracks().some((t) => t.readyState === "live"));
// Open the microphone only while transmitting. RX/listening mode never captures audio.
let micPromise = null;
let micGen = 0; // bumped by releaseMic so a microphone that is still opening is closed too
let micAsked = 0;
async function getMic() {
  if (micLive()) return state.stream;
  if (!micPromise) { micAsked = performance.now(); dlog(`mic opening (stream ${state.stream ? "not live" : "none"})`); }
  if (micPromise) return micPromise;
  const gen = micGen;
  // No echo cancellation, on screen, off screen and on the web: push to talk is one way at a time, so there is
  // no echo to remove, and without it the voice skips that processing step. Noise reduction and level stay on.
  // iPad and iPhone (every browser there runs Apple's engine): ask for Apple's own voice mic and no latency setting.
  // With echo cancellation off and latency 0, Apple could hand back a live mic that records only silence.
  const opening = navigator.mediaDevices.getUserMedia({ audio: appleTouch
    ? { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    : { echoCancellation: false, noiseSuppression: true, autoGainControl: true, channelCount: 1, latency: 0 } })
    .then(async (stream) => {
      if (gen !== micGen) { // closed while it was still opening (app left the screen, radio off)
        stream.getTracks().forEach((t) => t.stop());
        dlog("mic closed: released while opening");
        throw new DOMException("Microphone released while opening", "AbortError");
      }
      dlog(`mic opened in ${Math.round(performance.now() - micAsked)}ms`);
      state.stream = stream;
      ensureVoiceRoute(); // opening the mic can move call audio to the earpiece
      // First time the mic is allowed: restart the radio service with microphone rights, so Talk works in the background.
      if (localStorage.getItem("talkwave-mic-ok") !== "1" && state.power) keepAlive(true);
      localStorage.setItem("talkwave-mic-ok", "1");
      stream.getAudioTracks().forEach((t) => {
        t.addEventListener("ended", () => { dlog("mic track ended (system)"); setTimeout(() => warmMic("system closed it"), 1000); });
        t.addEventListener("mute", () => dlog("mic track muted (system)"));
        t.addEventListener("unmute", () => dlog("mic track unmuted (system)"));
      });
      await backend?.setMic?.(stream);
      return stream;
    })
    .finally(() => { if (micPromise === opening) micPromise = null; });
  micPromise = opening;
  return opening;
}
// After a transmission the mic stays attached but muted for a short while, so the next press goes
// live instantly (no reopen, no audio-mode switch that cuts beeps). It closes after MIC_IDLE_MS.
const MIC_IDLE_MS = 120000;
let micIdleTimer = null;
// Android, "Instant talk": while the radio is on and the app is on screen the mic stays open but muted, so no
// press ever waits for it to open. Off in the car (Android Auto would show a call) and in the background.
function instantTalkOn() { return localStorage.getItem("talkwave-instant-talk") !== "off"; }
function keepMicReady() { return Boolean(audioRoute) && instantTalkOn() && state.power && state.setupComplete && !state.offlineMode && !document.hidden && !inCar && canTalk(); }
const canTalk = () => state.roomHost || (!state.selfMuted && state.selfRole !== "listener");
// Opens it ahead of the first press. Only after the user has allowed the mic once, so it never asks out of the blue.
function warmMic(why) {
  if (!keepMicReady() || micLive() || micPromise || state.mode !== "idle" || localStorage.getItem("talkwave-mic-ok") !== "1") return;
  dlog(`warming mic: ${why}`);
  getMic().catch((error) => { if (error.name === "NotAllowedError") localStorage.removeItem("talkwave-mic-ok"); dlog(`mic warm-up failed: ${error.name}`); });
}
function releaseMicLater() {
  clearTimeout(micIdleTimer);
  micIdleTimer = null;
  if (keepMicReady()) return;
  // Android, outside the app (widget or notification Talk): close the mic as soon as you stop talking.
  if (audioRoute && document.hidden) { micIdleTimer = setTimeout(() => { if (state.mode === "idle") releaseMic("stopped outside the app"); }, 500); return; }
  micIdleTimer = setTimeout(() => { if (state.mode === "idle") releaseMic(inCar ? "car idle 20 s" : "idle 2 min"); }, inCar ? 20000 : MIC_IDLE_MS);
}
function releaseMic(reason = "") {
  if (state.stream) dlog(`mic closed: ${reason}`);
  clearTimeout(micIdleTimer);
  micIdleTimer = null;
  micGen++;
  micPromise = null;
  backend?.setMic?.(null);
  const hadMic = Boolean(state.stream);
  state.stream?.getTracks().forEach((t) => t.stop());
  state.stream = null;
  if (hadMic) ensureVoiceRoute(); // closing the mic can move call audio to the earpiece
}
function startMeter(stream) {
  try {
    audioContext ||= sharedAudio();
    const analyser = audioContext.createAnalyser();
    analyser.fftSize = 256;
    const source = audioContext.createMediaStreamSource(stream);
    source.connect(analyser);
    // Safari only runs nodes that lead to the speaker: feed the meter into a silent (zero-volume) path.
    if (appleTouch) {
      const sink = audioContext.createGain();
      sink.gain.value = 0;
      analyser.connect(sink).connect(audioContext.destination);
    }
    const data = new Uint8Array(analyser.fftSize);
    const bar = $("#level-bar");
    const tick = () => {
      analyser.getByteTimeDomainData(data);
      let peak = 0;
      for (const v of data) peak = Math.max(peak, Math.abs(v - 128));
      state.meter.max = Math.max(state.meter.max || 0, peak);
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

// iPad and iPhone: if the mic gives pure silence for the first moments on air, open it again once, on this press.
function checkSilentMic(press, retried) {
  audioContext?.resume?.().catch(() => {}); // the level meter needs running audio to read the mic
  setTimeout(async () => {
    if (press !== talkPress || state.mode !== "talking" || !state.meter || state.meter.max > 0) return;
    if (retried) {
      dlog("mic still silent after reopening");
      showBlock("MIC SILENT", "TAP TO FIX", () => { releaseMic("tap to fix"); getMic().then(() => notify("Microphone reopened. Hold to talk.")).catch(() => notify("Couldn't open the microphone.")); });
      return;
    }
    dlog("mic silent on air: reopening");
    releaseMic("silent mic");
    try {
      const stream = await getMic();
      if (press !== talkPress || state.mode !== "talking") return;
      stopMeter();
      startMeter(stream);
      checkSilentMic(press, true);
    } catch (error) { dlog(`mic reopen failed: ${error.name}`); }
  }, 800);
}
/* ---------- push to talk ---------- */
let talkPress = 0;
// Voice links to the others: after radio on or a reconnect the channel is up a few seconds before the links are
// (longer on mobile data). Going on air then sends to no one, so a press waits for them (mic opens meanwhile).
function linkingToSomeone() {
  if (!backend?.configured?.() || !backend.links || state.offlineMode) return false;
  const links = new Map(backend.links().map((l) => [l.id, l.state]));
  const others = state.members.filter((m) => !m.self && (!state.directTo || m.id === state.directTo));
  return others.some((m) => { const s = links.get(m.id); return !s || s === "new" || s === "connecting"; });
}
function anyVoiceLink() {
  const links = backend?.links?.() || [];
  return links.some((l) => l.state === "connected" && (!state.directTo || l.id === state.directTo));
}
// Wait only while no link is up at all (radio just turned on, network back): one member whose link keeps failing
// must not hold up every press.
const mustWaitForLinks = () => linkingToSomeone() && !anyVoiceLink();
const LINK_WAIT_MS = 10000;
async function waitForVoiceLinks(press) {
  const start = performance.now();
  while (mustWaitForLinks()) {
    if (press !== talkPress || !state.holding) return;
    if (performance.now() - start > LINK_WAIT_MS) throw Object.assign(new Error("no voice link"), { name: "NoLinkError" });
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  if (performance.now() - start > 40) dlog(`waited ${Math.round(performance.now() - start)}ms for voice links`);
}
// Diagnostics: how long voice links take to come up after radio on (real phones, mobile data).
let radioOnAt = 0;
function noteLinksUp() {
  if (!radioOnAt || !anyVoiceLink()) return;
  dlog(`voice link up ${Math.round(performance.now() - radioOnAt)}ms after radio on`);
  radioOnAt = 0;
}
async function beginTalking() {
  if (!state.setupComplete) return;
  if (state.mode !== "idle") return;
  if (!state.power) { notify("The radio is off. Tap the power button to turn it on."); return; }
  if (state.talkers.size) {
    notify(`${nickFor([...state.talkers.keys()][0], [...state.talkers.values()][0].name)} is talking — wait for them to release.`);
    buzz(60);
    return;
  }
  if (state.offlineMode) {
    if (!offlineRadio) { notify("Nearby voice is available in the Android app."); return; }
    state.holding = true;
    state.mode = "connecting";
    render();
    try {
      await offlineRadio.transmit({ on: true });
      if (!state.holding) { await offlineRadio.transmit({ on: false }); state.mode = "idle"; render(); return; }
      state.mode = "talking";
      state.talkStarted = Date.now();
      beep("start");
      buzz(30);
      startTalkTimer();
      render();
      return;
    } catch (error) {
      state.mode = "idle";
      state.holding = false;
      render();
      notify(error.message || "Couldn't start nearby microphone audio.");
      return;
    }
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    showBlock("NO MICROPHONE", "USE HTTPS OR THE APP");
    notify("This browser can't use the microphone. Use HTTPS or the TALKWAVE-PTT app.");
    return;
  }
  if (state.connectionBlockedCode === state.current?.code) {
    retryBlocked({ quiet: true }); // maybe let back in meanwhile: the next press then talks
    if (state.blockedReason === "removed") showBlock("REMOVED", "ASK THE HOST TO LET YOU BACK IN");
    else showBlock("CHANNEL LOCKED", "ASK THE HOST TO UNLOCK");
    return;
  }
  if (!state.roomHost && state.selfMuted && !state.offlineMode) { showBlock("MUTED BY HOST", "YOU CAN STILL LISTEN"); return; }
  if (!state.roomHost && state.selfRole === "listener" && !state.offlineMode) { showBlock("LISTEN ONLY", "ASK THE HOST TO TALK"); return; }
  if (backend?.configured() && !backend.isConnected()) { showBlock("NOT CONNECTED", "RECONNECTING · TRY AGAIN"); return; }
  state.holding = true;
  clearTimeout(micIdleTimer);
  const pressAt = performance.now();
  const press = ++talkPress;
  dlog(`press (mic ${micLive() ? "warm" : "cold"}, audio ${audioContext?.state || "none"})`);
  state.linking = mustWaitForLinks();
  if (!micLive() || state.linking) {
    state.mode = "connecting";
    render();
  }
  try {
    const [stream] = await Promise.all([getMic(), state.linking ? waitForVoiceLinks(press) : null]);
    state.linking = false;
    if (press !== talkPress) return; // a newer press has taken over
    if (!state.holding) { dlog("released before mic was ready"); state.mode = "idle"; releaseMicLater(); render(); return; }
    // Go live first, before any UI work, so the first word is not lost.
    backend?.transmit?.(true, state.directTo);
    if (state.directTo) touchDirect();
    dlog(`on air after ${Math.round(performance.now() - pressAt)}ms`);
    state.mode = "talking";
    state.talkStarted = Date.now();
    beep("start");
    buzz(30);
    startMeter(stream);
    if (appleTouch) checkSilentMic(press, false);
    $("#speaker-sub").textContent = "0:00";
    startTalkTimer();
    render();
    $("#speaker-sub").textContent = `0:00 · max ${formatTime(MAX_TALK_SECONDS)}`;
  } catch (error) {
    state.linking = false;
    if (press !== talkPress) return;
    state.mode = "idle";
    state.holding = false;
    render();
    if (error.name === "AbortError") return; // closed on purpose while opening
    if (error.name === "NoLinkError") {
      releaseMicLater();
      showBlock("NO VOICE LINK", "STILL LINKING · TRY AGAIN");
      notify("Couldn't reach the others yet. Try again in a moment.");
      return;
    }
    if (error.name === "NotAllowedError") {
      showBlock("NO MIC ACCESS", "TAP HERE TO ALLOW", () => getMic().then(() => { releaseMicLater(); notify("Microphone allowed. Hold to talk."); }).catch(() => notify("Allow the microphone for TALKWAVE-PTT in your phone or browser settings.")));
      notify("Allow microphone access to talk.");
    } else {
      showBlock("MIC NOT AVAILABLE", "CLOSE OTHER APPS USING IT");
      notify("Couldn't open the microphone.");
    }
  }
}

function startTalkTimer() {
  clearInterval(state.ticker);
  state.ticker = setInterval(() => {
    const elapsed = (Date.now() - state.talkStarted) / 1000;
    $("#speaker-sub").textContent = `${formatTime(elapsed)} · max ${formatTime(MAX_TALK_SECONDS)}`;
    if (elapsed >= MAX_TALK_SECONDS) { stopTalking(); notify("Released automatically after 60 seconds."); }
  }, 250);
}

function stopTalking(event) {
  state.holding = false;
  if (state.mode === "idle") return;
  dlog(`release (${event?.type || "code"})`);
  const wasTalking = state.mode === "talking";
  state.mode = "idle";
  clearInterval(state.ticker);
  stopMeter();
  if (state.offlineMode) offlineRadio?.transmit?.({ on: false }).catch(() => {});
  else {
    backend?.transmit?.(false);
    releaseMicLater();
  }
  if (wasTalking) {
    beep("end");
    const secs = Math.max(1, Math.round((Date.now() - state.talkStarted) / 1000));
    logActivity(state.directTo ? `You talked to ${nickFor(state.directTo)} directly · ${secs} s` : `You talked · ${secs} s`);
    if (state.directTo) touchDirect();
  }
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
function toggleSideAlign() {
  aligning = !aligning;
  sidePtt.classList.toggle("aligning", aligning);
  notify(aligning ? "Drag the orange side key next to your Volume-down button. Drag it across the screen to switch it to the left or right edge. Tap the name again when done." : "Side key position saved.");
}
// Header walkie-talkie logo: a tap lines up the side key; 6 quick taps open the hidden Power Tools panel.
let brandTaps = 0, brandTapTimer = null;
$("#brand").addEventListener("click", () => {
  toggleSideAlign(); // every tap works at once, as before; six taps leave it as it was
  brandTaps += 1;
  clearTimeout(brandTapTimer);
  brandTapTimer = setTimeout(() => { brandTaps = 0; }, 450);
  if (brandTaps >= 6) { brandTaps = 0; openPowerPanel(); }
});

/* ---------- hidden power-user panel (6 taps on the header logo) ---------- */
let powerTimer = null;
let powerHealth = [];
function macShellActive() { return Boolean(window.TALKWAVE_MAC); }
function buildHash() { return (document.querySelector('script[src*="app.js"]')?.src || "").match(/v=([a-f0-9]+)/)?.[1] || "dev"; }
function powerRow(k, v, cls = "") { return `<span class="k">${escapeHTML(k)}</span><span class="v ${cls}">${escapeHTML(String(v))}</span>`; }
async function refreshPowerHealth() { try { powerHealth = (await backend?.linkHealth?.()) || []; } catch { powerHealth = []; } }
function openPowerPanel() {
  if (!state.setupComplete) return;
  window.__powerOpen = true;
  renderPower();
  refreshPowerHealth();
  clearInterval(powerTimer);
  powerTimer = setInterval(() => { if (document.hidden) return; renderPower(); refreshPowerHealth(); }, 1000);
  const dlg = $("#power-dialog");
  if (!dlg.open) dlg.showModal();
  beep("key");
}
function closePowerPanel() { $("#power-dialog").close(); }
// However it was closed: nothing of the panel keeps running.
$("#power-dialog").addEventListener("close", () => { clearInterval(powerTimer); powerTimer = null; window.__powerOpen = false; });
function renderPower() {
  const body = $("#power-body");
  if (!body) return;
  const safe = (fn, d) => { try { return fn(); } catch { return d; } };
  const links = safe(() => backend?.links?.() || [], []);
  const levels = safe(() => backend?.voiceLevels?.() || {}, {});
  const cid = safe(() => backend?.clientId?.() || "", "");
  const health = new Map(powerHealth.map((h) => [h.id, h]));
  const rows = [];
  rows.push(`<span class="sec">APP</span>`);
  rows.push(powerRow("build", buildHash() + (audioRoute ? " · android" : macShellActive() ? " · mac" : " · web")));
  rows.push(powerRow("online", navigator.onLine ? "yes" : "NO", navigator.onLine ? "" : "pill bad"));
  rows.push(powerRow("account", state.name || "—"));
  rows.push(powerRow("client", cid.slice(0, 8) || "—"));
  rows.push(`<span class="sec">CHANNEL</span>`);
  rows.push(powerRow("name", `${state.current?.name || "—"} (${state.current?.code || "—"})`));
  rows.push(powerRow("status", `${state.statusKind || "off"} · ${state.mode}`));
  rows.push(powerRow("power / relay", `${state.power ? "on" : "off"} · ${backend?.relayAvailable?.() ? "turn" : "stun"}`));
  rows.push(powerRow("members", `${state.members.length} · ${monitors.size} listening`));
  rows.push(`<span class="sec">LINKS (${links.length})</span>`);
  if (!links.length) rows.push(`<span class="lnk">no peers</span>`);
  for (const l of links) {
    const h = health.get(l.id);
    const lvl = levels[l.id];
    const cls = l.state === "connected" ? "ok" : l.state === "failed" ? "bad" : "warn";
    const bits = [`<span class="pill ${cls}">${escapeHTML(l.state)}</span>`];
    if (h?.rtt != null) bits.push(`<span class="pill">${h.rtt}ms</span>`);
    if (h?.loss) bits.push(`<span class="pill warn">${h.loss}% loss</span>`);
    if (h?.relay) bits.push(`<span class="pill warn">RELAY</span>`);
    const pct = typeof lvl === "number" && lvl >= 0 ? Math.min(100, (lvl / 64) * 100) : 0;
    rows.push(`<span class="lnk"><span class="pill">${escapeHTML(l.id.slice(0, 6))}</span>${bits.join("")}<span class="bar"><i style="width:${pct}%"></i></span></span>`);
  }
  body.innerHTML = rows.join("");
  renderPowerLog();
}
function renderPowerLog() {
  const pre = $("#power-log");
  if (!pre || pre.hidden) return;
  pre.textContent = diag.slice(-40).join("\n");
  pre.scrollTop = pre.scrollHeight;
}
$("#power-close").addEventListener("click", closePowerPanel);
$("#power-dialog").addEventListener("cancel", (event) => { event.preventDefault(); closePowerPanel(); });
$("#power-reconnect").addEventListener("click", async () => {
  if (!state.power || state.offlineMode) { notify("Turn the radio on in internet mode first."); return; }
  if (state.mode !== "idle") { notify("Stop talking first."); return; }
  notify("Reconnecting…"); try { await backend?.disconnect?.(); } catch { /* not connected */ }
  connect();
});
$("#power-tone").addEventListener("click", () => beep("start", true));
$("#power-verbose").addEventListener("click", () => {
  window.__twVerbose = !window.__twVerbose;
  $("#power-verbose").textContent = `Verbose log: ${window.__twVerbose ? "on" : "off"}`;
  $("#power-log").hidden = !window.__twVerbose;
  renderPowerLog();
});
$("#power-copy").addEventListener("click", () => document.getElementById("copy-diagnostics")?.click());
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
// A held talk or shortcut key repeats. Mark the repeats as used: the Mac app sounds the alert for every unused one.
document.addEventListener("keydown", (event) => {
  if (!event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
  if (document.querySelector("dialog[open]") || ["INPUT", "TEXTAREA"].includes(event.target.tagName)) return;
  if (event.code === "Space" || /^([1-9]|[nib]|ArrowLeft|ArrowRight)$/i.test(event.key)) event.preventDefault();
});
// Desktop shortcuts (Mac, Windows, iPad with keyboard).
document.addEventListener("keydown", (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
  if (document.querySelector("dialog[open]") || ["INPUT", "TEXTAREA"].includes(event.target.tagName)) return;
  const actions = { ArrowRight: () => stepChannel(1), ArrowLeft: () => stepChannel(-1), n: () => $("#add-channel").click(), i: () => $("#invite-button").click(), b: () => { setBeeps(!state.beeps); if (state.beeps) beep("start"); } };
  const action = actions[event.key] || actions[event.key.toLowerCase?.()];
  if (action) { event.preventDefault(); action(); return; }
  if (/^[1-9]$/.test(event.key)) { event.preventDefault(); dispatchDown(Number(event.key)); }
});
// Dispatcher: hold 1 to 9 to talk on that channel (switches to it first if needed).
let dispatchKey = null;
async function dispatchDown(n) {
  const channel = state.channels[n - 1];
  if (!channel || dispatchKey || state.spaceDown) return;
  dispatchKey = n;
  if (channel.code !== state.current?.code) {
    selectChannel(channel.code);
    const until = Date.now() + 5000;
    while (dispatchKey === n && !backend?.isConnected?.() && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
  }
  if (dispatchKey === n) beginTalking();
}
document.addEventListener("keyup", (event) => {
  if (dispatchKey == null || event.key !== String(dispatchKey)) return;
  dispatchKey = null;
  stopTalking();
});
$("#ch-down").addEventListener("click", () => stepChannel(-1));
$("#members-key").addEventListener("click", () => { render(); $("#members-dialog").showModal(); if (state.roomAdmin) loadRemoved(); });
$("#channel-lock-toggle").addEventListener("click", () => $("#room-lock-toggle").click());
$("#room-lock-toggle").addEventListener("click", async () => {
  try {
    state.roomLocked = await backend.setRoomLocked(!state.roomLocked);
    render();
    notify(state.roomLocked ? "Channel locked. New members can't join." : "Channel unlocked. Members can join again.");
  } catch (error) { notify(error.message || "Couldn't change the channel lock."); }
});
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
window.addEventListener("blur", () => { dlog("window blur"); state.spaceDown = false; dispatchKey = null; stopTalking(); });
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) return;
  stopTalking();
  // Native app: close the mic in the background. Web: a quick tab switch keeps the muted mic for
  // the normal idle window so the next press is instant; nothing is sent while muted.
  dlog("app hidden");
  if (audioRoute) { warmOnReturn = micLive(); releaseMic("app went to background"); } else releaseMicLater();
});
// Android: if the mic was in use just before the app left the screen, reopen it (muted) as soon as the app
// is back, so the next press is instant instead of waiting for the mic to start.
let warmOnReturn = false;
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) warmMic("app back");
  if (document.hidden || !warmOnReturn) return;
  warmOnReturn = false;
  if (!state.power || state.offlineMode || !state.setupComplete || state.mode !== "idle") return;
  dlog("app back: warming mic");
  getMic().then(() => { if (state.mode === "idle") releaseMicLater(); }).catch(() => dlog("mic warm-up failed"));
});
// Browsers only allow audio playback after a user gesture; resume on the first tap.
document.addEventListener("pointerdown", () => {
  if (!state.setupComplete || !state.power) return; // the radio is off: leave the audio output asleep
  backend?.resumeAudio?.();
  if (state.audioBlocked) { state.audioBlocked = false; renderSoon(); }
  audioContext ||= sharedAudio();
  audioContext.state === "suspended" && audioContext.resume();
  keepAwakeContext?.state === "suspended" && keepAwakeContext.resume();
  if (state.power) keepAwake(true);
  document.querySelectorAll("audio").forEach((a) => a.paused && a.play().catch(() => {}));
}, { capture: true });

/* ---------- controls ---------- */
function applyDisplayName(next) {
  next = String(next || "").trim().replace(/\s+/g, " ").slice(0, 32);
  if (!next) return false;
  state.name = next;
  window.TALKWAVE_DISPLAY_NAME = next;
  localStorage.setItem("talkwave-display-name", next);
  scheduleBackup();
  $("#account-display-name").textContent = next;
  const current = state.current;
  [...monitors.keys()].forEach(stopMonitor);
  if (current) {
    state.current = null;
    selectChannel(current.code);
  } else syncMonitors();
  notify(`You're now ${next}.`);
  return true;
}
$("#me-button").addEventListener("click", async () => {
  const user = await backend?.auth?.user?.().catch(() => null);
  updateAccountControls(user);
  $("#account-dialog").showModal();
});

function setBeeps(on) {
  state.beeps = on;
  localStorage.setItem("talkwave-beeps", on ? "on" : "off");
  $("#sounds-on").checked = on;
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
// The key used when the switch is on (kept while it is off, so turning it back on restores it).
let pttSide = pttKey === "off" ? localStorage.getItem("talkwave-ptt-side") || "down" : pttKey;
function renderPttKey() {
  const on = pttKey !== "off";
  $("#ptt-key-on").checked = on;
  document.querySelector("#ptt-key-choice .ptt-keys").classList.toggle("is-off", !on);
  document.querySelectorAll("#ptt-key-choice .ptt-keys button").forEach((b) => b.setAttribute("aria-pressed", String(on && b.dataset.key === pttSide)));
}
async function setPttKey(key) {
  pttKey = key;
  if (key !== "off") { pttSide = key; localStorage.setItem("talkwave-ptt-side", key); }
  localStorage.setItem("talkwave-ptt-key", key);
  renderPttKey();
  try { await audioRoute?.setPttKey?.({ key }); } catch { /* older app */ }
  notify(key === "off" ? "Volume keys change the volume again." : `Volume ${key} is now push-to-talk.`);
}
$("#ptt-key-on").addEventListener("change", (event) => setPttKey(event.target.checked ? pttSide : "off"));
document.querySelectorAll("#ptt-key-choice .ptt-keys button").forEach((button) => button.addEventListener("click", () => setPttKey(button.dataset.key)));
if (audioRoute) audioRoute.setPttKey?.({ key: pttKey }).catch?.(() => {});
$("#settings-key").addEventListener("click", () => {
  renderSoundDialog();
  renderPttKey();
  $("#restore-radio").checked = localStorage.getItem("talkwave-restore-radio") !== "off";
  $("#settings-dialog").showModal();
  backend?.auth?.user?.().then(updateAccountControls).catch(() => {});
});
$("#settings-account").addEventListener("click", async () => {
  $("#settings-dialog").close();
  $("#me-button").click();
});
$("#sounds-on").addEventListener("change", (event) => { setBeeps(event.target.checked); if (state.beeps) beep("start"); });
$("#restore-radio").addEventListener("change", (event) => {
  localStorage.setItem("talkwave-restore-radio", event.target.checked ? "on" : "off");
  notify(event.target.checked ? "Radio power will be restored on next launch." : "Radio will start off next time you open the app.");
});
$("#settings-done").addEventListener("click", () => $("#settings-dialog").close());

function inviteLink() {
  const { name, code } = state.current;
  const base = config.publicUrl || (location.protocol.startsWith("http") ? `${location.origin}${location.pathname}` : "");
  // join/ is the only path the Android app claims, so the site itself still opens in the browser.
  return base ? `${base}join/?join=${encodeURIComponent(code)}&name=${encodeURIComponent(name)}` : "";
}
// Shared invites carry the QR code and the code; the web link only when "Share web link too" is ticked.
function inviteText(withLink = true) {
  const link = withLink ? inviteLink() : "";
  return `Join "${state.current.name}" on TALKWAVE-PTT. Invite code: ${state.current.code}. In the app: CHNL, then Join with code, and scan this QR code or type the code.${link ? `\n${link}` : ""}`;
}
// The QR code as a PNG with the channel name and code under it, for messaging apps.
function inviteQrPng() {
  const link = inviteLink();
  if (!link || typeof window.qrcode !== "function") return null;
  const qr = window.qrcode(0, "M");
  qr.addData(unescape(encodeURIComponent(link)));
  qr.make();
  const n = qr.getModuleCount(), cell = 12, quiet = 4, size = (n + quiet * 2) * cell, foot = 96;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size + foot;
  const g = canvas.getContext("2d");
  g.fillStyle = "#fff";
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.fillStyle = "#000";
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) g.fillRect((x + quiet) * cell, (y + quiet) * cell, cell, cell);
  g.textAlign = "center";
  g.font = "bold 30px system-ui, sans-serif";
  g.fillText(`TALKWAVE-PTT · ${String(state.current.name).toUpperCase()}`.slice(0, 34), size / 2, size + 26, size - 24);
  g.fillStyle = "#333";
  g.font = "28px ui-monospace, Menlo, monospace";
  g.fillText(`CODE ${state.current.code}`, size / 2, size + 68, size - 24);
  return canvas.toDataURL("image/png");
}
// QR code drawn as SVG (vendor/qrcode.js, MIT), so it stays sharp at any size and needs no images.
function drawQr(text) {
  const box = $("#invite-qr");
  box.textContent = "";
  if (!text || typeof window.qrcode !== "function") { box.hidden = true; return; }
  box.hidden = false;
  const qr = window.qrcode(0, "M");
  qr.addData(unescape(encodeURIComponent(text)));
  qr.make();
  const n = qr.getModuleCount();
  let path = "";
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) path += `M${x + 2} ${y + 2}h1v1h-1z`;
  box.innerHTML = `<svg viewBox="0 0 ${n + 4} ${n + 4}" shape-rendering="crispEdges" aria-hidden="true"><rect width="100%" height="100%" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
}
$("#invite-button").addEventListener("click", () => {
  if (!state.current) return;
  $("#invite-title").textContent = `Invite to ${state.current.name}`;
  $("#invite-code").textContent = state.current.code;
  drawQr(inviteLink());
  $("#invite-weblink").checked = false; // the web link goes out only when asked for, each time
  $("#invite-dialog").showModal();
});
$("#invite-share").addEventListener("click", async () => {
  const text = inviteText($("#invite-weblink").checked);
  const png = inviteQrPng();
  try {
    // Android app: the system share sheet (WhatsApp, Messages, …) with the QR image.
    if (audioRoute?.shareInvite) { await audioRoute.shareInvite({ title: "TALKWAVE-PTT invite", text, image: png ? png.split(",")[1] : "" }); return; }
    // Web: the picture is decoded here, not fetched (the page's connect-src does not allow data: URLs).
    const blob = png ? new Blob([Uint8Array.from(atob(png.split(",")[1]), (c) => c.charCodeAt(0))], { type: "image/png" }) : null;
    const file = blob ? new File([blob], "talkwave-invite.png", { type: "image/png" }) : null;
    if (file && navigator.canShare?.({ files: [file] })) await navigator.share({ title: "TALKWAVE-PTT invite", text, files: [file] });
    else if (navigator.share) await navigator.share({ title: "TALKWAVE-PTT invite", text });
    else {
      // Desktop browsers without a share list: copy the invite text and the QR picture together.
      try {
        if (!blob || !window.ClipboardItem) throw new Error("no picture copy");
        await navigator.clipboard.write([new ClipboardItem({ "text/plain": new Blob([text], { type: "text/plain" }), "image/png": blob })]);
        notify("Invite and QR picture copied. Paste into a chat or email.");
      } catch { await navigator.clipboard.writeText(text); notify("Invite copied."); }
    }
  } catch (error) {
    if (error.name !== "AbortError") notify(`Invite code: ${state.current.code}`);
  }
});
$("#invite-copy").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText(inviteLink() || state.current.code); notify("Link copied."); }
  catch { notify(`Invite code: ${state.current.code}`); }
});
$("#invite-close").addEventListener("click", () => $("#invite-dialog").close());

$("#settings-name").addEventListener("click", () => {
  $("#settings-dialog").close();
  $("#account-dialog").showModal();
  openAccountNameEditor();
});
$("#settings-channels").addEventListener("click", () => { $("#settings-dialog").close(); $("#add-channel").click(); });
$("#account-signin").addEventListener("click", () => { $("#account-dialog").close(); showLogin(); });
function openAccountNameEditor() {
  $("#account-name-input").value = state.name || "Guest";
  $("#account-name-editor").hidden = false;
  $("#account-name-input").focus();
  $("#account-name-input").select();
}
function closeAccountNameEditor() { $("#account-name-editor").hidden = true; }
$("#account-name").addEventListener("click", openAccountNameEditor);
$("#account-name-cancel").addEventListener("click", closeAccountNameEditor);
$("#account-name-save").addEventListener("click", () => {
  const input = $("#account-name-input");
  const name = input.value.trim().replace(/\s+/g, " ").slice(0, 32);
  if (!name) { input.setCustomValidity("Enter a display name."); input.reportValidity(); return; }
  input.setCustomValidity("");
  applyDisplayName(name);
  closeAccountNameEditor();
});
$("#account-name-input").addEventListener("input", (event) => event.currentTarget.setCustomValidity(""));
$("#account-done").addEventListener("click", () => $("#account-dialog").close());


const dialog = $("#channel-dialog");
let addJoining = false;
var editingCode = null; // var: renderChannelManager may run before this line
function setAddMode(join) {
  editingCode = null;
  $("#channel-form-title").textContent = "Add a channel";
  $("#add-mode-tabs").hidden = false;
  $("#edit-note").hidden = true;
  $("#new-channel-code-caption").textContent = "Invite code";
  $("#channel-cancel").textContent = "Close";
  addJoining = join;
  $("#add-mode-create").setAttribute("aria-selected", String(!join));
  $("#add-mode-join").setAttribute("aria-selected", String(join));
  $("#new-channel-code-label").hidden = !join;
  $("#new-channel-name").placeholder = join ? "Optional · shown on your radio" : "Family group";
  $("#channel-ok").textContent = join ? "Join channel" : "Create channel";
  if (!join) $("#new-channel-code").value = "";
  if (typeof stopScan === "function") stopScan();
}
/* ---------- scan an INVITE QR code to join (QR icon in the code field) ---------- */
// Uses the browser's built-in barcode reader where there is one (Android, Chrome on Mac). Elsewhere (Safari, Firefox,
// Chrome on Windows) the jsQR library is loaded the first time it's needed. The camera is used only while the viewfinder
// is open; nothing is saved. From photos works in every browser, with or without a camera.
let scanStream = null;
let scanTimer = null;
const builtInQr = "BarcodeDetector" in window;
let qrDetector = null;
let jsQrLoading = null;
function loadJsQr() {
  if (window.jsQR) return Promise.resolve(window.jsQR);
  return (jsQrLoading ||= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "vendor/jsQR.js";
    script.onload = () => (window.jsQR ? resolve(window.jsQR) : reject(new Error("QR reader missing")));
    script.onerror = () => { jsQrLoading = null; reject(new Error("QR reader not loaded")); };
    document.head.append(script);
  }));
}
const qrCanvas = document.createElement("canvas");
// Reads one QR code from a video frame or a picture; "" when there is none.
async function readQr(source, width, height, thorough = false) {
  if (builtInQr) {
    qrDetector ||= new window.BarcodeDetector({ formats: ["qr_code"] });
    return (await qrDetector.detect(source))[0]?.rawValue || "";
  }
  const jsQR = await loadJsQr();
  if (!width || !height) return "";
  const scale = Math.min(1, 1024 / Math.max(width, height));
  const w = Math.round(width * scale), h = Math.round(height * scale);
  qrCanvas.width = w;
  qrCanvas.height = h;
  const ctx = qrCanvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(source, 0, 0, w, h);
  const found = jsQR(ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: thorough ? "attemptBoth" : "dontInvert" });
  return found?.data || "";
}
function syncScanUi() {
  const show = addJoining && !editingCode;
  $("#scan-join").hidden = !show;
  $("#code-hint").hidden = !show || !$("#scan-box").hidden;
}
function stopScan() {
  clearTimeout(scanTimer);
  scanTimer = null;
  scanStream?.getTracks().forEach((t) => t.stop());
  scanStream = null;
  $("#scan-video").srcObject = null;
  $("#scan-box").hidden = true;
  $("#code-row").hidden = false;
  syncScanUi();
}
function joinFromScan(text) {
  let code = "", name = "";
  try {
    const url = new URL(text);
    code = url.searchParams.get("join") || "";
    name = url.searchParams.get("name") || "";
  } catch { code = text; }
  code = cleanCode(code);
  if (code.replace(/-/g, "").length < 6) { $("#scan-note").textContent = "That QR code is not a TALKWAVE-PTT invite"; return false; }
  stopScan();
  setAddMode(true);
  $("#new-channel-code").value = code;
  if (name && !$("#new-channel-name").value.trim()) $("#new-channel-name").value = name.slice(0, 28);
  const label = name || code;
  $("#code-row").classList.add("found");
  $("#code-hint").hidden = true;
  $("#scan-found").textContent = `✓ Found “${label.slice(0, 28)}” · joining…`;
  $("#scan-found").hidden = false;
  buzz(30);
  setTimeout(() => { if (dialog.open) $("#channel-ok").click(); }, 700);
  return true;
}
async function startScan() {
  try {
    if (!builtInQr) await loadJsQr();
    scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
    const video = $("#scan-video");
    video.srcObject = scanStream;
    await video.play();
    $("#scan-note").textContent = "Point at the INVITE QR code";
    $("#code-row").hidden = true;
    $("#scan-box").hidden = false;
    $("#scan-found").hidden = true;
    syncScanUi();
    const look = async () => {
      if (!scanStream) return;
      try {
        const text = await readQr(video, video.videoWidth, video.videoHeight);
        if (text && joinFromScan(text)) return;
      } catch { /* frame not ready */ }
      scanTimer = setTimeout(look, 250);
    };
    look();
  } catch (error) {
    // No camera (not allowed, none, or busy): keep the viewfinder open so a QR picture can still be picked.
    scanStream?.getTracks().forEach((t) => t.stop());
    scanStream = null;
    $("#scan-note").textContent = error?.name === "NotAllowedError" ? "Camera not allowed · pick a QR picture" : "No camera here · pick a QR picture";
    $("#code-row").hidden = true;
    $("#scan-box").hidden = false;
    $("#scan-found").hidden = true;
    syncScanUi();
  }
}
// From photos: read the invite QR from a picture on the phone (a shared invite image, a screenshot).
$("#scan-photo").addEventListener("click", (event) => { event.preventDefault(); $("#scan-file").value = ""; $("#scan-file").click(); });
$("#scan-file").addEventListener("change", async () => {
  const file = $("#scan-file").files?.[0];
  if (!file) return;
  $("#scan-note").textContent = "Reading the picture…";
  try {
    const image = await createImageBitmap(file);
    const text = await readQr(image, image.width, image.height, true);
    image.close?.();
    if (text && joinFromScan(text)) return;
    if (text) return; // joinFromScan already said it is not an invite
  } catch { /* not a picture the phone can read */ }
  $("#scan-note").textContent = "No TALKWAVE-PTT invite QR code in that picture";
});
$("#scan-join").addEventListener("click", (event) => { event.preventDefault(); startScan(); });
$("#scan-stop").addEventListener("click", stopScan);
$("#new-channel-code").addEventListener("input", () => { $("#code-row").classList.remove("found"); $("#scan-found").hidden = true; syncScanUi(); });
dialog.addEventListener("close", () => { stopScan(); $("#code-row").classList.remove("found"); $("#scan-found").hidden = true; });

function startEditChannel(code) {
  const channel = state.channels.find((c) => c.code === code);
  if (!channel) return;
  setAddMode(true);
  editingCode = code;
  addJoining = false;
  $("#channel-form-title").textContent = `Edit channel ${String(state.channels.indexOf(channel) + 1).padStart(2, "0")}`;
  $("#add-mode-tabs").hidden = true;
  $("#new-channel-code-label").hidden = false;
  $("#new-channel-code-caption").textContent = "Channel code";
  $("#edit-note").hidden = false;
  $("#new-channel-name").placeholder = "Channel name";
  $("#new-channel-name").value = channel.name;
  $("#new-channel-code").value = channel.code;
  $("#channel-ok").textContent = "Save changes";
  syncScanUi();
  $("#channel-cancel").textContent = "Cancel edit";
  renderChannelManager();
  $("#new-channel-name").focus();
}
// Rename (stays on this device) or move a saved channel to another code (another room on the server).
function saveChannelEdit() {
  const channel = state.channels.find((c) => c.code === editingCode);
  if (!channel) return;
  const name = $("#new-channel-name").value.trim().slice(0, 28) || channel.name;
  const code = cleanCode($("#new-channel-code").value);
  if (!code || code.replace(/-/g, "").length < 6) { notify("Channel codes are at least 6 characters."); return false; }
  if (code !== channel.code && state.channels.some((c) => c.code === code)) { notify("You already have a channel with that code."); return false; }
  const oldCode = channel.code;
  const wasCurrent = state.current?.code === oldCode;
  channel.name = name;
  if (code !== oldCode) {
    stopMonitor(oldCode);
    channel.code = code;
    if (localStorage.getItem("talkwave-last-channel") === oldCode) localStorage.setItem("talkwave-last-channel", code);
  }
  saveChannels();
  editingCode = null;
  if (wasCurrent) {
    state.current = null;
    selectChannel(code); // reconnects when the code changed; refreshes the name on the display
  } else {
    syncMonitors();
    renderChannels();
  }
  notify(code !== oldCode ? `${name} now uses code ${code}.` : `Renamed to ${name}.`);
  return true;
}
$("#add-mode-create").addEventListener("click", () => setAddMode(false));
$("#add-mode-join").addEventListener("click", () => { setAddMode(true); $("#new-channel-code").focus(); });
$("#add-channel").addEventListener("click", () => {
  $("#new-channel-name").value = "";
  $("#new-channel-code").value = "";
  setAddMode(false);
  renderChannelManager();
  dialog.showModal();
  if (state.roomAdmin) loadRemoved();
  document.activeElement?.blur();
});
$("#channel-cancel").addEventListener("click", () => {
  if (editingCode) { setAddMode(false); renderChannelManager(); return; } // leave edit mode, keep the screen open
  dialog.close("cancel");
});
$("#channel-form").addEventListener("submit", (event) => {
  event.preventDefault();
  document.activeElement?.blur();
  if (editingCode) {
    if (saveChannelEdit()) { setAddMode(false); renderChannelManager(); }
    return;
  }
  dialog.close("ok");
});
dialog.addEventListener("close", () => {
  const ok = dialog.returnValue === "ok";
  dialog.returnValue = ""; // the browser keeps it: the next close (Esc) must not add another channel
  if (!ok) return;
  const joining = addJoining ? cleanCode($("#new-channel-code").value) : "";
  if (addJoining && !joining) { notify("Enter the invite code to join a channel."); return; }
  if (joining && joining.replace(/-/g, "").length < 6) {
    notify("Invite codes are at least 6 characters.");
    return;
  }
  const channel = addChannel($("#new-channel-name").value, joining);
  notify(joining ? `Joined ${channel.name}.` : `Created ${channel.name}. Tap Invite to add people.`);
});

/* ---------- member menu: direct call, mute, role, team name, remove ---------- */
let menuMemberId = null;
function openMemberMenu(id) {
  const m = state.members.find((x) => x.id === id);
  if (!m) return;
  menuMemberId = id;
  const canManage = !m.self && state.roomAdmin && !state.offlineMode && m.role !== "host" && !(m.role === "cohost" && !state.roomHost);
  const role = m.role === "host" || m.admin ? "Host" : m.role === "cohost" ? "Co-host" : m.role === "listener" ? "Listen only" : "Member";
  const shown = m.self ? (state.current?.myName || state.name || "Guest") : memberName(m);
  $("#menu-avatar").textContent = initial(shown);
  $("#member-menu-title").textContent = m.self ? "You" : shown;
  $("#member-menu-sub").textContent = (m.self ? [role, state.current?.name || ""] : [String(m.name || "Guest") !== shown ? m.name : "", role, m.muted ? "Muted" : ""]).filter(Boolean).join(" · ");
  $("#menu-self").hidden = !m.self;
  $("#menu-nick-row").hidden = m.self;
  $("#menu-nick").value = nicknames[id] || "";
  $("#menu-nick").placeholder = String(m.name || "Guest");
  if (m.self) {
    const num = String(state.channels.findIndex((c) => c.code === state.current?.code) + 1).padStart(2, "0");
    $("#menu-self-title").innerHTML = `Your Name In <b>CH ${num} · ${escapeHTML(state.current?.name || "This Channel")}</b>`;
    $("#menu-my-name").value = state.current?.myName || "";
    $("#menu-my-name").placeholder = state.name || "Guest";
    $("#menu-my-name-hint").textContent = `Everyone in ${state.current?.name || "this channel"} sees this. Leave it blank to use your account name (${state.name || "Guest"}).`;
  }
  $("#menu-manage").hidden = !canManage;
  $("#menu-role-row").hidden = !state.roomHost;
  setMuteSeg(Boolean(m.muted));
  $("#menu-role").value = m.role === "cohost" || m.role === "listener" ? m.role : "member";
  $("#menu-team").value = m.teamName || "";
  $("#member-menu").showModal();
  $("#member-menu-title").focus({ preventScroll: true }); // no focus ring on the call button when the menu opens
}
function saveMyChannelName() {
  const channel = state.current && state.channels.find((c) => c.code === state.current.code);
  if (!channel) return;
  const next = String($("#menu-my-name").value || "").trim().replace(/\s+/g, " ").slice(0, 32);
  if (next) channel.myName = next; else delete channel.myName;
  state.current.myName = channel.myName;
  saveChannels();
  backend?.refreshName?.();
  $("#member-menu").close();
  render();
  notify(next ? `You're ${next} in ${channel.name}.` : `You're ${state.name} in ${channel.name} again.`);
}
$("#menu-my-name-save")?.addEventListener("click", saveMyChannelName);
$("#menu-my-name")?.addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); saveMyChannelName(); } });
function saveNickFromMenu() {
  setNickname(menuMemberId, $("#menu-nick").value);
  const m = state.members.find((x) => x.id === menuMemberId);
  $("#member-menu").close();
  render();
  notify($("#menu-nick").value.trim() ? `Only you see ${m ? String(m.name || "Guest") : "them"} as ${$("#menu-nick").value.trim()}.` : "Nickname cleared.");
}
$("#menu-nick-save")?.addEventListener("click", saveNickFromMenu);
$("#menu-nick")?.addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); saveNickFromMenu(); } });
async function menuAction(work, done) {
  const id = menuMemberId;
  try { await work(id); if (done) notify(done); } catch (error) { notify(error.message || "Couldn't change that member."); }
}
function setMuteSeg(muted) {
  document.querySelectorAll("#member-menu [data-mute]").forEach((b) => { const on = (b.dataset.mute === "1") === muted; b.classList.toggle("on", on); b.setAttribute("aria-checked", String(on)); });
}
document.querySelectorAll("#member-menu [data-mute]").forEach((button) => button.addEventListener("click", () => {
  const m = state.members.find((x) => x.id === menuMemberId);
  const muted = button.dataset.mute === "1";
  if (!m || Boolean(m.muted) === muted) return;
  setMuteSeg(muted);
  const sub = $("#member-menu-sub");
  const parts = sub.textContent.split(" · ").filter((t) => t !== "Muted");
  if (muted) parts.push("Muted");
  sub.textContent = parts.join(" · ");
  menuAction((id) => backend.setMemberMuted(id, muted), muted ? `${memberName(m)} is muted.` : `${memberName(m)} can talk again.`);
}));
$("#menu-role")?.addEventListener("change", (event) => menuAction((id) => backend.setMemberRole(id, event.target.value), "Role updated."));
$("#menu-team-save")?.addEventListener("click", () => menuAction((id) => backend.setTeamName(id, $("#menu-team").value.trim()), $("#menu-team").value.trim() ? "Team name set for everyone." : "Team name cleared."));
$("#menu-remove")?.addEventListener("click", () => {
  const m = state.members.find((x) => x.id === menuMemberId);
  if (!m || !window.confirm(`Remove ${memberName(m)} from this channel?`)) return;
  $("#member-menu").close();
  menuAction((id) => backend.removeMember(id), `${memberName(m)} was removed from the channel.`).then(loadRemoved);
});
$("#menu-close")?.addEventListener("click", () => $("#member-menu").close());

/* ---------- removed people: the host or a co-host can let them back in ---------- */
state.removed = [];
let removedFor = "";
async function loadRemoved() {
  const code = state.current?.code || "";
  if (!state.roomAdmin || state.offlineMode || !backend?.isConnected?.()) { state.removed = []; removedFor = ""; renderRemoved(); return; }
  removedFor = code;
  try { const list = await backend.removedMembers(); if (state.current?.code === code) state.removed = list; } catch { state.removed = []; }
  renderRemoved();
}
function renderRemoved() {
  const n = state.removed.length;
  const show = n > 0 && state.roomAdmin && !state.offlineMode && backend?.isConnected?.();
  for (const id of ["#room-removed"]) {
    const row = $(id);
    if (!row) continue;
    row.hidden = !show;
    row.querySelector(".removed-count").textContent = `${n} ${n === 1 ? "person can't" : "people can't"} join`;
  }
  const list = $("#removed-list");
  if (!list) return;
  const day = (at) => { const d = at ? new Date(at) : null; return d && !isNaN(d) ? `Removed ${d.toLocaleDateString(undefined, { day: "numeric", month: "short" })}` : "Removed"; };
  list.innerHTML = n ? state.removed.map((m) => `<li><span class="ra">${escapeHTML((m.name[0] || "?").toUpperCase())}</span><span><b>${escapeHTML(m.name)}</b><small>${escapeHTML(day(m.at))}</small></span><button type="button" data-let-in="${escapeHTML(m.id)}">LET BACK IN</button></li>`).join("")
    : `<li class="none">Nobody is removed from this channel.</li>`;
}
document.querySelectorAll(".removed-show").forEach((b) => b.addEventListener("click", async () => { await loadRemoved(); $("#removed-dialog").showModal(); }));
$("#removed-list").addEventListener("click", async (event) => {
  const b = event.target.closest("[data-let-in]");
  if (!b) return;
  const m = state.removed.find((x) => x.id === b.dataset.letIn);
  b.disabled = true;
  try {
    await backend.letBackIn(b.dataset.letIn);
    notify(`${m?.name || "They"} can join again with the same code.`);
  } catch (error) { notify(error.message || "Couldn't let them back in."); }
  await loadRemoved();
});

// Direct call: your talk key reaches one member only, until either of you presses END (or one leaves).
function startDirect(id, incoming = false) {
  const m = state.members.find((x) => x.id === id);
  if (!m || m.self) return;
  const fresh = state.directTo !== id;
  if (fresh && state.directTo && !incoming) backend?.sendDirect?.(state.directTo, false).catch?.(() => {});
  state.directTo = id;
  if (fresh) {
    logActivity(incoming ? `${nickFor(id, m.name)} called you directly` : `Direct call with ${nickFor(id, m.name)}`);
    if (incoming) { notify(`${memberName(m)} called you directly. Only they hear you. Press the orange phone in USERS to hang up.`); buzz([40, 60, 40]); }
    else { notify(`Direct call: only ${memberName(m)} hears you. Press the orange phone in USERS to hang up.`); backend?.sendDirect?.(id, true).catch?.(() => {}); }
  }
  render();
}
function touchDirect() { /* calls stay open until END */ }
function endDirect(reason = "", tell = true) {
  if (!state.directTo) return;
  const id = state.directTo;
  const who = nickFor(id);
  state.directTo = null;
  if (tell) backend?.sendDirect?.(id, false).catch?.(() => {});
  logActivity(`Direct call with ${who} ${reason || "ended"}`);
  if (reason.startsWith("ended by")) notify(`${who} ended the direct call.`);
  render();
}
const MIC_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2Z"/></svg>';
// Direct PTT: hold the mic button beside a person to talk only to them; release and you're back on the channel.
let directHold = null;
document.addEventListener("pointerdown", (event) => {
  const key = event.target.closest("[data-dptt]");
  if (!key || event.button !== 0 || directHold || state.mode !== "idle") return;
  event.preventDefault();
  directHold = { id: key.dataset.dptt, pointerId: event.pointerId };
  state.directTo = directHold.id;
  beginTalking();
});
function endDirectHold(event) {
  if (!directHold || (event?.pointerId != null && event.pointerId !== directHold.pointerId)) return;
  directHold = null;
  stopTalking(event);
  state.directTo = null;
  render();
}
window.addEventListener("pointerup", endDirectHold);
window.addEventListener("pointercancel", endDirectHold);
window.addEventListener("blur", () => endDirectHold());
document.addEventListener("contextmenu", (event) => { if (event.target.closest("[data-dptt]")) event.preventDefault(); });

/* ---------- activity: what happened on each channel this session (memory only, never sent) ---------- */
const activity = new Map(); // channel code -> [{ at, text }]
function logActivity(text, code = state.current?.code) {
  if (!code) return;
  const list = activity.get(code) || [];
  list.unshift({ at: Date.now(), text });
  if (list.length > 40) list.length = 40;
  activity.set(code, list);
  renderActivitySoon();
}
let activityQueued = false;
function renderActivitySoon() {
  if (activityQueued) return;
  activityQueued = true;
  setTimeout(() => { activityQueued = false; renderActivity(); }, 0);
}
const clockFormat = new Intl.DateTimeFormat([], { hour: "2-digit", minute: "2-digit" }); // reused: building one per row made each press stutter
function renderActivity() {
  const list = activity.get(state.current?.code) || [];
  const html = list.length
    ? list.slice(0, 30).map((a) => `<li><time>${a.time ||= clockFormat.format(a.at)}</time><span>${escapeHTML(a.text)}</span></li>`).join("")
    : '<li class="empty">Who talks, joins and leaves shows up here.</li>';
  for (const id of ["#activity-list", "#console-activity", "#desk-activity"]) { const el = $(id); if (el && el.lastHtml !== html) { el.lastHtml = html; el.innerHTML = html; } }
}

/* ---------- emergency: hold SOS to alert every channel you are on ---------- */
const sosKey = $("#sos-key");
let sosTimer = null;
function sosCancelHold() {
  if (!sosTimer) return;
  clearTimeout(sosTimer);
  sosTimer = null;
  sosKey.classList.remove("arming");
  notify("Hold SOS for 2 seconds to send an emergency alert.");
}
sosKey?.addEventListener("pointerdown", (event) => {
  event.preventDefault();
  if (!state.power) { notify("Turn the radio on to send an SOS."); return; }
  sosKey.classList.add("arming");
  sosTimer = setTimeout(() => { sosTimer = null; sosKey.classList.remove("arming"); sendEmergency(); }, 2000);
});
for (const type of ["pointerup", "pointerleave", "pointercancel"]) sosKey?.addEventListener(type, sosCancelHold);
sosKey?.addEventListener("contextmenu", (event) => event.preventDefault());
function sosLocation() {
  if (localStorage.getItem("talkwave-sos-location") !== "on" || !navigator.geolocation) return Promise.resolve({});
  return new Promise((resolve) => navigator.geolocation.getCurrentPosition(
    (pos) => resolve({ lat: Math.round(pos.coords.latitude * 1e5) / 1e5, lon: Math.round(pos.coords.longitude * 1e5) / 1e5 }),
    () => resolve({}), { timeout: 4000, maximumAge: 60000, enableHighAccuracy: true }));
}
async function sendEmergency() {
  buzz([300, 100, 300]);
  const where = await sosLocation();
  const targets = [backend, ...[...monitors.values()].map((m) => m.conn)].filter((c) => c?.isConnected?.());
  if (!targets.length) { showBlock("SOS NOT SENT", "NOT CONNECTED"); notify("SOS not sent: you're not connected."); return; }
  const results = await Promise.allSettled(targets.map((c) => c.sendSos(where)));
  const sent = results.filter((r) => r.status === "fulfilled").length;
  dlog(`sos: sent to ${sent} channel(s)${where.lat ? " with location" : ""}`);
  showBlock("SOS SENT", `${sent} ${sent === 1 ? "CHANNEL" : "CHANNELS"}${where.lat ? " · LOCATION" : ""}`);
  notify(`Emergency alert sent to ${sent} ${sent === 1 ? "channel" : "channels"}.`);
}
function sosAlarm() {
  const steps = [];
  for (let i = 0; i < 6; i++) steps.push([960, 0.35, 0.02, "triangle"], [640, 0.35, 0.02, "triangle"]);
  audioContext?.resume?.().catch(() => {});
  audioRoute?.sosLoud?.()?.catch?.(() => {}); // heard even when the phone is turned down; its volume comes back after
  playSteps(steps, 1); // whatever the beep volume and the volume bar
}
let lastSos = null;
function receiveSos(sos, channel) {
  const who = nickFor(sos.senderId, sos.name);
  const where = sos.lat != null ? `https://maps.google.com/?q=${sos.lat},${sos.lon}` : "";
  dlog(`sos: from ${sos.senderId.slice(0, 6)} on ${channel?.code || "?"}`);
  // The same SOS arrives once per channel you share with the sender: show one alert listing them all.
  const repeat = lastSos && lastSos.senderId === sos.senderId && Date.now() - lastSos.at < 15000 && $("#sos-dialog").open;
  if (!repeat) lastSos = { senderId: sos.senderId, at: Date.now(), channels: [], where: "" };
  if (channel?.name && !lastSos.channels.includes(channel.name)) lastSos.channels.push(channel.name);
  lastSos.where ||= where;
  $("#sos-title").textContent = `SOS from ${who}`;
  $("#sos-detail").textContent = `${lastSos.channels.join(", ") || "Channel"} · ${new Date(lastSos.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}${lastSos.where ? "" : " · no location shared"}`;
  const map = $("#sos-map");
  map.hidden = !lastSos.where;
  map.href = lastSos.where || "#";
  if (repeat) return;
  logActivity(`SOS from ${who}`, channel?.code);
  if (!$("#sos-dialog").open) $("#sos-dialog").showModal();
  sosAlarm();
  try { navigator.vibrate?.([600, 200, 600, 200, 600]); } catch { /* not supported */ }
  audioRoute?.sosAlert?.({ title: `SOS from ${who}`, text: `${channel?.name || "Channel"}${where ? " · location shared" : ""}` }).catch?.(() => {});
  // The alert sound can pause voice playback for a moment on Android: start it again right after.
  for (const ms of [800, 3000, 6000]) setTimeout(() => { backend?.resumeAudio?.(); monitors.forEach((m) => m.conn?.resumeAudio?.()); }, ms);
}
$("#sos-dismiss")?.addEventListener("click", () => $("#sos-dialog").close());
$("#sos-location")?.addEventListener("change", (event) => {
  localStorage.setItem("talkwave-sos-location", event.target.checked ? "on" : "off");
  if (event.target.checked) navigator.geolocation?.getCurrentPosition(() => notify("Location will be shared with SOS alerts."), () => { notify("Location isn't available here."); }, { timeout: 8000 });
});
$("#share-location")?.addEventListener("change", (event) => {
  localStorage.setItem("talkwave-share-location", event.target.checked ? "on" : "off");
  syncLocationSharing();
  if ($("#map-dialog")?.open) renderMap();
});
if ($("#share-location")) $("#share-location").checked = shareLocationOn();
for (const id of ["#map-button", "#console-map"]) $(id)?.addEventListener("click", openMap);
$("#map-dialog")?.addEventListener("click", (event) => { if (event.target.id === "map-settings") { $("#map-dialog").close(); $("#settings-key")?.click(); } });
if ($("#sos-location")) $("#sos-location").checked = localStorage.getItem("talkwave-sos-location") === "on";

/* ---------- notification Talk button (Android) ---------- */
window.addEventListener("notiftalk", () => {
  if (state.mode === "idle") beginTalking();
  else stopTalking();
});
// ‹ › on the widget: previous / next channel (not while talking).
for (const [event, delta] of [["widgetprev", -1], ["widgetnext", 1]]) window.addEventListener(event, () => { if (state.setupComplete && state.power && state.mode === "idle") stepChannel(delta); });
/* ---------- Android: call audio only while it is needed ---------- */
// Call audio mode makes the phone act as if on a call (alarms only beep quietly, Android Auto shows "on call").
// The phone side keeps it on screen for Instant talk, and off screen or in the car only while voice flows.
let inCar = false;
let lastCarVoice = "";
window.addEventListener("caron", () => { inCar = true; dlog("Android Auto connected"); if (state.mode === "idle") releaseMicLater(); });
window.addEventListener("caroff", () => { inCar = false; dlog("Android Auto disconnected"); warmMic("left the car"); });
function syncCarVoice() {
  const talking = state.mode !== "idle";
  const on = talking || state.talkers.size > 0;
  const now = `${on}/${talking}`;
  if (now === lastCarVoice) return;
  lastCarVoice = now;
  // One message on each change, answered at once; nothing on the voice path waits for it.
  audioRoute?.voiceActive?.({ on, talking }).catch?.(() => {});
}
let lastNotifTalk = null;
function syncNotificationTalk() {
  const on = state.mode === "talking";
  if (on === lastNotifTalk) return;
  lastNotifTalk = on;
  audioRoute?.setTalking?.({ on }).catch?.(() => {});
}

/* ---------- blocked reasons, vibration, speech ---------- */
// Why the talk key did nothing, shown on the radio display for a few seconds. Tapping the display runs the fix.
function showBlock(main, sub, fix = null) {
  state.block = { main, sub, fix, until: Date.now() + 4000 };
  dlog(`blocked: ${main}`);
  render();
  clearTimeout(showBlock.timer);
  showBlock.timer = setTimeout(() => { state.block = null; render(); }, 4100);
}
document.querySelector(".lcd")?.addEventListener("click", () => {
  const fix = state.block && Date.now() < state.block.until ? state.block.fix : null;
  if (!fix) return;
  state.block = null;
  render();
  fix();
});
function vibrateOn() { return localStorage.getItem("talkwave-vibrate") !== "off"; }
function buzz(pattern) {
  if (!vibrateOn() || !navigator.userActivation?.hasBeenActive) return;
  try { navigator.vibrate?.(pattern); } catch { /* not supported */ }
}

/* ---------- display and accessibility ---------- */
function applyDisplayPrefs() {
  const root = document.documentElement;
  root.classList.toggle("large-text", localStorage.getItem("talkwave-large-text") === "on");
  root.classList.toggle("high-contrast", localStorage.getItem("talkwave-contrast") === "on");
  $("#large-text").checked = root.classList.contains("large-text");
  $("#high-contrast").checked = root.classList.contains("high-contrast");
  $("#vibrate-on").checked = vibrateOn();
  $("#bt-beeps").checked = btBeepsOn();
  $("#instant-talk").checked = instantTalkOn();
  $("#direct-buttons").checked = directButtonsOn();
  root.classList.toggle("no-direct-ptt", !directButtonsOn());
}
// Settings: show or hide the hold-to-talk direct buttons in USERS (on by default).
function directButtonsOn() { return localStorage.getItem("talkwave-direct-buttons") !== "off"; }
for (const [id, key] of [["#large-text", "talkwave-large-text"], ["#high-contrast", "talkwave-contrast"], ["#vibrate-on", "talkwave-vibrate"], ["#bt-beeps", "talkwave-bt-beeps"], ["#instant-talk", "talkwave-instant-talk"], ["#direct-buttons", "talkwave-direct-buttons"]]) {
  $(id).addEventListener("change", (event) => {
    localStorage.setItem(key, event.target.checked ? "on" : "off");
    applyDisplayPrefs();
    if (id === "#vibrate-on" && event.target.checked) buzz(40);
    if (id === "#instant-talk") { if (instantTalkOn()) warmMic("switched on"); else if (state.mode === "idle") releaseMicLater(); }
    if (id === "#direct-buttons") render();
  });
}
applyDisplayPrefs();

/* ---------- volume bar under the display: one volume for all app audio, 0–10 ---------- */
// Android: the bar is the phone's own volume (loudspeaker or headset), both ways. Elsewhere a page can't set the
// device volume, so the bar scales everything the app plays. The SOS alarm is not scaled.
var volRange = document.getElementById("vol-range"); // var: render() may run before this line
var phoneLevel; // Android: the phone's volume, 0–10
var phoneSet = null; // what the bar last asked for and the phone's step for it
var phoneTouched = 0;
function appVolume() {
  const v = Number(localStorage.getItem("talkwave-volume") ?? 10);
  return Number.isFinite(v) ? Math.max(0, Math.min(10, Math.round(v))) : 10;
}
function volLevel() { return audioRoute?.phoneVolume ? phoneLevel ?? 10 : appVolume(); }
function masterVolume() { return audioRoute?.phoneVolume ? 1 : appVolume() / 10; }
function applyVolumes() {
  backend?.setVolume?.(masterVolume());
  monitors.forEach((entry) => entry.conn.setVolume?.(masterVolume()));
}
// Nearby voice is call audio, which phones never turn down to nothing: at 0 it is muted instead.
function applyNearbyMute() { offlineRadio?.setMuted?.({ on: speakerMuted() || (state.offlineMode && volLevel() === 0) })?.catch?.(() => {}); }
function renderVolBar() {
  if (!volRange) return;
  const level = volLevel();
  if (document.activeElement !== volRange || Number(volRange.value) !== level) volRange.value = level;
  volRange.style.setProperty("--v", level / 10);
  volRange.setAttribute("aria-valuetext", level ? `Volume ${level} of 10` : "Muted");
  const spk = document.getElementById("vol-spk");
  if (spk) {
    spk.dataset.level = level ? (level <= 3 ? 1 : level <= 7 ? 2 : 3) : 0;
    if (spk.dataset.last && spk.dataset.last !== String(level)) {
      spk.classList.remove("up", "down");
      void spk.getBoundingClientRect(); // restart the pulse
      spk.classList.add(level > Number(spk.dataset.last) ? "up" : "down");
    }
    spk.dataset.last = level;
  }
  const read = document.getElementById("vol-read");
  read.textContent = level ? String(level) : "MUTE";
  read.classList.toggle("muted", !level);
}
function showPhoneVolume({ level, index, stream } = {}) {
  if (!Number.isFinite(level)) return;
  // The phone's steps are not tenths: keep showing the step the bar asked for while the phone is still on it.
  phoneLevel = phoneSet && phoneSet.index === index && phoneSet.stream === stream ? phoneSet.level : level > 0 ? Math.max(1, Math.round(level * 10)) : 0;
  renderVolBar();
  applyNearbyMute();
}
function readPhoneVolume() { audioRoute?.phoneVolume?.({})?.then?.(showPhoneVolume)?.catch?.(() => {}); }
if (volRange) {
  volRange.addEventListener("input", () => {
    const level = Number(volRange.value);
    if (audioRoute?.phoneVolume) {
      phoneLevel = level;
      phoneTouched = Date.now();
      audioRoute.phoneVolume({ level: level / 10 }).then((r) => { if (level === phoneLevel) phoneSet = { level, index: r.index, stream: r.stream }; }).catch(() => {});
      setTimeout(() => { if (Date.now() - phoneTouched >= 500) readPhoneVolume(); }, 550); // what the phone really did
    } else {
      localStorage.setItem("talkwave-volume", String(level));
      applyVolumes();
      // iPad/iPhone: a web page can't change voice loudness there; say so once.
      if (appleTouch && !localStorage.getItem("talkwave-apple-vol-tip")) {
        localStorage.setItem("talkwave-apple-vol-tip", "1");
        notify("Voice volume: use the device's volume buttons. This bar sets beeps; fully left mutes voice too.");
      }
    }
    buzz(8);
    renderVolBar();
    applyNearbyMute();
  });
  volRange.addEventListener("keydown", (event) => event.stopPropagation()); // arrows move the bar, not channels
}
// Android: the volume changed with the phone's keys, or the sound moved to a headset.
window.addEventListener("phonevolume", (event) => { if (Date.now() - phoneTouched >= 500) showPhoneVolume(event.detail?.level === undefined ? event : event.detail); });
document.addEventListener("visibilitychange", () => { if (!document.hidden) readPhoneVolume(); });
readPhoneVolume();
// Up to 2.0.7 the bar was saved per channel. Those levels no longer apply.
if (state.channels.some((c) => c.volume !== undefined)) {
  if (!audioRoute && localStorage.getItem("talkwave-volume") === null) {
    const last = state.channels.find((c) => c.code === localStorage.getItem("talkwave-last-channel")) || state.channels[0];
    if (Number.isFinite(last?.volume)) localStorage.setItem("talkwave-volume", String(Math.round(last.volume / 10)));
  }
  state.channels.forEach((c) => { delete c.volume; });
  localStorage.setItem("talkwave-channels", JSON.stringify(state.channels));
}
applyVolumes();

/* ---------- Android Back key ---------- */
// Closes the open panel. Answers false when there is nothing to close: the app then goes to the background, radio on.
window.talkwaveBack = () => {
  const open = [...document.querySelectorAll("dialog[open]")];
  const top = open.find((d) => d.contains(document.activeElement)) || open[open.length - 1];
  if (!top) return false;
  if (top.dispatchEvent(new Event("cancel", { cancelable: true }))) top.close();
  return !top.open; // sign-in and first set-up stay open
};

/* ---------- first-run walkthrough ---------- */
const TOUR = [
  { title: "Hold to talk", text: "Press and hold the orange key (or Space on a keyboard) to talk. Let go to listen. When someone else talks, the key turns grey: wait for them to finish.", art: "HOLD TO TALK" },
  { title: "Your channels", text: "CHNL opens your channels. Create one, or join with a code a friend shares. ◀ CH and CH ▶ switch between them. INVITE shows a QR code others can scan.", art: "CHNL · INVITE" },
  { title: "Listen to more than one", text: "In CHNL, tap LISTEN on other channels to hear them too. You talk only on the selected channel. USERS shows who is talking, who is only listening, and lets you set nicknames.", art: "TALK · LISTEN" },
];
let tourIndex = 0;
function showTourStep() {
  const step = TOUR[tourIndex];
  $("#tour-step").textContent = `Step ${tourIndex + 1} of ${TOUR.length}`;
  $("#tour-title").textContent = step.title;
  $("#tour-text").textContent = step.text;
  $("#tour-art").textContent = step.art;
  $("#tour-next").textContent = tourIndex === TOUR.length - 1 ? "Start" : "Next";
  $("#tour-skip").hidden = tourIndex === TOUR.length - 1;
  $("#tour-never-row").hidden = tourIndex !== 0;
  [...$("#tour-dots").children].forEach((dot, i) => dot.classList.toggle("on", i === tourIndex));
}
function openTour() {
  tourIndex = 0;
  $("#tour-never").checked = false;
  showTourStep();
  if (!$("#tour-dialog").open) $("#tour-dialog").showModal();
}
// Finishing the tour, or skipping with "Don't show this next time" ticked, hides it for good.
function closeTour(finished) {
  if (finished || $("#tour-never").checked) localStorage.setItem("talkwave-tour-done", "1");
  $("#tour-dialog").close();
}
$("#tour-next").addEventListener("click", () => { if (tourIndex >= TOUR.length - 1) closeTour(true); else { tourIndex++; showTourStep(); } });
$("#tour-skip").addEventListener("click", () => closeTour(false));
$("#tour-dialog").addEventListener("cancel", () => { if ($("#tour-never").checked) localStorage.setItem("talkwave-tour-done", "1"); });
$("#show-guide").addEventListener("click", () => { $("#settings-dialog").close(); $("#guide-dialog").showModal(); });
$("#guide-dialog").addEventListener("close", () => $("#settings-dialog").showModal());
$("#show-tour").addEventListener("click", () => { $("#settings-dialog").close(); openTour(); });

/* ---------- start ---------- */
function startApp() {
  state.setupComplete = true;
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
  if (!localStorage.getItem("talkwave-tour-done")) setTimeout(openTour, 600);
  audioRoute?.takeWidgetPowerOn?.().then((r) => { if (r?.on) widgetPowerOn(); }).catch?.(() => {});
  takeJoinLink();
  if (state.power) { keepAlive(true); warmMic("app start"); }
  else {
    document.documentElement.classList.add("powered-off");
    setPower(false);
  }
}

// Android: an invite link opened the app (join/?join=CODE&name=NAME). Taken at start (it waits through sign-in)
// and whenever the running app is opened with one.
function takeJoinLink() {
  if (!state.setupComplete) return;
  audioRoute?.takeJoinLink?.().then((r) => {
    if (!r?.url) return;
    let code = "", name = "";
    try { const url = new URL(r.url); code = cleanCode(url.searchParams.get("join")); name = url.searchParams.get("name") || ""; } catch { return; }
    if (code.replace(/-/g, "").length < 6) return;
    document.querySelectorAll("dialog[open]").forEach((d) => d.close());
    addChannel(name, code);
    saveChannels();
    notify(`Joined ${state.current.name}.`);
  }).catch?.(() => {});
}
window.addEventListener("talkwavejoin", takeJoinLink);

/* ---------- channel backup file ---------- */
// The Android app keeps Documents/Talkwave/talkwave-backup.json up to date with the name and channels,
// so a fresh install can restore them with "Restore from backup file".
const backupFile = window.Capacitor?.isNativePlatform?.() ? window.Capacitor?.Plugins?.BackupFile : null;
let backupTimer = null;
function backupData() {
  return {
    app: "talkwave-ptt", version: 1, savedAt: new Date().toISOString(),
    name: state.name, channels: state.channels,
    lastChannel: localStorage.getItem("talkwave-last-channel") || state.current?.code || null,
    beeps: state.beeps,
    beepVolume: Math.round(beepSetting() * 100),
  };
}
function scheduleBackup() {
  if (!backupFile || !state.setupComplete) return;
  clearTimeout(backupTimer);
  backupTimer = setTimeout(() => writeBackup().catch(() => {}), 500);
}
async function writeBackup() {
  const { path } = await backupFile.save({ data: JSON.stringify(backupData(), null, 2) });
  return path;
}
async function exportBackup() {
  try {
    if (backupFile?.saveAs) {
      // Android's save screen: pick Documents/Talkwave and replace talkwave-backup.json.
      try { const { path } = await backupFile.saveAs({ data: JSON.stringify(backupData(), null, 2) }); notify(`Backup saved: ${path}`); }
      catch (error) { if (!/cancel/i.test(error?.message || "")) throw error; }
      return;
    }
    if (backupFile) { const path = await writeBackup(); notify(`Saved to ${path}`); return; }
    const url = URL.createObjectURL(new Blob([JSON.stringify(backupData(), null, 2)], { type: "application/json" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: "talkwave-backup.json" });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) { notify(error.message || "Couldn't save the backup file."); }
}
function restoreBackup(file) {
  return file.text().then((text) => {
    const data = JSON.parse(text);
    if (data?.app !== "talkwave-ptt" || !Array.isArray(data.channels)) throw new Error("That isn't a Talkwave backup file.");
    const incoming = data.channels
      .map((c) => withKey({ name: String(c?.name || "Channel").slice(0, 40), code: cleanCode(c?.code), key: typeof c?.key === "string" ? c.key : undefined, ...(typeof c?.myName === "string" && c.myName.trim() ? { myName: c.myName.trim().slice(0, 32) } : {}) }))
      .filter((c) => c.code.replace(/-/g, "").length >= 6);
    // A restored key replaces this install's key so the server recognises the old membership.
    for (const c of incoming) { const local = state.channels.find((x) => x.code === c.code); if (local) { local.key = c.key; if (c.myName) local.myName = c.myName; } }
    const known = new Set(state.channels.map((c) => c.code));
    const added = incoming.filter((c) => !known.has(c.code));
    state.channels = [...state.channels.filter((c) => !(c.name === "My channel" && state.channels.length === 1 && added.length)), ...added];
    if (!state.channels.length) state.channels = incoming;
    localStorage.setItem("talkwave-channels", JSON.stringify(state.channels));
    if (data.name) {
      state.name = String(data.name).trim().slice(0, 32) || state.name;
      window.TALKWAVE_DISPLAY_NAME = state.name;
      localStorage.setItem("talkwave-display-name", state.name);
      nameSetupInput.value = state.name;
    }
    if (data.lastChannel && state.channels.some((c) => c.code === data.lastChannel)) localStorage.setItem("talkwave-last-channel", data.lastChannel);
    if (typeof data.beeps === "boolean") { if (state.setupComplete) setBeeps(data.beeps); else { state.beeps = data.beeps; localStorage.setItem("talkwave-beeps", data.beeps ? "on" : "off"); } }
    if (Number.isFinite(data.beepVolume)) {
      localStorage.setItem("talkwave-beep-volume", String(Math.max(0, Math.min(100, Math.round(data.beepVolume)))));
      $("#beep-volume").value = localStorage.getItem("talkwave-beep-volume");
      $("#beep-volume-value").textContent = `${$("#beep-volume").value}%`;
    }
    return added.length;
  });
}
const backupInput = Object.assign(document.createElement("input"), { type: "file", accept: "application/json,.json,text/plain" });
backupInput.hidden = true;
document.body.append(backupInput);
backupInput.addEventListener("change", async () => {
  const file = backupInput.files?.[0];
  backupInput.value = "";
  if (!file) return;
  try {
    const added = await restoreBackup(file);
    if (state.setupComplete) {
      const last = localStorage.getItem("talkwave-last-channel");
      state.current = null;
      selectChannel((state.channels.find((c) => c.code === last) || state.channels[0]).code);
      saveChannels();
      render();
    } else if (localStorage.getItem("talkwave-display-name")) $("#name-setup-form").requestSubmit();
    notify(`Restored ${added} channel${added === 1 ? "" : "s"} from backup.`);
  } catch (error) { notify(error.message || "Couldn't read that backup file."); }
});
$("#backup-export").addEventListener("click", exportBackup);
$("#backup-import").addEventListener("click", () => backupInput.click());
$("#setup-restore").addEventListener("click", () => backupInput.click());

// Asked once: the name is remembered (and kept in the backup file) after that.
const nameSetupDialog = $("#name-setup-dialog");
const nameSetupInput = $("#setup-name");
nameSetupInput.value = String(localStorage.getItem("talkwave-display-name") || config.displayName || "").slice(0, 32);
nameSetupInput.addEventListener("input", () => nameSetupInput.setCustomValidity(""));
nameSetupDialog.addEventListener("cancel", (event) => event.preventDefault());
$("#name-setup-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const name = nameSetupInput.value.trim().slice(0, 32);
  if (!name) {
    nameSetupInput.setCustomValidity("Enter a name to set up your radio.");
    nameSetupInput.reportValidity();
    return;
  }
  state.name = name;
  window.TALKWAVE_DISPLAY_NAME = name;
  localStorage.setItem("talkwave-display-name", name);
  state.setupComplete = true;
  nameSetupDialog.close();
  startApp();
  backend?.auth?.user?.().then(startChannelSync).catch(() => {});
});
function updateAccountControls(user) {
  $("#account-email").textContent = user?.email ? `Signed in as ${user.email}` : "Not signed in";
  $("#settings-account-email").textContent = $("#account-email").textContent;
  $("#account-display-name").textContent = state.name || "Guest";
  $("#account-signin").hidden = Boolean(user);
  $("#sign-out").hidden = !user;
  $("#delete-account").hidden = !user;
}
function continueAfterLogin(user, { googleSignIn = false } = {}) {
  updateAccountControls(user);
  const savedName = localStorage.getItem("talkwave-display-name");
  const googleName = !isNativeApp && user?.provider === "google" ? String(user.name || "").trim().replace(/\s+/g, " ").slice(0, 32) : "";
  const syncGoogleName = Boolean(googleName && (googleSignIn || !savedName || savedName.trim().toLowerCase() === "guest"));
  if (syncGoogleName) {
    nameSetupInput.value = googleName;
    if (!savedName) {
      nameSetupDialog.showModal();
      window.setTimeout(() => { nameSetupInput.focus(); nameSetupInput.select(); }, 100);
      return;
    }
    state.name = googleName;
    window.TALKWAVE_DISPLAY_NAME = googleName;
    localStorage.setItem("talkwave-display-name", googleName);
  }
  const blank = !nameSetupInput.value.trim() || nameSetupInput.value === "Guest";
  if (!savedName && user?.name && blank) nameSetupInput.value = String(user.name).slice(0, 32);
  if (localStorage.getItem("talkwave-display-name")) {
    window.TALKWAVE_DISPLAY_NAME = state.name;
    if (!state.setupComplete) startApp();
    startChannelSync(user);
  } else {
    nameSetupDialog.showModal();
    window.setTimeout(() => { nameSetupInput.focus(); nameSetupInput.select(); }, 100);
  }
}

/* ---------- sign-in (required): Google or email, like MySplitIt ---------- */
const loginDialog = $("#login-dialog");
const loginStatus = $("#login-status");
const isNativeApp = Boolean(window.Capacitor?.isNativePlatform?.());
// The Mac app is this same page in a Mac window; Google sign-in opens in the system's sign-in sheet (Google blocks embedded pages).
const macShell = window.TALKWAVE_MAC ? window.webkit?.messageHandlers?.talkwave : null;
let creatingAccount = false;
loginDialog.addEventListener("cancel", (event) => event.preventDefault());
function loginPanel(name) {
  $("#login-choices").hidden = name !== "choices";
  $("#email-panel").hidden = name !== "email";
  $("#confirm-panel").hidden = name !== "confirm";
}
// Talkwave is invite only: the server refuses new accounts, so say so plainly instead of the raw error.
const INVITE_ONLY = "Talkwave is invite only. For an account, email the admin at kssp.apps@gmail.com.";
function setLoginMessage(message = "", ok = false) {
  if (/signups? (are )?not allowed|signups? (is |are )?disabled/i.test(String(message))) { message = INVITE_ONLY; ok = false; }
  loginStatus.textContent = message;
  loginStatus.classList.toggle("ok", ok);
}
async function signedInFromLogin(user) {
  if (!user?.id) {
    setLoginMessage("Sign-in didn't return an account session. If this is a new email account, confirm your email and try again.");
    if (!loginDialog.open) loginDialog.showModal();
    return;
  }
  setLoginMessage("Signed in. Opening your radio…", true);
  try {
    // Confirm Supabase persisted the session before dismissing sign-in. This avoids
    // appearing to accept Google/email auth while boot still sees a signed-out user.
    const sessionUser = await backend.auth.user();
    if (!sessionUser?.id) throw new Error("Your account signed in, but Talkwave couldn't restore the session. Check your connection and try again.");
    if (loginDialog.open) loginDialog.close();
    setLoginMessage("");
    continueAfterLogin(sessionUser, { googleSignIn: user.provider === "google" || sessionUser.provider === "google" });
  } catch (error) {
    setLoginMessage(error?.message || "Your sign-in worked, but Talkwave couldn't finish opening. Check your connection and try again.");
  }
}
function showLogin(message = "") {
  backend?.auth?.warmUp?.();
  if (!backend?.configured?.()) { notify("Sign-in is unavailable until the Talkwave server is configured."); return; }
  updateAccountControls(null);
  setLoginMessage(message);
  loginPanel("choices");
  if (!loginDialog.open) loginDialog.showModal();
  if (!isNativeApp && !macShell) {
    // Web: Google's own button opens its account popup.
    const holder = $("#google-web-button");
    $("#google-signin").hidden = true;
    holder.hidden = false;
    backend.auth.renderGoogleButton(holder, signedInFromLogin, (m) => setLoginMessage(m)).catch(() => {
      holder.hidden = true; $("#google-signin").hidden = false;
    });
  }
}
// Android app: the phone's own Google account sheet (no browser).
window.addEventListener("talkwave-google-account", () => setLoginMessage("Signing in…", true));
// Native Google sign-in steps go to the diagnostics log.
window.Capacitor?.Plugins?.GoogleSignIn?.addListener?.("googleSignInStep", ({ step }) => dlog(`google: ${step}`));
let googleWaiting = false;
let googleRetry = false; // the account sheet failed once: use Google's other sign-in screen next time
let googleGiveUp = null;
// If the account sheet closed but Android never reported back, recover 20 s after the app is on screen again.
document.addEventListener("visibilitychange", () => {
  if (document.hidden || !googleWaiting) return;
  dlog("google: back in app, waiting for result");
  clearTimeout(googleGiveUp?.timer);
  googleGiveUp?.arm(20000);
});
$("#google-signin").addEventListener("click", async () => {
  if (macShell) {
    setLoginMessage("Opening Google…", true);
    try { macShell.postMessage({ type: "auth", url: await backend.auth.googleBrowserUrl("talkwave-ptt://auth-callback") }); }
    catch (error) { setLoginMessage(error.message || "Google sign-in failed. Try again."); }
    return;
  }
  $("#google-signin").disabled = true;
  setLoginMessage("Opening Google…", true);
  dlog("google: tapped");
  googleWaiting = true;
  // Never leave the button stuck if Google doesn't answer.
  const giveUp = new Promise((_, reject) => {
    googleGiveUp = {
      arm(ms) {
        this.timer = setTimeout(() => {
          dlog("google: no answer, giving up");
          window.Capacitor?.Plugins?.GoogleSignIn?.cancel?.().catch?.(() => {});
          reject(new Error("Google didn't finish signing in. Tap Continue with Google again, or continue with email."));
        }, ms);
      },
    };
    googleGiveUp.arm(25000);
  });
  try { await signedInFromLogin(await Promise.race([backend.auth.signInWithGoogleNative({ full: googleRetry }).then((u) => { dlog("google: signed in"); return u; }), giveUp])); }
  catch (error) {
    dlog(`google: failed ${error?.code || ""} ${String(error?.message || "").slice(0, 80)}`);
    googleRetry = !googleRetry;
    $("#google-browser").hidden = !isNativeApp; // always offer the way that doesn't need the sheet
    if (error?.code !== "CANCELLED" && error?.message !== "cancelled") setLoginMessage(error.message || "Google sign-in failed. Try again."); else setLoginMessage(isNativeApp ? "Google sign-in was closed. Try again, or use Google in browser." : "");
  }
  finally { googleWaiting = false; clearTimeout(googleGiveUp?.timer); $("#google-signin").disabled = false; }
});
$("#google-browser").addEventListener("click", async () => {
  window.Capacitor?.Plugins?.GoogleSignIn?.cancel?.().catch?.(() => {});
  dlog("google: browser");
  setLoginMessage("Opening your browser…", true);
  try { window.open(await backend.auth.googleBrowserUrl(), "_blank"); }
  catch (error) { setLoginMessage(error.message || "Couldn't open the browser."); }
});
window.addEventListener("authcancel", () => setLoginMessage(""));
// The browser returns here: app.talkwave.walkie://auth-callback?code=…
window.addEventListener("authcallback", async (event) => {
  if (state.setupComplete || !event.url) return;
  dlog("google: back from browser");
  setLoginMessage("Signing in…", true);
  try { await signedInFromLogin(await backend.auth.finishBrowserSignIn(event.url)); }
  catch (error) { dlog(`google: browser failed ${String(error?.message || "").slice(0, 80)}`); setLoginMessage(error.message || "Google sign-in failed. Try again."); }
});
function setEmailMode(create) {
  creatingAccount = create;
  $("#mode-signin").setAttribute("aria-selected", String(!create));
  $("#mode-create").setAttribute("aria-selected", String(create));
  $("#password-label").textContent = create ? "Choose a password" : "Password";
  $("#login-password").autocomplete = create ? "new-password" : "current-password";
  $("#password-hint").hidden = !create;
  $("#create-note").hidden = !create;
  $("#forgot-password").hidden = create;
  $("#email-submit").textContent = create ? "Create account" : "Sign in";
  setLoginMessage("");
}
$("#email-choice").addEventListener("click", () => { loginPanel("email"); setEmailMode(false); $("#login-email").focus(); });
$("#other-ways").addEventListener("click", () => { setLoginMessage(""); loginPanel("choices"); });
$("#mode-signin").addEventListener("click", () => setEmailMode(false));
$("#mode-create").addEventListener("click", () => setEmailMode(true));
const loginEmail = () => $("#login-email").value.trim().toLowerCase();
const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
$("#login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const email = loginEmail();
  const password = $("#login-password").value;
  if (!validEmail(email)) { setLoginMessage("Enter a valid email address."); return; }
  if (creatingAccount ? password.length < 8 : !password) { setLoginMessage(creatingAccount ? "Choose a password of at least 8 characters." : "Enter your password."); return; }
  $("#email-submit").disabled = true;
  try {
    if (creatingAccount) {
      const user = await backend.auth.createEmailAccount(email, password);
      if (user) { await signedInFromLogin(user); return; }
      $("#confirm-text").textContent = `We emailed a link to ${email}. Tap it to confirm your address, then come back and sign in.`;
      loginPanel("confirm");
      setLoginMessage("");
    } else {
      await signedInFromLogin(await backend.auth.signInWithEmail(email, password));
    }
  } catch (error) { setLoginMessage(error.message); }
  finally { $("#email-submit").disabled = false; }
});
$("#confirm-done").addEventListener("click", () => { loginPanel("email"); setEmailMode(false); $("#login-password").focus(); });
$("#resend-confirm").addEventListener("click", async () => {
  try { await backend.auth.resendConfirmation(loginEmail()); setLoginMessage("Sent again. Check your spam folder too.", true); }
  catch (error) { setLoginMessage(error.message); }
});
$("#forgot-password").addEventListener("click", async () => {
  const email = loginEmail();
  if (!validEmail(email)) { setLoginMessage("Type your email above, then tap Forgot password."); return; }
  try {
    await backend.auth.resetPassword(email);
    setLoginMessage(`If ${email} has a Talkwave account, we've emailed it a link to set a new password. Check your spam folder too.`, true);
  } catch (error) { setLoginMessage(error.message); }
});
// The password-reset link opens the website signed in for recovery: ask for the new password.
backend?.auth?.onChange?.(async (user, event) => {
  if (event !== "PASSWORD_RECOVERY") return;
  const next = window.prompt("Choose a new Talkwave password (at least 8 characters):");
  if (!next || next.length < 8) { notify("Password not changed."); return; }
  try { await backend.auth.setNewPassword(next); notify("Password changed. You're signed in."); }
  catch (error) { notify(error.message); }
});
// Signed out: the Android radio service and call mode must not outlive the session.
async function stopRadioService() { releaseMic("signed out"); try { await audioRoute?.keepAlive?.({ on: false }); } catch { /* not running */ } }
$("#sign-out").addEventListener("click", async () => {
  if (!window.confirm("Sign out of Talkwave on this device?")) return;
  await backend.auth.signOut().catch(() => {});
  await stopRadioService();
  location.reload();
});
$("#delete-account").addEventListener("click", async () => {
  if (!window.confirm("Delete your Talkwave account? This removes your sign-in and channel memberships from the server and can't be undone.")) return;
  try {
    await backend.auth.deleteAccount();
    notify("Your account was deleted.");
    await stopRadioService();
    setTimeout(() => location.reload(), 1200);
  } catch (error) { notify(error.message || "Couldn't delete the account. Try again."); }
});

(async function boot() {
  if (!backend?.configured?.()) { continueAfterLogin(null); return; }
  if (/[?&](code|error)=/.test(location.search)) {
    // Web: Supabase finishes the Google redirect itself; tidy the address bar afterwards.
    await backend.auth.user().catch(() => null);
    history.replaceState(null, "", location.pathname);
  }
  let user = null;
  try { user = await backend.auth.user(); }
  catch {
    // Offline with a remembered name: let the radio open (nearby mode still works).
    if (localStorage.getItem("talkwave-display-name") && localStorage.getItem("talkwave-auth")) { continueAfterLogin(null); return; }
  }
  if (user) continueAfterLogin(user);
  else showLogin();
})();

/* ---------- beep volume (Settings → Audio) ---------- */
{
  const slider = $("#beep-volume"), label = $("#beep-volume-value");
  const show = () => { slider.value = String(Math.round(beepSetting() * 100)); label.textContent = `${slider.value}%`; };
  show();
  slider.addEventListener("input", () => { label.textContent = `${slider.value}%`; });
  slider.addEventListener("change", () => { localStorage.setItem("talkwave-beep-volume", slider.value); show(); beep("start", true); });
}

/* ---------- speaker on / mute (all platforms) ---------- */
// Voice always plays out loud: on a connected headset, otherwise on the loudspeaker (the Android app never uses
// the earpiece). The SPKR key: see speakerKey below.
const BT_ICON = '<svg class="route-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10-5 5V2l5 5L7 17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const HEADSET_ICON = '<svg class="route-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 15v-3a8 8 0 0 1 16 0v3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><rect x="3" y="14" width="4.5" height="7" rx="1.5" fill="currentColor"/><rect x="16.5" y="14" width="4.5" height="7" rx="1.5" fill="currentColor"/></svg>';
function speakerKeyState() { return speakerMuted() ? "mute" : onHeadset() ? "hdst" : "spkr"; }
function showSpeaker() {
  const now = speakerKeyState();
  const tag = $("#route-tag");
  if (now === "hdst") { tag.innerHTML = onWired() ? HEADSET_ICON : BT_ICON; tag.setAttribute("aria-label", onWired() ? "Headset" : "Bluetooth"); }
  else { tag.textContent = now === "mute" ? "MUTE" : "SPKR"; tag.removeAttribute("aria-label"); }
  const key = $("#speaker-toggle");
  key.setAttribute("aria-checked", String(now !== "mute"));
  const next = now === "hdst" ? (wiredToo && !onWired() ? "Play in the wired headset" : "Play on the loudspeaker") : now === "spkr" ? (headsetIn() ? "Play in the headset" : "Mute channel voice") : "Unmute channel voice";
  key.setAttribute("aria-label", now === "hdst" ? `${onWired() ? "Headset" : "Bluetooth"}: ${next.toLowerCase()}` : next);
  if (now === "hdst") key.innerHTML = onWired() ? HEADSET_ICON : BT_ICON; // symbol only; the label names it
  else key.textContent = now === "spkr" ? "SPKR" : "MUTE";
}
function setVoiceOut(out) {
  localStorage.setItem("talkwave-voice-out", out);
  audioRoute?.setVoiceOut?.({ out })?.catch?.(() => {});
  showVoiceOut();
}
// Settings → Audio: the same choice as the SPKR key (Android app only: the web can't pick the output).
function showVoiceOut() {
  document.querySelectorAll("#voice-out-row [data-out]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.out === (voiceOut() === "speaker" ? "speaker" : "headset"))));
}
if (audioRoute) {
  $("#bt-beeps-row").hidden = false;
  $("#bt-beeps-note").hidden = false;
  $("#voice-out-row").hidden = false;
  $("#voice-out-note").hidden = false;
  document.querySelectorAll("#voice-out-row [data-out]").forEach((b) => b.addEventListener("click", () => {
    if (b.dataset.out === (voiceOut() === "speaker" ? "speaker" : "headset")) return;
    setVoiceOut(b.dataset.out);
    applySpeaker();
    ensureVoiceRoute();
    beep("key");
  }));
  showVoiceOut();
}
function applySpeaker() {
  backend?.setOutputMuted?.(speakerMuted());
  applyNearbyMute(); // nearby mode plays outside the web view
  applyMonitorAudio();
  showSpeaker();
  syncWidget();
}
applySpeaker();
// Tap: with a headset in, BT (or HDST) ↔ SPKR; without one, SPKR ↔ MUTE. Long press: mute or unmute.
function speakerKey(action) {
  const now = speakerKeyState();
  if (action === "mute") localStorage.setItem("talkwave-speaker", now === "mute" ? "on" : "off");
  else if (now === "mute") localStorage.setItem("talkwave-speaker", "on");
  // With a headset in, a tap steps BT → wired headset (if both are in) → SPKR → back to the first.
  else if (headsetIn()) setVoiceOut(now === "spkr" ? "headset" : wiredToo && !onWired() ? "wired" : "speaker");
  else localStorage.setItem("talkwave-speaker", "off");
  applySpeaker();
  backend?.resumeAudio?.();
  ensureVoiceRoute();
  beep("key");
  const after = speakerKeyState();
  notify(after === "hdst" ? (onWired() ? "Playing in the headset." : "Playing on Bluetooth.") : after === "spkr" ? (headsetIn() ? "Playing on the loudspeaker, headset stays connected." : "Speaker on.") : "Channel voice muted. Tap or long-press MUTE to hear it again.");
}
{
  const key = $("#speaker-toggle");
  let timer = null, longDone = false;
  key.addEventListener("pointerdown", () => { longDone = false; clearTimeout(timer); timer = setTimeout(() => { longDone = true; buzz(30); speakerKey("mute"); }, 600); });
  ["pointerup", "pointerleave", "pointercancel"].forEach((e) => key.addEventListener(e, () => clearTimeout(timer)));
  key.addEventListener("contextmenu", (e) => e.preventDefault());
  key.addEventListener("click", () => { if (longDone) { longDone = false; return; } speakerKey("tap"); });
}
// Android: the web view moves call audio whenever the mic opens or closes. Ask the app to check that voice
// is still on the loudspeaker (or headset). Answers at once; nothing on the talk path waits for it.
function ensureVoiceRoute() { if (state.power) audioRoute?.ensureRoute?.().catch?.(() => {}); }
audioRoute?.setVoiceOut?.({ out: voiceOut() })?.catch?.(() => {}); // the app's own choice, before the first route check
audioRoute?.getRoute?.().then(({ route }) => { voiceRoute = takeRoute(route); showSpeaker(); }).catch?.(() => {});
// Back on screen (for example opened from the widget): make sure channel voice is playing, and out loud.
document.addEventListener("visibilitychange", () => {
  if (document.hidden || !state.power || !state.setupComplete) return;
  audioAwake(true);
  backend?.resumeAudio?.();
  ensureVoiceRoute();
});
if (audioRoute?.widgetOpacity) {
  const slider = $("#widget-opacity"), label = $("#widget-opacity-value");
  const show = (value) => { slider.value = value; label.textContent = `${value}%`; };
  audioRoute.widgetOpacity({}).then(({ value }) => { show(value); $("#widget-settings").hidden = false; }).catch(() => {});
  slider.addEventListener("input", () => { label.textContent = `${slider.value}%`; });
  slider.addEventListener("change", () => audioRoute.widgetOpacity({ value: Number(slider.value) }).then(({ value }) => show(value)).catch(() => notify("Couldn't change the widget.")));
}
// Where voice plays changed (headset connected/disconnected), sent by the Android app.
let lastRoute = null;
window.addEventListener("audioroutechange", (event) => {
  let route = event.route || event.detail?.route;
  if (!route) return;
  if (route !== lastRoute) dlog(`audio route ${route}`);
  voiceRoute = takeRoute(route);
  route = voiceRoute === "bluetooth" && wiredToo ? "bluetooth-wired" : voiceRoute; // "-media" only changes beeps
  // A headset just connected: use it (Bluetooth first). A wired pick ends when the wired headset is unplugged.
  if (lastRoute && lastRoute !== route && headsetIn() && voiceOut() !== "headset") setVoiceOut("headset");
  showSpeaker();
  if (lastRoute && route !== lastRoute && route !== "car" && lastRoute !== "car") notify(route.startsWith("bluetooth") && !(lastRoute || "").startsWith("bluetooth") ? "Bluetooth headset connected." : lastRoute.startsWith("bluetooth") && !route.startsWith("bluetooth") ? "Bluetooth headset disconnected." : route === "bluetooth-wired" ? "Headset connected. Bluetooth stays first; tap the key to switch." : lastRoute === "bluetooth-wired" && route === "bluetooth" ? "Headset unplugged." : route === "headset" ? "Headset connected." : "Playing on the loudspeaker.");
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
// Android stops a hidden web page's timers, which drops the channel connection with the screen off.
// Pages that are playing audio are exempt, so while the radio is on the app plays an inaudible
// 30 Hz tone at -60 dB (phone speakers can't reproduce it) to keep listening in the background.
let keepAwakeTone = null;
let keepAwakeContext = null;
function keepAwake(on) {
  // Browsers only start audio after a user gesture; the first tap calls this again.
  if (on && !audioRoute && !navigator.userActivation?.hasBeenActive) return;
  try {
    if (on && !keepAwakeTone) {
      keepAwakeContext ||= sharedAudio();
      const osc = keepAwakeContext.createOscillator();
      const gain = keepAwakeContext.createGain();
      osc.frequency.value = 30;
      gain.gain.value = 0.001;
      osc.connect(gain);
      gain.connect(keepAwakeContext.destination);
      osc.start();
      keepAwakeTone = { osc, gain };
      keepAwakeContext.resume?.().catch?.(() => {});
    } else if (!on && keepAwakeTone) {
      keepAwakeTone.osc.stop();
      keepAwakeTone.osc.disconnect();
      keepAwakeTone.gain.disconnect();
      keepAwakeTone = null;
    }
  } catch { /* audio unavailable */ }
}
function keepAlive(on) {
  keepAwake(on);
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
    state.connectionBlockedCode = null;
    audioAwake(true);
    beep("in");
    radioOnAt = performance.now();
    if (state.offlineMode) restartOfflineChannel();
    else connect();
    syncMonitors();
    keepAlive(true);
    warmMic("radio on");
  } else {
    stopTalking();
    releaseMic("radio off");
    backend?.disconnect?.();
    [...monitors.keys()].forEach(stopMonitor);
    if (state.offlineMode) offlineRadio?.stop?.();
    state.talkers.forEach((t) => clearTimeout(t.timer));
    state.talkers.clear();
    state.members = [];
    setStatus("", "OFF");
    if (fromNotification) keepAwake(false); // Android already stopped the service
    else keepAlive(false);
    beep("out");
    audioAwake(false);
    render();
  }
}
$("#power-key").addEventListener("click", () => {
  setPower(!state.power);
  notify(state.power ? "Radio on." : "Radio off. You won't hear the channel until you turn it on.");
});
// "Turn off" pressed in the Android notification.
// Widget power key: turn the radio on (the app was opened by the widget, or is already running).
function widgetPowerOn() { audioRoute?.takeWidgetPowerOn?.().catch?.(() => {}); if (state.setupComplete && !state.power) { setPower(true); notify("Radio turned on."); } else if (state.setupComplete) keepAlive(true); }
window.addEventListener("widgetpoweron", widgetPowerOn);
window.addEventListener("poweroff", () => { if (!state.setupComplete) return; if (state.power) setPower(false, { fromNotification: true }); notify("Radio turned off."); });
// Stay connected: reconnect after the network comes back or when the app returns to the screen.
function ensureConnected() {
  if (!state.setupComplete || !state.power || !backend?.configured() || backend.isConnected()) return;
  const since = Date.now() - (state.connectAt || 0);
  // Removed or locked out: ask again quietly every 15 s, so being let back in (or an unlock) gets you in by itself.
  if (blockedHere()) { if (since > 10000) retryBlocked({ quiet: true }); return; }
  if (since > 20000) connect(); // give a connection attempt 20 s before retrying
}
window.addEventListener("online", ensureConnected);
document.addEventListener("visibilitychange", () => { if (!document.hidden) ensureConnected(); });
setInterval(() => { ensureConnected(); warmMic("check"); if (micLive() && state.mode === "idle" && !micIdleTimer) releaseMicLater(); }, 15000);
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

// In the Android app, open legal pages in the phone's browser (Capacitor hands off external links).
if (window.Capacitor?.isNativePlatform?.()) document.querySelectorAll(".settings-link[target]").forEach((link) => link.removeAttribute("target"));

document.getElementById("login-diagnostics")?.addEventListener("click", () => document.getElementById("copy-diagnostics")?.click());
document.getElementById("copy-diagnostics")?.addEventListener("click", async () => {
  const head = [`Talkwave-PTT diagnostics`, navigator.userAgent, `app ${audioRoute ? "android" : "web"}, beeps ${state.beeps}, power ${state.power}, listening to ${monitors.size} more (${[...monitors.values()].filter((m) => m.conn.isConnected()).length} connected)`];
  let voice = "";
  try { voice = `voice ${JSON.stringify(backend?.voiceLevels?.() || {})} links ${JSON.stringify(backend?.links?.().map((l) => l.state) || [])}`; } catch { /* optional */ }
  let delay = "";
  try { delay = state.offlineMode ? `nearby ${JSON.stringify(await offlineRadio?.stats?.())}` : `voice delay ${JSON.stringify(await backend?.voiceDelay?.())}`; } catch { /* optional */ }
  let room = "";
  try { room = `channel ${state.current?.code || "none"}, connected ${Boolean(backend?.isConnected?.())}, ${state.members.length} in channel: ${state.members.filter((m) => !m.self).map((m) => `${m.id.slice(0, 6)} ${backend?.links?.().find((l) => l.id === m.id)?.state || "no link"}`).join(", ") || "nobody else"}`; } catch { /* optional */ }
  let links = "";
  try { links = `links ${JSON.stringify((await backend?.linkStats?.() || []).map((l) => ({ id: l.id.slice(0, 6), state: l.state, in: l.inPackets, out: l.outPackets, sending: l.sending })))}`; } catch { /* optional */ }
  const text = [...head, room, links, voice, delay, ...diag].join("\n");
  try { await navigator.clipboard.writeText(text); notify("Diagnostics copied. Paste them to support."); }
  catch { window.prompt("Copy these diagnostics:", text); }
});
// Settings and the guide: opening one section closes the others in the same list.
document.addEventListener("toggle", (event) => {
  const opened = event.target;
  if (!opened.matches?.("details.settings-section") || !opened.open) return;
  opened.parentElement?.querySelectorAll(":scope > details.settings-section[open]").forEach((d) => { if (d !== opened) d.open = false; });
}, true);
