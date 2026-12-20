import SwiftUI

/// First-letter circle in the profile color (0–7). Shared by comments and profiles.
struct Avatar: View {
    let nickname: String
    let color: Int
    var size: CGFloat = 32

    /// Profile colors 0–7: the four card gradients, the stopped gray, then three solid theme colors.
    static func fill(_ color: Int) -> AnyShapeStyle {
        let index = min(max(color, 0), 7)
        if index < Theme.cardGradients.count { return AnyShapeStyle(Theme.cardGradients[index]) }
        switch index {
        case 4: return AnyShapeStyle(Theme.stoppedGradient)
        case 5: return AnyShapeStyle(Theme.accent)
        case 6: return AnyShapeStyle(Theme.done)
        default: return AnyShapeStyle(Theme.warning)
        }
    }

    var body: some View {
        Text(verbatim: nickname.first.map { String($0) } ?? "?")
            .font(.system(size: size * 0.45, weight: .bold))
            .foregroundStyle(.white)
            .frame(width: size, height: size)
            .background(Self.fill(color), in: Circle())
            .accessibilityHidden(true)
    }
}

#if DEBUG
#Preview("프로필 색 0–7") {
    HStack { ForEach(0..<8, id: \.self) { Avatar(nickname: "짠테크왕", color: $0, size: 36) } }
        .padding().background(Theme.background)
}
#endif
