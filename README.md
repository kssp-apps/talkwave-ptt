# Talkwave-PTT

Talkwave-PTT is a live push-to-talk walkie-talkie for the web, Android, iPhone, iPad and Mac. Hold the on-screen button, a volume key, a headset button or Space to talk to everyone in the same channel. Voice is live only: there is no recording, text chat or message history.

- Website: <https://kssp-apps.github.io/talkwave-ptt/>
- Android: Google Play (internal and closed testing), current version **2.1.7 (code 34)**, in review
- Mac: a Mac window running this web app; iPhone and iPad: SwiftUI app (both in `native/`, plus a Capacitor wrapper in `ios/`)

## Features

- **Channels (CHNL key):** one even list of your channels (number, name, code, TALK/LISTEN, delete; the small pencil in each box renames a channel or moves it to another code) and an **Add a channel** switch for **Create new** or **Join with code**. Share with the INVITE key.
- **Sign-in required:** Google or email and password. On Android, Google sign-in uses the system account sheet; returning accounts sign in with one tap, and **Cancel** opens the full account list. On the web, Google sign-in fills your display name from your Google profile.
- **Instant push-to-talk:** after a transmission the mic stays muted (nothing is sent) for 2 minutes, so the next press goes live in about 10 ms. On Android, **Instant talk** keeps it ready the whole time the radio is on and the app is on screen. Voice uses 10 ms Opus packets with error correction. See [voice and background](docs/voice-and-background.md).
- **Listens with the screen off (Android):** a foreground "Radio on" notification, wake and Wi-Fi locks, and an inaudible keep-awake tone keep the channel connected while the phone is locked.
- **Listen to several channels:** press **CHNL** and tap **LISTEN** on up to 5 other channels. They are joined receive-only (the mic is never attached), the display shows `RX ◂ NAME · ON CH 02`, and `+N` on the display shows how many extra channels you hear. You always talk on the selected channel, which has priority: other channels go quiet while it is busy or while you talk.
- **One speaker at a time:** the channel shows who is talking (`RX ◂ NAME`, BUSY); a turn ends on release or after 60 seconds.
- **Host controls:** the channel's creator is host and can lock new joins (CHNL screen or USERS) and remove members (USERS). Everyone sees the lock state; only the host can change it. The server enforces both; a removed account cannot rejoin.
- **Settings** (full-screen, in this order): Account (manage account, edit display name), Audio (sound effects and custom tones), Push to talk (volume key Down / Up / Off), Startup (restore radio power), Channels & backup, Nearby voice (Android), Help & legal (privacy, terms, support).
- **Backup:** channels, member keys and preferences save to `Documents/Talkwave/talkwave-backup.json`; restoring it on a new install keeps membership and can restore host control. Keep the file private: it contains channel access keys.
- **Android extras:** volume-key and headset push-to-talk, voice always out loud (loudspeaker, or a connected wired/Bluetooth headset; never the earpiece), SPKR key mutes and unmutes channel voice, experimental **Nearby voice** without internet ([design](docs/offline-radio.md)).
- **Teams (1.3.11–2.0):** nicknames and host-set team names, co-hosts, mute and listen-only members, private direct calls, session activity, emergency SOS, Talk from the notification, QR invites, first-run walkthrough, vibration, large text and high contrast.
- **Link health:** every member shows GOOD / FAIR / POOR with round-trip delay, packet loss and RELAY when voice uses TURN.
- **Member map (opt-in):** live location shared with your current channel while the radio is on, shown as a north-up radar with distance and direction. Broadcast only, never stored.
- **Desk console:** on screens 1024 px and wider with a mouse, the panels under the radio fill the screen height; swipe (or click the dots) to switch In channel ⇄ Member map and Activity ⇄ Keyboard.
- **Volume bar:** the slim bar under the display sets the volume of all app audio, 0 (mute) to 10. On Android it is the phone's own volume, both ways (bar and phone keys). It does not depend on the channel.
- **Direct PTT:** in USERS, hold the orange mic button next to a person to talk only to them; let go to return to the channel.
- **User menu (⋯ in USERS):** on your own row, set your name for that channel (everyone there sees it). On others: a private Nickname, and for hosts Mute, Role, Team Name and Remove. A removed person can come back: under the members, **Removed → SHOW → LET BACK IN**.
- **Scan to join:** in CHNL → Join With Code, the QR icon inside the code field opens a camera viewfinder in place; an INVITE QR code fills in the code and joins. The camera runs only while the viewfinder is open. **From photos** under the viewfinder reads the QR from a picture on the phone (a shared invite image or a screenshot); it also works when the camera is not allowed.
- **Home screen widget (Android):** power, channel keys, status and tap to talk; opacity in Settings → Widget.
- **Reorder channels:** drag the ⠿ grip on the Channels screen (or use the arrow keys on it).
- **Dispatcher keys:** on a computer, hold 1–9 to talk on that channel.
- **Beginner guide:** Settings → Help & legal → How to use Talkwave ([docs/user-guide.md](docs/user-guide.md)).
- **Layouts:** phone, foldable, tablet, desktop console and car console. On desktop, the Channels, In channel and Keyboard panels sit evenly under the radio.

