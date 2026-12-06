import SwiftUI

@main
struct NextickApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @Environment(\.scenePhase) private var scenePhase
    private let store = SessionStore.shared

    var body: some Scene {
        WindowGroup {
            DevSettingsView(store: store)
                .task { await store.syncCategories() }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { await store.syncCategories() } }
        }
    }
}
