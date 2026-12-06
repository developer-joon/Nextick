import Foundation

public struct ButtonLabel: Codable, Hashable, Sendable {
    public let label: String
    public let categoryId: String

    public init(label: String, categoryId: String) {
        self.label = label
        self.categoryId = categoryId
    }
}

public enum CompletionSource: String, Codable, Sendable {
    case app, phone, watch
}
