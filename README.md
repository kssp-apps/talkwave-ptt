# Talkwave-PTT

Talkwave-PTT is a live push-to-talk walkie-talkie for the web and native apps. Hold the on-screen button, a hardware key, or a supported headset button to speak to the people in the same channel. There is no text chat, voice recording, or message history in the app.

## What it does

- Create a channel with a random invite code, or join a channel with its code or invite link.
- Sign in with Google or email and a password to use internet-connected channels. On the web, Google sign-in fills your Talkwave display name from your Google profile; you can still rename yourself from the Account panel. The name is remembered on that device.
- Pair nearby Android phones by NFC to share a channel code, and remove saved channels from the channel manager.
- See who is online and who currently has the talk button held.
- The first account to register a channel becomes its host. The host can lock new joins and remove members. Supabase enforces locks and removals; a removed account cannot rejoin that channel.
- In the web and Capacitor apps, RX/listening mode does not open or retain the microphone. Access is requested when the user first transmits and capture ends when they release. The separate SwiftUI app has a different audio lifecycle.
- The top-right profile control opens a focused Account panel showing your current display name; use its edit icon to rename yourself in place, sign in, sign out, or delete your account. Other preferences stay in Settings.
- Coordinate one speaker at a time across connected clients. A speaking turn ends when the button is released or after 60 seconds.
- Choose radio sounds and audio output, and use keyboard push-to-talk on desktop.
- On Android, use a configurable volume key or headset button for push-to-talk, switch between speaker and earpiece, and keep listening while the screen is off using the foreground notification.
- Open the full-screen Settings page to adjust sound and tones, push-to-talk keys, nearby/NFC pairing, profile and saved channels, and radio startup behavior.
- Back up channel membership keys and preferences from Settings. Restoring the backup on a new install preserves membership and can restore host control. Keep this file private: it contains secrets that grant channel access.
- The desktop and car console layouts adapt the radio for wide screens, iPad, and supported foldables.
- On the Android app, opt into nearby voice mode to talk to nearby Android Talkwave devices without mobile data or internet. This mode uses local device radios and does not use Supabase or TURN while active.

Display names, channel lists, per-channel access keys, and preferences are kept on the device (and optionally in the user-managed backup file). Supabase Auth stores account credentials and identifies channel memberships across devices. Email/password credentials are managed by Supabase Auth; Google passwords are never shared with Talkwave.

## How the services fit together

- The static web app is hosted on GitHub Pages.
- Supabase Auth handles Google and email/password sign-in. Supabase Postgres stores channel lock and membership records; migrations in `supabase/migrations/` configure the tables, access rules, and RPCs. Supabase Realtime channels are private and authorized against those membership records. Presence, talk-state updates, and WebRTC connection signaling are live; voice and chat messages are not written to the database.
- Voice uses WebRTC peer-to-peer connections. Google STUN servers help devices discover a route. When direct connections fail, the app requests short-lived Cloudflare TURN credentials from the `turn-credentials` Supabase Edge Function and can relay encrypted WebRTC audio through Cloudflare.
- The Supabase function keeps the Cloudflare TURN key ID and API token in Supabase function secrets. The app only contains the Supabase project URL and publishable key in `config.js`; never put a service-role or other secret key in client code.
- The website uses Cloudflare Web Analytics. An optional Cloudflare Worker checks the site and backend every five minutes and provides a status page; deployment notes are in `monitor/README.md`.

The configured Supabase project, deployed site, Google sign-in, and TURN integration are already set up for this project. The function expects `CF_TURN_KEY_ID` and `CF_TURN_API_TOKEN` secrets. The function gateway has JWT verification disabled because the project publishable key is not a user token; the handler validates the signed-in user's bearer token with Supabase Auth, and the database migration atomically limits TURN credential requests to one per account per minute. Apply all migrations before deploying the matching function. If relay credentials cannot be fetched, voice falls back to STUN and may not connect on restrictive networks. The project is designed around free-tier services; quotas and provider terms can change, so check provider dashboards for current usage.

For a new Supabase project, apply the SQL migrations in timestamp order. Enable the Google and Email providers in **Authentication → Sign In / Providers**; configure the Google OAuth client and Supabase callback URL, plus the website and native redirect URLs under **Authentication → URL Configuration**. Configure email confirmation and password recovery templates for the desired experience. Set the matching Supabase URL and publishable key in `config.js`. Do not place the Google OAuth client secret, Cloudflare API token, or Supabase service-role key in this repository. The current app’s Google client ID and callback scheme are in `backend.js` and `android/` native configuration; update them together if you replace the OAuth client.

### Android nearby mode (experimental)

The Android app has an opt-in **Nearby voice** mode in Radio settings. It uses Google Nearby Connections in cluster mode to find same-channel Talkwave phones and carries short G.711 μ-law voice frames directly between connected nearby devices. The app forwards packets across connected peers with duplicate suppression and a hop limit. No Talkwave server, cellular data plan, internet connection, Wi-Fi access point, Supabase Realtime, or TURN credentials are needed while nearby mode is active. Bluetooth and nearby-device permissions are requested when the user starts the mode; microphone permission is requested when they first transmit.

This is an experimental Android-only mode. Every device needs Google Play services and nearby radios enabled. It has not yet been validated for range, audio quality, battery use, or multi-hop behavior on a real-device group. Devices must already have the app installed; the browser and current Apple apps cannot join this nearby session. Bluetooth headsets can still be used for audio, while the nearby transport itself may use Bluetooth, BLE, or peer-to-peer Wi-Fi selected by Google Nearby. See [the offline radio design](docs/offline-radio.md).

