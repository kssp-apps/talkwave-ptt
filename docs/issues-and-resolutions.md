# Issues and resolutions

A log of problems found while building and releasing Talkwave-PTT, what caused each one, and how it was fixed. Newest first. Versions refer to the Android app (`versionName` / `versionCode`).

---

## 1. Android app crashed when the radio was turned on in the background

- **Seen:** 28 Nov 2026, during screen-off testing (present since the foreground service was added).
- **Symptom:** turning the radio back on while the app was in the background (screen off, or from the notification) closed the app.
- **Cause:** Android 12+ refuses `startForegroundService()` while an app is in the background and throws `ForegroundServiceStartNotAllowedException`. `TalkwaveService.start()` did not catch it.
- **Fix (1.3.7):** `TalkwaveService.start()` catches the refusal, remembers the channel in `pendingChannel`, and returns `false`; `MainActivity.onResume()` starts the service as soon as the app is opened again. `AudioRoute.keepAlive` reports `{ running }` to the web layer.
- **Verified:** emulator, screen off → radio off → radio on: no crash, channel reconnects, service starts on reopen.

## 2. Phones stopped receiving voice after the screen had been off for a while

- **Seen:** 28 Nov 2026, real phones.
- **Symptom:** after some minutes with the screen off, transmissions from the other phone were not heard.
- **Cause:** Android pauses a hidden WebView's JavaScript completely (timers ran 0 times in 60 s on the emulator), even with the foreground service, wake lock and Wi-Fi lock. The Supabase Realtime heartbeat stopped, the server dropped the phone from the channel within about a minute, and it missed "talking" signals and new WebRTC offers.
- **Fix (1.3.7):**
  - While the radio is on, the app plays an inaudible 30 Hz tone at −60 dB (`keepAwake()` in `app.js`). Chromium does not pause pages that are playing audio. It stops when the radio is turned off.
  - Realtime heartbeats run in a Web Worker (`realtime: { worker: true, heartbeatIntervalMs: 15000 }` in `backend.js`; CSP allows `worker-src 'self' blob:`).
  - The WebView renderer runs at `RENDERER_PRIORITY_IMPORTANT`, and `MainActivity` resumes WebView timers in `onPause`/`onStop` while the radio is on.
- **Verified:** emulator with the screen off for 7 minutes received 7/7 transmissions about a second after each was sent; the user confirmed on real phones.
- **Note:** keeping the audio output active costs some battery while the radio is on. Phones with aggressive battery savers may still need Talkwave-PTT set to **Unrestricted** battery use.

## 3. Push-to-talk was slow to open the mic; beeps were garbled; the listener heard a delay

- **Seen:** 28 Nov 2026, real phones and web.
- **Symptom:** "OPENING MIC" on every press, a noticeable lag before going on air, broken start beeps, and late audio on the other side.
- **Cause:** the app opened the microphone (`getUserMedia`) on every press and closed it on release. On Android that took up to seconds on the emulator and switched the phone into call-audio mode mid-beep; the listener only started hearing once the new track was attached.
- **Fix (1.3.7):**
  - After a transmission the mic track stays attached but muted (nothing is sent) for 2 minutes (`MIC_IDLE_MS`), so the next press only unmutes it.
  - Voice uses 10 ms Opus packets (default 20 ms) with in-band FEC (`lowLatency()` SDP adjustment in `backend.js`), the sender is marked high priority, and the mic is requested with `latency: 0`. The receiver already used `jitterBufferTarget = 0`.
  - Web: audio is unlocked on the first tap, and a tab switch keeps the muted mic for the same window instead of closing it.
- **Verified:** press-to-air about 10 ms warm and about 90 ms cold on the emulator (was 5–6 s); a browser loopback call sends 100 packets/s (10 ms). The privacy policy and README describe the muted window.

## 4. Google sign-in did nothing in the Play Store version

