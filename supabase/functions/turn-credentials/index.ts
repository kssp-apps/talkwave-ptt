// Supabase Edge Function: hands out short-lived Cloudflare TURN relay credentials to Talkwave-PTT.
// The Cloudflare key ID and API token live only in this function's secrets, never in the app.
//
// Secrets (Supabase dashboard → Edge Functions → Secrets):
//   CF_TURN_KEY_ID     – TURN key ID from Cloudflare (Realtime → TURN Server)
//   CF_TURN_API_TOKEN  – the API token shown once when that TURN key is created
//
// Deploy with "Verify JWT" turned off: the app calls it with the public publishable key, which is not a JWT.

const ALLOWED_ORIGINS = [
  "https://kssp-apps.github.io", // web app
  "https://localhost", // Android app
  "capacitor://localhost", // iOS app
  "http://localhost:8000", // local testing
];
const TTL_SECONDS = 6 * 60 * 60;

function cors(origin: string | null): Record<string, string> {
  const allowed = origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    "Access-Control-Allow-Origin": allowed,
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin");
  const headers = { ...cors(origin), "Content-Type": "application/json", "Cache-Control": "no-store" };
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") return new Response(JSON.stringify({ error: "method not allowed" }), { status: 405, headers });
  // Browsers always send Origin on cross-site requests; refuse unknown sites.
  if (origin && !ALLOWED_ORIGINS.includes(origin)) {
    return new Response(JSON.stringify({ error: "origin not allowed" }), { status: 403, headers });
  }

  const keyId = Deno.env.get("CF_TURN_KEY_ID")?.trim();
  const token = Deno.env.get("CF_TURN_API_TOKEN")?.trim();
  if (!keyId || !token) {
    return new Response(JSON.stringify({ error: "relay not configured" }), { status: 503, headers });
  }

  const response = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ ttl: TTL_SECONDS }),
  });
  if (!response.ok) {
    // Log Cloudflare's status for troubleshooting (never the key or token).
    console.error("cloudflare turn error", response.status, (await response.text()).slice(0, 200));
    return new Response(JSON.stringify({ error: "relay unavailable" }), { status: 502, headers });
  }
  const data = await response.json();
  return new Response(JSON.stringify({ iceServers: data.iceServers, ttl: TTL_SECONDS }), { headers });
});
