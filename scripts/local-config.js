// Points a fresh www/ build at the local Supabase stack (supabase start) for emulator testing.
// Run after `npm run build`. Release builds never run this.
const fs = require("fs");
const key = process.env.LOCAL_SUPABASE_KEY;
if (!key) { console.error("Set LOCAL_SUPABASE_KEY to the publishable key from `npx supabase status`."); process.exit(1); }
const url = "http://localhost:54321";
const cfg = fs.readFileSync("www/config.js", "utf8")
  .replace(/supabaseUrl: "[^"]*"/, `supabaseUrl: "${url}"`)
  .replace(/supabasePublishableKey: "[^"]*"/, `supabasePublishableKey: "${key}"`);
// Optional local relay for emulator-to-emulator voice: LOCAL_TURN_HOST=<this Mac's LAN IP> (coturn, test credentials).
const turnHost = process.env.LOCAL_TURN_HOST;
const withTurn = turnHost
  ? cfg.replace(/(\n\s*publicUrl:)/, `\n  localIceServers: [{ urls: ["stun:${turnHost}:3478", "turn:${turnHost}:3478?transport=udp", "turn:${turnHost}:3478?transport=tcp"], username: "talkwave", credential: "localtest" }],$1`)
  : cfg;
fs.writeFileSync("www/config.js", withTurn);
const html = fs.readFileSync("www/index.html", "utf8")
  .replace("connect-src 'self'", "connect-src 'self' http://localhost:54321 ws://localhost:54321");
fs.writeFileSync("www/index.html", html);
console.log("www/ now uses the local Supabase at " + url);
