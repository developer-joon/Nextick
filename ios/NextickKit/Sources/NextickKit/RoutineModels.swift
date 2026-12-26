import Foundation

public struct Category: Codable, Hashable, Sendable {
    public let id: String
    public let name: String
    public let emoji: String
}

public enum RoutineKind: String, Codable, Sendable { case date, cycle, list }
public enum SendMode: String, Codable, Sendable { case each, bundle }
public enum UnitState: String, Codable, Sendable { case done, upcoming, missed, past, skipped }

public struct TemplateSummary: Codable, Hashable, Sendable, Identifiable {
    public let id: String
    public let name: String
    public let emoji: String
    public let kind: RoutineKind
    public let categoryId: String
    public let summary: String
    public let downloads: Int
    public let isOfficial: Bool
    /// Optional so older payloads still decode.
    public let authorId: String?
    public let authorNickname: String?
    public let likes: Int
    /// Optional so older payloads still decode.
    public let hasData: Bool?
    public let conditional: Bool?
    /// Name of the first workflow's source (`환율`); `nil` without one or from older servers.
    public let sourceName: String?
}

public struct TemplateItem: Codable, Hashable, Sendable {
    public let position: Int
    public let title: String
    public let offsetDays: Int?
    /// List templates: the raw column values (empty for date templates).
    public let fields: [String]
    /// Only sent to the author (edit mode).
    public let body: String?
    public let buttonLabel: String?
    /// Date templates: the step's data workflow.
    public let workflow: Workflow?
}

public struct CycleInfo: Codable, Hashable, Sendable {
    public let unit: String?
    public let interval: Int?
    public let count: Int?
    public let title: String?
    public let body: String?
    /// 1 (Mon) ~ 7 (Sun), ascending; `nil` = every interval (week unit only).
    public let weekdays: [Int]?
    /// 공휴일엔 쉬기. Older servers omit it (= false).
    public let skipHolidays: Bool
    /// Template detail only.
    public let workflow: Workflow?

    private enum CodingKeys: String, CodingKey { case unit, interval, count, title, body, weekdays, skipHolidays, workflow }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        unit = try c.decodeIfPresent(String.self, forKey: .unit)
        interval = try c.decodeIfPresent(Int.self, forKey: .interval)
        count = try c.decodeIfPresent(Int.self, forKey: .count)
        title = try c.decodeIfPresent(String.self, forKey: .title)
        body = try c.decodeIfPresent(String.self, forKey: .body)
        weekdays = try c.decodeIfPresent([Int].self, forKey: .weekdays)
        skipHolidays = try c.decodeIfPresent(Bool.self, forKey: .skipHolidays) ?? false
        workflow = try c.decodeIfPresent(Workflow.self, forKey: .workflow)
    }
}

public struct ListInfo: Codable, Hashable, Sendable {
    /// `nil` for list templates saved before formats existed.
    public let format: ListFormat?
    public let columns: [String]?
    public let perDay: Int?
    public let sendMode: SendMode?
    public let itemCount: Int?
    public let spacingMinutes: Int?
}

public struct TemplateDetail: Codable, Hashable, Sendable, Identifiable {
    public let id: String
    public let name: String
    public let emoji: String
    public let kind: RoutineKind
    public let categoryId: String
    public let summary: String
    public let downloads: Int
    public let isOfficial: Bool
    public let authorId: String?
    public let authorNickname: String?
    public let likes: Int
    public let sourceNote: String
    public let originAuthorNickname: String?
    public let liked: Bool
    /// Visible comment count. Optional so older payloads still decode.
    public let comments: Int?
    public let description: String
    public let dateLabel: String?
    public let buttonLabel: String
    public let items: [TemplateItem]
    public let cycle: CycleInfo?
    public let list: ListInfo?
    /// Only sent to the author (edit mode).
    public let published: Bool?
}

public struct TemplatePage: Decodable, Sendable {
    public let templates: [TemplateSummary]
    public let nextCursor: String?
}

