import AVFoundation
import Foundation
#if os(iOS)
import WebRTC
#endif

/// Where received voice plays. On iPhone/iPad: loudspeaker or earpiece, and Bluetooth/wired headsets
/// automatically take over. On Mac the system output device is used.
enum AudioRoute {
    enum Route { case speaker, earpiece, bluetooth, headset }

    @discardableResult
    static func configure(speaker: Bool) -> Route {
        #if os(iOS)
        let rtc = RTCAudioSession.sharedInstance()
        rtc.lockForConfiguration()
        defer { rtc.unlockForConfiguration() }
        do {
            try rtc.setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetoothHFP, .allowBluetoothA2DP, .duckOthers])
            try rtc.setActive(true)
            try rtc.overrideOutputAudioPort(speaker && !hasHeadset() ? .speaker : .none)
        } catch {
            // Keep going with the system default route.
        }
        return current()
        #else
        return .speaker
        #endif
    }

    /// Cheap: only switches loudspeaker/earpiece without resetting the audio session.
    static func applySpeaker(_ speaker: Bool) {
        #if os(iOS)
        let rtc = RTCAudioSession.sharedInstance()
        rtc.lockForConfiguration()
        defer { rtc.unlockForConfiguration() }
        try? rtc.overrideOutputAudioPort(speaker && !hasHeadset() ? .speaker : .none)
        #endif
    }

    static func current() -> Route {
        #if os(iOS)
        let outputs = AVAudioSession.sharedInstance().currentRoute.outputs.map(\.portType)
        if outputs.contains(where: { [.bluetoothHFP, .bluetoothA2DP, .bluetoothLE].contains($0) }) { return .bluetooth }
        if outputs.contains(where: { [.headphones, .headsetMic, .usbAudio].contains($0) }) { return .headset }
        if outputs.contains(.builtInReceiver) { return .earpiece }
        return .speaker
        #else
        return .speaker
        #endif
    }

    #if os(iOS)
    private static func hasHeadset() -> Bool {
        let outputs = AVAudioSession.sharedInstance().currentRoute.outputs.map(\.portType)
        return outputs.contains { [.bluetoothHFP, .bluetoothA2DP, .bluetoothLE, .headphones, .headsetMic, .usbAudio].contains($0) }
    }
    #endif
}

enum Microphone {
    static var isGranted: Bool {
        if #available(iOS 17.0, macOS 14.0, *) { return AVAudioApplication.shared.recordPermission == .granted }
        return true
    }

    static func requestAccess() async -> Bool {
        if #available(iOS 17.0, macOS 14.0, *) {
            switch AVAudioApplication.shared.recordPermission {
            case .granted: return true
            case .denied: return false
            default: return await AVAudioApplication.requestRecordPermission()
            }
        }
        return true
    }
}

/// Short radio beeps, generated in memory (no sound files).
enum Tone {
    enum Kind { case inbound, outbound, start, end, key }
    private static var players: [AVAudioPlayer] = []
    private static var cache: [Kind: Data] = [:]

    static func play(_ kind: Kind, enabled: Bool) {
        guard enabled else { return }
        let freqs: [Double] = switch kind {
        case .inbound: [660, 990]
        case .outbound: [990, 660]
        case .start: [880]
        case .end: [520]
        case .key: [1400]
        }
        if cache[kind] == nil { cache[kind] = wav(freqs) }
        guard let data = cache[kind], let player = try? AVAudioPlayer(data: data) else { return }
        player.volume = 0.35
        player.play()
        players.append(player)
        players.removeAll { !$0.isPlaying && $0 !== player }
    }

    private static func wav(_ freqs: [Double]) -> Data {
        let rate = 22_050.0, toneLength = 0.08, gap = 0.01
        var samples: [Int16] = []
        for f in freqs {
            let count = Int(rate * toneLength)
            for i in 0..<count {
                let envelope = exp(-Double(i) / Double(count) * 4)
                samples.append(Int16(sin(2 * .pi * f * Double(i) / rate) * envelope * 12_000))
            }
            samples.append(contentsOf: repeatElement(0, count: Int(rate * gap)))
        }
        var data = Data()
        func put<T>(_ value: T) { withUnsafeBytes(of: value) { data.append(contentsOf: $0) } }
        let bytes = UInt32(samples.count * 2)
        data.append(contentsOf: Array("RIFF".utf8)); put(UInt32(36 + bytes).littleEndian)
        data.append(contentsOf: Array("WAVEfmt ".utf8)); put(UInt32(16).littleEndian); put(UInt16(1).littleEndian); put(UInt16(1).littleEndian)
        put(UInt32(rate).littleEndian); put(UInt32(rate * 2).littleEndian); put(UInt16(2).littleEndian); put(UInt16(16).littleEndian)
        data.append(contentsOf: Array("data".utf8)); put(bytes.littleEndian)
        samples.forEach { put($0.littleEndian) }
        return data
    }
}
