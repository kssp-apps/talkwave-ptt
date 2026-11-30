import SwiftUI

// iPhone and iPad. The Mac app is in MacApp.swift.
#if os(iOS)
@main
struct TalkwavePTTApp: App {
    @StateObject private var radio = RadioModel()

    var body: some Scene {
        WindowGroup { content }
    }

    private var content: some View {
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
}
#endif
