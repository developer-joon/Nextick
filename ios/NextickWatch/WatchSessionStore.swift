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
    /// Today list (⑩). `nil` until the first load.
    @Published private(set) var today: [TodayUnit]?
    /// Delivery ids completed on the watch but not yet seen as `done` from the server.
    @Published private(set) var doneLocally: Set<String> = []

    private let defaults = UserDefaults.standard
    /// The watch's own queue, so a completion made offline reaches the server later.
    private let completions: CompletionQueue = {
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return CompletionQueue(fileURL: support.appendingPathComponent("completion-queue.json")) { item in
            try await WatchSessionStore.shared.call {
                try await $0.complete(deliveryId: item.deliveryId, source: item.source, at: item.completedAt)
            }
        }
    }()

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

    private enum CallError: Error { case noSession, signedOut, phoneUnavailable }

    /// Runs an API call with the stored access token. On 401 asks the phone for a fresh token once, then retries once.
    private func call<T>(_ body: (APIClient) async throws -> T) async throws -> T {
        guard hasToken, let url = URL(string: serverURL.trimmingCharacters(in: .whitespaces)), url.scheme != nil else {
            throw CallError.noSession
        }
        do {
            return try await body(APIClient(baseURL: url, accessToken: accessToken))
        } catch APIError.signedOut {
            // The access token lasts 1h and only the phone can refresh it.
            switch await freshTokenFromPhone(stale: accessToken) {
            case .token(let fresh): return try await body(APIClient(baseURL: url, accessToken: fresh))
            case .signedOut: throw CallError.signedOut
            case .unavailable: throw CallError.phoneUnavailable
            }
        }
    }

    private func report(_ error: Error) {
        switch error {
        case CallError.noSession: setResult(String(localized: "세션 없음"))
        case CallError.signedOut: setResult(String(localized: "다시 로그인이 필요해요"))
        // Rejected even with the phone's fresh token: the phone still says signed in, so send the user there.
        case CallError.phoneUnavailable, APIError.signedOut: setResult(String(localized: "아이폰에서 Nextick을 열어주세요"))
        default: setResult(String(localized: "연결하지 못했어요"))
        }
    }

    /// Completion from the watch (list tap or notification button): queued first, then sent right away.
    func complete(deliveryId: String) async {
        guard hasToken else { return setResult(String(localized: "세션 없음")) }
        await MainActor.run { _ = doneLocally.insert(deliveryId) }
        await completions.enqueue(PendingCompletion(deliveryId: deliveryId, source: .watch, completedAt: Date()))
        await flush()
    }

    /// Sends queued completions. Failures stay queued for the next flush.
    func flush() async {
        guard hasToken else { return }
        _ = await completions.flush()
        if await completions.pending.isEmpty {
            setResult("")
        } else {
            setResult(String(localized: "연결되면 완료를 보낼게요"))
        }
    }

    /// `내일 다시`. 409 (already completed / not active) is ignored; the list is reloaded either way.
    func snooze(deliveryId: String) async {
        do {
            _ = try await call { try await $0.snooze(deliveryId: deliveryId) }
        } catch APIError.http(409, _, _) {
        } catch {
            report(error)
        }
        await loadToday()
    }

    /// Flushes pending completions, then loads today's units.
    func refresh() async {
        guard hasToken else { return }
        await flush()
        await loadToday()
    }

    private func loadToday() async {
        do {
            let units = try await call { try await $0.today(timeZone: TimeZone.current.identifier) }
            let pending = Set(await completions.pending.map(\.deliveryId))
            await MainActor.run {
                today = units
                // Keep the local check only while the completion is still queued; otherwise the server state wins.
                doneLocally = doneLocally.filter(pending.contains)
            }
        } catch {
            report(error)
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

    private func clearSession() {
        defaults.removeObject(forKey: "accessToken")
        defaults.removeObject(forKey: "labels")
        defaults.removeObject(forKey: "lastResult")
        UNUserNotificationCenter.current().setNotificationCategories([])
        Task { await completions.clear() }
        DispatchQueue.main.async {
            self.accessToken = ""
            self.labels = []
            self.lastResult = ""
            self.today = nil
            self.doneLocally = []
        }
    }

    private func apply(_ context: [String: Any]) {
        if context["signedOut"] as? Bool == true { return clearSession() }
        guard let serverURL = context["serverURL"] as? String,
              let accessToken = context["accessToken"] as? String else { return }
        let rows = context["labels"] as? [[String: String]] ?? []
        let labels = rows.compactMap { row -> ButtonLabel? in
            guard let label = row["label"], let id = row["categoryId"] else { return nil }
            return ButtonLabel(label: label, categoryId: id, snooze: row["snooze"] != "false")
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
