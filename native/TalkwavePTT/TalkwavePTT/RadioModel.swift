import AuthenticationServices
import AVFoundation
import Foundation
import MediaPlayer
import Network
import Supabase
import SwiftUI
import WebRTC

struct RadioChannel: Codable, Hashable, Identifiable {
    var name: String
    var code: String
    /// Private per-device key for this channel; keeps membership and host rights across reinstalls.
    var key: String?
    var id: String { code }

    static func newKey() -> String {
        (0..<16).map { _ in String(format: "%02x", UInt8.random(in: 0...255)) }.joined()
    }
}

private struct JoinRoomParams: Encodable { let p_topic: String; let p_key: String? }
private struct JoinRoomResult: Decodable { let host: String; let locked: Bool; let banned: [String]? }

private struct RosterParams: Encodable { let p_topic: String }
private struct RosterResult: Decodable {
    struct Row: Decodable { let id: String; let role: String?; let muted: Bool?; let team_name: String? }
    let members: [Row]?
}

struct Member: Identifiable, Hashable {
    let id: String
    let name: String
    let isSelf: Bool
    var detail = ""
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
    /// Email of the signed-in Google account; nil shows the sign-in screen.
    @Published var account: String?
    @Published var signingIn = false
    @Published private(set) var status: Status = .off
    @Published private(set) var members: [Member] = []
    @Published private(set) var talkers: [String: (name: String, at: Double)] = [:]
    @Published private(set) var mode: Mode = .idle
    @Published private(set) var talkSeconds: Int = 0
    @Published private(set) var linkVersion = 0
    /// The inner screen that is open, if any. One sheet for the whole window: several competing ones lost presentations.
    enum Screen: String, Identifiable { case newChannel, channel, users, sounds, account; var id: String { rawValue } }
    @Published var screen: Screen?
    @Published var toast: String?
    /// Vertical position of the side PTT key (0…1 of the radio height), saved per device.
    @Published var sideKeyPosition: Double
    @Published var aligningSideKey = false
    @Published var sideKeyLeft: Bool = UserDefaults.standard.bool(forKey: "sideKeyLeft")
    @Published private(set) var micLevel: Double = 0
    @Published private(set) var route: AudioRoute.Route = .speaker

    let voice = VoiceEngine()
    #if os(macOS)
    // The Mac app is ad-hoc signed, so the login keychain asks for the user's password whenever a new build
    // reads its saved session. Keep the session in the app's own sandbox container instead.
    private let supabase = SupabaseClient(supabaseURL: Config.supabaseURL, supabaseKey: Config.supabasePublishableKey,
                                          options: SupabaseClientOptions(auth: .init(storage: SandboxSessionStorage())))
    #else
    private let supabase = SupabaseClient(supabaseURL: Config.supabaseURL, supabaseKey: Config.supabasePublishableKey)
    #endif
    private var channel: RealtimeChannelV2?
    private var tasks: [Task<Void, Never>] = []
    private var subscriptions: [RealtimeSubscription] = []
    private struct Present { var name: String; var listening: Bool }
    private var presence: [String: Present] = [:] // clientId -> who
    private var roster: [String: (role: String, muted: Bool, team: String)] = [:]
    private var heldSignals: [(payload: JSONObject, at: Date)] = [] // signals that arrived just before their sender's presence
    private var talkHeartbeat: Timer?
    private var talkerTimers: [String: Task<Void, Never>] = [:]
    private var banned = Set<String>() // members the channel host removed
    private var roomHost: String?
    private var clientId = ""
    private var talkStartedAt: Double = 0
    private var talkTimer: Timer?
    private var toastTask: Task<Void, Never>?
    private let defaults = UserDefaults.standard
    private var connectStartedAt = Date.distantPast
    private let pathMonitor = NWPathMonitor()
    private var reconnectTimer: Timer?
    private var meterTimer: Timer?
    private var meterBusy = false
    private var connectGeneration = 0
    private var blockedCode: String? // channel that refused us until the user switches or powers on again
    private var routeObserver: NSObjectProtocol?
    private var headsetDownAt = Date.distantPast

