import AVFoundation
import Foundation
import Supabase
import SwiftUI
import WebRTC

struct RadioChannel: Codable, Hashable, Identifiable {
    var name: String
    var code: String
    var id: String { code }
}

struct Member: Identifiable, Hashable {
    let id: String
    let name: String
    let isSelf: Bool
}

/// The radio: channels, power, presence, who holds the channel, and push-to-talk.
/// Speaks the same realtime protocol as the web and Android apps, so they all share channels.
@MainActor
final class RadioModel: ObservableObject {
    enum Mode { case idle, talking }
    enum Status: String { case off = "OFF", connecting = "CONN", live = "LIVE", error = "RETRY" }

    @Published var channels: [RadioChannel]
    @Published var currentCode: String
    @Published var power: Bool
    @Published var beeps: Bool
    @Published var speakerOn: Bool
    @Published var name: String
    @Published private(set) var status: Status = .off
    @Published private(set) var members: [Member] = []
    @Published private(set) var talkers: [String: (name: String, at: Double)] = [:]
    @Published private(set) var mode: Mode = .idle
    @Published private(set) var talkSeconds: Int = 0
    @Published private(set) var linkVersion = 0
    @Published var toast: String?

    let voice = VoiceEngine()
    private let supabase = SupabaseClient(supabaseURL: Config.supabaseURL, supabaseKey: Config.supabasePublishableKey)
    private var channel: RealtimeChannelV2?
    private var tasks: [Task<Void, Never>] = []
    private var subscriptions: [RealtimeSubscription] = []
    private var presence: [String: String] = [:] // clientId -> name
    private var clientId = ""
    private var talkStartedAt: Double = 0
    private var talkTimer: Timer?
    private var toastTask: Task<Void, Never>?
    private let defaults = UserDefaults.standard

    init() {
        let saved = (try? JSONDecoder().decode([RadioChannel].self, from: defaults.data(forKey: "channels") ?? Data())) ?? []
        let list = saved.isEmpty ? [RadioChannel(name: "My channel", code: RadioModel.newCode())] : saved
        channels = list
        currentCode = defaults.string(forKey: "lastChannel").flatMap { code in list.contains { $0.code == code } ? code : nil } ?? list[0].code
        power = defaults.object(forKey: "power") as? Bool ?? true
        beeps = defaults.object(forKey: "beeps") as? Bool ?? true
        speakerOn = defaults.object(forKey: "speaker") as? Bool ?? true
        name = defaults.string(forKey: "name") ?? "Guest"
        if saved.isEmpty { defaults.set(try? JSONEncoder().encode(list), forKey: "channels") }
        voice.sendSignal = { [weak self] to, signal in self?.sendSignal(to: to, signal: signal) }
        voice.onLinksChanged = { [weak self] in self?.linkVersion &+= 1 }
        AudioRoute.configure(speaker: speakerOn)
        if power { Task { await connect() } }
    }

    // MARK: Derived state

    var current: RadioChannel { channels.first { $0.code == currentCode } ?? channels[0] }
    var channelNumber: Int { (channels.firstIndex { $0.code == currentCode } ?? 0) + 1 }
    var busyName: String? { mode == .idle ? talkers.values.sorted { $0.at < $1.at }.first?.name : nil }
    var signalBars: Int {
        guard status == .live else { return 0 }
        let total = voice.linkCount
        return total == 0 ? 4 : max(1, Int((Double(voice.connectedCount) / Double(total) * 4).rounded()))
    }

    func linkLabel(for member: Member) -> String {
        if talkers[member.id] != nil || (member.isSelf && mode == .talking) { return "TALKING" }
        if member.isSelf || status != .live { return "ONLINE" }
        switch voice.linkState(member.id) {
        case .connected: return "ONLINE"
        case .linking: return "LINKING…"
        case .failed: return "NO VOICE"
        }
    }

    // MARK: Channels

    static func newCode() -> String {
        let alphabet = Array("abcdefghjkmnpqrstuvwxyz23456789")
        let chars = (0..<8).map { _ in alphabet.randomElement()! }
        return String(chars[0..<4]) + "-" + String(chars[4..<8])
    }

    static func cleanCode(_ value: String) -> String {
        String(value.lowercased().filter { $0.isLetter || $0.isNumber || $0 == "-" }.prefix(24))
    }

    func select(_ code: String) {
        guard code != currentCode, channels.contains(where: { $0.code == code }) else { return }
        stopTalking()
        currentCode = code
        defaults.set(code, forKey: "lastChannel")
        Tone.play(.key, enabled: beeps)
        Task { await connect() }
    }

    func step(_ delta: Int) {
        guard channels.count > 1 else { show("Only one channel. Tap NEW to add or join another."); return }
        let index = channels.firstIndex { $0.code == currentCode } ?? 0
        select(channels[(index + delta + channels.count) % channels.count].code)
    }

