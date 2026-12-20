import Foundation

public enum RoutineFormat {
    public static func dday(_ days: Int) -> String {
        days > 0 ? "D-\(days)" : days == 0 ? "D-day" : "D+\(-days)"
    }

    public static func progressText(done: Int, total: Int) -> String { "\(done) / \(total) 완료" }

    public static func cycleProgress(done: Int, total: Int) -> String { "\(done) / \(total)회" }

    /// `cycle:n` → `n회차`; nil for other unit keys.
    public static func cycleRound(unitKey: String) -> String? {
        guard unitKey.hasPrefix("cycle:"), let n = Int(unitKey.dropFirst(6)) else { return nil }
        return "\(n)회차"
    }

    public static func streakText(_ days: Int) -> String { "🔥 \(days)일 연속" }

    public static func timeText(minutes: Int) -> String {
        let h = (minutes / 60) % 24
        let m = minutes % 60
        let h12 = h % 12 == 0 ? 12 : h % 12
        return "\(h < 12 ? "오전" : "오후") \(h12):\(m < 10 ? "0" : "")\(m)"
    }

    /// `410` → `410`, `1200` → `1.2k`, `2000` → `2k`. Truncates to one decimal.
    public static func compactCount(_ n: Int) -> String {
        guard n >= 1000 else { return String(n) }
        let tenths = n / 100
        return tenths % 10 == 0 ? "\(tenths / 10)k" : "\(tenths / 10).\(tenths % 10)k"
    }
}
