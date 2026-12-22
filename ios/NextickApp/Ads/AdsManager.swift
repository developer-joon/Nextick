import GoogleMobileAds
import NextickKit
import AppTrackingTransparency
import Observation
import StoreKit
import UIKit
import UserMessagingPlatform

/// Owns the UMP consent flow, the one-time ad SDK start and the App Store environment check.
@MainActor @Observable
final class AdsManager {
    static let shared = AdsManager()

    /// True once UMP allows ads and the SDK is started and the environment is known.
    private(set) var canRequestAds = false
    private(set) var showsPrivacyOptions = false
    private(set) var isConsentFormShowing = false
    private(set) var showsTrackingPrimer = false

    private var isProduction: Bool?
    private var sdkStarted = false
    private var inflight: Task<Void, Never>?
    private var pendingTrackingPrimer = false
    private static let trackingPrimerShownKey = "trackingPrimerShown"

    private init() {}

    func refreshConsent() async {
        if let inflight { return await inflight.value }
        let task = Task { await performRefresh() }
        inflight = task
        await task.value
        inflight = nil
    }

    /// Called after a routine start succeeds. Shows ㊻ once, or remembers to when ㉓/UMP closes.
    func routineStarted() {
        guard !UserDefaults.standard.bool(forKey: Self.trackingPrimerShownKey),
              ATTrackingManager.trackingAuthorizationStatus == .notDetermined else { return }
        pendingTrackingPrimer = true
        presentTrackingPrimerIfAllowed()
    }

    /// Called when ㉓ closes: shows ㊻ if a routine start asked for it earlier.
    func retryTrackingPrimer() {
        guard pendingTrackingPrimer else { return }
        presentTrackingPrimerIfAllowed()
    }

    func closeTrackingPrimer() async {
        UserDefaults.standard.set(true, forKey: Self.trackingPrimerShownKey)
        showsTrackingPrimer = false
        // The system prompt does not appear while the cover is still animating out or the app is inactive.
        try? await Task.sleep(for: .milliseconds(700))
        while UIApplication.shared.applicationState != .active { try? await Task.sleep(for: .milliseconds(300)) }
        _ = await ATTrackingManager.requestTrackingAuthorization()
    }

    private func presentTrackingPrimerIfAllowed() {
        let allowed = TrackingPrimerRule.shouldShow(
            trackingUndetermined: ATTrackingManager.trackingAuthorizationStatus == .notDetermined,
            alreadyShown: UserDefaults.standard.bool(forKey: Self.trackingPrimerShownKey),
            otherPrimerShowing: SessionStore.shared.showsNotificationPrimer || isConsentFormShowing)
        guard allowed, !showsTrackingPrimer else { return }
        pendingTrackingPrimer = false
        // Let the start sheet finish dismissing; a cover cannot present over a sheet.
        Task {
            try? await Task.sleep(for: .milliseconds(800))
            guard !SessionStore.shared.showsNotificationPrimer, !isConsentFormShowing else {
                pendingTrackingPrimer = true
                return
            }
            showsTrackingPrimer = true
        }
    }

    func unitID(_ placement: AdPlacement) -> String {
        AdUnits.unitID(placement, production: isProduction ?? false)
    }

    func presentPrivacyOptions() async {
        guard !isConsentFormShowing else { return }
        isConsentFormShowing = true
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            ConsentForm.presentPrivacyOptionsForm(from: ProviderSignIn.topViewController()) { _ in done.resume() }
        }
        isConsentFormShowing = false
        await updateState()
    }

    private func performRefresh() async {
        let parameters = RequestParameters()
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-UMPDebugEEA") {
            let debug = DebugSettings()
            debug.geography = .EEA
            parameters.debugSettings = debug
        }
        #endif
        // Failures (offline etc.) are swallowed: UMP's cached state still decides.
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            ConsentInformation.shared.requestConsentInfoUpdate(with: parameters) { _ in done.resume() }
        }
        if !isConsentFormShowing {
            isConsentFormShowing = true
            await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
                ConsentForm.loadAndPresentIfRequired(from: ProviderSignIn.topViewController()) { _ in done.resume() }
            }
            isConsentFormShowing = false
        }
        await updateState()
    }

    private func updateState() async {
        let info = ConsentInformation.shared
        showsPrivacyOptions = info.privacyOptionsRequirementStatus == .required
        guard info.canRequestAds else {
            canRequestAds = false
            return
        }
        await startSDKIfNeeded()
        await resolveEnvironmentIfNeeded()
        canRequestAds = ConsentInformation.shared.canRequestAds
    }

    private func startSDKIfNeeded() async {
        guard !sdkStarted else { return }
        sdkStarted = true
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            MobileAds.shared.start { _ in done.resume() }
        }
    }

    private func resolveEnvironmentIfNeeded() async {
        guard isProduction == nil else { return }
        do {
            switch try await AppTransaction.shared {
            case .verified(let transaction): isProduction = transaction.environment == .production
            case .unverified: isProduction = false
            }
        } catch {
            isProduction = false
        }
    }
}