    init() {
        let saved = (try? JSONDecoder().decode([RadioChannel].self, from: defaults.data(forKey: "channels") ?? Data())) ?? []
        var list = saved.isEmpty ? [RadioChannel(name: "My channel", code: RadioModel.newCode())] : saved
        for i in list.indices where (list[i].key ?? "").count < 16 { list[i].key = RadioChannel.newKey() }
        channels = list
        currentCode = defaults.string(forKey: "lastChannel").flatMap { code in list.contains { $0.code == code } ? code : nil } ?? list[0].code
        power = defaults.object(forKey: "power") as? Bool ?? true
        beeps = defaults.object(forKey: "beeps") as? Bool ?? true
        speakerOn = defaults.object(forKey: "speaker") as? Bool ?? true
        name = defaults.string(forKey: "name") ?? "Guest"
        sideKeyPosition = defaults.object(forKey: "sideKeyPosition") as? Double ?? 0.3
        defaults.set(try? JSONEncoder().encode(list), forKey: "channels")
        voice.sendSignal = { [weak self] to, signal in self?.sendSignal(to: to, signal: signal) }
        voice.onLinksChanged = { [weak self] in self?.linkVersion &+= 1 }
        route = AudioRoute.configure(speaker: speakerOn)
        #if os(macOS)
        voice.setOutputMuted(!speakerOn) // MUTE was shown after a restart but the voice played
        #endif
        if let session = supabase.auth.currentSession, !session.user.isAnonymous { account = session.user.email ?? "Google account" }
        if power && account != nil { Task { await connect() } }
        startReconnectWatch()
        startHeadsetButton()
        observeAudioRoute()
    }

    // MARK: Stay connected (network back, periodic check)