    /// Create (empty code) or join (existing code) a channel.
    @discardableResult
    func addChannel(name rawName: String, code rawCode: String) -> Bool {
        let joining = RadioModel.cleanCode(rawCode)
        if !joining.isEmpty && joining.replacingOccurrences(of: "-", with: "").count < 6 {
            show("Invite codes are at least 6 characters.")
            return false
        }
        let code = joining.isEmpty ? RadioModel.newCode() : joining
        let trimmed = rawName.trimmingCharacters(in: .whitespacesAndNewlines)
        let name = String((trimmed.isEmpty ? "Channel \(code.prefix(4))" : trimmed).prefix(28))
        if !channels.contains(where: { $0.code == code }) {
            channels.append(RadioChannel(name: name, code: code))
            saveChannels()
        }
        select(code)
        show(joining.isEmpty ? "Created \(name). Tap INVITE to add people." : "Joined \(name).")
        return true
    }

    func inviteText() -> String {
        var components = URLComponents(url: Config.publicURL, resolvingAgainstBaseURL: false)!
        components.queryItems = [URLQueryItem(name: "join", value: current.code), URLQueryItem(name: "name", value: current.name)]
        return "Join \"\(current.name)\" on Talkwave-PTT — invite code: \(current.code)\n\(components.url!.absoluteString)"
    }

    private func saveChannels() {
        defaults.set(try? JSONEncoder().encode(channels), forKey: "channels")
    }

    // MARK: Settings

    func setName(_ value: String) {
        let trimmed = String(value.trimmingCharacters(in: .whitespacesAndNewlines).prefix(32))
        guard !trimmed.isEmpty, trimmed != name else { return }
        name = trimmed
        defaults.set(trimmed, forKey: "name")
        Task { await connect() }
        show("You're now \(trimmed).")
    }

    func toggleBeeps() {
        beeps.toggle()
        defaults.set(beeps, forKey: "beeps")
        Tone.play(.start, enabled: beeps)
    }

    func toggleSpeaker() {
        speakerOn.toggle()
        defaults.set(speakerOn, forKey: "speaker")
        let route = AudioRoute.configure(speaker: speakerOn)
        #if os(macOS)
        voice.setOutputMuted(!speakerOn)
        show(speakerOn ? "Speaker on." : "Channel voice muted.")
        #else
        show(route == .bluetooth ? "Bluetooth headset connected — voice plays in the headset." : speakerOn ? "Loudspeaker on." : "Earpiece — hold the phone to your ear.")
        #endif
        Tone.play(.key, enabled: beeps)
    }

    var routeLabel: String {
        #if os(macOS)
        return speakerOn ? "SPK" : "MUTE"
        #else
        switch AudioRoute.current() {
        case .bluetooth: return "BT"
        case .headset: return "HDST"
        case .earpiece: return "EAR"
        case .speaker: return "SPK"
        }
        #endif
    }

    func togglePower() {
        power.toggle()
        defaults.set(power, forKey: "power")
        if power {
            Tone.play(.inbound, enabled: beeps)
            Task { await connect() }
            show("Radio on.")
        } else {
            stopTalking()
            Task { await disconnect() }
            Tone.play(.outbound, enabled: beeps)
            show("Radio off. You won't hear the channel until you turn it on.")
        }
    }

    // MARK: Realtime connection

    func connect() async {
        await disconnect()
        guard power else { return }
        status = .connecting
        clientId = UUID().uuidString.lowercased()
        await voice.start(clientId: clientId)
        let id = clientId
        let topic = "talkwave:\(current.code)"
        let channel = supabase.realtimeV2.channel(topic) {
            $0.broadcast.receiveOwnBroadcasts = false
            $0.presence.key = id
        }
        self.channel = channel

        subscriptions.append(channel.onPresenceChange { [weak self] action in
            let joins = action.joins.mapValues { $0.state["name"]?.stringValue ?? "Guest" }
            let leaves = Array(action.leaves.keys)
            Task { @MainActor in self?.applyPresence(joins: joins, leaves: leaves, on: channel) }
        })
        subscriptions.append(channel.onBroadcast(event: "talking") { [weak self] message in
            let payload = message["payload"]?.objectValue ?? [:]
            Task { @MainActor in self?.receiveTalking(payload, on: channel) }
        })
        subscriptions.append(channel.onBroadcast(event: "rtc-signal") { [weak self] message in
            let payload = message["payload"]?.objectValue ?? [:]
            Task { @MainActor in self?.receiveSignal(payload, on: channel) }
        })
        tasks.append(Task { [weak self] in
            for await state in channel.statusChange {
                guard let self, self.channel === channel else { return }
                switch state {
                case .subscribed:
                    self.status = .live
                    await channel.track(state: ["name": .string(self.name), "online_at": .string(ISO8601DateFormatter().string(from: Date()))])
                case .unsubscribed: if self.power { self.status = .error }
                default: break
                }
            }
        })
        do { try await channel.subscribeWithError() } catch { status = .error }
    }

    func disconnect() async {
        tasks.forEach { $0.cancel() }
        tasks.removeAll()
        subscriptions.forEach { $0.cancel() }
        subscriptions.removeAll()
        voice.stop()
        presence.removeAll()
        talkers.removeAll()
        members = []
        if let channel { self.channel = nil; await supabase.realtimeV2.removeChannel(channel) }
        status = power ? .connecting : .off
    }

