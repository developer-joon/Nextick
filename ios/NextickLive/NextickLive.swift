import ActivityKit
import SwiftUI
import WidgetKit

@main
struct NextickLive: WidgetBundle {
    var body: some Widget { RoutineCard() }
}

struct RoutineCard: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: RoutineActivityAttributes.self) { context in
            CardView(attributes: context.attributes, shown: Shown(context))
                .padding(16)
                .activityBackgroundTint(Theme.surface)
                .activitySystemActionForegroundColor(.white)
                .widgetURL(context.attributes.url)
        } dynamicIsland: { context in
            let shown = Shown(context)
            return DynamicIsland {
                DynamicIslandExpandedRegion(.bottom) {
                    CardView(attributes: context.attributes, shown: shown)
                }
            } compactLeading: {
                Text(verbatim: context.attributes.emoji)
            } compactTrailing: {
                if let short = shown.short {
                    Text(verbatim: short).foregroundStyle(Theme.link)
                } else {
                    Image(systemName: "checkmark.circle").foregroundStyle(Theme.link)
                }
            } minimal: {
                Text(verbatim: context.attributes.emoji)
            }
            .widgetURL(context.attributes.url)
        }
    }
}

/// What the card may show now: arrival times are hidden once they are out of date.
struct Shown {
    let text: String
    let short: String?
    let asOf: String?

    init(_ context: ActivityViewContext<RoutineActivityAttributes>) {
        self.init(context.state, isStale: context.isStale)
    }

    init(_ state: RoutineActivityAttributes.ContentState, isStale: Bool) {
        let hidden = state.live && isStale
        text = hidden ? "도착 정보를 확인하지 못했어요" : state.text
        short = hidden ? nil : state.short
        asOf = hidden ? nil : state.asOf
    }
}

struct CardView: View {
    let attributes: RoutineActivityAttributes
    let shown: Shown

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                if !attributes.emoji.isEmpty { Text(verbatim: attributes.emoji) }
                Text(verbatim: attributes.title).lineLimit(1)
            }
            .font(.subheadline.weight(.semibold))
            HStack(alignment: .bottom, spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: shown.text).font(.body).lineLimit(3)
                    if let asOf = shown.asOf {
                        Text(verbatim: "\(asOf) 기준").font(.caption).foregroundStyle(Theme.secondaryText)
                    }
                }
                Spacer(minLength: 0)
                Button(intent: CompleteRoutineIntent(deliveryId: attributes.deliveryId)) {
                    Text(verbatim: attributes.buttonLabel).font(.subheadline.weight(.semibold)).lineLimit(1)
                }
                .buttonStyle(.borderedProminent)
                .tint(Theme.accent)
            }
        }
        .foregroundStyle(.white)
    }
}
