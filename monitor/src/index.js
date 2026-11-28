// Talkwave-PTT uptime monitor: checks the website and backend every 5 minutes,
// keeps 24 h of history in KV, serves a status page, and opens/closes a GitHub issue on outages.
const HISTORY = 288; // 24 h of 5-minute checks

async function timed(name, fn) {
  const started = Date.now();
  try {
    const detail = await fn();
    return { name, ok: true, ms: Date.now() - started, detail };
  } catch (error) {
    return { name, ok: false, ms: Date.now() - started, detail: String(error.message || error).slice(0, 200) };
  }
}

async function fetchOk(url, init = {}, expect = (r) => r.ok) {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(10000), cf: { cacheTtl: 0 } });
  if (!expect(response)) throw new Error(`HTTP ${response.status}`);
  return response;
}

async function runChecks(env) {
  const key = { apikey: env.SUPABASE_KEY };
  return Promise.all([
    timed("Website", async () => {
      const text = await (await fetchOk(env.SITE_URL + "?monitor=" + Date.now())).text();
      if (!text.includes("Talkwave-PTT")) throw new Error("page content missing");
      return "page loads";
    }),
    timed("Privacy page", async () => { await fetchOk(env.SITE_URL + "privacy/"); return "page loads"; }),
    timed("Supabase Auth", async () => { await fetchOk(`${env.SUPABASE_URL}/auth/v1/health`, { headers: key }); return "healthy"; }),
    timed("Channel lock API", async () => {
      // An anonymous call must be refused by the access rules (401/403), proving the database is up.
      await fetchOk(`${env.SUPABASE_URL}/rest/v1/rpc/join_room`, { method: "POST", headers: { ...key, "Content-Type": "application/json" }, body: '{"p_topic":"talkwave:monitor-check"}' },
        (r) => r.status === 401 || r.status === 403);
      return "refuses anonymous callers";
    }),
    timed("Realtime", async () => {
      // Open and close a real websocket to the Realtime service.
      const response = await fetch(`${env.SUPABASE_URL}/realtime/v1/websocket?apikey=${env.SUPABASE_KEY}&vsn=1.0.0`, { headers: { Upgrade: "websocket" } });
      if (response.status !== 101 || !response.webSocket) throw new Error(`HTTP ${response.status}`);
      response.webSocket.accept();
      response.webSocket.close(1000, "monitor");
      return "websocket opens";
    }),
    timed("TURN credentials", async () => {
      // Only checks that the function is deployed (OPTIONS preflight); does not mint relay credentials.
      await fetchOk(`${env.SUPABASE_URL}/functions/v1/turn-credentials`, { method: "OPTIONS", headers: { Origin: "https://kssp-apps.github.io", "Access-Control-Request-Method": "POST" } }, (r) => r.status < 500);
      return "deployed";
    }),
  ]);
}

