import SwiftUI

@main
struct NextickWatchApp: App {
    init() {
        // Set at launch so notification actions work even when the app wasn't running.
        UNUserNotificationCenter.current().delegate = WatchNotificationDelegate.shared
        WatchSessionStore.shared.activate()
    }

    var body: some Scene {
        WindowGroup { ContentView() }
    }
}
