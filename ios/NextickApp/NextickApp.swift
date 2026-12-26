import SwiftUI

@main
struct NextickApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @Environment(\.scenePhase) private var scenePhase
    private let store = SessionStore.shared
    @State private var routines = RoutineStore(session: .shared)

    init() {
        ProviderSignIn.configureKakaoIfNeeded()
    }

    var body: some Scene {
        WindowGroup {
            RootView(store: store, routines: routines)
                .onOpenURL { url in
                    if let link = RoutineLink(liveActivity: url) { store.openedRoutine = link } else { _ = ProviderSignIn.handleOpenURL(url) }
                }
        }
        .onChange(of: scenePhase, initial: true) { _, phase in
            if phase == .active {
                Task { await store.appBecameActive() }
                Task { await refresh() }
                Task { await AdsManager.shared.refreshConsent() }
            }
        }
        .onChange(of: store.isSignedIn) { _, signedIn in
            if signedIn { Task { await refresh() } } else { routines.clear() }
        }
    }

    /// Queued completions go out first so the reloaded list already counts them.
    private func refresh() async {
        guard store.isSignedIn else { return }
        await store.flushCompletions()
        await routines.reload()
    }
}
