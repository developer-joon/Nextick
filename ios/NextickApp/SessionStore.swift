import Foundation
import NextickKit
import Observation
import Security
import UIKit
import UserNotifications

@MainActor
@Observable
final class SessionStore {
    static let shared = SessionStore()

    #if DEBUG
    let apnsEnvironment = "sandbox"
    #else
    let apnsEnvironment = "production"
    #endif

    var serverURL: String { didSet { UserDefaults.standard.set(serverURL, forKey: Self.serverURLKey) } }
    private(set) var isSignedIn: Bool
    private(set) var me: Me?
    var lastResult: String = ""
    var lastError: String = ""

    private(set) var showsNotificationPrimer = false
    /// Set by a notification body tap; RootView opens that routine and clears it.
    var openedRoutine: RoutineLink?
    /// Set by a community notification tap (`link` in the payload); RootView routes it and clears it.
    var openedLink: PushLink?
    /// An active connection whose consent notice this device has not shown yet; RootView presents it once.
    private(set) var pendingConsent: Connection?

    private let authSession: AuthSession
    /// Completions not yet accepted by the server; survives relaunch.
    private let completions: CompletionQueue
    /// Kept across launches: iOS starts the app in the background for a new card, before APNs hands out the token again.
    private var apnsToken = UserDefaults.standard.string(forKey: apnsTokenKey) {
        didSet { UserDefaults.standard.set(apnsToken, forKey: Self.apnsTokenKey) }
    }
    private var lastPushedAccessToken: String?
    private var lastSyncedTimeZone: String?

    private static let serverURLKey = "serverURL"
    private static let apnsTokenKey = "apnsToken"
    private static let primerShownKey = "notificationPrimerShown"

    private init() {
        let store = KeychainTokenStore()
        serverURL = Self.currentServerURL()
        isSignedIn = store.load() != nil
        authSession = AuthSession(store: store) { refreshToken in
            guard let url = URL(string: Self.currentServerURL()) else { throw URLError(.badURL) }
            return try await APIClient(baseURL: url, auth: nil).refresh(refreshToken: refreshToken)
        }
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        completions = CompletionQueue(fileURL: support.appendingPathComponent("completion-queue.json")) { item in
            try await SessionStore.shared.send(item)
        }
    }

    /// Release builds always use the Info.plist address; Debug builds may override it in DevSettingsView.
    private nonisolated static func currentServerURL() -> String {
        let plist = (Bundle.main.object(forInfoDictionaryKey: "APIBaseURL") as? String) ?? ""
        #if DEBUG
        if let saved = UserDefaults.standard.string(forKey: serverURLKey), !saved.isEmpty { return saved }
        #endif
        return plist
    }

    // MARK: - Pure helpers

    nonisolated static func hexString(_ data: Data) -> String {
        data.map { String(format: "%02x", $0) }.joined()
    }

    nonisolated static func watchContext(serverURL: String, accessToken: String, labels: [ButtonLabel]) -> [String: Any] {
        ["serverURL": serverURL,
         "accessToken": accessToken,
         "labels": labels.map { ["label": $0.label, "categoryId": $0.categoryId, "snooze": String($0.snooze)] }]
    }

    // MARK: - Actions

    private func baseURL() throws -> URL {
        guard let url = URL(string: serverURL.trimmingCharacters(in: .whitespaces)), url.scheme != nil else {
            throw URLError(.badURL)
        }
        return url
    }

    private func client() throws -> APIClient {
        APIClient(baseURL: try baseURL(), auth: authSession)
    }

    /// Runs an API call. A refresh that ends the session (`signedOut`) clears local state;
    /// a refresh that succeeded sends the new access token to the watch.
    func call<T>(_ body: (APIClient) async throws -> T) async throws -> T {
        do {
            let result = try await body(try client())
            await pushTokenIfChanged()
            return result
        } catch {
            if case APIError.signedOut = error {
                await clearLocal()
            } else {
                await pushTokenIfChanged()
            }
            throw error
        }
    }

