import Foundation

public struct PendingCompletion: Codable, Equatable, Sendable {
    public let deliveryId: String
    public let source: CompletionSource
    public let completedAt: Date

    public init(deliveryId: String, source: CompletionSource, completedAt: Date) {
        self.deliveryId = deliveryId
        self.source = source
        self.completedAt = completedAt
    }
}

/// Completions that could not reach the server yet, persisted to a JSON file.
public actor CompletionQueue {
    private let fileURL: URL
    private let send: @Sendable (PendingCompletion) async throws -> Void
    private var items: [PendingCompletion]
    private var flushing = false

    public init(fileURL: URL, send: @escaping @Sendable (PendingCompletion) async throws -> Void) {
        self.fileURL = fileURL
        self.send = send
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        self.items = (try? Data(contentsOf: fileURL)).flatMap { try? decoder.decode([PendingCompletion].self, from: $0) } ?? []
    }

    public var pending: [PendingCompletion] { items }

    public func enqueue(_ item: PendingCompletion) {
        guard !items.contains(where: { $0.deliveryId == item.deliveryId }) else { return }
        items.append(item)
        persist()
    }

    /// Drops everything, including the file (sign-out).
    public func clear() {
        items = []
        try? FileManager.default.removeItem(at: fileURL)
    }

    /// Sends in order. Returns how many were sent. A 4xx answer drops the item; any other error stops the flush.
    /// Items enqueued while a flush is running are sent by that same flush.
    public func flush() async -> Int {
        guard !flushing else { return 0 }
        flushing = true
        defer { flushing = false }
        var sent = 0
        while let item = items.first {
            do {
                try await send(item)
                sent += 1
            } catch APIError.http(let status, _, _) where (400..<500).contains(status) && status != 408 && status != 429 {
                // Rejected for good (408/429 are transient and fall through to stop); retrying would never succeed.
            } catch {
                break
            }
            items.removeAll { $0.deliveryId == item.deliveryId }
            persist()
        }
        return sent
    }

    private func persist() {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        try? FileManager.default.createDirectory(at: fileURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        if let data = try? encoder.encode(items) { try? data.write(to: fileURL, options: .atomic) }
    }
}
