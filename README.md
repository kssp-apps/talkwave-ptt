# Talkwave-PTT

Talkwave-PTT is a live push-to-talk walkie-talkie for the web and native apps. Hold the on-screen button, a hardware key, or a supported headset button to speak to the people in the same channel. There is no text chat, voice recording, or message history in the app.

## What it does

- Create a channel with a random invite code, or join a channel with its code or invite link.
- Pair nearby Android phones by NFC to share a channel code, and remove saved channels from the channel manager.
- See who is online and who currently has the talk button held.
- The first active member is the channel host: they can lock new joins and remove current members from the Users list. Host controls pass to the next active member when the host leaves.
- RX/listening mode does not open or retain the microphone. Microphone access starts only when the user begins transmitting and is released when they stop.
- On the web app and Capacitor app, each launch begins with a required display-name setup prompt, prefilled with the saved name.
- Coordinate one speaker at a time across connected clients. A speaking turn ends when the button is released or after 60 seconds.
- Choose radio sounds and audio output, and use keyboard push-to-talk on desktop.
- On Android, use a configurable volume key or headset button for push-to-talk, switch between speaker and earpiece, and keep listening while the screen is off using the foreground notification.
- Use the Settings panel to adjust sound and tones, push-to-talk keys, nearby/NFC pairing, profile and saved channels, and radio startup behavior.
- On the Android app, opt into nearby voice mode to talk to nearby Android Talkwave devices without mobile data or internet. This mode uses local device radios and does not use Supabase or TURN while active.

Names, channel lists, and preferences are kept in local browser/app storage. There are no user accounts.

## How the services fit together

- The static web app is hosted on GitHub Pages.
- Supabase Realtime carries channel presence, talk-state updates, and WebRTC connection signaling. The app uses public broadcast channels and does not write chat or voice messages to a database.
- Voice uses WebRTC peer-to-peer connections. Google STUN servers help devices discover a route. When direct connections fail, the app requests short-lived Cloudflare TURN credentials from the `turn-credentials` Supabase Edge Function and can relay encrypted WebRTC audio through Cloudflare.
- The Supabase function keeps the Cloudflare TURN key ID and API token in Supabase function secrets. The app only contains the Supabase project URL and publishable key in `config.js`; never put a service-role or other secret key in client code.

The configured Supabase project, deployed site, and TURN integration are already set up for this project. The function expects `CF_TURN_KEY_ID` and `CF_TURN_API_TOKEN` secrets and a deployed function with JWT verification disabled, as described in `supabase/functions/turn-credentials/index.ts`. If TURN credentials cannot be fetched, voice falls back to STUN and may not connect on restrictive networks. Free-tier quotas and provider terms can change; check the provider dashboards for current usage.

### Android nearby mode (experimental)

The Android app has an opt-in **Nearby voice** mode in Radio settings. It uses Google Nearby Connections in cluster mode to find same-channel Talkwave phones and carries short G.711 μ-law voice frames directly between connected nearby devices. The app forwards packets across connected peers with duplicate suppression and a hop limit. No Talkwave server, cellular data plan, internet connection, Wi-Fi access point, Supabase Realtime, or TURN credentials are needed while nearby mode is active. Bluetooth and nearby-device permissions are requested when the user starts the mode; microphone permission is requested when they first transmit.

This is an experimental Android-only mode. Every device needs Google Play services and nearby radios enabled. It has not yet been validated for range, audio quality, battery use, or multi-hop behavior on a real-device group. Devices must already have the app installed; the browser and current Apple apps cannot join this nearby session. Bluetooth headsets can still be used for audio, while the nearby transport itself may use Bluetooth, BLE, or peer-to-peer Wi-Fi selected by Google Nearby. See [the offline radio design](docs/offline-radio.md).

Android phones with NFC can also share a channel by tapping together. Open **Settings**, expand **Pair a channel · NFC**, choose **Share current channel** on one phone, then choose **Scan to join a channel** on the other and hold the phones back to back. NFC only transfers the channel name and invite code; voice continues over the selected internet or nearby radio mode. NFC pairing requires both phones to have NFC enabled and Talkwave open.

The NFC share is available to scan for 45 seconds. Pairing stores the received channel on the receiving device and selects it; it does not start nearby mode automatically.

Channel codes are the only join control. Anyone who knows a code can join, so share it only with people you trust. The “one speaker” rule is coordinated by clients and is not enforced by an authenticated server.

Channel locking and member removal are available in the internet-connected web/Capacitor channel. The first active member is the host; the host can block new joins while at least one member remains connected. Existing members stay connected. Removing someone disconnects them from that active session. These controls use Supabase Realtime presence and broadcasts, do not replace account-based access control, and an evicted person can reconnect if the channel is open. They are unavailable in Android Nearby mode and in the separate SwiftUI app.

## Run the web app locally

From the project directory, serve the files over localhost:

```sh
python3 -m http.server 8000
```

Open <http://localhost:8000>. Localhost is treated as a secure context by browsers and allows microphone access after permission is granted. To run without the configured backend, clear `supabaseUrl` and `supabasePublishableKey` in `config.js`; demo mode can show the local microphone meter, but it cannot connect to other people.

## Build the Capacitor apps

The Capacitor projects package the web app for Android and iOS. After editing web files or `config.js`, sync the assets and native projects:

```sh
npm install
npm run sync
npm run android   # open the Android project in Android Studio
npm run ios       # open the iOS project in Xcode
```

The Android project includes a foreground listening service, screen-off listening support, volume-key and headset push-to-talk, and audio routing. Microphone access must be granted by the user. Background behavior depends on platform permissions and battery settings.

There is also a separate SwiftUI project at `native/TalkwavePTT/TalkwavePTT.xcodeproj` for iPhone, iPad, and Mac. See [native/README.md](native/README.md) for its dependencies and build notes.

## Project map

- `index.html`, `styles.css`, `app.js` — web interface and push-to-talk behavior.
- `backend.js` — Supabase Realtime, presence, WebRTC signaling, audio links, and TURN credential loading.
- `config.js` — public client configuration and invite-link base URL.
- `supabase/functions/turn-credentials/index.ts` — issues short-lived Cloudflare TURN credentials.
- `android/`, `ios/` — Capacitor native projects.
- `native/` — separate SwiftUI app.
- `privacy/`, `terms/`, `download/` — public product pages and documentation.

## Privacy

Talkwave-PTT does not record voice or keep a message history. Voice is transmitted live only while push-to-talk is active. The [Privacy Policy](privacy/index.html) describes the information used by the app and its service providers; the [Terms of Use](terms/index.html) explain channel codes, service availability, and acceptable use.