- **Seen:** 28 Nov 2026 (1.3.6 from Play).
- **Symptom:** after choosing an account in the Google sheet the app returned to the login screen with no message. The sideloaded APK worked.
- **Cause:** Play re-signs the app with its own key. The SHA-1 of the certificate inside the APK Play delivers (`F5:4F:46:47:57:EA:98:01:EF:48:70:5A:E8:EC:CB:5F:94:E5:E9:F5`) was not registered as an Android OAuth client. The fingerprint copied from the Play Console app-signing page did not match the delivered APK. The plugin also reported the failure as a cancellation, so no error was shown.
- **Fix:** downloaded the signed universal APK from Play Console → App bundle explorer, read its certificate with `apksigner verify --print-certs`, and registered that SHA-1 in the Google Cloud OAuth client **Talkwave Android (Play store)**. No app release was needed.
- **Lesson:** always take the Play fingerprint from the delivered APK, not only the console page.

## 5. Saved sign-in sheet showed only some Google accounts

- **Seen:** 28 Nov 2026.
- **Symptom:** the dark "Choose a saved sign-in" sheet listed only accounts that had used Talkwave before, with no way to pick another.
- **Cause:** the fast path asks Credential Manager only for previously authorized accounts (`setFilterByAuthorizedAccounts(true)`), and Cancel ended sign-in.
- **Fix (1.3.7):** Cancel on the saved sheet now opens the full Google account list (all accounts, "Add another account"). Cancelling the full list returns to the login screen.

## 6. Google Play reviewers could not sign in

- **Seen:** 28 Nov 2026, during the security audit.
- **Cause:** the QA test account listed in Play Console → App content → Sign in details did not exist on the live Supabase project.
- **Fix:** the account was created in Supabase (Authentication → Users → Add user, auto-confirmed) with the same email and password as Play Console. Login confirmed on the release build.

## 7. Anonymous sign-ins were enabled on the live project

- **Seen:** 28 Nov 2026, security audit.
- **Risk:** anyone could create empty anonymous accounts. They could not join or manage channels (`require_account()` rejects anonymous sessions), but they add clutter and abuse potential.
- **Fix:** disabled **Allow anonymous sign-ins** in Supabase → Authentication → Sign In / Providers; confirmed `anonymous_users: false` in `/auth/v1/settings`. The app never uses anonymous sign-in, so review and normal sign-in are unaffected. Two empty anonymous accounts created by the probes remain in the user list and can be deleted.

## 8. Settings layout was uneven

- **Fix (1.3.7):** Account section added at the top (with **Edit display name**). Sections use one order (title, description, actions). Button rows are equal width (grid), Push to talk is three equal buttons, Channels & backup is three full-width buttons, and closed sections share one height. On desktop, the three console panels are equal width and height. Browsers wrap `<details>` content, so grid rules apply to inner `.settings-actions` rows, not the `<details>` element.

## 9. NFC channel pairing did not work on real phones

- **Fix (1.3.5):** removed entirely (HCE service, NFC permission, plugin and UI). Channels are shared with the Invite button.

## 10. Emulator could not open a voice link to a browser on the Mac

- **Context:** testing only. The emulator sits behind its own NAT, so without a TURN relay it cannot reach the Mac's WebRTC candidates. The local Supabase stack has no Cloudflare TURN credentials.
- **Workaround:** voice paths were tested between two browser users (`localhost` and `127.0.0.1` are different origins, so each keeps its own session); the emulator was used for presence, talk signals, background behavior and UI.

## 11. Local web server could not read the project folder

- **Context:** testing only. The preview server could not read `~/Documents` (macOS privacy protection), so the built `www/` folder is copied to a scratch folder and served from there.

## Mac app crashed on Intel after Google sign-in (28 Nov 2026)

- **Symptom:** the Mac app quit right after the Google sign-in window (SIGILL, MacBook Pro Intel, macOS 26).
- **Cause:** supabase-swift's `signInWithOAuth` checks for the main actor inside a completion handler that macOS calls on a background XPC queue.
- **Fix:** the app runs its own `ASWebAuthenticationSession` (`WebSignIn` in `RadioModel.swift`) and passes the callback URL to `auth.session(from:)`.

