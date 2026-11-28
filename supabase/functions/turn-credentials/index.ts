// Supabase Edge Function: hands out short-lived Cloudflare TURN relay credentials to Talkwave-PTT.
// The Cloudflare key ID and API token live only in this function's secrets, never in the app.
//
// Secrets (Supabase dashboard → Edge Functions → Secrets):
//   CF_TURN_KEY_ID     – TURN key ID from Cloudflare (Realtime → TURN Server)
//   CF_TURN_API_TOKEN  – the API token shown once when that TURN key is created
//
// The function gateway can keep "Verify JWT" off because it is called with the public project key;
// this handler validates the user's bearer token with Supabase Auth and Postgres before issuing TURN.

const ALLOWED_ORIGINS = [
  "https://kssp-apps.github.io", // web app
  "https://localhost", // Android app
  "capacitor://localhost", // iOS app
  "http://localhost:8000", // local testing
];
const TTL_SECONDS = 60 * 60;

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
  // Browsers always send Origin on cross-site requests; refuse unknown sites.
  if (origin && !ALLOWED_ORIGINS.includes(origin)) {
    return new Response(JSON.stringify({ error: "origin not allowed" }), { status: 403, headers });
  }
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") return new Response(JSON.stringify({ error: "method not allowed" }), { status: 405, headers });

  const supabaseUrl = Deno.env.get("SUPABASE_URL")?.replace(/\/+$/, "");
  const publicKey = Deno.env.get("SUPABASE_ANON_KEY") || Deno.env.get("SUPABASE_PUBLISHABLE_KEY");
  const authorization = req.headers.get("authorization");
  if (!supabaseUrl || !publicKey) {
    return new Response(JSON.stringify({ error: "authentication is not configured" }), { status: 503, headers });
  }
  if (!authorization?.match(/^Bearer\s+\S+$/i)) {
    return new Response(JSON.stringify({ error: "sign in required" }), { status: 401, headers });
  }

  // Check the access token with GoTrue. Checking Origin alone is not authentication;
  // native clients and scripts can omit or forge Origin headers.
  const authResponse = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: { apikey: publicKey, Authorization: authorization },
  });
  if (!authResponse.ok) {
    return new Response(JSON.stringify({ error: "sign in required" }), { status: 401, headers });
  }
  const user = await authResponse.json();
  if (user.is_anonymous || user.app_metadata?.provider === "anonymous") {
    return new Response(JSON.stringify({ error: "a signed-in account is required" }), { status: 403, headers });
  }

  const keyId = Deno.env.get("CF_TURN_KEY_ID")?.trim();
  const token = Deno.env.get("CF_TURN_API_TOKEN")?.trim();
  if (!keyId || !token) {
    return new Response(JSON.stringify({ error: "relay not configured" }), { status: 503, headers });
  }

  // The database function enforces this limit atomically across devices and function instances.
  const limitResponse = await fetch(`${supabaseUrl}/rest/v1/rpc/claim_turn_credential_slot`, {
    method: "POST",
    headers: {
      apikey: publicKey,
      Authorization: authorization,
      "Content-Type": "application/json",
    },
    body: "{}",
  });
  if (!limitResponse.ok) {
    console.error("turn credential limit check failed", limitResponse.status);
    return new Response(JSON.stringify({ error: "relay temporarily unavailable" }), { status: 503, headers });
  }
  if (await limitResponse.json() !== true) {
    return new Response(JSON.stringify({ error: "please wait before requesting relay credentials again" }), {
      status: 429, headers: { ...headers, "Retry-After": "60" },
    });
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
