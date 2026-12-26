import Foundation

public enum APIError: Error, Equatable {
    case http(status: Int, code: String?, field: String? = nil)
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

    public func registerDevice(apnsToken: String, environment: String, customSounds: [String] = []) async throws {
        // `sounds`: this app bundles the `RoutineSound` files. Older apps omit it and get the default sound.
        struct Body: Encodable { let apnsToken: String, environment: String, sounds = true, customSounds: [String] }
        _ = try await send("POST", "/v1/devices", body: Body(apnsToken: apnsToken, environment: environment, customSounds: customSounds))
    }

    /// Token that lets the server start a Live Activity on this device; `nil` removes it.
    public func setLiveStartToken(_ token: String?, apnsToken: String) async throws {
        struct Body: Encodable {
            let apnsToken: String, token: String?
            enum Key: CodingKey { case apnsToken, token }
            func encode(to encoder: Encoder) throws {
                var c = encoder.container(keyedBy: Key.self)
                try c.encode(apnsToken, forKey: .apnsToken)
                try c.encode(token, forKey: .token) // `null` must be sent
            }
        }
        _ = try await send("PUT", "/v1/devices/live-token", body: Body(apnsToken: apnsToken, token: token))
    }

    /// Update token of one card. 404 means the server already ended it.
    public func setLiveUpdateToken(_ token: String, deliveryId: String, apnsToken: String) async throws {
        struct Body: Encodable { let apnsToken: String, deliveryId: String, token: String }
        _ = try await send("POST", "/v1/live-activities", body: Body(apnsToken: apnsToken, deliveryId: deliveryId, token: token))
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

    public func categories() async throws -> [Category] {
        struct Res: Decodable { let categories: [Category] }
        let res: Res = try await decode(send("GET", "/v1/categories", body: Optional<String>.none))
        return res.categories
    }

    public func templates(category: String? = nil, query: String? = nil, sort: String? = nil,
                          cursor: String? = nil) async throws -> TemplatePage {
        let items = [("category", category), ("q", query), ("sort", sort), ("cursor", cursor)]
            .compactMap { name, value in value.map { URLQueryItem(name: name, value: $0) } }
        return try await decode(send("GET", "/v1/templates", query: items, body: Optional<String>.none))
    }

    /// `edit: true` asks for the author's full payload (every item, bodies, buttons, cycle text, `published`);
    /// the server ignores it for anyone else. Without it the author gets the same capped detail as everyone.
    public func template(id: String, edit: Bool = false) async throws -> TemplateDetail {
        try await decode(send("GET", "/v1/templates/\(id)", query: edit ? [URLQueryItem(name: "edit", value: "1")] : [],
                              body: Optional<String>.none))
    }

    public func dataSources() async throws -> [DataSourceInfo] {
        try await decode(send("GET", "/v1/data/sources", body: Optional<String>.none))
    }

    public func dataOptions(source: String, input: String, query: String? = nil,
                            parent: String? = nil) async throws -> [DataOption] {
        struct Res: Decodable { let options: [DataOption] }
        let items = [("source", source), ("input", input), ("q", query), ("parent", parent)]
            .compactMap { name, value in value.map { URLQueryItem(name: name, value: $0) } }
        let res: Res = try await decode(send("GET", "/v1/data/options", query: items, body: Optional<String>.none))
        return res.options
    }

    public func delivery(id: String) async throws -> DeliveryDetail {
        try await decode(send("GET", "/v1/deliveries/\(id)", body: Optional<String>.none), dates: true)
    }

    public func start(templateId: String, _ request: StartRequest) async throws -> String {
        struct Res: Decodable { let routineId: String }
        let res: Res = try await decode(send("POST", "/v1/templates/\(templateId)/start", body: request))
        return res.routineId
    }

    /// 201 `{templateId}`. 422 `banned_word` (publish only) throws `APIError.http` with `field`; 400 `invalid_template`.
    public func createTemplate(_ request: CreateTemplateRequest) async throws -> String {
        struct Res: Decodable { let templateId: String }
        let res: Res = try await decode(send("POST", "/v1/templates", body: request))
        return res.templateId
    }

    public func shareRoutine(id: String, _ request: ShareRoutineRequest) async throws -> String {
        struct Res: Decodable { let templateId: String }
        let res: Res = try await decode(send("POST", "/v1/routines/\(id)/share", body: request))
        return res.templateId
    }

    public func setLike(templateId: String, liked: Bool) async throws -> (liked: Bool, likes: Int) {
        struct Res: Decodable { let liked: Bool; let likes: Int }
        let res: Res = try await decode(send(liked ? "PUT" : "DELETE", "/v1/templates/\(templateId)/like",
                                             body: Optional<String>.none))
        return (res.liked, res.likes)
    }

    public func routines() async throws -> [RoutineSummary] {
        struct Res: Decodable { let routines: [RoutineSummary] }
        let res: Res = try await decode(send("GET", "/v1/routines", body: Optional<String>.none), dates: true)
        return res.routines
    }

    public func routine(id: String) async throws -> RoutineDetail {
        try await decode(send("GET", "/v1/routines/\(id)", body: Optional<String>.none), dates: true)
    }

    public func editRoutine(id: String, _ edit: RoutineEdit) async throws -> RoutineDetail {
        try await decode(send("PATCH", "/v1/routines/\(id)", body: edit), dates: true)
    }

    public func deleteRoutine(id: String) async throws {
        _ = try await send("DELETE", "/v1/routines/\(id)", body: Optional<String>.none)
    }

    public func restart(routineId: String, _ request: StartRequest) async throws -> String {
        struct Res: Decodable { let routineId: String }
        let res: Res = try await decode(send("POST", "/v1/routines/\(routineId)/restart", body: request))
        return res.routineId
    }

    public func history() async throws -> [HistoryItem] {
        struct Res: Decodable { let routines: [HistoryItem] }
        let res: Res = try await decode(send("GET", "/v1/history", body: Optional<String>.none), dates: true)
        return res.routines
    }

    public func today(timeZone: String) async throws -> [TodayUnit] {
        struct Res: Decodable { let units: [TodayUnit] }
        let res: Res = try await decode(send("GET", "/v1/today", query: [URLQueryItem(name: "timeZone", value: timeZone)],
                                             body: Optional<String>.none), dates: true)
        return res.units
    }

    /// Returns the id of the (new or existing) snoozed delivery. 409 `already_completed` / `not_active` throw `APIError.http`.
    public func snooze(deliveryId: String) async throws -> String {
        struct Res: Decodable { let deliveryId: String }
        let res: Res = try await decode(send("POST", "/v1/deliveries/\(deliveryId)/snooze", body: Optional<String>.none))
        return res.deliveryId
    }

    // MARK: Community

    /// 400 `invalid_query` for a malformed cursor.
    public func comments(templateId: String, cursor: String? = nil) async throws -> CommentPage {
        let items = cursor.map { [URLQueryItem(name: "cursor", value: $0)] } ?? []
        return try await decode(send("GET", "/v1/templates/\(templateId)/comments", query: items,
                                     body: Optional<String>.none), dates: true)
    }

    /// 201 `{id}`. 422 `banned_word` (field `body`), 403 `suspended`.
    public func postComment(templateId: String, body: String) async throws -> String {
        struct Res: Decodable { let id: String }
        let res: Res = try await decode(send("POST", "/v1/templates/\(templateId)/comments", body: ["body": body]))
        return res.id
    }

    public func deleteComment(id: String) async throws {
        _ = try await send("DELETE", "/v1/comments/\(id)", body: Optional<String>.none)
    }

    public func profile(userId: String) async throws -> Profile {
        try await decode(send("GET", "/v1/users/\(userId)", body: Optional<String>.none))
    }

    public func setFollow(userId: String, following: Bool) async throws -> (following: Bool, followers: Int) {
        struct Res: Decodable { let following: Bool; let followers: Int }
        let res: Res = try await decode(send(following ? "PUT" : "DELETE", "/v1/users/\(userId)/follow",
                                             body: Optional<String>.none))
        return (res.following, res.followers)
    }

    public func following() async throws -> [FollowingUser] {
        try await decode(send("GET", "/v1/me/following", body: Optional<String>.none))
    }

    public func setBlock(userId: String, blocked: Bool) async throws -> Bool {
        struct Res: Decodable { let blocked: Bool }
        let res: Res = try await decode(send(blocked ? "PUT" : "DELETE", "/v1/users/\(userId)/block",
                                             body: Optional<String>.none))
        return res.blocked
    }

    public func blocks() async throws -> [BlockedUser] {
        try await decode(send("GET", "/v1/me/blocks", body: Optional<String>.none), dates: true)
    }

    /// 201 the first time, 200 on a repeat; both succeed. 400 for yourself or your own content.
    public func report(_ target: ReportTarget, reason: ReportReason, detail: String? = nil) async throws {
        struct Body: Encodable { let targetType: String, targetId: String, reason: ReportReason, detail: String? }
        _ = try await send("POST", "/v1/reports",
                           body: Body(targetType: target.type.rawValue, targetId: target.id, reason: reason, detail: detail))
    }

    /// 422 `banned_word` (field `nickname` or `bio`), 409 `nickname_taken`, 400 `invalid_input`.
    public func updateProfile(nickname: String? = nil, bio: String? = nil, color: Int? = nil) async throws -> Me {
        struct Body: Encodable { let nickname: String?, bio: String?, color: Int? }
        return try await decode(send("PATCH", "/v1/me", body: Body(nickname: nickname, bio: bio, color: color)))
    }

    public func settings() async throws -> NotificationSettings {
        try await decode(send("GET", "/v1/me/settings", body: Optional<String>.none))
    }

    public func updateSettings(_ settings: NotificationSettings) async throws -> NotificationSettings {
        try await decode(send("PATCH", "/v1/me/settings", body: settings))
    }

    public func myTemplates() async throws -> [MyTemplate] {
        struct Res: Decodable { let templates: [MyTemplate] }
        let res: Res = try await decode(send("GET", "/v1/me/templates", body: Optional<String>.none))
        return res.templates
    }

    /// 409 `hidden` when moderation hid the template; 422 `banned_word` when publishing; 403 `suspended` when publishing.
    public func setPublished(templateId: String, published: Bool) async throws -> Bool {
        struct Res: Decodable { let published: Bool }
        let res: Res = try await decode(send("PATCH", "/v1/templates/\(templateId)", body: ["published": published]))
        return res.published
    }

    /// Returns the template id. 409 `hidden`, 422 `banned_word`, 400 `invalid_template`.
    public func updateTemplate(id: String, _ request: CreateTemplateRequest) async throws -> String {
        struct Res: Decodable { let templateId: String }
        let res: Res = try await decode(send("PUT", "/v1/templates/\(id)", body: request))
        return res.templateId
    }

    /// 204. Routines already started from it keep running. 409 `hidden`.
    public func deleteTemplate(id: String) async throws {
        _ = try await send("DELETE", "/v1/templates/\(id)", body: Optional<String>.none)
    }

    public func myActions() async throws -> [ModerationAction] {
        try await decode(send("GET", "/v1/me/actions", body: Optional<String>.none), dates: true)
    }

    /// 409 `already_appealed` / `already_resolved`.
    public func appeal(actionId: String, text: String) async throws {
        _ = try await send("POST", "/v1/me/actions/\(actionId)/appeal", body: ["text": text])
    }

    /// The raw JSON file of `GET /v1/me/export`.
    public func exportData() async throws -> Data {
        try await send("GET", "/v1/me/export", body: Optional<String>.none)
    }

    // MARK: Connections

    /// 409 `already_connected`.
    public func createConnectionCode() async throws -> (code: String, expiresAt: Date) {
        struct Res: Decodable { let code: String; let expiresAt: Date }
        let res: Res = try await decode(send("POST", "/v1/connections/codes", body: ["kind": "couple"]), dates: true)
        return (res.code, res.expiresAt)
    }

    /// 404 `invalid_code`, 400 `self_code`, 429 `too_many_attempts`.
    public func previewConnectionCode(_ code: String) async throws -> PersonRef {
        struct Res: Decodable { let inviter: PersonRef }
        let res: Res = try await decode(send("POST", "/v1/connections/preview", body: ["code": try Self.digits(code)]))
        return res.inviter
    }

    /// Call only after the user agreed. Returns the connection id. Errors as `previewConnectionCode`, plus 409 `already_connected`.
    public func connect(code: String) async throws -> String {
        struct Body: Encodable { let code: String, agreed: Bool }
        struct Res: Decodable { let connectionId: String }
        let res: Res = try await decode(send("POST", "/v1/connections", body: Body(code: try Self.digits(code), agreed: true)))
        return res.connectionId
    }

    public func connections() async throws -> (active: [Connection], ended: [EndedConnection]) {
        struct Res: Decodable { let connections: [Connection]; let ended: [EndedConnection] }
        let res: Res = try await decode(send("GET", "/v1/connections", body: Optional<String>.none), dates: true)
        return (res.connections, res.ended)
    }

    public func connection(id: String) async throws -> ConnectionDetail {
        try await decode(send("GET", "/v1/connections/\(id)", body: Optional<String>.none), dates: true)
    }

    public func endConnection(id: String) async throws {
        _ = try await send("DELETE", "/v1/connections/\(id)", body: Optional<String>.none)
    }

    /// Returns the routine id. 409 `limit_reached`, 400 `in_past` / `banned_word` (with `field`) / `invalid_input`.
    public func sendReminder(connectionID: String, draft: ReminderDraft) async throws -> String {
        struct Res: Decodable { let routineId: String }
        let res: Res = try await decode(send("POST", "/v1/connections/\(connectionID)/reminders", body: draft))
        return res.routineId
    }

    /// Stops the old reminder and returns the new routine id. Errors as `sendReminder`.
    public func replaceReminder(connectionID: String, routineID: String, draft: ReminderDraft) async throws -> String {
        struct Res: Decodable { let routineId: String }
        let res: Res = try await decode(send("PUT", "/v1/connections/\(connectionID)/reminders/\(routineID)", body: draft))
        return res.routineId
    }

    public func stopReminder(connectionID: String, routineID: String) async throws {
        _ = try await send("DELETE", "/v1/connections/\(connectionID)/reminders/\(routineID)", body: Optional<String>.none)
    }

    /// The recipient turns a received reminder off.
    public func muteReceived(routineID: String) async throws {
        _ = try await send("POST", "/v1/routines/\(routineID)/mute", body: Optional<String>.none)
    }

    /// The server takes 6 digits only. Malformed input fails like an unknown code, without a request.
    private static func digits(_ code: String) throws -> String {
        guard let digits = ConnectionCode.normalize(code) else {
            throw APIError.http(status: 404, code: "invalid_code")
        }
        return digits
    }

    private static func iso(_ date: Date) -> String {
        ISO8601DateFormatter().string(from: date)
    }

    private func decode<T: Decodable>(_ data: Data, dates: Bool = false) throws -> T {
        let decoder = JSONDecoder()
        if dates {
            // Server sends `toISOString()` (with milliseconds).
            decoder.dateDecodingStrategy = .custom { d in
                let s = try d.singleValueContainer().decode(String.self)
                let f = ISO8601DateFormatter()
                f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
                if let date = f.date(from: s) { return date }
                f.formatOptions = [.withInternetDateTime]
                if let date = f.date(from: s) { return date }
                throw DecodingError.dataCorruptedError(in: try d.singleValueContainer(), debugDescription: "bad date \(s)")
            }
        }
        return try decoder.decode(T.self, from: data)
    }

    @discardableResult
    private func send<B: Encodable>(_ method: String, _ path: String, auth useAuth: Bool = true,
                                    query: [URLQueryItem] = [], body: B?) async throws -> Data {
        let token = useAuth ? await auth?.accessToken() : nil
        let (data, status) = try await perform(method, path, query: query, token: token, body: body)
        if status == 401, useAuth, let auth {
            let fresh = try await auth.refresh(after: token ?? "")
            let (retryData, retryStatus) = try await perform(method, path, query: query, token: fresh, body: body)
            if retryStatus == 401 { throw APIError.signedOut }
            return try check(retryData, retryStatus)
        }
        return try check(data, status)
    }

    private func check(_ data: Data, _ status: Int) throws -> Data {
        guard (200..<300).contains(status) else {
            struct ErrorBody: Decodable { let error: String?; let field: String? }
            let body = try? JSONDecoder().decode(ErrorBody.self, from: data)
            throw APIError.http(status: status, code: body?.error, field: body?.field)
        }
        return data
    }

    private func perform<B: Encodable>(_ method: String, _ path: String, query: [URLQueryItem],
                                        token: String?, body: B?) async throws -> (Data, Int) {
        var url = baseURL.appendingPathComponent(path)
        if !query.isEmpty {
            var c = URLComponents(url: url, resolvingAgainstBaseURL: false)!
            c.queryItems = query
            // URLComponents leaves "+" raw, which the server reads as a space.
            c.percentEncodedQuery = c.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
            url = c.url!
        }
        var req = URLRequest(url: url)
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
