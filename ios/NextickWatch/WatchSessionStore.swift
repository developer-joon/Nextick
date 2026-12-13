import Foundation
import NextickKit
import UserNotifications
import WatchConnectivity

final class WatchSessionStore: NSObject, ObservableObject, WCSessionDelegate, @unchecked Sendable {
    static let shared = WatchSessionStore()

    @Published private(set) var serverURL: String
    @Published private(set) var accessToken: String
    @Published private(set) var labels: [ButtonLabel]
    @Published var lastResult: String

    private let defaults = UserDefaults.standard

    private override init() {
        serverURL = defaults.string(forKey: "serverURL") ?? ""
        accessToken = defaults.string(forKey: "accessToken") ?? ""
        if let data = defaults.data(forKey: "labels"),
           let saved = try? JSONDecoder().decode([ButtonLabel].self, from: data) {
            labels = saved
        } else {
            labels = []
        }
        lastResult = defaults.string(forKey: "lastResult") ?? ""
        super.init()
    }

    var hasToken: Bool { !accessToken.isEmpty }

    func activate() {
        UNUserNotificationCenter.current().setNotificationCategories(NotificationCategories.make(labels))
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    /// Records the outcome (source `watch`) both visibly and for the next launch.
    func setResult(_ text: String) {
        defaults.set(text, forKey: "lastResult")
        DispatchQueue.main.async { self.lastResult = text }
    }

    func complete(deliveryId: String) async {
        guard hasToken, let url = URL(string: serverURL.trimmingCharacters(in: .whitespaces)), url.scheme != nil else {
            setResult(String(localized: "세션 없음"))
            return
        }
        let send = { (token: String) in
            try await APIClient(baseURL: url, accessToken: token)
                .complete(deliveryId: deliveryId, source: .watch, at: Date())
        }
        do {
            do {
                try await send(accessToken)
            } catch APIError.signedOut {
                // The access token lasts 1h and only the phone can refresh it: ask once, then retry once.
                switch await freshTokenFromPhone(stale: accessToken) {
                case .token(let fresh): try await send(fresh)
                case .signedOut: return setResult(String(localized: "다시 로그인이 필요해요"))
                case .unavailable: return setResult(String(localized: "아이폰에서 Nextick을 열어주세요"))
                }
            }
            setResult(String(localized: "Watch에서 완료됨") + " " + Self.time())
        } catch APIError.signedOut {
            // Rejected even with the phone's fresh token. The phone still says signed in, so send the user there.
            setResult(String(localized: "아이폰에서 Nextick을 열어주세요"))
        } catch {
            setResult(String(localized: "Watch 완료 실패") + ": \(error.localizedDescription)")
        }
    }

    private enum PhoneTokenReply { case token(String), signedOut, unavailable }

    /// Asks the phone (which keeps the refresh token) for a fresh access token.
    private func freshTokenFromPhone(stale: String) async -> PhoneTokenReply {
        guard WCSession.isSupported(), WCSession.default.activationState == .activated,
              WCSession.default.isReachable else { return .unavailable }
        let reply: [String: Any]? = await withCheckedContinuation { continuation in
            WCSession.default.sendMessage(
                ["staleAccessToken": stale],
                replyHandler: { continuation.resume(returning: $0) },
                errorHandler: { _ in continuation.resume(returning: nil) })
        }
        if reply?["signedOut"] as? Bool == true { return .signedOut }
        guard let fresh = reply?["accessToken"] as? String, !fresh.isEmpty else { return .unavailable }
        defaults.set(fresh, forKey: "accessToken")
        DispatchQueue.main.async { self.accessToken = fresh }
        return .token(fresh)
    }

    private static func time() -> String {
        Date().formatted(date: .omitted, time: .standard)
    }

    private func clearSession() {
        defaults.removeObject(forKey: "accessToken")
        defaults.removeObject(forKey: "labels")
        defaults.removeObject(forKey: "lastResult")
        UNUserNotificationCenter.current().setNotificationCategories([])
        DispatchQueue.main.async {
            self.accessToken = ""
            self.labels = []
            self.lastResult = ""
        }
    }

    private func apply(_ context: [String: Any]) {
        if context["signedOut"] as? Bool == true { return clearSession() }
        guard let serverURL = context["serverURL"] as? String,
              let accessToken = context["accessToken"] as? String else { return }
        let rows = context["labels"] as? [[String: String]] ?? []
        let labels = rows.compactMap { row -> ButtonLabel? in
            guard let label = row["label"], let id = row["categoryId"] else { return nil }
            return ButtonLabel(label: label, categoryId: id)
        }
        defaults.set(serverURL, forKey: "serverURL")
        defaults.set(accessToken, forKey: "accessToken")
        defaults.set(try? JSONEncoder().encode(labels), forKey: "labels")
        UNUserNotificationCenter.current().setNotificationCategories(NotificationCategories.make(labels))
        DispatchQueue.main.async {
            self.serverURL = serverURL
            self.accessToken = accessToken
            self.labels = labels
        }
    }

    func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        if activationState == .activated, !session.receivedApplicationContext.isEmpty {
            apply(session.receivedApplicationContext)
        }
    }

    func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
        apply(applicationContext)
    }
}
