import NextickKit
import SwiftUI

/// A template workflow the starter fills in: `key` is `cycle` or the step position (the `dataInputs` key).
struct StartDataTarget {
    let key: String
    /// Step heading, shown when several steps have inputs to pick.
    let title: String
    let workflow: Workflow

    static func of(_ detail: TemplateDetail) -> [StartDataTarget] {
        let cycle = detail.cycle?.workflow.map { [StartDataTarget(key: "cycle", title: "", workflow: $0)] } ?? []
        return cycle + detail.items.compactMap { item in
            item.workflow.map {
                StartDataTarget(key: String(item.position), title: Self.stepTitle(item.title, offsetDays: item.offsetDays), workflow: $0)
            }
        }
    }

    static func stepTitle(_ title: String, offsetDays: Int?) -> String {
        offsetDays.map { "\(RoutineFormat.dday($0)) · \(title)" } ?? title
    }
}

/// "내 루틴에 추가" area of ⑦. Reused by the history restart: the caller decides what submitting does
/// (template start, restart) and returns the new routine id.
struct StartRoutineSheet: View {
    let kind: RoutineKind
    var dateLabel: String?
    var defaultPerDay: Int?
    var defaultSendMode: SendMode?
    var submitTitle: LocalizedStringKey = "루틴 시작하기"
    /// Workflows of the template; any makes the request carry `dataInputs` (at least `{}`).
    var dataTargets: [StartDataTarget] = []
    let onSubmit: (StartRequest) async throws -> String
    private let loadSources: @MainActor () async throws -> [DataSourceInfo]
    private let loadOptions: DataOptionsLoader

    /// One `받는 사람이 고르기` input to fill.
    private struct PickRow: Identifiable {
        let target: StartDataTarget
        let spec: DataInputSpec
        var id: String { "\(target.key)/\(spec.name)" }
    }

    /// `nil` until the user picks one (date kind only); the button stays disabled meanwhile.
    @State private var baseDate: Date?
    @State private var startDate: Date
    @State private var notifyTime: Date
    @State private var showsDatePicker = false
    @State private var draftDate = Date()
    @State private var perDay: Int
    @State private var sendMode: SendMode
    @State private var isSubmitting = false
    @State private var errorMessage: LocalizedStringKey?
    @State private var sources: [DataSourceInfo] = []
    @State private var sourcesFailed = false
    /// target key → input name → chosen option.
    @State private var picked: [String: [String: DataOption]] = [:]
    @State private var picking: PickRow?
    /// 422 `data_inputs_required`: empty `선택` rows turn red and the section scrolls into view.
    @State private var highlightsMissing = false
    @State private var scrollRequest = 0
    @State private var dataHeight: CGFloat = 0
    @State private var showsUnavailable = false

    init(kind: RoutineKind, dateLabel: String? = nil, defaultPerDay: Int? = nil, defaultSendMode: SendMode? = nil,
         initialNotifyMinutes: Int? = nil, initialBaseDate: Date? = nil, initialStartDate: Date? = nil,
         submitTitle: LocalizedStringKey = "루틴 시작하기", dataTargets: [StartDataTarget] = [],
         loadSources: @escaping @MainActor () async throws -> [DataSourceInfo] = DataAPI.sources,
         loadOptions: @escaping DataOptionsLoader = DataAPI.options,
         onSubmit: @escaping (StartRequest) async throws -> String) {
        self.kind = kind
        self.dataTargets = dataTargets
        self.loadSources = loadSources
        self.loadOptions = loadOptions
        self.dateLabel = dateLabel
        self.defaultPerDay = defaultPerDay
        self.defaultSendMode = defaultSendMode
        self.submitTitle = submitTitle
        self.onSubmit = onSubmit
        let minutes = initialNotifyMinutes ?? 9 * 60
        _notifyTime = State(initialValue: Calendar.current.date(
            bySettingHour: (minutes / 60) % 24, minute: minutes % 60, second: 0, of: Date()) ?? Date())
        _baseDate = State(initialValue: initialBaseDate)
        _startDate = State(initialValue: initialStartDate ?? Date())
        _perDay = State(initialValue: max(defaultPerDay ?? 10, 1))
        _sendMode = State(initialValue: defaultSendMode ?? .each)
    }

    private var canSubmit: Bool {
        !isSubmitting && (kind != .date || baseDate != nil) && (!needsSources || !sources.isEmpty) && missingRows.isEmpty
    }

    private var needsSources: Bool { dataTargets.contains { $0.workflow.inputs.values.contains { $0.mode == .pick } } }

    /// Pick inputs in the source's order (parents first). A source missing from the list is off; the server answers that.
    private var pickRows: [PickRow] {
        dataTargets.flatMap { target in
            let specs = sources.first { $0.id == target.workflow.source }?.inputs ?? []
            return specs.filter { target.workflow.inputs[$0.name]?.mode == .pick }.map { PickRow(target: target, spec: $0) }
        }
    }

    private var missingRows: [PickRow] { pickRows.filter { picked[$0.target.key]?[$0.spec.name] == nil } }

