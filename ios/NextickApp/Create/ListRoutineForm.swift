import NextickKit
import SwiftUI

/// ⑱ 만들기 2: 목록형.
struct ListRoutineForm: View {
    @Bindable var store: CreateStore
    @State private var sheet: ListItemSheet?
    @State private var pendingFormat: ListFormat?
    @State private var pendingColumn: Int?

    private static let previewCount = 3
    private static let formats: [(ListFormat, String)] = [
        (.vocab, String(localized: "🔤 단어장")), (.sentence, String(localized: "💬 문장")),
        (.exercise, String(localized: "💪 운동")), (.custom, String(localized: "✏️ 직접")),
    ]

    var body: some View {
        let draft = store.listDraft
        Form {
            CreateNameSection(store: store)
            Section("어떤 목록인가요?") {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(Self.formats, id: \.0) { format, title in
                            Chip(title: title, isOn: draft.format == format) { choose(format) }
                        }
                    }
                }
            }
            if draft.format == .custom { columnsSection }
            Section {
                ForEach(Array(draft.items.prefix(Self.previewCount).enumerated()), id: \.offset) { i, fields in
                    Button { sheet = .edit(i) } label: { ListItemRow(fields: fields) }
                        .buttonStyle(.plain)
                }
                if draft.items.count > Self.previewCount {
                    NavigationLink {
                        ListItemsView(store: store)
                    } label: {
                        Text("+ \(draft.items.count - Self.previewCount)개 더보기").foregroundStyle(Theme.link)
                    }
                }
                HStack(spacing: 8) {
                    addButton("＋ 하나 추가") { sheet = .add }
                    addButton("📋 한 번에 넣기") { sheet = .paste }
                }
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets())
            } header: {
                Text("항목 \(draft.items.count)개")
            } footer: {
                BannedNote(store: store, field: "list")
            }
            Section {
                NavigationLink {
                    ListSendSettings(store: store)
                } label: {
                    if draft.sendMode == .each {
                        Text("하루 \(draft.perDay)개 · 항목마다")
                    } else {
                        Text("하루 \(draft.perDay)개 · 묶음")
                    }
                }
                NavigationLink {
                    ButtonLabelEditor(store: store)
                } label: {
                    LabeledContent("버튼 문구") { Text(verbatim: draft.buttonLabel) }
                }
            } header: {
                Text("기본 설정")
            } footer: {
                BannedNote(store: store, field: "buttonLabel")
            }
        }
        .createFormStyle()
        .listItemSheet($sheet, store: store)
        .alert("항목이 모두 지워져요", isPresented: Binding(get: { pendingFormat != nil }, set: { if !$0 { pendingFormat = nil } }),
               presenting: pendingFormat) { format in
            Button("바꾸기", role: .destructive) { store.setListFormat(format) }
            Button("취소", role: .cancel) {}
        }
        .alert("이 칸의 내용이 모두 지워져요", isPresented: Binding(get: { pendingColumn != nil }, set: { if !$0 { pendingColumn = nil } }),
               presenting: pendingColumn) { column in
            Button("지우기", role: .destructive) { store.removeListColumn(at: column) }
            Button("취소", role: .cancel) {}
        }
    }

    private var columnsSection: some View {
        Section("칸 이름") {
            ForEach(store.listDraft.columns.indices, id: \.self) { i in
                HStack {
                    TextField(i == 0 ? LocalizedStringKey("첫 칸 (필수)") : LocalizedStringKey("칸 이름"), text: $store.listDraft.columns[i])
                        .limit($store.listDraft.columns[i], CreateLimit.column)
                    if i > 0 {
                        Button { removeColumn(i) } label: {
                            Image(systemName: "minus.circle.fill").foregroundStyle(Theme.destructive)
                        }
                        .accessibilityLabel("칸 지우기")
                        .buttonStyle(.borderless)
                    }
                }
            }
            if store.listDraft.columns.count < 3 {
                Button("＋ 칸 추가") { store.addListColumn() }.foregroundStyle(Theme.link)
            }
        }
    }

    private func addButton(_ title: LocalizedStringKey, action: @escaping () -> Void) -> some View {
        let enabled = store.canAddListItems
        return Button(action: action) {
            Text(title)
                .font(.system(size: 15, weight: .bold))
                .foregroundStyle(.white)
                .frame(maxWidth: .infinity, minHeight: 44)
                .background(Theme.secondaryButton.opacity(enabled ? 1 : 0.5), in: RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(.borderless)
        .disabled(!enabled)
    }

    /// Asks first when any item has text in that column.
    private func removeColumn(_ index: Int) {
        let filled = store.listDraft.items.contains { index < $0.count && CreateStore.filled($0[index]) }
        if filled { pendingColumn = index } else { store.removeListColumn(at: index) }
    }

    private func choose(_ format: ListFormat) {
        guard format != store.listDraft.format else { return }
        if store.listDraft.items.isEmpty { store.setListFormat(format) } else { pendingFormat = format }
    }
}

/// `첫 칸 / 둘째 칸 ›`.
private struct ListItemRow: View {
    let fields: [String]

    var body: some View {
        HStack(spacing: 10) {
            Text(verbatim: fields.first ?? "").font(.system(size: 15, weight: .bold)).lineLimit(1)
            Spacer()
            if fields.count > 1 {
                Text(verbatim: fields[1]).font(.system(size: 14)).foregroundStyle(Theme.secondaryText).lineLimit(1)
            }
            Image(systemName: "chevron.right").font(.system(size: 12)).foregroundStyle(Theme.tertiaryText)
        }
        .contentShape(Rectangle())
    }
}

/// All items: swipe to delete, `편집` to drag into order, tap to edit.
private struct ListItemsView: View {
    @Bindable var store: CreateStore
    @State private var sheet: ListItemSheet?

    var body: some View {
        List {
            ForEach(store.listDraft.items.indices, id: \.self) { i in
                Button { sheet = .edit(i) } label: { ListItemRow(fields: store.listDraft.items[i]) }
                    .buttonStyle(.plain)
            }
            .onDelete { store.deleteListItems(at: $0) }
            .onMove { store.moveListItems(from: $0, to: $1) }
        }
        .createFormStyle()
        .navigationTitle("항목 \(store.listDraft.items.count)개")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { EditButton() }
        .listItemSheet($sheet, store: store)
    }
}

private enum ListItemSheet: Identifiable {
    case add, paste, edit(Int)
    var id: String {
        switch self {
        case .add: "add"
        case .paste: "paste"
        case let .edit(i): "edit-\(i)"
        }
    }
}

private extension View {
    func listItemSheet(_ sheet: Binding<ListItemSheet?>, store: CreateStore) -> some View {
        self.sheet(item: sheet) { which in
            let draft = store.listDraft
            let columns = store.listColumns.map(CreateStore.trimmed)
            switch which {
            case .add:
                ListItemEditor(format: draft.format, columns: columns, canAddNext: store.listRoom > 1) {
                    store.addListItems([$0])
                }
            case .paste:
                ListPasteView(format: draft.format, columns: columns,
                              existingFirstFields: Set(draft.items.compactMap(\.first)),
                              room: store.listRoom) { store.addListItems($0) }
            case let .edit(i):
                if draft.items.indices.contains(i) {
                    ListItemEditor(format: draft.format, columns: columns, fields: draft.items[i], title: "항목 수정") {
                        store.updateListItem(at: i, $0)
                    }
                }
            }
        }
    }
}

/// 하루 개수와 보내는 방식. The notify time is asked when the routine starts.
private struct ListSendSettings: View {
    @Bindable var store: CreateStore

    var body: some View {
        Form {
            Section {
                Stepper("하루 \(store.listDraft.perDay)개", value: $store.listDraft.perDay, in: CreateLimit.perDay)
            }
            Section("보내는 방식") {
                Picker("보내는 방식", selection: $store.listDraft.sendMode) {
                    Text("항목마다 알림").tag(SendMode.each)
                    Text("하루 한 번 묶음").tag(SendMode.bundle)
                }
                .pickerStyle(.inline)
                .labelsHidden()
            }
        }
        .createFormStyle()
        .navigationTitle("기본 설정")
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct ButtonLabelEditor: View {
    @Bindable var store: CreateStore

    var body: some View {
        Form {
            Section {
                TextField("완료", text: $store.listDraft.buttonLabel)
                    .limit($store.listDraft.buttonLabel, CreateLimit.buttonLabel)
            } footer: {
                BannedNote(store: store, field: "buttonLabel")
            }
        }
        .createFormStyle()
        .navigationTitle("버튼 문구")
        .navigationBarTitleDisplayMode(.inline)
    }
}

#if DEBUG
#Preview("⑱ 목록형") {
    CreateFlowView(session: .shared, routines: RoutineStore(loadRoutines: { [] }, loadRecommended: { [] }),
                   store: .preview(step: .form, kind: .list))
}

#Preview("⑱ 목록형 · 빈 상태 (다음 꺼짐)") {
    CreateFlowView(session: .shared, routines: RoutineStore(loadRoutines: { [] }, loadRecommended: { [] }),
                   store: { let s = CreateStore.preview(step: .form); s.kind = .list; return s }())
}

#Preview("⑱ 목록형 · 직접") {
    CreateFlowView(session: .shared, routines: RoutineStore(loadRoutines: { [] }, loadRecommended: { [] }),
                   store: {
                       let s = CreateStore.preview(step: .form); s.kind = .list; s.name = "오늘의 명언"
                       s.listDraft.format = .custom; s.listDraft.columns = ["명언", "인물"]
                       s.listDraft.items = [["아는 것이 힘이다", "베이컨"]]
                       return s
                   }())
}
#endif
