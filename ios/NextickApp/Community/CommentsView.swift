import NextickKit
import SwiftUI

/// ⑪ 댓글, with ⑫ (••• sheet) and ㉘ (report) hanging off each row.
struct CommentsView: View {
    let templateID: String
    let session: SessionStore
    /// Comment count shown by ⑦; the title follows posts, deletes and hides from here.
    let initialCount: Int
    /// Opens ⑬ for a user id. Task 9 wires this up.
    var onOpenProfile: (String) -> Void = { _ in }
    /// A user was blocked or reported here, so the hub's list is stale.
    var onUserHidden: (String) -> Void = { _ in }
    /// The live comment count, after a post, delete, report or block.
    var onCountChanged: (Int) -> Void = { _ in }
    /// Preview/test seams: skip the network load; open the ••• sheet at start.
    var preloaded: CommentPage?
    var initialMenu: Comment?

    @State private var comments: [Comment] = []
    @State private var count = 0
    @State private var nextCursor: String?
    @State private var loaded = false
    @State private var loadFailed = false
    @State private var loadingMore = false
    @State private var draft = ""
    @State private var posting = false
    @State private var bannedNote = false
    @State private var failure: CommunityFailure?
    @State private var menuComment: Comment?
    @State private var reportComment: Comment?
    @State private var blockComment: Comment?
    @State private var showsMenu = false
    @State private var showsBlock = false

    private let limit = 300

