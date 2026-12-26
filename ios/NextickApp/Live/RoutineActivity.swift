import ActivityKit
import AppIntents
import Foundation

/// Lock Screen card of one notification. Compiled into the app and the NextickLive extension.
/// The type name, the attributes and the state must match the server (`server/src/push/live.ts`).
struct RoutineActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var text: String
        /// "3분" for the Dynamic Island; `nil` shows a check mark.
        var short: String?
        /// "08:12"; `nil` for text that does not go out of date.
        var asOf: String?
        /// The text holds current arrival times, so it is hidden once the push's `stale-date` passes.
        var live: Bool
    }

    let deliveryId: String
    let routineId: String
    let unitKey: String?
    let hasData: Bool
    let emoji: String
    let title: String
    let buttonLabel: String
    /// Unix seconds.
    let expiresAt: Double

    static let urlScheme = "nextick-live"

    /// Opened by a tap on the card. iOS hands it straight to this app, so the scheme is not registered.
    var url: URL? {
        var c = URLComponents()
        c.scheme = Self.urlScheme
        c.host = "routine"
        c.queryItems = [URLQueryItem(name: "routine", value: routineId), URLQueryItem(name: "delivery", value: deliveryId),
                        URLQueryItem(name: "data", value: hasData ? "1" : "0")]
            + (unitKey.map { [URLQueryItem(name: "unit", value: $0)] } ?? [])
        return c.url
    }
}

/// The card's button. As a `LiveActivityIntent` it runs in the app process without opening the app.
struct CompleteRoutineIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "완료"
    static let isDiscoverable = false

    /// Set by the app at launch; stays `nil` in the extension.
    nonisolated(unsafe) static var complete: (@Sendable (String) async -> Void)?

    @Parameter(title: "알림") var deliveryId: String

    init() {}
    init(deliveryId: String) { self.deliveryId = deliveryId }

    func perform() async throws -> some IntentResult {
        await Self.complete?(deliveryId)
        return .result()
    }
}
