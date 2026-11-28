# talkwave-monitor (Cloudflare Worker)

Checks every 5 minutes: website, privacy page, Supabase Auth, channel-lock API, Realtime websocket, TURN function.

- Status page: https://talkwave-monitor.phanee-apps.workers.dev (JSON at `/status.json`)
- History: 24 h in Workers KV (`STATUS`)
- Alerts: logs `TALKWAVE_DOWN` after two failed checks in a row; the Cloudflare Observability
  Monitor "Talkwave outage (website, Supabase, TURN)" emails the configured recipients.
- Optional: `npx wrangler secret put GITHUB_TOKEN` (fine-grained, Issues read/write) to also open and
  close a GitHub issue per outage.

Deploy: `npx wrangler@4 deploy` from this folder.
