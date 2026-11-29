# Testing

Everything here runs against a **local** copy of the backend. Never run test accounts or scripts against the live Supabase project.

## 1. Quick checks

```sh
npm run check      # syntax-check the web and build scripts
npm run build      # build www/ for the live project
```

Android: `cd android && ./gradlew lintRelease assembleRelease bundleRelease` (expect 0 lint errors).
Swift app: `xcodebuild -scheme TalkwavePTT -destination 'generic/platform=iOS' CODE_SIGNING_ALLOWED=NO build` (also `generic/platform=macOS`).
Capacitor iOS: `cd ios/App && xcodebuild -project App.xcodeproj -scheme App -destination 'generic/platform=iOS' CODE_SIGNING_ALLOWED=NO build`.

## 2. Local backend

See [local-testing.md](local-testing.md). In short: Docker Desktop running, `npx supabase start`, then use the publishable key from `npx supabase status`.

## 3. Server security tests

```sh
LOCAL_SUPABASE_KEY=<publishable key> npm run test:security
```

`scripts/security-test.mjs` (26 checks) creates throwaway accounts on the local stack and verifies:

- signed-out users cannot join rooms, read tables or delete accounts;
- the creator becomes host; members cannot read or change `rooms`/`room_members`, lock the room or remove anyone;
- short or guessed member keys grant nothing;
- locked rooms refuse outsiders but admit existing members;
- removed members cannot rejoin and lose Realtime access; the host cannot remove themself;
- the TURN rate-limit table is hidden, and credentials are limited to one per account per minute;
- a user can delete their own account.

`scripts/realtime-test.mjs` checks private channels: members receive broadcasts, an outsider is refused (`Unauthorized`), and an outsider's message never reaches members. Both scripts refuse to run against a non-local URL and exit non-zero on failure.

Live-server spot checks (no accounts created): RPCs, `rooms` and the TURN function return 401/404 without a session, and `/auth/v1/settings` reports `anonymous_users: false`.

## 4. End-to-end on the local backend

- **Two web users:** serve the local build (`npm run build:local`) and open it at `http://localhost:8010` and `http://127.0.0.1:8010` — different origins, so each keeps its own account. Create accounts with **New account**, join the same channel code, and transmit. Check that the listener shows `RX ◂ NAME` and `BUSY`, and that inbound audio packets increase (`backend.linkStats()`).
- **Android emulator:** `npm run build:local`, `./gradlew assembleDebug`, install, `adb reverse tcp:54321 tcp:54321`, sign in as `tester@talkwave.test` (password in `supabase/seed.sql`). Debug builds can be inspected through Chrome DevTools (`chrome://inspect`).
- **Background test:** join a channel on the emulator, press Home, turn the screen off (`adb shell input keyevent 223`, check `dumpsys power` shows `Asleep`), transmit from a web user once a minute for 7+ minutes, and confirm every transmission arrived.
- **Limits:** the emulator cannot open a WebRTC voice link to the Mac without TURN, and browser panes may block real microphones. Use a generated tone track for automated sends; test real voice on phones.

- **Phase 4 checks:** link health — every connected member shows `GOOD n MS` (`backend.linkHealth()`); member map — `adb emu geo fix <lon> <lat>` on the emulator plus sharing on, then open Member map on the web and check distance and direction both ways; dispatcher — on the web, hold `2` and check the app switches to channel 2 and opens the mic; power cycle — `dumpsys audio` shows no mode owner after power off and voice flows after power on.

## 5. Before each release

1. `npm run build` (not `build:local`) and confirm `www/config.js` points at the live project.
2. Run the security tests above.
3. Build Android, Swift and Capacitor iOS.
4. Install the release APK on two phones: sign in (Google and email), join a channel, talk both ways, lock one phone and confirm it still receives.
5. Sign in with the Play reviewer account on the release build.
