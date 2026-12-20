import NextickKit
import SwiftUI

/// ㊳ 팔로잉. Unfollowing keeps the row so it can be undone; a row opens ⑬.
struct FollowingView: View {
    let session: SessionStore
    var onOpenProfile: (String) -> Void = { _ in }
    /// Preview/test seam: skips the network load.
    var preloaded: [FollowingUser]?

    @State private var users: [FollowingUser] = []
    @State private var unfollowed: Set<String> = []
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
            } else if users.isEmpty {
                Text("팔로우한 사용자가 없어요").foregroundStyle(Theme.secondaryText)
            } else {
                ScrollView {
                    LazyVStack(spacing: 10) {
                        ForEach(users) { row($0) }
                    }
                    .padding(.horizontal, 16)
                    .padding(.bottom, 24)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.background)
        .navigationTitle("팔로잉")
        .navigationBarTitleDisplayMode(.inline)
        .failureAlert($failure)
        .task {
            // Runs again when the view reappears (e.g. back from ⑬), so rows follow follow/unfollow done there.
            if let preloaded {
                if !loaded { users = preloaded; loaded = true }
            } else {
                await load()
            }
        }
    }

    private func row(_ user: FollowingUser) -> some View {
        let isFollowing = !unfollowed.contains(user.id)
        return HStack(spacing: 12) {
            Button { if !user.id.isEmpty { onOpenProfile(user.id) } } label: {
                HStack(spacing: 12) {
                    Avatar(nickname: user.nickname ?? "탈퇴한 사용자", color: user.color, size: 40)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(verbatim: user.nickname ?? "탈퇴한 사용자").font(.system(size: 16, weight: .bold))
                        Text("루틴 \(user.routines)개").font(.system(size: 13)).foregroundStyle(Theme.tertiaryText)
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            Button { Task { await toggle(user) } } label: {
                Text(isFollowing ? "팔로잉" : "팔로우")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(isFollowing ? Theme.link : Theme.secondaryText)
                    .padding(.horizontal, 6).padding(.vertical, 8)
            }
            .buttonStyle(.plain)
        }
        .padding(14)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 18))
    }

    private func load() async {
        loadFailed = false
        do {
            users = try await session.call { try await $0.following() }
            unfollowed = []
            loaded = true
        } catch {
            if !(error is CancellationError) { loadFailed = true }
        }
    }

    /// Optimistic with rollback; one request per row at a time.
    private func toggle(_ user: FollowingUser) async {
        guard inFlight.insert(user.id).inserted else { return }
        defer { inFlight.remove(user.id) }
        let wasFollowing = !unfollowed.contains(user.id)
        if wasFollowing { unfollowed.insert(user.id) } else { unfollowed.remove(user.id) }
        do {
            _ = try await session.call { try await $0.setFollow(userId: user.id, following: !wasFollowing) }
        } catch {
            if wasFollowing { unfollowed.remove(user.id) } else { unfollowed.insert(user.id) }
            failure = CommunityFailure(error)
        }
    }
}

#if DEBUG
#Preview("팔로잉") {
    NavigationStack { FollowingView(session: .shared, preloaded: SampleData.followingUsers) }
        .preferredColorScheme(.dark)
}
#endif
