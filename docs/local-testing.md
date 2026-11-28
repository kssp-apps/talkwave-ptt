# Local testing

Runs the whole backend on this Mac, so the web app and the Android emulator can sign in with test accounts without touching the live Supabase project.

## Start the backend

1. Install and open Docker Desktop.
2. `npx supabase start` — starts the local stack (`supabase/config.jsonc`), applies `supabase/migrations`, and loads `supabase/seed.sql` (test user `tester@talkwave.test`; the password is in that file).
3. `npx supabase status` — note the publishable key. Studio is at <http://127.0.0.1:54323>.
4. `LOCAL_SUPABASE_KEY=<publishable key> npm run build:local` — builds `www/` pointed at `http://localhost:54321` and syncs Android.

`scripts/local-config.js` swaps the URL and key in `www/config.js` and allows the local server in the page's CSP. **Run `npm run build` again before any release** so `www/` points back at the live project.

## Web

Serve `www/` (for example `python3 -m http.server 8010 --directory www`). Open it at `http://localhost:8010` and `http://127.0.0.1:8010` to get two independent users; create accounts with **Continue with email → New account** (local email confirmation is off).

## Android emulator

```sh
cd android && ./gradlew assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb reverse tcp:54321 tcp:54321      # emulator localhost → Mac
```

Sign in with email as the test user. Debug builds allow plain HTTP to localhost only (`android/app/src/debug/`), and can be inspected in Chrome at `chrome://inspect`. The release and debug builds use different signing keys, so uninstall one before installing the other.

## Voice between emulators (local relay)

Emulators sit behind their own virtual network, so voice needs a relay. Run coturn in Docker with test credentials and point the local build at this Mac's LAN address:

```sh
docker run -d --name tw-turn -p 3478:3478 -p 3478:3478/udp -p 49160-49200:49160-49200/udp coturn/coturn \
  -n --listening-port=3478 --external-ip=<Mac LAN IP> --min-port=49160 --max-port=49200 \
  --lt-cred-mech --user=talkwave:localtest --realm=talkwave.local --no-tls --fingerprint
LOCAL_SUPABASE_KEY=<publishable key> LOCAL_TURN_HOST=<Mac LAN IP> npm run build:local
```

`localIceServers` is only written by `scripts/local-config.js`; release builds never contain it. Tested this way: 2 emulators + 4 web clients in one channel, every speaker heard by all five others, including an emulator with the screen off receiving over a link created while it was locked.

## Limits

- Google sign-in and Play features need a real phone and the live project.
- Without the local relay above, emulators cannot make voice links (the local stack has no Cloudflare credentials).
- Stop the stack with `npx supabase stop` when done; it uses several GB of memory.
