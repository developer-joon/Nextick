import XCTest
@testable import NextickKit

final class RoutineSoundTests: XCTestCase {
    private func json(_ edit: RoutineEdit) throws -> String {
        String(decoding: try JSONEncoder().encode(edit), as: UTF8.self)
    }

    func testIDsMatchServer() {
        XCTAssertEqual(RoutineSound.allCases.map(\.rawValue),
                       ["drop", "bell", "marimba", "chirp", "knock", "harp", "pulse", "rise"])
        XCTAssertEqual(RoutineSound.harp.fileName, "harp.caf")
    }

    func testEditEncodesNameNullOrNothing() throws {
        XCTAssertEqual(try json(RoutineEdit(sound: .named("harp"))), #"{"sound":"harp"}"#)
        XCTAssertEqual(try json(RoutineEdit(sound: .standard)), #"{"sound":null}"#)
        XCTAssertEqual(try json(RoutineEdit(live: false)), #"{"live":false}"#)
        XCTAssertEqual(try json(RoutineEdit()), "{}")
    }

    /// Older servers omit the key, and a newer server may send a sound this app does not have.
    func testDetailDecodesMissingAndUnknownSound() throws {
        func detail(_ extra: String) throws -> RoutineDetail {
            try JSONDecoder().decode(RoutineDetail.self, from: Data("""
            {"id":"r1","name":"n","emoji":"","kind":"list","status":"active","progress":{"done":0,"total":0},
             "notifyTime":"09:00","timeZone":"Asia/Seoul","buttonLabel":"완료","units":[],"items":[]\(extra)}
            """.utf8))
        }
        XCTAssertNil(try detail("").sound)
        XCTAssertNil(try detail(#","sound":null"#).sound)
        XCTAssertEqual(try detail(#","sound":"future""#).sound, "future")
        XCTAssertNil(try detail("").live)
        XCTAssertEqual(try detail(#","live":true"#).live, true)
    }
}
