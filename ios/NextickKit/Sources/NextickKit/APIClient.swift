import Foundation

public enum APIError: Error, Equatable {
    case http(status: Int, code: String?)
    case invalidResponse
    case signedOut
}

public final class APIClient: @unchecked Sendable {
    private let baseURL: URL
    private let auth: AuthSession?
    private let session: URLSession

    public init(baseURL: URL, auth: AuthSession?, session: URLSession = .shared) {
        self.baseURL = baseURL
        self.auth = auth
        self.session = session
    }

    /// For the watch: no refresh, so a 401 means signed out.
    public convenience init(baseURL: URL, accessToken: String?, session: URLSession = .shared) {
        let initial = accessToken.map { Tokens(accessToken: $0, refreshToken: "") }
        let auth = AuthSession(store: FixedTokenStore(initial)) { _ in throw APIError.signedOut }
        self.init(baseURL: baseURL, auth: auth, session: session)
    }

    public func login(provider: AuthProvider, credential: String, authorizationCode: String?,
                      consent: Consent?) async throws -> LoginResult {
        struct Body: Encodable {
            let provider: AuthProvider, credential: String, authorizationCode: String?, consent: Consent?
        }
        struct Res: Decodable {
            struct User: Decodable { let id: String; let nickname: String? }
            let status: String
            let isNew: Bool?
            let accessToken: String?, refreshToken: String?
            let user: User?
            let termsVersion: String?
        }
        let res: Res = try await decode(send("POST", "/v1/auth/login", auth: false,
            body: Body(provider: provider, credential: credential, authorizationCode: authorizationCode, consent: consent)))
        if res.status == "signup_required", let v = res.termsVersion { return .signupRequired(termsVersion: v) }
        guard res.status == "signed_in", let a = res.accessToken, let r = res.refreshToken, let u = res.user
        else { throw APIError.invalidResponse }
        return .signedIn(Tokens(accessToken: a, refreshToken: r),
                         Me(id: u.id, nickname: u.nickname, provider: provider), isNew: res.isNew ?? false)
    }

    public func refresh(refreshToken: String) async throws -> Tokens {
        try await decode(send("POST", "/v1/auth/refresh", auth: false, body: ["refreshToken": refreshToken]))
    }

    public func logout(refreshToken: String, apnsToken: String?) async throws {
        struct Body: Encodable { let refreshToken: String, apnsToken: String? }
        _ = try await send("POST", "/v1/auth/logout", body: Body(refreshToken: refreshToken, apnsToken: apnsToken))
    }

    public func me() async throws -> Me {
        try await decode(send("GET", "/v1/me", body: Optional<String>.none))
    }

    public func updateNickname(_ nickname: String) async throws -> Me {
        try await decode(send("PATCH", "/v1/me", body: ["nickname": nickname]))
    }

    public func deleteAccount() async throws {
        _ = try await send("DELETE", "/v1/me", body: Optional<String>.none)
    }

    public func registerDevice(apnsToken: String, environment: String) async throws {
        _ = try await send("POST", "/v1/devices", body: ["apnsToken": apnsToken, "environment": environment])
    }

    public func createTestRoutine(name: String, buttonLabel: String, steps: [String],
                                  firstSendAt: Date, intervalSeconds: Int) async throws -> [String] {
        struct Body: Encodable {
            let name: String, buttonLabel: String, steps: [String], firstSendAt: String, intervalSeconds: Int
        }
        struct Res: Decodable { let deliveryIds: [String] }
        let body = Body(name: name, buttonLabel: buttonLabel, steps: steps,
                        firstSendAt: Self.iso(firstSendAt), intervalSeconds: intervalSeconds)
        let res: Res = try await decode(send("POST", "/v1/dev/test-routines", body: body))
        return res.deliveryIds
    }

    public func buttonLabels() async throws -> [ButtonLabel] {
        struct Res: Decodable { let labels: [ButtonLabel] }
        let res: Res = try await decode(send("GET", "/v1/me/button-labels", body: Optional<String>.none))
        return res.labels
    }

    public func complete(deliveryId: String, source: CompletionSource, at: Date) async throws {
        struct Body: Encodable { let deliveryId: String, source: CompletionSource, completedAt: String }
        _ = try await send("POST", "/v1/completions",
                           body: Body(deliveryId: deliveryId, source: source, completedAt: Self.iso(at)))
    }

    private static func iso(_ date: Date) -> String {
        ISO8601DateFormatter().string(from: date)
    }

    private func decode<T: Decodable>(_ data: Data) throws -> T {
        try JSONDecoder().decode(T.self, from: data)
    }

    @discardableResult
    private func send<B: Encodable>(_ method: String, _ path: String, auth useAuth: Bool = true, body: B?) async throws -> Data {
        let token = useAuth ? await auth?.accessToken() : nil
        let (data, status) = try await perform(method, path, token: token, body: body)
        if status == 401, useAuth, let auth {
            let fresh = try await auth.refresh(after: token ?? "")
            let (retryData, retryStatus) = try await perform(method, path, token: fresh, body: body)
            if retryStatus == 401 { throw APIError.signedOut }
            return try check(retryData, retryStatus)
        }
        return try check(data, status)
    }

    private func check(_ data: Data, _ status: Int) throws -> Data {
        guard (200..<300).contains(status) else {
            struct ErrorBody: Decodable { let error: String? }
            throw APIError.http(status: status, code: (try? JSONDecoder().decode(ErrorBody.self, from: data))?.error)
        }
        return data
    }

    private func perform<B: Encodable>(_ method: String, _ path: String, token: String?, body: B?) async throws -> (Data, Int) {
        var req = URLRequest(url: baseURL.appendingPathComponent(path))
        req.httpMethod = method
        if let token { req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONEncoder().encode(body)
        }
        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse else { throw APIError.invalidResponse }
        return (data, http.statusCode)
    }
}

private final class FixedTokenStore: TokenStore, @unchecked Sendable {
    private let lock = NSLock()
    private var value: Tokens?
    init(_ value: Tokens?) { self.value = value }
    func load() -> Tokens? { lock.lock(); defer { lock.unlock() }; return value }
    func save(_ tokens: Tokens?) { lock.lock(); value = tokens; lock.unlock() }
}
