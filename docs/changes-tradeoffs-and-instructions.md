# Talkwave: changes, tradeoffs and instructions, 1.0 to now
<!-- Copy of the Claude doc https://claude.ai/artifact/Prt31PWSe2SNVcpMDuYQX2, updated with it. Items that must stay out of the public docs are left out here. -->

Dec 2, 2026 · @Phanee

## Summary

Talkwave went from the first web build on 27 Nov 2026 to Android 2.0.9 (code 26) and then 2.1.0 (code 27, 2 Dec 2026). 2.1.0 stops the phone holding call mode off screen, so Samsung Clock alarms ring and Android Auto plays music.

2.1.1 (code 28, 2 Dec 2026) adds headset voice: Bluetooth first, then wired, then the loudspeaker, with a speaker-key and Settings choice. It also makes headset beeps quiet and the first press off screen faster (104 ms, was 208 ms). Built, signed and committed (f4bca6f, 6e0d2b8) and pushed; uploaded to Play on 2 Dec, in review.

2.1.2 (code 29, 2 Dec 2026) removes beeps entirely while a headset is in, only voice plays there, and counts media-only Bluetooth earbuds as a headset. Built, signed and pushed; the Play upload is yours.

2.1.3 (code 30, 2 Dec 2026) makes Nearby voice real time again (its own playback thread, a 40 ms cushion, catch-up when voice piles up) and ties the volume bar and keys to media and call volume on every output, so the bar works on a Bluetooth or wired headset. It also fixes silent first talks after radio on (a press waits for a voice link), opens Android's share chooser with a QR picture for invites, lets the scanner read a QR picture from the phone, and turns echo cancellation off (no measured change in delay). Built and signed after regression 36/36 (twice); not committed yet; the Play upload is yours.

- **Released to Play by you:** up to 2.0.8 (code 25) in Alpha; 2.0.9 (code 26) built and signed, upload is yours.
- **Released and pushed:** 2.1.0 (code 27), commits b1f902a, d584ce1 and 93555d9 (invite links open the app, alone-in-channel display, widget preview). Files `Talkwave-PTT-2.1.0.aab` and `.apk`; the Play upload is yours. If it fails for many users, roll back by rebuilding 2.0.9's code as code 28 (Play won't accept a lower code).
- **Not verified on a real phone:** Samsung Clock alarm, Android Auto music, Bluetooth headset mic when talking off screen. The emulator's Google Clock rings even in call mode, so it cannot reproduce the Samsung bug.
- **Main tradeoff you accepted:** the first press after leaving the screen takes about 290–360 ms instead of about 35 ms.

Covers the Codex chat (27–28 Nov), the earlier Claude chat (27 Nov–1 Dec) and this chat (1–2 Dec), checked against git history.

## Instructions you gave

Standing rules apply to every change. Requests are listed by chat, oldest first: Codex (27–28 Nov), the earlier Claude chat (27 Nov–1 Dec), then this chat (1–2 Dec).

### Standing rules

| Rule | How it is kept |
| --- | --- |
| No lag or delay: audio is real-time, nothing added to the talk or playback path | Every audio change measured against the previous build before commit |
| Android voice never on the earpiece | Voice and beeps forced to the loudspeaker; nearby mode keeps call mode so it doesn't fall to the earpiece |
| Commit, push or release only when you say so; you upload to Play yourself | 2.1.0 committed and pushed on your word (2 Dec) |
| Push as `kssp-apps`; GitHub stays on kssp-apps (set 2 Dec); no switching back to `phaneeswark` | Active account is kssp-apps |
| Never type passwords, secrets or tokens; never use the service-role key | Test passwords kept in files, never shown in chat |
| Show mockups first for UI ideas | Followed |
| Voice is live only, never recorded | Followed |
| Don't `pkill` or `-wipe-data` the emulator | Followed |
| Radio remembers volume; never jumps to full at power on | Fixed in 2.0.8 |
| No call mode off screen; no alarm tracker (2 Dec) | b1f902a; alarm tracker discarded |
| No regression suite unless you say so; Claude may suggest it when really needed (2 Dec) | Suite paused since 2.1.0 |
| Audio touched → quick audio test vs the previous version, delays noted; no audio change → no audio test; more delay than before → fix it (2 Dec) | Baseline is the 2.0.9 and earlier numbers already in Measurements (not re-measured). Same method each time: press to on air on and off screen, first press after leaving the screen, voice heard by a listener (test tone), listener buffer (real mic, Mac mic off), audio mode while talking. New column in Measurements per build |

### Rules set in the earlier chats

| Rule | Set |
| --- | --- |
| Zero cost: free-tier servers only | 27 Nov |
| Real time: the other person hears you while you hold the key | 27 Nov |
| Push-to-talk only, no text chat; match the reference chat's look | 27 Nov |
| Never use the microphone while listening | 28 Nov |
| Public site repo talkwave-site, private code repo talkwave, under kssp-apps | 27 Nov |
| Side PTT sits exactly at the phone's volume key; left or right side selectable | 27 Nov |
| Show changes first, build after your go-ahead | 28 Nov |
| Symmetry everywhere; no cheap mistakes in layout | 28–29 Nov |
| Web, Android and Swift apps stay in sync; no feature missed | 27–28 Nov |
| Test end to end (emulators, web, security) before every release; nothing breaks | 28 Nov onward |
| Minimal battery use without hurting function | 29–30 Nov |

### Requests in the Codex chat (27–28 Nov)

| Date | Your request | Outcome |
| --- | --- | --- |
| 27 Nov | Build a walkie-talkie from the reference chat, free-tier servers | First web build |
| 27 Nov | Theme from the reference chat; test in emulator | Done |
| 27 Nov | Bluetooth mesh for no network, test on two emulators | Nearby mode on a feature branch |
| 28 Nov | NFC channel pairing, delete channel | Added (NFC later removed) |
| 28 Nov | Settings: gear icon, collapsible, organized; beep and NFC inside | Settings page |
| 28 Nov | Ask name on first open; remove users; lock channel | Added |
| 28 Nov | No mic while listening | Enforced |
| 28 Nov | Push the branch as kssp-apps; analyze your own commits | Done |
| 28 Nov | Google branding and sign-in on Google Cloud; account icon top right; Google name syncs on web | Fixed |
| 28 Nov | 1.3.3 broke Google and email login | Fixed |

### Requests in the earlier Claude chat (27 Nov–1 Dec)

| Date | Your request | Outcome |
| --- | --- | --- |
| 27 Nov | Android and iPhone apps; rebuild as pure push-to-talk | Done |
| 27 Nov | Real time with zero cost; voice heard while holding | Cloudflare TURN on the free plan |
| 27 Nov | Publish site and repos under kssp-apps; security audit; APK | Done |
| 27 Nov | Web adapts to iPad, Mac, Windows; walkie-talkie icon | Done |
| 27 Nov | PTT at the Fold's volume-down key; left/right choice; loudspeaker option | Done |
| 27 Nov | Swift Mac, iPhone, iPad apps, no feature missed; DMG; download website | Done |
| 27 Nov | Real walkie-talkie beeps, selectable | Done |
| 27 Nov | Play Console app, store listing, video script, all countries | Done with you |
| 28 Nov | Remember channels, backup file, channel lock | 1.2.0 |
| 28 Nov | Desk console layout for wide screens; Cloudflare monitor | Done |
| 28 Nov | Google sign-in; then MySplitIt-style sign-in; logo on Google page | 1.3.0–1.3.1 |
| 28 Nov | Play build stuck at login; few accounts shown | Fixed (SHA-1, account list) |
| 28 Nov | UI not smooth, mic opens on every press, beeps broken; more real time | 1.3.7 fix build |
| 28 Nov | Web: delay opening mic and in transmission | Fixed |
| 28 Nov | Intel Mac crash; Mac layout should match web | Fixed |
| 28 Nov | Three or more members: someone can't transmit; test 3–4 emulators | Fixed (1.3.9) |
| 28 Nov | Listen to several channels; CHNL redesign; lock option; edit channels with pencil | Done |
| 28 Nov | Nicknames, talk/listen status; suggest advanced features; Phases 1–4 | 1.3.11 and 2.0 |
| 29 Nov | Version 2.0; console swipe pages; member map circle | 2.0 |
| 29 Nov | Android Auto always "on call"; announce talker; volume-down to talk | First Android Auto support (2.0.1) |
| 29 Nov | Scan to join, drag to reorder, volume bar, remove spoken names | 2.0.1 |
| 29 Nov | Direct call silent | Replaced by direct PTT (2.0.5) |
| 29 Nov | Own name per channel, user menu redesign, backup save fix | 2.0.3 |
| 29 Nov | Battery drain | Opus DTX (2.0.4) |
| 29 Nov | Web console stuck on LINKING | Link signal ordering fixes |
| 29 Nov | Branded verification email | Templates drafted; you set it aside |
| 29–30 Nov | Lock screen widget, thin, power button, opacity | 2.0.6–2.0.7 |
| 30 Nov | Phone always on call; analyze bugs and latency; settings breathable | No call mode while radio off (2.0.6) |
| 30 Nov | PTT smooth, no lag, audio always live; minimal battery | Instant talk, one audio engine |
| 30 Nov | APK won't install, same signing key | Fixed |
| 30 Nov | Widget talk doesn't work; mic stays on after STOP | Fixed (2.0.7) |
| 30 Nov | Mac app blank screens | Mac 2.0.7 runs the web app |
| 30 Nov | Under-1-minute demo videos | Made |
| 1 Dec | Widget voice on earpiece or silent; SPKR to SPKR/MUTE; always loud | 2.0.8 |