    private func startReconnectWatch() {
        pathMonitor.pathUpdateHandler = { [weak self] path in
            guard path.status == .satisfied else { return }
            Task { @MainActor in self?.ensureConnected() }
        }
        pathMonitor.start(queue: DispatchQueue(label: "talkwave.network"))
        reconnectTimer = Timer.scheduledTimer(withTimeInterval: 15, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.ensureConnected() }
        }
    }

    // MARK: Headset / AirPods / Bluetooth button = push-to-talk (tap to start, tap again to stop)

    private func startHeadsetButton() {
        #if os(iOS)
        let center = MPRemoteCommandCenter.shared()
        for command in [center.togglePlayPauseCommand, center.playCommand, center.pauseCommand] {
            command.isEnabled = true
            command.addTarget { [weak self] _ in
                Task { @MainActor in self?.headsetButtonPressed() }
                return .success
            }
        }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = [MPMediaItemPropertyTitle: "Talkwave-PTT", MPMediaItemPropertyArtist: "Radio on"]
        #endif
    }

    private func headsetButtonPressed() {
        guard Date().timeIntervalSince(headsetDownAt) > 0.3 else { return } // ignore duplicate events
        headsetDownAt = Date()
        if mode == .talking { stopTalking() } else { beginTalking() }
    }

    // MARK: Audio route (Bluetooth / headset connected or removed)

    private func observeAudioRoute() {
        #if os(iOS)
        routeObserver = NotificationCenter.default.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { [weak self] note in
            // Only react to a device being plugged in or removed; our own override also posts this
            // notification, and reconfiguring on it caused a feedback loop that froze the UI.
            let raw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
            let reason = raw.flatMap(AVAudioSession.RouteChangeReason.init(rawValue:))
            Task { @MainActor in
                guard let self else { return }
                let previous = self.route
                if reason == .newDeviceAvailable || reason == .oldDeviceUnavailable {
                    AudioRoute.applySpeaker(self.speakerOn)
                }
                self.route = AudioRoute.current()
                guard previous != self.route else { return }
                switch self.route {
                case .bluetooth: self.show("Bluetooth headset connected.")
                case .headset: self.show("Headset connected.")
                default: if previous == .bluetooth { self.show("Bluetooth headset disconnected.") }
                }
            }
        }
        #endif
    }

    // MARK: Derived state

    var current: RadioChannel { channels.first { $0.code == currentCode } ?? channels[0] }
    /// Keyboard shortcuts work only on the radio itself: signed in and no inner screen open.
    var keysActive: Bool { account != nil && screen == nil }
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
        if presence[member.id]?.listening == true { return "LISTENING" }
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

    func channelCodeProblem(_ raw: String) -> String? {
        let code = RadioModel.cleanCode(raw)
        if raw.trimmingCharacters(in: .whitespaces).isEmpty { return nil }
        return code.replacingOccurrences(of: "-", with: "").count < 6 ? "Invite codes are at least 6 characters." : nil
    }

    func renameCurrent(_ raw: String) {
        let trimmed = String(raw.trimmingCharacters(in: .whitespacesAndNewlines).prefix(28))
        guard !trimmed.isEmpty, let i = channels.firstIndex(where: { $0.code == currentCode }) else { return }
        channels[i].name = trimmed
        saveChannels()
    }

    func removeCurrent() {
        guard channels.count > 1, let i = channels.firstIndex(where: { $0.code == currentCode }) else { return }
        let gone = channels[i]
        select(channels[i == 0 ? 1 : i - 1].code)
        channels.removeAll { $0.code == gone.code }
        saveChannels()
        show("Removed \(gone.name).")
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
            channels.append(RadioChannel(name: name, code: code, key: RadioChannel.newKey()))
            saveChannels()
        }
        select(code)
        show(joining.isEmpty ? "Created \(name). Tap INVITE to add people." : "Joined \(name).")
        return true
    }

    func inviteText() -> String {
        var components = URLComponents(url: Config.publicURL, resolvingAgainstBaseURL: false)!
        components.queryItems = [URLQueryItem(name: "join", value: current.code), URLQueryItem(name: "name", value: current.name)]
        let appLink = "talkwave-ptt://join?join=\(current.code)&name=\(current.name.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? "")"
        return "Join \"\(current.name)\" on Talkwave-PTT — invite code: \(current.code)\n\(components.url!.absoluteString)\nApp: \(appLink)"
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
        AudioRoute.applySpeaker(speakerOn)
        let route = AudioRoute.current()
        #if os(macOS)
        voice.setOutputMuted(!speakerOn)
        show(speakerOn ? "Speaker on." : "Channel voice muted.")
        #else
        self.route = route
        if route == .bluetooth { show("Bluetooth headset connected — voice plays in the headset.") }
        else if route == .headset { show("Headset connected — voice plays in the headset.") }
        else if speakerOn { show("Loudspeaker on.") }
        else if route == .speaker { show("This device has no earpiece, so the loudspeaker stays on.") }
        else { show("Earpiece — hold the phone to your ear.") }
        #endif
        Tone.play(.key, enabled: beeps)
    }

    var routeLabel: String {
        #if os(macOS)
        return speakerOn ? "SPK" : "MUTE"
        #else
        switch route {
        case .bluetooth: return "BT"
        case .headset: return "HDST"
        case .earpiece: return "EAR"
        case .speaker: return "SPK"
        }
        #endif
    }

    func toggleAlignSideKey() {
        aligningSideKey.toggle()
        if aligningSideKey { show("Drag the orange side key level with your phone's side button. Drag it across to switch edges. Tap the name again when done.") }
        else { defaults.set(sideKeyPosition, forKey: "sideKeyPosition"); defaults.set(sideKeyLeft, forKey: "sideKeyLeft"); show("Side key position saved.") }
    }

    func togglePower() {
        power.toggle()
        if power { blockedCode = nil }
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

    // MARK: Google sign-in (required)

    func signInWithGoogle() async {
        signingIn = true
        defer { signingIn = false }
        do {
            // Own web-auth session: the SDK helper asserts the main actor inside a callback macOS runs on a
            // background XPC queue, which crashes on some Macs (seen on Intel, macOS 26).
            let direct = try supabase.auth.getOAuthSignInURL(provider: .google, redirectTo: URL(string: "talkwave-ptt://auth-callback")!)
            // Start from our own site so the system prompt names kssp-apps.github.io, not the Supabase host;
            // that page forwards the same query to Supabase.
            var hop = URLComponents(string: "https://kssp-apps.github.io/talkwave-ptt/auth/google/")!
            hop.percentEncodedQuery = URLComponents(url: direct, resolvingAgainstBaseURL: false)?.percentEncodedQuery
            let start = hop.url ?? direct
            let callback = try await WebSignIn.run(start, scheme: "talkwave-ptt")
            let session = try await supabase.auth.session(from: callback)
            account = session.user.email ?? "Google account"
            if name == "Guest", let full = session.user.userMetadata["full_name"]?.stringValue ?? session.user.userMetadata["name"]?.stringValue {
                setName(full)
            }
            if power { await connect() }
        } catch {
            if (error as NSError).code != 1 { show("Google sign-in failed. Try again.") } // 1 = user cancelled
        }
    }

    /// Email and password, like MySplitIt. Returns a message to show, or nil when signed in.
    func signInWithEmail(_ email: String, password: String) async -> String? {
        do {
            let session = try await supabase.auth.signIn(email: email.trimmingCharacters(in: .whitespaces).lowercased(), password: password)
            account = session.user.email ?? email
            if power { await connect() }
            return nil
        } catch { return RadioModel.authMessage(error) }
    }

    /// Makes an account and emails a confirmation link. Returns a message to show.
    func createEmailAccount(_ email: String, password: String) async -> String {
        do {
            let clean = email.trimmingCharacters(in: .whitespaces).lowercased()
            let result = try await supabase.auth.signUp(email: clean, password: password, redirectTo: Config.publicURL)
            if let session = result.session { account = session.user.email ?? clean; if power { await connect() }; return "" }
            return "We emailed a link to \(clean). Tap it to confirm your address, then sign in."
        } catch { return RadioModel.authMessage(error) }
    }

    func resetPassword(_ email: String) async -> String {
        do {
            let clean = email.trimmingCharacters(in: .whitespaces).lowercased()
            try await supabase.auth.resetPasswordForEmail(clean, redirectTo: Config.publicURL)
            return "If \(clean) has a Talkwave account, we've emailed it a link to set a new password."
        } catch { return RadioModel.authMessage(error) }
    }

    static func authMessage(_ error: Error) -> String {
        let m = String(describing: error).lowercased()
        if m.contains("invalid login credentials") || m.contains("invalid_credentials") { return "Wrong email or password." }
        if m.contains("email not confirmed") { return "Confirm your email first: tap the link we emailed you." }
        if m.contains("already registered") { return "That email already has an account. Sign in instead." }
        if m.contains("password") && m.contains("weak") || m.contains("at least") { return "Choose a longer password (at least 8 characters)." }
        if m.contains("rate") { return "Too many tries. Wait a minute and try again." }
        return "Something went wrong. Try again."
    }

    func signOut() async {
        await disconnect()
        try? await supabase.auth.signOut()
        account = nil
    }

    func deleteAccount() async {
        do {
            await disconnect()
            try await supabase.rpc("delete_my_account").execute()
            try? await supabase.auth.signOut(scope: .local)
            account = nil
            show("Your account was deleted.")
        } catch { show("Couldn't delete the account. Try again.") }
    }

    // MARK: Realtime connection

    func connect() async {
        connectGeneration &+= 1
        let generation = connectGeneration
        await disconnect()
        guard power, generation == connectGeneration, blockedCode != current.code else { return }
        status = .connecting
        connectStartedAt = Date()
        let topic = "talkwave:\(current.code)"
        var accessToken = ""
        // The signed-in Google account is this install's identity; the server checks it for the channel lock.
        do {
            guard account != nil else { status = .off; return }
            let session = try await supabase.auth.session // refreshes an expired token
            accessToken = session.accessToken
            await supabase.realtimeV2.setAuth(session.accessToken)
            clientId = session.user.id.uuidString.lowercased()
            let access: JoinRoomResult = try await supabase.rpc("join_room", params: JoinRoomParams(p_topic: topic, p_key: current.key)).execute().value
            roomHost = access.host.lowercased()
            banned = Set((access.banned ?? []).map { $0.lowercased() })
        } catch {
            guard generation == connectGeneration else { return }
            let text = String(describing: error)
            if text.contains("removed") { status = .error; show("The channel host removed you from this channel."); blockedCode = current.code; return }
            if text.contains("locked") { status = .error; show("This channel is locked by its host."); blockedCode = current.code; return }
            status = .error
            return
        }
        await voice.start(clientId: clientId, accessToken: accessToken)
        guard generation == connectGeneration else { return }
        let id = clientId
        let channel = supabase.realtimeV2.channel(topic) {
            $0.broadcast.receiveOwnBroadcasts = false
            $0.presence.key = id
            $0.isPrivate = true
        }
        self.channel = channel

        subscriptions.append(channel.onPresenceChange { [weak self] action in
            let joins = action.joins.mapValues { Present(name: String(($0.state["name"]?.stringValue ?? "Guest").prefix(32)), listening: $0.state["mode"]?.stringValue == "listen") }
            let leaves = Array(action.leaves.keys)
            Task { @MainActor in self?.applyPresence(joins: joins, leaves: leaves, on: channel) }
        })
        subscriptions.append(channel.onBroadcast(event: "talking") { [weak self] message in
            let payload = message["payload"]?.objectValue ?? [:]
            Task { @MainActor in self?.receiveTalking(payload, on: channel) }
        })
        subscriptions.append(channel.onBroadcast(event: "remove-member") { [weak self] message in
            let payload = message["payload"]?.objectValue ?? [:]
            Task { @MainActor in self?.receiveRemoval(payload, on: channel) }
        })
        subscriptions.append(channel.onBroadcast(event: "member-update") { [weak self] _ in
            Task { @MainActor in await self?.loadRoster(topic, on: channel) }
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
                    await self.loadRoster(topic, on: channel)
                case .unsubscribed: if self.power { self.status = .error }
                default: break
                }
            }
        })
        do { try await channel.subscribeWithError() } catch { if generation == connectGeneration { status = .error } }
    }

    /// Host-set roles, mutes and team names (same RPC as the web app). Optional: without it nobody is restricted here.
    private func loadRoster(_ topic: String, on channel: RealtimeChannelV2) async {
        guard let result: RosterResult = try? await supabase.rpc("room_roster", params: RosterParams(p_topic: topic)).execute().value,
              channel === self.channel else { return }
        roster = Dictionary((result.members ?? []).map { ($0.id.lowercased(), ($0.role ?? "member", $0.muted ?? false, $0.team_name ?? "")) }, uniquingKeysWith: { a, _ in a })
        if mode == .talking, silenced(clientId) { stopTalking(); show("The host muted you.") }
        rebuildMembers()
    }

    private func silenced(_ id: String) -> Bool {
        guard id != roomHost, let r = roster[id] else { return false }
        return r.muted || r.role == "listener"
    }

    private func detail(_ id: String) -> String {
        let r = roster[id]
        var parts = [String]()
        if id == roomHost { parts.append("Host") } else if r?.role == "cohost" { parts.append("Co-host") } else if r?.role == "listener" { parts.append("Listen only") }
        if r?.muted == true { parts.append("Muted") }
        if let team = r?.team, !team.isEmpty { parts.append(team) }
        return parts.joined(separator: " · ")
    }

    func disconnect() async {
        tasks.forEach { $0.cancel() }
        tasks.removeAll()
        subscriptions.forEach { $0.cancel() }
        subscriptions.removeAll()
        voice.stop()
        presence.removeAll()
        roster.removeAll()
        heldSignals.removeAll()
        talkers.removeAll()
        talkerTimers.values.forEach { $0.cancel() }
        talkerTimers.removeAll()
        voice.setAudible([])
        members = []
        if let channel { self.channel = nil; await supabase.realtimeV2.removeChannel(channel) }
        status = power ? .connecting : .off
    }

    /// Reconnect after the network returns or the app comes back to the screen.
    func ensureConnected() {
        guard power, status != .live, Date().timeIntervalSince(connectStartedAt) > 20 else { return }
        Task { await connect() }
    }

    private func applyPresence(joins: [String: Present], leaves: [String], on channel: RealtimeChannelV2) {
        guard channel === self.channel else { return }
        // A member who updates their presence (new name) arrives as a leave and a join together: they never left.
        for id in leaves where joins[id] == nil { presence.removeValue(forKey: id); dropTalker(id) }
        for (id, who) in joins where !banned.contains(id) { presence[id] = who }
        rebuildMembers()
        voice.syncPeers(present: Array(presence.keys))
        voice.setAudible(Set(talkers.keys))
        let waiting = heldSignals.filter { Date().timeIntervalSince($0.at) < 10 }
        heldSignals.removeAll()
        for item in waiting { receiveSignal(item.payload, on: channel) }
    }

    private func rebuildMembers() {
        members = presence.map { Member(id: $0.key, name: $0.value.name, isSelf: $0.key == clientId, detail: detail($0.key)) }
            .sorted { ($0.isSelf ? 0 : 1, $0.name.lowercased(), $0.id) < ($1.isSelf ? 0 : 1, $1.name.lowercased(), $1.id) }
    }

    private func dropTalker(_ id: String) {
        talkerTimers.removeValue(forKey: id)?.cancel()
        talkers.removeValue(forKey: id)
        voice.setAudible(Set(talkers.keys))
    }

    private func receiveRemoval(_ payload: JSONObject, on channel: RealtimeChannelV2) {
        guard channel === self.channel, let sender = payload["senderId"]?.stringValue, sender == roomHost,
              let target = payload["targetId"]?.stringValue else { return }
        if target == clientId {
            blockedCode = current.code
            show("The channel host removed you from this channel.")
            Task { await disconnect(); status = .error }
            return
        }
        banned.insert(target)
        presence.removeValue(forKey: target)
        dropTalker(target)
        applyPresence(joins: [:], leaves: [], on: channel)
    }

    private func receiveTalking(_ payload: JSONObject, on channel: RealtimeChannelV2) {
        guard channel === self.channel, let sender = payload["senderId"]?.stringValue, sender != clientId, presence[sender] != nil else { return }
        // Direct talk to someone else: not for this radio, so the channel isn't busy here.
        if let to = payload["to"]?.stringValue, to != clientId { return }
        let name = String((payload["name"]?.stringValue ?? "Guest").prefix(32))
        let on = payload["on"]?.boolValue ?? false
        let now = Date().timeIntervalSince1970 * 1000
        let sentAt = payload["at"]?.doubleValue ?? payload["at"]?.intValue.map(Double.init) ?? now
        let at = abs(now - sentAt) < 10_000 ? sentAt : now
        if on {
            guard !silenced(sender) else { return }
            let wasClear = talkers.isEmpty
            talkers[sender] = (name, at)
            if mode == .talking && (at < talkStartedAt || (at == talkStartedAt && sender < clientId)) {
                stopTalking()
                show("\(name) got the channel first.")
            }
            if wasClear && mode == .idle { Tone.play(.inbound, enabled: beeps) }
            // Speakers repeat this every 1.5 s, so a lost "released" message only holds the line for 4 s.
            talkerTimers[sender]?.cancel()
            talkerTimers[sender] = Task { [weak self] in
                try? await Task.sleep(for: .seconds(4))
                guard !Task.isCancelled, let self else { return }
                self.dropTalker(sender)
            }
        } else if talkers[sender] != nil {
            dropTalker(sender)
            if talkers.isEmpty, mode == .idle { Tone.play(.outbound, enabled: beeps) }
        }
        voice.setAudible(Set(talkers.keys))
    }

    private func receiveSignal(_ payload: JSONObject, on channel: RealtimeChannelV2) {
        guard channel === self.channel, payload["to"]?.stringValue == clientId,
              let from = payload["from"]?.stringValue else { return }
        guard presence[from] != nil else {
            heldSignals.append((payload, Date()))
            if heldSignals.count > 100 { heldSignals.removeFirst() }
            return
        }
        guard let signal = payload["signal"]?.value as? [String: Any] else { return }
        voice.handleSignal(from: from, signal: signal)
    }

    private func sendSignal(to: String, signal: [String: Any]) {
        guard let channel, let json = RadioModel.jsonObject(["from": clientId, "to": to, "signal": signal]) else { return }
        Task { await channel.broadcast(event: "rtc-signal", message: json) }
    }

    private func sendTalking(_ on: Bool, heartbeat: Bool = false) {
        guard let channel, status == .live else { return }
        if on && !heartbeat { talkStartedAt = (Date().timeIntervalSince1970 * 1000).rounded() }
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
        guard status == .live else { show(status == .connecting ? "Connecting… try again in a moment." : "Not connected. Reconnecting…"); return }
        if silenced(clientId) { show(roster[clientId]?.role == "listener" ? "You're listen-only on this channel." : "The host muted you."); return }
        if let busy = busyName { Haptics.warning(); show("\(busy) is talking — wait for them to release."); return }
        if !Microphone.isGranted {
            Task { if !(await Microphone.requestAccess()) { show("Allow microphone access to talk.") } else { show("Microphone ready. Hold to talk.") } }
            return
        }
        do {
            voice.transmit(true)
            mode = .talking
            talkSeconds = 0
            sendTalking(true)
            // Listeners drop a speaker they haven't heard from for 4 s: keep saying it.
            talkHeartbeat?.invalidate()
            talkHeartbeat = Timer.scheduledTimer(withTimeInterval: 1.5, repeats: true) { [weak self] _ in
                Task { @MainActor in if let self, self.mode == .talking { self.sendTalking(true, heartbeat: true) } }
            }
            Tone.play(.start, enabled: beeps)
            Haptics.tap()
            meterTimer?.invalidate()
            meterTimer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
                Task { @MainActor in
                    guard let self, self.mode == .talking, !self.meterBusy else { return }
                    self.meterBusy = true
                    let level = await self.voice.microphoneLevel()
                    self.meterBusy = false
                    if self.mode == .talking, abs(level - self.micLevel) > 0.03 { self.micLevel = level }
                }
            }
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
        meterTimer?.invalidate()
        micLevel = 0
        talkHeartbeat?.invalidate()
        voice.transmit(false)
        sendTalking(false)
        Task { [weak self] in // repeat the stop once in case it was lost
            try? await Task.sleep(for: .milliseconds(400))
            if let self, self.mode == .idle { self.sendTalking(false) }
        }
        Tone.play(.end, enabled: beeps)
    }

    // MARK: Messages

    func show(_ message: String) {
        toast = message
        toastTask?.cancel()
        toastTask = Task { try? await Task.sleep(for: .seconds(2.6)); if !Task.isCancelled { toast = nil } }
    }
}


