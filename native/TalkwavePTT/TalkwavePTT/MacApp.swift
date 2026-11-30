#if os(macOS)
import AppKit
import AuthenticationServices
import AVFoundation
import SwiftUI
import WebKit

/// The Mac app: a Mac window running the same Talkwave web app as the browser, so every screen, tab and fix is the
/// same and always current. Native parts: microphone permission, Google sign-in, links, files, dialogs and menus.
@main
struct TalkwaveMacApp: App {
    @StateObject private var shell = MacShell()

    var body: some Scene {
        Window("Talkwave-PTT", id: "main") {
            MacRadio(shell: shell)
                .frame(minWidth: 480, minHeight: 620)
                .preferredColorScheme(.dark)
                .onOpenURL { shell.open($0) }
        }
        .defaultSize(width: 1240, height: 860)
        .windowResizability(.contentMinSize)
        .commands {
            CommandGroup(replacing: .newItem) {}
            CommandGroup(after: .toolbar) {
                Button("Reload") { shell.reload() }.keyboardShortcut("r")
                Button("Actual Size") { shell.zoom(0) }.keyboardShortcut("0")
                Button("Zoom In") { shell.zoom(0.1) }.keyboardShortcut("+")
                Button("Zoom Out") { shell.zoom(-0.1) }.keyboardShortcut("-")
            }
        }
    }
}

struct MacRadio: View {
    @ObservedObject var shell: MacShell
    var body: some View {
        ZStack {
            Color(red: 0.07, green: 0.08, blue: 0.09).ignoresSafeArea()
            WebHost(web: shell.web)
            if let problem = shell.problem {
                VStack(spacing: 14) {
                    Image(systemName: "wifi.slash").font(.system(size: 34, weight: .semibold)).foregroundStyle(Color(red: 0.91, green: 0.44, blue: 0.11))
                    Text("Can't reach Talkwave").font(.system(size: 20, weight: .bold))
                    Text(problem).foregroundStyle(.secondary).multilineTextAlignment(.center)
                    Button("Try again") { shell.reload() }.keyboardShortcut(.defaultAction)
                }
                .padding(32).frame(maxWidth: .infinity, maxHeight: .infinity).background(Color(red: 0.07, green: 0.08, blue: 0.09))
            } else if shell.loading {
                ProgressView().controlSize(.large)
            }
        }
    }
}

struct WebHost: NSViewRepresentable {
    let web: WKWebView
    func makeNSView(context: Context) -> WKWebView { web }
    func updateNSView(_ view: WKWebView, context: Context) {}
}

@MainActor
final class MacShell: NSObject, ObservableObject {
    @Published var loading = true
    @Published var problem: String?
    let web: WKWebView
    private let home: URL
    private var pendingJoin: URL?
    private var signIn: ASWebAuthenticationSession?
    private var activity: NSObjectProtocol?
    private var retry: Task<Void, Never>?

    override init() {
        var start = Config.publicURL
        #if DEBUG
        if let test = ProcessInfo.processInfo.environment["TALKWAVE_PAGE"], let url = URL(string: test) { start = url }
        #endif
        home = start
        let config = WKWebViewConfiguration()
        config.mediaTypesRequiringUserActionForPlayback = [] // the radio plays voice as soon as it connects
        config.websiteDataStore = .default()
        config.preferences.inactiveSchedulingPolicy = .none  // keep listening when the window is covered or minimised
        config.preferences.isElementFullscreenEnabled = false
        let script = """
        window.TALKWAVE_MAC = true;
        try { Object.defineProperty(navigator, 'share', { value: undefined, configurable: true }); } catch (e) {}
        """
        config.userContentController.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        web = WKWebView(frame: .zero, configuration: config)
        super.init()
        config.userContentController.add(Relay(self), name: "talkwave")
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsMagnification = false
        web.underPageBackgroundColor = NSColor(red: 0.07, green: 0.08, blue: 0.09, alpha: 1)
        #if DEBUG
        web.isInspectable = true
        #endif
        // A radio must keep working while another app is in front.
        activity = ProcessInfo.processInfo.beginActivity(options: [.userInitiatedAllowingIdleSystemSleep, .latencyCritical], reason: "Listening to the channel")
        load(home)
        #if DEBUG
        DebugHarness.run(self)
        #endif
    }

