import Foundation

/// Input rules of the 알림 보내기 screen, matching `parseReminderInput` in server/src/connections/reminders.ts.
public enum ReminderForm {
    public static let defaultButtonLabel = "확인했어요"
    /// Label chips; the first is the default.
    public static let buttonLabelChips = ["확인했어요", "출발했어요", "했어요", "일어났어요"]
    public static let responseMinuteOptions = [5, 15, 30, 60]
    public static let defaultResponseMinutes = 15
    public static let titleMax = 100
    public static let bodyMax = 500
    public static let buttonLabelMax = 20

    /// Length as the server counts it: Unicode scalars after trimming.
    public static func length(_ text: String) -> Int {
        text.trimmingCharacters(in: .whitespacesAndNewlines).unicodeScalars.count
    }

    /// The trimmed draft, or `nil` when an input is out of range (weekly needs at least one weekday).
    public static func draft(title: String, body: String, buttonLabel: String, responseMinutes: Int,
                             schedule: ReminderSchedule) -> ReminderDraft? {
        guard (1...titleMax).contains(length(title)), length(body) <= bodyMax,
              (1...buttonLabelMax).contains(length(buttonLabel)),
              responseMinuteOptions.contains(responseMinutes) else { return nil }
        var schedule = schedule
        if case let .weekly(weekdays, minutes) = schedule {
            let days = Set(weekdays).filter { (1...7).contains($0) }.sorted()
            guard !days.isEmpty else { return nil }
            schedule = .weekly(weekdays: days, minutes: minutes)
        }
        let trim = { (s: String) in s.trimmingCharacters(in: .whitespacesAndNewlines) }
        return ReminderDraft(title: trim(title), body: trim(body), buttonLabel: trim(buttonLabel),
                             responseMinutes: responseMinutes, schedule: schedule)
    }

    /// Default time of a one-off reminder: the next 5-minute mark strictly after `now` (seconds ignored).
    public static func defaultOnceTime(now: Date, calendar: Calendar) -> Date {
        let minute = calendar.dateInterval(of: .minute, for: now)?.start ?? now
        let m = calendar.component(.minute, from: minute)
        return calendar.date(byAdding: .minute, value: 5 - m % 5, to: minute) ?? now
    }

    /// `YYYY-MM-DD` and minutes since midnight of `date` in `calendar`'s time zone.
    public static func dayAndMinutes(_ date: Date, calendar: Calendar) -> (date: String, minutes: Int) {
        let c = calendar.dateComponents([.year, .month, .day, .hour, .minute], from: date)
        let day = String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
        return (day, (c.hour ?? 0) * 60 + (c.minute ?? 0))
    }

    /// Inverse of `dayAndMinutes`.
    public static func date(day: String, minutes: Int, calendar: Calendar) -> Date? {
        let p = day.split(separator: "-").compactMap { Int($0) }
        guard p.count == 3 else { return nil }
        return calendar.date(from: DateComponents(year: p[0], month: p[1], day: p[2],
                                                  hour: minutes / 60, minute: minutes % 60))
    }
}

/// Errors of `sendReminder` / `replaceReminder` the screen tells apart.
public enum ReminderFailure: Equatable, Sendable {
    case limitReached, inPast
    /// `title`, `body` or `buttonLabel`.
    case bannedWord(field: String?)
    case other

    public init(_ error: Error) {
        guard case let APIError.http(status, code, field) = error else { self = .other; return }
        switch (status, code) {
        case (409, "limit_reached"): self = .limitReached
        case (400, "in_past"): self = .inPast
        case (400, "banned_word"): self = .bannedWord(field: field)
        default: self = .other
        }
    }
}