    private func run(_ body: (APIClient) async throws -> Void) async {
        do { try await call(body); lastError = "" } catch { lastError = Self.describe(error) }
    }

    private static func describe(_ error: Error) -> String {
        if case APIError.http(let status, let code, _) = error { return "HTTP \(status) \(code ?? "")" }
        return error.localizedDescription
    }

    // MARK: - Sign in / out

    func login(_ credential: ProviderCredential, consent: Consent?) async throws -> LoginResult {
        try await APIClient(baseURL: try baseURL(), auth: nil).login(
            provider: credential.provider, credential: credential.credential,
            authorizationCode: credential.authorizationCode, consent: consent)
    }

    func signedIn(_ tokens: Tokens, _ me: Me) async {
        await authSession.set(tokens)
        self.me = me
        isSignedIn = true
        // Permission is asked later by the notification primer; this only delivers the APNs token.
        UIApplication.shared.registerForRemoteNotifications()
        await syncCategories()
        await pushTokenIfChanged()
    }

    func refreshMe() async {
        guard isSignedIn else { return }
        if let fresh = try? await call({ try await $0.me() }) {
            me = Me(id: fresh.id, nickname: fresh.nickname, provider: fresh.provider ?? me?.provider,
                    bio: fresh.bio, color: fresh.color, followers: fresh.followers, following: fresh.following)
        }
    }

    /// Sends only the given fields. The PATCH reply carries just id and nickname, so the sent values are
    /// applied locally and `me` is refreshed afterwards instead of being replaced by the reply.
    func updateProfile(nickname: String?, bio: String?, color: Int?) async throws {
        let reply = try await call { try await $0.updateProfile(nickname: nickname, bio: bio, color: color) }
        if let current = me {
            me = Me(id: current.id, nickname: reply.nickname ?? current.nickname, provider: current.provider,
                    bio: bio ?? current.bio, color: color ?? current.color,
                    followers: current.followers, following: current.following)
        }
        await refreshMe()
    }

    /// Sends the device time zone when the server's differs, keeping every other setting as fetched.
    /// Once per time zone value per launch, so travelling is picked up on the next activation.
    func syncTimeZone() async {
        let zone = TimeZone.current.identifier
        guard isSignedIn, lastSyncedTimeZone != zone else { return }
        do {
            var settings = try await call { try await $0.settings() }
            if settings.timeZone != zone {
                settings.timeZone = zone
                _ = try await call { [settings] in try await $0.updateSettings(settings) }
            }
            lastSyncedTimeZone = zone
        } catch {}
    }

    func logout() async {
        let provider = me?.provider
        if let sent = await authSession.tokens?.refreshToken {
            try? await call { try await $0.logout(refreshToken: sent, apnsToken: self.apnsToken) }
            // A 401 inside the call refreshes and retries the same body, which revokes the old
            // (already rotated) token. If that happened, revoke the current one too.
            if let current = await authSession.tokens?.refreshToken, current != sent {
                try? await call { try await $0.logout(refreshToken: current, apnsToken: self.apnsToken) }
            }
        }
        if let provider { await ProviderSignIn.signOut(provider) }
        await clearLocal()
    }

    func deleteAccount() async throws {
        let provider = me?.provider
        _ = try await call { try await $0.deleteAccount() }
        if let provider { await ProviderSignIn.disconnect(provider) }
        await clearLocal()
    }

    private func clearLocal() async {
        await authSession.set(nil)
        isSignedIn = false
        me = nil
        lastSyncedTimeZone = nil
        lastPushedAccessToken = nil
        openedRoutine = nil
        openedLink = nil
        pendingConsent = nil
        await completions.clear()
        UNUserNotificationCenter.current().setNotificationCategories([])
        WatchBridge.shared.signOut()
        await LiveActivities.shared.endAll()
    }

