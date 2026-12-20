import Foundation
import NextickKit
import UserNotifications

final class WatchNotificationDelegate: NSObject, UNUserNotificationCenterDelegate, @unchecked Sendable {
    static let shared = WatchNotificationDelegate()

    /// Async variant: the system treats the handler as called when this returns, i.e. after the request finishes or fails.
    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                didReceive response: UNNotificationResponse) async {
        guard let deliveryId = response.notification.request.content.userInfo["deliveryId"] as? String else { return }
        switch response.actionIdentifier {
        case NotificationCategories.completeActionID:
            await WatchSessionStore.shared.complete(deliveryId: deliveryId)
        case NotificationCategories.snoozeActionID:
            await WatchSessionStore.shared.snooze(deliveryId: deliveryId)
        default:
            break
        }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .sound]
    }
}
