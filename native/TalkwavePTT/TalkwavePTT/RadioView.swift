import SwiftUI

// MARK: Palette (matches the web radio)

extension Color {
    static let bodyHi = Color(red: 0.20, green: 0.22, blue: 0.23)
    static let bodyMid = Color(red: 0.14, green: 0.15, blue: 0.16)
    static let bodyLo = Color(red: 0.07, green: 0.08, blue: 0.09)
    static let lcdHi = Color(red: 0.79, green: 0.86, blue: 0.64)
    static let lcd = Color(red: 0.72, green: 0.80, blue: 0.56)
    static let lcdOff = Color(red: 0.20, green: 0.24, blue: 0.16)
    static let lcdInk = Color(red: 0.12, green: 0.16, blue: 0.07)
    static let keyHi = Color(red: 0.23, green: 0.25, blue: 0.27)
    static let keyLo = Color(red: 0.17, green: 0.19, blue: 0.20)
    static let keyInk = Color(red: 0.91, green: 0.92, blue: 0.90)
    static let ptt = Color(red: 0.91, green: 0.44, blue: 0.11)
    static let pttLo = Color(red: 0.71, green: 0.32, blue: 0.06)
    static let tx = Color(red: 1.0, green: 0.23, blue: 0.18)
    static let rx = Color(red: 0.24, green: 0.86, blue: 0.42)
    static let accent = Color(red: 1.0, green: 0.70, blue: 0.48)
}

struct ContentView: View {
    @EnvironmentObject var radio: RadioModel
    @Environment(\.scenePhase) private var phase
    @State private var showNewFromKeyboard = false

    var body: some View {
        GeometryReader { geo in
            #if os(macOS)
            let wide = geo.size.width >= 640 // Mac: always the side-by-side console layout
            #else
            let wide = geo.size.width >= 820
            #endif
            ZStack {
                RadialGradient(colors: [Color(red: 0.23, green: 0.25, blue: 0.27), Color(red: 0.07, green: 0.07, blue: 0.08)],
                               center: .top, startRadius: 0, endRadius: geo.size.height)
                    .ignoresSafeArea()
                if wide {
                    let tall = geo.size.height >= 1000
                    VStack(spacing: 22) {
                        RadioView(compact: false, station: true).frame(maxWidth: 1180)
                        ConsoleView(tray: true, threeColumns: geo.size.width >= 1024)
                            .frame(maxWidth: 1180).frame(height: tall ? 380 : min(280, geo.size.height * 0.34))
                    }
                    .padding(.horizontal, 44).padding(.top, 40).padding(.bottom, 24)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    RadioView(compact: true)
                        .padding(.horizontal, 12)
                        .padding(radio.sideKeyLeft ? .leading : .trailing, 8)
                        .padding(.top, 28)
                        .padding(.bottom, 8)
                }
                if radio.account == nil { LoginView() }
                if let toast = radio.toast {
                    VStack {
                        Spacer()
                        Text(toast)
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundStyle(Color.keyInk)
                            .padding(.horizontal, 16).padding(.vertical, 10)
                            .background(Color.black.opacity(0.85), in: RoundedRectangle(cornerRadius: 14))
                            .overlay(RoundedRectangle(cornerRadius: 14).stroke(Color.keyHi))
                            .padding(.bottom, 24).padding(.horizontal, 20)
                            .multilineTextAlignment(.center)
                    }
                    .transition(.opacity)
                    .allowsHitTesting(false)
                }
            }
            .animation(.easeOut(duration: 0.2), value: radio.toast)
        }
        .preferredColorScheme(.dark)
        .onChange(of: phase) { _, newPhase in
            if newPhase == .active { radio.ensureConnected() } else { radio.stopTalking() } // stop when the window/app loses focus
        }
        .focusable()
        .focusEffectDisabled()
        .onKeyPress(.space, phases: [.down, .up]) { press in
            if press.phase == .down { radio.beginTalking() } else { radio.stopTalking() }
            return .handled
        }
        .onKeyPress(.leftArrow) { radio.step(-1); return .handled }
        .onKeyPress(.rightArrow) { radio.step(1); return .handled }
        .onKeyPress(characters: CharacterSet(charactersIn: "nNbBpP")) { press in
            switch press.characters.lowercased() {
            case "n": showNewFromKeyboard = true
            case "b": radio.toggleBeeps()
            case "p": radio.togglePower()
            default: return .ignored
            }
            return .handled
        }
        .sheet(isPresented: $showNewFromKeyboard) { NewChannelSheet() }
    }
}

