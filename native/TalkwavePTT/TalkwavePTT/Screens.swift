import SwiftUI

// Every inner screen, built from plain stacks with a set size. NavigationStack, Form and List inside a Mac sheet
// clipped their labels, lost their padding and could collapse to an empty panel.

/// Common frame: title bar, scrolling content, Done.
struct ScreenFrame<Content: View>: View {
    let title: String
    var width: CGFloat = 440
    var height: CGFloat = 480
    @ViewBuilder let content: () -> Content
    @EnvironmentObject var radio: RadioModel

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(title).font(.system(size: 18, weight: .bold)).foregroundStyle(Color.keyInk)
                Spacer()
                Button { radio.screen = nil } label: {
                    Image(systemName: "xmark").font(.system(size: 12, weight: .heavy)).foregroundStyle(Color.keyInk)
                        .frame(width: 30, height: 30).background(Circle().fill(Color.keyHi))
                }
                .buttonStyle(.plain).keyboardShortcut(.cancelAction).accessibilityLabel("Close")
            }
            .padding(.horizontal, 20).padding(.vertical, 14)
            Rectangle().fill(Color.white.opacity(0.08)).frame(height: 1)
            ScrollView {
                VStack(alignment: .leading, spacing: 16) { content() }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(20)
            }
        }
        #if os(macOS)
        .frame(width: width, height: height)
        #endif
        .background(Color(red: 0.11, green: 0.12, blue: 0.13).ignoresSafeArea())
        .preferredColorScheme(.dark)
    }
}

struct FieldStyle: ViewModifier {
    func body(content: Content) -> some View {
        content.textFieldStyle(.plain).font(.system(size: 15)).foregroundStyle(Color.keyInk)
            .padding(.horizontal, 12).frame(height: 40)
            .background(RoundedRectangle(cornerRadius: 10).fill(Color.black.opacity(0.35)))
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(Color.keyHi))
    }
}
extension View { func radioField() -> some View { modifier(FieldStyle()) } }

struct FieldLabel: View {
    let text: String
    init(_ text: String) { self.text = text }
    var body: some View { Text(text).font(.system(size: 12, weight: .bold)).foregroundStyle(.secondary) }
}

struct WideButton: View {
    let title: String
    var primary = false
    var danger = false
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            Text(title).font(.system(size: 14, weight: .bold)).frame(maxWidth: .infinity).frame(height: 40)
                .foregroundStyle(primary ? Color(red: 0.16, green: 0.08, blue: 0.02) : danger ? Color(red: 1, green: 0.7, blue: 0.65) : Color.keyInk)
                .background(RoundedRectangle(cornerRadius: 12).fill(primary ? Color.ptt : Color.keyLo))
                .overlay(RoundedRectangle(cornerRadius: 12).stroke(danger ? Color(red: 0.5, green: 0.17, blue: 0.13) : Color.keyHi))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

// MARK: New or join, rename, remove

struct NewChannelSheet: View {
    @EnvironmentObject var radio: RadioModel
    @State private var name = ""
    @State private var code = ""
    @State private var problem = ""
    var body: some View {
        ScreenFrame(title: "New or join channel", height: 400) {
            VStack(alignment: .leading, spacing: 6) {
                FieldLabel("Channel name")
                TextField("Family group", text: $name).radioField()
            }
            VStack(alignment: .leading, spacing: 6) {
                FieldLabel("Invite code")
                TextField("k7p2-x9qa", text: $code).radioField()
                    #if os(iOS)
                    .textInputAutocapitalization(.never)
                    #endif
                    .autocorrectionDisabled()
                Text("Leave the code empty to create a new private channel.").font(.system(size: 12)).foregroundStyle(.secondary)
            }
            // Messages on the radio are hidden behind this screen, so problems are shown here.
            if !problem.isEmpty { Text(problem).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.accent) }
            WideButton(title: code.isEmpty ? "Create channel" : "Join channel", primary: true) {
                if let error = radio.channelCodeProblem(code) { problem = error; return }
                if radio.addChannel(name: name, code: code) { radio.screen = nil }
            }
            .keyboardShortcut(.defaultAction)
        }
    }
}

struct ChannelSheet: View {
    @EnvironmentObject var radio: RadioModel
    @State private var name = ""
    @State private var confirming = false
    var body: some View {
        ScreenFrame(title: "Channel", height: 400) {
            VStack(alignment: .leading, spacing: 6) {
                FieldLabel("Name on this Mac or phone")
                TextField("Channel name", text: $name).radioField()
            }
            VStack(alignment: .leading, spacing: 6) {
                FieldLabel("Code")
                Text(radio.current.code).font(.custom("Menlo", size: 15)).foregroundStyle(Color.lcd).textSelection(.enabled)
            }
            WideButton(title: "Save name", primary: true) { radio.renameCurrent(name); radio.screen = nil }.keyboardShortcut(.defaultAction)
            if radio.channels.count > 1 {
                WideButton(title: confirming ? "Really remove it from this device?" : "Remove channel", danger: true) {
                    if confirming { radio.removeCurrent(); radio.screen = nil } else { confirming = true }
                }
            }
        }
        .onAppear { name = radio.current.name }
    }
}