    var body: some View {
        Group {
            if !loaded && !loadFailed {
                ProgressView()
            } else if loadFailed {
                LoadFailedView(isOffline: false) { Task { await load() } }
            } else if comments.isEmpty {
                Text("아직 댓글이 없어요").foregroundStyle(Theme.secondaryText)
            } else {
                list
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.background)
        .navigationTitle("댓글 \(count)")
        .navigationBarTitleDisplayMode(.inline)
        .safeAreaInset(edge: .bottom, spacing: 0) { inputBar }
        .confirmationDialog("", isPresented: $showsMenu, titleVisibility: .hidden, presenting: menuComment) { comment in
            if comment.mine {
                Button("삭제", role: .destructive) { Task { await delete(comment) } }
            } else {
                Button("🚩 댓글 신고") { afterDialog { reportComment = comment } }
                Button("🚫 이 사용자 차단", role: .destructive) { afterDialog { blockComment = comment; showsBlock = true } }
            }
            Button("취소", role: .cancel) {}
        }
        .sheet(item: $reportComment) { comment in
            ReportSheet(target: ReportTarget(type: .comment, id: comment.id), session: session) {
                remove(commentsWhere: { $0.id == comment.id })
            }
        }
        .blockConfirmation(name: blockComment?.nickname, isPresented: $showsBlock) {
            if let comment = blockComment { Task { await block(comment) } }
        }
        .failureAlert($failure)
        .task {
            guard !loaded else { return }
            if let preloaded {
                apply(preloaded)
                menuComment = initialMenu
                showsMenu = initialMenu != nil
            } else {
                await load()
            }
        }
    }

    private var list: some View {
        ScrollView {
            LazyVStack(spacing: 0) {
                ForEach(comments) { comment in
                    row(comment)
                        .task { if comment.id == comments.last?.id { await loadMore() } }
                    Divider().overlay(Theme.divider)
                }
            }
            .padding(.horizontal, 16)
        }
        .scrollDismissesKeyboard(.interactively)
    }

    private func row(_ comment: Comment) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Button { onOpenProfile(comment.userId) } label: {
                Avatar(nickname: comment.nickname ?? "탈퇴한 사용자", color: comment.color, size: 32)
            }
            .buttonStyle(.plain)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Button { onOpenProfile(comment.userId) } label: {
                        Text(verbatim: comment.nickname ?? "탈퇴한 사용자").font(.system(size: 14, weight: .semibold))
                    }
                    .buttonStyle(.plain)
                    Text(verbatim: RelativeTime.format(comment.createdAt, now: Date()))
                        .font(.system(size: 12)).foregroundStyle(Theme.tertiaryText)
                }
                Text(verbatim: comment.body).font(.system(size: 15))
            }
            Spacer(minLength: 0)
            Button { menuComment = comment; showsMenu = true } label: {
                Text(verbatim: "•••").font(.system(size: 14)).foregroundStyle(Theme.tertiaryText)
                    .frame(width: 36, height: 28)
            }
            .accessibilityLabel("더보기")
        }
        .padding(.vertical, 12)
    }

    private var inputBar: some View {
        VStack(alignment: .leading, spacing: 6) {
            if bannedNote {
                Text("부적절한 표현이 있어요. 고쳐서 다시 저장해 주세요.")
                    .font(.system(size: 12)).foregroundStyle(Theme.destructive)
            }
            HStack(spacing: 10) {
                TextField("댓글을 남겨 주세요", text: $draft, axis: .vertical)
                    .lineLimit(1...4)
                    .limit($draft, limit)
                    .padding(.horizontal, 14).padding(.vertical, 10)
                    .background(Theme.surface, in: RoundedRectangle(cornerRadius: 18))
                Button("등록") { Task { await post() } }
                    .fontWeight(.semibold).foregroundStyle(Theme.link)
                    .disabled(trimmedDraft.isEmpty || posting)
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 10)
        .background(Theme.background)
    }

    private var trimmedDraft: String { draft.trimmingCharacters(in: .whitespacesAndNewlines) }

    // MARK: - Loading

    private func apply(_ page: CommentPage) {
        comments = page.comments
        nextCursor = page.nextCursor
        loaded = true
        setCount(nextCursor == nil ? comments.count : initialCount)
    }

    private func load() async {
        loadFailed = false
        do {
            apply(try await session.call { try await $0.comments(templateId: templateID) })
        } catch {
            if !(error is CancellationError) { loadFailed = true }
        }
    }

    private func loadMore() async {
        guard let cursor = nextCursor, !loadingMore else { return }
        loadingMore = true
        defer { loadingMore = false }
        guard let page = try? await session.call({ try await $0.comments(templateId: templateID, cursor: cursor) }) else { return }
        let known = Set(comments.map(\.id))
        comments += page.comments.filter { !known.contains($0.id) }
        nextCursor = page.nextCursor
        if nextCursor == nil { setCount(comments.count) }
    }

    private func setCount(_ new: Int) {
        guard new != count else { return }
        count = new
        onCountChanged(new)
    }

    /// Lets the confirmation dialog finish dismissing, or the next alert/sheet is dropped.
    private func afterDialog(_ action: @escaping () -> Void) {
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(400))
            action()
        }
    }

    // MARK: - Actions

    private func post() async {
        let body = trimmedDraft
        guard !body.isEmpty, !posting else { return }
        posting = true
        bannedNote = false
        defer { posting = false }
        do {
            let id = try await session.call { try await $0.postComment(templateId: templateID, body: body) }
            let me = session.me
            comments.insert(Comment(id: id, userId: me?.id ?? "", nickname: me?.nickname, color: me?.color ?? 0,
                                    body: body, createdAt: Date(), mine: true), at: 0)
            setCount(count + 1)
            if trimmedDraft == body { draft = "" }
        } catch {
            let kind = CommunityFailure(error)
            if kind == .bannedWord { bannedNote = true } else { failure = kind }
        }
    }

    private func delete(_ comment: Comment) async {
        do {
            try await session.call { try await $0.deleteComment(id: comment.id) }
            remove(commentsWhere: { $0.id == comment.id })
        } catch {
            if isGone(error) { remove(commentsWhere: { $0.id == comment.id }) } else { failure = CommunityFailure(error) }
        }
    }

    private func block(_ comment: Comment) async {
        do {
            _ = try await session.call { try await $0.setBlock(userId: comment.userId, blocked: true) }
        } catch {
            if !isGone(error) { failure = CommunityFailure(error); return }
        }
        remove(commentsWhere: { $0.userId == comment.userId })
        onUserHidden(comment.userId)
    }

    private func remove(commentsWhere match: (Comment) -> Bool) {
        let before = comments.count
        comments.removeAll(where: match)
        setCount(max(0, count - (before - comments.count)))
    }
}

#if DEBUG
#Preview("댓글 있음") {
    NavigationStack {
        CommentsView(templateID: "t2", session: .shared, initialCount: 3, preloaded: SampleData.commentPage)
    }
    .preferredColorScheme(.dark)
}

#Preview("댓글 없음") {
    NavigationStack {
        CommentsView(templateID: "t2", session: .shared, initialCount: 0,
                     preloaded: CommentPage(comments: [], nextCursor: nil))
    }
    .preferredColorScheme(.dark)
}

#Preview("내 댓글 메뉴") {
    NavigationStack {
        CommentsView(templateID: "t2", session: .shared, initialCount: 3, preloaded: SampleData.commentPage,
                     initialMenu: SampleData.commentPage.comments.first { $0.mine })
    }
    .preferredColorScheme(.dark)
}
#endif
