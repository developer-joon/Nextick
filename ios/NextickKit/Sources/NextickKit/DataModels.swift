import Foundation

// MARK: Data sources (`GET /v1/data/sources`, `GET /v1/data/options`)

public struct DataInputSpec: Codable, Hashable, Sendable {
    public let name: String
    public let label: String
    /// Name of the input whose chosen code narrows this one (e.g. station within a line).
    public let parent: String?
}

public struct DataValueSpec: Codable, Hashable, Sendable {
    public let key: String
    public let label: String
    public let numeric: Bool
    public let unit: String
    public let sample: String
    /// Grade values (좋음~매우나쁨) compare as 1~4.
    public let grade: Bool?
}

public struct DataSourceInfo: Codable, Hashable, Sendable, Identifiable {
    public let id: String
    public let name: String
    public let attribution: String
    public let inputs: [DataInputSpec]
    public let values: [DataValueSpec]
}

public struct DataOption: Codable, Hashable, Sendable {
    public let code: String
    public let name: String

    public init(code: String, name: String) { self.code = code; self.name = name }
}

// MARK: Workflow (template input/detail and routine copy)

public enum InputMode: String, Codable, Sendable { case fixed, pick }
public enum ConditionOp: String, Codable, Sendable { case gte, lte }

public struct InputSetting: Codable, Hashable, Sendable {
    public var mode: InputMode
    public var value: String?

    public init(mode: InputMode, value: String? = nil) { self.mode = mode; self.value = value }

    private enum Key: String, CodingKey { case mode, value }
    /// `value: null` is explicit (the server requires it for `pick`).
    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: Key.self)
        try c.encode(mode, forKey: .mode)
        try c.encode(value, forKey: .value)
    }
}

public struct WorkflowValue: Codable, Hashable, Sendable {
    public var key: String
    public var label: String
    public init(key: String, label: String) { self.key = key; self.label = label }
}

public struct WorkflowCondition: Codable, Hashable, Sendable {
    public var key: String
    public var op: ConditionOp
    public var threshold: Double
    public var enabled: Bool
    public init(key: String, op: ConditionOp, threshold: Double, enabled: Bool) {
        self.key = key; self.op = op; self.threshold = threshold; self.enabled = enabled
    }
}

public struct WorkflowFallback: Codable, Hashable, Sendable {
    public var title: String
    public var body: String
    public init(title: String, body: String = "") { self.title = title; self.body = body }
}

public struct Workflow: Codable, Hashable, Sendable {
    public var source: String
    public var inputs: [String: InputSetting]
    public var values: [WorkflowValue]
    public var condition: WorkflowCondition?
    public var fallback: WorkflowFallback
    public var detail: String

    public init(source: String, inputs: [String: InputSetting], values: [WorkflowValue],
                condition: WorkflowCondition? = nil, fallback: WorkflowFallback, detail: String = "") {
        self.source = source; self.inputs = inputs; self.values = values
        self.condition = condition; self.fallback = fallback; self.detail = detail
    }

    private enum Key: String, CodingKey { case source, inputs, values, condition, fallback, detail }
    /// `condition: null` is explicit, same as the server's input shape.
    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: Key.self)
        try c.encode(source, forKey: .source)
        try c.encode(inputs, forKey: .inputs)
        try c.encode(values, forKey: .values)
        try c.encode(condition, forKey: .condition)
        try c.encode(fallback, forKey: .fallback)
        try c.encode(detail, forKey: .detail)
    }
}

// MARK: Routine detail (④ edit)

public struct RoutineWorkflowInput: Codable, Hashable, Sendable {
    public let name: String
    public let label: String
    public let mode: InputMode
    public let code: String?
    /// Option name for `code`; `nil` when there is no code or it is no longer an option.
    public let display: String?
}

public struct RoutineCondition: Codable, Hashable, Sendable {
    public let key: String
    public let op: ConditionOp
    public let threshold: Double
    public let enabled: Bool
    /// The value's label (what the user named it).
    public let label: String
}

public struct RoutineWorkflow: Codable, Hashable, Sendable {
    /// `cycle` or a routine item id.
    public let target: String
    public let source: String
    public let sourceName: String
    public let inputs: [RoutineWorkflowInput]
    public let condition: RoutineCondition?
}

/// One entry of the PATCH `workflows`. Only the user-editable parts.
public struct WorkflowEdit: Encodable, Sendable {
    public var target: String
    public var inputs: [String: String]?
    public var threshold: Double?
    public var conditionEnabled: Bool?
    public init(target: String, inputs: [String: String]? = nil, threshold: Double? = nil, conditionEnabled: Bool? = nil) {
        self.target = target; self.inputs = inputs; self.threshold = threshold; self.conditionEnabled = conditionEnabled
    }
}

// MARK: Delivery detail (`GET /v1/deliveries/:id`)

public struct DeliveryValue: Codable, Hashable, Sendable {
    public let label: String
    public let display: String
}

public struct DeliveryData: Codable, Hashable, Sendable {
    public let sourceName: String
    public let attribution: String
    public let fetchedAt: Date
    /// The value is the latest known one, not fresh.
    public let stale: Bool
    public let values: [DeliveryValue]
}

public struct DeliveryDetail: Codable, Hashable, Sendable, Identifiable {
    public let id: String
    public let routineId: String
    public let routineName: String
    public let emoji: String
    public let unitKey: String?
    public let title: String
    public let body: String
    public let buttonLabel: String
    public let status: String
    public let sentAt: Date?
    /// `condition_unmet` or `data_unavailable` when `status == "skipped"`.
    public let skipReason: String?
    public let completedAt: Date?
    public let data: DeliveryData?
    public let detail: String?
}

/// What a push tap needs to open 알림 상세: `deliveryId` and `hasData` of the payload.
public struct PushDelivery: Equatable, Sendable {
    public let deliveryID: String
    public let hasData: Bool

    public init?(userInfo: [AnyHashable: Any]) {
        guard let id = userInfo["deliveryId"] as? String else { return nil }
        deliveryID = id
        hasData = userInfo["hasData"] as? Bool ?? false
    }
}
