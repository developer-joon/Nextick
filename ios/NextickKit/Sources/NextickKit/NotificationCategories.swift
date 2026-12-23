import Foundation
import UserNotifications

public enum NotificationCategories {
    public static let completeActionID = "complete"
    public static let snoozeActionID = "snooze"
    /// Fixed title of the snooze button (mockup ⑩).
    public static let snoozeTitle = "내일 다시"

    /// One category per categoryId (first label wins); each has a "complete" action titled with the label,
    /// then a "snooze" action titled `내일 다시` unless the label says `snooze: false`.
    /// No `.authenticationRequired`, so the button works without unlocking.
    public static func make(_ labels: [ButtonLabel]) -> Set<UNNotificationCategory> {
        var seen = Set<String>()
        var result = Set<UNNotificationCategory>()
        for item in labels where seen.insert(item.categoryId).inserted {
            let complete = UNNotificationAction(identifier: completeActionID, title: item.label, options: [])
            let snooze = UNNotificationAction(identifier: snoozeActionID, title: snoozeTitle, options: [])
            result.insert(UNNotificationCategory(identifier: item.categoryId, actions: item.snooze ? [complete, snooze] : [complete],
                                                 intentIdentifiers: [], options: []))
        }
        return result
    }
}