    var body: some View {
        VStack(spacing: 8) {
            Text("내 루틴에 추가").font(.system(size: 16, weight: .heavy)).frame(maxWidth: .infinity, alignment: .leading)
            if kind == .date {
                row(Text(verbatim: dateLabel ?? "기준 날짜")) {
                    Button {
                        draftDate = baseDate ?? Date()
                        showsDatePicker = true
                    } label: {
                        if let baseDate { Text(verbatim: Self.dayString(baseDate) + " ›") } else { Text("날짜 선택 ›") }
                    }
                    .foregroundStyle(baseDate == nil ? Theme.link : .white)
                }
            } else {
                row(Text("시작일")) {
                    DatePicker("", selection: $startDate, displayedComponents: .date).labelsHidden()
                }
            }
            row(Text("알림 시간")) {
                DatePicker("", selection: $notifyTime, displayedComponents: .hourAndMinute).labelsHidden()
            }
            if kind == .list {
                row(Text("하루 개수")) { Stepper("\(perDay)개", value: $perDay, in: 1...100).fixedSize() }
                row(Text("보내는 방식")) {
                    Picker("", selection: $sendMode) {
                        Text("하나씩").tag(SendMode.each)
                        Text("묶어서").tag(SendMode.bundle)
                    }
                    .pickerStyle(.segmented)
                    .frame(maxWidth: 160)
                }
            }
            if needsSources { dataSection }
            if let errorMessage {
                Text(errorMessage).font(.system(size: 13)).foregroundStyle(.red).frame(maxWidth: .infinity, alignment: .leading)
            }
            Button { Task { await submit() } } label: {
                Group { if isSubmitting { ProgressView() } else { Text(submitTitle) } }
                    .font(.system(size: 17, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity, minHeight: 50)
                    .background(Theme.accent.opacity(canSubmit ? 1 : 0.4), in: RoundedRectangle(cornerRadius: 14))
            }
            .disabled(!canSubmit)
        }
        .padding(16)
        .background(Theme.surface, in: UnevenRoundedRectangle(topLeadingRadius: 22, topTrailingRadius: 22))
        .sheet(isPresented: $showsDatePicker) {
            VStack {
                DatePicker("", selection: $draftDate, displayedComponents: .date)
                    .datePickerStyle(.graphical)
                    .labelsHidden()
                Button("선택") { baseDate = draftDate; showsDatePicker = false }
                    .font(.system(size: 17, weight: .bold))
                    .frame(maxWidth: .infinity, minHeight: 50)
                    .background(Theme.accent, in: RoundedRectangle(cornerRadius: 14))
                    .foregroundStyle(.white)
            }
            .padding(16)
            .presentationDetents([.medium])
            .preferredColorScheme(.dark)
        }
        .sheet(item: $picking) { row in
            NavigationStack {
                DataOptionPicker(source: row.target.workflow.source, input: row.spec.name, parent: parentCode(row),
                                 title: row.spec.label, onPick: { pick($0, for: row) }, load: loadOptions)
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button("취소") { picking = nil } } }
            }
            .tint(Theme.link)
            .preferredColorScheme(.dark)
        }
        .alert("지금은 이 데이터를 쓸 수 없어요", isPresented: $showsUnavailable) {
            Button("확인", role: .cancel) {}
        }
        .task { if needsSources, sources.isEmpty { await loadDataSources() } }
    }

    // MARK: - 데이터 설정

    /// Scrolls on its own once taller than a few rows, so the sheet keeps its button in view.
    private var dataSection: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("데이터 설정").font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.tertiaryText)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, 4)
            if sourcesFailed {
                LoadRetryRow { Task { await loadDataSources() } }.font(.system(size: 15))
            } else if sources.isEmpty {
                ProgressView().frame(maxWidth: .infinity)
            } else {
                ScrollViewReader { proxy in
                    ScrollView {
                        dataRows
                            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { dataHeight = $0 }
                    }
                    .frame(height: min(dataHeight, 200))
                    .scrollBounceBehavior(.basedOnSize)
                    .onChange(of: scrollRequest) {
                        if let first = missingRows.first { withAnimation { proxy.scrollTo(first.id, anchor: .top) } }
                    }
                }
            }
        }
    }

    private var dataRows: some View {
        let rows = pickRows
        let headed = Set(rows.map(\.target.key)).count > 1
        return VStack(spacing: 8) {
            ForEach(Array(rows.enumerated()), id: \.element.id) { index, row in
                if headed, !row.target.title.isEmpty, index == 0 || rows[index - 1].target.key != row.target.key {
                    Text(verbatim: row.target.title)
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.tertiaryText)
                        .lineLimit(1)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.top, index == 0 ? 0 : 4)
                }
                pickRow(row).id(row.id)
            }
        }
    }

    private func pickRow(_ row: PickRow) -> some View {
        let chosen = picked[row.target.key]?[row.spec.name]
        let blocked = row.spec.parent != nil && parentCode(row) == nil
        return self.row(Text(verbatim: row.spec.label)) {
            Button { picking = row } label: {
                if let chosen { Text(verbatim: chosen.name + " ›") } else { Text("선택") + Text(verbatim: " ›") }
            }
            .foregroundStyle(chosen != nil ? .white : highlightsMissing && !blocked ? Theme.destructive : Theme.link)
            .disabled(blocked)
            .lineLimit(1)
        }
    }

    /// The chosen (or author-fixed) code of the row's parent input.
    private func parentCode(_ row: PickRow) -> String? {
        guard let parent = row.spec.parent else { return nil }
        return picked[row.target.key]?[parent]?.code ?? row.target.workflow.inputs[parent]?.value
    }

    /// Changing a parent (역) clears what it narrows (노선, 방향).
    private func pick(_ option: DataOption, for row: PickRow) {
        let key = row.target.key
        guard picked[key]?[row.spec.name]?.code != option.code else { return }
        picked[key, default: [:]][row.spec.name] = option
        let specs = sources.first { $0.id == row.target.workflow.source }?.inputs ?? []
        var cleared: Set<String> = [row.spec.name]
        for spec in specs where spec.parent.map(cleared.contains) == true {
            cleared.insert(spec.name)
            picked[key]?[spec.name] = nil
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

    private func row<Trailing: View>(_ label: Text, @ViewBuilder trailing: () -> Trailing) -> some View {
        HStack { label.font(.system(size: 15)); Spacer(); trailing() }
            .padding(.vertical, 2)
    }

    private func submit() async {
        errorMessage = nil
        isSubmitting = true
        defer { isSubmitting = false }
        do {
            _ = try await onSubmit(request())
        } catch APIError.http(422, "data_source_unavailable", _) {
            showsUnavailable = true
        } catch APIError.http(422, "data_inputs_required", _) where !missingRows.isEmpty {
            highlightsMissing = true
            scrollRequest += 1
        } catch {
            errorMessage = "시작하지 못했어요. 다시 시도해 주세요."
        }
    }

    func request() -> StartRequest {
        StartRequest(
            baseDate: kind == .date ? baseDate.map(Self.dayString) : nil,
            startDate: kind == .date ? nil : Self.dayString(startDate),
            notifyTime: Self.timeString(notifyTime),
            timeZone: TimeZone.current.identifier,
            perDay: kind == .list ? perDay : nil,
            sendMode: kind == .list ? sendMode : nil,
            dataInputs: dataTargets.isEmpty ? nil : picked.mapValues { $0.mapValues(\.code) })
    }

    /// Starts `templateId` and moves to the new routine on home. Shared by ⑦ and the create flow.
    static func startTemplate(_ templateId: String, _ request: StartRequest,
                              session: SessionStore, routines: RoutineStore) async throws -> String {
        let id = try await session.call { try await $0.start(templateId: templateId, request) }
        await session.syncCategories()
        await routines.reload()
        routines.selectedTab = .home
        routines.selectedRoutineID = id
        AdsManager.shared.routineStarted()
        return id
    }

    static func dayString(_ date: Date) -> String { formatter("yyyy-MM-dd").string(from: date) }
    static func timeString(_ date: Date) -> String { formatter("HH:mm").string(from: date) }

    private static func formatter(_ format: String) -> DateFormatter {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.calendar = Calendar(identifier: .gregorian)
        f.timeZone = .current
        f.dateFormat = format
        return f
    }
}

#if DEBUG
#Preview("시작 · 날짜") {
    StartRoutineSheet(kind: .date, dateLabel: "출국일") { _ in "r1" }
        .frame(maxHeight: .infinity, alignment: .bottom)
        .background(Theme.background)
        .preferredColorScheme(.dark)
}

