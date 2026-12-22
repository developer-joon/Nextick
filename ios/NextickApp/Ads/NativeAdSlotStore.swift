import GoogleMobileAds
import NextickKit
import Observation
import UIKit

/// Holds the native ads of one list screen, one per ad slot. A slot is requested at most once per generation.
@MainActor @Observable
final class NativeAdSlotStore {
    private let placement: AdPlacement
    private var ads: [Int: NativeAd] = [:]
    @ObservationIgnored private var requested: Set<Int> = []
    @ObservationIgnored private var loaders: [Int: SlotLoader] = [:]
    /// Bumped by `reset()` so visible slots ask again.
    private(set) var generation = 0

    init(placement: AdPlacement) { self.placement = placement }

    func ad(slot: Int) -> NativeAd? { ads[slot] }

    func load(slot: Int) {
        guard AdsManager.shared.canRequestAds, !requested.contains(slot) else { return }
        requested.insert(slot)
        let loader = SlotLoader(unitID: AdsManager.shared.unitID(placement),
                                rootViewController: ProviderSignIn.topViewController()) { [weak self, generation] ad in
            guard let self, generation == self.generation else { return }
            if let ad { self.ads[slot] = ad }
            self.loaders[slot] = nil
        }
        loaders[slot] = loader
        loader.start()
    }

    func reset() {
        generation += 1
        ads = [:]
        requested = []
        loaders = [:]
    }
}

/// One AdLoader plus its delegate; the store keeps it alive until the load finishes.
@MainActor private final class SlotLoader: NSObject, NativeAdLoaderDelegate {
    private let loader: AdLoader
    private let finish: (NativeAd?) -> Void

    init(unitID: String, rootViewController: UIViewController?, finish: @escaping (NativeAd?) -> Void) {
        self.finish = finish
        loader = AdLoader(adUnitID: unitID, rootViewController: rootViewController, adTypes: [.native], options: nil)
        super.init()
        loader.delegate = self
    }

    func start() { loader.load(Request()) }

    func adLoader(_ adLoader: AdLoader, didReceive nativeAd: NativeAd) { finish(nativeAd) }

    func adLoader(_ adLoader: AdLoader, didFailToReceiveAdWithError error: Error) { finish(nil) }
}
