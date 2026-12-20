import XCTest
@testable import NextickKit

final class ListPasteTests: XCTestCase {
    private let vocab = ["단어", "뜻", "예문"]

    func testTabSeparatedTwoRowsNoIssues() {
        let rows = ListPaste.parse("deadline\t마감 기한\tThe deadline is next Friday.\nagree\t동의하다\t", columns: vocab, required: 2)
        XCTAssertEqual(rows.count, 2)
        XCTAssertEqual(rows[0].fields, ["deadline", "마감 기한", "The deadline is next Friday."])
        XCTAssertEqual(rows[1].fields, ["agree", "동의하다", ""])
        XCTAssertTrue(rows.allSatisfy { $0.issue == nil })
    }

    func testCommaOverflowRejoinsIntoLastColumn() {
        let rows = ListPaste.parse("budget, 예산, We need a budget, a big one.", columns: vocab, required: 2)
        XCTAssertEqual(rows[0].fields, ["budget", "예산", "We need a budget, a big one."])
    }

    func testPipeMissingAndDuplicate() {
        let rows = ListPaste.parse("receipt|\nagree|동의하다\nagree|동의", columns: vocab, required: 2)
        XCTAssertEqual(rows.count, 3)
        XCTAssertEqual(rows[0].fields, ["receipt", "", ""])
        XCTAssertEqual(rows[0].issue, .missing(column: "뜻"))
        XCTAssertNil(rows[1].issue)
        XCTAssertEqual(rows[2].issue, .duplicate)
    }

    func testExistingFirstFieldsAreDuplicates() {
        let rows = ListPaste.parse("Deadline\t마감", columns: vocab, required: 2, existingFirstFields: ["deadline"])
        XCTAssertEqual(rows[0].issue, .duplicate)
    }

    func testBlankLinesIgnoredAndDelimiterChosenOnce() {
        let rows = ListPaste.parse("a|b\n\n  \nc,d|e", columns: ["문장", "설명"], required: 1)
        XCTAssertEqual(rows.map(\.fields), [["a", "b"], ["c,d", "e"]])
    }

    func testTabWinsOverPipeAndComma() {
        let rows = ListPaste.parse("a|b\tc,d", columns: ["문장", "설명"], required: 1)
        XCTAssertEqual(rows[0].fields, ["a|b", "c,d"])
    }

    func testOverflowRejoinsWithSameDelimiter() {
        let rows = ListPaste.parse("a|b|c|d", columns: ["x", "y"], required: 1)
        XCTAssertEqual(rows[0].fields, ["a", "b|c|d"])
    }

    func testMissingBeatsDuplicate() {
        let rows = ListPaste.parse("a|\na|", columns: ["x", "y"], required: 2)
        XCTAssertEqual(rows[1].issue, .missing(column: "y"))
    }
}

final class ListFormatTests: XCTestCase {
    func testItemTextMatchesServer() {
        XCTAssertEqual(ListFormat.itemText(.vocab, ["deadline", "마감 기한", "The deadline is next Friday."]).title, "deadline · 마감 기한")
        XCTAssertEqual(ListFormat.itemText(.vocab, ["deadline", "마감 기한", "The deadline is next Friday."]).body, "The deadline is next Friday.")
        let v = ListFormat.itemText(.vocab, [" a ", " b "])
        XCTAssertEqual(v.title, "a · b"); XCTAssertEqual(v.body, "")
        let s = ListFormat.itemText(.sentence, ["문장"])
        XCTAssertEqual(s.title, "문장"); XCTAssertEqual(s.body, "")
        XCTAssertEqual(ListFormat.itemText(.sentence, ["문장", "설명"]).body, "설명")
        XCTAssertEqual(ListFormat.itemText(.exercise, ["스쿼트", "15회"]).title, "스쿼트 · 15회")
        XCTAssertEqual(ListFormat.itemText(.exercise, ["스쿼트", ""]).title, "스쿼트")
        let c = ListFormat.itemText(.custom, ["제목", "", " 둘 ", "셋"])
        XCTAssertEqual(c.title, "제목"); XCTAssertEqual(c.body, "둘 · 셋")
    }

    func testColumnsAndRequired() {
        XCTAssertEqual(ListFormat.vocab.presetColumns, ["단어", "뜻", "예문"])
        XCTAssertEqual(ListFormat.sentence.presetColumns, ["문장", "설명"])
        XCTAssertEqual(ListFormat.exercise.presetColumns, ["운동", "횟수"])
        XCTAssertNil(ListFormat.custom.presetColumns)
        XCTAssertEqual(ListFormat.vocab.requiredCount, 2)
        XCTAssertEqual(ListFormat.sentence.requiredCount, 1)
        XCTAssertEqual(ListFormat.exercise.requiredCount, 1)
        XCTAssertEqual(ListFormat.custom.requiredCount, 1)
    }
}
