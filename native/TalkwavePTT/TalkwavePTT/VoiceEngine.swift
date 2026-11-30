import Foundation
import WebRTC

/// Peer-to-peer voice links (WebRTC), compatible with the web/Android versions.
/// The microphone track stays attached to every link while the radio is on; pressing PTT only
/// enables the track, so voice starts instantly. TURN relay credentials come from the Supabase function.
@MainActor
final class VoiceEngine: NSObject {
    enum LinkState: String { case linking, connected, failed }

    /// Sends a signalling message ({type, description|candidate}) to one peer via the realtime channel.
    var sendSignal: ((_ to: String, _ signal: [String: Any]) -> Void)?
    var onLinksChanged: (() -> Void)?

    private(set) var clientId = ""
    private let factory: RTCPeerConnectionFactory
    private var iceServers: [RTCIceServer] = [RTCIceServer(urlStrings: ["stun:stun.l.google.com:19302"])]
    private var iceExpires = Date.distantPast
    private(set) var relayAvailable = false

    private var peers: [String: Peer] = [:]
    private var localTrack: RTCAudioTrack?
    private var audibleIds: Set<String> = []
    private var outputMuted = false
    private var watchdog: Timer?

    final class Peer {
        let pc: RTCPeerConnection
        let created = Date()
        var lastRepair = Date.distantPast
        var pendingCandidates: [RTCIceCandidate] = []
        var offering = false
        var linkId: String? // tags this link's offer, answer and candidates, so replies to an older link are ignored
        init(pc: RTCPeerConnection) { self.pc = pc }
    }

    override init() {
        RTCInitializeSSL()
        factory = RTCPeerConnectionFactory(encoderFactory: RTCDefaultVideoEncoderFactory(), decoderFactory: RTCDefaultVideoDecoderFactory())
        super.init()
    }

    // MARK: Session

