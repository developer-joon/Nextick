import NextickKit
import SwiftUI

/// ㊲ 내가 올린 루틴. `•••` edits, switches public/private or deletes; a hidden row only shows the reason.
struct MyTemplatesView: View {
    let session: SessionStore
    let routines: RoutineStore
    /// Preview seam: skips the network load.
    var preloaded: [MyTemplate]?
    /// Preview seam: shows the load-failed state.
    var previewFailed = false

    @State private var templates: [MyTemplate] = []
    @State private var loaded = false
    @State private var loadFailed = false
    @State private var inFlight: Set<String> = []
    @State private var failure: CommunityFailure?
    @State private var showsCreate = false
    @State private var editing: EditTarget?
    @State private var deleting: MyTemplate?
    @State private var reason: ModerationAction?

    private struct EditTarget: Identifiable {
        let detail: TemplateDetail
        /// From the ㊲ row, for when the detail does not carry `published`.
        let published: Bool
        var id: String { detail.id }
    }

    var body: some View {
        Group {
            if loadFailed {
                LoadFailedView(isOffline: false) { Task { await load() } }
            } else if !loaded {
                ProgressView()
            } else if templates.isEmpty {
                Text("아직 올린 루틴이 없어요").foregroundStyle(Theme.secondaryText)
            } else {
                ScrollView {
                    LazyVStack(spacing: 10) {
                        ForEach(templates) { row($0) }
                    }
                    .padding(.horizontal, 16)
                    .padding(.bottom, 24)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.background)
        .navigationTitle("내가 올린 루틴")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button { showsCreate = true } label: { Image(systemName: "plus") }
                    .accessibilityLabel("루틴 만들기")
            }
        }
        .navigationDestination(item: $reason) { ActionReasonView(session: session, action: $0) }
        .fullScreenCover(isPresented: $showsCreate, onDismiss: { Task { await load() } }) {
            CreateFlowView(session: session, routines: routines)
        }
        .fullScreenCover(item: $editing, onDismiss: { Task { await load() } }) { target in
            CreateFlowView(session: session, routines: routines,
                           store: CreateStore(session: session, editing: target.detail, published: target.published))
        }
        .alert("루틴을 삭제할까요?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
               presenting: deleting) { template in
            Button("삭제", role: .destructive) { Task { await delete(template) } }
            Button("취소", role: .cancel) {}
        } message: { _ in
            Text("이미 시작한 사람의 루틴은 계속 진행돼요.")
        }
        .failureAlert($failure)
        .task {
            guard !loaded, !loadFailed else { return }
            if previewFailed { loadFailed = true } else if let preloaded { templates = preloaded; loaded = true } else { await load() }
        }
    }