// MARK: The radio

struct RadioView: View {
    @EnvironmentObject var radio: RadioModel
    let compact: Bool
    var station = false
    @State private var showNew = false
    @State private var showUsers = false
    @State private var showName = false
    @State private var showAccount = false
    @Environment(\.openURL) private var openURL
    @State private var showDeleteConfirm = false
    @State private var showSounds = false
    @State private var draftName = ""

    var body: some View {
        Group { if station { stationLayout } else { handheldLayout } }
        .saturation(radio.power ? 1 : 0.2)
        .sheet(isPresented: $showNew) { NewChannelSheet() }
        .sheet(isPresented: $showUsers) { MembersSheet() }
        .sheet(isPresented: $showSounds) { SoundsSheet() }
        .alert("Your name on the channel", isPresented: $showName) {
            TextField("Name", text: $draftName)
            Button("Save") { radio.setName(draftName) }
            Button("Account…") { showAccount = true }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(radio.account.map { "Signed in as \($0)" } ?? "")
        }
        .confirmationDialog("Account", isPresented: $showAccount, titleVisibility: .visible) {
            Button("Sign out") { Task { await radio.signOut() } }
            Button("Delete account", role: .destructive) { showDeleteConfirm = true }
            Button("Privacy policy") { openURL(URL(string: "https://kssp-apps.github.io/talkwave-ptt/privacy/")!) }
            Button("Terms of use") { openURL(URL(string: "https://kssp-apps.github.io/talkwave-ptt/terms/")!) }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(radio.account.map { "Signed in as \($0)" } ?? "")
        }
        .alert("Delete your Talkwave account?", isPresented: $showDeleteConfirm) {
            Button("Delete", role: .destructive) { Task { await radio.deleteAccount() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("This removes your Google sign-in and channel memberships from the server and can't be undone.")
        }
    }

    /// Desktop base station, same grid as the web desktop layout:
    /// grille | display | talk key, with channel keys and function keys underneath.
    private var stationLayout: some View {
        VStack(spacing: 16) {
            header.padding(.bottom, 4)
            Divider().overlay(Color.white.opacity(0.05))
            GeometryReader { geo in
                let gap: CGFloat = geo.size.width < 900 ? 14 : 20
                let unit = (geo.size.width - gap * 2) / 3.85
                HStack(alignment: .top, spacing: gap) {
                    VStack(spacing: 16) {
                        HStack(alignment: .top, spacing: gap) {
                            Grille().frame(width: unit * 0.85).frame(minHeight: 150, maxHeight: .infinity)
                            LCDView().frame(width: unit * 2).frame(minHeight: 190, maxHeight: .infinity)
                        }
                        HStack(spacing: gap) {
                            HStack(spacing: 12) {
                                KeyButton(title: "◀ CH", height: 56, size: 16) { radio.step(-1) }
                                KeyButton(title: "CH ▶", height: 56, size: 16) { radio.step(1) }
                            }
                            .frame(width: unit * 0.85)
                            HStack(spacing: 10) {
                                KeyButton(title: "NEW", tint: .accent, height: 56) { showNew = true }
                                KeyButton(title: "USERS", tint: .accent, height: 56) { showUsers = true }
                                ShareLink(item: radio.inviteText()) { KeyLabel(title: "INVITE", height: 56) }.buttonStyle(.plain)
                                KeyButton(title: "BEEP", tint: radio.beeps ? .keyInk : .gray, height: 56) { showSounds = true }
                                KeyButton(title: radio.speakerOn ? "SPKR" : speakerOffLabel, tint: radio.speakerOn ? .keyInk : Color(red: 0.5, green: 0.83, blue: 1), height: 56) { radio.toggleSpeaker() }
                            }
                            .frame(width: unit * 2)
                        }
                    }
                    PTTBar().frame(width: unit).frame(maxHeight: .infinity)
                }
            }
            .frame(minHeight: 270, idealHeight: 290, maxHeight: 340)
        }
        .padding(.horizontal, 26).padding(.top, 18).padding(.bottom, 22)
        .background(RadioCasing())
        .overlay(alignment: .topTrailing) { Antenna().offset(x: -56, y: -34) }
    }

    private var handheldLayout: some View {
        VStack(spacing: 12) {
            header
            Grille().frame(height: compact ? 34 : 26).padding(.horizontal, 22)
            LCDView()
            HStack(spacing: 10) {
                KeyButton(title: "◀ CH", height: compact ? 56 : 48, size: 16) { radio.step(-1) }
                KeyButton(title: "CH ▶", height: compact ? 56 : 48, size: 16) { radio.step(1) }
            }
            HStack(spacing: 8) {
                KeyButton(title: "NEW", tint: .accent, pill: true) { showNew = true }
                if compact { KeyButton(title: "USERS", tint: .accent, pill: true) { showUsers = true } }
                ShareLink(item: radio.inviteText()) { KeyLabel(title: "INVITE", pill: true) }.buttonStyle(.plain)
                KeyButton(title: "BEEP", tint: radio.beeps ? .keyInk : .gray, pill: true) { showSounds = true }
                KeyButton(title: radio.speakerOn ? "SPKR" : speakerOffLabel, tint: radio.speakerOn ? .keyInk : Color(red: 0.5, green: 0.83, blue: 1), pill: true) { radio.toggleSpeaker() }
            }
            PTTBar().frame(maxHeight: compact ? .infinity : 150).frame(minHeight: 110)
        }
        .padding(.horizontal, 18).padding(.top, 16).padding(.bottom, 20)
        .background(RadioCasing())
        .coordinateSpace(name: "radio")
        .overlay(alignment: .topLeading) { Antenna().offset(x: 34, y: -30) }
        .overlay(alignment: .topTrailing) {
            if compact {
                GeometryReader { geo in
                    SidePTT(height: geo.size.height, radioWidth: geo.size.width)
                        .position(x: radio.sideKeyLeft ? -13 : geo.size.width + 13, y: geo.size.height * radio.sideKeyPosition)
                }
            }
        }
    }

    private var speakerOffLabel: String {
        #if os(macOS)
        "MUTE"
        #else
        "EAR"
        #endif
    }

    private var header: some View {
        HStack(spacing: 10) {
            Image(systemName: "flipphone").foregroundStyle(Color.ptt).font(.system(size: 15, weight: .bold))
            Text("Talkwave-PTT").font(.system(size: compact ? 17 : 15, weight: .bold)).foregroundStyle(radio.aligningSideKey ? Color.ptt : Color(white: 0.8))
                .lineLimit(1).minimumScaleFactor(0.6).layoutPriority(1)
                .onTapGesture { if compact { radio.toggleAlignSideKey() } }
            Spacer()
            Circle()
                .fill(radio.mode == .talking ? Color.tx : radio.busyName != nil ? Color.rx : Color(white: 0.12))
                .frame(width: 11, height: 11)
                .shadow(color: radio.mode == .talking ? .tx : radio.busyName != nil ? .rx : .clear, radius: 6)
            PowerButton()
            Button { draftName = radio.name; showName = true } label: {
                Text(String(radio.name.prefix(1)).uppercased())
                    .font(.system(size: 13, weight: .heavy)).foregroundStyle(Color(white: 0.85))
                    .frame(width: 38, height: 38)
                    .background(Circle().fill(AngularGradient(colors: [.keyHi, .bodyMid, .keyHi, .bodyMid, .keyHi], center: .center)))
                    .overlay(Circle().inset(by: 7).fill(Color.bodyMid))
                    .overlay(Text(String(radio.name.prefix(1)).uppercased()).font(.system(size: 13, weight: .heavy)).foregroundStyle(Color(white: 0.85)))
                    .shadow(color: .black.opacity(0.6), radius: 3, y: 3)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Change your name")
        }
        .padding(.leading, station ? 0 : 50)
    }
}

struct RadioCasing: View {
    var body: some View {
        UnevenRoundedRectangle(topLeadingRadius: 34, bottomLeadingRadius: 46, bottomTrailingRadius: 46, topTrailingRadius: 34)
            .fill(LinearGradient(colors: [.bodyHi, .bodyMid, .bodyLo], startPoint: .topLeading, endPoint: .bottomTrailing))
            .overlay(UnevenRoundedRectangle(topLeadingRadius: 34, bottomLeadingRadius: 46, bottomTrailingRadius: 46, topTrailingRadius: 34)
                .stroke(Color.black, lineWidth: 3))
            .shadow(color: .black.opacity(0.7), radius: 24, y: 20)
    }
}

struct Antenna: View {
    var body: some View {
        RoundedRectangle(cornerRadius: 9)
            .fill(LinearGradient(colors: [Color(white: 0.1), Color(white: 0.24), Color(white: 0.1)], startPoint: .leading, endPoint: .trailing))
            .frame(width: 26, height: 40)
            .overlay(VStack(spacing: 4) { ForEach(0..<3) { _ in Capsule().fill(.black.opacity(0.4)).frame(height: 3) } }.padding(.horizontal, 5).padding(.top, 6), alignment: .top)
            .overlay(RoundedRectangle(cornerRadius: 9).stroke(Color.black, lineWidth: 2))
    }
}

struct Grille: View {
    var body: some View {
        Canvas { context, size in
            for x in stride(from: 6.0, to: size.width - 4, by: 9) {
                for y in stride(from: 6.0, to: size.height - 4, by: 9) {
                    context.fill(Path(ellipseIn: CGRect(x: x, y: y, width: 3.4, height: 3.4)), with: .color(.black))
                }
            }
        }
        .background(RoundedRectangle(cornerRadius: 12).fill(Color(red: 0.11, green: 0.12, blue: 0.13)))
        .clipShape(RoundedRectangle(cornerRadius: 12))
    }
}

struct PowerButton: View {
    @EnvironmentObject var radio: RadioModel
    var body: some View {
        Button { radio.togglePower() } label: {
            Image(systemName: "power")
                .font(.system(size: 16, weight: .bold))
                .foregroundStyle(radio.power ? Color.rx : Color.tx)
                .shadow(color: radio.power ? .rx : .tx, radius: 5)
                .frame(width: 38, height: 38)
                .background(Circle().fill(RadialGradient(colors: [Color(white: 0.35), Color(white: 0.15), Color(white: 0.08)], center: .init(x: 0.35, y: 0.3), startRadius: 0, endRadius: 30)))
                .overlay(Circle().stroke(Color.black, lineWidth: 2))
                .overlay(Circle().inset(by: 4).stroke(Color(white: 0.24), lineWidth: 1.5))
                .shadow(color: .black.opacity(0.6), radius: 4, y: 3)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(radio.power ? "Turn radio off" : "Turn radio on")
    }
}

// MARK: LCD

struct LCDView: View {
    @EnvironmentObject var radio: RadioModel
    private let mono = "Menlo"

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: 12)
                .fill(radio.power ? AnyShapeStyle(LinearGradient(colors: [.lcdHi, .lcd], startPoint: .top, endPoint: .bottom)) : AnyShapeStyle(Color.lcdOff))
            if radio.power {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 6) {
                        SignalBars(bars: radio.signalBars)
                        tag(radio.status.rawValue, filled: false)
                        tag(radio.mode == .talking ? "TX" : "RX", filled: radio.mode == .talking)
                        tag("♪", filled: false).opacity(radio.beeps ? 1 : 0.35)
                        tag(radio.routeLabel, filled: false)
                        Spacer()
                        Image(systemName: "battery.100").font(.system(size: 16))
                    }
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text("CH").font(.custom(mono, size: 13).bold())
                        Text(String(format: "%02d", radio.channelNumber)).font(.custom(mono, size: 46).bold())
                        Text(radio.current.name.uppercased()).font(.custom(mono, size: 16).bold()).lineLimit(1)
                    }
                    Text(statusLine).font(.custom(mono, size: 21).bold()).lineLimit(1)
                    Text(subLine).font(.custom(mono, size: 11).bold()).monospacedDigit()
                    Meter(level: radio.micLevel).frame(height: 8)
                    HStack {
                        Text("\(radio.members.count) ON")
                        Spacer()
                        Text("CODE \(radio.current.code.uppercased())")
                    }
                    .font(.custom(mono, size: 10).bold())
                }
                .foregroundStyle(Color.lcdInk)
                .padding(.horizontal, 12).padding(.vertical, 10)
            } else {
                Text("OFF").font(.custom(mono, size: 30).bold()).kerning(6).foregroundStyle(Color(red: 0.33, green: 0.39, blue: 0.29))
            }
        }
        .frame(minHeight: 170)
        .padding(5)
        .background(RoundedRectangle(cornerRadius: 16).fill(Color(white: 0.05)))
        .id(radio.linkVersion)
    }

    private var statusLine: String {
        if radio.mode == .talking { return "TX ▸ \(radio.name.uppercased())" }
        if let busy = radio.busyName { return "RX ◂ \(busy.uppercased())" }
        return "READY"
    }

    private var subLine: String {
        if radio.mode == .talking { return String(format: "%d:%02d · MAX 1:00", radio.talkSeconds / 60, radio.talkSeconds % 60) }
        if radio.busyName != nil { return "CHANNEL BUSY" }
        return "HOLD PTT TO TALK"
    }

    private func tag(_ text: String, filled: Bool) -> some View {
        Text(text).font(.custom(mono, size: 10).bold())
            .padding(.horizontal, 4).padding(.vertical, 1)
            .foregroundStyle(filled ? Color.lcd : Color.lcdInk)
            .background(RoundedRectangle(cornerRadius: 3).fill(filled ? Color.lcdInk : .clear))
            .overlay(RoundedRectangle(cornerRadius: 3).stroke(Color.lcdInk, lineWidth: 1.5))
    }
}