    func start(clientId: String, accessToken: String) async {
        self.clientId = clientId
        await loadIceServers(accessToken: accessToken)
        if localTrack == nil {
            let constraints = RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: ["googEchoCancellation": "true", "googNoiseSuppression": "true", "googAutoGainControl": "true"])
            let source = factory.audioSource(with: constraints)
            let track = factory.audioTrack(with: source, trackId: "mic")
            track.isEnabled = false
            localTrack = track
        }
        watchdog?.invalidate()
        watchdog = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.checkLinks() }
        }
    }

    func stop() {
        watchdog?.invalidate()
        watchdog = nil
        for id in Array(peers.keys) { dropPeer(id) }
        localTrack?.isEnabled = false
    }

    /// Instant PTT: just enable/disable the already-attached microphone track.
    func transmit(_ on: Bool) { localTrack?.isEnabled = on }

    func setAudible(_ ids: Set<String>) { audibleIds = ids; applyAudible() }
    func setOutputMuted(_ muted: Bool) { outputMuted = muted; applyAudible() }

    func linkState(_ id: String) -> LinkState {
        guard let pc = peers[id]?.pc else { return .linking }
        switch pc.connectionState {
        case .connected: return .connected
        case .failed, .disconnected, .closed: return .failed
        default: return .linking
        }
    }

    /// Microphone level 0…1 while transmitting (from WebRTC's own stats).
    func microphoneLevel() async -> Double {
        guard let pc = peers.values.first(where: { $0.pc.connectionState == .connected })?.pc else { return 0 }
        return await withCheckedContinuation { continuation in
            pc.statistics { report in
                var level = 0.0
                for stat in report.statistics.values where stat.type == "media-source" {
                    if let value = stat.values["audioLevel"] as? NSNumber { level = max(level, value.doubleValue) }
                }
                continuation.resume(returning: min(1, level * 3))
            }
        }
    }

    var connectedCount: Int { peers.values.filter { $0.pc.connectionState == .connected }.count }
    var linkCount: Int { peers.count }

    // MARK: TURN relay

    private func loadIceServers(accessToken: String) async {
        guard Date() >= iceExpires else { return }
        var request = URLRequest(url: Config.turnCredentialsURL, timeoutInterval: 5)
        request.httpMethod = "POST"
        request.setValue(Config.supabasePublishableKey, forHTTPHeaderField: "apikey")
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = Data("{}".utf8)
        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            guard (response as? HTTPURLResponse)?.statusCode == 200,
                  let json = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw URLError(.badServerResponse) }
            let raw: [[String: Any]] = (json["iceServers"] as? [[String: Any]]) ?? ((json["iceServers"] as? [String: Any]).map { [$0] } ?? [])
            var servers = [RTCIceServer(urlStrings: ["stun:stun.l.google.com:19302"])]
            for entry in raw {
                let urls = (entry["urls"] as? [String]) ?? ((entry["urls"] as? String).map { [$0] } ?? [])
                let usable = urls.filter { !$0.contains(":53?") && !$0.hasSuffix(":53") }
                guard !usable.isEmpty else { continue }
                servers.append(RTCIceServer(urlStrings: usable, username: entry["username"] as? String, credential: entry["credential"] as? String))
            }
            iceServers = servers
            relayAvailable = servers.contains { $0.urlStrings.contains { $0.hasPrefix("turn") } }
            let ttl = (json["ttl"] as? Double) ?? 3600
            iceExpires = Date().addingTimeInterval(max(60, ttl - 300))
        } catch {
            relayAvailable = false
            iceExpires = Date().addingTimeInterval(60)
        }
    }

    // MARK: Peers

    /// Same rule as the web app: the side with the larger client ID makes the offer.
    private func shouldOffer(_ peerId: String) -> Bool { clientId > peerId }

    func syncPeers(present: [String]) {
        let others = present.filter { $0 != clientId }
        for id in Array(peers.keys) where !others.contains(id) { dropPeer(id) }
        for id in others {
            let peer = createPeer(id)
            if shouldOffer(id) && peer.pc.localDescription == nil { sendOffer(id, peer) }
        }
    }

    @discardableResult
    private func createPeer(_ id: String) -> Peer {
        if let existing = peers[id] { return existing }
        let config = RTCConfiguration()
        config.iceServers = iceServers
        config.sdpSemantics = .unifiedPlan
        config.bundlePolicy = .maxBundle
        config.continualGatheringPolicy = .gatherContinually
        let constraints = RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)
        let delegate = PeerDelegate(peerId: id, engine: self)
        guard let pc = factory.peerConnection(with: config, constraints: constraints, delegate: delegate) else {
            fatalError("Could not create a WebRTC peer connection")
        }
        objc_setAssociatedObject(pc, &PeerDelegate.key, delegate, .OBJC_ASSOCIATION_RETAIN)
        let peer = Peer(pc: pc)
        peers[id] = peer
        if shouldOffer(id) {
            let initial = RTCRtpTransceiverInit()
            initial.direction = .sendRecv
            pc.addTransceiver(of: .audio, init: initial)
            attachMic(pc)
        }
        onLinksChanged?()
        return peer
    }

    private func attachMic(_ pc: RTCPeerConnection) {
        guard let track = localTrack else { return }
        if let transceiver = pc.transceivers.first(where: { $0.mediaType == .audio }), transceiver.sender.track == nil {
            transceiver.sender.track = track
        }
    }

    private func dropPeer(_ id: String) {
        guard let peer = peers.removeValue(forKey: id) else { return }
        peer.pc.close()
        onLinksChanged?()
    }

    private func sendOffer(_ id: String, _ peer: Peer) {
        guard peer.pc.signalingState == .stable, !peer.offering else { return }
        peer.offering = true
        let linkId = String(UUID().uuidString.prefix(8)).lowercased()
        peer.linkId = linkId
        let constraints = RTCMediaConstraints(mandatoryConstraints: ["OfferToReceiveAudio": "true"], optionalConstraints: nil)
        peer.pc.offer(for: constraints) { [weak self] sdp, _ in
            guard let raw = sdp else { Task { @MainActor in peer.offering = false }; return }
            let sdp = RTCSessionDescription(type: .offer, sdp: VoiceEngine.lowLatency(raw.sdp))
            peer.pc.setLocalDescription(sdp) { _ in
                Task { @MainActor in
                    peer.offering = false
                    self?.sendSignal?(id, ["type": "offer", "description": ["type": "offer", "sdp": sdp.sdp], "id": linkId])
                }
            }
        }
    }

    private func restartPeer(_ id: String) {
        dropPeer(id)
        let peer = createPeer(id)
        peer.lastRepair = Date()
        sendOffer(id, peer)
    }

    /// Same voice settings as the web app: 10 ms Opus packets, error correction, and silence sent as almost nothing.
    nonisolated static func lowLatency(_ sdp: String) -> String {
        guard let map = sdp.range(of: "a=rtpmap:[0-9]+ opus/48000", options: [.regularExpression, .caseInsensitive]),
              let type = sdp[map].split(separator: ":").last?.split(separator: " ").first else { return sdp }
        var lines = sdp.components(separatedBy: "\r\n").filter { !$0.hasPrefix("a=ptime:") && !$0.hasPrefix("a=maxptime:") }
        guard let i = lines.firstIndex(where: { $0.hasPrefix("a=fmtp:\(type) ") }) else { return sdp }
        let head = "a=fmtp:\(type) "
        var params = lines[i].dropFirst(head.count).split(separator: ";").map { $0.trimmingCharacters(in: .whitespaces) }
        for (key, value) in [("minptime", "10"), ("useinbandfec", "1"), ("usedtx", "1")] {
            params.removeAll { $0.hasPrefix(key + "=") }
            params.append("\(key)=\(value)")
        }
        lines[i] = head + params.joined(separator: ";")
        lines.insert("a=ptime:10", at: i + 1)
        return lines.joined(separator: "\r\n")
    }

    // MARK: Signalling

    func handleSignal(from: String, signal: [String: Any]) {
        guard let type = signal["type"] as? String else { return }
        switch type {
        case "request-offer":
            if shouldOffer(from) { restartPeer(from) }
        case "offer":
            guard let desc = signal["description"] as? [String: Any], let sdp = desc["sdp"] as? String else { return }
            if let existing = peers[from], existing.pc.signalingState != .stable || existing.pc.remoteDescription != nil { dropPeer(from) }
            let peer = createPeer(from)
            let linkId = signal["id"] as? String
            peer.linkId = linkId
            peer.pc.setRemoteDescription(RTCSessionDescription(type: .offer, sdp: VoiceEngine.lowLatency(sdp))) { [weak self] error in
                Task { @MainActor in
                    guard let self, error == nil else { return }
                    for transceiver in peer.pc.transceivers where transceiver.mediaType == .audio {
                        var err: NSError?
                        transceiver.setDirection(.sendRecv, error: &err)
                    }
                    self.attachMic(peer.pc)
                    self.flushCandidates(peer)
                    let constraints = RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)
                    peer.pc.answer(for: constraints) { answer, err in
                        guard let raw = answer else { return }
                        let answer = RTCSessionDescription(type: .answer, sdp: VoiceEngine.lowLatency(raw.sdp))
                        peer.pc.setLocalDescription(answer) { _ in
                            Task { @MainActor in
                                var reply: [String: Any] = ["type": "answer", "description": ["type": "answer", "sdp": answer.sdp]]
                                if let linkId { reply["id"] = linkId }
                                self.sendSignal?(from, reply)
                            }
                        }
                    }
                }
            }
        case "answer":
            guard let peer = peers[from], peer.pc.signalingState == .haveLocalOffer,
                  let desc = signal["description"] as? [String: Any], let sdp = desc["sdp"] as? String else { return }
            if let id = signal["id"] as? String, let mine = peer.linkId, id != mine { return } // answer to an older offer
            peer.pc.setRemoteDescription(RTCSessionDescription(type: .answer, sdp: VoiceEngine.lowLatency(sdp))) { [weak self] _ in
                Task { @MainActor in self?.flushCandidates(peer) }
            }
        case "ice":
            guard let c = signal["candidate"] as? [String: Any], let sdp = c["candidate"] as? String, !sdp.isEmpty else { return }
            let candidate = RTCIceCandidate(sdp: sdp, sdpMLineIndex: Int32((c["sdpMLineIndex"] as? Int) ?? 0), sdpMid: c["sdpMid"] as? String)
            let peer = peers[from] ?? createPeer(from)
            if let id = signal["id"] as? String, let mine = peer.linkId, id != mine { return } // candidate of a closed link
            if peer.pc.remoteDescription != nil { peer.pc.add(candidate) { _ in } } else { peer.pendingCandidates.append(candidate) }
        default:
            break
        }
    }

    private func flushCandidates(_ peer: Peer) {
        let list = peer.pendingCandidates
        peer.pendingCandidates.removeAll()
        for candidate in list { peer.pc.add(candidate) { _ in } }
    }

    fileprivate func localCandidate(_ candidate: RTCIceCandidate, for id: String) {
        var signal: [String: Any] = ["type": "ice", "candidate": ["candidate": candidate.sdp, "sdpMid": candidate.sdpMid ?? "0", "sdpMLineIndex": Int(candidate.sdpMLineIndex)]]
        if let link = peers[id]?.linkId { signal["id"] = link }
        sendSignal?(id, signal)
    }

    fileprivate func linkChanged() {
        applyAudible()
        onLinksChanged?()
    }

    /// While someone holds the channel only they are audible; when clear, everyone is.
    private func applyAudible() {
        for (id, peer) in peers {
            let audible = !outputMuted && (audibleIds.isEmpty || audibleIds.contains(id))
            for transceiver in peer.pc.transceivers where transceiver.mediaType == .audio {
                transceiver.receiver.track?.isEnabled = audible
            }
        }
    }

    private func checkLinks() {
        let now = Date()
        for (id, peer) in peers {
            let state = peer.pc.connectionState
            let healthy = state == .connected || (state == .connecting && now.timeIntervalSince(peer.created) < 8)
            if healthy || now.timeIntervalSince(max(peer.created, peer.lastRepair)) < 8 { continue }
            peer.lastRepair = now
            if shouldOffer(id) { restartPeer(id) } else { sendSignal?(id, ["type": "request-offer"]) }
        }
    }
}

