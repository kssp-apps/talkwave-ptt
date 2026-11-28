# Release and security review

## Android closed-test candidate

- Version name: `1.3.2`
- Version code: `7`
- Package: `app.talkwave.walkie`
- Artifact: `android/app/build/outputs/bundle/release/app-release.aab`
- Track: Google Play Console **Closed testing**
- Release notes: `android/release-notes/en-US/default.txt`
- Candidate bundle SHA-256: `b5a4b041dd02a4f9e1d2b9547455496c670dec2e80b2499a7fe322fdbfb62c76`
- The upload signing configuration is read from `~/.talkwave-keys/keystore.properties`. The keystore and its passwords must remain outside this repository.

Before the app build is rolled out, apply the Supabase migrations in timestamp order and deploy the matching TURN Edge Function. In particular, `20261128010000_authenticated_voice_access.sql` adds authenticated room authorization and the atomic TURN credential request limit. The Edge Function validates the bearer token with Supabase Auth and refuses anonymous sessions. Its gateway may keep JWT verification disabled; the handler performs the user check itself. Without the migration and function deployment, relay requests fail closed and use STUN fallback.

## Security changes in this release candidate

- Supabase room controls and private Realtime membership checks now call `require_account()`, preventing anonymous Auth sessions from using legacy host or member records.
- TURN credentials are issued only after Supabase validates a signed-in, non-anonymous user token.
- A database RPC limits TURN credential issuance to one request per account per minute across devices and function instances. TURN credentials expire after one hour. Rate-limit state is private, has row-level security enabled, and is deleted with the Auth account.
- The client sends the current user's access token to the TURN function and completes account setup before requesting relay credentials.
- Android's manifest disables app backup, keeps the NFC HCE service bound to the NFC system permission, and keeps the background radio service non-exported. Release signing configuration is external to the repository.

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
- `node --check app.js`, `backend.js`, and `analytics.js` — passed.
- `./gradlew testReleaseUnitTest bundleRelease` — passed. Gradle reports no Android unit-test sources, so this is a successful task run without app-specific unit tests.
- `xcodebuild ... -destination 'generic/platform=iOS' CODE_SIGNING_ALLOWED=NO build` — passed after updating the SwiftUI client's TURN request to send its signed-in token.
- Release bundle signature verification — passed for `android/app/build/outputs/bundle/release/app-release.aab`.
- Gradle release lint — passed, with warnings: the local Android SDK tooling reports an SDK XML version mismatch, and lint reports Kotlin metadata 2.4.0 in the Nearby dependency where its parser expects 2.2.0. The bundle task still completes successfully.
- `npm audit --omit=dev --audit-level=high` — unable to reach `registry.npmjs.org` from this environment; dependency advisory status remains unverified.
- Credential-pattern scan of tracked source — no high-confidence private credential literals found. This is a targeted check, not a full history scan or a substitute for Gitleaks/TruffleHog.
- Emulator smoke test — the signed version 7 APK installed and launched on emulator `emulator-5560`; the Google/email sign-in screen appeared and the app process remained running without a fatal crash in the inspected log window. The second running emulator had a version 2 install signed by a different key, so Android refused the update; its data was left intact. Nearby voice, account sign-in, and radio audio were not validated in this smoke test.
- Play pre-launch checks — pending until the bundle is uploaded to the Closed testing track.
- The Supabase migration/function deployment and Play closed-test upload are completed only when their dashboard results are recorded below.

### Deployment record

- Supabase migration: pending
- TURN Edge Function: pending
- Play Closed testing – Alpha: pending

The npm audit requires access to the npm advisory service. A network failure means dependency vulnerability status is unknown; do not interpret an unavailable advisory check as a clean result. Apply and verify database migrations against the configured Supabase project before publishing the candidate. Play's pre-launch checks and physical-device testing complement, but do not replace, the source review.

## Known limits

- A local static review is not a formal penetration test or independent security audit.
- Android nearby voice and multi-hop forwarding need physical-device coverage for discovery, range, audio quality, battery use, and reconnect behavior. The browser and Apple app cannot join nearby sessions, and server-enforced channel locks/removal do not apply in nearby mode.
- Channel invite codes are shareable join credentials for unlocked channels. Per-channel device keys strengthen membership recovery, but backups contain those keys and must be kept private.
- TURN requests are limited per authenticated account. This does not provide a global service quota against many newly created accounts; monitor Cloudflare usage during closed testing.
- Free-tier service limits can change. Review Supabase, Cloudflare, and Play Console usage before expanding the test audience.
