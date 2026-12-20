import Foundation
import NextickKit
import WatchConnectivity

final class WatchBridge: NSObject, WCSessionDelegate, @unchecked Sendable {
    static let shared = WatchBridge()

    private var labels: [ButtonLabel] = []
    private var serverURL = ""
    private var accessToken = ""
    private var pendingSignOut = false

    /// ㉞ `Watch 연결 상태`: a watch is paired and has the app installed.
    var isWatchReady: Bool {
        WCSession.isSupported() && WCSession.default.isPaired && WCSession.default.isWatchAppInstalled
    }

    private override init() {
        super.init()
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    /// Pass `labels: nil` to keep the last known labels (e.g. after creating a session).
    func update(serverURL: String, accessToken: String, labels: [ButtonLabel]?) {
        self.serverURL = serverURL
        self.accessToken = accessToken
        if let labels { self.labels = labels }
        pendingSignOut = false
        send()
    }

    func signOut() {
        accessToken = ""
        labels = []
        pendingSignOut = true
        sendSignOut()
    }

    private func sendSignOut() {
        guard pendingSignOut, WCSession.isSupported(), WCSession.default.activationState == .activated else { return }
        try? WCSession.default.updateApplicationContext(["signedOut": true])
    }

    private func send() {
        guard WCSession.isSupported(), WCSession.default.activationState == .activated, !accessToken.isEmpty else { return }
        let context = SessionStore.watchContext(serverURL: serverURL, accessToken: accessToken, labels: labels)
        try? WCSession.default.updateApplicationContext(context)
    }

    func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        guard activationState == .activated else { return }
        if pendingSignOut { sendSignOut() } else if !accessToken.isEmpty { send() }
    }

    /// The watch got 401 with `staleAccessToken` and asks for a fresh access token.
    /// Replies `accessToken`, `signedOut`, or nothing (could not refresh right now). The refresh token stays here.
    func session(_ session: WCSession, didReceiveMessage message: [String: Any],
                 replyHandler: @escaping ([String: Any]) -> Void) {
        guard let stale = message["staleAccessToken"] as? String else { return replyHandler([:]) }
        Task { @MainActor in
            replyHandler(await SessionStore.shared.freshAccessTokenForWatch(stale: stale))
        }
    }

    func sessionDidBecomeInactive(_ session: WCSession) {}
    func sessionDidDeactivate(_ session: WCSession) { session.activate() }
}
