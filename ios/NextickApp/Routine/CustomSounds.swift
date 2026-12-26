import Foundation

/// Sounds the user imported. Files and names stay on this iPhone; the server only gets the ids.
enum CustomSounds {
    struct Item: Codable, Identifiable, Hashable {
        let id: String
        var name: String
    }

    static let maxCount = 50 // server limit
    private static let key = "customSounds"

    /// iOS looks for notification sounds here as well as in the app bundle.
    private static var folder: URL {
        FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask)[0].appendingPathComponent("Sounds")
    }

    static func file(for id: String) -> URL { folder.appendingPathComponent("\(id).caf") }

    /// Only sounds whose file is really here.
    static var all: [Item] {
        guard let data = UserDefaults.standard.data(forKey: key),
              let items = try? JSONDecoder().decode([Item].self, from: data) else { return [] }
        return items.filter { FileManager.default.fileExists(atPath: file(for: $0.id).path) }
    }

    static func add(_ converted: URL, name: String) throws -> Item {
        let item = Item(id: "my-" + UUID().uuidString.lowercased(), name: name)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try FileManager.default.moveItem(at: converted, to: file(for: item.id))
        save(all + [item])
        return item
    }

    static func remove(_ item: Item) {
        try? FileManager.default.removeItem(at: file(for: item.id))
        save(all.filter { $0.id != item.id })
    }

    private static func save(_ items: [Item]) {
        UserDefaults.standard.set(try? JSONEncoder().encode(items), forKey: key)
    }
}
