import NextickKit
import SwiftUI

/// Loads `GET /v1/data/options`. A seam so previews run without the network.
typealias DataOptionsLoader = @MainActor (_ source: String, _ input: String, _ query: String?, _ parent: String?) async throws -> [DataOption]

enum DataAPI {
    static let sources: @MainActor () async throws -> [DataSourceInfo] = {
        try await SessionStore.shared.call { try await $0.dataSources() }
    }
    static let options: DataOptionsLoader = { source, input, query, parent in
        try await SessionStore.shared.call { try await $0.dataOptions(source: source, input: input, query: query, parent: parent) }
    }
}

/// Searchable list of one input's options (통화, 역, 노선…). Push it inside a NavigationStack;
/// picking calls `onPick` and goes back. `parent` is the chosen code of the parent input, if any.
struct DataOptionPicker: View {
    let source: String
    let input: String
    let parent: String?
    let title: String
    let onPick: (DataOption) -> Void
    var load: DataOptionsLoader = DataAPI.options

    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var options: [DataOption] = []
    @State private var isLoading = true
    @State private var loadFailed = false
    /// Bumped per request so an older, slower response can't overwrite a newer one.
    @State private var generation = 0

    var body: some View {
        List {
            if loadFailed {
                LoadRetryRow { Task { await reload() } }
            } else {
                ForEach(options, id: \.code) { option in
                    Button {
                        onPick(option)
                        dismiss()
                    } label: {
                        Text(verbatim: option.name).foregroundStyle(.white)
                    }
                }
            }
        }
        .overlay { if isLoading && options.isEmpty { ProgressView() } }
        .scrollContentBackground(.hidden)
        .background(Theme.background)
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: Text("검색"))
        .navigationTitle(Text(verbatim: title))
        .navigationBarTitleDisplayMode(.inline)
        // Waits a moment after typing so each key doesn't hit the server.
        .task(id: query) {
            if !query.isEmpty { try? await Task.sleep(for: .milliseconds(300)) }
            guard !Task.isCancelled else { return }
            await reload()
        }
    }

    private func reload() async {
        generation += 1
        let mine = generation
        isLoading = true
        loadFailed = false
        do {
            let q = CreateStore.trimmed(query)
            let result = try await load(source, input, q.isEmpty ? nil : q, parent)
            guard mine == generation, !Task.isCancelled else { return }
            options = result
        } catch {
            // A cancelled request (new query typed, screen left) is not a failure.
            let cancelled = Task.isCancelled || error is CancellationError || (error as? URLError)?.code == .cancelled
            guard mine == generation, !cancelled else { return }
            loadFailed = true
        }
        isLoading = false
    }
}

/// `잠시 후 다시 시도해 주세요` with a retry button, for a list row that failed to load.
struct LoadRetryRow: View {
    let retry: () -> Void

    var body: some View {
        HStack {
            Text("잠시 후 다시 시도해 주세요").foregroundStyle(Theme.secondaryText)
            Spacer()
            Button("다시 시도", action: retry).foregroundStyle(Theme.link)
        }
    }
}

#if DEBUG
#Preview("데이터 값 고르기 · 통화") {
    NavigationStack {
        DataOptionPicker(source: "fx", input: "currency", parent: nil, title: "통화", onPick: { _ in },
                         load: { SampleData.dataOptions(source: $0, input: $1, query: $2, parent: $3) })
    }
    .preferredColorScheme(.dark)
}
#endif
