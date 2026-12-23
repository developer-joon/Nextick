import Foundation

public struct ButtonLabel: Codable, Hashable, Sendable {
    public let label: String
    public let categoryId: String
    /// `false` for reminders received over a connection: no `내일 다시` button.
    public let snooze: Bool

    public init(label: String, categoryId: String, snooze: Bool = true) {
        self.label = label
        self.categoryId = categoryId
        self.snooze = snooze
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        label = try c.decode(String.self, forKey: .label)
        categoryId = try c.decode(String.self, forKey: .categoryId)
        snooze = try c.decodeIfPresent(Bool.self, forKey: .snooze) ?? true
    }
}

public enum CompletionSource: String, Codable, Sendable {
    case app, phone, watch
}

public enum AuthProvider: String, Codable, Sendable { case apple, google, kakao }

public struct Tokens: Codable, Equatable, Sendable {
    public let accessToken: String
    public let refreshToken: String

    public init(accessToken: String, refreshToken: String) {
        self.accessToken = accessToken
        self.refreshToken = refreshToken
    }
}

public struct Me: Codable, Equatable, Sendable {
    public let id: String
    public let nickname: String?
    public let provider: AuthProvider?
    /// Community profile fields; absent in login responses and older payloads.
    public let bio: String?
    public let color: Int?
    public let followers: Int?
    public let following: Int?

    public init(id: String, nickname: String?, provider: AuthProvider?, bio: String? = nil, color: Int? = nil,
                followers: Int? = nil, following: Int? = nil) {
        self.id = id
        self.nickname = nickname
        self.provider = provider
        self.bio = bio
        self.color = color
        self.followers = followers
        self.following = following
    }
}

public struct Consent: Encodable, Sendable {
    public let termsVersion: String
    public let ageConfirmed: Bool

    public init(termsVersion: String, ageConfirmed: Bool) {
        self.termsVersion = termsVersion
        self.ageConfirmed = ageConfirmed
    }
}

public enum LoginResult: Equatable, Sendable {
    case signedIn(Tokens, Me, isNew: Bool)
    case signupRequired(termsVersion: String)
}