// MARK: Users

struct MemberRows: View {
    @EnvironmentObject var radio: RadioModel
    var body: some View {
        if radio.members.isEmpty {
            Text(!radio.power ? "The radio is off." : radio.status == .live ? "Nobody else is here yet. Share the invite code." : "Connecting…")
                .foregroundStyle(.secondary).font(.callout)
        }
        ForEach(radio.members) { member in
            let label = radio.linkLabel(for: member)
            HStack(spacing: 10) {
                Text(String(member.name.prefix(1)).uppercased()).font(.system(size: 12, weight: .heavy))
                    .frame(width: 28, height: 28).background(Circle().fill(Color.keyHi))
                    .foregroundStyle(label == "TALKING" ? Color.tx : Color.keyInk)
                VStack(alignment: .leading, spacing: 1) {
                    Text(member.name + (member.isSelf ? " (you)" : "")).font(.system(size: 14, weight: .semibold)).foregroundStyle(Color.keyInk).lineLimit(1)
                    if !member.detail.isEmpty { Text(member.detail).font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(1) }
                }
                Spacer(minLength: 6)
                Text(label).font(.system(size: 10, weight: .heavy)).kerning(0.8).fixedSize()
                    .foregroundStyle(label == "TALKING" ? Color.tx : label == "NO VOICE" ? Color.accent : .secondary)
            }
            .padding(.vertical, 2)
        }
    }
}

struct MembersSheet: View {
    @EnvironmentObject var radio: RadioModel
    var body: some View {
        ScreenFrame(title: "In channel · \(radio.members.count)", height: 420) { MemberRows() }
    }
}

// MARK: Sounds

struct SoundsSheet: View {
    @EnvironmentObject var radio: RadioModel
    @State private var choices: [String: Int] = Dictionary(uniqueKeysWithValues: Tone.groups.map { ($0.key, Tone.choice($0.key)) })
    var body: some View {
        ScreenFrame(title: "Radio sounds", height: 560) {
            HStack {
                Text("Beeps").font(.system(size: 15, weight: .semibold)).foregroundStyle(Color.keyInk)
                Spacer()
                Toggle("", isOn: Binding(get: { radio.beeps }, set: { if $0 != radio.beeps { radio.toggleBeeps() } }))
                    .labelsHidden().toggleStyle(.switch).tint(.ptt)
            }
            Text("Click a sound to hear it and use it.").font(.system(size: 12)).foregroundStyle(.secondary)
            ForEach(Tone.groups, id: \.key) { group in
                VStack(alignment: .leading, spacing: 6) {
                    FieldLabel(group.title.uppercased())
                    VStack(spacing: 0) {
                        ForEach(group.options.indices, id: \.self) { index in
                            Button {
                                choices[group.key] = index
                                Tone.setChoice(group.key, index)
                                Tone.play(group.kind, enabled: true)
                            } label: {
                                HStack {
                                    Text(group.options[index].0).font(.system(size: 14)).foregroundStyle(Color.keyInk)
                                    Spacer()
                                    if choices[group.key] == index { Image(systemName: "checkmark").font(.system(size: 13, weight: .bold)).foregroundStyle(Color.ptt) }
                                }
                                .padding(.horizontal, 12).frame(height: 36).contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            if index < group.options.count - 1 { Rectangle().fill(Color.white.opacity(0.06)).frame(height: 1) }
                        }
                    }
                    .background(RoundedRectangle(cornerRadius: 12).fill(Color.keyLo.opacity(0.6)))
                }
            }
        }
    }
}

// MARK: Account

struct AccountSheet: View {
    @EnvironmentObject var radio: RadioModel
    @Environment(\.openURL) private var openURL
    @State private var name = ""
    @State private var confirming = false
    var body: some View {
        ScreenFrame(title: "Account", height: 500) {
            VStack(alignment: .leading, spacing: 3) {
                FieldLabel("Signed in as")
                Text(radio.account ?? "Not signed in").font(.system(size: 15)).foregroundStyle(Color.keyInk).textSelection(.enabled)
            }
            VStack(alignment: .leading, spacing: 6) {
                FieldLabel("Your name on the channel")
                TextField("Name", text: $name).radioField()
            }
            WideButton(title: "Save name", primary: true) { radio.setName(name); radio.screen = nil }.keyboardShortcut(.defaultAction)
            HStack(spacing: 10) {
                WideButton(title: "Privacy") { openURL(URL(string: "https://kssp-apps.github.io/talkwave-ptt/privacy/")!) }
                WideButton(title: "Terms") { openURL(URL(string: "https://kssp-apps.github.io/talkwave-ptt/terms/")!) }
            }
            WideButton(title: "Sign out") { radio.screen = nil; Task { await radio.signOut() } }
            WideButton(title: confirming ? "Delete account for good?" : "Delete account", danger: true) {
                if confirming { radio.screen = nil; Task { await radio.deleteAccount() } } else { confirming = true }
            }
            if confirming { Text("This removes your sign-in and channel memberships from the server and can't be undone.").font(.system(size: 12)).foregroundStyle(.secondary) }
        }
        .onAppear { name = radio.name }
    }
}