/// Runs ASWebAuthenticationSession and resumes on whatever queue the system calls back on.
@MainActor
final class WebSignIn: NSObject, ASWebAuthenticationPresentationContextProviding {
    private static var current: WebSignIn?
    private var session: ASWebAuthenticationSession?

    static func run(_ url: URL, scheme: String) async throws -> URL {
        let box = WebSignIn()
        current = box
        defer { current = nil }
        return try await withCheckedThrowingContinuation { (cont: CheckedContinuation<URL, Error>) in
            let s = ASWebAuthenticationSession(url: url, callbackURLScheme: scheme) { @Sendable callback, error in
                if let callback { cont.resume(returning: callback) }
                else { cont.resume(throwing: error ?? NSError(domain: "WebSignIn", code: 1)) }
            }
            s.presentationContextProvider = box
            s.prefersEphemeralWebBrowserSession = false
            box.session = s
            if !s.start() { cont.resume(throwing: NSError(domain: "WebSignIn", code: 2)) }
        }
    }

    nonisolated func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        MainActor.assumeIsolated {
            #if os(macOS)
            return NSApplication.shared.keyWindow ?? NSApplication.shared.windows.first ?? ASPresentationAnchor()
            #else
            return UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first ?? ASPresentationAnchor()
            #endif
        }
    }
}

#if os(macOS)
/// Session storage in the sandbox container (Application Support), readable only by this app and user.
struct SandboxSessionStorage: AuthLocalStorage {
    private func url(_ key: String) throws -> URL {
        let dir = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appendingPathComponent("Auth", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        return dir.appendingPathComponent(key.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "session")
    }
    func store(key: String, value: Data) throws {
        let file = try url(key)
        try value.write(to: file, options: .atomic)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
    }
    func retrieve(key: String) throws -> Data? { try? Data(contentsOf: url(key)) }
    func remove(key: String) throws { try? FileManager.default.removeItem(at: url(key)) }
}
#endif
