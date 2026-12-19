import Foundation

public enum RoutineFormat {
    public static func dday(_ days: Int) -> String {
        days > 0 ? "D-\(days)" : days == 0 ? "D-day" : "D+\(-days)"
    }

    public static func progressText(done: Int, total: Int) -> String { "\(done) / \(total) 완료" }

    public static func cycleProgress(done: Int, total: Int) -> String { "\(done) / \(total)회" }

    public static func streakText(_ days: Int) -> String { "🔥 \(days)일 연속" }

    public static func timeText(minutes: Int) -> String {
        let h = (minutes / 60) % 24
        let m = minutes % 60
        let h12 = h % 12 == 0 ? 12 : h % 12
        return "\(h < 12 ? "오전" : "오후") \(h12):\(m < 10 ? "0" : "")\(m)"
    }
}
