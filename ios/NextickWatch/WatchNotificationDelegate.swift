import Foundation
import NextickKit
import UserNotifications

final class WatchNotificationDelegate: NSObject, UNUserNotificationCenterDelegate, @unchecked Sendable {
    static let shared = WatchNotificationDelegate()

    /// Async variant: the system treats the handler as called when this returns, i.e. after the request finishes or fails.
    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                didReceive response: UNNotificationResponse) async {
        guard response.actionIdentifier == NotificationCategories.completeActionID,
              let deliveryId = response.notification.request.content.userInfo["deliveryId"] as? String else { return }
        await WatchSessionStore.shared.complete(deliveryId: deliveryId)
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .sound]
    }
}
