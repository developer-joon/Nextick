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
                PlaceholderView(title: "히스토리")
                    .tabItem { Label("히스토리", systemImage: "clock") }
                    .tag(AppTab.history)
                MyInfoView(store: store)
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
                routines.selectedRoutineID = link.routineID
                store.openedRoutine = nil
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

/// Stand-in until the hub and history screens exist.
private struct PlaceholderView: View {
    let title: LocalizedStringKey

    var body: some View {
        NavigationStack {
            Theme.background.ignoresSafeArea().navigationTitle(title)
        }
    }
}
