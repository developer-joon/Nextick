import NextickKit
import SwiftUI

/// ⑬ 작성자 프로필.
struct ProfileView: View {
    let userID: String
    let session: SessionStore
    /// Opens ⑦ for a routine card.
    var onOpenTemplate: (String) -> Void = { _ in }
    /// The user was reported or blocked: the hub should pop back and reload.
    var onHidden: () -> Void = {}
    /// Preview/test seams: skip the network load; stand in for `session.me?.id`.
    var preloaded: Profile?
    var myID: String?

    @State private var profile: Profile?
    @State private var following = false
    @State private var followers = 0
    @State private var followInFlight = false
    @State private var loadFailed = false
    @State private var notFound = false
    @State private var showsReport = false
    @State private var showsBlock = false
    @State private var failure: CommunityFailure?

    private var isMine: Bool { userID == (myID ?? session.me?.id) }

    var body: some View {
        Group {
            if let profile {
                content(profile)
            } else if notFound {
                Text("찾을 수 없는 사용자예요").foregroundStyle(Theme.secondaryText)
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
            if profile != nil, !isMine {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        Button("🚩 사용자 신고") { showsReport = true }
                        Button("🚫 이 사용자 차단", role: .destructive) { showsBlock = true }
                    } label: {
                        Image(systemName: "ellipsis").foregroundStyle(Theme.secondaryText)
                    }
                    .accessibilityLabel("더보기")
                }
            }
        }
        .sheet(isPresented: $showsReport) {
            ReportSheet(target: ReportTarget(type: .user, id: userID), session: session, onSent: onHidden)
        }
        .blockConfirmation(name: profile?.nickname, isPresented: $showsBlock) {
            Task { await block() }
        }
        .failureAlert($failure)
        .task {
            guard profile == nil else { return }
            if let preloaded { apply(preloaded) } else { await load() }
        }
    }

    private func content(_ profile: Profile) -> some View {
        ScrollView {
            VStack(spacing: 12) {
                VStack(spacing: 6) {
                    Avatar(nickname: profile.nickname ?? "탈퇴한 사용자", color: profile.color, size: 64)
                    Text(verbatim: profile.nickname ?? "탈퇴한 사용자")
                        .font(.system(size: 16, weight: .heavy)).padding(.top, 2)
                    if !profile.bio.isEmpty {
                        Text(verbatim: profile.bio).font(.system(size: 12)).foregroundStyle(Theme.tertiaryText)
                    }
                }
                HStack(spacing: 0) {
                    stat(profile.routines, "루틴")
                    stat(followers, "팔로워")
                    stat(profile.downloads, "다운로드")
                }
                .padding(.vertical, 6)
                if !isMine { followButton }
                ForEach(profile.templates) { template in
                    Button { onOpenTemplate(template.id) } label: { HubCard(template: template, likes: template.likes) }
                        .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
    }

    private func stat(_ value: Int, _ label: LocalizedStringKey) -> some View {
        VStack(spacing: 2) {
            Text(verbatim: RoutineFormat.compactCount(value)).font(.system(size: 17, weight: .heavy))
            Text(label).font(.system(size: 11)).foregroundStyle(Theme.tertiaryText)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
    }

    private var followButton: some View {
        Button { Task { await toggleFollow() } } label: {
            Text(following ? "팔로잉" : "팔로우")
                .font(.system(size: 15, weight: .bold))
                .frame(maxWidth: .infinity)
                .padding(.vertical, 12)
                .foregroundStyle(following ? Theme.secondaryText : .white)
                .background(following ? Theme.surface : Theme.accent, in: RoundedRectangle(cornerRadius: 14))
        }
        .buttonStyle(.plain)
    }

    private func apply(_ loaded: Profile) {
        profile = loaded
        following = loaded.following
        followers = loaded.followers
    }

    private func load() async {
        loadFailed = false
        do {
            apply(try await session.call { try await $0.profile(userId: userID) })
        } catch {
            if isGone(error) { notFound = true } else if !(error is CancellationError) { loadFailed = true }
        }
    }

    /// Optimistic: flips now, reverts if the request fails, otherwise takes the server's count.
    private func toggleFollow() async {
        guard !followInFlight else { return }
        followInFlight = true
        defer { followInFlight = false }
        let (prevFollowing, prevFollowers) = (following, followers)
        following.toggle()
        followers = max(0, followers + (following ? 1 : -1))
        let want = following
        do {
            let result = try await session.call { try await $0.setFollow(userId: userID, following: want) }
            following = result.following
            followers = result.followers
        } catch {
            following = prevFollowing
            followers = prevFollowers
            failure = CommunityFailure(error)
        }
    }

    private func block() async {
        do {
            _ = try await session.call { try await $0.setBlock(userId: userID, blocked: true) }
            onHidden()
        } catch {
            if isGone(error) { onHidden() } else { failure = CommunityFailure(error) }
        }
    }
}

#if DEBUG
#Preview("프로필 · 다른 사용자") {
    NavigationStack {
        ProfileView(userID: "u1", session: .shared, preloaded: SampleData.profile, myID: "me")
    }
    .preferredColorScheme(.dark)
}

#Preview("프로필 · 내 프로필") {
    NavigationStack {
        ProfileView(userID: "u1", session: .shared, preloaded: SampleData.profile, myID: "u1")
    }
    .preferredColorScheme(.dark)
}
#endif
