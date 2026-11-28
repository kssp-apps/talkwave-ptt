import SwiftUI

@main
struct TalkwavePTTApp: App {
    @StateObject private var radio = RadioModel()

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environmentObject(radio)
                #if os(macOS)
                .frame(minWidth: 760, minHeight: 640)
                #endif
                .onOpenURL { url in
                    // talkwave invite links: ...?join=CODE&name=NAME
                    let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
                    if let code = items.first(where: { $0.name == "join" })?.value {
                        radio.addChannel(name: items.first(where: { $0.name == "name" })?.value ?? "", code: code)
                    }
                }
        }
        #if os(macOS)
        .defaultSize(width: 1100, height: 780)
        .windowResizability(.contentMinSize)
        #endif
    }
}
