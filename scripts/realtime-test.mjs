// Server security tests. Runs against the LOCAL Supabase stack only (npx supabase start).
// Usage: LOCAL_SUPABASE_KEY=<publishable key from `npx supabase status`> node scripts/realtime-test.mjs
// Creates throwaway accounts on the local stack; never point this at the live project.
import { createClient } from "../node_modules/@supabase/supabase-js/dist/index.mjs";
const URL = process.env.LOCAL_SUPABASE_URL || "http://127.0.0.1:54321";
const KEY = process.env.LOCAL_SUPABASE_KEY;
if (!KEY) { console.error("Set LOCAL_SUPABASE_KEY (see `npx supabase status`)."); process.exit(1); }
if (!/^http:\/\/(127\.0\.0\.1|localhost)/.test(URL)) { console.error("Refusing to run against a non-local server."); process.exit(1); }
const mk = () => createClient(URL, KEY, { auth: { persistSession: false } });
async function user(t) { const c = mk(); await c.auth.signUp({ email: `${t}-${Date.now()}@talkwave.test`, password: crypto.randomUUID() }); await c.realtime.setAuth(); return c; }
const topic = `talkwave:RT${Date.now().toString(36).toUpperCase()}`;
const A = await user("a"), B = await user("b"), C = await user("c");
await A.rpc("join_room", { p_topic: topic }); await B.rpc("join_room", { p_topic: topic });
const sub = (c, got) => new Promise((res) => { const ch = c.channel(topic, { config: { private: true } }); ch.on("broadcast", { event: "t" }, (p) => got.push(p)).subscribe((s, e) => res({ ch, s, e: e?.message })); setTimeout(() => res({ ch, s: "timeout" }), 6000); });
const gb = [], gc = [];
const a = await sub(A, []), b = await sub(B, gb), c = await sub(C, gc);
await a.ch.send({ type: "broadcast", event: "t", payload: { x: 1 } });
const cs = await c.ch.send({ type: "broadcast", event: "t", payload: { evil: 1 } }).catch((e) => "err");
await new Promise((r) => setTimeout(r, 2000));
const r = { memberStatus: a.s, outsiderStatus: c.s, outsiderErr: c.e, memberReceived: gb.length, outsiderReceived: gc.length, memberGotOutsiderMessage: gb.some((p) => p.payload?.evil) };
const ok = r.memberStatus === "SUBSCRIBED" && r.outsiderStatus !== "SUBSCRIBED" && r.memberReceived === 1 && r.outsiderReceived === 0 && !r.memberGotOutsiderMessage;
console.log(r, ok ? "\nPASS  private channel: members only" : "\nFAIL  private channel leaked");
process.exit(ok ? 0 : 1);