## Mac sign-in prompt showed the Supabase project address (28 Nov 2026)

- **Symptom:** "TalkwavePTT wants to use nhzwbqpwuqpwnzysxbkw.supabase.co to sign in".
- **Fix:** sign-in now starts at `https://kssp-apps.github.io/talkwave-ptt/auth/google/`, which forwards the same query to Supabase only for `provider=google` and `redirect_to=talkwave-ptt://auth-callback`. The app is now named Talkwave-PTT (`PRODUCT_NAME`), so the prompt reads "Talkwave-PTT wants to use kssp-apps.github.io".

## Mac layout looked like the phone (28 Nov 2026)

- **Fix:** on wide windows the SwiftUI app uses the web desktop layout: base station (grille, display, tall talk key) with a three-panel tray underneath.

## Mac asked for the login keychain password (28 Nov 2026)

- **Symptom:** "Talkwave-PTT wants to use your confidential information stored in supabase.gotrue.swift in your keychain".
- **Cause:** the Mac app is ad-hoc signed, so each new build looks like a different app to the login keychain.
- **Fix:** on macOS the session is stored in the app's sandbox container (`SandboxSessionStorage`, file mode 0600). iPhone and iPad keep the keychain. A Developer ID–signed build could move back to the keychain.

## Android: mic reopened on presses, missing beeps, sign-in stuck (28 Nov 2026, 1.3.8)

- **Symptoms (Play 1.3.7 on a Galaxy S25 Ultra):** "OPENING MIC" on many presses, laggy press, beeps missing, Google sign-in stuck on "Opening Google…". The emulator could not reproduce them, and the phone could not be connected for live debugging.
- **Causes found in code:** a tap released before the mic was ready closed the mic at once; returning from the background always started cold; beeps were dropped when Android had paused the page's audio; the keep-awake tone shared the beep audio context; the Google quick sheet could wait forever.
- **Fixes:** quick taps keep the mic warm; the mic reopens muted when the app returns if it was in use; beeps resume audio first and are louder; keep-awake tone has its own audio context; Google quick sheet times out after 10 s into the full sheet (60 s overall fallback); `connect()` ignores calls with no channel.
- **Diagnostics:** Settings → Help & legal → Copy diagnostics (press, mic and beep timings; no audio or names).
- **Verified on emulator:** first press 321 ms, warm presses 0 ms, warm after background return. Not yet verified on the phone.

## Channels with 3+ members: beeps but no voice, line stuck busy (28 Nov 2026, 1.3.9)

- **Symptoms:** in a channel with more than two people, a member could transmit and hear the beeps but not the other person's voice; sometimes a member couldn't transmit although nobody was talking.
- **Causes:** incoming voice played through one `<audio>` element per member, and Android/browsers can refuse to start a new element when a link is created or repaired without a recent tap (screen off, background, someone joining later); the beeps kept working because they use an already-running Web Audio context. Separately, if a "stopped talking" broadcast was lost, everyone else kept that person as the speaker for 65 s.
- **Fixes:** incoming voice now plays through one shared Web Audio context (element kept attached but muted), with a watchdog that resumes playback; the speaker repeats the "talking" signal every 1.5 s, listeners drop a silent speaker after 4 s, the stop signal is sent twice, and a stop is accepted even during a presence resync.
- **Verified:** 4 web clients on the local backend: all 12 links connected, every speaker heard by all three listeners at full level, a lost stop clears in 4 s (was 65 s), a 9 s transmission stays shown past 4 s, simultaneous presses resolve to one speaker. Then 2 Android emulators + 4 web clients (6 members, 15 links) through a local coturn relay: each emulator heard by all five others, web speakers heard on both emulators, and an emulator with the screen off and the app in the background played voice over a link created while it was locked.

## Old channel left subscribed after a quick switch (28 Nov 2026, 1.3.9)

