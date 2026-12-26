import ActivityKit
import NextickKit
import UIKit

/// Sends the Live Activity tokens to the server and removes cards that should already be gone.
/// Cards are started and updated by push only.
@MainActor
final class LiveActivities {
    static let shared = LiveActivities()

    private typealias Card = Activity<RoutineActivityAttributes>
    private var startToken: String?
    private var observed: Set<String> = []

    /// Called at launch, also when iOS starts the app in the background for a new card.
    func begin() {
        CompleteRoutineIntent.complete = { await SessionStore.shared.complete(deliveryId: $0, source: .phone) }
        startToken = Card.pushToStartToken.map(SessionStore.hexString)
        Task {
            for await token in Card.pushToStartTokenUpdates {
                startToken = SessionStore.hexString(token)
                await uploadStartToken()
            }
        }
        Task {
            for await _ in ActivityAuthorizationInfo().activityEnablementUpdates { await uploadStartToken() }
        }
        Card.activities.forEach(observe)
        Task {
            for await card in Card.activityUpdates {
                // One card per routine, even if the server could not end the previous one.
                for old in Card.activities where old.id != card.id && old.attributes.routineId == card.attributes.routineId {
                    await end(old)
                }
                observe(card)
            }
        }
    }

    /// The server only accepts tokens for a registered device, so everything is sent again after registering.
    func deviceRegistered() async {
        await uploadStartToken()
        for card in Card.activities {
            if let token = card.pushToken { await upload(token, for: card) }
        }
    }

    func endExpired() async {
        for card in Card.activities where card.attributes.expiresAt <= Date().timeIntervalSince1970 { await end(card) }
    }

    func end(deliveryId: String) async {
        for card in Card.activities where card.attributes.deliveryId == deliveryId { await end(card) }
    }

    func endAll() async {
        for card in Card.activities { await end(card) }
    }

    private func end(_ card: Card) async { await card.end(nil, dismissalPolicy: .immediate) }

    private func uploadStartToken() async {
        let enabled = ActivityAuthorizationInfo().areActivitiesEnabled
        if enabled && startToken == nil { return }
        await SessionStore.shared.uploadLiveStartToken(enabled ? startToken : nil)
    }

    private func observe(_ card: Card) {
        guard observed.insert(card.id).inserted else { return }
        // Subscribed separately from reading the current token so that neither can miss it.
        Task { for await token in card.pushTokenUpdates { await upload(token, for: card) } }
        if let token = card.pushToken { Task { await upload(token, for: card) } }
    }

    private func upload(_ token: Data, for card: Card) async {
        let task = UIApplication.shared.beginBackgroundTask()
        defer { UIApplication.shared.endBackgroundTask(task) }
        let known = await SessionStore.shared.uploadLiveUpdateToken(
            SessionStore.hexString(token), deliveryId: card.attributes.deliveryId)
        if !known { await end(card) }
    }
}
