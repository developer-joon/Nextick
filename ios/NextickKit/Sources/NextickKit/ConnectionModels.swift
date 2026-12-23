import Foundation

/// A connection partner or the sender of a received reminder. The nickname is `null` if the account has none.
public struct PersonRef: Codable, Hashable, Sendable, Identifiable {
    public let id: String
    public let nickname: String?

    public init(id: String, nickname: String?) { self.id = id; self.nickname = nickname }
}

/// One active connection of `GET /v1/connections`.
public struct Connection: Codable, Hashable, Sendable, Identifiable {
    public let id: String
    /// `couple` or `guardian`.
    public let kind: String
    public let partner: PersonRef
    public let createdAt: Date
}

/// A connection ended within the last 30 days.
public struct EndedConnection: Codable, Hashable, Sendable, Identifiable {
    public let id: String
    /// `nil` when the partner left the service.
    public let partnerNickname: String?
    public let endedAt: Date
}

public enum ReminderSchedule: Codable, Hashable, Sendable {
    /// `date` is `YYYY-MM-DD`, `minutes` is since midnight, both in the recipient's time zone.
    case once(date: String, minutes: Int)
    /// 1 (Mon) ~ 7 (Sun), ascending.
    case weekly(weekdays: [Int], minutes: Int)

    private enum Key: String, CodingKey { case type, date, weekdays, minutes }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Key.self)
        let minutes = try c.decode(Int.self, forKey: .minutes)
        switch try c.decode(String.self, forKey: .type) {
        case "once": self = .once(date: try c.decode(String.self, forKey: .date), minutes: minutes)
        case "weekly": self = .weekly(weekdays: try c.decode([Int].self, forKey: .weekdays), minutes: minutes)
        case let type:
            throw DecodingError.dataCorruptedError(forKey: .type, in: c, debugDescription: "bad schedule \(type)")
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: Key.self)
        switch self {
        case let .once(date, minutes):
            try c.encode("once", forKey: .type)
            try c.encode(date, forKey: .date)
            try c.encode(minutes, forKey: .minutes)
        case let .weekly(weekdays, minutes):
            try c.encode("weekly", forKey: .type)
            try c.encode(weekdays, forKey: .weekdays)
            try c.encode(minutes, forKey: .minutes)
        }
    }

    /// `12월 24일 15:40`, `월·수·금 15:40`, `매일 15:40`. Must match `scheduleText` in server/src/connections/reminders.ts.
    public var text: String {
        switch self {
        case let .once(date, minutes):
            let p = date.split(separator: "-").compactMap { Int($0) }
            let day = p.count == 3 ? "\(p[1])월 \(p[2])일" : date
            return "\(day) \(Self.hhmm(minutes))"
        case let .weekly(weekdays, minutes):
            let names = ["월", "화", "수", "목", "금", "토", "일"]
            let days = weekdays.count == 7 ? "매일"
                : weekdays.filter { (1...7).contains($0) }.map { names[$0 - 1] }.joined(separator: "·")
            return "\(days) \(Self.hhmm(minutes))"
        }
    }

    private static func hhmm(_ minutes: Int) -> String {
        String(format: "%02d:%02d", minutes / 60, minutes % 60)
    }
}

/// Body of `POST`/`PUT .../reminders`.
public struct ReminderDraft: Encodable, Hashable, Sendable {
    public var title: String
    public var body: String
    public var buttonLabel: String
    /// 5, 15, 30 or 60.
    public var responseMinutes: Int
    public var schedule: ReminderSchedule

    public init(title: String, body: String, buttonLabel: String, responseMinutes: Int, schedule: ReminderSchedule) {
        self.title = title; self.body = body; self.buttonLabel = buttonLabel
        self.responseMinutes = responseMinutes; self.schedule = schedule
    }
}

/// A reminder in a connection's `sent` or `received` list.
public struct SentReminder: Codable, Hashable, Sendable, Identifiable {
    public let routineId: String
    public let title: String
    public let body: String
    public let buttonLabel: String
    public let responseMinutes: Int
    public let schedule: ReminderSchedule
    public let active: Bool
    /// `sender`, `recipient` or `disconnect`; `nil` while active.
    public let stoppedBy: String?

    public var id: String { routineId }
}

public enum ResponseState: String, Codable, Sendable {
    case done, waiting, missed, undelivered

    /// `15:42 출발했어요`, `기다리는 중`, `응답 없음`, `전달되지 않음`.
    public func label(completedAt: Date?, buttonLabel: String, timeZone: TimeZone) -> String {
        switch self {
        case .done:
            guard let completedAt else { return buttonLabel }
            let f = DateFormatter()
            f.locale = Locale(identifier: "en_US_POSIX")
            f.timeZone = timeZone
            f.dateFormat = "HH:mm"
            return "\(f.string(from: completedAt)) \(buttonLabel)"
        case .waiting: return "기다리는 중"
        case .missed: return "응답 없음"
        case .undelivered: return "전달되지 않음"
        }
    }
}

public struct ReminderHistoryItem: Codable, Hashable, Sendable, Identifiable {
    public let deliveryId: String
    public let routineId: String
    public let title: String
    public let buttonLabel: String
    public let sendAt: Date
    public let sentAt: Date?
    public let state: ResponseState
    public let completedAt: Date?

    public var id: String { deliveryId }
}

/// `GET /v1/connections/:id`.
public struct ConnectionDetail: Codable, Hashable, Sendable, Identifiable {
    public let id: String
    public let kind: String
    public let partner: PersonRef
    public let sent: [SentReminder]
    public let received: [SentReminder]
    /// Reminders I sent, last 30 days, newest first.
    public let history: [ReminderHistoryItem]
}

public enum ConnectionCode {
    /// `427913` → `427-913`; anything that is not 6 characters is returned unchanged.
    public static func display(_ code: String) -> String {
        code.count == 6 ? "\(code.prefix(3))-\(code.suffix(3))" : code
    }

    /// The ASCII digits of `input` if there are exactly 6.
    public static func normalize(_ input: String) -> String? {
        let digits = input.filter { $0.isASCII && $0.isNumber }
        return digits.count == 6 ? digits : nil
    }
}