    func appBecameActive() async {
        guard isSignedIn else { return }
        UIApplication.shared.registerForRemoteNotifications()
        await LiveActivities.shared.endExpired()
        await refreshMe()
        await syncCategories()
        await syncTimeZone()
        await checkConnectionConsent()
    }

    /// The code creator sees the consent notice the next time the app opens after a connection forms.
    func checkConnectionConsent() async {
        guard isSignedIn, pendingConsent == nil,
              let active = try? await call({ try await $0.connections() }).active else { return }
        noteUnseenConnection(in: active)
    }

    func noteUnseenConnection(in active: [Connection]) {
        guard pendingConsent == nil else { return }
        pendingConsent = active.first { !ConnectionConsent.isSeen($0.id) }
    }

    /// Called when the notice is dismissed.
    func consentShown() {
        if let id = pendingConsent?.id { ConnectionConsent.markSeen(id) }
        pendingConsent = nil
    }

    /// Shows ㉓ once per install, and only while the system permission is still undecided.
    func checkNotificationPrimer() async {
        guard isSignedIn, !UserDefaults.standard.bool(forKey: Self.primerShownKey) else { return }
        let status = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
        if status == .notDetermined {
            showsNotificationPrimer = true
        } else {
            UserDefaults.standard.set(true, forKey: Self.primerShownKey)
        }
    }

    func closeNotificationPrimer(enable: Bool) async {
        UserDefaults.standard.set(true, forKey: Self.primerShownKey)
        if enable { await requestNotifications() }
        showsNotificationPrimer = false
    }

    func requestNotifications() async {
        await run { _ in
            _ = try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
            UIApplication.shared.registerForRemoteNotifications()
        }
    }

    func registerDevice(apnsToken: String) async {
        self.apnsToken = apnsToken
        guard isSignedIn else { return }
        await run {
            try await $0.registerDevice(apnsToken: apnsToken, environment: apnsEnvironment, customSounds: CustomSounds.all.map(\.id))
            lastResult = "device registered (\(apnsEnvironment))"
        }
        await LiveActivities.shared.deviceRegistered()
    }

    /// Tells the server which imported sounds this iPhone has now.
    func customSoundsChanged() async {
        if let apnsToken { await registerDevice(apnsToken: apnsToken) }
    }

    func uploadLiveStartToken(_ token: String?) async {
        guard isSignedIn, let apnsToken else { return }
        try? await call { try await $0.setLiveStartToken(token, apnsToken: apnsToken) }
    }

    /// `false` when the server no longer knows the card. A network failure is retried, then left for the next launch.
    func uploadLiveUpdateToken(_ token: String, deliveryId: String) async -> Bool {
        guard isSignedIn, let apnsToken else { return true }
        for attempt in 0..<3 {
            do {
                try await call { try await $0.setLiveUpdateToken(token, deliveryId: deliveryId, apnsToken: apnsToken) }
                return true
            } catch APIError.http(status: 404, _, _) {
                return false
            } catch {
                if attempt < 2 { try? await Task.sleep(for: .seconds(2)) }
            }
        }
        return true
    }

    func createTestRoutine(buttonLabel: String) async {
        await run {
            let ids = try await $0.createTestRoutine(
                name: "테스트 루틴", buttonLabel: buttonLabel,
                steps: ["1단계", "2단계", "3단계"],
                firstSendAt: Date().addingTimeInterval(60), intervalSeconds: 60)
            lastResult = "routine created (\(ids.count) deliveries)"
            try await syncCategoriesThrowing($0)
        }
    }

    func syncCategories() async {
        guard isSignedIn else { return }
        await run { try await syncCategoriesThrowing($0) }
    }

    private func syncCategoriesThrowing(_ client: APIClient) async throws {
        let labels = try await client.buttonLabels()
        UNUserNotificationCenter.current().setNotificationCategories(NotificationCategories.make(labels))
        await pushToWatch(labels: labels)
    }

