import NextickKit
import SwiftUI

/// ④ 루틴 수정. Sends only the fields that changed.
struct RoutineEditView: View {
    let detail: RoutineDetail
    let session: SessionStore
    var onSaved: (RoutineDetail) -> Void = { _ in }
    /// "루틴 삭제" at the bottom; the caller closes this sheet and shows ⑤.
    var onDelete: () -> Void = {}

    struct DraftItem: Identifiable {
        let id = UUID()
        /// `nil` for a step added here.
        var itemID: String?
        var title: String
        var offsetDays: Int
        var body: String?
        var buttonLabel: String?
    }

    @Environment(\.dismiss) private var dismiss
    @State private var name: String
    @State private var buttonLabel: String
    /// Base date (date kind) or start date.
    @State private var day: Date
    @State private var notifyTime: Date
    @State private var items: [DraftItem]
    @State private var interval: Int
    @State private var count: Int
    @State private var cycleTitle: String
    @State private var cycleBody: String
    @State private var perDay: Int
    @State private var sendMode: SendMode
    @State private var isSaving = false
    @State private var errorMessage: LocalizedStringKey?

    private let originalItems: [DraftItem]

    init(detail: RoutineDetail, session: SessionStore,
         onSaved: @escaping (RoutineDetail) -> Void = { _ in }, onDelete: @escaping () -> Void = {}) {
        self.detail = detail
        self.session = session
        self.onSaved = onSaved
        self.onDelete = onDelete
        let original = Self.items(of: detail)
        originalItems = original
        _name = State(initialValue: detail.name)
        _buttonLabel = State(initialValue: detail.buttonLabel)
        let dayString = detail.kind == .date ? detail.baseDate : detail.startDate
        _day = State(initialValue: dayString.flatMap(DayFormat.parse) ?? Date())
        let minutes = DayFormat.minutes(of: detail.notifyTime)
        _notifyTime = State(initialValue: Calendar.current.date(
            bySettingHour: minutes / 60, minute: minutes % 60, second: 0, of: Date()) ?? Date())
        _items = State(initialValue: original)
        _interval = State(initialValue: detail.cycle?.interval ?? 1)
        _count = State(initialValue: detail.cycle?.count ?? 1)
        _cycleTitle = State(initialValue: detail.cycle?.title ?? "")
        _cycleBody = State(initialValue: detail.cycle?.body ?? "")
        _perDay = State(initialValue: detail.list?.perDay ?? 1)
        _sendMode = State(initialValue: detail.list?.sendMode ?? .each)
    }