## How it works

- **Web app:** static files (`index.html`, `styles.css`, `app.js`, `backend.js`) hosted on GitHub Pages. Android and the Capacitor iOS app package the same files.
- **Supabase:** Auth (Google and email), Postgres tables for channel membership, locks and removals, and private Realtime channels for presence, talk signals and WebRTC signaling. Migrations in `supabase/migrations/` define tables, row-level security and the RPCs `join_room`, `set_room_lock`, `remove_member`, `is_room_member`, `delete_my_account` and `claim_turn_credential_slot`. Anonymous sessions are rejected (`require_account()`), and anonymous sign-ins are disabled on the live project.
- **Voice:** WebRTC peer-to-peer. Google STUN finds direct routes; when that fails, the `turn-credentials` Edge Function issues short-lived Cloudflare TURN credentials (signed-in users only, one request per account per minute).
- **Secrets:** the app contains only the Supabase URL and publishable key (`config.js`). Cloudflare TURN keys live in Supabase function secrets; signing keys live in `~/.talkwave-keys/`. Never commit a service-role key, OAuth client secret, TURN token or keystore.
- **Monitoring:** Cloudflare Web Analytics on the website, and an optional uptime Worker in `monitor/`.

Display names, channel lists, member keys and preferences are stored on the device (and in the optional backup file). Supabase stores account credentials and channel membership. Voice is never written to the database.

## Develop

### Web

```sh
npm install
npm run build          # builds www/ for the live project
python3 -m http.server 8000 --directory www
```

Open <http://localhost:8000>. Sign-in needs `http://localhost:8000` in Supabase → Authentication → URL Configuration. To use a local backend instead, see below.

### Local backend (no live data)

With Docker Desktop running:

```sh
npx supabase start                                  # local Supabase with all migrations + test user
LOCAL_SUPABASE_KEY=<publishable key> npm run build:local
```

The test user is `tester@talkwave.test` (password in `supabase/seed.sql`). Full steps, including the Android emulator: [docs/local-testing.md](docs/local-testing.md). Run `npm run build` again before any release.

### Android and iOS (Capacitor)

```sh
npm run sync
npm run android        # opens Android Studio
npm run ios            # opens Xcode
```

Release builds and Play publishing: [docs/release-process.md](docs/release-process.md).

### SwiftUI app

`native/TalkwavePTT/TalkwavePTT.xcodeproj` for iPhone, iPad and Mac. See [native/README.md](native/README.md).

## Test

```sh
npm run check                                            # syntax checks
LOCAL_SUPABASE_KEY=<publishable key> npm run test:security  # 26 server checks + private-channel check
```

End-to-end, background and pre-release checks: [docs/testing.md](docs/testing.md).

## Documentation

| File | Contents |
| --- | --- |
| [docs/user-guide.md](docs/user-guide.md) | Beginner guide / SOP (same as the in-app guide) |
| [docs/voice-and-background.md](docs/voice-and-background.md) | Push-to-talk path, latency settings, screen-off listening |
| [docs/testing.md](docs/testing.md) | Security tests, end-to-end and background tests, release checklist |
| [docs/local-testing.md](docs/local-testing.md) | Running the backend locally with the emulator and web |
| [docs/release-process.md](docs/release-process.md) | Building, publishing to Play, Google sign-in fingerprints, reviewer access |
| [docs/release-security.md](docs/release-security.md) | Release history and security review |
| [docs/issues-and-resolutions.md](docs/issues-and-resolutions.md) | Problems found, causes and fixes |
| [docs/offline-radio.md](docs/offline-radio.md) | Android Nearby voice design |
| [monitor/README.md](monitor/README.md) | Optional uptime Worker |

## Project map

- `index.html`, `styles.css`, `app.js` — interface, push-to-talk, settings, keep-awake.
- `backend.js` — Supabase client, Realtime, WebRTC links, low-latency audio, TURN credentials.
- `config.js` — public Supabase URL and publishable key, invite-link base URL.
- `supabase/migrations/`, `supabase/functions/turn-credentials/` — server rules and TURN function.
- `supabase/config.jsonc`, `supabase/seed.sql` — local backend and test user.
- `scripts/` — build stamping, local-backend config, security tests.
- `android/`, `ios/` — Capacitor projects (`android/app/src/debug/` allows HTTP to localhost in debug builds only).
- `native/` — SwiftUI app.
- `privacy/`, `terms/`, `download/` — public pages.
- `monitor/` — uptime Worker.

## Privacy

No voice recording or message history. On Android, Instant talk (default on) keeps the mic open but muted while the radio is on and the app is on screen. Otherwise, in the web and Android apps the mic opens on the first press, stays muted for up to 2 minutes after release (also across channel switches), and closes immediately when the radio is turned off or the Android app goes to the background. If it was in use just before, the Android app reopens it muted when you come back, so the next press is instant. See the [Privacy Policy](privacy/index.html) and [Terms of Use](terms/index.html).