    private func pushToWatch(labels: [ButtonLabel]?) async {
        guard let accessToken = await authSession.accessToken() else { return }
        lastPushedAccessToken = accessToken
        WatchBridge.shared.update(serverURL: serverURL, accessToken: accessToken, labels: labels)
    }

    private func pushTokenIfChanged() async {
        guard isSignedIn, let token = await authSession.accessToken(), token != lastPushedAccessToken else { return }
        await pushToWatch(labels: nil)
    }

    /// Reply for the watch's token request (see `WatchBridge`). Refreshes only if the phone still holds
    /// the token the watch reports as rejected; never includes the refresh token.
    func freshAccessTokenForWatch(stale: String) async -> [String: Any] {
        guard isSignedIn else { return ["signedOut": true] }
        do {
            let fresh = try await authSession.refresh(after: stale)
            await pushTokenIfChanged()
            return ["accessToken": fresh]
        } catch APIError.signedOut {
            await clearLocal()
            return ["signedOut": true]
        } catch {
            return [:]
        }
    }

    /// Saves the completion locally first, so it reaches the server later if this send fails.
    func complete(deliveryId: String, source: CompletionSource) async {
        await completions.enqueue(PendingCompletion(deliveryId: deliveryId, source: source, completedAt: Date()))
        await LiveActivities.shared.end(deliveryId: deliveryId)
        let sent = await completions.flush()
        let left = await completions.pending.count
        lastResult = "completed \(deliveryId.prefix(8)) via \(source.rawValue) (sent \(sent), queued \(left))"
    }

    /// Notification `내일 다시`. A network failure is retried once after a short pause; anything else
    /// (409 `already_completed` / `not_active`, signed out) is dropped silently.
    func snooze(deliveryId: String) async {
        guard isSignedIn else { return }
        for attempt in 0..<2 {
            do {
                _ = try await call { try await $0.snooze(deliveryId: deliveryId) }
                return
            } catch is URLError where attempt == 0 {
                try? await Task.sleep(for: .seconds(2))
            } catch {
                return
            }
        }
    }

    func flushCompletions() async {
        guard isSignedIn else { return }
        _ = await completions.flush()
    }

    private func send(_ item: PendingCompletion) async throws {
        do {
            try await call { try await $0.complete(deliveryId: item.deliveryId, source: item.source, at: item.completedAt) }
            lastError = ""
        } catch {
            lastError = Self.describe(error)
            throw error
        }
    }
}

private enum Keychain {
    private static let service = "ai.breadlab.nextick"

    private static func query(_ account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: account]
    }

    static func read(_ account: String) -> String? {
        var q = query(account)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    struct Failure: LocalizedError {
        let status: OSStatus
        var errorDescription: String? { "Keychain \(status)" }
    }

    static func delete(_ account: String) {
        SecItemDelete(query(account) as CFDictionary)
    }

    static func write(_ account: String, _ value: String) throws {
        let deleted = SecItemDelete(query(account) as CFDictionary)
        guard deleted == errSecSuccess || deleted == errSecItemNotFound else { throw Failure(status: deleted) }
        var q = query(account)
        q[kSecValueData as String] = Data(value.utf8)
        // Needed so a notification button tap can authenticate while the phone is locked.
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        let added = SecItemAdd(q as CFDictionary, nil)
        guard added == errSecSuccess else { throw Failure(status: added) }
    }
}

struct KeychainTokenStore: TokenStore {
    private static let accessAccount = "accessToken"
    private static let refreshAccount = "refreshToken"

    func load() -> Tokens? {
        guard let access = Keychain.read(Self.accessAccount), let refresh = Keychain.read(Self.refreshAccount) else { return nil }
        return Tokens(accessToken: access, refreshToken: refresh)
    }

    func save(_ tokens: Tokens?) {
        guard let tokens else {
            Keychain.delete(Self.accessAccount)
            Keychain.delete(Self.refreshAccount)
            return
        }
        try? Keychain.write(Self.accessAccount, tokens.accessToken)
        try? Keychain.write(Self.refreshAccount, tokens.refreshToken)
    }
}