struct SignalBars: View {
    let bars: Int
    var body: some View {
        HStack(alignment: .bottom, spacing: 2) {
            ForEach(0..<4) { i in
                Rectangle().fill(i < bars ? Color.lcdInk : Color.lcdInk.opacity(0.22)).frame(width: 3, height: CGFloat(4 + i * 3))
            }
        }
    }
}

struct Meter: View {
    let level: Double
    var body: some View {
        GeometryReader { geo in
            let segments = Int(geo.size.width / 8)
            HStack(spacing: 2) {
                ForEach(0..<max(segments, 1), id: \.self) { i in
                    Rectangle().fill(Double(i) / Double(max(segments, 1)) < level ? Color.lcdInk : Color.lcdInk.opacity(0.22)).frame(width: 6)
                }
            }
        }
        .animation(.linear(duration: 0.08), value: level)
    }
}

// MARK: Keys

struct KeyLabel: View {
    let title: String
    var tint: Color = .keyInk
    var height: CGFloat = 40
    var size: CGFloat = 12
    var pill = false
    var body: some View {
        Text(title)
            .font(.system(size: size, weight: .heavy)).kerning(0.6)
            .foregroundStyle(tint)
            .lineLimit(1).minimumScaleFactor(0.7)
            .frame(maxWidth: .infinity).frame(height: height)
            .background(RoundedRectangle(cornerRadius: pill ? height / 2 : 14)
                .fill(LinearGradient(colors: [.keyHi, .keyLo], startPoint: .top, endPoint: .bottom))
                .shadow(color: .black, radius: 0, y: 3)
                .shadow(color: .black.opacity(0.5), radius: 4, y: 4))
    }
}

