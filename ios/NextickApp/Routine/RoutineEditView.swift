import ActivityKit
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

    /// ④ 데이터 설정 of one workflow: the `받는 사람이 고름` codes, the threshold and the condition switch.
    struct DataDraft: Identifiable {
        let workflow: RoutineWorkflow
        var id: String { workflow.target }
        /// Pick input name → code. A parent change removes its children until they are picked again.
        var codes: [String: String]
        var names: [String: String] = [:]
        var thresholdText: String
        var conditionEnabled: Bool

        init(_ w: RoutineWorkflow) {
            workflow = w
            codes = Self.pickCodes(w)
            thresholdText = w.condition.map { WorkflowEditorView.format($0.threshold) } ?? ""
            conditionEnabled = w.condition?.enabled ?? false
        }

        static func pickCodes(_ w: RoutineWorkflow) -> [String: String] {
            Dictionary(uniqueKeysWithValues: w.inputs.compactMap { i in i.mode == .pick ? i.code.map { (i.name, $0) } : nil })
        }

        var pickInputs: [RoutineWorkflowInput] { workflow.inputs.filter { $0.mode == .pick } }
        var complete: Bool { pickInputs.allSatisfy { codes[$0.name] != nil } }

        /// Grades are 1~4; `nil` when the text isn't a valid threshold.
        func threshold(grade: Bool) -> Double? {
            guard let v = Double(thresholdText.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: ",", with: "")), v.isFinite else { return nil }
            if grade { return (1...4).contains(v) && v == v.rounded() ? v : nil }
            return v
        }

        /// Only what changed; `nil` when nothing did.
        func edit(grade: Bool) -> WorkflowEdit? {
            var e = WorkflowEdit(target: workflow.target)
            if codes != Self.pickCodes(workflow) { e.inputs = codes }
            if let c = workflow.condition {
                if let t = threshold(grade: grade), t != c.threshold { e.threshold = t }
                if conditionEnabled != c.enabled { e.conditionEnabled = conditionEnabled }
            }
            return e.inputs == nil && e.threshold == nil && e.conditionEnabled == nil ? nil : e
        }
    }

    @Environment(\.dismiss) private var dismiss
    @State private var name: String
    @State private var buttonLabel: String
    /// `RoutineSound` raw value, `nil` = default. Kept as a string so an unknown id survives an unrelated edit.
    @State private var sound: String?
    @State private var live: Bool
    @State private var liveAllowed = ActivityAuthorizationInfo().areActivitiesEnabled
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
    @State private var weekdays: Set<Int>
    @State private var skipHolidays: Bool
    @State private var dataDrafts: [DataDraft]
    @State private var sources: [DataSourceInfo] = []
    @State private var sourcesFailed = false
    @State private var isSaving = false
    @State private var errorMessage: LocalizedStringKey?

    private let originalItems: [DraftItem]
    private let loadSources: @MainActor () async throws -> [DataSourceInfo]
    private let loadOptions: DataOptionsLoader

    init(detail: RoutineDetail, session: SessionStore,
         onSaved: @escaping (RoutineDetail) -> Void = { _ in }, onDelete: @escaping () -> Void = {},
         loadSources: @escaping @MainActor () async throws -> [DataSourceInfo] = DataAPI.sources,
         loadOptions: @escaping DataOptionsLoader = DataAPI.options) {
        self.detail = detail
        self.loadSources = loadSources
        self.loadOptions = loadOptions
        self.session = session
        self.onSaved = onSaved
        self.onDelete = onDelete
        let original = Self.items(of: detail)
        originalItems = original
        _name = State(initialValue: detail.name)
        _buttonLabel = State(initialValue: detail.buttonLabel)
        _sound = State(initialValue: detail.sound)
        _live = State(initialValue: detail.live ?? false)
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
        _weekdays = State(initialValue: Set(detail.cycle?.weekdays ?? []))
        _skipHolidays = State(initialValue: detail.cycle?.skipHolidays ?? false)
        _dataDrafts = State(initialValue: (detail.workflows ?? []).map(DataDraft.init))
    }

    /// Date-kind steps from the raw items in position order; sent back as they are.
    static func items(of detail: RoutineDetail) -> [DraftItem] {
        guard detail.kind == .date else { return [] }
        return detail.items.sorted { $0.position < $1.position }.map {
            DraftItem(itemID: $0.id, title: $0.title, offsetDays: $0.offsetDays ?? 0, body: $0.body, buttonLabel: $0.buttonLabel)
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
                Section {
                    NavigationLink {
                        SoundPickerView(sound: $sound, onImportsChanged: { Task { await session.customSoundsChanged() } })
                    } label: {
                        LabeledContent("알림 소리") { SoundPickerView.title(for: sound) }
                    }
                }
                Section {
                    Toggle("실시간 현황 보기", isOn: $live)
                    if live && !liveAllowed, let url = URL(string: UIApplication.openSettingsURLString) {
                        VStack(alignment: .leading, spacing: 6) {
                            Text("iPhone 설정에서 실시간 현황이 꺼져 있어요").foregroundStyle(Theme.warning)
                            Link("설정 열기", destination: url)
                        }
                        .font(.footnote)
                    }
                } footer: {
                    Text("알림이 오면 잠금 화면에 카드로 남아 있고, 완료하면 사라져요.")
                }
                switch detail.kind {
                case .date: stepsSection
                case .cycle: cycleSection
                case .list: listSection
                }
                if !visibleDrafts.isEmpty { dataSection }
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
            .task { if !dataDrafts.isEmpty, sources.isEmpty { await loadDataSources() } }
            .task { for await allowed in ActivityAuthorizationInfo().activityEnablementUpdates { liveAllowed = allowed } }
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
        Section {
            Stepper(value: $interval, in: 1...365) { Text(intervalText) }
            Stepper(value: $count, in: 1...1200) { Text("\(count)회") }
            if detail.cycle?.unit == "week" { WeekdayChips(selection: $weekdays) }
            TextField("알림 제목", text: $cycleTitle)
            TextField("알림 내용", text: $cycleBody, axis: .vertical)
            Toggle("공휴일엔 쉬기", isOn: $skipHolidays)
        } header: {
            Text("주기")
        } footer: {
            Text("켜면 공휴일과 대체공휴일에는 알림을 보내지 않아요. 쉰 날도 한 회차로 세요.")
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

    // MARK: - 데이터 설정

    /// Workflows of steps still in the list (a step removed here takes its workflow with it).
    private var visibleDrafts: [DataDraft] {
        dataDrafts.filter { d in d.workflow.target == "cycle" || items.contains { $0.itemID == d.workflow.target } }
    }

    private var dataSection: some View {
        Section("데이터 설정") {
            if sourcesFailed {
                LoadRetryRow { Task { await loadDataSources() } }
            } else if sources.isEmpty {
                ProgressView().frame(maxWidth: .infinity)
            } else {
                let drafts = visibleDrafts
                ForEach(drafts) { draft in
                    if drafts.count > 1, let item = items.first(where: { $0.itemID == draft.workflow.target }) {
                        Text(verbatim: StartDataTarget.stepTitle(Self.trimmed(item.title), offsetDays: item.offsetDays))
                            .font(.system(size: 13))
                            .foregroundStyle(Theme.tertiaryText)
                    }
                    dataRows(draft)
                }
            }
        }
    }

    @ViewBuilder private func dataRows(_ draft: DataDraft) -> some View {
        let source = sources.first { $0.id == draft.workflow.source }
        ForEach(draft.pickInputs, id: \.name) { input in
            let parent = source?.inputs.first { $0.name == input.name }?.parent
            let parentCode = parent.flatMap { p in draft.codes[p] ?? draft.workflow.inputs.first { $0.name == p }?.code }
            NavigationLink {
                DataOptionPicker(source: draft.workflow.source, input: input.name, parent: parentCode, title: input.label,
                                 onPick: { pick($0, input: input.name, in: draft.id) }, load: loadOptions)
            } label: {
                HStack {
                    Text(verbatim: input.label)
                    Spacer()
                    if let code = draft.codes[input.name] {
                        Text(verbatim: draft.names[input.name] ?? (code == input.code ? input.display : nil) ?? code)
                            .foregroundStyle(Theme.link)
                            .lineLimit(1)
                    } else {
                        Text("선택").foregroundStyle(Theme.destructive)
                    }
                }
            }
            .disabled(parent != nil && parentCode == nil)
        }
        if let condition = draft.workflow.condition {
            let spec = source?.values.first { $0.key == condition.key }
            let grade = spec?.grade == true
            Toggle("조건에 맞을 때만 알리기", isOn: draftBinding(draft.id, \.conditionEnabled))
            if grade {
                Picker(selection: Binding(get: { Int(draft.thresholdText) ?? 0 },
                                          set: { v in update(draft.id) { $0.thresholdText = "\(v)" } })) {
                    ForEach(Array(WorkflowEditorView.grades.enumerated()), id: \.offset) { i, name in
                        Text(LocalizedStringKey(name)).tag(i + 1)
                    }
                } label: {
                    Text("기준값")
                }
                .pickerStyle(.segmented)
            } else {
                HStack {
                    Text("기준값")
                    TextField("기준값", text: draftBinding(draft.id, \.thresholdText))
                        .keyboardType(.numbersAndPunctuation)
                        .multilineTextAlignment(.trailing)
                    if let unit = spec?.unit, !unit.isEmpty { Text(verbatim: unit).foregroundStyle(Theme.tertiaryText) }
                }
            }
            if let t = draft.threshold(grade: grade) {
                let n = grade ? WorkflowEditorView.gradeName(t) : WorkflowEditorView.format(t)
                Group {
                    switch condition.op {
                    case .gte: Text("{{\(condition.label)}}이 \(n) 이상일 때만")
                    case .lte: Text("{{\(condition.label)}}이 \(n) 이하일 때만")
                    }
                }
                .font(.system(size: 13))
                .foregroundStyle(Theme.tertiaryText)
            }
        }
    }

    private func update(_ id: String, _ apply: (inout DataDraft) -> Void) {
        guard let i = dataDrafts.firstIndex(where: { $0.id == id }) else { return }
        apply(&dataDrafts[i])
    }

    private func draftBinding<T>(_ id: String, _ path: WritableKeyPath<DataDraft, T>) -> Binding<T> {
        Binding(get: { dataDrafts.first { $0.id == id }![keyPath: path] },
                set: { v in update(id) { $0[keyPath: path] = v } })
    }

    /// Changing a parent (역) clears what it narrows (노선, 방향).
    private func pick(_ option: DataOption, input: String, in id: String) {
        update(id) { draft in
            guard draft.codes[input] != option.code else { return }
            draft.codes[input] = option.code
            draft.names[input] = option.name
            var cleared: Set<String> = [input]
            for spec in sources.first(where: { $0.id == draft.workflow.source })?.inputs ?? [] where spec.parent.map(cleared.contains) == true {
                cleared.insert(spec.name)
                draft.codes[spec.name] = nil
                draft.names[spec.name] = nil
            }
        }
    }

    private func loadDataSources() async {
        sourcesFailed = false
        do {
            sources = try await loadSources()
        } catch {
            if !(error is CancellationError) { sourcesFailed = true }
        }
    }

    private func isGrade(_ draft: DataDraft) -> Bool {
        guard let key = draft.workflow.condition?.key else { return false }
        return sources.first { $0.id == draft.workflow.source }?.values.first { $0.key == key }?.grade == true
    }

    // MARK: - Save

    private static func trimmed(_ s: String) -> String { s.trimmingCharacters(in: .whitespacesAndNewlines) }

    private var canSave: Bool {
        !isSaving && !Self.trimmed(name).isEmpty && !Self.trimmed(buttonLabel).isEmpty
            && (detail.kind != .date || (!items.isEmpty && items.allSatisfy { !Self.trimmed($0.title).isEmpty }))
            && (detail.kind != .cycle || !Self.trimmed(cycleTitle).isEmpty)
            && visibleDrafts.allSatisfy { $0.complete && ($0.workflow.condition == nil || $0.threshold(grade: isGrade($0)) != nil) }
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
        if sound != detail.sound { change { e.sound = sound.map(RoutineEdit.Sound.named) ?? .standard } }
        if live != (detail.live ?? false) { change { e.live = live } }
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
            if detail.cycle?.unit == "week", weekdays != Set(detail.cycle?.weekdays ?? []) {
                c.weekdays = weekdays.isEmpty ? .everyInterval : .days(weekdays.sorted())
                cycleChanged = true
            }
            if skipHolidays != (detail.cycle?.skipHolidays ?? false) { c.skipHolidays = skipHolidays; cycleChanged = true }
            if cycleChanged { change { e.cycle = c } }
        case .list:
            var l = RoutineEdit.List()
            var listChanged = false
            if perDay != detail.list?.perDay { l.perDay = perDay; listChanged = true }
            if sendMode != detail.list?.sendMode { l.sendMode = sendMode; listChanged = true }
            if listChanged { change { e.list = l } }
        }
        let workflowEdits = visibleDrafts.compactMap { $0.edit(grade: isGrade($0)) }
        if !workflowEdits.isEmpty { change { e.workflows = workflowEdits } }
        return changed ? e : nil
    }

    private func save() async {
        guard let edit = edit() else { dismiss(); return }
        errorMessage = nil
        isSaving = true
        defer { isSaving = false }
        do {
            let fresh = try await session.call { try await $0.editRoutine(id: detail.id, edit) }
            // 버튼 문구가 바뀌면 새 알림 카테고리를 등록해야 한다.
            if edit.buttonLabel != nil || edit.items != nil { await session.syncCategories() }
            onSaved(fresh)
            dismiss()
        } catch APIError.http(400, _, _) {
            errorMessage = "입력값을 확인해 주세요."
        } catch APIError.http(409, _, _) {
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
#Preview("수정 · 데이터 설정") {
    RoutineEditView(detail: SampleData.dataCycleDetail, session: .shared, loadSources: { SampleData.dataSources },
                    loadOptions: { SampleData.dataOptions(source: $0, input: $1, query: $2, parent: $3) })
}
#Preview("수정 · 목록") { RoutineEditView(detail: SampleData.listDetail, session: .shared) }
#endif
