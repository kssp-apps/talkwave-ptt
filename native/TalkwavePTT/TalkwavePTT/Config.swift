import Foundation

/// Same backend as the web and Android versions of Talkwave-PTT.
enum Config {
    #if DEBUG
    /// Local test backend (debug builds only): TALKWAVE_URL and TALKWAVE_KEY in the environment.
    private static let env = ProcessInfo.processInfo.environment
    static let supabaseURL = URL(string: env["TALKWAVE_URL"] ?? "https://nhzwbqpwuqpwnzysxbkw.supabase.co")!
    static let supabasePublishableKey = env["TALKWAVE_KEY"] ?? "sb_publishable_gGk99xzW5DxLI_MjLpCSUQ_aN0PL2Cu"
    #else
    static let supabaseURL = URL(string: "https://nhzwbqpwuqpwnzysxbkw.supabase.co")!
    /// Public publishable key (safe to ship in apps). Never put a secret key here.
    static let supabasePublishableKey = "sb_publishable_gGk99xzW5DxLI_MjLpCSUQ_aN0PL2Cu"
    #endif
    /// Edge function that returns short-lived Cloudflare TURN relay credentials.
    static let turnCredentialsURL = supabaseURL.appendingPathComponent("functions/v1/turn-credentials")
    /// Public web address used in invite links.
    static let publicURL = URL(string: "https://kssp-apps.github.io/talkwave-ptt/")!

    static let maxTalkSeconds: TimeInterval = 60
}