struct KeyButton: View {
    let title: String
    var tint: Color = .keyInk
    var height: CGFloat = 40
    var size: CGFloat = 12
    var pill = false
    let action: () -> Void
    init(title: String, tint: Color = .keyInk, height: CGFloat = 40, size: CGFloat = 12, pill: Bool = false, action: @escaping () -> Void) {
        self.title = title; self.tint = tint; self.height = height; self.size = size; self.pill = pill; self.action = action
    }
    var body: some View {
        Button(action: action) { KeyLabel(title: title, tint: tint, height: height, size: size, pill: pill) }
            .buttonStyle(PressStyle())
    }
}

struct PressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.offset(y: configuration.isPressed ? 2 : 0).brightness(configuration.isPressed ? -0.05 : 0)
    }
}

// MARK: Push to talk

struct PTTBar: View {
    @EnvironmentObject var radio: RadioModel
    @State private var holding = false

    var body: some View {
        let talking = radio.mode == .talking
        let busy = radio.busyName != nil
        ZStack {
            UnevenRoundedRectangle(topLeadingRadius: 22, bottomLeadingRadius: 34, bottomTrailingRadius: 34, topTrailingRadius: 22)
                .fill(LinearGradient(colors: talking ? [Color(red: 1, green: 0.42, blue: 0.33), .tx, Color(red: 0.7, green: 0.12, blue: 0.08)]
                                     : [Color(red: 0.96, green: 0.54, blue: 0.24), .ptt, .pttLo], startPoint: .top, endPoint: .bottom))
                .shadow(color: talking ? .tx.opacity(0.6) : .black, radius: talking ? 18 : 0, y: talking ? 0 : 6)
            VStack(spacing: 6) {
                HStack(spacing: 3) { ForEach(0..<26) { _ in Capsule().fill(.black.opacity(0.16)).frame(width: 3, height: 16) } }
                    .padding(.top, 12)
                Spacer()
                Text(talking ? "ON AIR" : busy ? "BUSY" : "HOLD TO TALK")
                    .font(.system(size: 22, weight: .black)).kerning(2)
                    .foregroundStyle(Color(red: 0.16, green: 0.08, blue: 0.02))
                Spacer()
            }
        }
        .saturation(busy ? 0.15 : 1)
        .brightness(busy ? -0.15 : 0)
        .offset(y: holding ? 4 : 0)
        .contentShape(Rectangle())
        .gesture(DragGesture(minimumDistance: 0)
            .onChanged { _ in if !holding { holding = true; radio.beginTalking() } }
            .onEnded { _ in holding = false; radio.stopTalking() })
        .accessibilityLabel("Hold to talk")
        .accessibilityAddTraits(.isButton)
    }
}