- **Symptom (found while testing multi-channel listening):** switching channels while a connection was still starting could leave the old channel subscribed in the background; the member then appeared in the old channel and its app could end up on the wrong one.
- **Fix:** every `connect()` gets a number and stops as soon as a newer one starts; a subscription that completes for a room already left is removed. Verified: 7 rapid switches leave exactly one subscription, on the right channel.

## Joining mid-transmission showed READY for up to 1.5 s (28 Nov 2026, 1.3.9)

- **Found in the bug sweep:** someone who switched to a channel while a person was talking heard the voice at once but the display said READY (and the talk button was free) until the speaker's next heartbeat.
- **Fix:** a speaker re-announces "talking" as soon as presence shows a new member. Retest: speaker shown after 202 ms, voice after 244 ms, talk button BUSY.

## Receive-audio sweep results (local backend, 28 Nov 2026)

| Scenario | Result |
| --- | --- |
| First (cold) press, 3 listeners | audio 45–50 ms after the press, 5 s continuous, 0 gaps |
| Quick handover (release → other presses 16 ms later) | next speaker heard 34 ms after pressing |
| Speaker closes the app mid-transmission | line freed immediately |
| Listener turns radio off/on mid-transmission | silent while off; voice back 176 ms after on, speaker shown 655 ms |
| Listened channel | 52 ms start, 4 s continuous, 0 gaps; muted while own channel busy |
| Switch to the listened channel mid-transmission | voice back 244 ms |
| Speaker switch off/on while receiving | 128 → 0 → 128 |
| Android emulator receiving | 5 s continuous, 0 gaps |
| Server security tests | 27/27 pass |

Times are on one machine; real phones add audio hardware and network time.

## Google sign-in stuck after choosing an account on a Galaxy S25 Ultra (28 Nov 2026, 1.3.10)

- **Symptom:** the account list opened, but after choosing an account the app stayed on "Opening Google…"; the quick one-tap sheet showed no accounts.
- **Cause (from the code; the phone could not be connected for live logs):** the app made two Credential Manager requests in a row — a quick sheet limited to accounts already used with the app (empty after a reinstall) and then the full list from inside the first one's error callback. On Samsung phones (Credential Manager shared with Samsung Pass) the second result could fail to come back, and nothing recovered.
- **Fix:** one request that lists every Google account on the phone (one tap for a returning account); Google's full sign-in screen only when the phone has no usable account; a new tap cancels a request that never answered; 20 s after returning to the app without an answer the request is cancelled with a clear message. Every step is logged ("google: …") and **Copy diagnostics** is now on the sign-in screen.
- **Verified on the emulator:** steps logged, no-account case opens Google's sign-in, Back returns `TYPE_USER_CANCELED` to the app. Not yet verified on the S25.

## Google account sheet never answers on a Galaxy S25 (30 Nov 2026, 2.0.7)

- **Symptom:** "Opening Google…", then "Sign-in request canceled by Talkwave-PTT". The log stops at `google: account sheet`.
- **Cause:** not known; the phone could not be connected. The sheet did not answer and the app cancelled the request after 60 s.
- **Fix:** give up after 25 s, use Google's full sign-in screen on the next tap, and offer **Google in browser** (PKCE, returns to `app.talkwave.walkie://auth-callback`, which must be in Supabase Redirect URLs).
- **Not yet verified:** a real sign-in through the browser, and the S25 itself.

## Voice lag after a short break in the stream (30 Nov 2026, 2.0.6 and 2.0.7)

- **Symptom:** up to about a second of lag for several talks after direct talk, or after the mic closed and reopened.
- **Cause:** a break under about 2 s in the packet stream is read as network delay by the listener's jitter buffer.
- **Fix:** links carry a generated silent track (with a running source) instead of nothing; the idle mic is detached only after 2 quiet minutes.

## Mac app: inner screens broken or blank (30 Nov 2026)

