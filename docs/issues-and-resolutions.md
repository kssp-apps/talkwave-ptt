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

## Silent first talks after turning the radio on; invite only copied (2 Dec 2026, 2.1.3)

- **Seen:** on your phone with 2.1.2, right after turning the radio off and on, pressing talk went on air at once, but the other person heard nothing for the first 7 seconds or more, for the first two talks. From the third talk it was fine. Separately, Share link in the invite only copied the text.
- **Cause, silent talks:** a press only checked that the channel was connected, not the voice links to the others. After radio on the channel is back within a second, but the voice links take a few seconds more (longer on mobile data), so the app went on air with no one linked.
- **Fix (`app.js`):** when no voice link is up yet, a press shows LINKING · KEEP HOLDING while the mic opens, and goes on air (start beep) the moment a link is up. If none comes up within 10 s it shows NO VOICE LINK · TRY AGAIN. It waits only when no link at all is up, so one member with a failing link can't slow every press. Copy diagnostics records how long the links took after radio on.
- **Measured (emulator, link setup slowed by 4 s to act like mobile data):** before, talk 1 said on air at 14 ms but was heard at 3,660 ms; after, it showed LINKING, went on air at 3.4 s and was heard 0.35 s later. Talks 2 and 3: heard in 90 to 160 ms (before 170 ms). With links already up, no change to press time.
- **Also seen, not fixed:** in 2 of about 20 emulator power cycles the links dropped and rebuilt about 7 s after radio on; not reproduced in 14 later tries. The new diagnostics line will show it if it happens on a phone.
- **Fix, invite (`app.js`, `index.html`, `styles.css`, `AudioRoutePlugin.java`):** the app's web view has no share sheet, so Share fell back to copying. Share now opens Android's share sheet (WhatsApp, Messages and others) with the QR code as an image (channel name and code under it) and the invite code. The web link is added only when **Share web link too** is ticked (off each time the dialog opens). On the web, browsers that can share files get the image too. Checked on the emulator: share sheet opens with image and text, link only when ticked, the image's QR code decodes to the invite link.
- **Not yet verified:** a real phone over mobile data, and sharing into WhatsApp itself.

## Nearby voice late and breaking up; volume bar dead on a headset (2 Dec 2026, 2.1.3)

- **Seen:** on your phones with 2.1.1, Nearby voice was late, broke up and lagged, no longer real time. With a Bluetooth or wired headset, the volume bar did not change the headset volume.
- **Cause, Nearby:** incoming voice was written to the speaker on the main thread into a half-second buffer. Each stall left voice further behind, and nothing ever caught it up, so the lag only grew.
- **Fix, Nearby (`OfflineRadioPlugin.java`):** incoming voice goes into a small queue played by its own thread, through a low-latency call-audio player. It keeps 40 ms in hand and drops back to that if voice piles up (more than 6 frames, or behind for 400 ms). Copy diagnostics shows Nearby counters (frames, dropped, breaks). Internet mode is untouched.
- **Cause, volume:** on screen with a headset the phone is in call mode, and the headset follows call volume, but the bar and keys only moved media volume.
- **Fix, volume (`AudioRoutePlugin.java`, `MainActivity.java`):** the bar and volume keys now set media and call volume together, on every output and in Nearby. A change made outside the app (keys off screen, headset buttons) moves the other volume to match.
- **Also fixed:** with media-only Bluetooth earbuds, the screen showed the Bluetooth symbol while voice was on the loudspeaker (2.1.2). Copy diagnostics adds a voice delay line.
- **Measured (emulator):** Nearby playback delay 82 to 102 ms steady (old player 470 to 490 ms), back to about 100 ms within a second after 300 and 600 ms stalls (old player stayed up to 490 ms behind). Internet, vs 2.1.2 measured the same day: first press off screen median 292 ms (283 ms), later presses median 57 ms (56 ms); voice heard 144 ms on screen (183 ms in the 2.1.2 test), 110 ms off screen (159 ms). Regression 36 of 36 (twice), server tests 44 of 44, ESLint 0 errors.
- **Not yet verified:** Nearby between two real phones, and a real Bluetooth or wired headset with the volume bar.