/// Slim key on the right edge of the radio (iPhone/iPad).
struct SidePTT: View {
    @EnvironmentObject var radio: RadioModel
    let height: CGFloat
    var radioWidth: CGFloat? = nil
    @State private var holding = false
    var body: some View {
        let on = holding || radio.mode == .talking
        let aligning = radio.aligningSideKey
        let left = radio.sideKeyLeft
        UnevenRoundedRectangle(topLeadingRadius: left ? 8 : 0, bottomLeadingRadius: left ? 8 : 0, bottomTrailingRadius: left ? 0 : 8, topTrailingRadius: left ? 0 : 8)
            .fill(aligning ? AnyShapeStyle(Color.ptt) : on ? AnyShapeStyle(LinearGradient(colors: [.tx, Color(red: 0.35, green: 0.06, blue: 0.04)], startPoint: .leading, endPoint: .trailing))
                  : AnyShapeStyle(LinearGradient(colors: [Color(white: 0.23), Color(white: 0.09)], startPoint: .leading, endPoint: .trailing)))
            .frame(width: aligning ? 22 : on ? 18 : 14, height: 120)
            .overlay(Text("PTT").font(.system(size: 9, weight: .black)).kerning(1.5).foregroundStyle(on ? .white : Color(white: 0.6)).rotationEffect(.degrees(left ? -90 : 90)).fixedSize())
            .shadow(color: on ? .tx.opacity(0.7) : .black.opacity(0.6), radius: on ? 10 : 4)
            .gesture(DragGesture(minimumDistance: 0, coordinateSpace: .named("radio"))
                .onChanged { value in
                    if aligning {
                        radio.sideKeyPosition = min(0.9, max(0.08, value.location.y / max(height, 1)))
                        // drag across the screen to move the key to the other edge
                        if let width = radioWidth {
                            let wantLeft = value.location.x < width / 2
                            if wantLeft != radio.sideKeyLeft { radio.sideKeyLeft = wantLeft }
                        }
                    } else if !holding { holding = true; radio.beginTalking() }
                }
                .onEnded { _ in if !aligning { holding = false; radio.stopTalking() } })
            .accessibilityLabel("Side push to talk")
    }
}

