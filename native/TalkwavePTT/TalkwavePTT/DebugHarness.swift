#if DEBUG && os(macOS)
import AppKit
import WebKit

/// Debug builds only: runs the script file named by TALKWAVE_SCRIPT (inside the app's temporary folder) in the page, one
/// step per line as name|seconds to wait|JavaScript, and saves a picture of the page after each step.
@MainActor
enum DebugHarness {
    static func run(_ shell: MacShell) {
        guard let name = ProcessInfo.processInfo.environment["TALKWAVE_SCRIPT"] else { return }
        let dir = FileManager.default.temporaryDirectory
        setbuf(stdout, nil)
        Task {
            for _ in 0..<40 where shell.loading { try? await Task.sleep(for: .seconds(0.5)) }
            guard let text = try? String(contentsOf: dir.appendingPathComponent(name), encoding: .utf8) else { print("HARNESS no script"); return }
            for line in text.split(separator: "\n") {
                let part = line.split(separator: "|", maxSplits: 2).map(String.init)
                guard part.count == 3 else { continue }
                if part[0] == "_testsignin", let u = URL(string: part[2]) { shell.testSignIn(u); try? await Task.sleep(for: .seconds(Double(part[1]) ?? 1)); continue }
                do {
                    let r = try await shell.web.callAsyncJavaScript(part[2], arguments: [:], in: nil, contentWorld: .page)
                    print("HARNESS", part[0], r.map { "\($0)" } ?? "-")
                } catch { print("HARNESS", part[0], "ERROR", (error as NSError).userInfo["WKJavaScriptExceptionMessage"] ?? error) }
                try? await Task.sleep(for: .seconds(Double(part[1]) ?? 1))
                if !part[0].hasPrefix("_"), let image = try? await shell.web.takeSnapshot(configuration: nil),
                   let tiff = image.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff) {
                    try? rep.representation(using: .png, properties: [:])?.write(to: dir.appendingPathComponent("mac-" + part[0] + ".png"))
                }
            }
            print("HARNESS done")
        }
    }
}
#endif
