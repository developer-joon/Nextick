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
    private(set) var accessToken: String?
    var lastResult: String = ""
    var lastError: String = ""

    private static let serverURLKey = "serverURL"
    private static let tokenAccount = "accessToken"

    private init() {
        serverURL = UserDefaults.standard.string(forKey: Self.serverURLKey) ?? "http://192.168.0.2:8080"
        accessToken = Keychain.read(Self.tokenAccount)
    }

    // MARK: - Pure helpers

    nonisolated static func hexString(_ data: Data) -> String {
        data.map { String(format: "%02x", $0) }.joined()
    }

    nonisolated static func watchContext(serverURL: String, accessToken: String, labels: [ButtonLabel]) -> [String: Any] {
        ["serverURL": serverURL,
         "accessToken": accessToken,
         "labels": labels.map { ["label": $0.label, "categoryId": $0.categoryId] }]
    }

    // MARK: - Actions

    private func client() throws -> APIClient {
        guard let url = URL(string: serverURL.trimmingCharacters(in: .whitespaces)), url.scheme != nil else {
            throw URLError(.badURL)
        }
        return APIClient(baseURL: url, accessToken: accessToken)
    }

    private func run(_ body: () async throws -> Void) async {
        do { try await body(); lastError = "" } catch { lastError = Self.describe(error) }
    }

    private static func describe(_ error: Error) -> String {
        if case APIError.http(let status) = error { return "HTTP \(status)" }
        return error.localizedDescription
    }

    func createSession() async {
        await run {
            let session = try await client().createDevSession()
            try Keychain.write(Self.tokenAccount, session.accessToken)
            accessToken = session.accessToken
            lastResult = "session \(session.userId)"
            pushToWatch(labels: nil)
        }
    }

    func requestNotifications() async {
        await run {
            _ = try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
            UIApplication.shared.registerForRemoteNotifications()
        }
    }

    func registerDevice(apnsToken: String) async {
        await run {
            try await client().registerDevice(apnsToken: apnsToken, environment: apnsEnvironment)
            lastResult = "device registered (\(apnsEnvironment))"
        }
    }

    func createTestRoutine(buttonLabel: String) async {
        await run {
            let ids = try await client().createTestRoutine(
                name: "테스트 루틴", buttonLabel: buttonLabel,
                steps: ["1단계", "2단계", "3단계"],
                firstSendAt: Date().addingTimeInterval(60), intervalSeconds: 60)
            lastResult = "routine created (\(ids.count) deliveries)"
            try await syncCategoriesThrowing()
        }
    }

    func syncCategories() async {
        guard accessToken != nil else { return }
        await run { try await syncCategoriesThrowing() }
    }

    private func syncCategoriesThrowing() async throws {
        let labels = try await client().buttonLabels()
        UNUserNotificationCenter.current().setNotificationCategories(NotificationCategories.make(labels))
        pushToWatch(labels: labels)
    }

    private func pushToWatch(labels: [ButtonLabel]?) {
        guard let accessToken else { return }
        WatchBridge.shared.update(serverURL: serverURL, accessToken: accessToken, labels: labels)
    }

    func complete(deliveryId: String, source: CompletionSource) async {
        await run {
            try await client().complete(deliveryId: deliveryId, source: source, at: Date())
            lastResult = "completed \(deliveryId.prefix(8)) via \(source.rawValue)"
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