- **Symptom:** inner screens blank, clipped or unpadded on Mac; far fewer features than the website.
- **Cause:** iPhone-style NavigationStack, Form and List inside Mac sheets. Fully blank screens were reported but not reproduced.
- **Fix:** the Mac app is now a WKWebView window on the published web app (`native/TalkwavePTT/TalkwavePTT/MacApp.swift`); Google sign-in uses the system sheet (`talkwave-ptt://auth-callback`). iPhone and iPad keep SwiftUI with rebuilt screens (`Screens.swift`), a talking heartbeat, link ids, member roles and direct-talk filtering (compiled, not yet run).
- **Not yet verified:** a real Google sign-in, backup files, Intel Macs.

## Voice on the earpiece, or lost, from the widget (30 Nov 2026, 2.0.8)

- **Symptom:** on Android, incoming voice sometimes played on the earpiece or not at all, mostly from the widget.
- **Cause:** the web view changes the call audio device when the mic opens or closes, and the phone falls back to the earpiece.
- **Fix:** the earpiece route is gone. While the radio is on, listeners put voice back on the loudspeaker (or a connected headset). SPKR now mutes and unmutes channel voice. Switching the radio on never changes the phone's volume.
- **Found while testing and fixed:** switching the radio off crashed (listeners removed through another `AudioManager`); SOS alarm followed the beep volume; Nearby mode ignored mute and the volume keys, and its member list arrived as text (also in 2.0.7); closing CHNL with Esc after adding a channel created another one (also in 2.0.7).
- **Back key:** closes the open panel, otherwise sends the app to the background with the radio on (up to 2.0.7 it closed the app and switched the radio off).
- **Volume bar:** now the phone's own media volume for all app audio, not per channel; *Volume per channel* is gone. In call audio mode Android gives the volume keys to the call volume while voice is media audio, so the app moves media volume itself. An SOS is played at 70% or more and the volume is put back.
- **Removed:** reading names aloud.
- **Verified on the emulator:** 36 regression checks; upgrade from 2.0.7 with the earpiece chosen. Voice delay is the same as 2.0.7 there (both vary, 115 to 600 ms, an emulator effect); browser to browser it is 51 to 58 ms over 12 talks.
- **Not yet verified:** a real earpiece phone (S25), Bluetooth and wired headsets, Nearby voice between two phones.

## A member stays on LINKING… although their app works (1 Dec 2026, 2.0.9)

- **Symptom:** after a short connection blip (member left and joined), their row stayed on **LINKING…** with no voice. Radio off and on did not help; only restarting the app on the stuck device did. In 2.0.8 and earlier.
- **Cause:** signals from each person are handled one at a time. Browsers never finish a WebRTC step (`setRemoteDescription`, `createAnswer` and others) whose link is closed meanwhile, so one drop in the middle of a step blocked every later signal from that person, including repairs.
- **Fix (`backend.js`):** closing a link ends its unfinished steps, and the answering side starts clean when a link never came up or failed. The talk and playback path is unchanged.
- **Verified locally:** forced blips during four setup steps: stuck for 45 s before, linked again in 5 s after. Hung steps on the answering side: stuck before, linked again in about 10 s after. 36 emulator regression checks.
- **Not yet verified:** the S25 and iPad where it was seen (no logs from them, so the cause there is inferred), Safari.

## Beeps still loud in a headset (2 Dec 2026, 2.1.2)

- **Seen:** on your phone with 2.1.1, receiving beeps in the headset were still very loud.
- **Likely cause:** 2.1.1 only lowered beeps when Android listed the headset as a call device. Earbuds that Android lists only as media devices were treated as the loudspeaker, so beeps played at full level.
- **Fix (`app.js`, `AudioRoutePlugin.java`, `index.html`):** no beeps at all while a Bluetooth or wired headset is in (also off screen with SPKR picked, since sound goes to the headset then). The route report now also counts media-only Bluetooth earbuds and hearing aids as a headset; routing is unchanged. The SOS alarm still sounds.
- **Measured (emulator, vs 2.1.1):** first press off screen 70 ms (104 ms), later presses median 48 ms (52 ms), voice heard 183 ms on screen (178 ms), 159 ms off screen (161 ms).
- **Not yet verified:** a real headset.

