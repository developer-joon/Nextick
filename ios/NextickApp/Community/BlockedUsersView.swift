import NextickKit
import SwiftUI

/// ㊴ 차단한 사용자. Unblocking removes the row.
struct BlockedUsersView: View {
    let session: SessionStore
    /// Preview/test seam: skips the network load.
    var preloaded: [BlockedUser]?

    @State private var users: [BlockedUser] = []
    @State private var inFlight: Set<String> = []
    @State private var loaded = false
    @State private var loadFailed = false
    @State private var failure: CommunityFailure?

    var body: some View {
        Group {
            if loadFailed {
                LoadFailedView(isOffline: false) { Task { await load() } }
            } else if !loaded {
                ProgressView()
            } else {
                ScrollView {
                    LazyVStack(spacing: 10) {
                        ForEach(users) { row($0) }
                        Text("차단한 사용자의 루틴과 댓글은 보이지 않아요. 이미 시작한 내 루틴은 계속 진행돼요.")
                            .font(.system(size: 12)).foregroundStyle(Theme.tertiaryText)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.top, 4)
                    }
                    .padding(.horizontal, 16)
                    .padding(.bottom, 24)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.background)
        .navigationTitle("차단한 사용자")
        .navigationBarTitleDisplayMode(.inline)
        .failureAlert($failure)
        .task {
            guard !loaded else { return }
            if let preloaded { users = preloaded; loaded = true } else { await load() }
        }
    }

    private func row(_ user: BlockedUser) -> some View {
        HStack(spacing: 12) {
            Avatar(nickname: user.nickname ?? "탈퇴한 사용자", color: user.color, size: 40)
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: user.nickname ?? "탈퇴한 사용자").font(.system(size: 16, weight: .bold))
                Text(verbatim: "\(Self.dateText(user.blockedAt)) 차단").font(.system(size: 13)).foregroundStyle(Theme.tertiaryText)
            }
            Spacer(minLength: 0)
            Button { Task { await unblock(user) } } label: {
                Text("해제").font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.destructive)
                    .padding(.horizontal, 6).padding(.vertical, 8)
            }
            .buttonStyle(.plain)
        }
        .padding(14)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 18))
    }

    /// YYYY.MM.DD in Seoul time, like the rest of the community dates.
    static func dateText(_ date: Date) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Seoul")!
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d.%02d.%02d", parts.year!, parts.month!, parts.day!)
    }

    private func load() async {
        loadFailed = false
        do {
            users = try await session.call { try await $0.blocks() }
            loaded = true
        } catch {
            if !(error is CancellationError) { loadFailed = true }
        }
    }

    private func unblock(_ user: BlockedUser) async {
        guard inFlight.insert(user.id).inserted else { return }
        defer { inFlight.remove(user.id) }
        do {
            _ = try await session.call { try await $0.setBlock(userId: user.id, blocked: false) }
            users.removeAll { $0.id == user.id }
        } catch {
            if isGone(error) { users.removeAll { $0.id == user.id } } else { failure = CommunityFailure(error) }
        }
    }
}

#if DEBUG
#Preview("차단 목록") {
    NavigationStack { BlockedUsersView(session: .shared, preloaded: SampleData.blockedUsers) }
        .preferredColorScheme(.dark)
}
#endif
