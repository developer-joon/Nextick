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
    /// Reports the server's like count after a successful like/unlike so the hub list can follow.
    var onLikesChanged: (String, Int) -> Void = { _, _ in }
    /// The routine was reported or its author blocked: the hub should pop back and reload.
    var onHidden: () -> Void = {}
    /// A user other than this routine's author was blocked: the hub list is stale but ⑦ stays open.
    var onHubStale: () -> Void = {}
    /// Opens ⑬ for a user id, from the author line or a comment.
    var onOpenProfile: (String) -> Void = { _ in }

    @State private var detail: TemplateDetail?
    @State private var loadFailed = false
    @State private var showsAll = false
    @State private var liked = false
    @State private var likes = 0
    @State private var likeInFlight = false
    @State private var showsComments = false
    @State private var commentCount = 0
    @State private var showsReport = false
    @State private var showsBlock = false
    @State private var failure: CommunityFailure?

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
        .toolbar {
            if let detail {
                if canReportTemplate(detail, myID: session.me?.id) {
                    ToolbarItem(placement: .topBarTrailing) {
                        TemplateMenu(onReport: { showsReport = true }, onBlock: { showsBlock = true })
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button { Task { await toggleLike(detail) } } label: {
                        Image(systemName: liked ? "heart.fill" : "heart")
                            .foregroundStyle(liked ? Theme.accent : Theme.secondaryText)
                    }
                    .accessibilityLabel(liked ? "좋아요 취소" : "좋아요")
                }
            }
        }
        .navigationDestination(isPresented: $showsComments) {
            if let detail {
                CommentsView(templateID: detail.id, session: session, initialCount: commentCount,
                             onOpenProfile: onOpenProfile,
                             onUserHidden: { blocked in
                                 if blocked == detail.authorId { onHidden() } else { onHubStale() }
                             },
                             onCountChanged: { commentCount = $0 })
            }
        }
        .sheet(isPresented: $showsReport) {
            ReportSheet(target: ReportTarget(type: .template, id: templateID), session: session, onSent: onHidden)
        }
        .blockConfirmation(name: detail?.authorNickname, isPresented: $showsBlock) {
            if let authorId = detail?.authorId { Task { await block(authorId) } }
        }
        .failureAlert($failure)
        .task {
            if detail == nil {
                if let preloaded { apply(preloaded) } else { await load() }
            }
        }
    }

    private func content(_ detail: TemplateDetail) -> some View {
        ScrollView {
            VStack(spacing: 10) {
                header(detail)
                let items = showsAll ? detail.items : Array(detail.items.prefix(previewCount))
                ForEach(items, id: \.position) { item in
                    HStack {
                        Text(verbatim: itemTitle(detail, item)).font(.system(size: 15))
                        Spacer()
                        if detail.kind == .date, let days = item.offsetDays {
                            Text(verbatim: RoutineFormat.dday(days)).font(.system(size: 14, weight: .semibold)).foregroundStyle(Theme.link)
                        }
                    }
                    .padding(14)
                    .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14))
                }
                Button { showsComments = true } label: {
                    HStack {
                        Text("댓글 \(commentCount)").font(.system(size: 15))
                        Spacer()
                        Image(systemName: "chevron.right").font(.system(size: 13)).foregroundStyle(Theme.secondaryText)
                    }
                    .padding(14)
                    .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14))
                }
                .buttonStyle(.plain)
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
                              defaultPerDay: detail.list?.perDay, defaultSendMode: detail.list?.sendMode,
                              dataTargets: StartDataTarget.of(detail)) { request in
                try await start(detail, request)
            }
        }
    }

    private func header(_ detail: TemplateDetail) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 0) {
                let author = Text(verbatim: HubFormat.author(isOfficial: detail.isOfficial, nickname: detail.authorNickname))
                if !detail.isOfficial, let authorId = detail.authorId, !authorId.isEmpty, detail.authorNickname != nil {
                    Button { onOpenProfile(authorId) } label: { author.underline() }
                        .buttonStyle(.plain)
                } else {
                    author
                }
                Text(verbatim: " · ⬇ \(RoutineFormat.compactCount(detail.downloads))\(likes > 0 ? " · ♥ \(RoutineFormat.compactCount(likes))" : "")")
            }
            .font(.system(size: 12)).opacity(0.85)
            if let origin = detail.originAuthorNickname {
                Text(verbatim: "원작 by \(origin)").font(.system(size: 12)).opacity(0.85)
            }
            if !detail.sourceNote.isEmpty {
                Text(verbatim: "자료 출처 · \(detail.sourceNote)").font(.system(size: 12)).opacity(0.85)
            }
            Text(verbatim: "\(detail.emoji) \(detail.name)").font(.system(size: 20, weight: .heavy))
            Text(verbatim: detail.description).font(.system(size: 14)).opacity(0.9)
            let workflows = detail.items.compactMap(\.workflow) + [detail.cycle?.workflow].compactMap { $0 }
            DataBadges(hasData: !workflows.isEmpty, conditional: workflows.contains { $0.condition?.enabled == true },
                       sourceName: DataSourceName.joined(workflows))
        }
        .foregroundStyle(.white)
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.cardGradient(for: detail.id), in: RoundedRectangle(cornerRadius: 18))
    }

    private func itemTitle(_ detail: TemplateDetail, _ item: TemplateItem) -> String {
        guard detail.kind == .list, let format = detail.list?.format, !item.fields.isEmpty else { return item.title }
        return ListFormat.itemText(format, item.fields).title
    }

    /// Optimistic: flips now, reverts if the request fails, otherwise takes the server's count.
    private func toggleLike(_ detail: TemplateDetail) async {
        guard !likeInFlight else { return }
        likeInFlight = true
        defer { likeInFlight = false }
        let (prevLiked, prevLikes) = (liked, likes)
        liked.toggle()
        likes = max(0, likes + (liked ? 1 : -1))
        let want = liked
        do {
            let result = try await session.call { try await $0.setLike(templateId: detail.id, liked: want) }
            liked = result.liked
            likes = result.likes
            onLikesChanged(detail.id, result.likes)
        } catch {
            liked = prevLiked
            likes = prevLikes
        }
    }

    private func block(_ userID: String) async {
        do {
            _ = try await session.call { try await $0.setBlock(userId: userID, blocked: true) }
            onHidden()
        } catch {
            if isGone(error) { onHidden() } else { failure = CommunityFailure(error) }
        }
    }

    private func apply(_ loaded: TemplateDetail) {
        detail = loaded
        liked = loaded.liked
        likes = loaded.likes
        commentCount = loaded.comments ?? 0
    }

    private func load() async {
        loadFailed = false
        do {
            apply(try await session.call { try await $0.template(id: templateID) })
        } catch {
            if !(error is CancellationError) { loadFailed = true }
        }
    }

    private func start(_ detail: TemplateDetail, _ request: StartRequest) async throws -> String {
        let id = try await StartRoutineSheet.startTemplate(detail.id, request, session: session, routines: routines)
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

#Preview("템플릿 상세 · 데이터") {
    NavigationStack {
        TemplateDetailView(templateID: "t7", session: .shared,
                           routines: RoutineStore(loadRoutines: { [] }, loadRecommended: { [] }),
                           preloaded: SampleData.dataTemplateDetail)
    }
    .preferredColorScheme(.dark)
}
#endif