## Headset voice, quiet beeps and faster first press (2 Dec 2026, 2.1.1)

- **Asked:** beeps hurt in a headset; voice should play only in a connected headset, with a way to switch to the loudspeaker; the first talk press off screen was slow.
- **Change (`AudioRoutePlugin.java`, `app.js`, `index.html`, `styles.css`):**
  - Voice goes to Bluetooth first, then a wired headset, then the loudspeaker, unless the user picks Loudspeaker (speaker key tap, or Settings → Audio). A new headset resets the choice to Headset.
  - Speaker key: tap switches headset/loudspeaker (mute/loudspeaker with no headset), long press mutes. Key and screen tag show a Bluetooth or headset symbol, or SPKR/MUTE.
  - Beeps are capped at a low level while a headset is in use; the loudspeaker beep setting is kept.
  - Off screen, the mic opens without echo cancellation, which skips a slow setup step.
- **Measured (emulator, vs 2.1.0):** first press off screen 104 ms (208 ms); later presses about 52 ms; voice heard by the listener 178 ms on screen (183 ms), 161 ms off screen (120–204 ms); listener buffer 65–96 ms.
- **Limit:** off screen the phone is in normal audio mode, so the Loudspeaker choice applies on screen only (call mode off screen is ruled out).
- **Not yet verified:** real Bluetooth and wired headsets, Android 11 and older (speakerphone/SCO path).

## Alarms skipped and Android Auto "on call" with the radio on (2 Dec 2026, 2.1.0)

- **Symptom:** on a Galaxy Z Fold 8 and S25 Ultra, Samsung Clock skipped the morning alarm while the radio was on ("unable to play during call"). Android Auto showed an ongoing call and music would not play.
- **Cause:** from 2.0.6 the app held call audio mode (`MODE_IN_COMMUNICATION`) the whole time the radio was on, including off screen.
- **Fix (`CarVoice.java`, `AudioRoutePlugin.java`, `MainActivity.java`, `OfflineRadioPlugin.java`, `app.js`):** call mode is held only while the app is on screen, in nearby mode (its voice uses the call stream), and in Android Auto while voice flows. Off screen the phone returns to normal mode 1.5 s after leaving the app. Received voice is media audio, so listening is unaffected.
- **Trade-off (accepted):** the first press after leaving the screen takes 290 to 360 ms instead of about 35 ms while the mic is set up again; later presses 33 to 38 ms. Off screen the phone's mic is used even with a Bluetooth headset. An alarm-time tracker was considered and rejected.
- **Verified on the emulator:** normal mode off screen, call mode on screen, an alarm rang at full sound with the radio on, no added delay on screen. The emulator's Google Clock rings even in call mode, so it cannot reproduce the Samsung bug.
- **Not yet verified:** Samsung Clock and Android Auto on a real phone, a Bluetooth headset off screen, nearby mode with an alarm.
- **Also in 2.1.0:** invite links open the Android app when it is installed (see release-process.md, "Invite links that open the app"); alone in a channel the display shows **NO ONE ELSE HERE · TAP INVITE** and **ONLY YOU** (app and widget); the widget's starting look (also its preview in the widget list) shows the TALK key instead of a second power key.
- **Rollback:** if it fails, rebuild 2.0.9's code (commit `6281e2a`) with a higher version code, since Play does not accept a lower one.

## Emulator closes during voice tests (30 Nov 2026)

- **Cause:** the emulator's Mac audio driver deadlocks when mic and speaker start or stop together; its watchdog then ends it.
- **Fix:** run it without Mac audio: `emulator -avd <name> -audio none -no-snapshot`. Voice levels can still be read with `talkwaveBackend.voiceLevels()` (idle noise reads 1).
