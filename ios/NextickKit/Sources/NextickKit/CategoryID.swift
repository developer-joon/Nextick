import Foundation
import CryptoKit

public enum CategoryID {
    /// "nt." + first 12 hex chars of sha256(NFC(trim(label))). Must match server/src/push/category.ts.
    public static func make(for label: String) -> String {
        let normalized = label.trimmingCharacters(in: .whitespacesAndNewlines).precomposedStringWithCanonicalMapping
        let digest = SHA256.hash(data: Data(normalized.utf8))
        let hex = digest.map { String(format: "%02x", $0) }.joined()
        return "nt." + hex.prefix(12)
    }
}