## Join from a QR picture (2 Dec 2026, 2.1.3)

- **Asked:** when the invite QR is already on the phone (a shared picture), let the scanner open the files to read it.
- **Change (`index.html`, `styles.css`, `app.js`):** a **From photos** button under the viewfinder opens Android's photo picker; the picture's QR is read with the same barcode reader and joins like a camera scan. If the camera is not allowed, the viewfinder stays open with "Camera not allowed · pick a QR picture".
- **Verified (emulator):** the shared invite picture filled in the code and joined; a picture without a QR showed "No TALKWAVE-PTT invite QR code in that picture".
- **Not yet verified:** a real phone; the camera-not-allowed path.

## Joined channel stuck on Connecting (3 Dec 2026, web)

- **Symptom:** on the web (iPad), a newly joined channel showed Connecting… for good, and the display tag read REMOVE.
- **Cause:** the server's `join_room` answered `removed`: the channel's host had removed this account earlier (a removal can't be undone). The app stopped trying, but the list still said Connecting… and the tag cut "Removed" to six letters; the reason was only a short notice.
- **Fix (`app.js`):** the display shows **REMOVED** / THE HOST REMOVED YOU (or **LOCKED** / LOCKED BY THE HOST), the tag **OUT**, and the channel list "Removed by the host" / "Locked by the host".
- **Verified in the browser** by simulating the server's answer. Live on the web after a push.

## Music changed when opening the app; no ducking for voice (3 Dec 2026, 2.1.5)

- **Symptom:** with music playing from another app on a Bluetooth headset, opening Talkwave made the music drop out and come back at another level and quality. When someone talked, the music stayed at full level over the voice.
- **Cause:** on screen the app switches the phone to call mode (for Instant talk). That moves a Bluetooth headset from its music link to its call link. Voice also never asked other apps to turn down.
- **Fix (`CarVoice.java`, `AudioRoutePlugin.java`):**
  - While another app plays music, a video, a podcast or directions, the screen stays in normal mode, like off screen, so the audio is the same in and out of the app. When that audio stops, call mode returns after 3 s (a quick pause or skip doesn't switch twice). Other apps' audio is told apart from Talkwave's own by its content type (Talkwave's web view sound is "unknown"); Android 11 and newer.
  - While voice flows (someone talks, or you do), Talkwave asks for ducking audio focus, so Android turns the other app down; it comes back when the channel goes quiet.
- **Verified on the emulator** (music player in a floating window over the app): normal mode while music plays; music ducked while voice is on and restored after; call mode back 3 s after pausing; normal mode again on resume; talking during music stayed in normal mode, on air 8 ms after the press.
- **Trimmed after 2.1.5:** the other-audio watcher runs on its own thread (it fires on every player start/stop, Talkwave's own voice too), and (briefly) ducking was only for someone else's voice. 2.1.6 keeps the thread and ducks for your own talk too, so full-volume music doesn't get into the mic on the loudspeaker (2.1.6 vs 2.1.5 off screen: 120/140/137/149 vs 120/174/180/132 ms). Off screen, 4 runs each: trimmed 153/150/113/132 ms vs 2.1.5 200/228/121/144 ms; 2.1.5 vs 2.1.4 was already even (104/129/108/147 vs 145/112/153/122).
- **Limits:** browser audio (YouTube in Chrome) is marked "unknown" like Talkwave's own, so it isn't detected: opening the app still switches to call mode then. With music playing, the Bluetooth headset's mic isn't used on screen (the phone's mic is, as off screen). Real Bluetooth headset not tested.

## Other apps couldn't play on the Bluetooth headset (3 Dec 2026, 2.1.4)

- **Symptom:** with a Bluetooth headset connected, other apps couldn't play audio on it while Talkwave was running, even with Talkwave not on screen.
- **Cause (`CarVoice.java`):** off screen the phone goes back to normal audio mode (2.1.0), but the release step ran only if the phone was still in call mode. The web view often puts the mode back to normal by itself when the mic closes, so the release was skipped and the app kept its call route (`setCommunicationDevice`). On a Bluetooth headset that keeps the headset's call link open, which blocks other apps' music.
- **Fix:** the release also runs in normal mode. A real phone call or ringing is still left alone. Radio off already released everything.
- **Verified on the emulator:** before, off screen showed our route client held in normal mode; after, none off screen, and on screen it comes back with call mode. The emulator has no Bluetooth, so a real headset is not tested.

## Music changes when the app opens (3 Dec 2026, real phone on 2.1.6; open, on hold)

- **Problem:** with music playing, bringing Talkwave on screen caused a short transition in the music.
- **Cause:** on screen the app opened the mic ahead of the first press (so the first press is instant). On a phone an open mic can change how other audio sounds; a Bluetooth headset moves to its call link.
- **Status:** on hold at the owner's request (don't touch the mic for now). 2.1.7 keeps 2.1.6 audio. The fix that was tried and reverted: Android tells the app when another app's audio plays (and again each time the app comes on screen). While it plays the mic isn't opened ahead, an idle open mic is closed, and after a talk the mic closes in 0.5 s. When the music stops, the mic warms again after 3 s.
- **Tradeoff of that fix:** the first press while music plays opens the mic at that moment, a short wait like off screen.

## Removed members could never come back (3 Dec 2026, 2.1.7 and web)

- **Problem:** once a host removed someone, that account could never join the channel again, even with the host's OK.
- **Resolution:** new migration 20261203000000_let_back_in.sql. The members list shows a Removed row under the members (hidden when nobody is removed) with a list and LET BACK IN. The removed person sees ASK THE HOST TO LET YOU BACK IN, and gets back in by tapping the channel or within 60 s. Also fixed: the row showed "0 people" because a CSS rule overrode `hidden`.
- **Status:** tested on local Supabase and the emulator. Migration applied to the live project (SQL Editor); web pushed in 405701b; 2.1.7 (code 34) uploaded to Play on 3 Dec, in review.

## Web Share invite always failed (2 Dec 2026, 2.1.3 web)

- **Cause:** the web Share read the QR picture with `fetch()` on a `data:` address, which the page's `connect-src` policy blocks, so every web share fell into the error path and only showed the invite code.
- **Fix (`app.js`):** the picture is decoded in the page (`atob`) instead of fetched. Phone browsers get the share list with the QR picture; desktop browsers without a share list copy the invite text and the QR picture together (`ClipboardItem`), or the text only where pictures can't be copied.
- **Verified in the browser:** share data holds the text and the 21 KB picture; the desktop copy holds text/plain and image/png; From photos joined from an invite picture; with the camera blocked the viewfinder stays open for a picture.
- **Then (3 Dec):** Safari, Firefox and Windows Chrome have no built-in QR reader, so the QR icon and From photos were hidden there. Now the jsQR library (`vendor/jsQR.js`, 1.4.0, Apache-2.0) is loaded the first time it's needed in those browsers; Android and Chrome keep their built-in reader. Checked with the built-in reader hidden: a tilted QR in a 3000×4000 photo joined, a picture without a QR showed the message, a camera frame reads in 24–45 ms. Real Safari and Firefox not tested.
- **Android:** not affected (it uses Android's own share); the built 2.1.3 AAB does not include this change.

## Echo cancellation off everywhere (2 Dec 2026, 2.1.3)

- **Asked:** remove echo cancellation so the listener's delay is less.
- **Change (`app.js`, `OfflineRadioPlugin.java`):** the mic opens without echo cancellation on screen, off screen and on the web (off screen it was already off since 2.1.1). Nearby turns off the phone's echo canceller. Noise reduction and level stay on.
- **Measured (emulator, real mic, builds alternating, 3 rounds of 4 talks each):** listener buffer with echo cancellation 31–103 ms (median 85), without 41–89 ms (median 72). Within the session's spread: no clear gain or loss. Echo cancellation runs on the talker's phone; the listener's delay is its jitter buffer and the network. (A first run was void: the test build had the wrong signature and never installed.)
- **Trade-off:** echo is possible only when voices overlap (replying over someone on the loudspeaker).
- **Not yet verified:** echo on real phones on the loudspeaker; the Bluetooth headset mic on screen.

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

## Site page: every feature card showed at once (3 Dec 2026)

- **Cause:** `.panel { display: grid }` in about/about.css beat the `hidden` attribute, so all the feature cards showed instead of the one picked.
- **Fix:** added `.panel[hidden] { display: none; }`. Checked in the browser on desktop and at 375 px: one card at a time.

## Site page scrolled sideways on tablets (3 Dec 2026)

- **Cause:** the hero's background glow (`.hero::before`, inset -20%) reached past both sides of the screen, so at 768 px the page was 921 px wide.
- **Fix:** `.hero { overflow-x: clip }`, and `.explorer > * { min-width: 0 }` so the feature tabs scroll inside their row. Checked at 375, 768, 1024 and 1440 px.

## Re-added member couldn't be heard (3 Dec 2026)

- **Cause:** after the host let a removed person back in, that person's app didn't rejoin. It still showed REMOVED and only asked the server again once a minute or when they tapped the channel, so pressing talk sent nothing. The server and voice links were fine: after a rejoin, everyone heard them.
- **Fix:** while removed or locked out, the app quietly asks again every 15 s, and pressing talk asks at once; once let in it says You're back in the channel. Tested on local Supabase with three users (web and Android).

## Beeps sometimes heard in Bluetooth earbuds while receiving (3 Dec 2026)

- **Cause (likely):** when Android lists earbuds only as media devices (some earbuds, or briefly while they connect), the app gets route `speaker-media`. Beeps were left out only off screen, so on screen they played and could reach the earbuds.
- **Fix:** no beeps at all while media earbuds are present, unless Settings, Audio, Beeps on Bluetooth is on. Not tested with real earbuds.

## Hold to talk button changed size on press (3 Dec 2026)

- **Cause:** pressing HOLD TO TALK moved the button down 5 px and shrank its shadow, and the side talk key widened from 14 to 18 px, so it grew and shrank with each press.
- **Fix:** both keep one size; the side key stays at the larger 18 px. Colour still changes to red ON AIR.
- **Second cause (from your screenshots):** the ▸/◂ arrow in TX ▸ NAME and RX ◂ NAME comes from a taller fallback font, so the status line grew about 5 px on air and moved everything below it. Now the status line has one fixed height (the on-air size). Checked in the browser: READY, TX and RX all 37 px.
- **Update:** at your request the talk-button part was undone (press-down and side key widening are back as before); only the fixed-height status line stays.

## Member map list squeezed and labels overlapping (3 Dec 2026)

- **Cause:** the map list reused the members list styles, whose rows are a 5-column grid; with only a name in the row, the name went into the 32 px avatar column. The outer-ring distance was drawn at the right edge, over names there.
- **Fix:** plain full-width rows; edge names line up inward; distance moved under the circle.

## Re-added member not heard after sending SOS (3 Dec 2026, open)

- Reported on phones: after a member was removed and let back in, then sent an SOS, the host and others could not hear them.
- Not reproduced yet: the local test browsers could not reach the local server on 3 Dec. Nothing in the SOS code touches voice links; the Play build (2.1.7) does not have the let-back-in rejoin fix (in 2.1.8 and on the web).
- You said both phones were Android for the SOS case, and the let-back-in case was web to Android.
- **Cause found (4 Dec, in the code):** when someone is let back in, each app clears them from its removed list when it re-reads the member list, but it never builds a voice link to them then. Links were only built when someone joins or leaves, and the 15 s repair only fixes links that already exist. If the returning person's join arrived before an app re-read the list, that app had no link to them, so nobody using it heard them. The SOS itself doesn't touch voice links.
- **Fix (pushed 4 Dec, in 2.1.9; not tested on phones):** when the removed list shrinks, the app builds the missing voice links at once; the host or co-host who taps LET BACK IN does it right away too. Only backend.js; the voice path and delay are unchanged. Android needs the next build.
- **SOS checked (4 Dec):** sending or receiving an SOS does not open, close or hold the mic, and does not touch voice links. On the receiving Android phone the loud alert notification can pause voice playback for a moment; the 2 s link check already restarts it, and now the app also restarts playback 0.8, 3 and 6 s after an SOS arrives. No added delay.

## Beeps but no voice from one person (4 Dec 2026)

- Your diagnostics (Android, Galaxy Fold) showed `links []`: no voice link at all in the main channel at that moment, while the 2 listen channels were connected. Beeps and TX/RX come through the server, so they still arrive; the voice needs a link. This matches the let-back-in bug (the other person had left and joined again; no link was rebuilt).
- **Fix:** the let-back-in link fix above. Diagnostics now also list the channel, each member with their link state (or "no link"), and an `rx:` line each time someone starts talking, with that person's link state. Pushed on 4 Dec; in 2.1.9.
- **Second capture (4 Dec), both phones:** the link between you (Galaxy Fold) and the transmitter (S22 Ultra, d2dcac) was connected. The transmitter received your voice (buffer 37 ms, jitter 12 ms), but your phone had received no voice packets from them (buffer and jitter empty). Their mic was never silenced by the system (no 'mic track muted' line); their first press after start failed with NO MIC ACCESS, then the mic opened. So the link is up but their voice isn't reaching it; the cause is not yet known. Diagnostics now add per link: packets received, packets sent and what is being sent (mic, silence or nothing). No mic behaviour changed. Pushed on 4 Dec; in 2.1.9.

## iPad web: phones see the iPad talking but hear nothing (4 Dec 2026)

- **Cause:** the iPad's mic recorded silence. Its diagnostics showed it sending the mic (1,010 packets per link); your phone received them at level 1 of 100, and the iPad's own level bar didn't move. Same in Chrome on iPad (Apple's engine underneath).
- **Fix (web, iPad and iPhone only):** Apple's voice mic mode (echo cancellation on) and no latency setting; if the mic is silent for 0.8 s on air it is reopened once, then MIC SILENT · TAP TO FIX. Confirmed working on your iPad on 4 Dec.

## iPad web: the iPad receives a phone's voice but plays nothing (4 Dec 2026)

- **Evidence:** the Fold sent its mic to the iPad (2,181 packets) and the iPad received them (2,501 in, decoding buffer 140 ms), but the iPad's speaker level for the Fold stayed 0.
- **Likely cause (not confirmed):** Safari's Web Audio engine can play incoming WebRTC voice as silence once the mic is in Apple's voice mode, which the 4 Dec mic fix turned on.
- **Fix (web, iPad and iPhone only):** incoming voice plays through the page's audio element instead of Web Audio; Web Audio only measures the level for diagnostics. Android and desktop unchanged. Confirmed working on your iPad on 4 Dec (pushed b94a537).

## iPad web: level bar doesn't move while talking, though phones hear the iPad (4 Dec 2026)

- **Cause:** Safari only runs audio nodes that lead to the speaker. The level meter (and the speaker-level reading in diagnostics) wasn't connected to it, so it read 0.
- **Fix (web, iPad and iPhone only):** both meters feed a zero-volume path to the speaker; nothing extra is heard. Android unchanged. Waiting for your test.

## End-to-end test (4 Dec 2026)

Local test servers: two web clients on the current code, and the Android emulator as host (installed app 2.1.8, not 2.1.9). Test tone as the mic on the web clients.

| Check | Result |
|---|---|
| Talk both ways, web ↔ web and web ↔ Android | Pass |
| Remove, then LET BACK IN; voice afterwards all ways | Pass |
| SOS reaches host and other member; voice afterwards all ways | Pass |
| SOS sent 2 s after let back in, while still rejoining | Refused with SOS NOT SENT · NOT CONNECTED (correct) |
| Direct talk: only the chosen person hears; replies per press | Pass |
| Listen channels: hear the other channel, they don't hear you, switch back | Pass |
| Android app in background 20 s, then back; stays on loudspeaker | Pass |
| Web tab hidden 20 s, then back | Pass |

Not covered: iPad/iPhone (tested by you), Bluetooth, real phones' mics, Android 2.1.9 on the emulator.

## Push to talk setting: "Off" button was confusing (4 Dec 2026)

- **Fix:** a "Volume key talks" switch replaces the Off button; Down and Up stay as two equal buttons below it and fade when the switch is off. Checked on the local test site with the Android layout. Ships with the next Android build.

## Open: Kotlin messages during the release build (4 Dec 2026)

- **What:** the release code check (lintVitalAnalyzeRelease) prints "Module was compiled with an incompatible version of Kotlin" for play-services-nearby 19.5.1 (built with Kotlin 2.4; the checker reads up to 2.2).
- **Impact:** none on the app. The app is Java, the build succeeds, and the library is packaged unchanged; the checker only skips those library files.
- **Plan:** after 2.2.0 is out, upgrade the Android build tools (Gradle plugin) so the checker reads newer Kotlin, then test a full build on a phone. Not doing it before the release.

## iPad web: volume bar didn't change voice (4 Dec 2026)

- **Cause:** since voice plays through the page's audio element on iPad/iPhone (fix above), Apple ignores the volume a page sets on it.
- **Fix (your choice):** the bar stays; it sets beeps, and fully left mutes voice too. A one-time note points to the device's volume buttons for voice. Not tested on an iPad yet.

## Channels didn't appear on a second phone with the same account (4 Dec 2026)

- **Cause:** the channel list lived only on each device (plus a backup file).
- **Fix:** the list is saved to the account (new account_channels table, owner-only) and kept in step on every signed-in device; removals sync everywhere. Tested locally with two windows on one account.
- **Found in testing:** a brand-new device pushed its empty default "My channel" into the account; the first sync on a device now drops it when the account already has channels.
- **Live:** migration applied to the live project on 4 Dec. Play Data safety form updated and 2.2.1 sent for review on 4 Dec.

## Supabase Realtime messages running out (4 Dec 2026)

- **Seen:** 888,044 of 2,000,000 free monthly messages used 7 days into the cycle, with a peak of only 12 online.
- **Cause:** a voice link that never connects was retried every 8 s forever; each retry sent an offer and one message per network address, and every member received each one (about 13,000 messages an hour per stuck link in a 3-person channel).
- **Fix:** retries back off to at most every 2 min, and network addresses go in one message to members on the new version. Local test with one member that can never connect: 601 setup messages in 8 min before, 96 after. Old and new versions still connect both ways. Web live on 4 Dec (a647e7a); Android in 2.2.2 (code 39), uploaded to Play on 4 Dec.

## Anyone could create an account (4 Dec 2026)

- **Wanted:** only the admin creates accounts and sends the sign-in details.
- **Fix:** sign-ups turned off in Supabase; the app hides New account and says Talkwave is invite only with the admin email kssp.apps@gmail.com (also when the server refuses a new Google account). Web pushed; Android in 2.2.4 (code 41), sent for review on 4 Dec (2.2.3 went up without the email and was replaced).

