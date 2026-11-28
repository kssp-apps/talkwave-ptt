# Release process (Android / Google Play)

## Identifiers

- Package: `app.talkwave.walkie`
- Version: `android/app/build.gradle` (`versionCode`, `versionName`) — current **1.3.10 (code 15)**
- Release notes: `android/release-notes/en-US/default.txt`
- Upload key: read from `~/.talkwave-keys/keystore.properties` (outside the repo). Never commit keystores or passwords.

## Build

```sh
npm run build && npx cap sync
cd android && ./gradlew lintRelease assembleRelease bundleRelease
cp app/build/outputs/bundle/release/app-release.aab ../Talkwave-PTT.aab
cp app/build/outputs/apk/release/app-release.apk ../Talkwave-PTT.apk
```

Check the bundle points at the live project:
`unzip -p Talkwave-PTT.aab base/assets/public/config.js | grep supabase.co`

## Publish

1. Play Console → Test and release → **Internal testing** → Create new release (or Edit release).
2. Drop `Talkwave-PTT.aab` on "Drop app bundles here to upload".
3. Release notes, in this exact form:
   ```
   <en-US>
   …text from default.txt…
   </en-US>
   ```
4. Next → review (the "missing deobfuscation file" warning is expected) → **Save and publish**.
5. On the internal track: **Promote release → Closed testing → Closed testing - Alpha**, check rollout 100%, Next → Save.
6. **Publishing overview → Submit changes for review → Send changes for review.** Quick checks take up to 14 minutes; reviews usually take up to 7 days.

## Google sign-in fingerprints

Every signing certificate that installs the app needs an Android OAuth client (package `app.talkwave.walkie`) in Google Cloud project `talkwave-ptt`:

| Client | Certificate |
| --- | --- |
| Talkwave Android (debug) | local debug keystore |
| Talkwave Android (upload key) | upload key (sideloaded release APKs) |
| Talkwave Android (Play signing) | Play classical app-signing key (console value) |
| Talkwave Android (Play store) | SHA-1 `F5:4F:46:47:57:EA:98:01:EF:48:70:5A:E8:EC:CB:5F:94:E5:E9:F5`, read from the APK Play delivers |

To confirm Play's real certificate: Play Console → App bundle explorer → (version) → Downloads → **Signed, universal APK**, then `apksigner verify --print-certs <apk>`.

## Reviewer access

Play Console → App content → **Sign in details** lists the QA test account and instructions. That account must exist in Supabase (Authentication → Users), with email confirmed, and use the same password. Reviewers use email and password, not anonymous or Google sign-in.

## Supabase settings that must stay on/off

- Email and Google providers: **on**. Confirm email: **on**.
- Allow anonymous sign-ins: **off**.
- Apply migrations in timestamp order and deploy `supabase/functions/turn-credentials` (secrets `CF_TURN_KEY_ID`, `CF_TURN_API_TOKEN`) before releasing a build that depends on them.

## After release

Record the release in [release-security.md](release-security.md) and any problems in [issues-and-resolutions.md](issues-and-resolutions.md).