/// Body of `start` and `restart`. `baseDate`/`startDate` are `YYYY-MM-DD`; `notifyTime` is `HH:mm`.
public struct StartRequest: Encodable, Sendable {
    public var baseDate: String?
    public var startDate: String?
    public var notifyTime: String
    public var timeZone: String
    public var perDay: Int?
    public var sendMode: SendMode?
    /// target (`cycle` or step position) → input name → code. Send it (even `[:]`) whenever the template has a workflow; `nil` omits the key.
    public var dataInputs: [String: [String: String]]?

    public init(baseDate: String? = nil, startDate: String? = nil, notifyTime: String, timeZone: String,
                perDay: Int? = nil, sendMode: SendMode? = nil,
                dataInputs: [String: [String: String]]? = nil) {
        self.baseDate = baseDate
        self.startDate = startDate
        self.notifyTime = notifyTime
        self.timeZone = timeZone
        self.perDay = perDay
        self.sendMode = sendMode
        self.dataInputs = dataInputs
    }
}

public struct RoutineProgress: Codable, Hashable, Sendable {
    public let done: Int
    public let total: Int
}

public struct NextDelivery: Codable, Hashable, Sendable {
    public let title: String
    public let sendAt: Date
}

public struct RoutineSummary: Codable, Hashable, Sendable, Identifiable {
    public let id: String
    public let name: String
    public let emoji: String
    public let kind: RoutineKind
    public let status: String
    public let dateLabel: String?
    public let baseDate: String?
    public let next: NextDelivery?
    public let ddays: Int?
    public let progress: RoutineProgress
    public let streak: Int?
    /// Set only for reminders received over a connection.
    public let sender: PersonRef?
}

public struct UnitView: Codable, Hashable, Sendable {
    public let unitKey: String
    public let title: String
    public let body: String
    public let buttonLabel: String
    public let offsetDays: Int?
    public let sendAt: Date?
    public let state: UnitState
    public let deliveryId: String?
    public let completedAt: Date?
    public let hasData: Bool?
    public let conditional: Bool?
}

/// A raw `routine_items` row (detail and edit only). Unit titles are push titles, not step names.
public struct RoutineItem: Codable, Hashable, Sendable {
    public let id: String
    public let position: Int
    public let title: String
    public let body: String
    public let buttonLabel: String?
    public let offsetDays: Int?
}

public struct RoutineDetail: Codable, Hashable, Sendable, Identifiable {
    public let id: String
    public let name: String
    public let emoji: String
    public let kind: RoutineKind
    public let status: String
    /// Optional so older payloads still decode.
    public let categoryId: String?
    public let dateLabel: String?
    public let baseDate: String?
    public let next: NextDelivery?
    public let ddays: Int?
    public let progress: RoutineProgress
    public let streak: Int?
    public let startDate: String?
    public let notifyTime: String
    public let timeZone: String
    public let buttonLabel: String
    public let cycle: CycleInfo?
    public let list: ListInfo?
    public let units: [UnitView]
    /// Ordered by position; empty for cycle.
    public let items: [RoutineItem]
    /// ④ settings of the copy's data workflows. Optional so older payloads still decode.
    public let workflows: [RoutineWorkflow]?
    public let sender: PersonRef?
    /// `RoutineSound` raw value or an imported sound's `my-…` id; `nil` = default sound (also from older servers).
    public let sound: String?
    /// 실시간 현황 보기. `nil` from older servers.
    public let live: Bool?
}

public struct HistoryItem: Codable, Hashable, Sendable, Identifiable {
    public let id: String
    public let name: String
    public let emoji: String
    public let kind: RoutineKind
    public let status: String
    public let endedAt: Date
    public let progress: RoutineProgress
    public let rate: Int?
}

public struct TodayUnit: Codable, Hashable, Sendable {
    public let routineId: String
    public let routineName: String
    public let emoji: String
    public let unitKey: String
    public let title: String
    public let buttonLabel: String
    public let sendAt: Date
    public let state: UnitState
    public let deliveryId: String?
    public let sender: PersonRef?
}