    /// Reconnect after the network returns or the app comes back to the screen.
    func ensureConnected() {
        if power && status != .live && status != .connecting { Task { await connect() } }
    }

    private func applyPresence(joins: [String: String], leaves: [String], on channel: RealtimeChannelV2) {
        guard channel === self.channel else { return }
        for (id, name) in joins { presence[id] = String(name.prefix(32)) }
        for id in leaves { presence.removeValue(forKey: id); talkers.removeValue(forKey: id) }
        members = presence.map { Member(id: $0.key, name: $0.value, isSelf: $0.key == clientId) }
            .sorted { ($0.isSelf ? 0 : 1, $0.name) < ($1.isSelf ? 0 : 1, $1.name) }
        voice.syncPeers(present: Array(presence.keys))
        voice.setAudible(Set(talkers.keys))
    }

    private func receiveTalking(_ payload: JSONObject, on channel: RealtimeChannelV2) {
        guard channel === self.channel, let sender = payload["senderId"]?.stringValue, sender != clientId, presence[sender] != nil else { return }
        let name = String((payload["name"]?.stringValue ?? "Guest").prefix(32))
        let on = payload["on"]?.boolValue ?? false
        let now = Date().timeIntervalSince1970 * 1000
        let sentAt = payload["at"]?.doubleValue ?? payload["at"]?.intValue.map(Double.init) ?? now
        let at = abs(now - sentAt) < 10_000 ? sentAt : now
        if on {
            let wasClear = talkers.isEmpty
            talkers[sender] = (name, at)
            if mode == .talking && (at < talkStartedAt || (at == talkStartedAt && sender < clientId)) {
                stopTalking()
                show("\(name) got the channel first.")
            }
            if wasClear && mode == .idle { Tone.play(.inbound, enabled: beeps) }
            DispatchQueue.main.asyncAfter(deadline: .now() + Config.maxTalkSeconds + 5) { [weak self] in
                if self?.talkers[sender]?.at == at { self?.talkers.removeValue(forKey: sender); self?.voice.setAudible(Set(self?.talkers.keys ?? [:].keys)) }
            }
        } else if talkers.removeValue(forKey: sender) != nil, talkers.isEmpty, mode == .idle {
            Tone.play(.outbound, enabled: beeps)
        }
        voice.setAudible(Set(talkers.keys))
    }

    private func receiveSignal(_ payload: JSONObject, on channel: RealtimeChannelV2) {
        guard channel === self.channel, payload["to"]?.stringValue == clientId,
              let from = payload["from"]?.stringValue, presence[from] != nil,
              let signal = payload["signal"]?.value as? [String: Any] else { return }
        voice.handleSignal(from: from, signal: signal)
    }

    private func sendSignal(to: String, signal: [String: Any]) {
        guard let channel, let json = RadioModel.jsonObject(["from": clientId, "to": to, "signal": signal]) else { return }
        Task { await channel.broadcast(event: "rtc-signal", message: json) }
    }

    private func sendTalking(_ on: Bool) {
        guard let channel, status == .live else { return }
        if on { talkStartedAt = (Date().timeIntervalSince1970 * 1000).rounded() }
        guard let json = RadioModel.jsonObject(["senderId": clientId, "name": name, "on": on, "at": talkStartedAt]) else { return }
        Task { await channel.broadcast(event: "talking", message: json) }
    }

    static func jsonObject(_ value: [String: Any]) -> JSONObject? {
        guard let data = try? JSONSerialization.data(withJSONObject: value) else { return nil }
        return try? JSONDecoder().decode(JSONObject.self, from: data)
    }

    // MARK: Push to talk

    func beginTalking() {
        guard mode == .idle else { return }
        guard power else { show("The radio is off. Tap the power button to turn it on."); return }
        if let busy = busyName { show("\(busy) is talking — wait for them to release."); return }
        Task {
            guard await Microphone.requestAccess() else { show("Allow microphone access to talk."); return }
            AudioRoute.configure(speaker: speakerOn)
            voice.transmit(true)
            mode = .talking
            talkSeconds = 0
            sendTalking(true)
            Tone.play(.start, enabled: beeps)
            talkTimer?.invalidate()
            talkTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
                Task { @MainActor in
                    guard let self else { return }
                    self.talkSeconds += 1
                    if Double(self.talkSeconds) >= Config.maxTalkSeconds {
                        self.stopTalking()
                        self.show("Released automatically after 60 seconds.")
                    }
                }
            }
        }
    }

    func stopTalking() {
        guard mode == .talking else { return }
        mode = .idle
        talkTimer?.invalidate()
        voice.transmit(false)
        sendTalking(false)
        Tone.play(.end, enabled: beeps)
    }

    // MARK: Messages

    func show(_ message: String) {
        toast = message
        toastTask?.cancel()
        toastTask = Task { try? await Task.sleep(for: .seconds(2.6)); if !Task.isCancelled { toast = nil } }
    }
}