    /// Date-kind steps. A unit key is `item:<routine_items.id>`; body and button label are sent back
    /// only when they differ from what the server would fill in anyway.
    static func items(of detail: RoutineDetail) -> [DraftItem] {
        guard detail.kind == .date else { return [] }
        return detail.units.filter { $0.unitKey.hasPrefix("item:") }.map { u in
            DraftItem(itemID: String(u.unitKey.dropFirst("item:".count)), title: u.title, offsetDays: u.offsetDays ?? 0,
                      body: u.body == u.title ? nil : u.body,
                      buttonLabel: u.buttonLabel == detail.buttonLabel ? nil : u.buttonLabel)
        }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("이름") {
                    TextField("이름", text: $name)
                }
                Section(detail.kind == .date ? LocalizedStringKey("기준 날짜 (D-day)") : LocalizedStringKey("시작일")) {
                    DatePicker(selection: $day, displayedComponents: .date) {
                        if detail.kind == .date { Text(verbatim: detail.dateLabel ?? String(localized: "기준 날짜")) } else { Text("시작일") }
                    }
                }
                Section("알림 시간") {
                    DatePicker("기본 알림", selection: $notifyTime, displayedComponents: .hourAndMinute)
                }
                Section("버튼 문구") {
                    TextField("완료", text: $buttonLabel)
                }
                switch detail.kind {
                case .date: stepsSection
                case .cycle: cycleSection
                case .list: listSection
                }
                if let errorMessage {
                    Section { Text(errorMessage).foregroundStyle(.red) }
                }
                Section {
                    Button("루틴 삭제", role: .destructive) { onDelete() }
                        .frame(maxWidth: .infinity)
                }
            }
            .scrollContentBackground(.hidden)
            .background(Theme.background)
            .navigationTitle("루틴 수정")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("취소") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if isSaving { ProgressView() } else {
                        Button("저장") { Task { await save() } }.disabled(!canSave)
                    }
                }
            }
        }
        .tint(Theme.link)
        .preferredColorScheme(.dark)
        .interactiveDismissDisabled(isSaving)
    }

    private var stepsSection: some View {
        Section {
            ForEach($items) { $item in
                HStack {
                    TextField("단계 이름", text: $item.title)
                    Stepper(value: $item.offsetDays, in: 0...3650) {
                        Text(verbatim: RoutineFormat.dday(item.offsetDays))
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundStyle(Theme.link)
                            .frame(maxWidth: .infinity, alignment: .trailing)
                    }
                    .fixedSize()
                }
            }
            .onDelete { items.remove(atOffsets: $0) }
            .onMove { items.move(fromOffsets: $0, toOffset: $1) }
            Button { items.append(DraftItem(title: "", offsetDays: 0)) } label: { Label("단계 추가", systemImage: "plus") }
        } header: {
            HStack { Text("단계"); Spacer(); EditButton().textCase(nil) }
        }
    }

    private var cycleSection: some View {
        Section("주기") {
            Stepper(value: $interval, in: 1...365) { Text(intervalText) }
            Stepper(value: $count, in: 1...1200) { Text("\(count)회") }
            TextField("알림 제목", text: $cycleTitle)
            TextField("알림 내용", text: $cycleBody, axis: .vertical)
        }
    }

    private var intervalText: LocalizedStringKey {
        switch detail.cycle?.unit {
        case "month": "\(interval)개월마다"
        case "week": "\(interval)주마다"
        default: "\(interval)일마다"
        }
    }

    private var listSection: some View {
        Section("보내는 방식") {
            Stepper("하루 \(perDay)개", value: $perDay, in: 1...100)
            Picker("보내는 방식", selection: $sendMode) {
                Text("하나씩").tag(SendMode.each)
                Text("묶어서").tag(SendMode.bundle)
            }
            .pickerStyle(.segmented)
        }
    }

    // MARK: - Save

    private static func trimmed(_ s: String) -> String { s.trimmingCharacters(in: .whitespacesAndNewlines) }

    private var canSave: Bool {
        !isSaving && !Self.trimmed(name).isEmpty && !Self.trimmed(buttonLabel).isEmpty
            && (detail.kind != .date || (!items.isEmpty && items.allSatisfy { !Self.trimmed($0.title).isEmpty }))
            && (detail.kind != .cycle || !Self.trimmed(cycleTitle).isEmpty)
    }

    private func itemKey(_ items: [DraftItem]) -> [String] {
        items.map { "\($0.itemID ?? "new")|\(Self.trimmed($0.title))|\($0.offsetDays)" }
    }

    /// `nil` when nothing changed.
    func edit() -> RoutineEdit? {
        var e = RoutineEdit()
        var changed = false
        func change(_ apply: () -> Void) { apply(); changed = true }

        let newName = Self.trimmed(name)
        if newName != detail.name { change { e.name = newName } }
        let newLabel = Self.trimmed(buttonLabel)
        if newLabel != detail.buttonLabel { change { e.buttonLabel = newLabel } }
        let dayString = StartRoutineSheet.dayString(day)
        if detail.kind == .date {
            if dayString != detail.baseDate { change { e.baseDate = dayString } }
        } else if dayString != detail.startDate {
            change { e.startDate = dayString }
        }
        let time = StartRoutineSheet.timeString(notifyTime)
        if time != detail.notifyTime { change { e.notifyTime = time } }
        if e.baseDate != nil || e.startDate != nil || e.notifyTime != nil { e.timeZone = TimeZone.current.identifier }

        switch detail.kind {
        case .date:
            if itemKey(items) != itemKey(originalItems) {
                change {
                    e.items = items.map {
                        RoutineEdit.Item(id: $0.itemID, title: Self.trimmed($0.title), body: $0.body,
                                         offsetDays: $0.offsetDays, buttonLabel: $0.buttonLabel)
                    }
                }
            }
        case .cycle:
            var c = RoutineEdit.Cycle()
            var cycleChanged = false
            if interval != detail.cycle?.interval { c.interval = interval; cycleChanged = true }
            if count != detail.cycle?.count { c.count = count; cycleChanged = true }
            let title = Self.trimmed(cycleTitle)
            if title != (detail.cycle?.title ?? "") { c.title = title; cycleChanged = true }
            if cycleBody != (detail.cycle?.body ?? "") { c.body = cycleBody; cycleChanged = true }
            if cycleChanged { change { e.cycle = c } }
        case .list:
            var l = RoutineEdit.List()
            var listChanged = false
            if perDay != detail.list?.perDay { l.perDay = perDay; listChanged = true }
            if sendMode != detail.list?.sendMode { l.sendMode = sendMode; listChanged = true }
            if listChanged { change { e.list = l } }
        }
        return changed ? e : nil
    }

    private func save() async {
        guard let edit = edit() else { dismiss(); return }
        errorMessage = nil
        isSaving = true
        defer { isSaving = false }
        do {
            let fresh = try await session.call { try await $0.editRoutine(id: detail.id, edit) }
            onSaved(fresh)
            dismiss()
        } catch APIError.http(400, _) {
            errorMessage = "입력값을 확인해 주세요."
        } catch APIError.http(409, _) {
            errorMessage = "이미 끝난 루틴이에요."
        } catch {
            if error is CancellationError { return }
            errorMessage = "저장하지 못했어요. 다시 시도해 주세요."
        }
    }
}

#if DEBUG
#Preview("수정 · 날짜") { RoutineEditView(detail: SampleData.dateDetail, session: .shared) }
#Preview("수정 · 주기") { RoutineEditView(detail: SampleData.cycleDetail, session: .shared) }
#Preview("수정 · 목록") { RoutineEditView(detail: SampleData.listDetail, session: .shared) }
#endif
