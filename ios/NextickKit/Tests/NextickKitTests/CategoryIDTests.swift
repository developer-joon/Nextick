import XCTest
@testable import NextickKit

final class CategoryIDTests: XCTestCase {
    private struct Item: Decodable { let label: String; let categoryId: String }

    private func loadFixture() throws -> [Item] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent()
            .appendingPathComponent("server/test/fixtures/category-ids.json")
        return try JSONDecoder().decode([Item].self, from: Data(contentsOf: url))
    }

    func testMatchesServerFixture() throws {
        let items = try loadFixture()
        XCTAssertFalse(items.isEmpty)
        for item in items { XCTAssertEqual(CategoryID.make(for: item.label), item.categoryId, item.label) }
    }

    func testEachCategoryHasCompleteThenSnoozeAction() {
        let categories = NotificationCategories.make([
            ButtonLabel(label: "완료", categoryId: CategoryID.make(for: "완료")),
            ButtonLabel(label: "샀어요", categoryId: CategoryID.make(for: "샀어요")),
        ])
        XCTAssertEqual(categories.count, 2)
        for category in categories {
            XCTAssertEqual(category.actions.map(\.identifier), ["complete", "snooze"])
            XCTAssertEqual(category.actions.last?.title, "내일 다시")
            XCTAssertEqual(NotificationCategories.snoozeActionID, "snooze")
        }
        let shopping = categories.first { $0.identifier == CategoryID.make(for: "샀어요") }
        XCTAssertEqual(shopping?.actions.first?.title, "샀어요")
    }
}