/// WebRTC calls its delegate on a background thread; hop to the main actor.
private final class PeerDelegate: NSObject, RTCPeerConnectionDelegate {
    static var key = 0
    let peerId: String
    weak var engine: VoiceEngine?
    init(peerId: String, engine: VoiceEngine) { self.peerId = peerId; self.engine = engine }

    func peerConnection(_ pc: RTCPeerConnection, didGenerate candidate: RTCIceCandidate) {
        let id = peerId
        Task { @MainActor [weak engine] in engine?.localCandidate(candidate, for: id) }
    }
    func peerConnection(_ pc: RTCPeerConnection, didChange newState: RTCPeerConnectionState) {
        Task { @MainActor [weak engine] in engine?.linkChanged() }
    }
    func peerConnection(_ pc: RTCPeerConnection, didAdd rtpReceiver: RTCRtpReceiver, streams: [RTCMediaStream]) {
        Task { @MainActor [weak engine] in engine?.linkChanged() }
    }
    func peerConnection(_ pc: RTCPeerConnection, didChange stateChanged: RTCSignalingState) {}
    func peerConnection(_ pc: RTCPeerConnection, didAdd stream: RTCMediaStream) {}
    func peerConnection(_ pc: RTCPeerConnection, didRemove stream: RTCMediaStream) {}
    func peerConnectionShouldNegotiate(_ pc: RTCPeerConnection) {}
    func peerConnection(_ pc: RTCPeerConnection, didChange newState: RTCIceConnectionState) {}
    func peerConnection(_ pc: RTCPeerConnection, didChange newState: RTCIceGatheringState) {}
    func peerConnection(_ pc: RTCPeerConnection, didRemove candidates: [RTCIceCandidate]) {}
    func peerConnection(_ pc: RTCPeerConnection, didOpen dataChannel: RTCDataChannel) {}
}
