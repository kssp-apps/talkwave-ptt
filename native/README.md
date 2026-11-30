# Talkwave-PTT — SwiftUI app

This is the separate SwiftUI implementation for iPhone, iPad, and Mac. It shares channel codes and live voice with the web and Capacitor apps through the configured Supabase Realtime project, WebRTC, Google STUN, and the Cloudflare TURN credential function.

The **Mac app** (`TalkwavePTT/MacApp.swift`) is a Mac window running the published web app, so it has the same screens, tabs and fixes; only microphone permission, Google sign-in (system sheet), links, files, dialogs and menus are native. The SwiftUI radio below is used on iPhone and iPad.

Debug builds can test it: `TALKWAVE_PAGE` (page to load) and `TALKWAVE_SCRIPT` (`DebugHarness.swift`).

## Source map

- `TalkwavePTT/RadioModel.swift` — channel list, power state, presence, talk state, and push-to-talk actions.
- `TalkwavePTT/VoiceEngine.swift` — WebRTC audio links, TURN credential loading, signaling, and connection repair.
- `TalkwavePTT/RadioView.swift` — radio interface and channel console layouts.
- `TalkwavePTT/Audio.swift` — microphone access, audio routing, headset controls, and radio tones.
- `TalkwavePTT/Config.swift` — shared public Supabase and invite-link configuration.

## Build

Open `TalkwavePTT/TalkwavePTT.xcodeproj` in Xcode, choose an iPhone, iPad, or **My Mac** destination, and run. Swift Package Manager resolves `supabase-swift` and `stasel/WebRTC`; the project embeds the WebRTC framework in its build phase. To install on a personal Apple device, select your Apple ID team under **Signing & Capabilities**.

Microphone permission is required to transmit. Voice is live while push-to-talk is active and is not recorded by the app. The operating system controls background audio behavior and may limit it based on device state and settings.

The root `android/` and `ios/` directories are the separate Capacitor projects; their build and sync steps are in the root [README](../README.md).

Nearby offline voice is currently an Android-only experimental feature. This SwiftUI app continues to use the internet-backed Supabase/WebRTC transport; it cannot join Android nearby sessions yet.
