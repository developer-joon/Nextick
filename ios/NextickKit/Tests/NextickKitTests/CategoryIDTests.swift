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
}