// MARK: Sheets & console

struct NewChannelSheet: View {
    @EnvironmentObject var radio: RadioModel
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var code = ""
    var body: some View {
        NavigationStack {
            Form {
                TextField("Channel name (e.g. Family group)", text: $name)
                Section(footer: Text("Leave the code empty to create a new private channel.")) {
                    TextField("Invite code (e.g. k7p2-x9qa)", text: $code)
                        #if os(iOS)
                        .textInputAutocapitalization(.never)
                        #endif
                        .autocorrectionDisabled()
                }
            }
            .navigationTitle("New or join channel")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Save") { if radio.addChannel(name: name, code: code) { dismiss() } } }
            }
        }
        .frame(minWidth: 340, minHeight: 260)
    }
}

struct MemberRows: View {
    @EnvironmentObject var radio: RadioModel
    var body: some View {
        if radio.members.isEmpty {
            Text(radio.power ? "Nobody else is here yet. Share the invite code." : "The radio is off.").foregroundStyle(.secondary).font(.callout)
        }
        ForEach(radio.members) { member in
            let label = radio.linkLabel(for: member)
            HStack(spacing: 10) {
                Text(String(member.name.prefix(1)).uppercased()).font(.system(size: 12, weight: .heavy))
                    .frame(width: 28, height: 28).background(Circle().fill(Color.keyHi))
                    .foregroundStyle(label == "TALKING" ? Color.tx : Color.keyInk)
                Text(member.name + (member.isSelf ? " (you)" : "")).font(.system(size: 14, weight: .semibold))
                Spacer()
                Text(label).font(.system(size: 10, weight: .heavy)).kerning(0.8)
                    .foregroundStyle(label == "TALKING" ? Color.tx : label == "NO VOICE" ? Color.accent : .secondary)
            }
        }
    }
}

struct MembersSheet: View {
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            List { MemberRows() }
                .navigationTitle("In channel")
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .frame(minWidth: 320, minHeight: 300)
    }
}

