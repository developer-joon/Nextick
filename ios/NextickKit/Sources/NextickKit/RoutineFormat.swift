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

    /// Headline of a received reminder, which never shows a count: `다음 알림 12/24 오후 3:40`, or `예정된 알림이 없어요`.
    public static func nextReminderText(_ next: Date?, calendar: Calendar) -> String {
        guard let next else { return "예정된 알림이 없어요" }
        let c = calendar.dateComponents([.month, .day, .hour, .minute], from: next)
        let time = timeText(minutes: (c.hour ?? 0) * 60 + (c.minute ?? 0))
        return "다음 알림 \(c.month ?? 0)/\(c.day ?? 0) \(time)"
    }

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

    /// `[1,2,3,4,5]` → `평일`, `[6,7]` → `주말`, all seven → `매일`, otherwise `월·수·금`.
    public static func weekdaysText(_ days: [Int]) -> String {
        let set = Set(days)
        if set == [1, 2, 3, 4, 5] { return "평일" }
        if set == [6, 7] { return "주말" }
        if set.count == 7 { return "매일" }
        let names = ["월", "화", "수", "목", "금", "토", "일"]
        return days.sorted().compactMap { (1...7).contains($0) ? names[$0 - 1] : nil }.joined(separator: "·")
    }

    /// Why a delivery was skipped; empty for anything else.
    public static func skipReasonText(_ reason: String?) -> String {
        switch reason {
        case "condition_unmet": "조건에 맞지 않아 건너뛰었어요"
        case "data_unavailable": "데이터를 받지 못해 건너뛰었어요"
        case "holiday": "공휴일이라 쉬었어요"
        default: ""
        }
    }
}
