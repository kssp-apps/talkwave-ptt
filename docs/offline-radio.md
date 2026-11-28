# Offline nearby radio (Android first)

## Implementation status

An experimental Android Capacitor implementation is present in `android/app/src/main/java/app/talkwave/walkie/OfflineRadioPlugin.java`. It is built into the app, starts from **Settings → Nearby voice · Android**, and is not available to the web or SwiftUI app. It uses Nearby Connections cluster advertising/discovery and direct device connections. The Android emulator build has been verified, but emulator checks do not verify real-device discovery, range, audio quality, battery use, or multi-hop behavior. Validate those on physical devices before relying on it.

## Goal

Let Android users talk to nearby Talkwave devices when there is no cellular data or internet connection. This mode must not depend on Supabase, TURN credentials, or a Wi-Fi access point. It is an opt-in native mode; the browser app remains internet-based.

## Transport choice

Use Google Nearby Connections with its **Cluster** strategy. The SDK supports offline peer discovery and streamed or byte payloads, and can choose among Bluetooth, BLE, and peer-to-peer Wi-Fi. This is more suitable for live voice than raw BLE GATT. It requires Google Play services on Android; it does not require a Talkwave server. Keep this behind an Android Capacitor plugin so app.js can select the nearby transport without coupling the UI to Android APIs.

Cluster mode provides a group of direct nearby connections. It does **not** automatically forward data through a device to a more distant device. Talkwave must add its own forwarding, duplicate suppression, and hop limit if the feature is to behave as a multi-hop mesh. The initial design uses explicit forwarding and should be validated with real phones; emulator-only checks cannot establish radio range or audio quality.

## Session behavior in the current implementation

- The user explicitly starts **Nearby / offline mode** for the currently selected channel.
- Devices advertise the Talkwave service identifier and an endpoint name containing a truncated SHA-256 digest of the channel code plus a random session peer ID. The raw invite code is not advertised. A matching digest is required before the app requests/accepts a connection. Display names are exchanged after peers connect and with transmit-start packets.
- Nearby Connections encrypts its transport. Starting nearby mode for a channel opts the user into connecting to devices using the same code digest. A shared channel code identifies the group but is not a strong identity or account credential.
- Once accepted, share online, talking, and voice packets only among peers in that channel. Forward packets to other connected peers, excluding the incoming peer; attach a stable origin and sequence, and deduplicate with a bounded cache and hop count.
- Nearby mode stops the Supabase/WebRTC connection and uses the native nearby transport for voice and speaker state. Channel host lock and member removal controls are not implemented in this mode. On exit or power-off, discovery/advertising stops, peers disconnect, audio stops, and the regular online connection can resume when available.
- Browser and iOS support are not part of this Android-first slice. iOS needs its own nearby client and permission review before it can join this mesh.

## Audio and PTT

The Android plugin sends 20 ms mono G.711 μ-law frames at 8 kHz and plays them through Android's voice-call audio route. It forwards frames through up to four hops with sequence-based duplicate suppression. Start/stop packets share speaker state and name. Distributed speaker arbitration is best-effort; this mode does not provide server-enforced one-speaker-at-a-time control. There is no adaptive jitter buffer. The 60-second transmit limit is enforced by the app, and release, loss of focus, power-off, or connection teardown must stop transmission.

Before enabling relaying, validate CPU, battery, radio throughput, latency, and intelligibility on a small real-device group. The route may use peer-to-peer Wi-Fi even with no internet; “offline” means no active internet/data plan, not that the phone radios can be disabled. The web app cannot participate.

## Permissions and failure handling

Nearby-device permissions are requested only when the user starts this mode. Microphone permission is requested separately on first transmit, and microphone capture runs only during PTT. If a permission, Google Play services, Bluetooth, or the nearby transport is unavailable, show a useful error and keep the online mode intact.

## References

- [Nearby Connections overview](https://developers.google.com/nearby/connections/overview)
- [Android setup and runtime permissions](https://developers.google.com/nearby/connections/android/get-started)
- [Nearby Connections strategies](https://developers.google.com/nearby/connections/strategies)
- [Android Nearby Connections API](https://developers.google.com/android/reference/com/google/android/gms/nearby/connection/ConnectionsClient)
