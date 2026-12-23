import Foundation

public struct Comment: Codable, Hashable, Sendable, Identifiable {
    public let id: String
    public let userId: String
    public let nickname: String?
    public let color: Int
    public let body: String
    public let createdAt: Date
    public let mine: Bool

    public init(id: String, userId: String, nickname: String?, color: Int, body: String, createdAt: Date, mine: Bool) {
        self.id = id; self.userId = userId; self.nickname = nickname; self.color = color
        self.body = body; self.createdAt = createdAt; self.mine = mine
    }
}

public struct CommentPage: Codable, Hashable, Sendable {
    public let comments: [Comment]
    public let nextCursor: String?

    public init(comments: [Comment], nextCursor: String?) {
        self.comments = comments; self.nextCursor = nextCursor
    }
}

public struct Profile: Codable, Hashable, Sendable, Identifiable {
    public let id: String
    public let nickname: String?
    public let bio: String
    public let color: Int
    public let routines: Int
    public let followers: Int
    public let downloads: Int
    public let following: Bool
    public let templates: [TemplateSummary]

    public init(id: String, nickname: String?, bio: String, color: Int, routines: Int, followers: Int,
                downloads: Int, following: Bool, templates: [TemplateSummary]) {
        self.id = id; self.nickname = nickname; self.bio = bio; self.color = color; self.routines = routines
        self.followers = followers; self.downloads = downloads; self.following = following; self.templates = templates
    }
}

public struct FollowingUser: Codable, Hashable, Sendable, Identifiable {
    public let id: String
    public let nickname: String?
    public let color: Int
    public let routines: Int

    public init(id: String, nickname: String?, color: Int, routines: Int) {
        self.id = id; self.nickname = nickname; self.color = color; self.routines = routines
    }
}

public struct BlockedUser: Codable, Hashable, Sendable, Identifiable {
    public let id: String
    public let nickname: String?
    public let color: Int
    public let blockedAt: Date

    public init(id: String, nickname: String?, color: Int, blockedAt: Date) {
        self.id = id; self.nickname = nickname; self.color = color; self.blockedAt = blockedAt
    }
}

public enum ReportReason: String, Codable, Sendable, CaseIterable {
    case abuse, spam, falseInfo = "false_info", copyright, other

    /// Labels of screen ㉘.
    public var title: String {
        switch self {
        case .abuse: "욕설 · 혐오 표현"
        case .spam: "스팸 · 광고"
        case .falseInfo: "거짓 정보"
        case .copyright: "저작권 침해"
        case .other: "기타"
        }
    }
}

public struct ReportTarget: Hashable, Sendable {
    public enum Kind: String, Sendable {
        case template, comment, user
        case sentReminder = "sent_reminder"
    }
    public let type: Kind
    public let id: String

    public init(type: Kind, id: String) { self.type = type; self.id = id }
}

public struct QuietHours: Codable, Hashable, Sendable {
    /// Minutes since midnight (0...1439).
    public var start: Int
    public var end: Int

    public init(start: Int, end: Int) { self.start = start; self.end = end }
}

public struct NotificationSettings: Codable, Hashable, Sendable {
    public var notifyRoutine: Bool
    public var dnd: QuietHours?
    public var notifyFollowNew: Bool
    public var notifyComment: Bool
    public var notifyNewFollower: Bool
    public var timeZone: String?

    public init(notifyRoutine: Bool, dnd: QuietHours?, notifyFollowNew: Bool, notifyComment: Bool,
                notifyNewFollower: Bool, timeZone: String?) {
        self.notifyRoutine = notifyRoutine; self.dnd = dnd; self.notifyFollowNew = notifyFollowNew
        self.notifyComment = notifyComment; self.notifyNewFollower = notifyNewFollower; self.timeZone = timeZone
    }

    // The server only clears `dnd` on an explicit null, so `nil` must be sent as null.
    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(notifyRoutine, forKey: .notifyRoutine)
        if let dnd { try c.encode(dnd, forKey: .dnd) } else { try c.encodeNil(forKey: .dnd) }
        try c.encode(notifyFollowNew, forKey: .notifyFollowNew)
        try c.encode(notifyComment, forKey: .notifyComment)
        try c.encode(notifyNewFollower, forKey: .notifyNewFollower)
        try c.encodeIfPresent(timeZone, forKey: .timeZone)
    }
}

