import Foundation

public enum ListFormat: String, Codable, Sendable, CaseIterable { case vocab, sentence, exercise, custom }

extension ListFormat {
    /// Same as the server's `LIST_COLUMNS`. `nil` for `.custom` (the user names 1~3 columns).
    public var presetColumns: [String]? {
        switch self {
        case .vocab: ["단어", "뜻", "예문"]
        case .sentence: ["문장", "설명"]
        case .exercise: ["운동", "횟수"]
        case .custom: nil
        }
    }

    /// Number of leading columns that must be filled.
    public var requiredCount: Int { self == .vocab ? 2 : 1 }

    /// Same rule as the server's `listItemText` (push title/body, and the preview).
    public static func itemText(_ format: ListFormat, _ fields: [String]) -> (title: String, body: String) {
        let f = fields.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        func at(_ i: Int) -> String { i < f.count ? f[i] : "" }
        switch format {
        case .vocab: return ("\(at(0)) · \(at(1))", at(2))
        case .sentence: return (at(0), at(1))
        case .exercise: return (at(1).isEmpty ? at(0) : "\(at(0)) · \(at(1))", "")
        case .custom: return (at(0), f.dropFirst().filter { !$0.isEmpty }.joined(separator: " · "))
        }
    }
}

/// Body of `POST /v1/templates`.
public struct CreateTemplateRequest: Encodable, Sendable {
    public struct DateItem: Encodable, Sendable {
        public var title: String
        public var body: String
        public var buttonLabel: String?
        public var offsetDays: Int
        /// `nil` omits the key (no data on this step).
        public var workflow: Workflow?
        public init(title: String, body: String = "", buttonLabel: String? = nil, offsetDays: Int, workflow: Workflow? = nil) {
            self.title = title; self.body = body; self.buttonLabel = buttonLabel; self.offsetDays = offsetDays
            self.workflow = workflow
        }
    }

    public enum Content: Sendable {
        case date(dateLabel: String, items: [DateItem])
        /// `weekdays` (1~7 ascending) only with unit `week`; `nil` omits the key.
        case cycle(unit: String, interval: Int, count: Int, title: String, body: String,
                   weekdays: [Int]? = nil, skipHolidays: Bool = false, workflow: Workflow? = nil)
        /// `columns` is only sent for `.custom`; presets are filled in by the server.
        case list(format: ListFormat, columns: [String]?, perDay: Int, sendMode: SendMode, items: [[String]])
    }

    public var name: String
    public var emoji: String?
    public var categoryId: String
    public var description: String?
    public var sourceNote: String?
    public var published: Bool
    public var buttonLabel: String?
    public var content: Content

    public init(name: String, emoji: String? = nil, categoryId: String, description: String? = nil,
                sourceNote: String? = nil, published: Bool, buttonLabel: String? = nil, content: Content) {
        self.name = name; self.emoji = emoji; self.categoryId = categoryId; self.description = description
        self.sourceNote = sourceNote; self.published = published; self.buttonLabel = buttonLabel
        self.content = content
    }

    private enum Key: String, CodingKey {
        case name, emoji, categoryId, description, sourceNote, published, buttonLabel
        case kind, dateLabel, items, cycle, list
    }
    private struct CycleBody: Encodable {
        let unit: String, interval: Int, count: Int, title: String, body: String, weekdays: [Int]?, skipHolidays: Bool, workflow: Workflow?
    }
    private struct ListItem: Encodable { let fields: [String] }
    private struct ListBody: Encodable {
        let format: ListFormat, columns: [String]?, perDay: Int, sendMode: SendMode, items: [ListItem]
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: Key.self)
        try c.encode(name, forKey: .name)
        try c.encodeIfPresent(emoji, forKey: .emoji)
        try c.encode(categoryId, forKey: .categoryId)
        try c.encodeIfPresent(description, forKey: .description)
        try c.encodeIfPresent(sourceNote, forKey: .sourceNote)
        try c.encode(published, forKey: .published)
        try c.encodeIfPresent(buttonLabel, forKey: .buttonLabel)
        switch content {
        case let .date(dateLabel, items):
            try c.encode("date", forKey: .kind)
            try c.encode(dateLabel, forKey: .dateLabel)
            try c.encode(items, forKey: .items)
        case let .cycle(unit, interval, count, title, body, weekdays, skipHolidays, workflow):
            try c.encode("cycle", forKey: .kind)
            try c.encode(CycleBody(unit: unit, interval: interval, count: count, title: title, body: body,
                                         weekdays: weekdays, skipHolidays: skipHolidays, workflow: workflow), forKey: .cycle)
        case let .list(format, columns, perDay, sendMode, items):
            try c.encode("list", forKey: .kind)
            try c.encode(ListBody(format: format, columns: columns, perDay: perDay, sendMode: sendMode,
                                  items: items.map { ListItem(fields: $0) }), forKey: .list)
        }
    }
}

/// Body of `POST /v1/routines/:id/share`.
public struct ShareRoutineRequest: Encodable, Sendable {
    public var name: String
    public var description: String?
    public var categoryId: String
    public var sourceNote: String?
    public init(name: String, description: String? = nil, categoryId: String, sourceNote: String? = nil) {
        self.name = name; self.description = description; self.categoryId = categoryId; self.sourceNote = sourceNote
    }
}
