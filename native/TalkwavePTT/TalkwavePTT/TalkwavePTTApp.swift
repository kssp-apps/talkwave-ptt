import SwiftUI

@main
struct TalkwavePTTApp: App {
    @StateObject private var radio = RadioModel()

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environmentObject(radio)
                .onOpenURL { url in
                    // talkwave invite links: ...?join=CODE&name=NAME
                    let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
                    if let code = items.first(where: { $0.name == "join" })?.value {
                        radio.addChannel(name: items.first(where: { $0.name == "name" })?.value ?? "", code: code)
                    }
                }
        }
        #if os(macOS)
        .defaultSize(width: 900, height: 860)
        .windowResizability(.contentMinSize)
        #endif
    }
}
