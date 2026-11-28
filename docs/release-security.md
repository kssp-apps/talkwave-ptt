# Release and security review

## Android closed-test candidate

- Version name: `1.3.3`
- Version code: `8`
- Package: `app.talkwave.walkie`
- Artifact: `android/app/build/outputs/bundle/release/app-release.aab`
- Track: Google Play Console **Closed testing**
- Release notes: `android/release-notes/en-US/default.txt`
- Candidate bundle SHA-256: `f9c9684a3bfd2d316d2f8765a06e7ec5f5dae7ce2b118809bfe9a61634db3f1d`
- The top-right profile control opens a focused Account panel showing the current display name and an inline edit control, plus sign-in, sign-out, and account deletion. It does not open general Settings. Settings is a full-screen page with safe-area spacing and internal scrolling; the Account panel remains a compact dialog. On the web, a Google sign-in also fills the display name from the Google profile; a manually renamed name remains saved until the next Google sign-in.
- The upload signing configuration is read from `~/.talkwave-keys/keystore.properties`. The keystore and its passwords must remain outside this repository.

## UI follow-up awaiting approval

- Android emulator build: version `1.3.4` (code `9`), signed APK at `android/app/build/outputs/apk/release/app-release.apk`.
- Settings now opens as a full-screen page with a safe-area header/back button and scrolling sections. Account shows the current display name and provides an inline pencil editor.
- The Android app refreshes its embedded WebView cache once after app upgrades so updated web assets render.
- Google and email sign-in now confirm that Supabase can read back the signed-in session before the sign-in view closes. Empty or unavailable sessions keep the sign-in screen open with next steps instead of leaving the app in an ambiguous partial state. The browser Google callback awaits the same completion flow.
- Shared source updates web UI too. GitHub Pages deployment is intentionally waiting for the user's approval after reviewing the emulator.

Before the app build is rolled out, apply the Supabase migrations in timestamp order and deploy the matching TURN Edge Function. In particular, `20261128010000_authenticated_voice_access.sql` adds authenticated room authorization and the atomic TURN credential request limit. The Edge Function validates the bearer token with Supabase Auth and refuses anonymous sessions. Its gateway may keep JWT verification disabled; the handler performs the user check itself. Without the migration and function deployment, relay requests fail closed and use STUN fallback.

## Security changes in this release candidate

- Supabase room controls and private Realtime membership checks now call `require_account()`, preventing anonymous Auth sessions from using legacy host or member records.
- TURN credentials are issued only after Supabase validates a signed-in, non-anonymous user token.
- A database RPC limits TURN credential issuance to one request per account per minute across devices and function instances. TURN credentials expire after one hour. Rate-limit state is private, has row-level security enabled, and is deleted with the Auth account.
- The client sends the current user's access token to the TURN function and completes account setup before requesting relay credentials.
- Android's manifest disables app backup, and keeps the background radio service non-exported. Release signing configuration is external to the repository.
- NFC channel pairing was removed in 1.3.5 after it failed on physical phones; the HCE service, NFC permission and plugin are gone from the Android app.
- Android clears the embedded WebView cache once when the installed app version changes, then reloads the bundled page so new UI assets cannot be hidden by a cached index page.

## Review scope and checks

Review the Android manifest and native services, client-side HTML construction and escaping, authentication and room RPC call paths, Supabase migrations, TURN function, and checked-in configuration for credential exposure. Re-run the release checklist below for each candidate:

1. `npm run build`
2. `node --check app.js && node --check backend.js && node --check analytics.js`
3. `npm audit --omit=dev --audit-level=high`
4. `cd android && ./gradlew testReleaseUnitTest bundleRelease`
5. Inspect the generated bundle's package, version code, version name, and upload signature before Play upload.
6. In Play Console, inspect the Closed testing release summary and wait for the pre-launch report before inviting testers to install.

### Candidate results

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

### Deployment record

- Supabase migration `20261128010000_authenticated_voice_access.sql`: applied to the configured production project; SQL Editor returned success.
- TURN Edge Function: deployed to the configured project. An unauthenticated function test returned HTTP 401 with `sign in required`, as intended.
- GitHub Pages: version 1.3.3 web UI published from `main` at https://kssp-apps.github.io/talkwave-ptt/ after merge `ea6c80e`; live page verified to contain the focused Account panel and display-name control.
- Play Closed testing – Alpha: version 1.3.3 (code 8) uploaded and submitted for review. Play lists 12,565 supported phones and one warning about the absent deobfuscation file. Automated quick checks were still running after submission; approval and rollout are pending.
- Play App access: a temporary QA account was provided to Google reviewers with first-run display-name instructions. The optional Google/trusted-partner testing switch was left off. The password is not stored in this repository.

The npm audit requires access to the npm advisory service. A network failure means dependency vulnerability status is unknown; do not interpret an unavailable advisory check as a clean result. Apply and verify database migrations against the configured Supabase project before publishing the candidate. Play's pre-launch checks and physical-device testing complement, but do not replace, the source review.

## Known limits

- A local static review is not a formal penetration test or independent security audit.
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
