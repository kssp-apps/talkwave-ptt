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
        // Same radio sounds as the web app: (Hz, seconds, gap); 0 Hz = squelch noise.
        let freqs: [(Double, Double, Double)] = switch kind {
        case .start: [(1200, 0.045, 0.03), (1200, 0.045, 0.03), (1600, 0.07, 0)]   // talk permit
        case .end: [(1800, 0.06, 0), (1150, 0.11, 0)]                              // roger beep
        case .inbound: [(0, 0.07, 0), (1000, 0.05, 0)]                             // squelch opens
        case .outbound: [(0, 0.22, 0)]                                             // squelch tail
        case .key: [(2000, 0.025, 0)]                                              // click
        }
        if cache[kind] == nil { cache[kind] = wav(freqs) }
        guard let data = cache[kind], let player = try? AVAudioPlayer(data: data) else { return }
        player.volume = 0.6
        player.play()
        players.append(player)
        players.removeAll { !$0.isPlaying && $0 !== player }
    }

    private static func wav(_ steps: [(Double, Double, Double)]) -> Data {
        let rate = 22_050.0
        var samples: [Int16] = []
        var lowpass = 0.0
        for (f, length, gap) in steps {
            let count = Int(rate * length)
            for i in 0..<count {
                let t = Double(i) / rate
                let value: Double
                if f > 0 {
                    // square wave with 4 ms fade in/out, like a radio's tone generator
                    let edge = min(1, t / 0.004, (length - t) / 0.008)
                    value = (sin(2 * .pi * f * t) >= 0 ? 1 : -1) * max(0, edge) * 4_500
                } else {
                    // band-limited hiss that decays: squelch burst
                    let white = Double.random(in: -1...1)
                    lowpass += (white - lowpass) * 0.55
                    value = (white - lowpass) * exp(-t / length * 4.6) * 14_000
                }
                samples.append(Int16(max(-32_000, min(32_000, value))))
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
