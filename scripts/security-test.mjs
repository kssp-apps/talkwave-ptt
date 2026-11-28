// Server security tests. Runs against the LOCAL Supabase stack only (npx supabase start).
// Usage: LOCAL_SUPABASE_KEY=<publishable key from `npx supabase status`> node scripts/security-test.mjs
// Creates throwaway accounts on the local stack; never point this at the live project.
import { createClient } from "../node_modules/@supabase/supabase-js/dist/index.mjs";
const URL = process.env.LOCAL_SUPABASE_URL || "http://127.0.0.1:54321";
const KEY = process.env.LOCAL_SUPABASE_KEY;
if (!KEY) { console.error("Set LOCAL_SUPABASE_KEY (see `npx supabase status`)."); process.exit(1); }
if (!/^http:\/\/(127\.0\.0\.1|localhost)/.test(URL)) { console.error("Refusing to run against a non-local server."); process.exit(1); }
const mk = () => createClient(URL, KEY, { auth: { persistSession: false } });
const results = []; const check = (name, ok, info = "") => results.push(`${ok ? "PASS" : "FAIL"}  ${name}${info ? "  (" + info + ")" : ""}`);
async function user(tag) { const c = mk(); const email = `${tag}-${Date.now()}@talkwave.test`; const pw = crypto.randomUUID(); const r = await c.auth.signUp({ email, password: pw }); if (r.error) throw r.error; return c; }
const topic = `talkwave:SEC${Date.now().toString(36).toUpperCase()}`;
const anon = mk();
let r = await anon.rpc("join_room", { p_topic: topic }); check("signed-out user cannot join", !!r.error, r.error?.message);
r = await anon.from("rooms").select("*"); check("signed-out user cannot read rooms", !!r.error || r.data.length === 0, r.error?.message);
const A = await user("a"), B = await user("b"), C = await user("c");
const keyA = crypto.randomUUID() + crypto.randomUUID();
r = await A.rpc("join_room", { p_topic: topic, p_key: keyA }); check("host creates room", !r.error, r.error?.message);
const aId = (await A.auth.getUser()).data.user.id, bId = (await B.auth.getUser()).data.user.id;
check("creator is host", r.data?.host === aId);
r = await B.rpc("join_room", { p_topic: topic, p_key: crypto.randomUUID() + "x" }); check("member joins open room", !r.error, r.error?.message);
check("member is not host", r.data?.host === aId);
r = await B.from("rooms").select("*"); check("member cannot read rooms table", !!r.error || r.data.length === 0, r.error?.message);
r = await B.from("room_members").select("*"); check("member cannot read members table", !!r.error || r.data.length === 0, r.error?.message);
r = await B.from("rooms").update({ host: bId }).eq("topic", topic); check("member cannot update rooms directly", !!r.error || (r.data ?? []).length === 0, r.error?.message);
r = await B.rpc("set_room_lock", { p_topic: topic, p_locked: true }); check("member cannot lock room", !!r.error, r.error?.message);
r = await B.rpc("remove_member", { p_topic: topic, p_user: aId }); check("member cannot remove host", !!r.error, r.error?.message);
r = await B.rpc("join_room", { p_topic: topic, p_key: "short" }); check("short key ignored, still not host", !r.error && r.data?.host === aId);
r = await A.rpc("set_room_lock", { p_topic: topic, p_locked: true }); check("host locks room", !r.error, r.error?.message);
r = await C.rpc("join_room", { p_topic: topic }); check("outsider blocked from locked room", r.error?.message?.includes("locked"), r.error?.message);
r = await C.rpc("is_room_member", { p_topic: topic }); check("outsider is not a member", r.data === false, JSON.stringify(r));
r = await B.rpc("join_room", { p_topic: topic }); check("existing member can rejoin locked room", !r.error, r.error?.message);
r = await A.rpc("remove_member", { p_topic: topic, p_user: bId }); check("host removes member", !r.error, r.error?.message);
r = await B.rpc("join_room", { p_topic: topic }); check("removed member cannot rejoin", r.error?.message?.includes("removed"), r.error?.message);
r = await B.rpc("is_room_member", { p_topic: topic }); check("removed member loses realtime access", r.data === false, JSON.stringify(r));
r = await A.rpc("remove_member", { p_topic: topic, p_user: aId }); check("host cannot remove self", !!r.error, r.error?.message);
r = await C.rpc("join_room", { p_topic: topic, p_key: "x".repeat(40) }); check("guessed key does not grant entry", !!r.error, r.error?.message);
r = await B.from("turn_credential_limits").select("*"); check("TURN limits table hidden", !!r.error || r.data.length === 0, r.error?.message);
r = await C.rpc("claim_turn_credential_slot"); const first = r.data; r = await C.rpc("claim_turn_credential_slot"); check("TURN credentials limited per minute", first === true && r.data === false, `${first},${r.data}`);
// Roles, mute and team names (second room, so the tests above stay independent)
{
  const t2 = `talkwave:ROLE${Date.now().toString(36).toUpperCase()}`;
  const H = await user("h"), D = await user("d"), E = await user("e"), O = await user("o");
  const id = async (c) => (await c.auth.getUser()).data.user.id;
  const hId = await id(H), dId = await id(D), eId = await id(E), oId = await id(O);
  await H.rpc("join_room", { p_topic: t2 }); await D.rpc("join_room", { p_topic: t2 }); await E.rpc("join_room", { p_topic: t2 });
  r = await D.rpc("set_member_role", { p_topic: t2, p_user: eId, p_role: "cohost" }); check("member cannot set roles", !!r.error, r.error?.message);
  r = await D.rpc("set_member_muted", { p_topic: t2, p_user: eId, p_muted: true }); check("member cannot mute", !!r.error, r.error?.message);
  r = await D.rpc("set_team_name", { p_topic: t2, p_user: eId, p_name: "x" }); check("member cannot set team names", !!r.error, r.error?.message);
  r = await O.rpc("room_roster", { p_topic: t2 }); check("outsider cannot read roster", !!r.error, r.error?.message);
  r = await H.rpc("set_member_role", { p_topic: t2, p_user: dId, p_role: "cohost" }); check("host makes co-host", !r.error, r.error?.message);
  r = await D.rpc("set_member_role", { p_topic: t2, p_user: eId, p_role: "cohost" }); check("co-host cannot set roles", !!r.error, r.error?.message);
  r = await D.rpc("set_member_muted", { p_topic: t2, p_user: hId, p_muted: true }); check("co-host cannot mute host", !!r.error, r.error?.message);
  r = await D.rpc("set_member_muted", { p_topic: t2, p_user: eId, p_muted: true }); check("co-host mutes member", !r.error, r.error?.message);
  r = await E.rpc("set_member_muted", { p_topic: t2, p_user: eId, p_muted: false }); check("muted member cannot unmute self", !!r.error, r.error?.message);
  r = await D.rpc("set_team_name", { p_topic: t2, p_user: eId, p_name: "  Truck 2\u0007 " + "x".repeat(40) }); check("co-host sets team name", !r.error, r.error?.message);
  r = await E.rpc("room_roster", { p_topic: t2 });
  const me = r.data?.members?.find((m) => m.id === eId);
  check("roster shows mute and clean team name", me?.muted === true && me?.team_name?.startsWith("Truck 2") && me.team_name.length <= 24, JSON.stringify(me));
  r = await D.rpc("set_room_lock", { p_topic: t2, p_locked: true }); check("co-host can lock", !r.error, r.error?.message);
  r = await H.rpc("set_member_role", { p_topic: t2, p_user: hId, p_role: "listener" }); check("host cannot change own role", !!r.error, r.error?.message);
  r = await H.rpc("set_member_role", { p_topic: t2, p_user: eId, p_role: "boss" }); check("unknown role refused", !!r.error, r.error?.message);
  r = await D.rpc("remove_member", { p_topic: t2, p_user: eId }); check("co-host removes member", !r.error, r.error?.message);
  r = await E.rpc("room_roster", { p_topic: t2 }); check("removed member cannot read roster", !!r.error, r.error?.message);
  r = await H.rpc("set_member_muted", { p_topic: t2, p_user: oId, p_muted: true }); check("cannot mute a non-member", !!r.error, r.error?.message);
}
r = await anon.rpc("delete_my_account"); check("signed-out cannot delete accounts", !!r.error, r.error?.message);
// Realtime: outsider cannot receive private broadcast
const got = []; const ch = C.channel(topic.replace(/^talkwave:/, "talkwave:"), { config: { private: true } });
await new Promise((res) => { ch.on("broadcast", { event: "talking" }, (p) => got.push(p)).subscribe((s) => { if (s !== "JOINING") res(s); }); setTimeout(res, 4000); });
const sub = ch.state; check("outsider cannot subscribe to private channel", sub !== "joined", sub);
r = await C.rpc("delete_my_account"); check("user deletes own account", !r.error, r.error?.message);
console.log(results.join("\n")); process.exit(results.some((r) => r.startsWith("FAIL")) ? 1 : 0);
