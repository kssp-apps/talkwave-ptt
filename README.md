# Talkwave-PTT

Talkwave-PTT is a push-to-talk walkie-talkie for web, Android and iPhone. There is no text chat and nothing is recorded: you hold the big button, everyone in the channel hears you live, and you release to hand the channel back.

- **Channels with invite codes.** Tap ＋ to create a channel (it gets a random private code) or join one by code. Tap Invite to share the code or link.
- **One speaker at a time.** While someone is talking the button shows "Channel busy". If two people press together, whoever started first keeps the channel. Each turn is capped at 60 seconds.
- **Who's here and who's talking.** The member list shows everyone online and who is on air.
- **Radio beeps** when someone starts and stops talking (can be turned off).

## Run the local demo

```sh
python3 -m http.server 8000
```

Open <http://localhost:8000>. Without Supabase keys it runs in demo mode: the button opens your microphone and shows a level meter, but nobody else hears you.

## Enable live channels

1. Create a Supabase project on the Free plan.
2. Copy the Project URL and publishable key into `config.js` (`supabaseUrl`, `supabasePublishableKey`). Never put a secret or service-role key there.
3. Set `publicUrl` to where the web app is hosted so invite links work from the phone apps.
4. Open it on two devices and join the same code.

Supabase Realtime carries presence and "who's talking" signals; voice itself goes peer to peer over WebRTC. The speaker lock is coordinated between clients, not enforced by a server. Anyone with a channel code can join, so treat codes like passwords.

## Voice and hosting

Held voice is sent directly between browsers with WebRTC, using a free STUN server for connection discovery. Audio does not pass through Supabase or a media server, and the recording is kept locally only for replay after release. This peer-to-peer mesh is intended for small groups. Some networks block direct connections; no TURN relay is configured, so voice can fail on those networks. The app does not silently use a paid fallback.

The proposed free-tier hosting setup is Cloudflare Pages Free for the static site and Supabase Free for realtime text and presence. Current plan references: [Cloudflare Pages limits](https://developers.cloudflare.com/pages/platform/limits/), [Supabase pricing](https://supabase.com/pricing/), [Supabase Realtime limits](https://supabase.com/docs/guides/realtime/limits), [Realtime Broadcast](https://supabase.com/docs/guides/realtime/broadcast), and [Realtime Presence](https://supabase.com/docs/guides/realtime/presence).

No cloud projects have been created from this workspace. The next external step is creating the free Supabase project and adding its URL and publishable key to `config.js`; the static site can then be deployed to Pages.

## Android and iPhone apps (Capacitor)

The same web app is packaged as native apps with [Capacitor](https://capacitorjs.com). Edit the web files in the project root, then copy them into the native projects:

```sh
npm install
npm run sync        # copies web files into www/ and syncs ios/ and android/
npm run ios         # opens Xcode — pick a simulator or your iPhone and press Run
npm run android     # opens Android Studio — pick an emulator or phone and press Run
```

- App ID: `app.talkwave.walkie` (change it in `capacitor.config.json` before publishing).
- Microphone permission is declared on both platforms (`NSMicrophoneUsageDescription` in `ios/App/App/Info.plist`, `RECORD_AUDIO` in `android/app/src/main/AndroidManifest.xml`). iOS also declares the `audio` background mode.
- The Android Gradle wrapper uses Gradle 9.2.1 so it builds with Android Studio's bundled Java 25. Command-line build: `JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home" ./gradlew assembleDebug` inside `android/`.
- Live voice and text need the Supabase values in `config.js` (run `npm run sync` after editing it).
- Not yet done: reliable listening with the screen off (needs a native foreground service on Android and an audio session plugin on iOS), Bluetooth push-to-talk buttons, and store signing/release builds.
