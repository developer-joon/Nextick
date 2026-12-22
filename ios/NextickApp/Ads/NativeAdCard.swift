import GoogleMobileAds
import NextickKit
import SwiftUI
import UIKit

/// ⑥ 광고 카드: 왼쪽 MediaView, 오른쪽에 "광고" 표시·제목·광고주·행동 버튼. 높이 고정.
struct NativeAdCard: View {
    let ad: NativeAd

    var body: some View {
        NativeAdCardRepresentable(ad: ad)
            .frame(height: 140)
            .clipShape(RoundedRectangle(cornerRadius: 18))
    }
}

private struct NativeAdCardRepresentable: UIViewRepresentable {
    let ad: NativeAd

    func makeUIView(context: Context) -> NativeAdView { NativeAdCardView() }

    func updateUIView(_ view: NativeAdView, context: Context) {
        guard view.nativeAd !== ad else { return }
        (view as? NativeAdCardView)?.fill(with: ad)
    }
}

private final class NativeAdCardView: NativeAdView {
    private let media = MediaView()
    private let badge = UILabel()
    private let advertiser = UILabel()
    private let icon = UIImageView()
    private let headline = UILabel()
    private let action = UIButton(type: .system)

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = UIColor(red: 0x2A / 255, green: 0x2A / 255, blue: 0x35 / 255, alpha: 1)

        badge.text = String(localized: "광고")
        badge.font = .systemFont(ofSize: 11, weight: .bold)
        badge.textColor = UIColor(red: 1, green: 0xB8 / 255, blue: 0x6B / 255, alpha: 1)
        badge.setContentHuggingPriority(.required, for: .horizontal)
        badge.setContentCompressionResistancePriority(.required, for: .horizontal)

        advertiser.font = .systemFont(ofSize: 12)
        advertiser.textColor = UIColor(white: 0.6, alpha: 1)
        icon.layer.cornerRadius = 4
        icon.clipsToBounds = true
        icon.widthAnchor.constraint(equalToConstant: 20).isActive = true
        icon.heightAnchor.constraint(equalToConstant: 20).isActive = true

        headline.font = .systemFont(ofSize: 15, weight: .bold)
        headline.textColor = .white
        headline.numberOfLines = 2

        var config = UIButton.Configuration.filled()
        config.baseBackgroundColor = UIColor(red: 0x7B / 255, green: 0x5C / 255, blue: 1, alpha: 1)
        config.baseForegroundColor = .white
        config.cornerStyle = .capsule
        config.contentInsets = NSDirectionalEdgeInsets(top: 6, leading: 14, bottom: 6, trailing: 14)
        config.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer {
            var attributes = $0
            attributes.font = .systemFont(ofSize: 13, weight: .semibold)
            return attributes
        }
        action.configuration = config
        action.isUserInteractionEnabled = false  // the SDK handles the click

        media.contentMode = .scaleAspectFill
        media.clipsToBounds = true
        media.layer.cornerRadius = 12
        media.translatesAutoresizingMaskIntoConstraints = false

        let top = UIStackView(arrangedSubviews: [badge, icon, advertiser, UIView()])
        top.spacing = 6
        top.alignment = .center
        let spacer = UIView()
        spacer.setContentHuggingPriority(.defaultLow, for: .vertical)
        let column = UIStackView(arrangedSubviews: [top, headline, spacer, action])
        column.axis = .vertical
        column.alignment = .leading
        column.spacing = 6
        column.translatesAutoresizingMaskIntoConstraints = false
        top.translatesAutoresizingMaskIntoConstraints = false

        addSubview(media)
        addSubview(column)
        NSLayoutConstraint.activate([
            media.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 10),
            media.centerYAnchor.constraint(equalTo: centerYAnchor),
            media.widthAnchor.constraint(equalToConstant: 120),
            media.heightAnchor.constraint(equalToConstant: 120),
            column.leadingAnchor.constraint(equalTo: media.trailingAnchor, constant: 12),
            column.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -12),
            column.topAnchor.constraint(equalTo: topAnchor, constant: 12),
            column.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -12),
            top.trailingAnchor.constraint(equalTo: column.trailingAnchor),
        ])

        mediaView = media
        headlineView = headline
        advertiserView = advertiser
        iconView = icon
        callToActionView = action
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    func fill(with ad: NativeAd) {
        headline.text = ad.headline
        advertiser.text = ad.advertiser
        advertiser.isHidden = ad.advertiser == nil
        icon.image = ad.icon?.image
        icon.isHidden = ad.icon == nil
        action.configuration?.title = ad.callToAction
        action.isHidden = ad.callToAction == nil
        media.mediaContent = ad.mediaContent
        nativeAd = ad  // must be last
    }
}

extension View {
    /// Requests the ad that follows this list row, if one belongs there.
    /// Re-runs after `reset()` and when ads become allowed (consent/environment finish after the list appears).
    func loadsAd(_ store: NativeAdSlotStore, afterIndex index: Int, count: Int) -> some View {
        task(id: [store.generation, AdsManager.shared.canRequestAds ? 1 : 0]) {
            if let slot = AdSlots.slotNumber(afterIndex: index), AdSlots.isAdAfter(index: index, count: count) {
                store.load(slot: slot)
            }
        }
    }
}
