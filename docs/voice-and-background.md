# Voice, latency and background listening

How Talkwave-PTT keeps push-to-talk fast and keeps listening when the app is not on screen.

## Push-to-talk path

1. Press (`pointerdown`, Space, a volume key or a headset button) calls `beginTalking()` in `app.js`.
2. If the mic track is already open (muted), `backend.transmit(true)` unmutes it and broadcasts a `talking` event. The display shows `TX ▸ NAME` and the start tone plays. No renegotiation.
3. If the mic is closed, the display shows `OPENING MIC`, `getUserMedia` opens it, and the track is attached to every peer with `replaceTrack`.
4. Release mutes the track, broadcasts `talking: off`, plays the end tone and starts the 2-minute idle timer (`MIC_IDLE_MS`). After that the mic is closed. On Android with **Instant talk** (Settings → Push to talk, default on) the muted mic instead stays open while the radio is on and the app is on screen, and `warmMic()` opens it ahead of the first press (only after the user has allowed the mic once; not in Android Auto or Nearby mode).
5. The mic closes immediately when the radio is turned off. Switching channels keeps it muted and ready. The Android app closes it when it goes to the background and, if it was in use just before, reopens it muted when the app returns; a browser tab switch keeps it muted for the idle window.
6. A quick tap that ends before the mic is ready keeps the mic warm instead of closing it. Beeps resume the audio output first if Android paused it. Settings → Help & legal → **Copy diagnostics** shows press, mic and beep timings.

Nothing is sent while the track is muted. One person talks at a time; a turn ends on release or after 60 seconds.

## Listening to several channels

Channels marked **Listen** (up to 5) each get their own receive-only connection (`talkwaveBackend.createListener()`), sharing the sign-in client, relay credentials and Web Audio engine with the selected channel. The mic is never attached to them. Their voice is muted while the selected channel is busy or while you transmit. Talking on a listened channel shows `RX ◂ NAME / ON CH nn · NAME`; the `+N` tag counts listened channels. Dropped listen connections reconnect every 15–20 s.

## Latency settings

| Setting | Where | Effect |
| --- | --- | --- |
| Muted mic kept for 2 min | `app.js` `releaseMicLater()` | Repeat presses go live in about 10 ms |
| Opus `ptime=10`, `minptime=10`, `useinbandfec=1` | `backend.js` `lowLatency()` | 10 ms packets instead of 20 ms; lost packets recovered |
| Sender `priority`/`networkPriority = "high"` | `backend.js` `voicePriority()` | Voice marked high priority on the network |
| `jitterBufferTarget = 0`, `playoutDelayHint = 0` | `backend.js` `ontrack` | Receiver plays as soon as audio arrives |
| Idle mic parked after 2 quiet minutes (a shorter break in the stream would make listeners' jitter buffers add lag) | `backend.js` `parkMicSoon()` | No voice packets while idle; a press re-attaches it without waiting |
| One shared audio engine | `app.js` `sharedAudio()`, `audioAwake()` | One audio output instead of three; sleeps when the radio is off |
| Mic constraint `latency: 0` | `app.js` `getMic()` | Lowest-delay capture the device offers |

Phone audio hardware still adds roughly 50–150 ms on each side, plus network time. Over Wi-Fi or 4G expect a quarter to half a second end to end. A TURN relay adds a little when a direct path is not possible.

## Background listening

A walkie-talkie must keep listening with the screen off. Android pauses a hidden WebView's JavaScript completely, which stops the Realtime heartbeat and drops the phone from the channel. Talkwave counters this with:

- **Inaudible keep-awake tone:** while the radio is on, `keepAwake()` plays a 30 Hz tone at −60 dB. Pages that play audio are not paused. On the web it starts after the first tap (browsers require a gesture).
- **Realtime heartbeats in a Web Worker,** every 15 s (`backend.js`), so they are not throttled with the page.
- **Foreground service** `TalkwaveService` (media playback type) with a partial wake lock and a Wi-Fi lock, and a "Radio on" notification with a Turn off action.
- **WebView kept active:** renderer priority `IMPORTANT`, and `MainActivity` resumes WebView timers in `onPause`/`onStop` while the service is active.
- **Background start refused:** if Android refuses to start the service from the background, the app does not crash; it starts the service the next time the app is opened.
- **Reconnect:** `ensureConnected()` retries every 15 s, when the network comes back and when the app returns to the screen.

Battery savers on some phones can still stop background apps. If a phone drops off, set Talkwave-PTT to **Unrestricted** battery use in Android settings.

## Verified results (emulator and browser, 28 Nov 2026)

- Press to on air: about 10 ms warm, about 90 ms cold (was 5–6 s).
- 10 ms packets confirmed (100 packets/s in a loopback call).
- Screen off for 7 minutes: 7/7 transmissions received; timers kept running.
- Radio off stops the tone; radio on restarts it and reconnects.
