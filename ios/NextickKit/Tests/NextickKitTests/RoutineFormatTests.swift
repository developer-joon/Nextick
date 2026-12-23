import XCTest
@testable import NextickKit

final class RoutineFormatTests: XCTestCase {
    func testDday() {
        XCTAssertEqual(RoutineFormat.dday(45), "D-45")
        XCTAssertEqual(RoutineFormat.dday(0), "D-day")
        XCTAssertEqual(RoutineFormat.dday(-3), "D+3")
    }

    func testProgressStreakCycle() {
        XCTAssertEqual(RoutineFormat.progressText(done: 3, total: 8), "3 / 8 완료")
        XCTAssertEqual(RoutineFormat.cycleProgress(done: 14, total: 120), "14 / 120회")
        XCTAssertEqual(RoutineFormat.streakText(12), "🔥 12일 연속")
    }

    func testTimeText() {
        XCTAssertEqual(RoutineFormat.timeText(minutes: 9 * 60), "오전 9:00")
        XCTAssertEqual(RoutineFormat.timeText(minutes: 13 * 60 + 30), "오후 1:30")
        XCTAssertEqual(RoutineFormat.timeText(minutes: 0), "오전 12:00")
        XCTAssertEqual(RoutineFormat.timeText(minutes: 12 * 60), "오후 12:00")
        XCTAssertEqual(RoutineFormat.timeText(minutes: 9 * 60 + 5), "오전 9:05")
    }

    func testNextReminderText() {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "Asia/Seoul")!
        let at = cal.date(from: DateComponents(year: 2026, month: 12, day: 24, hour: 15, minute: 40))!
        XCTAssertEqual(RoutineFormat.nextReminderText(at, calendar: cal), "다음 알림 12/24 오후 3:40")
        XCTAssertEqual(RoutineFormat.nextReminderText(nil, calendar: cal), "예정된 알림이 없어요")
    }

    func testCycleRound() {
        XCTAssertEqual(RoutineFormat.cycleRound(unitKey: "cycle:1"), "1회차")
        XCTAssertEqual(RoutineFormat.cycleRound(unitKey: "cycle:120"), "120회차")
        XCTAssertNil(RoutineFormat.cycleRound(unitKey: "item:abc"))
        XCTAssertNil(RoutineFormat.cycleRound(unitKey: "cycle:x"))
    }

    func testCompactCount() {
        XCTAssertEqual(RoutineFormat.compactCount(0), "0")
        XCTAssertEqual(RoutineFormat.compactCount(410), "410")
        XCTAssertEqual(RoutineFormat.compactCount(999), "999")
        XCTAssertEqual(RoutineFormat.compactCount(1200), "1.2k")
        XCTAssertEqual(RoutineFormat.compactCount(1999), "1.9k")
        XCTAssertEqual(RoutineFormat.compactCount(2000), "2k")
        XCTAssertEqual(RoutineFormat.compactCount(12345), "12.3k")
    }
}
