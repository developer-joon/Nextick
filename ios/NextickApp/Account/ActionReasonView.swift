import NextickKit
import SwiftUI

/// 사유 보기: why moderation acted, when, and the one appeal allowed per action.
struct ActionReasonView: View {
    let session: SessionStore
    @State private var action: ModerationAction
    @State private var showsAppeal = false

    init(session: SessionStore, action: ModerationAction) {
        self.session = session
        _action = State(initialValue: action)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                Text("조치 사유").font(.system(size: 13)).foregroundStyle(Theme.secondaryText)
                    .padding(.horizontal, 4).padding(.bottom, 8)
                VStack(alignment: .leading, spacing: 6) {
                    if let name = action.targetName {
                        Text(verbatim: name).font(.system(size: 16, weight: .bold))
                    }
                    Text(verbatim: action.reason ?? "-").font(.system(size: 15))
                    Text(verbatim: BlockedUsersView.dateText(action.createdAt))
                        .font(.system(size: 13)).foregroundStyle(Theme.tertiaryText)
                }
                .padding(16)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.surface, in: RoundedRectangle(cornerRadius: 18))
                state.padding(.top, 20)
            }
            .padding(16)
        }
        .background(Theme.background)
        .navigationTitle("사유 보기")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $showsAppeal) {
            AppealSheet(session: session, action: action) { action = $0 }
                .preferredColorScheme(.dark)
        }
    }

    @ViewBuilder private var state: some View {
        if let resolution = action.resolution {
            Group {
                if resolution == "reverted" { Text("복구됐어요") } else { Text("유지됐어요") }
            }
            .font(.system(size: 15, weight: .semibold))
            .foregroundStyle(resolution == "reverted" ? Theme.done : Theme.secondaryText)
        } else if action.appeal != nil {
            Text("이의 제기를 보냈어요. 검토 후 알려 드려요.")
                .font(.system(size: 14)).foregroundStyle(Theme.secondaryText)
        } else {
            Button { showsAppeal = true } label: {
                Text("이의 제기")
                    .font(.system(size: 17, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity, minHeight: 50)
                    .background(Theme.secondaryButton, in: RoundedRectangle(cornerRadius: 14))
            }
            .buttonStyle(.plain)
        }
    }
}

/// 이의 제기: 1~1000자. Passes the updated action back once the server has it.
private struct AppealSheet: View {
    let session: SessionStore
    let action: ModerationAction
    let onSent: (ModerationAction) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var sending = false
    @State private var failure: CommunityFailure?

    private let limit = 1000

    var body: some View {
        NavigationStack {
            TextEditor(text: $text)
                .scrollContentBackground(.hidden)
                .limit($text, limit)
                .padding(8)
                .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14))
                .overlay(alignment: .topLeading) {
                    if text.isEmpty {
                        Text("내용을 적어 주세요").foregroundStyle(Theme.tertiaryText)
                            .padding(.horizontal, 13).padding(.top, 16).allowsHitTesting(false)
                    }
                }
                .padding(16)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Theme.background)
                .navigationTitle("이의 제기")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("취소") { dismiss() } }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("보내기") { Task { await send() } }
                            .disabled(CreateStore.trimmed(text).isEmpty || sending)
                    }
                }
                .failureAlert($failure)
        }
        .interactiveDismissDisabled(sending)
    }

    /// A 409 (`already_appealed` / `already_resolved`) means the stored action is newer than ours, so it is refetched.
    private func send() async {
        guard !sending else { return }
        sending = true
        defer { sending = false }
        let appeal = CreateStore.trimmed(text)
        do {
            try await session.call { try await $0.appeal(actionId: action.id, text: appeal) }
            let a = action
            onSent(ModerationAction(id: a.id, targetType: a.targetType, targetId: a.targetId, targetName: a.targetName,
                                    action: a.action, reason: a.reason, createdAt: a.createdAt,
                                    appeal: appeal, appealedAt: Date(), resolution: a.resolution))
        } catch {
            guard case APIError.http(409, _, _) = error else { failure = CommunityFailure(error); return }
            if let fresh = try? await session.call({ try await $0.myActions() }).first(where: { $0.id == action.id }) {
                onSent(fresh)
            }
        }
        dismiss()
    }
}

#if DEBUG
#Preview("사유 보기 · 이의 제기 전") {
    NavigationStack { ActionReasonView(session: .shared, action: SampleData.moderationAction()) }
        .preferredColorScheme(.dark)
}

#Preview("사유 보기 · 이의 제기 보냄") {
    NavigationStack { ActionReasonView(session: .shared, action: SampleData.moderationAction(appealed: true)) }
        .preferredColorScheme(.dark)
}

#Preview("사유 보기 · 처리됨") {
    NavigationStack { ActionReasonView(session: .shared, action: SampleData.moderationAction(resolution: "reverted")) }
        .preferredColorScheme(.dark)
}
#endif
