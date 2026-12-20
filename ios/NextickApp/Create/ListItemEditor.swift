import NextickKit
import SwiftUI

/// ㊹ 항목 하나 추가. One input per column of the chosen format; also edits an existing item or a pasted row.
struct ListItemEditor: View {
    let format: ListFormat
    let columns: [String]
    let title: LocalizedStringKey
    /// Shows `저장하고 다음 항목` (adding new items while there is room).
    let canAddNext: Bool
    let onSave: ([String]) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var fields: [String]
    @FocusState private var focused: Int?

    init(format: ListFormat, columns: [String], fields: [String] = [], title: LocalizedStringKey = "항목 추가",
         canAddNext: Bool = false, onSave: @escaping ([String]) -> Void) {
        self.format = format
        self.columns = columns
        self.title = title
        self.canAddNext = canAddNext
        self.onSave = onSave
        _fields = State(initialValue: columns.indices.map { $0 < fields.count ? fields[$0] : "" })
    }

    private var canSave: Bool {
        (0..<min(format.requiredCount, columns.count)).allSatisfy { CreateStore.filled(fields[$0]) }
    }

    var body: some View {
        NavigationStack {
            Form {
                ForEach(columns.indices, id: \.self) { i in
                    Section {
                        TextField(text: $fields[i]) { Text(verbatim: columns[i]) }
                            .focused($focused, equals: i)
                            .limit($fields[i], CreateLimit.field)
                    } header: {
                        if i < format.requiredCount {
                            Text(verbatim: columns[i])
                        } else {
                            Text("\(columns[i]) (선택)")
                        }
                    }
                }
                Section("미리보기") {
                    preview
                }
                if canAddNext {
                    Section {
                        Button { saveAndNext() } label: {
                            Text("저장하고 다음 항목")
                                .font(.system(size: 17, weight: .bold))
                                .foregroundStyle(.white)
                                .frame(maxWidth: .infinity, minHeight: 50)
                                .background(Theme.accent.opacity(canSave ? 1 : 0.4), in: RoundedRectangle(cornerRadius: 14))
                        }
                        .buttonStyle(.plain)
                        .disabled(!canSave)
                    }
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets())
                }
            }
            .createFormStyle()
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("취소") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("저장") { onSave(fields); dismiss() }.disabled(!canSave)
                }
            }
            .onAppear { focused = 0 }
        }
        .tint(Theme.link)
        .preferredColorScheme(.dark)
    }

    private var preview: some View {
        let text = ListFormat.itemText(format, fields)
        return VStack(alignment: .leading, spacing: 4) {
            Text("📖 알림").font(.system(size: 13)).foregroundStyle(Theme.tertiaryText)
            Text(verbatim: text.title).font(.system(size: 16, weight: .bold))
            if !text.body.isEmpty {
                Text(verbatim: text.body).font(.system(size: 14)).foregroundStyle(Theme.secondaryText)
            }
        }
        .padding(.vertical, 4)
    }

    private func saveAndNext() {
        onSave(fields)
        fields = columns.map { _ in "" }
        focused = 0
    }
}

#if DEBUG
#Preview("㊹ 항목 하나 추가 · 단어장") {
    ListItemEditor(format: .vocab, columns: ListFormat.vocab.presetColumns ?? [],
                   fields: ["deadline", "마감 기한", "The deadline is next Friday."], canAddNext: true) { _ in }
}

#Preview("㊹ 항목 하나 추가 · 빈 칸 (저장 꺼짐)") {
    ListItemEditor(format: .vocab, columns: ListFormat.vocab.presetColumns ?? [], canAddNext: true) { _ in }
}
#endif