### Requests in this chat (1–2 Dec)

| Date | Your request | Outcome |
| --- | --- | --- |
| 1 Dec | Show recent changes in the emulator, demo | Shown |
| 1 Dec | Reinstall, test only Power Tools and the widget | Tested; Power Tools tap delay fixed |
| 1 Dec | Add channel members from local web and test | Done with 3 local web members |
| 1 Dec | Crash-proof emulator, recent Android | New AVD Galaxy\_S25\_A17 (Android 17, `-audio none`) |
| 1 Dec | Remember volume, not full at every power on | Fixed in 2.0.8 |
| 1 Dec | Audit against Play build, Power Tools no impact, nothing breaks, speaker only, regression and latency, fix bugs, commit, Play release | 36/36 checks; 4 bugs fixed; committed 443d3f9 |
| 1 Dec | Back button must not turn off the radio | Fixed (7fa62e7) |
| 1 Dec | Volume slider = phone loudspeaker volume, not per channel | Fixed (7fa62e7) |
| 1 Dec | No read-aloud names, remove from code | Removed (7fa62e7) |
| 1 Dec | Commit and push; deploy to Play; show build in Finder | Pushed; 2.0.8 AAB in Finder; you uploaded it |
| 1 Dec | Viral Shorts video; end-to-end demo; 9:16 version | 3 videos in `store/` |
| 1 Dec | Web app stuck on LINKING | Fixed; 2.0.9 (6281e2a) |
| 1 Dec | Commit and release, web too; release notes | Pushed, web live, notes given |
| 1 Dec | Web Activity box cut off | Fixed (49577c3) |
| 1 Dec | Mac app blocked by macOS | Explained; you chose to stay on the free Apple account |
| 1 Dec | Update Mac app; Mac app unable to transmit | Updated to 2.0.9; transmit not reproduced, unresolved |
| 1 Dec | Space bar repeat sound on Mac | Fixed (ec87543) |
| 1 Dec | New DMG on the website | Uploaded (5cbfb3c) |
| 1 Dec | Lightweight app on Android watch? | Answered; nothing built |
| 2 Dec | Supabase: look up users and tables; unknown users; see passwords; delete anonymous users | Answered; nothing run |
| 2 Dec | 1-minute cinematic video; scripted, humorous and comic-character videos | 5 videos in `store/`, not committed |
| 2 Dec | Alarm skipped every morning; Android Auto shows "on call" | Fixed in b1f902a |
| 2 Dec | Show in emulator; check what adds delay | Shown; measured |
| 2 Dec | Check end to end before committing | Found and fixed 3 issues |
| 2 Dec | Use another S25 emulator, only the Fold crashes | Clone AVD Galaxy\_S25\_A17\_B |
| 2 Dec | Why is the first press 200–280 ms? | Mic reconfigures when the phone leaves call mode |
| 2 Dec | Test the alarm and confirm | Alarm rang at full sound in normal mode (emulator) |
| 2 Dec | No call mode off screen; first-press delay OK; no alarm tracker | Applied; committed b1f902a |
| 2 Dec | Samsung One UI 9 emulator; check what's available | None exists; Samsung Remote Test Lab or Android Device Streaming |
| 2 Dec | This document | This page; covers all three chats |
| 2 Dec | Keep everything in this doc after any change; follow its guidelines | Saved as a standing rule |
| 2 Dec | Can I always hear the other person? | Yes; voice is media audio, unaffected by call mode |
| 2 Dec | Commit and release as 2.1.0; roll back if it fails for many users | 2.1.0 (code 27) built, committed d584ce1, pushed; Play upload is yours |
| 2 Dec | Was it tested end to end before Play? | Not fully at first; full suite then run: 36/36, server 44/44 |
| 2 Dec | Widget list preview shows two power buttons | Fixed in 2.1.0 |
| 2 Dec | Alone in a channel: keep READY, say no one is there | Mockup shown; NO ONE ELSE HERE · TAP INVITE and ONLY YOU in 2.1.0 |
| 2 Dec | Invite link: open app if installed, else Play after production; iPhone web | Built in 2.1.0; verification file online since 2 Dec |
| 2 Dec | Put all in 2.1.0 | Rebuilt 2.1.0 (code 27), retested, pushed 93555d9 |
| 2 Dec | Check if another app in the account uses app links; if not, create the repo | None did; created kssp-apps.github.io with assetlinks.json; other sites unaffected |
| 2 Dec | Demo; sample link; link opened the web app on the phone | Demo verified on emulators; phone has an older version; you'll retest on 2.1.0 |
| 2 Dec | 2.1.0 invite link (/join/) still opens the web app on the phone | Server side verified (link file and join page live). Waiting: app version on the phone and Open by default setting |
| 2 Dec | Widget talk: delay after the mic opens; make voice seamless with no delay, within the rules; also improve the first press | Not reproduced on the emulator (off screen press to on air 35–85 ms, first 264 ms; voice heard 160–200 ms, same as 2.1.0). Built: echo cancellation off for off-screen mic opens (local, not committed). Waiting: Copy diagnostics from a real phone |
| 2 Dec | On a wired or Bluetooth headset, beeps at the lowest level (ears hurt); loudspeaker setting stays as set | Built: beeps capped at 5% on a headset, slider unchanged (local, not committed) |
| 2 Dec | With a headset, voice only in the headset, not the loudspeaker; option to choose headset or loudspeaker | Mockup shown (Settings → Audio choice, tap BT/HDST tag). Waiting for go-ahead and details on when it played out loud |
| 2 Dec | SPKR key: tap switches BT (Bluetooth symbol) or HDST (headset symbol) ↔ SPKR when a headset is in; long press mutes; no regression run until the build | Built locally, not committed: key states and icons checked on the emulator with a simulated headset; native loudspeaker choice works only on screen (off screen voice stays in the headset, no call mode). Real headset untested |
| 2 Dec | Symbols only on key and screen tag; SPKR on screen; add the Settings → Audio headset choice and beep note | Built locally, not committed: symbols on key and tag, SPKR/MUTE text when nothing is connected, Settings choice kept in sync with the key, beep note added. Checked on the emulator with a simulated headset |
| 2 Dec | Headset default with priority BT → HDST → SPKR, unless switched | Built locally, not committed: Bluetooth first, then wired, then loudspeaker; tap steps BT → HDST (if both in) → SPKR; any new connection returns to the default. Checked on the emulator with simulated devices |
| 2 Dec | Commit and prepare for Play release | 2.1.1 (code 28) built and signed with the upload key, live Supabase checked. Commits f4bca6f (email templates) and 6e0d2b8 (2.1.1), pushed as kssp-apps. Upload is yours. No regression run, per your rule. |
| 2 Dec | Receiving beeps on the headset are still too loud; no beeps on a headset, only voice | Released as 2.1.2 (code 29), built, signed and pushed: no beeps at all while a Bluetooth or wired headset is in (also off screen with SPKR picked, since sound goes to the headset then); beeps return on the loudspeaker. Android now also counts media-only Bluetooth earbuds and hearing aids as a headset. SOS alarm still sounds. Quick audio test: no added delay. |
| 2 Dec | Reduce voice heard by the other person (178 ms on screen, 159 ms off screen) | Investigated: the app already uses the lowest settings (10 ms packets, jitter buffer target 0, playout hint 0, mic latency 0). Mac Chrome to Mac Chrome: 76 ms, listener buffer 18–20 ms. Emulator as talker: listener buffer 88–106 ms (emulator sends in bursts, 15 ms jitter) and the emulator's Web Audio engine holds 91 ms (output 296–304 ms), so most of the 160–180 ms is the emulator. Added a 'voice delay' line to Copy diagnostics (buffer, jitter, round trip, audio engine delay per phone) to find the real-phone delay. Not released. |
| 2 Dec | Test end to end, find and fix bugs and lint errors, run regression this time, report, build if good | Built 2.1.3 (code 30), signed, live Supabase; not committed. ESLint 0 errors (1 warning kept: startDirect, used by the test suite); Android lint 0 errors, 54 old warnings, none in changed files. Regression 36/36 twice (one run in between 34/36 from two timing checks that then passed 4 and 5 times in a row); server tests 44/44. Bug found and fixed: media-only Bluetooth earbuds showed the Bluetooth symbol while voice was on the loudspeaker. |
| 2 Dec | Nearby mode in 2.1.1: delay, breaks and lag, not real time; fix and test; don't affect internet mode | Fixed in 2.1.3: incoming Nearby voice was written on the main thread into a half-second buffer and never caught up. Now a small queue, its own playback thread, a low-latency call player, 40 ms cushion, drops back when it piles up. Emulator playback delay 82–102 ms (old 470–490 ms), recovers to about 100 ms after stalls. Internet mode code untouched; internet tests pass. Two real phones not tested. |
| 2 Dec | Volume bar does nothing on Bluetooth or wired headset | Cause: in call mode a headset follows call volume; the bar moved only media volume. Fixed in 2.1.3 (next row). |
| 2 Dec | In headset/Bluetooth and normal mode, tie the volume bar to both media and call volume | Done in 2.1.3: bar and volume keys set both, on loudspeaker, headset, Bluetooth and in Nearby; a change outside the app (keys off screen, headset buttons) moves the other to match. Checked on the emulator for bar, keys on and off screen, Nearby; real headset not tested. |
| 2 Dec | 2.1.2: after radio off and on, the first two talks show on air but the other side hears nothing for 7 s or more; fix and rebuild 2.1.3 | Cause: a press only checked the channel, not the voice links, which take a few seconds to come back after power on. Fixed in 2.1.3: while no voice link is up yet, a press shows LINKING (keep holding) and goes on air once one is up (waits up to 10 s, then NO VOICE LINK · TRY AGAIN). Emulator with links slowed by 4 s: before, on air at 14 ms but heard at 3,660 ms; after, LINKING, on air at 3.4 s, heard 0.35 s later. Diagnostics log 'voice link up X ms after radio on'. A link drop about 7 s after power on was seen 2 of about 20 times and not since; not fixed. |
| 2 Dec | Share invite should open WhatsApp, Messages and other apps, not just copy to the clipboard | Done in 2.1.3: the app's web view has no share sheet, so Share now opens Android's own share chooser (WhatsApp, Messages, email and more). Copy to clipboard stays only as the last fallback. Checked on the emulator; WhatsApp on a real phone not tested. |
| 2 Dec | Send the QR code with the invite; no web link unless a box is ticked | Mockup shown, you said build it. Done in 2.1.3: the invite sends a QR picture (channel name and code under it) plus the code and how to join; a 'Share web link too' box (off each time) adds the link. The QR reads back as the invite link. Checked on the emulator, box off and on. |
| 2 Dec | Remove echo cancellation so that the receiver side delay is less | Done in 2.1.3: the mic opens without echo cancellation on screen, off screen and on the web (it was already off off screen since 2.1.1); Nearby turns off the phone's echo canceller. Noise reduction and level stay on. Measured before and after: see the measurements table. |
| 2 Dec | When scanning, if the QR is already on the phone, open the files to scan or import it (mockup option 2: From photos in the viewfinder) | Done in 2.1.3: From photos under the viewfinder opens Android's photo picker and reads the QR, then joins like a camera scan; with no camera permission the viewfinder stays open for a picture. Emulator: the shared invite picture joined; a picture without a QR showed a message. Real phone not tested. |
| 2 Dec | Make the web app aligned with 2.1.3 | The web app runs the same app.js, so the 2.1.3 changes are already in it. Two web-only fixes: Share on the web always failed (now opens the share list with the QR picture on phone browsers), and desktop browsers without a share list now copy the invite text and the QR picture together. From photos and the camera-denied viewfinder checked in the browser. Live after the next push (GitHub Pages). Then (3 Dec, your OK): the jsQR library reads QR codes in Safari, Firefox and Windows Chrome, which have no built-in reader; the QR icon and From photos now show in every browser. Checked with the built-in reader hidden: a tilted QR in a 3000×4000 photo joined, a picture without a QR showed the message, a camera frame reads in 24–45 ms. Real Safari and Firefox not tested. |
| 3 Dec | With my Bluetooth connected, other apps can't play audio on it, even when our app is off | Fixed (CarVoice.java): off screen the app now lets go of its call route. Before, the phone went back to normal mode but the app kept its claim on the call route, which with a Bluetooth headset keeps the headset's call link open and blocks other apps' music. Radio off already let go of everything (checked). Emulator: off screen no claim, back on screen it takes it again. Voice delay (tone test, phone to member, median), old vs new: off screen 196/158 vs 171/170 ms, on screen 113 vs 125 ms, within noise: no added delay. Real Bluetooth headset not tested (the emulator has no Bluetooth). |
| 3 Dec | Opening the app changes the playing music (a transition, different level). When someone talks, the music should go to the background and the voice play at the current level; no transition between out of the app and the app screen | Done in 2.1.5: while another app plays music, video, a podcast or directions, the screen stays in normal mode like off screen (call mode was moving the Bluetooth headset from its music link to its call link). Call mode comes back 3 s after that audio stops. While voice flows, other apps' audio is ducked and comes back when the channel is quiet. Emulator: music player in a floating window over the app: normal mode while music plays, music ducked during voice and restored, talking during music on air 8 ms after the press. Voice delay old vs new: off screen 143/146 vs 179/124 ms, on screen 158 vs 161 ms: no change. Limits: YouTube in a browser isn't detected (its sound is marked like ours); with music playing the headset's mic isn't used on screen. Real Bluetooth headset not tested. |
| 3 Dec | 2.1.4 to 2.1.5 so much delay, try to reduce | Measured again, 4 alternating off-screen runs each: 2.1.4 145/112/153/122 ms, 2.1.5 104/129/108/147 ms: 2.1.5 was not slower (the earlier 179 was one noisy run). Still trimmed: the other-audio watcher now runs on its own thread (it fires on every player start/stop, the app's own voice too), and ducking is only for someone else's voice, so your own press does nothing extra. Trimmed vs 2.1.5, 4 runs each: 153/150/113/132 vs 200/228/121/144 ms. Music detection and ducking rechecked. Not in a Play build yet. |
| 3 Dec | Keep the watcher on its own thread, and duck music for your own talk too (tradeoff: on the loudspeaker, full-volume music would get into your mic) | Done in 2.1.6: ducking while anyone talks; watcher on its own thread. Off screen 4 runs: 120/140/137/149 vs 2.1.5 120/174/180/132 ms, no added delay. Ducking rechecked for someone else's talk and yours. |
| 3 Dec | Compare 2.1.6 with 2.1.4 | Tone test, phone to member, 4 alternating runs each. Off screen: 2.1.4 160/134/145/146 ms (middle 146), 2.1.6 114/106/183/141 (middle 128). On screen: 2.1.4 120/192/164/148 (middle 156), 2.1.6 136/115/111/126 (middle 121). 2.1.6 is not slower; it came out a little lower in both, within the emulator's spread. |
| 3 Dec | Web (iPad): joining a new channel stuck on Connecting | Not a connection fault: the server answered 'removed' (the channel's host had removed this account; removal can't be undone today), so the app stopped trying but kept showing Connecting… and a cut-off REMOVE tag. Fixed (app.js): the display shows REMOVED / THE HOST REMOVED YOU (or LOCKED / LOCKED BY THE HOST), the tag OUT, and the channel list 'Removed by the host'. Checked in the browser by simulating the answer. Live on the web after a push; in the next Android build. |
| 3 Dec | Let a removed member back in (host permission) | Built. New migration 20261203000000\_let\_back\_in.sql (removed\_at, removed\_name; removed\_members and let\_back\_in for host and co-hosts). In the members list, under the members, a Removed row ('1 person can't join', SHOW) opens a list with LET BACK IN; the row hides when nobody is removed (not in the Channels list, at your request). The removed person sees ASK THE HOST TO LET YOU BACK IN; tapping the channel retries, and it retries by itself every 60 s. Tested on local Supabase: removed Bravo, let back in, Bravo rejoined. Migration applied to the live project in the SQL Editor (Success; a signed-out call is refused). Web pushed (405701b) and live. Built 2.1.7 (code 34): Talkwave-PTT-2.1.7.aab, SHA-256 359ed55769771ae9…, signer kssp-apps. Uploaded to Play on 3 Dec, in review. |
| 3 Dec | Let back in: the person gets back in by themselves | Fixed (web, not pushed). After LET BACK IN, the removed person's screen kept saying REMOVED and they weren't in the channel, so when they pressed talk nobody heard them; only tapping the channel again or waiting up to a minute let them in. Now the app asks again quietly every 15 s, and pressing talk asks again at once; once let in it says You're back in the channel. The repeat checks don't show the removed message again. Tested on local Supabase with two web users and the Android host: without tapping, Charlie was back within 15 s, or on the first press, and Bravo and the host heard Charlie (in 1 of 5 runs Bravo heard nothing on the first press right after rejoining; the next press was fine). The server was already fine. The Android app needs the next build. |
| 3 Dec | Beeps on Bluetooth switch (Android app) | Built, not pushed. Settings, Audio, under Beep volume: Beeps on Bluetooth, off by default. Off is the old behaviour: only voice plays in Bluetooth earphones. On: the radio beeps play there too (also for earbuds that are media-only). Wired headsets still get no beeps. Shown only in the Android app (the web can't tell where sound goes). Tested on the emulator with the route set by hand: speaker 35%, Bluetooth off 0, Bluetooth on 35%, wired 0. Not tried with real Bluetooth earphones. Needs the next Android build. Also fixed: beeps sometimes heard in Bluetooth earbuds on 2.1.7 while receiving. When Android lists earbuds only as media (some earbuds, or for a moment while they connect), the route reads speaker-media and beeps were still played on screen, where they could reach the earbuds. Now no beeps then, on screen or off (unless Beeps on Bluetooth is on). Tradeoff: with media-only earbuds in, beeps don't play on the loudspeaker either. Not tested with real earbuds. Built 2.1.8 (code 35): Talkwave-PTT-2.1.8.aab, SHA-256 2c95f8234c7a3922…, signer kssp-apps; also has Let back in and the About links taken off the app's screens. The voice path is unchanged (only whether a beep plays), so no added delay; quick check on the emulator: voice heard 3 of 3. Not committed. |
| 3 Dec | Real phone (2.1.6): a transition in the music when opening the app | Cause: coming on screen, the app opened the mic ahead of the first press (warm mic). On a phone an open mic can change how other audio sounds (a Bluetooth headset moves to its call link). A fix was tried and then reverted at your request (don't touch the mic for now; 2.1.7 ships 2.1.6 audio). The tried fix: Android tells the app when other audio plays (otheraudio / otheraudiostop, and again each time the app comes on screen); while it plays, the mic is not opened ahead, an idle open mic is closed, and after a talk it closes in 0.5 s. When the music stops, the mic warms again after 3 s. Tradeoff: the first press while music plays opens the mic then (a short wait, as off screen). Emulator: on open with music, mode stayed normal and the mic stayed closed. |
| 3 Dec | A site page for Talkwave-PTT (the download page stays as it is) | New about/ folder (index.html, about.css, about.js), served at kssp-apps.github.io/talkwave-ptt/about/. Hero with a demo radio you can hold (a picture only: no sound, no mic), a feature explorer with 9 tabs, how it works, who it's for, get the app (Android, Mac, Web), privacy facts, FAQ. Not copied into the app's www build; it only lives on the website. Fixed in testing: the feature cards all showed at once (display:grid beat hidden). The kssp-apps site's Talkwave links now open this page; Open web app is a separate button. At your request Android Auto and Bluetooth headsets are off the whole page: the top lists only Android, Mac and Web; the Android Auto and Headsets and keys features, the Road trips card (now Events) and the headset FAQ are gone, and the Android card and talk feature no longer mention them. 7 features remain; the 4 Made for cards sit in one row (2 on tablets, 1 on phones). The web app links to it from About Talkwave-PTT (website) in Settings, Help & legal; it opens in a new tab. (At first About was also in the links under the sign-in card, the Keyboard card and the activity list; at your request those three were taken off the app's screens on 3 Dec, leaving Settings.) On the web desk console (760 px and wider) a thin footer line under the console reads About Talkwave · Get the apps · Privacy · Terms (your pick of three mockups); it is hidden in the Android app. At 1440×900 the console still fits with no scroll; at 1280×720 it already scrolled a little before and now scrolls 28 px more. The phone and Mac apps get these links in their next build. Pushed and live on 3 Dec (talkwave dafdfe4, kssp-apps 7527d47). |
| 3 Dec | Site page: the hero demo uses the real app screen, with sound | The drawn radio in the hero is replaced by one real app screenshot (store/phone-1.png, channel 01 FAMILY, as about/img/radio.jpg, 540×960, 51 KB, no black bands: the phone frame takes the picture's own 9:16 shape) in a phone frame. Hold its orange button and it does what the app does: talk-permit chirps, the button turns red and reads ON AIR (the app's own red gradient and ribs), the LCD's RX tag turns TX, the screen reads TX ▸ YOU with a timer and a live level meter; the high-low roger beep on release, then RX ◂ MAYA, CHANNEL BUSY with static burst + click and a static tail, and while Maya talks the button goes grey and reads BUSY (the app's .radio.busy look), then back to the real READY screen. The coloured button covers the real one with its lip (y 663–917 of the picture), and its ribs and label sit exactly where the picture's own are, so ON AIR and BUSY line up with HOLD TO TALK. The live lines are drawn exactly over the screenshot's READY rows. Sounds are the app's own default beeps, made with Web Audio the way app.js makes them; nothing is recorded and the mic is never opened. Sound starts off (browsers need a tap); the first press turns it on, and a Sound on/off button sits under the phone. Works with mouse, touch and Space/Enter. A 4-screen slideshow was tried first and dropped at your request (one screen only). Fixed while checking every size: on tablets (768 px) the page scrolled sideways by about 150 px because the hero's background glow reached 20% past each side (now clipped with overflow-x: clip, which also fixes the live page), and the feature tabs could widen their column (min-width: 0). Checked at 375, 768, 1024 and 1440 px: no sideways scroll, and READY, ON AIR and BUSY line up. Pushed and live on 3 Dec. |
| 3 Dec | Screen keeps one size on air (talk-button change undone) | Pressing HOLD TO TALK no longer pushes the button down 5 px and shrinks its shadow, and the side talk key no longer widens from 14 to 18 px. Both now stay at one size (the side key at the larger 18 px) while still turning red ON AIR. Second fix from your screenshots: the real jump was the screen. On air the status line reads TX ▸ NAME, and the ▸/◂ arrow comes from a taller fallback font, so that line grew about 5 px and pushed the screen bottom and all keys down. The status line now has one fixed height (1.4 lines, the on-air size), so READY, TX and RX look the same height. At your request the talk-button change was then undone (the press-down and side key widening are back); only the screen fix stays. Only styles.css changed; no audio code touched. Web app pushed on 3 Dec; the phone and Mac apps get it in their next build. |
| 3 Dec | Member map list and labels | The list under the map showed names one syllable per line (keer / thik / a…): its rows picked up the 5-column members grid, so the name sat in the 32 px avatar column. Rows are now plain full width. On the radar, a name near the right or left edge now lines up inward instead of running off the circle, and the outer ring's distance moved from the right edge (where it overlapped names) to under the circle. Direction words (N, NE…) are the true compass bearing, so at thousands of km they can differ from where the dot sits on the flat radar. Pushed on 4 Dec; in 2.1.9. |
| 4 Dec | Let back in: voice link built at once | Fixes a person let back in who could not be heard (web to Android, and Android to Android after an SOS). Apps cleared them from the removed list but only built voice links on joins and leaves, so if their join came first, no link was ever made. Now a shrinking removed list builds the missing links right away, and so does LET BACK IN on the host's phone. Also checked SOS: it doesn't block the mic or links; after an SOS arrives the app restarts voice playback at 0.8, 3 and 6 s in case the alert sound paused it (app.js). Voice path and delay unchanged. Not tested on phones (the local test browsers can't reach the local server right now). Pushed on 4 Dec; in 2.1.9. |
| 4 Dec | 2.1.9 built (code 36) | Talkwave-PTT-2.1.9.aab, SHA-256 3cefd9224f77491b…, signer kssp-apps. Has: voice link built at once on let back in, voice playback restarted after an SOS alert, member map list and labels, the screen line that keeps one size on air, and fuller Copy diagnostics (channel, each member's link, rx lines, packets sent and received per link and what is sent). Quick voice test not run: the local test browsers can't reach the local server. Web pushed on 4 Dec. |
| 4 Dec | iPad and iPhone: silent mic fix (web only) | Your diagnostics showed the iPad sending its mic (1,010 packets to each phone) and your phone receiving them, but at level 1 of 100, and the iPad's level bar didn't move: Apple's browser engine gave a live mic that recorded silence. Chrome on iPad failed too, as every iPad browser uses Apple's engine. On iPad and iPhone only (any browser), the mic now opens with Apple's voice mode (echo cancellation on) and no latency setting; elsewhere it is unchanged. If the level stays at zero for 0.8 s on air, the app reopens the mic once on that press; if it is still silent the screen says MIC SILENT · TAP TO FIX. Changed with your OK, despite the hold on mic changes. Confirmed working on your iPad on 4 Dec. Android, Chrome on computers, and the Mac and Android apps are unchanged. Web pushed on 4 Dec. |
| 4 Dec | Settings: one section open at a time | In Settings and in the guide, opening a section now closes the one that was open, so the list stays short. Nested parts inside a section (like Customize radio tones) are not affected. Checked in the browser: one section open per list. Web and the next Android and Mac builds. Not pushed. |
| 4 Dec | iPad and iPhone: incoming voice plays through the page's audio element (web only) | Diagnostics showed the iPad receiving the Fold's voice (2,501 packets, decoding) but playing it at level 0. Safari's Web Audio can go silent once the mic is in voice mode, so on Apple web, voice now bypasses Web Audio (backend.js routeVoice). Trade-off: the per-channel volume slider can't change loudness on iPad/iPhone (Apple ignores element volume); mute still works. |
| 4 Dec | iPad and iPhone: level bar moves again (web only) | Safari skips audio nodes not leading to the speaker, so the on-air meter read 0 even with a working mic. Meters now feed a zero-volume path (app.js startMeter, backend.js routeVoice). Android untouched (mic rule). |
| 4 Dec | End-to-end test, no code change | Talk both ways, let back in, SOS, direct talk, listen channels and background/return all passed on the local test setup (results in issues-and-resolutions). Local test site rebuilt; the build folder is back on the production database. |
| 4 Dec | Settings → Push to talk: Off button replaced by a switch (Android app) | 'Volume key talks' switch, like Instant talk; Down and Up below as two equal buttons, faded when off. Turning it back on restores the last key; tapping Down or Up turns it on. Same saved setting for the app (down, up or off). Ships with the next Android build. |
| 4 Dec | Release 2.2.0 (code 37) built | Contains: Push to talk switch, one Settings section open at a time, iPad/iPhone web fixes (no effect on Android). Talkwave-PTT-2.2.0.aab (SHA-256 starts 91575c8b6fd52cd6, signed CN=Talkwave-PTT, O=kssp-apps, production server) and .apk in the repo root. Not uploaded, not tested on a phone. |
| 4 Dec | iPad and iPhone: volume bar (web only) | Apple ignores a web page's voice volume, so on iPad/iPhone the bar sets beeps and, fully left, now mutes voice too (backend.js applyAudible). The first time the bar is moved there, a note says to use the device's volume buttons for voice. Radio face unchanged. Elsewhere unchanged. |
| 4 Dec | Voice delay test, 2.2.0 vs best (2.1.6) | Same tone test, phone to member, 4 runs each. 2.2.0 off screen 153/163/143/176 ms (middle 158), on screen 138/172/157/169 (middle 163). 2.1.6 on 3 Dec: off 128, on 121. Android voice code is unchanged since 2.1.6, and these runs were not alternated in one session, so the gap may be the emulator; not confirmed either way. |
| 4 Dec | Channels sync to the account (same list on every device you sign in on) | New migration 20261204000000\_account\_channels.sql: one row per channel (code, name, your name in it, order, deleted), readable and writable only by the owning account; server sets the time; realtime tells other devices. App: changes save within a second; other devices update within seconds, and again when the app comes back on screen. Removals sync everywhere (your choice). A new device's empty 'My channel' is dropped when the account already has channels. Not synced: member keys, listening, all other settings. Trade-off: channel codes (what lets someone join) are now stored on the server, readable only by your account. Privacy policy and the delete-account note updated. Tested locally with two windows on one account: add, rename, reorder and delete reached the other within 3 s. Migration applied to the live project in the SQL Editor on 4 Dec (Success; RLS on, 1 policy, realtime on, signed-out read refused). **Needs you:** update Play's Data safety form (channel names now stored). Not in 2.2.0. |
| 4 Dec | 2.2.0 live on Play; release 2.2.1 (code 38) built | Contains channel sync to the account (same list on every signed-in device, removals sync everywhere). Talkwave-PTT-2.2.1.aab (SHA-256 starts 38a2c8f93c891e7d, signed CN=Talkwave-PTT, O=kssp-apps, production server) and .apk in the repo root. Uploaded to Closed testing (Alpha) and saved on 4 Dec, with release notes; Play warned only about the missing deobfuscation file (as before). Data safety form updated (App activity → Other user-generated content: collected, not shared, not ephemeral, required, app functionality). Both sent to Google for review on 4 Dec (managed publishing off: goes live once approved). Not tested on a phone. |
| 4 Dec | Fewer Supabase Realtime messages: retries back off, network addresses bundled | Supabase showed 888,044 of 2,000,000 free monthly messages used 7 days into the cycle (peak 12 online, 39 users), on course to run out about 12–13 Dec. Cause: a voice link that never connects was retried every 8 s forever, each retry an offer plus one message per network address, all seen by every member. Now retries wait 8 s, 16 s, 32 s … up to 2 min (back to fast once the link connects or the member rejoins), and addresses found within 100 ms go as one message to members on the new version (older versions still get one each, so mixed channels connect). Tradeoff: a stuck link can take up to 2 min to retry; first connect may wait up to 100 ms longer for addresses. Voice path unchanged. Local test, one member that can never connect: 601 setup messages in 8 min before, 96 after; old and new versions connect both ways. Pushed to the web (a647e7a) and live on 4 Dec. |
| 4 Dec | Release 2.2.2 (code 39) built | Contains the Realtime message fix (stuck links retry with backoff up to 2 min; bundled network addresses). Talkwave-PTT-2.2.2.aab (SHA-256 starts dc7e761b3b2d544a, signed CN=Talkwave-PTT, O=kssp-apps, production server) and .apk in the repo root. Committed and pushed (503aa92). Uploaded to Play by you on 4 Dec. Not tested on a phone. |
| 4 Dec | Invite only: no new sign-ups; 2.2.3 (code 40) built | Your request: only you create accounts and send the details. Supabase "Allow new users to sign up" turned off on 4 Dec (checked after reload); existing users sign in as before, with Google or email. You create users in Supabase (Authentication, Users, Add user, Auto Confirm) and send the details. App: the New account tab is hidden, the sign-in screen says "Talkwave is invite only. For an account, email the admin at kssp.apps@gmail.com." (a mail link), and the server's "signups not allowed" error shows that line instead. Play sign-in details (test account) published by you. Tradeoff: a deleted user can't come back by themselves; Gmail users you create can still use Continue with Google. Checked in the browser; Talkwave-PTT-2.2.3.aab (first build, without the admin email) was uploaded by you at 2:40 PM and then replaced. Not tested on a phone. |
| 4 Dec | Release 2.2.4 (code 41) uploaded and sent for review | Same as 2.2.3 plus the admin email (kssp.apps@gmail.com) on the sign-in screen, which missed your 2.2.3 upload. Talkwave-PTT-2.2.4.aab (SHA-256 starts f5294303acaee70e, signed CN=Talkwave-PTT, O=kssp-apps, production server) and .apk in the repo root. Uploaded to Closed testing (Alpha) with release notes; review restarted with 2.2.4 replacing 2.2.3 (only the usual deobfuscation warning). Managed publishing off: goes live once approved. Not tested on a phone. |
| 4 Dec | Invite-only banner on the website | Your choice from three wordings (option C): "Thank you, Talkwave took off. Keeping a real-time radio running costs money, and we're a small independent team, so for now Talkwave is invite only. With funding, we'll open it to the public. Interested? Email kssp.apps@gmail.com." Shown at the top of the About and Downloads pages in the site's orange-on-dark style, with the email as a mail link. Checked in the browser on desktop and phone sizes. |

## Versions: improvements, lag and tradeoffs

Press-to-air fell from 5–6 s in 1.3.7 to about 10 ms warm, and has stayed at 2–30 ms since. Twice a change added lag and was caught: the 10-second idle detach (up to 667 ms) and direct talk cutting streams (about 465 ms), both fixed before 2.0.6. Figures are from the emulator, browsers and the local test server unless noted; real phones add roughly 50–150 ms of audio hardware on each side. Sources: git history, docs, the Codex chat (27–28 Nov) and the earlier Claude chat (27 Nov–1 Dec).

| Version (code) | Date | Improvements | Lag and delay | Tradeoff |
| --- | --- | --- | --- | --- |
| First web build (Codex) | 27 Nov | Push-to-talk walkie-talkie on free-tier servers; web, Android, iOS; radio-style theme | Local press to heard 110 ms over 3 presses | Free tier only, as you asked |
| Relay choice | 27 Nov | Cloudflare TURN added beside Supabase | Supabase-only relay 0.3–0.6 s vs Cloudflare 0.1–0.2 s | Supabase Free = 2 million messages a month (about 18 h of talk with 3 listeners); you chose Cloudflare |
| Radio UI build | 27 Nov | Side PTT at the volume-down key, loudspeaker, iPad/Mac/Windows layout, Swift Mac/iPhone/iPad app, DMG, website | Not recorded | — |
| 1.0.1 (2) | 27 Nov | First Play build, store listing | Not recorded | — |
| 1.1.0 (3) | 27 Nov | Bluetooth/offline nearby mode (Codex branch), permission fixes | Nearby: 20 ms G.711 frames, up to 4 hops | Lower voice quality offline; mic never used while listening |
| 1.2.0 (4) | 27 Nov | Remember name, channel backup file, server-enforced channel lock, delete users, settings page | Not recorded | — |
| 1.3.0–1.3.4 | 27–28 Nov | Google sign-in on all apps, account deletion, MySplitIt-style sign-in, account section | Not recorded | Sign-in required; 1.3.3 broke Google and email login (fixed) |
| 1.3.5–1.3.7 | 28 Nov | NFC pairing removed (didn't work), faster Google sign-in, Play sign-in fix | 1.3.7 from Play: mic reopened on every press, 5–6 s to air, beeps broken | NFC pairing dropped |
| 1.3.7 fix build | 28 Nov | Mic kept muted (not closed) for 2 min, 10 ms Opus packets with FEC, high-priority sender | About 10 ms repeat presses, about 90 ms after the mic closed; web the same | Mic indicator stays on 2 min after a talk |
| 1.3.8 | 28 Nov | Mic rewarmed after returning to the app, louder beeps, keep-awake audio, diagnostics | First press 321–387 ms, then about 0 ms | Keep-awake audio costs some battery |
| 1.3.9 | 28 Nov | Shared Web Audio engine, talking heartbeat, listen to up to 5 channels, CHNL redesign | Voice 45–50 ms after press, 0 gaps; handover 34 ms; listened channel 52 ms; mid-join voice 244 ms; lost stop clears in 4 s (was 65 s) | Measured on the Mac, not phones |
| 1.3.10 | 28 Nov | Single Google account request, recovery timer, channel edit pencil | Not recorded | — |
| 1.3.11 (16) | 28 Nov | Phases 1–3: walkthrough, QR invites, SOS, Talk from notification, roles, mute, nicknames, direct calls | Notification Talk opened the mic in 192 ms in the background | Volume-key talk only while the app is open; SOS needs a 2 s hold |
| 2.0 (17) | 29 Nov | Phase 4: link health, member map, dispatcher keys, beginner guide; radio-off call-mode leak fixed | Listener saw talking 173 ms after press; every press reached web in about 15 ms; warm mic 6–8 ms, first press 365 ms; link 3 ms, 0% loss | — |
| 2.0.1 (18) | 29 Nov | Direct calls in USERS, volume bar, drag to reorder, scan to join, Android Auto announce, spoken names removed | First press 258 ms, later 5 ms | — |
| 2.0.2 (19) | 29 Nov | Even tablet and unfolded console, grille symmetry, white line fixed | First press 139 ms, warm 22–26 ms (includes beep and screen update) | — |
| 2.0.3 (20) | 29 Nov | Backup through Android's save screen, own name per channel, QR viewfinder | S25 log: mic opened in 160 ms; direct calls silent (fixed next) | — |
| 2.0.4 (21) | 29 Nov | Battery: silence suppression (Opus DTX) | Press to heard 64–67 ms before, 63–65 ms after | Idle phone had sent about 75 packets/s for 9.5 h; now near zero |
| 2.0.5 (22) | 29 Nov | Direct PTT replaces direct calls, priority over everything, hide option | Later found: direct talk cut everyone else's stream, adding about 465 ms to the next channel talk | Direct calls removed |
| 2.0.6 (23) | 30 Nov | No call mode while radio off; Instant talk; widget; one audio engine instead of three; idle mic detached | Repeat presses 2–19 ms; first after radio on 17–40 ms; after 2 min idle 28 ms; browser to browser 21–39 ms; channel talk after direct talk 465 → 20 ms; press 10–12 s after last talk 667 → 30 ms | Battery on screen \~31% → \~13–19%; idle detach moved from 10 s to 2 min to avoid lag; call mode held while radio on (later caused the alarm bug) |
| 2.0.7 (24) | 30 Nov | Google sign-in browser fallback (25 s timeout), widget power-on without opening the app, mic closes after STOP outside the app, thinner widget power key | Presses 3–15 ms; phone to member 322/415 ms median (emulator) | Each widget press reopens the mic, so the first widget press is slower |
| Mac 2.0.7 | 30 Nov | Mac app runs the web app; blank screens fixed | Press to air 1–3 ms; listener buffer 40–80 ms | — |
| 2.0.8 (25) | 30 Nov | Voice always on loudspeaker, SPKR mutes, beep volume (35% default), remembers volume, Back keeps radio on, volume bar = phone volume, read-aloud removed, radio-off crash fixed | Phone to member 394/419 ms vs 2.0.7 322/415 (within emulator noise); browser to browser 51–58 ms | Earpiece option removed; per-channel volume removed |
| 2.0.9 (26) | 1 Dec | Voice links no longer stay on LINKING after a drop | Talk path unchanged. A/B medians: old 277–387 ms, new 266–650 ms (the 650 run likely overlapped a build; not rerun) | Back from a drop in 5–10 s instead of stuck |
| Mac 2.0.9, web | 1 Dec | Activity box fills, Space-key alert sound fixed, new DMG | No audio change | Mac stays on the free Apple account, so macOS still warns at first open |
| 2.1.0 (27) | 2 Dec | Off screen the phone leaves call mode: Samsung alarms ring, Android Auto plays music. Invite links open the app (join/ path); alone in a channel the display says NO ONE ELSE HERE · TAP INVITE and ONLY YOU; widget preview shows TALK | First press after leaving the screen 290–360 ms (was about 35 ms); later presses 33–38 ms vs 32 ms | Slower first press off screen, accepted by you. Invite links open the app only after the verification file is online; until then they open the web app. Phones without the app go to Play only when playStoreLive is switched on |
| 2.1.1 (28) | 2 Dec | Voice plays only in a connected headset (BT → wired → SPKR unless switched); speaker key shows BT/headset symbols, tap switches, long press mutes; screen tag shows the symbol or SPKR; Settings → Audio Headset/Loudspeaker; headset beeps capped low; off-screen mic opens without echo cancellation | First press off screen 104 ms (2.1.0: 208 ms); later presses about 52 ms; voice heard 178 ms on screen (183), 161 ms off screen (120–204); listener buffer 65–96 ms | Off screen the Loudspeaker choice can't apply (normal audio mode, no call mode off screen). No echo cancellation off screen. Not yet tried on real headsets or Android 11 and older |
| 2.1.2 (29) | 2 Dec | No beeps at all on a Bluetooth or wired headset (also off screen with SPKR picked); media-only Bluetooth earbuds and hearing aids now count as a headset | First press off screen 70 ms (2.1.1: 104 ms); later presses median 48 ms (52); voice heard 183 ms on screen (178), 159 ms off screen (161) | No audio cue for incoming voice in a headset (voice itself is the cue). SOS alarm still sounds. Not yet tried on a real headset |
| 2.1.3 (30) | 2 Dec | Nearby voice real time again (own playback thread, 40 ms cushion, catch-up); volume bar and keys move media and call volume together everywhere, so the bar works on a headset; media-only earbuds no longer show the Bluetooth symbol on the loudspeaker; voice delay line in Copy diagnostics | Nearby playback 82–102 ms (2.1.2: 470–490 ms). Internet, vs 2.1.2 measured the same day: first press off screen median 292 ms (283), later presses median 57 ms (56); voice heard 144 ms on screen, 110 ms off screen (2.1.2 test: 183, 159) | Nearby skips voice that piles up past about 120 ms instead of playing it late. Call volume for phone calls now moves with the bar. Not yet tried on two real phones or a real headset |
| 2.1.4 (31) | 3 Dec | Off screen the app lets go of the call route, so other apps' music plays on a Bluetooth headset again. Also carries the web fixes (web Share, jsQR file; Android doesn't use them) | Tone test old vs new: off screen 196/158 vs 171/170 ms, on screen 113 vs 125 ms: no change | None known. On screen with the radio on, the headset stays in call mode (instant voice), so other apps' music doesn't play on it then |
| 2.1.5 (32) | 3 Dec | Opening the app no longer changes other apps' music on a Bluetooth headset (no call mode on screen while other audio plays); other apps' audio ducks while voice flows | Tone test vs 2.1.4: off screen 143/146 vs 179/124 ms, on screen 158 vs 161 ms: within noise. Talk during music: on air 8 ms after the press | Browser audio isn't detected; with music playing, the headset mic isn't used on screen |
| 2.1.6 (33) | 3 Dec | 2.1.5 plus: the other-audio watcher runs on its own thread, not the main one; ducking while anyone talks | Off screen 4 runs: 120/140/137/149 vs 2.1.5 120/174/180/132 ms | As 2.1.5 |

Web and Mac changes in the same period (Activity box, Space-key sound, Mac 2.0.9 DMG) did not touch the audio path.

## Tradeoffs of the alarm and Android Auto fix

You chose normal mode off screen and accepted a slower first press; the alarm tracker and keeping call mode were rejected.

| Option | Gain | Cost | Your decision |
| --- | --- | --- | --- |
| Keep call mode the whole time the radio is on (2.0.6–2.0.9) | Every press about 35 ms | Samsung Clock skips alarms; Android Auto shows "on call", no music | Rejected |
| Switch to call mode at each press | Normal mode between presses | About 80 ms added to every press | Rejected (no lag rule) |
| Alarm tracker: leave call mode around alarm times | Fast presses kept | Extra component, misses alarms it can't see | Rejected |
| Call mode only on screen, in nearby mode, or while voice flows in the car (chosen) | Alarms ring, Android Auto plays music, no change on screen | First press after leaving the screen 290–360 ms | Accepted |
| Keep call mode off screen when a Bluetooth headset is connected | Headset mic used off screen | Same alarm problem with a headset | Removed at your request; phone mic used off screen |
| Nearby mode keeps call mode | Voice stays on the loudspeaker route it needs | Alarms may still be skipped while nearby mode is on | Kept (earpiece rule) |

## Measurements: 2.0.9 vs 2.1.0

On screen nothing changed; off screen only the first press is slower. Galaxy S25 emulator, Android 17, local test server.

| Measure | 2.0.9 | 2.1.0 | 2.1.1 (2 Dec) | 2.1.2 (2 Dec): no beeps on a headset | 2.1.3 (2 Dec): Nearby player, tied volume |
| --- | --- | --- | --- | --- | --- |
| Phone audio mode, app on screen | Call | Call | Call | Call | Call (checked with the app in front, before and after the test) |
| Phone audio mode, app off screen | Call | Normal | Normal, also while talking. Once took 8–14 s to leave call mode after leaving the app (another time under 2 s) | Not rechecked (no change to modes) | Normal (checked before and after the test) |
| Press to sending, on screen | about 32 ms | about 33–38 ms | 0–1 ms to on air in the app's own log (mic already open; not the same timing method as the older columns) | Not rechecked | Not rechecked |
| First press after leaving the screen | about 35–40 ms | 290–360 ms | 104 ms (mic opened in 82 ms) | 70 ms (mic opened in 56 ms) | Median 292 ms, 200–312 over 8 runs (mic cold open about 200 ms). 2.1.2 measured the same day, same emulator: 283 ms, 214–298. The emulator's cold mic got slower, not the app |
| Later presses off screen | about 32 ms | 33–38 ms | 34–55 ms | 41–55 ms, median 48 ms | Median 57 ms (2.1.2 the same day: 56 ms) |
| Alarm while radio on, off screen (emulator Google Clock) | Rang | Rang at full sound | Not retested | Not retested | Not retested |
| Samsung Clock alarm on a real phone | Skipped (your Fold 8 and S25 Ultra) | Not yet tested | Not yet tested | Not yet tested | Not yet tested |
| Final 2.1.0 build, off screen press to on air (6 presses) | First 2.1.0 build: median 49 ms, first press 217 ms | Median 44 ms, first press 208 ms | Median 52 ms, first press 104 ms (7 presses) | Median 48 ms, first press 70 ms (7 presses) | Median 57 ms, first press median 292 ms (7 presses × 8 runs) |
| Regression suite (36 checks) and server tests | 36/36 (2.0.9) | 36/36 on the final build; server 44/44 | Not run yet (waiting for the release build) | Not run (your rule) | 36/36 twice (one run between them 34/36: Nearby and widget timing, then 4/4 and 5/5 on repeat); server 44/44 |
| Voice heard by the other person, on screen (test tone, median) | Not measured | 183 ms | 178 ms | 183 ms | 144 ms (per talk 123–155) |
| Voice heard by the other person, off screen (test tone, median) | Not measured | 120 ms and 204 ms (two runs) | 161 ms (earlier runs 162–222 ms) | 159 ms | 110 ms (per talk 101–121) |
| Listener's buffer, real mic, on screen | Not measured | 85 ms | 65–74 ms | Not rechecked (voice path unchanged) | Not rechecked (internet voice path unchanged) |
| Listener's buffer, real mic, off screen | Not measured | 55–64 ms | 70–96 ms | Not rechecked (voice path unchanged) | Not rechecked (internet voice path unchanged) |
| Recheck, listener buffer off screen: the only audio change (echo cancellation off) switched on and off in turn, 3 rounds, same session | — | As 2.1.0 (echo cancellation on): 47–165 ms | Echo cancellation off: 54–171 ms. Same spread both ways; both drifted down over the session. No added delay from this change | — | Nearby playback delay (emulator test feed): 82–102 ms steady (old player 470–490 ms); back to about 100 ms after 300 and 600 ms stalls (old: up to 490 ms) |
| Echo cancellation off (2.1.3, later): listener buffer, real mic, on screen, builds alternating | — | — | — | With echo cancellation: 31–103 ms, median 85 | Without: 41–89 ms, median 72. Within the spread; no clear gain or loss (a first run was void: the test build never installed). Voice heard (tone test) old vs new link-wait build: 105/170 vs 160/167 ms on screen, 122 vs 138 off screen, within noise |

## Bugs found during testing

15 bugs were found and fixed before each commit, from 2.0.8 to b1f902a.

| Version | Bug | Fix |
| --- | --- | --- |
| 2.0.8 | Turning the radio off crashed the app | Audio listeners removed through the same AudioManager that added them |
| 2.0.8 | SOS alarm followed the beep volume | SOS plays at 70% for 5 s, then restores volume |
| 2.0.8 | Nearby mode ignored mute and volume keys | Volume keys and mute wired to nearby audio |
| 2.0.8 | Power Tools delayed the logo tap and could reconnect mid-talk | Tap handled immediately; no reconnect while talking |
| 2.0.8 | Nearby member list arrived as text (also in 2.0.7) | Sent as a list |
| 2.0.8 | Phantom channel after Esc in CHNL (also in 2.0.7) | Dialog result reset |
| 2.0.8 | Volume forced to full at power on | Removed; volume remembered |
| 2.0.9 | Voice links stuck on LINKING forever after a drop | Stalled link steps abandoned when a link closes; link rebuilt |
| Web | Activity list cut off in the third box | Box fills its height; shows 30 entries |
| Mac | Holding Space sounded the system alert repeatedly | Key repeats handled in the app |
| Mac | First build carried a debug signing flag | Re-signed without it |
| b1f902a | Switching to call mode at the press added about 80 ms | Mode never switched at the press |
| b1f902a | Nearby mode would have played on the earpiece | Nearby mode keeps call mode |
| b1f902a | Phone stuck in call mode off screen, every press about 220 ms | Off-screen check runs whatever mode the phone reports |
| b1f902a test | Alarm test used the wrong user field | Corrected the test |
| 2.1.0 test | Widget checks failed: the emulator had no widget on its home screen | Widget added; both checks pass (test setup, not an app bug) |
| 2.1.0 test | "Maximum call stack size exceeded" page errors in 2 of 7 runs | Not reproduced in the last 3 runs with stack capture; source unknown, watching |
| 2.1.0 | Widget preview showed a power icon and OPEN on the right key | Starting layout shows the dimmed mic and TALK |
| 2.1.0 build | Lint stopped the release build (UseAppTint) | android:tint is right for widgets; check suppressed on that line |
| 2.1.2 | Media-only Bluetooth earbuds: the screen showed the Bluetooth symbol while voice was on the loudspeaker | Route reports them as a '-media' flag; only beeps use it (2.1.3) |
| 2.1.1 | Nearby voice late, breaking up, lag growing after each stall | Own playback thread, small queue, low-latency player, catch-up rules (2.1.3) |
| 2.1.1 | Volume bar did nothing on a headset in call mode | Bar and keys set media and call volume together (2.1.3) |
| 2.1.2 | Right after radio on, the first talks went on air but no one heard them until the voice links were up | A press waits (LINKING) while no voice link is up yet, then goes on air (2.1.3) |
| 2.1.2 | Share invite only copied to the clipboard in the app (its web view has no share sheet) | Android's own share chooser, with the QR picture (2.1.3) |
| 2.1.3 web | Share invite on the web always failed and only showed the code: the page's security policy blocks reading the QR picture from a data: address | The picture is decoded in the page instead of fetched. Desktop browsers without a share list copy the text and the QR picture together |
| 2.1.0 to 2.1.3 | Off screen with the radio on, the app kept the call route (on a Bluetooth headset: its call link), so other apps couldn't play music on the headset. The release ran only if the phone was still in call mode, and the web view had already put it back to normal | Release also when the phone is in normal mode; a real call or ringing is still left alone |
| Web and app, all versions | Removed by the host (or channel locked): the channel list kept saying Connecting… and the display tag read REMOVE (cut to 6 letters); the reason was only a short notice | Display REMOVED / LOCKED with a line saying why, tag OUT, list 'Removed by the host' / 'Locked by the host' |

## Files changed in 2.1.0 (b1f902a, d584ce1)

| File | Change |
| --- | --- |
| `CarVoice.java` | Tracks on screen, talking, voice on and nearby; decides when call mode may be held; leaves call mode 1.5 s after it is no longer needed |
| `AudioRoutePlugin.java` | Sets call mode only when allowed; off-screen check runs whatever mode the phone reports |
| `MainActivity.java` | Tells CarVoice when the app comes on screen and leaves it |
| `OfflineRadioPlugin.java` | Tells CarVoice when nearby mode uses the call stream |
| `app.js` | Sends voice on and talking state to Android |
| `index.html` | Build version stamp |
| AndroidManifest.xml, MainActivity.java, AudioRoutePlugin.java | Claim invite links (join/ only) and hand them to the app |
| join/index.html, config.js, package.json | Join page routes Android to Play (playStoreLive) or the web app |
| app.js | Invite links use join/; alone-in-channel text; joins from links |
| widget\_radio.xml | Preview and starting look show TALK |
| android/app-links/assetlinks.json | Verification file (Play and upload keys), copy of the live one in kssp-apps.github.io |
| OfflineRadioPlugin.java (2.1.3) | Nearby voice: queue, own playback thread, low-latency call player, cushion and catch-up; stats and a debug-only test feed |
| AudioRoutePlugin.java, MainActivity.java (2.1.3) | Bar and keys tie media and call volume; outside changes followed; '-media' route flag |
| app.js, backend.js, index.html (2.1.3) | Voice delay and Nearby lines in Copy diagnostics; '-media' route; headset beep note; unused icons removed |
| app.js, index.html, styles.css (2.1.3, later) | Press waits for a voice link after radio on (LINKING, NO VOICE LINK); 'voice link up' diagnostics line; invite with QR picture and the 'Share web link too' box; From photos in the scanner; mic without echo cancellation |
| app.js (2.1.3, web) | Web Share: QR picture decoded without fetch; desktop fallback copies text plus QR picture. Not in the built 2.1.3 AAB (the app uses Android's own share and is unaffected) |
| vendor/jsQR.js, package.json, app.js (2.1.3, web, 3 Dec) | jsQR QR reader (256 KB) loaded the first time it's needed where the browser has no built-in reader; one readQr() for camera frames and pictures; the QR icon shows in every browser; 'No camera here' when there's no camera, 'Camera not allowed' when it's refused. Android keeps its built-in reader and never loads jsQR |
| CarVoice.java (3 Dec) | settle: releases the call route off screen in normal mode too, not only in call mode |
| CarVoice.java, AudioRoutePlugin.java (3 Dec, 2.1.5) | otherAudioPlaying (other apps' music, video, podcast, directions) keeps the screen in normal mode; a playback watcher leaves call mode when it starts and returns 3 s after it stops; duck() asks for ducking focus while voice flows; log line 'other app audio playing/stopped' |
| AudioRoutePlugin.java (2.1.3, later) | shareInvite: opens Android's share chooser with the text and the QR picture |
| OfflineRadioPlugin.java (2.1.3, later) | Nearby recorder turns off the phone's echo canceller |

## Open items

| Item | Owner | State |
| --- | --- | --- |
| Test Samsung Clock alarm and Android Auto on a real Samsung phone | You sign in to Samsung Remote Test Lab or Android Device Streaming; I run the test | Waiting |
| Upload 2.1.0 to Play, test on real phones, roll back to 2.0.9 code (as code 31) if it fails for many users | You decide | Built and pushed; upload is yours |
| Upload 2.0.9 (code 26) to Play | You | Built and signed |
| Mac app unable to transmit | Both | Not reproduced |
| Member map list wraps one word per line on phones | — | Not fixed |
| Download page still lists Android 2.0.7 (README now says 2.1.0) | — | Not updated |
| Bluetooth headset mic off screen, Android versions other than 17 | — | Not tested |
| Videos in `store/` (email templates committed in f4bca6f) | You decide | Not committed |
| Test emulator Galaxy\_S25\_A17\_B and local test account | You decide | Still present |
| Publish assetlinks.json in a new public repo kssp-apps.github.io, with the Play app-signing SHA-256 | Claude, with your OK | Done 2 Dec: repo created, Play key C6:2D:17… and upload key added; Google's verifier confirms |
| Turn on playStoreLive at production | You decide | Off |
| Intermittent stack-overflow page error seen in testing | Claude | Not reproduced since; watching |
| Test invite link on your phone once 2.1.0 arrives from Play (2.0.9 opens the web app, as expected) | You | Waiting for 2.1.0 |
| Upload 2.1.1 (code 28) to Play (Talkwave-PTT-2.1.1.aab); push the commits | You (upload); Claude pushes on your OK | Uploaded by you 2 Dec; in Play review |
| Upload 2.1.2 (code 29) to Play (Talkwave-PTT-2.1.2.aab) | You | Built, signed, pushed; upload is yours |
| Real-phone voice delay: phone-to-phone talk, then Copy diagnostics on the listening phone (needs the build with the voice delay line) | You (test); Claude (fix) | Diagnostics line is in the 2.1.3 build (not committed yet) |
| Upload 2.1.3 (code 30) to Play (Talkwave-PTT-2.1.3.aab) | You | Uploaded by you; on Play |
| Upload 2.1.4 (code 31) to Play (Talkwave-PTT-2.1.4.aab) | You | Built and signed 3 Dec; commit and push wait for your word |
| Upload 2.1.5 (code 32) to Play (Talkwave-PTT-2.1.5.aab) | You | Built and signed 3 Dec; commit and push wait for your word |
| Upload 2.1.6 (code 33) to Play (Talkwave-PTT-2.1.6.aab); it replaces 2.1.5 if that isn't uploaded | You | Built and signed 3 Dec; commit and push wait for your word |
| Real phones with 2.1.3: radio off and on, then talk at once; WhatsApp share with the QR; volume bar on a headset; no echo on the loudspeaker without echo cancellation | You (test); Claude (fix) | Checked on the emulator only |
| Voice link dropping about 7 s after radio on (seen 2 of about 20 times on the emulator) | Claude | Not reproduced since; the 'voice link up' diagnostics line will show it on a real phone |
| Nearby on two real phones: talk both ways, then Copy diagnostics (nearby line: frames, dropped, breaks) | You (test); Claude (fix) | Emulator only |
| Volume bar with a real Bluetooth and a wired headset | You | Emulator only (no Bluetooth there) |
| QR scan and From photos in Safari, Firefox and Windows Chrome (no built-in QR reader; the QR icon is hidden there) | Claude, with your OK | Done 3 Dec: jsQR 1.4.0 (Apache-2.0), loaded only where there's no built-in reader. Checked in the browser with the built-in reader hidden; real Safari and Firefox not tested |
| Bluetooth headset: radio on, leave the app, play music in another app; and radio off, play music | You (test); Claude (fix) | Fix checked on the emulator only (no Bluetooth there) |
| Bluetooth headset with music: open the app (no change in the music), someone talks (music ducks), you talk | You (test); Claude (fix) | Emulator only; in 2.1.5 |
