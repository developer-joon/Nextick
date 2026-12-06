import Foundation

public enum APIError: Error, Equatable {
    case http(status: Int)
    case invalidResponse
}

public final class APIClient: @unchecked Sendable {
    private let baseURL: URL
    private let accessToken: String?
    private let session: URLSession

    public init(baseURL: URL, accessToken: String?, session: URLSession = .shared) {
        self.baseURL = baseURL
        self.accessToken = accessToken
        self.session = session
    }

    public func createDevSession() async throws -> (accessToken: String, userId: String) {
        struct Res: Decodable { let accessToken: String; let userId: String }
        let res: Res = try await decode(send("POST", "/v1/dev/session", body: [String: String](), auth: false))
        return (res.accessToken, res.userId)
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
    private func send<B: Encodable>(_ method: String, _ path: String, body: B?, auth: Bool = true) async throws -> Data {
        var req = URLRequest(url: baseURL.appendingPathComponent(path))
        req.httpMethod = method
        if auth, let accessToken { req.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization") }
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONEncoder().encode(body)
        }
        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse else { throw APIError.invalidResponse }
        guard (200..<300).contains(http.statusCode) else { throw APIError.http(status: http.statusCode) }
        return data
    }
}