/// Side panel on iPad landscape and Mac: channels, members, keyboard shortcuts.
struct ConsoleView: View {
    @EnvironmentObject var radio: RadioModel
    var tray = false
    var threeColumns = true
    @State private var showNew = false
    var body: some View {
        Group {
            if tray {
                HStack(alignment: .top, spacing: 16) {
                    channelsPanel
                    membersPanel
                    if threeColumns { keyboardPanel }
                }
            } else {
                ScrollView { VStack(alignment: .leading, spacing: 16) { channelsPanel; membersPanel; keyboardPanel } }
            }
        }
        .sheet(isPresented: $showNew) { NewChannelSheet() }
    }

    private var channelsPanel: some View {
                panel("CHANNELS") {
                    ForEach(Array(radio.channels.enumerated()), id: \.element.code) { index, channel in
                        Button { radio.select(channel.code) } label: {
                            HStack(spacing: 10) {
                                Text(String(format: "%02d", index + 1)).font(.custom("Menlo", size: 13).bold()).foregroundStyle(Color.lcd)
                                Text(channel.name).font(.system(size: 14, weight: .bold)).foregroundStyle(Color.keyInk)
                                if channel.code == radio.currentCode && (radio.busyName != nil || radio.mode == .talking) {
                                    Circle().fill(Color.tx).frame(width: 8, height: 8).shadow(color: .tx, radius: 4)
                                }
                                Spacer()
                                Text(channel.code).font(.custom("Menlo", size: 11)).foregroundStyle(.secondary)
                            }
                            .padding(10)
                            .background(RoundedRectangle(cornerRadius: 12).fill(channel.code == radio.currentCode ? Color(red: 0.18, green: 0.14, blue: 0.11) : Color.bodyMid))
                            .overlay(RoundedRectangle(cornerRadius: 12).stroke(channel.code == radio.currentCode ? Color.ptt : Color.keyHi))
                        }
                        .buttonStyle(.plain)
                    }
                    Button("＋ New or join channel") { showNew = true }
                        .buttonStyle(.plain).foregroundStyle(Color.accent).font(.system(size: 14, weight: .bold))
                        .frame(maxWidth: .infinity).padding(10)
                        .overlay(RoundedRectangle(cornerRadius: 12).stroke(style: StrokeStyle(lineWidth: 1, dash: [4])).foregroundStyle(Color.keyHi))
                }
    }
    private var membersPanel: some View { panel("IN CHANNEL · \(radio.members.count)") { MemberRows() } }
    private var keyboardPanel: some View {
        panel("KEYBOARD") {
            Text("Space — hold to talk").font(.callout)
            Text("← → — change channel").font(.callout)
            Text("N — new channel · B — beeps · P — power").font(.callout)
        }
    }

    private func panel<Content: View>(_ title: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.system(size: 11, weight: .heavy)).kerning(1.6).foregroundStyle(.secondary)
            if tray {
                ScrollView { VStack(alignment: .leading, spacing: 8) { content() }.frame(maxWidth: .infinity, alignment: .leading) }
            } else {
                content()
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, maxHeight: tray ? .infinity : nil, alignment: .topLeading)
        .background(RoundedRectangle(cornerRadius: 18).fill(Color(red: 0.11, green: 0.12, blue: 0.13).opacity(0.9)))
        .overlay(RoundedRectangle(cornerRadius: 18).stroke(Color.keyHi))
    }
}


