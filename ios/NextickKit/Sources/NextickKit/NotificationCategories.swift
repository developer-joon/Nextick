import Foundation
import UserNotifications

public enum NotificationCategories {
    public static let completeActionID = "complete"

    /// One category per categoryId (first label wins); each has a single "complete" action titled with the label.
    /// No `.authenticationRequired`, so the button works without unlocking.
    public static func make(_ labels: [ButtonLabel]) -> Set<UNNotificationCategory> {
        var seen = Set<String>()
        var result = Set<UNNotificationCategory>()
        for item in labels where seen.insert(item.categoryId).inserted {
            let action = UNNotificationAction(identifier: completeActionID, title: item.label, options: [])
            result.insert(UNNotificationCategory(identifier: item.categoryId, actions: [action],
                                                 intentIdentifiers: [], options: []))
        }
        return result
    }
}
