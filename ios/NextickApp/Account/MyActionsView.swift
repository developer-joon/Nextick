import NextickKit
import SwiftUI

/// 받은 조치: every moderation action on me (routine and comment hides, suspensions). A row opens 사유 보기.
struct MyActionsView: View {
    let session: SessionStore
    /// Preview seam: skips the network load.
    var preloaded: [ModerationAction]?

    @State private var actions: [ModerationAction] = []
    @State private var loaded = false
    @State private var loadFailed = false
    @State private var selected: ModerationAction?

    var body: some View {
        Group {
            if loadFailed {
                LoadFailedView(isOffline: false) { Task { await load() } }
            } else if !loaded {
                ProgressView()
            } else if actions.isEmpty {
                Text("받은 조치가 없어요").foregroundStyle(Theme.secondaryText)
            } else {
                ScrollView {
                    LazyVStack(spacing: 10) {
                        ForEach(actions) { row($0) }
                    }
                    .padding(.horizontal, 16)
                    .padding(.bottom, 24)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.background)
        .navigationTitle("받은 조치")
        .navigationBarTitleDisplayMode(.inline)
        .navigationDestination(item: $selected) { ActionReasonView(session: session, action: $0) }
        // Back from 사유 보기: an appeal may have been sent there.
        .onChange(of: selected) { _, now in if now == nil, preloaded == nil { Task { await load() } } }
        .task {
            guard !loaded else { return }
            if let preloaded { actions = preloaded; loaded = true } else { await load() }
        }
    }

    private func row(_ action: ModerationAction) -> some View {
        Button { selected = action } label: {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: action.targetName ?? "-").font(.system(size: 16, weight: .bold)).lineLimit(1)
                    Text(verbatim: "\(Self.kind(action)) · \(BlockedUsersView.dateText(action.createdAt))")
                        .font(.system(size: 13)).foregroundStyle(Theme.tertiaryText).lineLimit(1)
                }
                Spacer(minLength: 0)
                if let resolution = action.resolution {
                    Group {
                        if resolution == "reverted" { Text("복구됐어요") } else { Text("유지됐어요") }
                    }
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(resolution == "reverted" ? Theme.done : Theme.secondaryText)
                }
                Image(systemName: "chevron.right").font(.footnote).foregroundStyle(Theme.tertiaryText)
            }
            .padding(14)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 18))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    static func kind(_ action: ModerationAction) -> String {
        switch action.targetType {
        case "comment": String(localized: "댓글 숨김")
        case "user": String(localized: "계정 이용 제한")
        default: String(localized: "루틴 숨김")
        }
    }

    private func load() async {
        loadFailed = false
        do {
            actions = try await session.call { try await $0.myActions() }
            loaded = true
        } catch {
            if !(error is CancellationError) && !loaded { loadFailed = true }
        }
    }
}

#if DEBUG
#Preview("받은 조치") {
    NavigationStack {
        MyActionsView(session: .shared, preloaded: [SampleData.moderationAction(resolution: "upheld")])
    }
    .preferredColorScheme(.dark)
}

#Preview("받은 조치 · 없음") {
    NavigationStack { MyActionsView(session: .shared, preloaded: []) }
        .preferredColorScheme(.dark)
}
#endif