/// BEEP key: pick the radio sound for each moment, any time.
struct SoundsSheet: View {
    @EnvironmentObject var radio: RadioModel
    @Environment(\.dismiss) private var dismiss
    @State private var choices: [String: Int] = Dictionary(uniqueKeysWithValues: Tone.groups.map { ($0.key, Tone.choice($0.key)) })

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Toggle("Beeps on", isOn: Binding(get: { radio.beeps }, set: { if $0 != radio.beeps { radio.toggleBeeps() } }))
                        .tint(.ptt)
                } footer: { Text("Tap a sound to hear it and use it.") }
                ForEach(Tone.groups, id: \.key) { group in
                    Section(group.title) {
                        ForEach(group.options.indices, id: \.self) { index in
                            Button {
                                choices[group.key] = index
                                Tone.setChoice(group.key, index)
                                Tone.play(group.kind, enabled: true)
                            } label: {
                                HStack {
                                    Text(group.options[index].0).foregroundStyle(.primary)
                                    Spacer()
                                    if choices[group.key] == index { Image(systemName: "checkmark").foregroundStyle(Color.ptt) }
                                }
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }
            .navigationTitle("Radio sounds")
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .frame(minWidth: 360, minHeight: 520)
    }
}


/// Required sign-in (Google or email, like MySplitIt), shown until an account is signed in.
struct LoginView: View {
    @EnvironmentObject var radio: RadioModel
    @State private var emailMode = false
    @State private var creating = false
    @State private var email = ""
    @State private var password = ""
    @State private var busy = false
    @State private var message = ""
    @State private var info = ""

    private var ready: Bool { email.contains("@") && email.contains(".") && password.count >= (creating ? 8 : 1) }

    var body: some View {
        ZStack {
            Color.black.opacity(0.7).ignoresSafeArea()
            VStack(alignment: .leading, spacing: 12) {
                Text("Welcome to Talkwave-PTT").font(.system(size: 22, weight: .bold)).foregroundStyle(Color.keyInk)
                Text("Sign in to use the radio. Your account keeps your channels and host controls on every device.")
                    .font(.system(size: 15)).foregroundStyle(Color(white: 0.75)).fixedSize(horizontal: false, vertical: true)
                if !emailMode {
                    Button { Task { await radio.signInWithGoogle() } } label: {
                        HStack(spacing: 10) {
                            Text("G").font(.system(size: 18, weight: .bold)).foregroundStyle(.blue)
                            Text(radio.signingIn ? "Signing in…" : "Continue with Google").font(.system(size: 16, weight: .semibold))
                        }
                        .frame(maxWidth: .infinity).padding(.vertical, 13)
                        .background(Capsule().fill(.white)).foregroundStyle(Color(white: 0.12))
                    }.buttonStyle(.plain).disabled(radio.signingIn)
                    Button { emailMode = true; message = ""; info = "" } label: {
                        Text("Continue with email").font(.system(size: 16, weight: .semibold)).frame(maxWidth: .infinity).padding(.vertical, 13)
                            .background(Capsule().stroke(Color(white: 0.35))).foregroundStyle(Color.keyInk)
                    }.buttonStyle(.plain)
                } else {
                    Picker("", selection: $creating) { Text("Sign in").tag(false); Text("New account").tag(true) }
                        .pickerStyle(.segmented).onChange(of: creating) { message = ""; info = "" }
                    TextField("Email", text: $email)
                        .textContentType(.emailAddress)
                        #if os(iOS)
                        .keyboardType(.emailAddress).textInputAutocapitalization(.never)
                        #endif
                        .autocorrectionDisabled().textFieldStyle(.roundedBorder)
                    SecureField(creating ? "Choose a password (8+ characters)" : "Password", text: $password)
                        .textContentType(creating ? .newPassword : .password).textFieldStyle(.roundedBorder)
                    Button {
                        busy = true; message = ""; info = ""
                        Task {
                            if creating { let r = await radio.createEmailAccount(email, password: password); if !r.isEmpty { info = r; creating = false } }
                            else if let r = await radio.signInWithEmail(email, password: password) { message = r }
                            busy = false
                        }
                    } label: {
                        Text(busy ? "Please wait…" : creating ? "Create account" : "Sign in").font(.system(size: 15, weight: .heavy))
                            .frame(maxWidth: .infinity).padding(.vertical, 12).background(Capsule().fill(Color.orange)).foregroundStyle(Color(red: 0.16, green: 0.08, blue: 0.02))
                    }.buttonStyle(.plain).disabled(!ready || busy)
                    if !creating {
                        Button("Forgot password?") {
                            guard email.contains("@") else { message = "Type your email above, then tap Forgot password."; return }
                            Task { info = await radio.resetPassword(email) }
                        }.tint(.orange)
                    }
                    Button("Other ways to sign in") { emailMode = false; message = ""; info = "" }.tint(.orange)
                }
                if !message.isEmpty { Text(message).font(.system(size: 13)).foregroundStyle(.orange) }
                if !info.isEmpty { Text(info).font(.system(size: 13)).foregroundStyle(.green) }
                HStack(spacing: 6) {
                    Link("Privacy", destination: URL(string: "https://kssp-apps.github.io/talkwave-ptt/privacy/")!)
                    Text("·").foregroundStyle(.gray)
                    Link("Terms", destination: URL(string: "https://kssp-apps.github.io/talkwave-ptt/terms/")!)
                }.font(.system(size: 13)).tint(.orange)
            }
            .padding(24).frame(maxWidth: 420)
            .background(RoundedRectangle(cornerRadius: 22).fill(Color(red: 0.13, green: 0.14, blue: 0.15)))
            .padding(24)
        }
    }
}
