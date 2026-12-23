import XCTest
@testable import NextickKit

final class AdRulesTests: XCTestCase {
    func testUnitIDs() {
        XCTAssertEqual(AdUnits.unitID(.hub, production: true), "ca-app-pub-2281035356217685/1742335698")
        XCTAssertEqual(AdUnits.unitID(.history, production: true), "ca-app-pub-2281035356217685/8498694585")
        XCTAssertEqual(AdUnits.unitID(.hub, production: false), "ca-app-pub-3940256099942544/3986624511")
        XCTAssertEqual(AdUnits.unitID(.history, production: false), "ca-app-pub-3940256099942544/3986624511")
    }

    func testSlots() {
        XCTAssertEqual((0..<30).filter { AdSlots.isAdAfter(index: $0, count: 30) }, [2, 12, 22])
        XCTAssertEqual((0..<2).filter { AdSlots.isAdAfter(index: $0, count: 2) }, [])
        XCTAssertEqual((0..<3).filter { AdSlots.isAdAfter(index: $0, count: 3) }, [2])
        XCTAssertEqual(AdSlots.slotNumber(afterIndex: 12), 1)
        XCTAssertNil(AdSlots.slotNumber(afterIndex: 5))
        XCTAssertEqual(AdSlots.slotNumber(afterIndex: 32), 3)
        XCTAssertEqual(AdSlots.slotNumber(afterIndex: 102), 10)
        XCTAssertTrue(AdSlots.isAdAfter(index: 32, count: 40))
        XCTAssertFalse(AdSlots.isAdAfter(index: 32, count: 32))
        XCTAssertNil(AdSlots.slotNumber(afterIndex: 0))
    }

    func testRetryDelay() {
        XCTAssertEqual(AdRetry.delaySeconds(afterFailures: 1), 10)
        XCTAssertEqual(AdRetry.delaySeconds(afterFailures: 2), 30)
        XCTAssertNil(AdRetry.delaySeconds(afterFailures: 3))
    }

    func testTrackingPrimer() {
        XCTAssertTrue(TrackingPrimerRule.shouldShow(trackingUndetermined: true, alreadyShown: false, otherPrimerShowing: false))
        XCTAssertFalse(TrackingPrimerRule.shouldShow(trackingUndetermined: false, alreadyShown: false, otherPrimerShowing: false))
        XCTAssertFalse(TrackingPrimerRule.shouldShow(trackingUndetermined: true, alreadyShown: true, otherPrimerShowing: false))
        XCTAssertFalse(TrackingPrimerRule.shouldShow(trackingUndetermined: true, alreadyShown: false, otherPrimerShowing: true))
    }
}