#Preview("시작 · 데이터 설정") {
    let subway = Workflow(source: "subway",
                          inputs: ["station": .init(mode: .pick), "line": .init(mode: .pick), "direction": .init(mode: .pick)],
                          values: [WorkflowValue(key: "next", label: "다음 열차")], fallback: WorkflowFallback(title: "열차를 확인해 보세요"))
    let air = Workflow(source: "air", inputs: ["station": .init(mode: .pick)],
                       values: [WorkflowValue(key: "pm10", label: "미세먼지")], fallback: WorkflowFallback(title: "미세먼지를 확인해 보세요"))
    return StartRoutineSheet(kind: .date, dateLabel: "출국일",
                             dataTargets: [StartDataTarget(key: "1", title: "D-1 · 공항 가는 날", workflow: subway),
                                           StartDataTarget(key: "2", title: "D-day · 출국", workflow: air)],
                             loadSources: { SampleData.dataSources },
                             loadOptions: { SampleData.dataOptions(source: $0, input: $1, query: $2, parent: $3) }) { _ in "r1" }
        .frame(maxHeight: .infinity, alignment: .bottom)
        .background(Theme.background)
        .preferredColorScheme(.dark)
}

#Preview("시작 · 목록") {
    StartRoutineSheet(kind: .list, defaultPerDay: 10, defaultSendMode: .each) { _ in throw URLError(.notConnectedToInternet) }
        .frame(maxHeight: .infinity, alignment: .bottom)
        .background(Theme.background)
        .preferredColorScheme(.dark)
}
#endif
