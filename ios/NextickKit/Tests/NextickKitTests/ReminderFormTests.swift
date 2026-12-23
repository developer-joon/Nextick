import XCTest
@testable import NextickKit

final class ReminderFormTests: XCTestCase {
    private var calendar: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "Asia/Seoul")!
        return c
    }

    private func at(_ y: Int, _ mo: Int, _ d: Int, _ h: Int, _ mi: Int, _ s: Int = 0) -> Date {
        calendar.date(from: DateComponents(year: y, month: mo, day: d, hour: h, minute: mi, second: s))!
    }

    private func draft(title: String = "약 먹기", body: String = "", label: String = "확인했어요", minutes: Int = 15,
                       schedule: ReminderSchedule = .weekly(weekdays: [1], minutes: 540)) -> ReminderDraft? {
        ReminderForm.draft(title: title, body: body, buttonLabel: label, responseMinutes: minutes, schedule: schedule)
    }

    func testDefaultOnceTimeRoundsUpToNextFiveMinutes() {
        XCTAssertEqual(ReminderForm.defaultOnceTime(now: at(2026, 12, 23, 15, 41, 30), calendar: calendar), at(2026, 12, 23, 15, 45))
        XCTAssertEqual(ReminderForm.defaultOnceTime(now: at(2026, 12, 23, 15, 44, 59), calendar: calendar), at(2026, 12, 23, 15, 45))
        // 정각 5분 단위면 다음 5분으로 (지금은 이미 지난 시각).
        XCTAssertEqual(ReminderForm.defaultOnceTime(now: at(2026, 12, 23, 15, 40), calendar: calendar), at(2026, 12, 23, 15, 45))
        XCTAssertEqual(ReminderForm.defaultOnceTime(now: at(2026, 12, 23, 23, 58), calendar: calendar), at(2026, 12, 24, 0, 0))
    }

    func testDayAndMinutesRoundTrip() {
        let d = at(2026, 1, 5, 7, 5)
        let parts = ReminderForm.dayAndMinutes(d, calendar: calendar)
        XCTAssertEqual(parts.date, "2026-01-05")
        XCTAssertEqual(parts.minutes, 425)
        XCTAssertEqual(ReminderForm.date(day: parts.date, minutes: parts.minutes, calendar: calendar), d)
        XCTAssertNil(ReminderForm.date(day: "bad", minutes: 0, calendar: calendar))
    }

    func testDraftTrimsAndSortsWeekdays() throws {
        let d = try XCTUnwrap(draft(title: "  약 먹기 ", body: " 저녁 \n", label: " 먹었어요 ",
                                    schedule: .weekly(weekdays: [5, 1, 3, 3], minutes: 1260)))
        XCTAssertEqual(d.title, "약 먹기")
        XCTAssertEqual(d.body, "저녁")
        XCTAssertEqual(d.buttonLabel, "먹었어요")
        XCTAssertEqual(d.schedule, .weekly(weekdays: [1, 3, 5], minutes: 1260))
    }

    func testDraftRejectsOutOfRange() {
        XCTAssertNil(draft(title: "   "))
        XCTAssertNil(draft(title: String(repeating: "가", count: 101)))
        XCTAssertNotNil(draft(title: String(repeating: "가", count: 100)))
        XCTAssertNil(draft(body: String(repeating: "가", count: 501)))
        XCTAssertNotNil(draft(body: String(repeating: "가", count: 500)))
        XCTAssertNil(draft(label: ""))
        XCTAssertNil(draft(label: String(repeating: "가", count: 21)))
        XCTAssertNotNil(draft(label: String(repeating: "가", count: 20)))
        XCTAssertNil(draft(minutes: 10))
        XCTAssertNil(draft(schedule: .weekly(weekdays: [], minutes: 540)))
        XCTAssertNotNil(draft(schedule: .once(date: "2026-12-24", minutes: 940)))
    }

    func testLengthCountsScalarsLikeServer() {
        // 서버는 코드 포인트로 센다. 이모지 하나는 1.
        XCTAssertEqual(ReminderForm.length("💊"), 1)
        XCTAssertEqual(ReminderForm.length(" 가나 "), 2)
    }

    func testFailureMapping() {
        XCTAssertEqual(ReminderFailure(APIError.http(status: 409, code: "limit_reached")), .limitReached)
        XCTAssertEqual(ReminderFailure(APIError.http(status: 400, code: "in_past")), .inPast)
        XCTAssertEqual(ReminderFailure(APIError.http(status: 400, code: "banned_word", field: "body")), .bannedWord(field: "body"))
        XCTAssertEqual(ReminderFailure(APIError.http(status: 400, code: "invalid_input")), .other)
        XCTAssertEqual(ReminderFailure(URLError(.notConnectedToInternet)), .other)
    }
}
