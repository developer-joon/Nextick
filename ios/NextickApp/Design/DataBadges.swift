import NextickKit
import SwiftUI

/// Badges for a routine with data: `📡 {소스 이름}` and `조건에 맞을 때만 알려요`.
/// `sourceName` is `nil` where the payload has no source (hub cards): the data badge is then just `📡`.
struct DataBadges: View {
    let hasData: Bool
    let conditional: Bool
    var sourceName: String?

    var body: some View {
        if hasData || conditional {
            HStack(spacing: 6) {
                if hasData {
                    badge(Text(verbatim: sourceName.map { "📡 \($0)" } ?? "📡"))
                }
                if conditional {
                    badge(Text("조건에 맞을 때만 알려요"))
                }
            }
        }
    }

    private func badge(_ text: Text) -> some View {
        text
            .font(.system(size: 12, weight: .semibold))
            .lineLimit(1)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .foregroundStyle(.white)
            .background(Theme.accent.opacity(0.35), in: Capsule())
    }
}

/// Source names from the global constraints, for places that only have a source id (a saved workflow).
enum DataSourceName {
    static func of(_ id: String) -> String {
        switch id {
        case "fx": String(localized: "환율")
        case "weather": String(localized: "날씨")
        case "air": String(localized: "미세먼지")
        case "subway": String(localized: "지하철 도착")
        case "stock": String(localized: "주가")
        case "bus": String(localized: "버스 도착")
        case "uv": String(localized: "자외선")
        case "pollen": String(localized: "꽃가루")
        case "fuel": String(localized: "유가")
        default: id
        }
    }

    /// Distinct source names of `workflows` in order, joined with ` · `; `nil` when there are none.
    static func joined(_ workflows: [Workflow]) -> String? {
        var seen: [String] = []
        for w in workflows where !seen.contains(w.source) { seen.append(w.source) }
        return seen.isEmpty ? nil : seen.map(of).joined(separator: " · ")
    }
}

#if DEBUG
#Preview("데이터 배지") {
    VStack(alignment: .leading, spacing: 12) {
        DataBadges(hasData: true, conditional: true, sourceName: "환율")
        DataBadges(hasData: true, conditional: false, sourceName: "미세먼지")
        let card = SampleData.templatePage.templates[3]
        DataBadges(hasData: card.hasData ?? false, conditional: card.conditional ?? false)
    }
    .padding()
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(Theme.background)
    .preferredColorScheme(.dark)
}
#endif
