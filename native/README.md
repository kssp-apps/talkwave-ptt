# Talkwave-PTT — native Swift app (iPhone, iPad, Mac)

One SwiftUI codebase for iOS, iPadOS and macOS. It uses the same Supabase channels, Cloudflare TURN relay and
WebRTC voice as the web and Android apps, so everyone can talk together.

- `TalkwavePTT/RadioModel.swift` — channels, power, presence, who's talking, push-to-talk
- `TalkwavePTT/VoiceEngine.swift` — WebRTC voice links (instant PTT, relay, auto-repair)
- `TalkwavePTT/RadioView.swift` — radio UI (phone layout; iPad/Mac add a side console)
- `TalkwavePTT/Audio.swift` — loudspeaker/earpiece/Bluetooth routing, mic permission, beeps

Dependencies (Swift Package Manager): supabase-swift, stasel/WebRTC. The WebRTC framework is copied into the
app by the "Embed WebRTC" build phase.

Open `TalkwavePTT/TalkwavePTT.xcodeproj` in Xcode, choose an iPhone, iPad or "My Mac" destination and Run.
To install on your own devices, set your Apple ID team under Signing & Capabilities.
