import Foundation
import NextickKit
import Observation

enum AppTab: Hashable {
    case home, hub, history, me, dev
}

/// A routine to open, optionally scrolled to one unit (from a notification tap).
struct RoutineLink: Hashable {
    let routineID: String
    var unitKey: String?
    /// From the push payload; `hasData` means the notification has a 알림 상세.
    var deliveryID: String?
    var hasData = false
}

extension RoutineLink {
    /// From a tap on a Live Activity (`RoutineActivityAttributes.url`).
    init?(liveActivity url: URL) {
        guard url.scheme == RoutineActivityAttributes.urlScheme,
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems else { return nil }
        func value(_ name: String) -> String? { items.first { $0.name == name }?.value }
        guard let routine = value("routine") else { return nil }
        self.init(routineID: routine, unitKey: value("unit"), deliveryID: value("delivery"), hasData: value("data") == "1")
    }
}

/// Home data plus the last successful values, kept in memory so a failed reload still shows them.
@MainActor
@Observable
final class RoutineStore {
    var selectedTab: AppTab = .home
    /// Set when a home card is tapped, a routine starts, or a notification is tapped; home pushes the detail and clears it.
    var selectedRoutineID: String?
    /// Unit to scroll to in the detail opened through `selectedRoutineID`; cleared with it.
    var focusUnitKey: String?
    /// ㉑ to open over that detail (a data notification tap); cleared with it.
    var focusDeliveryID: String?
    /// Set by the empty home's recommendations; the hub opens this template's detail and clears it.
    var openTemplateID: String?
    /// Set by a notification tap; the hub opens this author's profile (⑬) and clears it.
    var openProfileID: String?
    /// Set by a notification tap; 내 정보 opens ㊲ and clears it.
    var opensMyTemplates = false
    /// Set by a notification tap; 내 정보 opens 받은 조치 and clears it.
    var opensMyActions = false
    /// Set by a notification tap; 내 정보 opens this connection's detail and clears it.
    var openConnectionID: String?

    /// `nil` until the first successful load.
    private(set) var routines: [RoutineSummary]?
    /// Popular official templates shown on the empty home.
    private(set) var recommended: [TemplateSummary] = []
    private(set) var loadFailed = false
    /// The last load failed for lack of a connection (not an HTTP error).
    private(set) var isOffline = false

    private let loadRoutines: @MainActor () async throws -> [RoutineSummary]
    private let loadRecommended: @MainActor () async throws -> [TemplateSummary]

    init(loadRoutines: @escaping @MainActor () async throws -> [RoutineSummary],
         loadRecommended: @escaping @MainActor () async throws -> [TemplateSummary]) {
        self.loadRoutines = loadRoutines
        self.loadRecommended = loadRecommended
    }

    convenience init(session: SessionStore) {
        self.init(
            loadRoutines: { try await session.call { try await $0.routines() } },
            loadRecommended: {
                let page = try await session.call { try await $0.templates(sort: "popular") }
                return Array(page.templates.filter(\.isOfficial).prefix(3))
            })
    }

    func reload() async {
        do {
            let fresh = try await loadRoutines()
            routines = fresh
            loadFailed = false
            isOffline = false
            if fresh.isEmpty, recommended.isEmpty { recommended = (try? await loadRecommended()) ?? [] }
        } catch {
            if error is CancellationError || (error as? URLError)?.code == .cancelled { return }
            loadFailed = true
            isOffline = error is URLError
        }
    }

    /// Drops everything on sign-out so the next account never sees it.
    func clear() {
        routines = nil
        recommended = []
        loadFailed = false
        isOffline = false
        selectedTab = .home
        selectedRoutineID = nil
        focusUnitKey = nil
        focusDeliveryID = nil
        openTemplateID = nil
        openProfileID = nil
        opensMyTemplates = false
        opensMyActions = false
        openConnectionID = nil
    }
}