/// One row of `GET /v1/me/templates` (㊲): the summary fields plus status.
public struct MyTemplate: Decodable, Hashable, Sendable, Identifiable {
    public let summary: TemplateSummary
    public let published: Bool
    public let hidden: Bool
    /// Latest moderation action; only present when hidden.
    public let actionId: String?
    public let comments: Int

    public var id: String { summary.id }

    private enum Key: String, CodingKey { case published, hidden, actionId, comments }

    public init(summary: TemplateSummary, published: Bool, hidden: Bool, actionId: String?, comments: Int) {
        self.summary = summary; self.published = published; self.hidden = hidden
        self.actionId = actionId; self.comments = comments
    }

    public init(from decoder: Decoder) throws {
        summary = try TemplateSummary(from: decoder)
        let c = try decoder.container(keyedBy: Key.self)
        published = try c.decode(Bool.self, forKey: .published)
        hidden = try c.decode(Bool.self, forKey: .hidden)
        actionId = try c.decodeIfPresent(String.self, forKey: .actionId)
        comments = try c.decode(Int.self, forKey: .comments)
    }
}

public struct ModerationAction: Codable, Hashable, Sendable, Identifiable {
    public let id: String
    /// `template`, `comment` or `user`.
    public let targetType: String
    public let targetId: String
    public let targetName: String?
    /// `hide` or `suspend`.
    public let action: String
    public let reason: String?
    public let createdAt: Date
    public let appeal: String?
    public let appealedAt: Date?
    public let resolution: String?

    public init(id: String, targetType: String, targetId: String, targetName: String?, action: String, reason: String?,
                createdAt: Date, appeal: String?, appealedAt: Date?, resolution: String?) {
        self.id = id; self.targetType = targetType; self.targetId = targetId; self.targetName = targetName
        self.action = action; self.reason = reason; self.createdAt = createdAt; self.appeal = appeal
        self.appealedAt = appealedAt; self.resolution = resolution
    }
}

/// The `link` of a push payload: `{type, id?}`.
public enum PushLink: Decodable, Equatable, Sendable {
    case template(String)
    case user(String)
    case myTemplates
    /// 받은 조치 list in 내 정보 (comment hides, suspensions, appeal results).
    case myActions
    case routine(String)
    case connection(String)
    case none

    private enum Key: String, CodingKey { case type, id }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Key.self)
        let type = try c.decodeIfPresent(String.self, forKey: .type)
        let id = try c.decodeIfPresent(String.self, forKey: .id)
        switch (type, id) {
        case ("template", let id?): self = .template(id)
        case ("user", let id?): self = .user(id)
        case ("my_templates", _): self = .myTemplates
        case ("my_actions", _): self = .myActions
        case ("routine", let id?): self = .routine(id)
        case ("connection", let id?): self = .connection(id)
        default: self = .none
        }
    }

    /// Reads `link` from a notification's `userInfo`; anything unreadable is `.none`.
    public init(userInfo: [AnyHashable: Any]) {
        guard let link = userInfo["link"] as? [String: Any],
              let data = try? JSONSerialization.data(withJSONObject: link),
              let decoded = try? JSONDecoder().decode(PushLink.self, from: data)
        else { self = .none; return }
        self = decoded
    }
}

public enum RelativeTime {
    /// 방금 / N분 전 / N시간 전 / N일 전 / N주 전 / YYYY.MM.DD (Asia/Seoul).
    public static func format(_ date: Date, now: Date) -> String {
        let s = Int(now.timeIntervalSince(date))
        if s < 60 { return "방금" }
        if s < 3600 { return "\(s / 60)분 전" }
        if s < 86_400 { return "\(s / 3600)시간 전" }
        if s < 7 * 86_400 { return "\(s / 86_400)일 전" }
        if s < 35 * 86_400 { return "\(s / (7 * 86_400))주 전" }
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "Asia/Seoul")!
        let p = cal.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d.%02d.%02d", p.year!, p.month!, p.day!)
    }
}