    private func row(_ template: MyTemplate) -> some View {
        HStack(spacing: 12) {
            Text(verbatim: template.summary.emoji)
                .font(.system(size: 24))
                .frame(width: 48, height: 48)
                .background(Theme.cardGradient(for: template.id), in: RoundedRectangle(cornerRadius: 14))
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: template.summary.name).font(.system(size: 16, weight: .bold)).lineLimit(1)
                Text(Self.status(template)).font(.system(size: 13)).foregroundStyle(Self.statusColor(template)).lineLimit(1)
            }
            Spacer(minLength: 0)
            menu(template)
        }
        .padding(14)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 18))
        .contentShape(Rectangle())
        .onTapGesture { if template.hidden { Task { await openReason(template) } } }
    }

    private func menu(_ template: MyTemplate) -> some View {
        Menu {
            if template.hidden {
                Button("사유 보기") { Task { await openReason(template) } }
            } else {
                Button("수정") { Task { await edit(template) } }
                if template.published {
                    Button("비공개로 전환") { Task { await setPublished(template, false) } }
                } else {
                    Button("공개로 전환") { Task { await setPublished(template, true) } }
                }
                Button("삭제", role: .destructive) { deleting = template }
            }
        } label: {
            Image(systemName: "ellipsis").foregroundStyle(Theme.secondaryText)
                .frame(width: 32, height: 32).contentShape(Rectangle())
        }
        .disabled(inFlight.contains(template.id))
        .accessibilityLabel("더보기")
    }

    static func status(_ template: MyTemplate) -> LocalizedStringKey {
        if template.hidden { return "운영 정책으로 숨김 · 사유 보기" }
        if !template.published { return "비공개 · 내 루틴에만 있음" }
        let s = template.summary
        return "공개 · ⬇ \(RoutineFormat.compactCount(s.downloads)) · ♥ \(RoutineFormat.compactCount(s.likes)) · 댓글 \(RoutineFormat.compactCount(template.comments))"
    }

    private static func statusColor(_ template: MyTemplate) -> Color {
        if template.hidden { return Theme.destructive }
        return template.published ? Theme.tertiaryText : Theme.warning
    }

    private func load() async {
        loadFailed = false
        do {
            templates = try await session.call { try await $0.myTemplates() }
            loaded = true
        } catch {
            if !(error is CancellationError) { loadFailed = true }
        }
    }

    /// Runs one action per row at a time.
    private func busy(_ template: MyTemplate, _ body: () async -> Void) async {
        guard inFlight.insert(template.id).inserted else { return }
        await body()
        inFlight.remove(template.id)
    }

    /// 409 `hidden`: moderation got there first, so the list is reloaded to show it.
    private static func isHidden(_ error: Error) -> Bool {
        if case APIError.http(409, _, _) = error { return true }
        return false
    }

    private func edit(_ template: MyTemplate) async {
        await busy(template) {
            do {
                let detail = try await session.call { try await $0.template(id: template.id, edit: true) }
                editing = EditTarget(detail: detail, published: template.published)
            } catch {
                if isGone(error) { await load() } else { failure = .other }
            }
        }
    }

    private func setPublished(_ template: MyTemplate, _ published: Bool) async {
        await busy(template) {
            do {
                let now = try await session.call { try await $0.setPublished(templateId: template.id, published: published) }
                if let i = templates.firstIndex(where: { $0.id == template.id }) {
                    templates[i] = MyTemplate(summary: template.summary, published: now, hidden: template.hidden,
                                              actionId: template.actionId, comments: template.comments)
                }
            } catch {
                if Self.isHidden(error) || isGone(error) { await load() } else { failure = CommunityFailure(error) }
            }
        }
    }

    private func delete(_ template: MyTemplate) async {
        await busy(template) {
            do {
                try await session.call { try await $0.deleteTemplate(id: template.id) }
                templates.removeAll { $0.id == template.id }
            } catch {
                if isGone(error) {
                    templates.removeAll { $0.id == template.id }
                } else if Self.isHidden(error) {
                    await load()
                } else {
                    failure = .other
                }
            }
        }
    }

    /// The row carries the action id; the action itself comes from `myActions()`.
    /// With no action on record (none, or purged) there is nothing to retry, so the fixed hidden message is shown.
    private func openReason(_ template: MyTemplate) async {
        guard let actionId = template.actionId else { failure = .hidden; return }
        await busy(template) {
            do {
                let actions = try await session.call { try await $0.myActions() }
                if let action = actions.first(where: { $0.id == actionId }) { reason = action } else { failure = .hidden }
            } catch {
                failure = .other
            }
        }
    }
}

#if DEBUG
#Preview("㊲ 목록") {
    NavigationStack { MyTemplatesView(session: .shared, routines: RoutineStore(loadRoutines: { [] }, loadRecommended: { [] }), preloaded: SampleData.myTemplates) }
        .preferredColorScheme(.dark)
}

#Preview("㊲ 비어 있음") {
    NavigationStack { MyTemplatesView(session: .shared, routines: RoutineStore(loadRoutines: { [] }, loadRecommended: { [] }), preloaded: []) }
        .preferredColorScheme(.dark)
}

#Preview("㊲ 불러오기 실패") {
    NavigationStack { MyTemplatesView(session: .shared, routines: RoutineStore(loadRoutines: { [] }, loadRecommended: { [] }), previewFailed: true) }
        .preferredColorScheme(.dark)
}
#endif
