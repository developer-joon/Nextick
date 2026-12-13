import XCTest
@testable import NextickKit

private final class MemStore: TokenStore, @unchecked Sendable {
    private let lock = NSLock()
    private var value: Tokens?
    init(_ v: Tokens? = nil) { value = v }
    func load() -> Tokens? { lock.lock(); defer { lock.unlock() }; return value }
    func save(_ tokens: Tokens?) { lock.lock(); value = tokens; lock.unlock() }
}

private actor Counter {
    var n = 0
    func bump() { n += 1 }
}

final class AuthSessionTests: XCTestCase {
    private let base = URL(string: "https://example.test")!

    private func client(_ auth: AuthSession?) -> APIClient {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.protocolClasses = [StubProtocol.self]
        return APIClient(baseURL: base, auth: auth, session: URLSession(configuration: cfg))
    }

    private func body() throws -> [String: Any] {
        try JSONSerialization.jsonObject(with: XCTUnwrap(StubProtocol.lastBody)) as! [String: Any]
    }

    func testLoginSignupRequired() async throws {
        StubProtocol.handler = { _ in (200, Data(#"{"status":"signup_required","termsVersion":"2026-12-06"}"#.utf8)) }
        let r = try await client(nil).login(provider: .apple, credential: "c", authorizationCode: nil, consent: nil)
        XCTAssertEqual(r, .signupRequired(termsVersion: "2026-12-06"))
        XCTAssertEqual(StubProtocol.lastRequest?.url?.path, "/v1/auth/login")
        XCTAssertNil(StubProtocol.lastRequest?.value(forHTTPHeaderField: "Authorization"))
    }

    func testLoginSignedIn() async throws {
        StubProtocol.handler = { _ in (200, Data(#"{"status":"signed_in","isNew":true,"accessToken":"a","refreshToken":"r","user":{"id":"u","nickname":"별"}}"#.utf8)) }
        let r = try await client(nil).login(provider: .kakao, credential: "c", authorizationCode: nil, consent: nil)
        XCTAssertEqual(r, .signedIn(Tokens(accessToken: "a", refreshToken: "r"),
                                    Me(id: "u", nickname: "별", provider: .kakao), isNew: true))
    }

    func testLoginBodyHasConsentAndCode() async throws {
        StubProtocol.handler = { _ in (200, Data(#"{"status":"signup_required","termsVersion":"v"}"#.utf8)) }
        _ = try await client(nil).login(provider: .apple, credential: "tok", authorizationCode: "code",
                                        consent: Consent(termsVersion: "2026-12-06", ageConfirmed: true))
        let json = try body()
        XCTAssertEqual(json["provider"] as? String, "apple")
        XCTAssertEqual(json["credential"] as? String, "tok")
        XCTAssertEqual(json["authorizationCode"] as? String, "code")
        let consent = try XCTUnwrap(json["consent"] as? [String: Any])
        XCTAssertEqual(consent["termsVersion"] as? String, "2026-12-06")
        XCTAssertEqual(consent["ageConfirmed"] as? Bool, true)
    }

    func testRetriesOnceAfterRefreshWith401() async throws {
        let store = MemStore(Tokens(accessToken: "old", refreshToken: "r1"))
        let auth = AuthSession(store: store) { _ in Tokens(accessToken: "new", refreshToken: "r2") }
        nonisolated(unsafe) var headers: [String] = []
        StubProtocol.handler = { req in
            let h = req.value(forHTTPHeaderField: "Authorization") ?? ""
            headers.append(h)
            return h == "Bearer new" ? (200, Data(#"{"id":"u","nickname":"n","provider":"google"}"#.utf8)) : (401, Data())
        }
        let me = try await client(auth).me()
        XCTAssertEqual(me, Me(id: "u", nickname: "n", provider: .google))
        XCTAssertEqual(headers, ["Bearer old", "Bearer new"])
        XCTAssertEqual(store.load(), Tokens(accessToken: "new", refreshToken: "r2"))
    }

    func testSecond401IsSignedOut() async throws {
        let auth = AuthSession(store: MemStore(Tokens(accessToken: "old", refreshToken: "r1"))) {
            _ in Tokens(accessToken: "new", refreshToken: "r2")
        }
        StubProtocol.handler = { _ in (401, Data()) }
        do { _ = try await client(auth).me(); XCTFail("expected throw") }
        catch { XCTAssertEqual(error as? APIError, .signedOut) }
    }

    func testConcurrent401RefreshesOnce() async throws {
        let counter = Counter()
        let auth = AuthSession(store: MemStore(Tokens(accessToken: "old", refreshToken: "r1"))) { _ in
            await counter.bump()
            try await Task.sleep(nanoseconds: 200_000_000)
            return Tokens(accessToken: "new", refreshToken: "r2")
        }
        StubProtocol.handler = { req in
            req.value(forHTTPHeaderField: "Authorization") == "Bearer new"
                ? (200, Data(#"{"id":"u","nickname":"n","provider":null}"#.utf8)) : (401, Data())
        }
        let c = client(auth)
        async let a = c.me()
        async let b = c.me()
        _ = try await (a, b)
        let n = await counter.n
        XCTAssertEqual(n, 1)
    }

    func testRefreshFailureClearsTokensAndSignsOut() async throws {
        let store = MemStore(Tokens(accessToken: "old", refreshToken: "r1"))
        let auth = AuthSession(store: store) { _ in throw APIError.http(status: 401, code: "invalid_refresh_token") }
        StubProtocol.handler = { _ in (401, Data()) }
        do { _ = try await client(auth).me(); XCTFail("expected throw") }
        catch { XCTAssertEqual(error as? APIError, .signedOut) }
        XCTAssertNil(store.load())
        let t = await auth.tokens
        XCTAssertNil(t)
    }

    func testNetworkErrorDuringRefreshKeepsTokens() async throws {
        let original = Tokens(accessToken: "old", refreshToken: "r1")
        let store = MemStore(original)
        let auth = AuthSession(store: store) { _ in throw URLError(.notConnectedToInternet) }
        StubProtocol.handler = { _ in (401, Data()) }
        do { _ = try await client(auth).me(); XCTFail("expected throw") }
        catch {
            XCTAssertNotEqual(error as? APIError, .signedOut)
            XCTAssertEqual((error as? URLError)?.code, .notConnectedToInternet)
        }
        XCTAssertEqual(store.load(), original)
        let t = await auth.tokens
        XCTAssertEqual(t, original)
    }

    func testErrorCodeFromBody() async throws {
        let auth = AuthSession(store: MemStore(Tokens(accessToken: "a", refreshToken: "r"))) { _ in throw APIError.signedOut }
        StubProtocol.handler = { _ in (409, Data(#"{"error":"nickname_taken"}"#.utf8)) }
        do { _ = try await client(auth).updateNickname("x"); XCTFail("expected throw") }
        catch { XCTAssertEqual(error as? APIError, .http(status: 409, code: "nickname_taken")) }
    }

    func testWatchConvenienceInitSignsOutOn401() async throws {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.protocolClasses = [StubProtocol.self]
        let c = APIClient(baseURL: base, accessToken: "tok", session: URLSession(configuration: cfg))
        StubProtocol.handler = { _ in (401, Data()) }
        do { _ = try await c.me(); XCTFail("expected throw") }
        catch { XCTAssertEqual(error as? APIError, .signedOut) }
    }

    func testLogoutAndDeleteSendAuth() async throws {
        let auth = AuthSession(store: MemStore(Tokens(accessToken: "a", refreshToken: "r"))) { _ in throw APIError.signedOut }
        StubProtocol.handler = { _ in (204, Data()) }
        try await client(auth).logout(refreshToken: "r", apnsToken: "apns")
        XCTAssertEqual(StubProtocol.lastRequest?.url?.path, "/v1/auth/logout")
        XCTAssertEqual(StubProtocol.lastRequest?.value(forHTTPHeaderField: "Authorization"), "Bearer a")
        XCTAssertEqual(try body()["apnsToken"] as? String, "apns")
        try await client(auth).deleteAccount()
        XCTAssertEqual(StubProtocol.lastRequest?.httpMethod, "DELETE")
        XCTAssertEqual(StubProtocol.lastRequest?.url?.path, "/v1/me")
    }
}