async function alert(env, down, results) {
  if (!env.GITHUB_TOKEN) return;
  const api = `https://api.github.com/repos/${env.GITHUB_REPO}`;
  const headers = { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json", "User-Agent": "talkwave-monitor" };
  const openIssue = await env.STATUS.get("issue");
  const summary = results.map((r) => `- ${r.ok ? "✅" : "❌"} **${r.name}** — ${r.detail} (${r.ms} ms)`).join("\n");
  if (down && !openIssue) {
    const response = await fetch(`${api}/issues`, { method: "POST", headers, body: JSON.stringify({ title: `Outage: ${results.filter((r) => !r.ok).map((r) => r.name).join(", ")}`, body: `The Talkwave monitor found a problem at ${new Date().toISOString()}.\n\n${summary}`, labels: ["outage"] }) });
    if (response.ok) await env.STATUS.put("issue", String((await response.json()).number));
  } else if (!down && openIssue) {
    await fetch(`${api}/issues/${openIssue}/comments`, { method: "POST", headers, body: JSON.stringify({ body: `Recovered at ${new Date().toISOString()}.\n\n${summary}` }) });
    await fetch(`${api}/issues/${openIssue}`, { method: "PATCH", headers, body: JSON.stringify({ state: "closed" }) });
    await env.STATUS.delete("issue");
  }
}

async function check(env) {
  const results = await runChecks(env);
  const entry = { at: new Date().toISOString(), results };
  const history = JSON.parse((await env.STATUS.get("history")) || "[]");
  history.push(entry);
  await env.STATUS.put("history", JSON.stringify(history.slice(-HISTORY)));
  // Two failed checks in a row before alerting, to avoid noise from a single blip.
  const prev = history[history.length - 2];
  const failing = (e) => e && e.results.some((r) => !r.ok);
  const down = failing(entry) && failing(prev);
  // Cloudflare Observability Monitors alert on this log line (see monitor/README.md).
  const failed = results.filter((r) => !r.ok).map((r) => `${r.name}: ${r.detail}`);
  if (down) console.error("TALKWAVE_DOWN", failed.join(" | "));
  else console.log("TALKWAVE_OK", failed.length ? "single failure: " + failed.join(" | ") : "all checks passed");
  await alert(env, down, results);
  return entry;
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

function page(history) {
  const latest = history[history.length - 1];
  const names = latest ? latest.results.map((r) => r.name) : [];
  const rows = names.map((name) => {
    const series = history.map((e) => e.results.find((r) => r.name === name));
    const up = series.filter((r) => r && r.ok).length;
    const now = series[series.length - 1];
    const bars = series.map((r, i) => `<i class="${r && r.ok ? "up" : "down"}" title="${esc(history[i].at)} — ${esc(r ? r.detail : "no data")}"></i>`).join("");
    return `<tr><td><b>${esc(name)}</b><small>${esc(now.detail)} · ${now.ms} ms</small></td><td class="state ${now.ok ? "up" : "down"}">${now.ok ? "Up" : "Down"}</td><td>${((up / series.length) * 100).toFixed(1)}%</td><td class="bars">${bars}</td></tr>`;
  }).join("");
  const allUp = latest && latest.results.every((r) => r.ok);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="60"><title>Talkwave-PTT status</title>
<style>body{margin:0;font:15px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#111314;color:#e8ebe6}main{max-width:960px;margin:0 auto;padding:32px 20px}h1{font-size:26px;margin:0 0 4px}p{color:#9aa0a6;margin:0 0 20px}.banner{padding:14px 18px;border-radius:14px;font-weight:700;margin-bottom:20px;background:${allUp ? "#173d24" : "#4a1c18"};color:${allUp ? "#7ee2a0" : "#ffb6a8"}}table{width:100%;border-collapse:collapse}td{padding:12px 8px;border-bottom:1px solid #2a2e32;vertical-align:middle}small{display:block;color:#7d8389;font-size:12px;margin-top:2px}.state.up{color:#7ee2a0}.state.down{color:#ff7b6b}.bars{display:flex;gap:1px;align-items:center;height:28px}.bars i{flex:1;height:24px;border-radius:1px;min-width:1px}.bars i.up{background:#3ddc6a}.bars i.down{background:#ff3b2f}@media(max-width:700px){.bars{display:none}}</style></head>
<body><main><h1>Talkwave-PTT status</h1><p>Checked every 5 minutes · last 24 hours · ${latest ? "last check " + esc(latest.at) : "no checks yet"}</p>
<div class="banner">${latest ? (allUp ? "All systems working" : "Some checks are failing") : "Waiting for the first check"}</div>
<table>${rows}</table></main></body></html>`;
}

export default {
  async scheduled(_event, env, ctx) { ctx.waitUntil(check(env)); },
  async fetch(request, env) {
    const url = new URL(request.url);
    let history = JSON.parse((await env.STATUS.get("history")) || "[]");
    if (!history.length) { await check(env); history = JSON.parse((await env.STATUS.get("history")) || "[]"); }
    if (url.pathname === "/status.json") return Response.json(history[history.length - 1] || {}, { headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" } });
    return new Response(page(history), { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  },
};
