import NextickKit
import SwiftUI

/// Screens the 내 정보 stack can push.
enum MyInfoRoute: Hashable {
    case myTemplates, myActions, following, blocked, notifications, privacy, sources, delete
    case connections, myConnectionCode, enterConnectionCode
    case connection(String)
    case profile(String)
    case template(String)
}

/// ㉞ 내 정보.
struct MyInfoView: View {
    let store: SessionStore
    let routines: RoutineStore
    /// Preview seam: fixed counts instead of the network load.
    var previewCounts: Counts?

    struct Counts: Equatable {
        var templates: Int?
        var blocked: Int?
    }

    @State private var path: [MyInfoRoute] = []
    @State private var counts = Counts()
    @State private var reloadToken = 0
    @State private var showsProfileEdit = false
    @State private var watchReady = false
    private let ads = AdsManager.shared

    var body: some View {
        NavigationStack(path: $path) {
            List {
                Section {
                    Button { showsProfileEdit = true } label: { header }
                        .buttonStyle(.plain)
                }
                Section {
                    row("내가 올린 루틴", detail: counts.templates.map(String.init)) { path.append(.myTemplates) }
                    row("받은 조치") { path.append(.myActions) }
                    row("연결") { path.append(.connections) }
                    row("팔로잉", detail: store.me?.following.map(String.init)) { path.append(.following) }
                    row("차단한 사용자", detail: counts.blocked.map(String.init)) { path.append(.blocked) }
                    row("알림 설정") { path.append(.notifications) }
                    LabeledContent("Watch 연결 상태", value: watchReady ? String(localized: "연결됨") : String(localized: "연결 안 됨"))
                    row("약관 · 개인정보") { path.append(.privacy) }
                    row("자료 출처 · 문의하기") { path.append(.sources) }
                    if ads.showsPrivacyOptions {
                        Button("광고 설정") { Task { await ads.presentPrivacyOptions() } }
                    }
                }
                Section {
                    Button("로그아웃") { Task { await store.logout() } }
                    Button("회원 탈퇴", role: .destructive) { path.append(.delete) }
                }
            }
            .navigationTitle("내 정보")
            .navigationDestination(for: MyInfoRoute.self) { destination($0) }
            .sheet(isPresented: $showsProfileEdit) { ProfileEditView(store: store) }
            .onAppear {
                watchReady = WatchBridge.shared.isWatchReady
                reloadToken += 1
            }
            .task(id: reloadToken) { await reload() }
        }
        .onChange(of: routines.opensMyTemplates, initial: true) { _, opens in
            guard opens else { return }
            path = [.myTemplates]
            routines.opensMyTemplates = false
        }
        .onChange(of: routines.opensMyActions, initial: true) { _, opens in
            guard opens else { return }
            path = [.myActions]
            routines.opensMyActions = false
        }
        .onChange(of: routines.openConnectionID, initial: true) { _, id in
            guard let id else { return }
            path = [.connections, .connection(id)]
            routines.openConnectionID = nil
        }
    }

    private var header: some View {
        HStack(spacing: 14) {
            Avatar(nickname: store.me?.nickname ?? "?", color: store.me?.color ?? 0, size: 48)
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: store.me?.nickname ?? "-").font(.system(size: 17, weight: .bold))
                Text("팔로워 \(store.me?.followers ?? 0) · 팔로잉 \(store.me?.following ?? 0)")
                    .font(.system(size: 13)).foregroundStyle(Theme.secondaryText)
            }
            Spacer(minLength: 0)
            Image(systemName: "chevron.right").font(.footnote).foregroundStyle(Theme.tertiaryText)
        }
        .contentShape(Rectangle())
    }

    private func row(_ title: LocalizedStringKey, detail: String? = nil, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack {
                Text(title)
                Spacer()
                if let detail { Text(verbatim: detail).foregroundStyle(Theme.secondaryText) }
                Image(systemName: "chevron.right").font(.footnote).foregroundStyle(Theme.tertiaryText)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder
    private func destination(_ route: MyInfoRoute) -> some View {
        switch route {
        case .myTemplates:
            MyTemplatesView(session: store, routines: routines)
        case .myActions:
            MyActionsView(session: store)
        case .following:
            FollowingView(session: store, onOpenProfile: { if !$0.isEmpty { path.append(.profile($0)) } })
        case .blocked:
            BlockedUsersView(session: store)
        case .notifications:
            NotificationSettingsView(store: store)
        case .privacy:
            PrivacyView(store: store)
        case .sources:
            SourcesView()
        case .connections:
            ConnectionsView(session: store,
                            onOpen: { path.append(.connection($0)) },
                            onShowMyCode: { path.append(.myConnectionCode) },
                            onEnterCode: { path.append(.enterConnectionCode) })
        case .myConnectionCode:
            MyConnectionCodeView(session: store)
        case .enterConnectionCode:
            EnterConnectionCodeView(session: store) { path = [.connections, .connection($0)] }
        case .connection(let id):
            ConnectionDetailView(connectionID: id, session: store)
        case .delete:
            DeleteAccountView(store: store) { path.removeAll() }
        case .profile(let id):
            ProfileView(userID: id, session: store,
                        onOpenTemplate: { path.append(.template($0)) },
                        onHidden: { path = [] })
        case .template(let id):
            TemplateDetailView(templateID: id, session: store, routines: routines,
                               onStarted: { path = [] },
                               onHidden: { path = [] },
                               onOpenProfile: { if !$0.isEmpty { path.append(.profile($0)) } })
        }
    }

    /// Followers and following come with `me`; the other two counts have their own lists.
    private func reload() async {
        if let previewCounts { counts = previewCounts; return }
        await store.refreshMe()
        if let templates = try? await store.call({ try await $0.myTemplates() }) { counts.templates = templates.count }
        if let blocked = try? await store.call({ try await $0.blocks() }) { counts.blocked = blocked.count }
    }
}

#if DEBUG
#Preview("내 정보") {
    MyInfoView(store: .shared, routines: RoutineStore(loadRoutines: { [] }, loadRecommended: { [] }),
               previewCounts: .init(templates: 12, blocked: 1))
        .preferredColorScheme(.dark)
}
#endif