/// PATCH body. Only non-nil fields are sent.
public struct RoutineEdit: Encodable, Sendable {
    public struct Item: Encodable, Sendable {
        public var id: String?
        public var title: String
        public var body: String?
        public var offsetDays: Int
        public var buttonLabel: String?
        public init(id: String? = nil, title: String, body: String? = nil, offsetDays: Int, buttonLabel: String? = nil) {
            self.id = id; self.title = title; self.body = body
            self.offsetDays = offsetDays; self.buttonLabel = buttonLabel
        }
    }
    public struct Cycle: Encodable, Sendable {
        public var unit: String?
        public var interval: Int?
        public var count: Int?
        public var title: String?
        public var body: String?
        /// `nil` omits the key; `.everyInterval` sends `null` (back to every interval).
        public var weekdays: Weekdays?
        /// `nil` omits the key.
        public var skipHolidays: Bool?
        public init(unit: String? = nil, interval: Int? = nil, count: Int? = nil, title: String? = nil, body: String? = nil,
                    weekdays: Weekdays? = nil, skipHolidays: Bool? = nil) {
            self.unit = unit; self.interval = interval; self.count = count; self.title = title; self.body = body
            self.weekdays = weekdays; self.skipHolidays = skipHolidays
        }

        public enum Weekdays: Equatable, Sendable, ExpressibleByArrayLiteral {
            /// 1 (Mon) ~ 7 (Sun), ascending.
            case days([Int])
            case everyInterval
            public init(arrayLiteral elements: Int...) { self = .days(elements) }
        }

        private enum Key: String, CodingKey { case unit, interval, count, title, body, weekdays, skipHolidays }
        public func encode(to encoder: Encoder) throws {
            var c = encoder.container(keyedBy: Key.self)
            try c.encodeIfPresent(unit, forKey: .unit)
            try c.encodeIfPresent(interval, forKey: .interval)
            try c.encodeIfPresent(count, forKey: .count)
            try c.encodeIfPresent(title, forKey: .title)
            try c.encodeIfPresent(body, forKey: .body)
            switch weekdays {
            case .days(let days)?: try c.encode(days, forKey: .weekdays)
            case .everyInterval?: try c.encodeNil(forKey: .weekdays)
            case nil: break
            }
            try c.encodeIfPresent(skipHolidays, forKey: .skipHolidays)
        }
    }
    public struct List: Encodable, Sendable {
        public var perDay: Int?
        public var sendMode: SendMode?
        public init(perDay: Int? = nil, sendMode: SendMode? = nil) { self.perDay = perDay; self.sendMode = sendMode }
    }

    public enum Sound: Encodable, Equatable, Sendable {
        /// Sends `null` (back to the default sound).
        case standard
        case named(String)
        public func encode(to encoder: Encoder) throws {
            var c = encoder.singleValueContainer()
            switch self {
            case .standard: try c.encodeNil()
            case .named(let id): try c.encode(id)
            }
        }
    }

    public var name: String?
    public var emoji: String?
    public var buttonLabel: String?
    /// `nil` omits the key.
    public var sound: Sound?
    public var live: Bool?
    public var baseDate: String?
    public var startDate: String?
    public var notifyTime: String?
    public var timeZone: String?
    public var items: [Item]?
    public var cycle: Cycle?
    public var list: List?
    public var workflows: [WorkflowEdit]?

    public init(name: String? = nil, emoji: String? = nil, buttonLabel: String? = nil, sound: Sound? = nil, live: Bool? = nil,
                baseDate: String? = nil, startDate: String? = nil, notifyTime: String? = nil, timeZone: String? = nil,
                items: [Item]? = nil, cycle: Cycle? = nil, list: List? = nil,
                workflows: [WorkflowEdit]? = nil) {
        self.name = name; self.emoji = emoji; self.buttonLabel = buttonLabel; self.sound = sound; self.live = live; self.baseDate = baseDate
        self.startDate = startDate; self.notifyTime = notifyTime; self.timeZone = timeZone
        self.items = items; self.cycle = cycle; self.list = list; self.workflows = workflows
    }
}
