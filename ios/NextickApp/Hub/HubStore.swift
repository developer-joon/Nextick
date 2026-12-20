import Foundation
import NextickKit
import Observation

enum HubSort: String, CaseIterable {
    case popular, latest
}

/// Hub list state: categories, search, sort, category filter and cursor pagination.
@MainActor
@Observable
final class HubStore {
    typealias Loader = @MainActor (_ category: String?, _ query: String?, _ sort: String, _ cursor: String?) async throws -> TemplatePage

    var query = ""
    var sort: HubSort = .popular
    var categoryID: String?

    private(set) var categories: [NextickKit.Category] = []
    private(set) var templates: [TemplateSummary] = []
    private var likeOverrides: [String: Int] = [:]
    private(set) var isLoading = false
    private(set) var loadFailed = false
    private var nextCursor: String?
    private var generation = 0
    private var started = false
    private var loadedQuery: String?

    private let loadPage: Loader
    private let loadCategories: @MainActor () async throws -> [NextickKit.Category]

    init(loadPage: @escaping Loader, loadCategories: @escaping @MainActor () async throws -> [NextickKit.Category]) {
        self.loadPage = loadPage
        self.loadCategories = loadCategories
    }

    convenience init(session: SessionStore) {
        self.init(
            loadPage: { category, query, sort, cursor in
                try await session.call { try await $0.templates(category: category, query: query, sort: sort, cursor: cursor) }
            },
            loadCategories: { try await session.call { try await $0.categories() } })
    }

    /// First four categories as chips; the rest are reached through the full list.
    var chipCategories: [NextickKit.Category] { Array(categories.prefix(4)) }

    func start() async {
        let firstTime = !started
        started = true
        if categories.isEmpty { categories = (try? await loadCategories()) ?? [] }
        if firstTime || (templates.isEmpty && !isLoading) { await reload() }
    }

    /// Restarts from the first page. A newer call makes an older in-flight one discard its result.
    func reload() async {
        generation += 1
        let requested = trimmedQuery
        let mine = generation
        isLoading = true
        defer { if mine == generation { isLoading = false } }
        do {
            let page = try await loadPage(categoryID, requested, sort.rawValue, nil)
            guard mine == generation else { return }
            templates = page.templates
            likeOverrides = [:]
            loadedQuery = requested
            nextCursor = page.nextCursor
            loadFailed = false
        } catch {
            if mine == generation, !Task.isCancelled, !(error is CancellationError), (error as? URLError)?.code != .cancelled { loadFailed = true }
        }
    }

    /// Debounced entry for search typing; the sleep is cancelled when the view's task restarts.
    func search() async {
        guard started else { return }
        try? await Task.sleep(for: .milliseconds(300))
        guard !Task.isCancelled, trimmedQuery != loadedQuery else { return }
        await reload()
    }

    func loadMoreIfNeeded(current: TemplateSummary) async {
        guard let cursor = nextCursor, !isLoading, current.id == templates.last?.id else { return }
        let mine = generation
        isLoading = true
        defer { if mine == generation { isLoading = false } }
        guard let page = try? await loadPage(categoryID, trimmedQuery, sort.rawValue, cursor), mine == generation else { return }
        templates += page.templates
        nextCursor = page.nextCursor
    }

    func likes(for template: TemplateSummary) -> Int { likeOverrides[template.id] ?? template.likes }

    func setLikes(templateID: String, likes: Int) { likeOverrides[templateID] = likes }

    private var trimmedQuery: String? {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return q.isEmpty ? nil : q
    }
}
