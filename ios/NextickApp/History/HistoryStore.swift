import Foundation
import NextickKit
import Observation

/// Finished routines for the history tab. Keeps the last successful list so a failed reload still shows it.
@MainActor
@Observable
final class HistoryStore {
    /// `nil` until the first successful load.
    private(set) var items: [HistoryItem]?
    private(set) var loadFailed = false
    private(set) var isOffline = false

    private var generation = 0
    private let loadItems: @MainActor () async throws -> [HistoryItem]

    init(loadItems: @escaping @MainActor () async throws -> [HistoryItem]) {
        self.loadItems = loadItems
    }

    convenience init(session: SessionStore) {
        self.init(loadItems: { try await session.call { try await $0.history() } })
    }

    /// A newer call makes an older in-flight one discard its result.
    func reload() async {
        generation += 1
        let mine = generation
        do {
            let fresh = try await loadItems()
            guard mine == generation else { return }
            items = fresh
            loadFailed = false
            isOffline = false
        } catch {
            if error is CancellationError || (error as? URLError)?.code == .cancelled { return }
            guard mine == generation else { return }
            loadFailed = true
            isOffline = error is URLError
        }
    }

    /// Rounded mean of the non-null rates; `nil` when there are none.
    var averageRate: Int? {
        let rates = (items ?? []).compactMap(\.rate)
        guard !rates.isEmpty else { return nil }
        return Int((Double(rates.reduce(0, +)) / Double(rates.count)).rounded())
    }

    /// Year groups, newest year first, newest routine first inside each (local time zone).
    var groups: [(year: Int, items: [HistoryItem])] {
        let sorted = (items ?? []).sorted { $0.endedAt > $1.endedAt }
        let byYear = Dictionary(grouping: sorted) { Calendar.current.component(.year, from: $0.endedAt) }
        return byYear.keys.sorted(by: >).map { ($0, byYear[$0] ?? []) }
    }
}
