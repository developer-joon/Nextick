import NextickKit
import UIKit
import UserNotifications

final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        // Must be set at launch so a notification button tap works even when the app was not running.
        UNUserNotificationCenter.current().delegate = self
        _ = WatchBridge.shared // activate WCSession early
        LiveActivities.shared.begin()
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
        // 새 보낸 알림 안내: its button label may be new to this device.
        if case .routine = PushLink(userInfo: notification.request.content.userInfo) {
            Task { @MainActor in await SessionStore.shared.syncCategories() }
        }
        return [.banner, .sound]
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                didReceive response: UNNotificationResponse) async {
        let userInfo = response.notification.request.content.userInfo
        if response.actionIdentifier == UNNotificationDefaultActionIdentifier,
           let routineId = userInfo["routineId"] as? String {
            let unitKey = userInfo["unitKey"] as? String
            let delivery = PushDelivery(userInfo: userInfo)
            await MainActor.run { SessionStore.shared.openedRoutine = RoutineLink(
                routineID: routineId, unitKey: unitKey, deliveryID: delivery?.deliveryID, hasData: delivery?.hasData ?? false) }
            return
        }
        let link = PushLink(userInfo: userInfo)
        if response.actionIdentifier == UNNotificationDefaultActionIdentifier, link != .none {
            await MainActor.run { SessionStore.shared.openedLink = link }
            if case .routine = link { Task { @MainActor in await SessionStore.shared.syncCategories() } }
            return
        }
        guard let deliveryId = userInfo["deliveryId"] as? String else { return }
        switch response.actionIdentifier {
        case NotificationCategories.completeActionID:
            await SessionStore.shared.complete(deliveryId: deliveryId, source: .phone)
        case NotificationCategories.snoozeActionID:
            await SessionStore.shared.snooze(deliveryId: deliveryId)
        default:
            break
        }
    }
}
