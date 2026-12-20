import Foundation

public protocol TokenStore: Sendable {
    func load() -> Tokens?
    func save(_ tokens: Tokens?)
}

/// Holds the current tokens and makes sure only one refresh request is in flight at a time.
public actor AuthSession {
    private let store: TokenStore
    private let refresher: @Sendable (String) async throws -> Tokens
    private var current: Tokens?
    private var inflight: Task<String, Error>?

    public init(store: TokenStore, refresher: @escaping @Sendable (String) async throws -> Tokens) {
        self.store = store
        self.refresher = refresher
        self.current = store.load()
    }

    public var tokens: Tokens? { current }

    public func set(_ tokens: Tokens?) {
        current = tokens
        store.save(tokens)
    }

    public func accessToken() -> String? { current?.accessToken }

    /// Returns a fresh access token after `failedAccessToken` was rejected with 401.
    public func refresh(after failedAccessToken: String) async throws -> String {
        if let current, current.accessToken != failedAccessToken { return current.accessToken }
        if let inflight { return try await inflight.value }
        guard let refreshToken = current?.refreshToken else { throw APIError.signedOut }
        let task = Task { try await self.performRefresh(refreshToken) }
        inflight = task
        return try await task.value
    }

    private func performRefresh(_ refreshToken: String) async throws -> String {
        defer { inflight = nil }
        do {
            let fresh = try await refresher(refreshToken)
            set(fresh)
            return fresh.accessToken
        } catch let error as APIError {
            // Only a server rejection of the refresh token ends the session.
            switch error {
            case .http(status: 401, _, _), .signedOut:
                set(nil)
                throw APIError.signedOut
            default:
                throw error
            }
        }
    }
}
