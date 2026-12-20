import SwiftUI

/// Colors and card styles from mockup C (`01-core-screens.html`, `05-additional-screens.html`).
enum Theme {
    static let background = Color(hex: 0x0F0F14)
    static let surface = Color(hex: 0x1C1C25)
    static let accent = Color(hex: 0x7B5CFF)
    static let link = Color(hex: 0x8B8BFF)
    static let secondaryText = Color(hex: 0x999999)
    static let tertiaryText = Color(hex: 0x888888)
    static let offlineBanner = Color(hex: 0xFF9F43)
    static let offlineBannerText = Color(hex: 0x191919)
    static let warning = Color(hex: 0xFF9F43)
    static let destructive = Color(hex: 0xFF6B6B)
    static let done = Color(hex: 0x1FBF75)
    static let secondaryButton = Color(hex: 0x2A2A35)
    static let divider = Color(hex: 0x22222B)

    /// Card gradients `.g1`–`.g4` of the mockup.
    static let cardGradients: [LinearGradient] = [
        (0x5B8CFF, 0x7B5CFF), (0x1FBF75, 0x0EA5A4), (0xFF9F43, 0xFF6B6B), (0xF368E0, 0xA55EEA),
    ].map { LinearGradient(colors: [Color(hex: $0.0), Color(hex: $0.1)], startPoint: .topLeading, endPoint: .bottomTrailing) }

    /// `.g5` of ㉗, for a stopped routine.
    static let stoppedGradient = LinearGradient(colors: [Color(hex: 0x576574), Color(hex: 0x222F3E)],
                                                startPoint: .topLeading, endPoint: .bottomTrailing)

    /// Same id, same color on every launch (`hashValue` is seeded per process, so it is not used).
    static func cardGradient(for id: String) -> LinearGradient {
        cardGradients[id.unicodeScalars.reduce(0) { $0 + Int($1.value) } % cardGradients.count]
    }
}

extension Color {
    init(hex: UInt32) {
        self.init(red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255, blue: Double(hex & 0xFF) / 255)
    }
}