    func load(_ url: URL) {
        problem = nil
        loading = true
        web.load(URLRequest(url: url, cachePolicy: .reloadRevalidatingCacheData))
    }

    func reload() { load(home) }

    func zoom(_ delta: CGFloat) { web.pageZoom = delta == 0 ? 1 : min(1.6, max(0.6, web.pageZoom + delta)) }

    /// Invite links: talkwave-ptt://join?join=CODE&name=NAME or the web link.
    func open(_ url: URL) {
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        guard let code = items.first(where: { $0.name == "join" })?.value else { return }
        var target = URLComponents(url: home, resolvingAgainstBaseURL: false)!
        target.queryItems = [URLQueryItem(name: "join", value: code)] + items.filter { $0.name == "name" }
        if let u = target.url { load(u) }
    }

    fileprivate func received(_ body: [String: Any]) {
        guard body["type"] as? String == "auth", let raw = body["url"] as? String, let url = URL(string: raw) else { return }
        startSignIn(url)
    }

    // MARK: Google sign-in (system sheet)

    private func startSignIn(_ direct: URL) {
        signIn?.cancel()
        // Start from our own site so the system prompt names kssp-apps.github.io; that page forwards to Supabase.
        var hop = URLComponents(string: "https://kssp-apps.github.io/talkwave-ptt/auth/google/")!
        hop.percentEncodedQuery = URLComponents(url: direct, resolvingAgainstBaseURL: false)?.percentEncodedQuery
        guard direct.host == Config.supabaseURL.host, let url = hop.url else { return }
        // The system calls back on a background queue: hop to the main actor before touching anything.
        let session = ASWebAuthenticationSession(url: url, callbackURLScheme: "talkwave-ptt") { @Sendable [weak self] callback, _ in
            Task { @MainActor in self?.finishSignIn(callback) }
        }
        session.presentationContextProvider = self
        session.prefersEphemeralWebBrowserSession = false
        signIn = session
        if !session.start() { finishSignIn(nil) }
    }

    #if DEBUG
    /// Harness: the same callback path, with a page that returns at once (no Google account needed).
    func testSignIn(_ url: URL) {
        let session = ASWebAuthenticationSession(url: url, callbackURLScheme: "talkwave-ptt") { @Sendable [weak self] callback, _ in
            print("HARNESS callback on main thread:", Thread.isMainThread, callback?.absoluteString ?? "none")
            Task { @MainActor in self?.finishSignIn(callback) }
        }
        session.presentationContextProvider = self
        session.prefersEphemeralWebBrowserSession = true
        signIn = session
        print("HARNESS started", session.start())
    }
    #endif

    private func finishSignIn(_ callback: URL?) {
        signIn = nil
        guard let callback else { web.evaluateJavaScript("window.dispatchEvent(new Event('authcancel'))"); return }
        web.callAsyncJavaScript("const e = new Event('authcallback'); e.url = url; window.dispatchEvent(e);", arguments: ["url": callback.absoluteString], in: nil, in: .page) { _ in }
    }

    fileprivate func failed(_ error: Error) {
        let e = error as NSError
        if e.domain == NSURLErrorDomain && e.code == NSURLErrorCancelled { return }
        if e.domain == "WebKitErrorDomain" && e.code == 102 { return } // became a download or opened elsewhere
        loading = false
        problem = e.localizedDescription
        retry?.cancel()
        retry = Task { [weak self] in
            try? await Task.sleep(for: .seconds(10))
            if !Task.isCancelled, self?.problem != nil { self?.reload() }
        }
    }

