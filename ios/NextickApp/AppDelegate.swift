import NextickKit
import UIKit
import UserNotifications

final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        // Must be set at launch so a notification button tap works even when the app was not running.
        UNUserNotificationCenter.current().delegate = self
        _ = WatchBridge.shared // activate WCSession early
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        let hex = SessionStore.hexString(deviceToken)
        Task { @MainActor in await SessionStore.shared.registerDevice(apnsToken: hex) }
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        Task { @MainActor in SessionStore.shared.lastError = error.localizedDescription }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .sound]
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                didReceive response: UNNotificationResponse) async {
        guard response.actionIdentifier == NotificationCategories.completeActionID,
              let deliveryId = response.notification.request.content.userInfo["deliveryId"] as? String
        else { return }
        await SessionStore.shared.complete(deliveryId: deliveryId, source: .phone)
    }
}
