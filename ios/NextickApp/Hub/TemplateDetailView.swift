import NextickKit
import SwiftUI

/// ⑦ 허브 루틴 상세 → 가져오기.
struct TemplateDetailView: View {
    let templateID: String
    let session: SessionStore
    let routines: RoutineStore
    /// Called after a successful start so the hub can pop back to its list.
    var onStarted: () -> Void = {}
    /// Preview/test seam: skips the network load.
    var preloaded: TemplateDetail?

    @State private var detail: TemplateDetail?
    @State private var loadFailed = false
    @State private var showsAll = false

    private let previewCount = 4

    var body: some View {
        Group {
            if let detail {
                content(detail)
            } else if loadFailed {
                LoadFailedView(isOffline: false) { Task { await load() } }
            } else {
                ProgressView()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.background)
        .navigationBarTitleDisplayMode(.inline)
        .task { if detail == nil { detail = preloaded; if preloaded == nil { await load() } } }
    }

    private func content(_ detail: TemplateDetail) -> some View {
        ScrollView {
            VStack(spacing: 10) {
                header(detail)
                let items = showsAll ? detail.items : Array(detail.items.prefix(previewCount))
                ForEach(items, id: \.position) { item in
                    HStack {
                        Text(verbatim: item.title).font(.system(size: 15))
                        Spacer()
                        if detail.kind == .date, let days = item.offsetDays {
                            Text(verbatim: RoutineFormat.dday(days)).font(.system(size: 14, weight: .semibold)).foregroundStyle(Theme.link)
                        }
                    }
                    .padding(14)
                    .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14))
                }
                if !showsAll, detail.items.count > previewCount {
                    Button { showsAll = true } label: {
                        Text("+ \(detail.items.count - previewCount)단계 더보기")
                            .font(.system(size: 14)).foregroundStyle(Theme.secondaryText)
                            .frame(maxWidth: .infinity).padding(10)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 16)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            StartRoutineSheet(kind: detail.kind, dateLabel: detail.dateLabel,
                              defaultPerDay: detail.list?.perDay, defaultSendMode: detail.list?.sendMode) { request in
                try await start(detail, request)
            }
        }
    }

    private func header(_ detail: TemplateDetail) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: "\(HubFormat.author(isOfficial: detail.isOfficial, nickname: detail.authorNickname)) · ⬇ \(HubFormat.downloads(detail.downloads))")
                .font(.system(size: 12)).opacity(0.85)
            Text(verbatim: "\(detail.emoji) \(detail.name)").font(.system(size: 20, weight: .heavy))
            Text(verbatim: detail.description).font(.system(size: 14)).opacity(0.9)
        }
        .foregroundStyle(.white)
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.cardGradient(for: detail.id), in: RoundedRectangle(cornerRadius: 18))
    }

    private func load() async {
        loadFailed = false
        do {
            detail = try await session.call { try await $0.template(id: templateID) }
        } catch {
            if !(error is CancellationError) { loadFailed = true }
        }
    }

    private func start(_ detail: TemplateDetail, _ request: StartRequest) async throws -> String {
        let id = try await session.call { try await $0.start(templateId: detail.id, request) }
        await session.syncCategories()
        await routines.reload()
        routines.selectedTab = .home
        routines.selectedRoutineID = id
        onStarted()
        return id
    }
}

#if DEBUG
#Preview("템플릿 상세") {
    NavigationStack {
        TemplateDetailView(templateID: "t1", session: .shared,
                           routines: RoutineStore(loadRoutines: { [] }, loadRecommended: { [] }),
                           preloaded: SampleData.templateDetail)
    }
    .preferredColorScheme(.dark)
}
#endif
