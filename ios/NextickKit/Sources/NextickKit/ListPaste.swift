import Foundation

/// Splits pasted text (memo/Excel) into list rows. Delimiter is decided once for the whole paste.
public enum ListPaste {
    public enum Issue: Equatable, Sendable {
        case missing(column: String)
        case duplicate
    }

    public struct PasteRow: Equatable, Sendable {
        public var fields: [String]
        public var issue: Issue?
    }

    public static func parse(_ text: String, columns: [String], required: Int,
                             existingFirstFields: Set<String> = []) -> [PasteRow] {
        let lines = text.components(separatedBy: .newlines).filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
        let delimiter: Character = lines.contains { $0.contains("\t") } ? "\t" : lines.contains { $0.contains("|") } ? "|" : ","
        var seen = Set(existingFirstFields.map(normalize))
        return lines.map { line in
            var pieces = line.split(separator: delimiter, omittingEmptySubsequences: false).map(String.init)
            if pieces.count > columns.count {
                let tail = pieces[(columns.count - 1)...].joined(separator: String(delimiter))
                pieces = Array(pieces[..<(columns.count - 1)]) + [tail]
            }
            while pieces.count < columns.count { pieces.append("") }
            let fields = pieces.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            var issue: Issue?
            if let i = (0..<min(required, columns.count)).first(where: { fields[$0].isEmpty }) {
                issue = .missing(column: columns[i])
            }
            let key = normalize(fields[0])
            if !key.isEmpty {
                if seen.contains(key) { if issue == nil { issue = .duplicate } } else { seen.insert(key) }
            }
            return PasteRow(fields: fields, issue: issue)
        }
    }

    private static func normalize(_ s: String) -> String {
        s.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }
}