    /// Only the app's own pages load in the window.
    fileprivate func isOurs(_ url: URL) -> Bool {
        url.scheme == home.scheme && url.host == home.host && url.port == home.port && url.path.hasPrefix(home.path)
    }
    fileprivate func isApp(_ url: URL) -> Bool {
        guard isOurs(url) else { return false }
        let rest = url.path.dropFirst(home.path.count)
        return rest.isEmpty || rest == "index.html" || rest == "/"
    }
}

/// Message handler that doesn't keep the shell alive.
private final class Relay: NSObject, WKScriptMessageHandler {
    weak var shell: MacShell?
    init(_ shell: MacShell) { self.shell = shell }
    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let body = message.body as? [String: Any], let shell,
              message.frameInfo.request.url.map({ shell.isOurs($0) }) ?? false else { return }
        shell.received(body)
    }
}

extension MacShell: ASWebAuthenticationPresentationContextProviding {
    nonisolated func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        MainActor.assumeIsolated { web.window ?? NSApplication.shared.windows.first ?? ASPresentationAnchor() }
    }
}

extension MacShell: WKNavigationDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        if action.shouldPerformDownload { decisionHandler(.download); return }
        if action.targetFrame?.isMainFrame == false { decisionHandler(.allow); return }
        if isApp(url) || url.scheme == "blob" || url.absoluteString == "about:blank" { decisionHandler(.allow); return }
        // Privacy, terms, support mail and anything else: the user's own browser or mail app.
        if ["https", "http", "mailto"].contains(url.scheme ?? "") { NSWorkspace.shared.open(url) }
        decisionHandler(.cancel)
    }
    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping @MainActor (WKNavigationResponsePolicy) -> Void) {
        decisionHandler(response.canShowMIMEType ? .allow : .download)
    }
    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { loading = false; problem = nil; web.window?.makeFirstResponder(web) }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failed(error) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { failed(error) }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { reload() } // never leave a blank window
}

extension MacShell: WKDownloadDelegate {
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping @MainActor (URL?) -> Void) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = suggestedFilename
        panel.begin { result in
            guard result == .OK, let url = panel.url else { completionHandler(nil); return }
            try? FileManager.default.removeItem(at: url) // the panel already asked about replacing
            completionHandler(url)
        }
    }
    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) { NSSound.beep() }
}

extension MacShell: WKUIDelegate {
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping @MainActor (WKPermissionDecision) -> Void) {
        // macOS itself asks for the microphone once; our own page needs no second question.
        decisionHandler(origin.host == home.host && frame.isMainFrame ? (type == .microphone ? .grant : .prompt) : .deny)
    }
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url, ["https", "http", "mailto"].contains(url.scheme ?? "") { NSWorkspace.shared.open(url) }
        return nil
    }
    private func ask(_ message: String, cancel: Bool, field: NSTextField? = nil, done: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = "Talkwave-PTT"
        alert.informativeText = message
        alert.accessoryView = field
        alert.addButton(withTitle: "OK")
        if cancel { alert.addButton(withTitle: "Cancel") }
        if let window = web.window { alert.beginSheetModal(for: window) { done($0 == .alertFirstButtonReturn) } }
        else { done(alert.runModal() == .alertFirstButtonReturn) }
    }
    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor () -> Void) {
        ask(message, cancel: false) { _ in completionHandler() }
    }
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor (Bool) -> Void) {
        ask(message, cancel: true) { completionHandler($0) }
    }
    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor (String?) -> Void) {
        let secret = prompt.lowercased().contains("password")
        let box = NSRect(x: 0, y: 0, width: 280, height: 24)
        let field = secret ? NSSecureTextField(frame: box) : NSTextField(frame: box)
        field.stringValue = defaultText ?? ""
        ask(prompt, cancel: true, field: field) { completionHandler($0 ? field.stringValue : nil) }
    }
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.begin { completionHandler($0 == .OK ? panel.urls : nil) }
    }
}
#endif
