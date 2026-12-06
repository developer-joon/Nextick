import Foundation
import NextickKit
import WatchConnectivity

final class WatchBridge: NSObject, WCSessionDelegate, @unchecked Sendable {
    static let shared = WatchBridge()

    private var labels: [ButtonLabel] = []
    private var serverURL = ""
    private var accessToken = ""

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
        send()
    }

    private func send() {
        guard WCSession.isSupported(), WCSession.default.activationState == .activated, !accessToken.isEmpty else { return }
        let context = SessionStore.watchContext(serverURL: serverURL, accessToken: accessToken, labels: labels)
        try? WCSession.default.updateApplicationContext(context)
    }

    func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        if activationState == .activated, !accessToken.isEmpty { send() }
    }

    func sessionDidBecomeInactive(_ session: WCSession) {}
    func sessionDidDeactivate(_ session: WCSession) { session.activate() }
}
