# Release and security review

## 2.0.2 (code 19) — 28 Nov 2026

Sent to Closed testing – Alpha (100%) for Google review on 28 Nov 2026, replacing 2.0.1 (review restarted). Same features as 2.0.1, plus the tablet/unfolded (and web) console layout: grille, display and talk key in one even row with equal gaps at every size, big ◀ CH / CH ▶ keys and compact function keys. Phones unchanged. Checks: security tests 44/44, Android lint 0 errors; layout measured at 760–2560 px wide and at the unfolded foldable size.

## 2.0.1 (code 18) — 28 Nov 2026

Sent to Closed testing – Alpha (100%) for Google review on 28 Nov 2026 (2.0 had been approved and published on Alpha the same day). Direct calls from USERS (green phone to call, orange to hang up on both sides, calls stay open until END), slim volume bar under the display, drag-to-reorder channels, scan an invite QR to join, Android Auto (normal audio mode while the channel is quiet, call audio only while voice flows, steering-wheel buttons talk), wide layout with grille, display and talk key in one even row, styled scan button.

- **Permissions:** adds CAMERA (optional feature, used only while scanning an invite; frames never leave the phone) and a `<queries>` entry for the Android Auto connection provider. Play Data safety needs no change: camera images are not collected.
- **Direct calls:** a new `direct` broadcast tells the other member a call started or ended; receivers accept it only when addressed to them and, for a start, only from a present member. Voice still goes only to the called member (others' senders carry no track).
- **Checks:** security tests 44/44 and the private-channel test pass; npm audit 0 vulnerabilities; ESLint no real errors (only the browser speech API globals); Android lint 0 errors.
- **End to end (local backend, Android emulator + 2 web clients):** channel talk reached both web clients; Android → Bravo direct call: Bravo received audio, Charlie 0 bytes, both phones showed END; Bravo's reply reached Android only; hang-up from either side ended both; incoming direct call from Charlie showed "DIRECT · ONLY YOU HEAR"; volume bar set 40 % and back; reorder saved; presses live in 139 ms cold, 22–26 ms warm.
- **Not yet tested:** a real Android Auto car, and scanning a QR code with a real camera.

## 2.0 (code 17) — 28 Nov 2026

Sent to Closed testing – Alpha (100%) for Google review on 28 Nov 2026. Phase 4 and visual polish: TALKWAVE-PTT in capitals, title-case headings, header fits phones from 320 px and large system fonts. Link health per member, opt-in member map, dispatcher keys 1–9, in-app beginner guide. Fix: Android now returns the phone's audio to normal mode (clears the communication device) when the radio is turned off, and re-applies voice routing when it is turned on.

- **Location:** the `location` broadcast is sent only while the user has turned on sharing and the radio is on. Receivers accept it only from present, non-removed members and drop it after 3 minutes; it is never written to the database. Android now declares ACCESS_FINE/COARSE_LOCATION for all versions (foreground only, no background location). Play Data safety must list Location (approximate and precise) as collected, shared with other users, optional, not stored.
- **Checks:** security tests 44/44 and the realtime private-channel test pass; Android lint 0 errors (remaining warnings are icon/resource cosmetics, intended indefinite wakelock while the radio is on); ESLint shows no real errors (only the GIS `google` global).
- **End to end (local backend, emulator → web):** talk signal reached the web 173 ms after the press on a cold mic; warm presses opened the mic in 11–13 ms; 19.7 KB of live Opus received in 4 s; link GOOD at 3 ms; voice flows again after a radio power cycle. Map positions exchanged both ways (simulated GPS). 2.0 recheck: 5 presses, talk start and stop reached the web within ~15 ms each, 49.5 KB of live audio, warm mic 6–8 ms.

## 1.3.10 (code 15) — 28 Nov 2026

Released straight to Closed testing – Alpha (100%) and sent for review; internal testing stays on 1.3.9. 1.3.9 was approved for Alpha at 2:43 PM the same day. Adds the single-request Google sign-in with recovery and step diagnostics, and editing saved channels (pencil in the channel box: rename or change code).

## 1.3.9 (code 14) — 28 Nov 2026

Published to internal testing and promoted to Closed testing – Alpha (100%), sent for review (replaces 1.3.8 in review). Adds listening to up to 5 other channels (receive-only), the redesigned Channels screen (CHNL key) with the lock row also in USERS, shared Web Audio playback for incoming voice, talking heartbeat, and the stale-subscription fix. Verified with 4 web clients and 2 Android emulators on the local backend; security tests 27/27.

## 1.3.8 (code 13) — 28 Nov 2026

Published to internal testing and promoted to Closed testing – Alpha (100%), sent for review. Fixes: mic stays warm after quick taps and after returning to the app, beeps resume audio first and are louder, Google sign-in cannot hang, on-device diagnostics. Verified on the emulator; real-phone check pending.

## Current release

- Version: **1.3.7 (code 12)**, package `app.talkwave.walkie`
- Internal testing: published 28 Nov 2026. Closed testing (Alpha): 100% rollout, sent for Google review.
- Artifact: `android/app/build/outputs/bundle/release/app-release.aab` (copied to `Talkwave-PTT.aab`)
- Release notes: `android/release-notes/en-US/default.txt`
- Signing: upload key from `~/.talkwave-keys/keystore.properties` (outside the repo); Play App Signing re-signs delivered APKs. See [release-process.md](release-process.md) for the Google sign-in fingerprints.

## Security audit — 28 Nov 2026

- **Repository:** no secrets (service-role keys, TURN tokens, keystores, OAuth secrets) in tracked files; `npm audit` reports 0 vulnerabilities.
- **Server rules:** 26/26 checks pass in `scripts/security-test.mjs` (signed-out access, table access, host-only lock/remove, locked rooms, removed members, key guessing, TURN rate limit, account deletion). `scripts/realtime-test.mjs` confirms private channels reject outsiders and their messages.
- **Live project:** RPCs, tables and the TURN function refuse requests without a session. **Anonymous sign-ins disabled.** Play reviewer account created and confirmed working on the release build.
- **Client:** all user-provided text is escaped before rendering; CSP restricts scripts, connections and workers (`worker-src 'self' blob:` for the Realtime heartbeat worker).
- **Android:** backup disabled, services not exported, 0 lint errors; plain HTTP to localhost is allowed only in debug builds.
- **Open items:** two empty anonymous accounts created by the audit probes remain in Supabase Auth and can be deleted. Real-phone voice across networks is verified by the owner, not by automated tests.

Problems found and fixed are logged in [issues-and-resolutions.md](issues-and-resolutions.md).

Before the app build is rolled out, apply the Supabase migrations in timestamp order and deploy the matching TURN Edge Function. In particular, `20261128010000_authenticated_voice_access.sql` adds authenticated room authorization and the atomic TURN credential request limit. The Edge Function validates the bearer token with Supabase Auth and refuses anonymous sessions. Its gateway may keep JWT verification disabled; the handler performs the user check itself. Without the migration and function deployment, relay requests fail closed and use STUN fallback.

## Security changes in 1.3.x

- Supabase room controls and private Realtime membership checks now call `require_account()`, preventing anonymous Auth sessions from using legacy host or member records.
- TURN credentials are issued only after Supabase validates a signed-in, non-anonymous user token.
- A database RPC limits TURN credential issuance to one request per account per minute across devices and function instances. TURN credentials expire after one hour. Rate-limit state is private, has row-level security enabled, and is deleted with the Auth account.
- The client sends the current user's access token to the TURN function and completes account setup before requesting relay credentials.
- Android's manifest disables app backup, and keeps the background radio service non-exported. Release signing configuration is external to the repository.
- NFC channel pairing was removed in 1.3.5 after it failed on physical phones; the HCE service, NFC permission and plugin are gone from the Android app.
- Android clears the embedded WebView cache once when the installed app version changes, then reloads the bundled page so new UI assets cannot be hidden by a cached index page.

## Review scope and checks

Review the Android manifest and native services, client-side HTML construction and escaping, authentication and room RPC call paths, Supabase migrations, TURN function, and checked-in configuration for credential exposure. Re-run the checklist in [testing.md](testing.md#5-before-each-release) and the steps below for each candidate:

1. `npm run build`
2. `node --check app.js && node --check backend.js && node --check analytics.js`
3. `npm audit --omit=dev --audit-level=high`
4. `cd android && ./gradlew testReleaseUnitTest bundleRelease`
5. Inspect the generated bundle's package, version code, version name, and upload signature before Play upload.
6. In Play Console, inspect the Closed testing release summary and wait for the pre-launch report before inviting testers to install.

### 1.3.3–1.3.4 candidate results (history)

- `npm run sync` — passed; the web assets copied into Android match the reviewed `app.js` and `backend.js`.
- `node --check app.js`, `npm run build`, and `npm run sync` — passed after adding the focused Account panel.
- The profile control opens only the Account panel in the shared browser/Capacitor UI. That panel includes display-name editing; the general preferences menu stays separate. The web sign-in flow seeds the display name from the Google ID token and stored provider profile.
- `node --check app.js`, `backend.js`, and `analytics.js` — passed.
- `./gradlew testReleaseUnitTest bundleRelease` — passed. Gradle reports no Android unit-test sources, so this is a successful task run without app-specific unit tests.
- `xcodebuild ... -destination 'generic/platform=iOS' CODE_SIGNING_ALLOWED=NO build` — passed after updating the SwiftUI client's TURN request to send its signed-in token.
- Release bundle signature verification — passed for the rebuilt `android/app/build/outputs/bundle/release/app-release.aab`; the upload bundle is signed by the configured Talkwave-PTT upload certificate.
- Gradle release lint — passed, with warnings: the local Android SDK tooling reports an SDK XML version mismatch, and lint reports Kotlin metadata 2.4.0 in the Nearby dependency where its parser expects 2.2.0. The bundle task still completes successfully.
- `npm audit --omit=dev --audit-level=high` — unable to reach `registry.npmjs.org` from this environment; dependency advisory status remains unverified.
- Credential-pattern scan of tracked source — no high-confidence private credential literals found. This is a targeted check, not a full history scan or a substitute for Gitleaks/TruffleHog.
- Emulator check — version 1.3.3 (code 8) installed and launched on `emulator-5560`; tapping the top-right profile icon showed only the Account panel, with the signed-in test account, display-name change, sign-out, and delete actions. The emulator screenshot is `/tmp/talkwave-account-updated.png`. The second running emulator has a different signing key, so its app data was left intact.
- UI follow-up check — version 1.3.4 (code 9) built successfully, installed as a signed update preserving emulator data, and launched on `emulator-5560`. Full-screen Settings and inline Account name editing were visually checked; screenshots: `/tmp/talkwave-settings-page3.png` and `/tmp/talkwave-name-editor.png`. `node --check app.js`, `node --check backend.js`, `npm run sync`, and `git diff --check` passed. The Android image has no NFC or HCE features, so physical phone-to-phone NFC pairing remains unverified.
- Sign-in follow-up — the client now verifies the restored Supabase session before closing the sign-in panel for Google or email. The live Google provider and an independent email/password account were not exercised in this environment; verify them on the next closed-test build.
- Play pre-launch checks — pending completion of Google's review process.
- The Play Closed testing release was submitted for review; closed-test rollout is pending approval.

### 1.3.3 deployment record (history)

- Supabase migration `20261128010000_authenticated_voice_access.sql`: applied to the configured production project; SQL Editor returned success.
- TURN Edge Function: deployed to the configured project. An unauthenticated function test returned HTTP 401 with `sign in required`, as intended.
- GitHub Pages: version 1.3.3 web UI published from `main` at https://kssp-apps.github.io/talkwave-ptt/ after merge `ea6c80e`; live page verified to contain the focused Account panel and display-name control.
- Play Closed testing – Alpha: version 1.3.3 (code 8) uploaded and submitted for review. Play lists 12,565 supported phones and one warning about the absent deobfuscation file. Automated quick checks were still running after submission; approval and rollout are pending.
- Play App access: a temporary QA account was provided to Google reviewers with first-run display-name instructions. The optional Google/trusted-partner testing switch was left off. The password is not stored in this repository.

The npm audit requires access to the npm advisory service. A network failure means dependency vulnerability status is unknown; do not interpret an unavailable advisory check as a clean result. Apply and verify database migrations against the configured Supabase project before publishing the candidate. Play's pre-launch checks and physical-device testing complement, but do not replace, the source review.

## Known limits

- A local static review plus automated server tests is not a formal penetration test or independent security audit.
- Android nearby voice and multi-hop forwarding need physical-device coverage for discovery, range, audio quality, battery use, and reconnect behavior. The browser and Apple app cannot join nearby sessions, and server-enforced channel locks/removal do not apply in nearby mode.
- Channel invite codes are shareable join credentials for unlocked channels. Per-channel device keys strengthen membership recovery, but backups contain those keys and must be kept private.
- TURN requests are limited per authenticated account. This does not provide a global service quota against many newly created accounts; monitor Cloudflare usage during closed testing.
- Free-tier service limits can change. Review Supabase, Cloudflare, and Play Console usage before expanding the test audience.

### 1.3.7 (code 12) — 28 November 2026

Internal testing published; closed testing (Alpha) at 100% sent for Google review. Instant push-to-talk (muted mic kept between presses), 10 ms Opus packets, screen-off listening on Android (inaudible keep-awake tone, WebView kept at important priority, Realtime heartbeats in a worker), no crash when the radio is turned on from the background, Account section and symmetric Settings, anonymous sign-ins disabled on the live project, reviewer account created.

### 1.3.6 (code 11) — 28 November 2026

- Internal testing: published and available to internal testers.
- Closed testing – Alpha: promoted from internal testing at 100% rollout and sent for Google review.
- Includes: NFC pairing removed, one-tap Google sign-in for returning accounts with auth warm-up, on/off slider switches, Help & legal links in Settings.

### Member roles (2026-11-28)

- Supabase migration `20261128020000_member_roles.sql` (roles, mute, team names, `room_roster`): applied to the production project through the SQL Editor; it returned success. A signed-out call to `room_roster` is refused with "permission denied".
- Server tests in `scripts/security-test.mjs` cover who can set roles, mute and team names (44 checks pass on the local stack).
- Listen-only and mute are enforced by every member's app from the server roster, because voice goes directly between devices. The roster can only be changed through the host and co-host functions.