Compatible Android phones can also share a channel by tapping together. Open **Settings → Pair a channel · NFC**, choose **Share current channel** on one phone, then choose **Scan to join a channel** on the other and hold the phones back to back. Both phones must support NFC host card emulation (HCE), have NFC enabled, be unlocked, and have Talkwave open in the foreground. NFC only transfers the channel name and invite code; voice continues over the selected internet or nearby radio mode. Android emulators generally do not expose NFC/HCE hardware, so verify pairing with two compatible physical phones.

The NFC share is available to scan for 45 seconds. Pairing stores the received channel on the receiving device and selects it; it does not start nearby mode automatically.

Anyone with a channel code can request to join an unlocked channel, so share codes only with people you trust. After joining, a device receives a random per-channel access key; the server stores only its SHA-256 fingerprint. The account and access key identify membership, while the host key restores host rights after reinstall. The backup contains these keys, so treat it like a channel credential. It includes the display name, saved channels and keys, last channel, and beep preference.

Channel locks persist on the server and prevent new memberships while enabled. Existing members retain access. The host can remove a member, which revokes that account’s membership, cuts off its active voice session, and blocks it from rejoining. Host control belongs to the private host key, not to whoever happens to be first online. These internet features require sign-in and a working Supabase connection. Nearby mode does not use the server, so locks and removals do not apply there. Host management controls are exposed in the web and Capacitor interfaces.

## Run the web app locally

From the project directory, serve the files over localhost:

```sh
python3 -m http.server 8000
```

Open <http://localhost:8000>. Localhost is treated as a secure context by browsers and allows microphone access after permission is granted. To run without the configured backend, clear `supabaseUrl` and `supabasePublishableKey` in `config.js`; demo mode can show the local microphone meter, but it cannot connect to other people.

Google/email sign-in and all shared channels require the configured Supabase backend and provider redirect URLs. The browser’s localhost origin must be added to Supabase’s allowed redirect URLs for local sign-in. Web Analytics runs on the published site only.

## Build the Capacitor apps

The Capacitor projects package the web app for Android and iOS. After editing web files or `config.js`, sync the assets and native projects:

```sh
npm install
npm run sync
npm run android   # open the Android project in Android Studio
npm run ios       # open the iOS project in Xcode
```

The Android project includes a foreground listening service, screen-off listening support, volume-key and headset push-to-talk, and audio routing. Microphone access must be granted by the user. Background behavior depends on platform permissions and battery settings.

The Android app uses Google Credential Manager for its Google sign-in sheet and also supports email/password sign-in. The Android build can run without `google-services.json`; Firebase messaging/push notifications are unavailable until a project-specific file is supplied. Nearby voice uses Google Play services, so it requires devices with compatible Play services even though it does not require internet during a session.

### Android closed testing release

The version currently in Play review is **1.3.3 (version code 8)**. A local follow-up is **1.3.4 (version code 9)** and has not been uploaded. It verifies that Supabase restored a signed-in session before leaving the Google/email sign-in screen, and reports when authentication succeeds but the session cannot be resumed. Build a signed Android App Bundle with `cd android && ./gradlew bundleRelease`; release signing reads `~/.talkwave-keys/keystore.properties` and keeps the upload key outside the repository. Before uploading a build that includes the protected TURN endpoint, apply the Supabase migrations in timestamp order and deploy `supabase/functions/turn-credentials/index.ts`. Then upload `android/app/build/outputs/bundle/release/app-release.aab` to the Play Console **Closed testing** track, add release notes from `android/release-notes/en-US/default.txt`, review the generated Play pre-launch report, and roll out to the closed-test list. Keep signing keys, passwords, and TURN secrets out of Git.

There is also a separate SwiftUI project at `native/TalkwavePTT/TalkwavePTT.xcodeproj` for iPhone, iPad, and Mac. See [native/README.md](native/README.md) for its dependencies and build notes.

## Project map

- `index.html`, `styles.css`, `app.js` — web interface and push-to-talk behavior.
- `backend.js` — Supabase Realtime, presence, WebRTC signaling, audio links, and TURN credential loading.
- `config.js` — public client configuration and invite-link base URL.
- `supabase/functions/turn-credentials/index.ts` — issues short-lived Cloudflare TURN credentials.
- `supabase/migrations/` — server-enforced channel membership, lock/removal, device-key recovery, and account functions.
- `docs/release-security.md` — release checks, security review, and known validation limits.
- `monitor/` — optional Cloudflare Worker status page and uptime checks.
- `analytics.js` — website-only Cloudflare Web Analytics integration.
- `android/`, `ios/` — Capacitor native projects.
- `native/` — separate SwiftUI app.
- `privacy/`, `terms/`, `download/` — public product pages and documentation.

## Privacy

Talkwave-PTT does not record voice or keep a message history. Voice is transmitted live only while push-to-talk is active. The [Privacy Policy](privacy/index.html) describes the information used by the app and its service providers; the [Terms of Use](terms/index.html) explain channel codes, service availability, and acceptable use.

The optional uptime monitor checks the website and backend every five minutes and retains up to 24 hours of checks in Cloudflare KV. Its configuration and deployment notes are in [monitor/README.md](monitor/README.md). GitHub issue creation is optional and requires a Worker secret; it is off unless that secret is set.
