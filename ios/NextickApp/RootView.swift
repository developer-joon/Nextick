import SwiftUI

struct RootView: View {
    let store: SessionStore
    @Bindable var routines: RoutineStore

    var body: some View {
        if store.isSignedIn {
            TabView(selection: $routines.selectedTab) {
                HomeView(store: routines, session: store)
                    .tabItem { Label("내 루틴", systemImage: "smallcircle.filled.circle") }
                    .tag(AppTab.home)
                HubView(session: store, routines: routines)
                    .tabItem { Label("루틴 허브", systemImage: "house") }
                    .tag(AppTab.hub)
                HistoryView(session: store, routines: routines)
                    .tabItem { Label("히스토리", systemImage: "clock") }
                    .tag(AppTab.history)
                MyInfoView(store: store, routines: routines)
                    .tabItem { Label("내 정보", systemImage: "person.crop.circle") }
                    .tag(AppTab.me)
                #if DEBUG
                DevSettingsView(store: store)
                    .tabItem { Label("검증", systemImage: "wrench.and.screwdriver") }
                    .tag(AppTab.dev)
                #endif
            }
            .tint(Theme.link)
            .preferredColorScheme(.dark)
            .task { await store.checkNotificationPrimer() }
            .onChange(of: store.openedRoutine, initial: true) { _, link in
                guard let link else { return }
                routines.selectedTab = .home
                routines.focusUnitKey = link.unitKey
                routines.focusDeliveryID = link.hasData ? link.deliveryID : nil
                routines.selectedRoutineID = link.routineID
                store.openedRoutine = nil
            }
            .onChange(of: store.openedLink, initial: true) { _, link in
                guard let link else { return }
                switch link {
                case .template(let id): routines.openTemplateID = id; routines.selectedTab = .hub
                case .user(let id): routines.openProfileID = id; routines.selectedTab = .hub
                case .myTemplates: routines.opensMyTemplates = true; routines.selectedTab = .me
                case .myActions: routines.opensMyActions = true; routines.selectedTab = .me
                case .routine(let id): routines.selectedRoutineID = id; routines.selectedTab = .home
                case .connection(let id): routines.openConnectionID = id; routines.selectedTab = .me
                case .none: break
                }
                store.openedLink = nil
            }
            .onChange(of: store.showsNotificationPrimer) { _, shows in
                if !shows { AdsManager.shared.retryTrackingPrimer() }
            }
            .fullScreenCover(isPresented: Binding(get: { AdsManager.shared.showsTrackingPrimer }, set: { _ in })) {
                TrackingPrimerView { Task { await AdsManager.shared.closeTrackingPrimer() } }
            }
            .fullScreenCover(isPresented: Binding(get: { store.showsNotificationPrimer }, set: { _ in })) {
                NotificationPrimerView(
                    enable: { Task { await store.closeNotificationPrimer(enable: true) } },
                    later: { Task { await store.closeNotificationPrimer(enable: false) } })
            }
        } else {
            LoginView()
        }
    }
}
