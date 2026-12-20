import XCTest
@testable import NextickKit

final class CompletionQueueTests: XCTestCase {
    private var url: URL!

    override func setUp() {
        url = FileManager.default.temporaryDirectory.appendingPathComponent("queue-\(UUID().uuidString).json")
    }
    override func tearDown() { try? FileManager.default.removeItem(at: url) }

    private func item(_ id: String) -> PendingCompletion {
        PendingCompletion(deliveryId: id, source: .app, completedAt: Date(timeIntervalSince1970: 1_700_000_000))
    }

    private final class Recorder: @unchecked Sendable {
        private let lock = NSLock()
        private var ids: [String] = []
        func add(_ id: String) { lock.lock(); ids.append(id); lock.unlock() }
        var all: [String] { lock.lock(); defer { lock.unlock() }; return ids }
    }

    func testPersistsAcrossInstances() async {
        let q = CompletionQueue(fileURL: url) { _ in throw URLError(.notConnectedToInternet) }
        await q.enqueue(item("a"))
        await q.enqueue(item("b"))
        let q2 = CompletionQueue(fileURL: url) { _ in }
        let pending = await q2.pending
        XCTAssertEqual(pending.map(\.deliveryId), ["a", "b"])
        XCTAssertEqual(pending.first?.completedAt, Date(timeIntervalSince1970: 1_700_000_000))
    }

    func testDuplicateIdStoredOnce() async {
        let q = CompletionQueue(fileURL: url) { _ in }
        await q.enqueue(item("a"))
        await q.enqueue(item("a"))
        let count = await q.pending.count
        XCTAssertEqual(count, 1)
    }

    func testNetworkErrorStopsAndKeeps() async {
        let q = CompletionQueue(fileURL: url) { _ in throw URLError(.notConnectedToInternet) }
        await q.enqueue(item("a"))
        await q.enqueue(item("b"))
        let sent = await q.flush()
        XCTAssertEqual(sent, 0)
        let count = await q.pending.count
        XCTAssertEqual(count, 2)
    }

    func test404IsDroppedAndContinues() async {
        let rec = Recorder()
        let q = CompletionQueue(fileURL: url) { p in
            rec.add(p.deliveryId)
            if p.deliveryId == "a" { throw APIError.http(status: 404, code: "not_found") }
        }
        await q.enqueue(item("a"))
        await q.enqueue(item("b"))
        let sent = await q.flush()
        XCTAssertEqual(sent, 1)
        XCTAssertEqual(rec.all, ["a", "b"])
        let pending = await q.pending
        XCTAssertTrue(pending.isEmpty)
        let reloaded = await CompletionQueue(fileURL: url) { _ in }.pending
        XCTAssertTrue(reloaded.isEmpty)
    }

    func testServerErrorStopsAndKeepsRest() async {
        let q = CompletionQueue(fileURL: url) { p in
            if p.deliveryId == "b" { throw APIError.http(status: 500, code: nil) }
        }
        for id in ["a", "b", "c"] { await q.enqueue(item(id)) }
        let sent = await q.flush()
        XCTAssertEqual(sent, 1)
        let ids = await q.pending.map(\.deliveryId)
        XCTAssertEqual(ids, ["b", "c"])
    }

    func testTransient4xxStopsAndKeeps() async {
        let q = CompletionQueue(fileURL: url) { _ in throw APIError.http(status: 429, code: nil) }
        await q.enqueue(item("a"))
        await q.enqueue(item("b"))
        let sent = await q.flush()
        XCTAssertEqual(sent, 0)
        let count = await q.pending.count
        XCTAssertEqual(count, 2)
    }

    func testCreatesMissingDirectory() async {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("qdir-\(UUID().uuidString)")
        let file = dir.appendingPathComponent("q.json")
        defer { try? FileManager.default.removeItem(at: dir) }
        let q = CompletionQueue(fileURL: file) { _ in }
        await q.enqueue(item("a"))
        let reloaded = await CompletionQueue(fileURL: file) { _ in }.pending
        XCTAssertEqual(reloaded.count, 1)
    }

    func testCorruptFileStartsEmpty() async throws {
        try Data("not json".utf8).write(to: url)
        let q = CompletionQueue(fileURL: url) { _ in }
        let pending = await q.pending
        XCTAssertTrue(pending.isEmpty)
    }

    func testConcurrentFlushDoesNotDoubleSend() async {
        let rec = Recorder()
        let q = CompletionQueue(fileURL: url) { p in
            rec.add(p.deliveryId)
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        await q.enqueue(item("a"))
        async let first = q.flush()
        async let second = q.flush()
        let total = await first + second
        XCTAssertEqual(total, 1)
        XCTAssertEqual(rec.all, ["a"])
    }

    func testEnqueueDuringFlushIsSentBySameFlush() async {
        let rec = Recorder()
        let q = CompletionQueue(fileURL: url) { p in
            rec.add(p.deliveryId)
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        await q.enqueue(item("a"))
        async let first = q.flush()
        try? await Task.sleep(nanoseconds: 30_000_000)
        await q.enqueue(item("b"))
        let sent = await first
        XCTAssertEqual(sent, 2)
        XCTAssertEqual(rec.all, ["a", "b"])
        let pending = await q.pending
        XCTAssertTrue(pending.isEmpty)
    }

    func testClearRemovesItemsAndFile() async {
        let q = CompletionQueue(fileURL: url) { _ in throw URLError(.notConnectedToInternet) }
        await q.enqueue(item("a"))
        await q.clear()
        let pending = await q.pending
        XCTAssertTrue(pending.isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: url.path))
    }
}
