import NextickKit
import SwiftUI
import UIKit

/// ㊺ 한 번에 넣기. Rows are parsed from the text; fixing or deleting a row rewrites the text tab-separated.
struct ListPasteView: View {
    let format: ListFormat
    let columns: [String]
    /// First fields of items already in the list, for the duplicate check.
    let existingFirstFields: Set<String>
    /// How many more items fit under the 1000-item limit.
    let room: Int
    let onAdd: ([[String]]) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var text: String
    @State private var fixing: FixTarget?

    private struct FixTarget: Identifiable { let id: Int }

    init(format: ListFormat, columns: [String], existingFirstFields: Set<String>, room: Int,
         text: String = "", onAdd: @escaping ([[String]]) -> Void) {
        self.format = format
        self.columns = columns
        self.existingFirstFields = existingFirstFields
        self.room = room
        self.onAdd = onAdd
        _text = State(initialValue: text)
    }

    private var rows: [ListPaste.PasteRow] {
        ListPaste.parse(text, columns: columns, required: format.requiredCount, existingFirstFields: existingFirstFields)
    }

    var body: some View {
        let rows = rows
        let ready = rows.filter { $0.issue == nil }
        NavigationStack {
            List {
                Section {
                    Button { if let s = UIPasteboard.general.string { text = s } } label: {
                        Text("📋 붙여넣기").frame(maxWidth: .infinity)
                    }
                    .foregroundStyle(Theme.link)
                    TextEditor(text: $text)
                        .font(.system(size: 14))
                        .frame(minHeight: 100, maxHeight: 180)
                        .scrollContentBackground(.hidden)
                } header: {
                    Text("메모나 엑셀에서 복사해 붙여넣으면 칸을 알아서 나눠요.")
                        .textCase(nil)
                } footer: {
                    if ready.count > room {
                        Text("최대 \(CreateLimit.listItems)개까지 넣을 수 있어요. 앞의 \(room)개만 들어가요.")
                    }
                }
                if !rows.isEmpty {
                    Section {
                        tableRow(columns.map { Text(verbatim: $0).bold() })
                        ForEach(rows.indices, id: \.self) { i in
                            row(rows[i], at: i)
                        }
                    } header: {
                        Text("미리보기 · \(rows.count)개 중 \(ready.count)개 준비됨")
                    }
                }
            }
            .createFormStyle()
            .navigationTitle("한 번에 넣기")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("취소") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("추가") {
                        onAdd(ready.prefix(room).map(\.fields))
                        dismiss()
                    }
                    .disabled(ready.isEmpty || room <= 0)
                }
            }
            .sheet(item: $fixing) { target in
                ListItemEditor(format: format, columns: columns, fields: rows[target.id].fields, title: "항목 고치기") {
                    var fixed = rows
                    fixed[target.id].fields = $0
                    text = Self.text(fixed)
                }
            }
        }
        .tint(Theme.link)
        .preferredColorScheme(.dark)
    }

    @ViewBuilder private func row(_ row: ListPaste.PasteRow, at index: Int) -> some View {
        switch row.issue {
        case nil:
            tableRow(row.fields.enumerated().map { i, field in
                Text(verbatim: field).foregroundStyle(i < format.requiredCount ? .white : Theme.secondaryText)
            })
        case let .missing(column)?:
            issueRow(row, message: Text("\(column)\(Self.subjectParticle(column)) 비어 있어요"), action: "고치기") {
                fixing = FixTarget(id: index)
            }
        case .duplicate?:
            issueRow(row, message: Text("중복이에요"), action: "지우기") {
                var kept = rows
                kept.remove(at: index)
                text = Self.text(kept)
            }
        }
    }

    private func tableRow(_ cells: [Text]) -> some View {
        HStack(spacing: 8) {
            ForEach(cells.indices, id: \.self) { i in
                cells[i].lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .font(.system(size: 13))
    }

    private func issueRow(_ row: ListPaste.PasteRow, message: Text, action: LocalizedStringKey,
                          perform: @escaping () -> Void) -> some View {
        HStack(spacing: 8) {
            Text(verbatim: row.fields.first ?? "").lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
            message.foregroundStyle(Theme.destructive).lineLimit(1)
            Button(action, action: perform)
                .buttonStyle(.borderless)
                .foregroundStyle(Theme.link)
        }
        .font(.system(size: 13))
        .listRowBackground(Theme.surface.overlay(Rectangle().strokeBorder(Theme.destructive, lineWidth: 1)))
    }

    /// Rows back to text, one per line, tab-separated, so the parser reads the same fields.
    private static func text(_ rows: [ListPaste.PasteRow]) -> String {
        rows.map { $0.fields.joined(separator: "\t") }.joined(separator: "\n")
    }

    /// 이 after a final consonant (받침), 가 otherwise. A non-Hangul last character takes 이.
    static func subjectParticle(_ word: String) -> String {
        guard let last = word.unicodeScalars.last, (0xAC00...0xD7A3).contains(last.value) else { return "이" }
        return (last.value - 0xAC00) % 28 != 0 ? "이" : "가"
    }
}

#if DEBUG
#Preview("㊺ 한 번에 넣기 · 탭") {
    ListPasteView(format: .vocab, columns: ListFormat.vocab.presetColumns ?? [], existingFirstFields: [], room: 1000,
                  text: "deadline\t마감 기한\tThe deadline is next Friday.\nagree\t동의하다\t\nreceipt\t\t\nagree\t동의\t") { _ in }
}

#Preview("㊺ 한 번에 넣기 · 쉼표") {
    ListPasteView(format: .vocab, columns: ListFormat.vocab.presetColumns ?? [], existingFirstFields: ["deadline"], room: 1000,
                  text: "budget, 예산, We need a budget, a big one.\nagree, 동의하다, I agree with you.\nreceipt,\nagree, 동의\ndeadline, 마감 기한") { _ in }
}
#endif
