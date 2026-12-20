import NextickKit
import SwiftUI

/// ⑳ 데이터 연결. Opened from a date step (㉜) or the cycle form (㉛). The unit's title and body are edited here
/// too, so a value chip can drop `{{이름}}` at the cursor. `onSave` gets `nil` when the connection is removed.
struct WorkflowEditorView: View {
    /// Cycle routines may also use `{{회차}}`.
    let round: Bool
    let onSave: (Workflow?, _ title: String, _ body: String) -> Void
    private let loadSources: @MainActor () async throws -> [DataSourceInfo]
    private let loadOptions: DataOptionsLoader

    private enum TextTarget: Hashable { case title, body }
    static let grades = ["좋음", "보통", "나쁨", "매우나쁨"]

    @Environment(\.dismiss) private var dismiss
    private let initial: Workflow?
    @State private var sources: [DataSourceInfo] = []
    @State private var sourcesFailed = false
    @State private var sourceID: String?
    @State private var inputs: [String: InputSetting]
    /// Option names of the fixed codes, for display.
    @State private var inputNames: [String: String] = [:]
    @State private var values: [WorkflowValue]
    @State private var conditionKey: String?
    @State private var op: ConditionOp
    @State private var thresholdText: String
    @State private var conditionEnabled: Bool
    @State private var fallbackTitle: String
    @State private var fallbackBody: String
    @State private var detail: String
    @State private var title: String
    @State private var text: String
    @State private var titleSelection: TextSelection?
    @State private var textSelection: TextSelection?
    @State private var lastTarget: TextTarget = .body
    @FocusState private var focus: TextTarget?

    init(workflow: Workflow?, title: String, body: String, round: Bool,
         loadSources: @escaping @MainActor () async throws -> [DataSourceInfo] = DataAPI.sources,
         loadOptions: @escaping DataOptionsLoader = DataAPI.options,
         onSave: @escaping (Workflow?, _ title: String, _ body: String) -> Void) {
        self.round = round
        self.onSave = onSave
        self.loadSources = loadSources
        self.loadOptions = loadOptions
        initial = workflow
        _sourceID = State(initialValue: workflow?.source)
        _inputs = State(initialValue: workflow?.inputs ?? [:])
        _values = State(initialValue: workflow?.values ?? [])
        _conditionKey = State(initialValue: workflow?.condition?.key)
        _op = State(initialValue: workflow?.condition?.op ?? .gte)
        _thresholdText = State(initialValue: workflow?.condition.map { Self.format($0.threshold) } ?? "")
        _conditionEnabled = State(initialValue: workflow?.condition?.enabled ?? true)
        _fallbackTitle = State(initialValue: workflow?.fallback.title ?? "")
        _fallbackBody = State(initialValue: workflow?.fallback.body ?? "")
        _detail = State(initialValue: workflow?.detail ?? "")
        _title = State(initialValue: title)
        _text = State(initialValue: body)
    }

    private var source: DataSourceInfo? { sources.first { $0.id == sourceID } }

    var body: some View {
        NavigationStack {
            Form {
                sourceSection
                if let source {
                    valuesSection(source)
                    conditionSection(source)
                    insertSection
                    fallbackSection
                    Section("알림 상세에 보일 설명 (선택)") {
                        TextField("선택", text: $detail, axis: .vertical)
                            .lineLimit(2...6)
                            .limit($detail, WorkflowRules.detail)
                    }
                }
                if initial != nil {
                    Section {
                        Button("데이터 연결 끊기", role: .destructive) {
                            onSave(nil, title, text)
                            dismiss()
                        }
                    }
                }
            }
            .createFormStyle()
            .navigationTitle("데이터 연결")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("취소") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("저장") { save() }.disabled(workflow == nil)
                }
            }
            .task { if sources.isEmpty { await load() } }
            .onChange(of: focus) { _, new in if let new { lastTarget = new } }
        }
        .tint(Theme.link)
        .preferredColorScheme(.dark)
    }

    // MARK: - 1. 공식 데이터 고르기

    private var sourceSection: some View {
        Section("1. 공식 데이터 고르기") {
            if sourcesFailed {
                LoadRetryRow { Task { await load() } }
            } else if sources.isEmpty {
                ProgressView().frame(maxWidth: .infinity)
            }
            ForEach(sources) { s in
                Button { select(s) } label: {
                    HStack {
                        Text(verbatim: s.name).foregroundStyle(.white)
                        Spacer()
                        if s.id == sourceID { Image(systemName: "checkmark").foregroundStyle(Theme.link) }
                    }
                }
            }
            if let source {
                ForEach(source.inputs, id: \.name) { spec in inputRow(source, spec) }
            }
        }
    }

    @ViewBuilder private func inputRow(_ source: DataSourceInfo, _ spec: DataInputSpec) -> some View {
        let setting = inputs[spec.name] ?? InputSetting(mode: .fixed)
        let parentSetting = spec.parent.flatMap { inputs[$0] }
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: spec.label).font(.system(size: 14, weight: .semibold))
            Picker(selection: Binding(get: { setting.mode }, set: { setMode($0, for: spec.name, in: source) })) {
                Text("내가 정하기").tag(InputMode.fixed)
                Text("받는 사람이 고르기").tag(InputMode.pick)
            } label: {
                Text(verbatim: spec.label)
            }
            .pickerStyle(.segmented)
            .disabled(parentSetting?.mode == .pick)
        }
        if setting.mode == .fixed {
            let parentCode = parentSetting?.value
            NavigationLink {
                DataOptionPicker(source: source.id, input: spec.name, parent: parentCode, title: spec.label,
                                 onPick: { pick($0, for: spec.name, in: source) }, load: loadOptions)
            } label: {
                HStack {
                    Text(verbatim: spec.label)
                    Spacer()
                    if let code = setting.value {
                        Text(verbatim: inputNames[spec.name] ?? code).foregroundStyle(Theme.link)
                    } else {
                        Text("선택").foregroundStyle(Theme.tertiaryText)
                    }
                }
            }
            .disabled(spec.parent != nil && parentCode == nil)
        }
    }

    // MARK: - 2. 쓸 값 고르기

    private func valuesSection(_ source: DataSourceInfo) -> some View {
        Section {
            ForEach(source.values, id: \.key) { spec in
                let index = values.firstIndex { $0.key == spec.key }
                HStack(spacing: 10) {
                    Button { toggle(spec, in: source) } label: {
                        Image(systemName: index != nil ? "checkmark.circle.fill" : "circle")
                            .foregroundStyle(index != nil ? Theme.accent : Theme.tertiaryText)
                    }
                    .buttonStyle(.plain)
                    .disabled(index == nil && values.count >= WorkflowRules.values.upperBound)
                    if let index {
                        TextField(text: labelBinding(index)) { Text(verbatim: spec.label) }
                    } else {
                        Text(verbatim: spec.label).foregroundStyle(Theme.secondaryText)
                    }
                    Spacer()
                    Text(verbatim: "\(spec.sample)\(spec.unit)")
                        .font(.system(size: 13))
                        .foregroundStyle(Theme.tertiaryText)
                }
            }
        } header: {
            Text("2. 쓸 값 고르기")
        } footer: {
            if !labelsValid {
                Text("이름은 1~20자로, 서로 다르게 지어 주세요").foregroundStyle(Theme.destructive)
            }
        }
    }

    private func labelBinding(_ index: Int) -> Binding<String> {
        Binding(get: { values.indices.contains(index) ? values[index].label : "" }, set: { new in
            guard values.indices.contains(index) else { return }
            values[index].label = CreateStore.clip(new.filter { $0 != "{" && $0 != "}" }, WorkflowRules.label)
        })
    }

    // MARK: - 3. 언제 보낼까요?

    private func conditionSection(_ source: DataSourceInfo) -> some View {
        let numeric = values.filter { v in source.values.contains { $0.key == v.key && $0.numeric } }
        let spec = conditionKey.flatMap { key in source.values.first { $0.key == key } }
        return Section {
            Picker(selection: Binding(get: { conditionKey }, set: { conditionKey = $0; thresholdText = "" })) {
                Text("조건 없이 보내기").tag(String?.none)
                ForEach(numeric, id: \.key) { v in Text(verbatim: v.label).tag(Optional(v.key)) }
            } label: {
                Text("3. 언제 보낼까요? (선택)")
            }
            .pickerStyle(.inline)
            .labelsHidden()
            if let spec {
                Picker(selection: $op) {
                    Text("이상").tag(ConditionOp.gte)
                    Text("이하").tag(ConditionOp.lte)
                } label: {
                    Text(verbatim: spec.label)
                }
                .pickerStyle(.segmented)
                if spec.grade == true {
                    Picker(selection: Binding(get: { Int(thresholdText) ?? 0 }, set: { thresholdText = "\($0)" })) {
                        ForEach(Array(Self.grades.enumerated()), id: \.offset) { i, name in
                            Text(LocalizedStringKey(name)).tag(i + 1)
                        }
                    } label: {
                        Text("기준값")
                    }
                    .pickerStyle(.segmented)
                } else {
                    HStack {
                        TextField("기준값", text: $thresholdText)
                            .keyboardType(.numbersAndPunctuation)
                        Text(verbatim: spec.unit).foregroundStyle(Theme.tertiaryText)
                    }
                }
            }
        } header: {
            Text("3. 언제 보낼까요? (선택)")
        } footer: {
            if let condition = workflow?.condition, let label = values.first(where: { $0.key == condition.key })?.label {
                let n = spec?.grade == true ? Self.gradeName(condition.threshold) : Self.format(condition.threshold)
                switch condition.op {
                case .gte: Text("{{\(label)}}이 \(n) 이상일 때만")
                case .lte: Text("{{\(label)}}이 \(n) 이하일 때만")
                }
            }
        }
    }

    // MARK: - 4. 알림에 넣기

    private var insertSection: some View {
        Section {
            if !values.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(values, id: \.key) { v in
                            Chip(title: "{{\(CreateStore.trimmed(v.label))}}", isOn: false) { insert(v.label) }
                        }
                    }
                }
            }
            TextField("알림 제목", text: $title, selection: $titleSelection)
                .focused($focus, equals: .title)
                .limit($title, CreateLimit.title)
            TextField("알림 내용", text: $text, selection: $textSelection, axis: .vertical)
                .lineLimit(2...6)
                .focused($focus, equals: .body)
                .limit($text, CreateLimit.body)
        } header: {
            Text("4. 알림에 넣기")
        } footer: {
            if !tokensValid {
                Text("문구에는 고른 값의 이름만 넣을 수 있어요").foregroundStyle(Theme.destructive)
            }
        }
    }

    private var fallbackSection: some View {
        Section("값을 못 받으면 보낼 문구") {
            TextField("알림 제목", text: $fallbackTitle)
                .limit($fallbackTitle, WorkflowRules.fallbackTitle)
                .onChange(of: fallbackTitle) { _, new in
                    if new.contains("{{") { fallbackTitle = Self.noToken(new) }
                }
            TextField("알림 내용", text: $fallbackBody, axis: .vertical)
                .lineLimit(2...6)
                .limit($fallbackBody, WorkflowRules.fallbackBody)
                .onChange(of: fallbackBody) { _, new in
                    if new.contains("{{") { fallbackBody = Self.noToken(new) }
                }
        }
    }

    // MARK: - State changes

    private func load() async {
        sourcesFailed = false
        do {
            sources = try await loadSources()
        } catch {
            if !(error is CancellationError) { sourcesFailed = true }
            return
        }
        await resolveNames()
    }

    /// A saved workflow has codes only; look their names up once.
    private func resolveNames() async {
        guard let source else { return }
        for spec in source.inputs {
            guard let code = inputs[spec.name]?.value, inputNames[spec.name] == nil else { continue }
            let parent = spec.parent.flatMap { inputs[$0]?.value }
            let found = try? await loadOptions(source.id, spec.name, code, parent)
            if let name = found?.first(where: { $0.code == code })?.name { inputNames[spec.name] = name }
        }
    }

    private func select(_ s: DataSourceInfo) {
        guard s.id != sourceID else { return }
        sourceID = s.id
        inputs = Dictionary(uniqueKeysWithValues: s.inputs.map { ($0.name, InputSetting(mode: .fixed)) })
        inputNames = [:]
        values = []
        conditionKey = nil
        thresholdText = ""
    }

    /// Inputs narrowed by `name`, children first-level then deeper.
    private func descendants(of name: String, in source: DataSourceInfo) -> [String] {
        let children = source.inputs.filter { $0.parent == name }.map(\.name)
        return children + children.flatMap { descendants(of: $0, in: source) }
    }

    /// `받는 사람이 고르기` on a parent forces it on every child (server rule).
    private func setMode(_ mode: InputMode, for name: String, in source: DataSourceInfo) {
        guard inputs[name]?.mode != mode else { return }
        inputs[name] = InputSetting(mode: mode)
        inputNames[name] = nil
        for child in descendants(of: name, in: source) {
            if mode == .pick { inputs[child] = InputSetting(mode: .pick) } else if inputs[child]?.mode == .fixed {
                inputs[child]?.value = nil
            }
            inputNames[child] = nil
        }
    }

    /// Changing a parent clears its children.
    private func pick(_ option: DataOption, for name: String, in source: DataSourceInfo) {
        guard inputs[name]?.value != option.code else { return }
        inputs[name] = InputSetting(mode: .fixed, value: option.code)
        inputNames[name] = option.name
        for child in descendants(of: name, in: source) where inputs[child]?.mode == .fixed {
            inputs[child]?.value = nil
            inputNames[child] = nil
        }
    }

    /// Checked values keep the source's order.
    private func toggle(_ spec: DataValueSpec, in source: DataSourceInfo) {
        if values.contains(where: { $0.key == spec.key }) {
            values.removeAll { $0.key == spec.key }
            if conditionKey == spec.key { conditionKey = nil; thresholdText = "" }
        } else if values.count < WorkflowRules.values.upperBound {
            values.append(WorkflowValue(key: spec.key, label: CreateStore.clip(spec.label, WorkflowRules.label)))
            let order = source.values.map(\.key)
            values.sort { (order.firstIndex(of: $0.key) ?? 0) < (order.firstIndex(of: $1.key) ?? 0) }
        }
    }

    /// Puts `{{이름}}` at the cursor of the last focused field (the body if none), or at its end.
    private func insert(_ label: String) {
        let token = "{{\(CreateStore.trimmed(label))}}"
        switch lastTarget {
        case .title: Self.insert(token, into: &title, selection: &titleSelection, max: CreateLimit.title)
        case .body: Self.insert(token, into: &text, selection: &textSelection, max: CreateLimit.body)
        }
    }

    private static func insert(_ token: String, into text: inout String, selection: inout TextSelection?, max: Int) {
        var range = text.endIndex..<text.endIndex
        if case let .selection(r)? = selection?.indices, r.upperBound <= text.endIndex { range = r }
        guard text.utf16.count - text[range].utf16.count + token.utf16.count <= max else { return }
        let start = text.distance(from: text.startIndex, to: range.lowerBound)
        text.replaceSubrange(range, with: token)
        selection = TextSelection(insertionPoint: text.index(text.startIndex, offsetBy: start + token.count))
    }

    private func save() {
        guard let workflow else { return }
        onSave(workflow, title, text)
        dismiss()
    }

    // MARK: - Validation

    private var labelsValid: Bool {
        let labels = values.map { CreateStore.trimmed($0.label) }
        return labels.allSatisfy { !$0.isEmpty && $0.count <= WorkflowRules.label } && Set(labels).count == labels.count
    }

    private var tokensValid: Bool {
        WorkflowRules.tokensAllowed([title, text], workflow: workflow ?? draftForTokens, round: round)
    }

    /// Token check while the rest is still incomplete: only the labels matter.
    private var draftForTokens: Workflow {
        Workflow(source: sourceID ?? "", inputs: [:],
                 values: values.map { WorkflowValue(key: $0.key, label: CreateStore.trimmed($0.label)) },
                 fallback: WorkflowFallback(title: ""), detail: detail)
    }

    /// The threshold for the chosen condition value; grades are 1~4.
    private var threshold: Double? {
        guard let key = conditionKey, let spec = source?.values.first(where: { $0.key == key }) else { return nil }
        guard let v = Double(CreateStore.trimmed(thresholdText).replacingOccurrences(of: ",", with: "")), v.isFinite else {
            return nil
        }
        if spec.grade == true { return (1...4).contains(v) && v == v.rounded() ? v : nil }
        return v
    }

    /// What `저장` saves; `nil` until source, 1~5 values, the fallback title, every fixed input and the condition are set.
    private var workflow: Workflow? {
        guard let source, WorkflowRules.values.contains(values.count), labelsValid,
              CreateStore.filled(fallbackTitle) else { return nil }
        var settings: [String: InputSetting] = [:]
        for spec in source.inputs {
            guard let s = inputs[spec.name] else { return nil }
            if s.mode == .fixed, s.value == nil { return nil }
            settings[spec.name] = s
        }
        var condition: WorkflowCondition?
        if let key = conditionKey {
            guard let threshold else { return nil }
            condition = WorkflowCondition(key: key, op: op, threshold: threshold, enabled: conditionEnabled)
        }
        let w = Workflow(source: source.id, inputs: settings,
                         values: values.map { WorkflowValue(key: $0.key, label: CreateStore.trimmed($0.label)) },
                         condition: condition,
                         fallback: WorkflowFallback(title: CreateStore.trimmed(fallbackTitle), body: fallbackBody),
                         detail: detail)
        return WorkflowRules.tokensAllowed([title, text], workflow: w, round: round) ? w : nil
    }

    // MARK: - Formatting

    /// `1350` rather than `1350.0`.
    static func format(_ value: Double) -> String {
        value == value.rounded() && abs(value) < 1e15 ? String(Int(value)) : String(value)
    }

    static func gradeName(_ value: Double) -> String {
        let i = Int(value) - 1
        return grades.indices.contains(i) ? String(localized: String.LocalizationValue(grades[i])) : format(value)
    }

    /// The fallback can't hold `{{…}}`: a typed `{{` becomes `{`.
    private static func noToken(_ s: String) -> String {
        var out = s
        while out.contains("{{") { out = out.replacingOccurrences(of: "{{", with: "{") }
        return out
    }
}

/// `데이터 연결` row: `📡 환율 · 조건에 맞을 때만` once connected.
struct WorkflowLinkRow: View {
    let workflow: Workflow?
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack {
                Text("데이터 연결").foregroundStyle(.white)
                Spacer()
                if let workflow {
                    let name = DataSourceName.of(workflow.source)
                    Group {
                        if workflow.condition?.enabled == true { Text("📡 \(name) · 조건에 맞을 때만") } else { Text(verbatim: "📡 \(name)") }
                    }
                    .font(.system(size: 14))
                    .foregroundStyle(Theme.link)
                    .lineLimit(1)
                }
                Image(systemName: "chevron.right").font(.system(size: 12)).foregroundStyle(Theme.tertiaryText)
            }
        }
    }
}

#if DEBUG
#Preview("⑳ 데이터 연결 · 새로") {
    WorkflowEditorView(workflow: nil, title: "환전하기", body: "", round: false,
                       loadSources: { SampleData.dataSources },
                       loadOptions: { SampleData.dataOptions(source: $0, input: $1, query: $2, parent: $3) }) { _, _, _ in }
}

#Preview("⑳ 데이터 연결 · 환율 조건") {
    WorkflowEditorView(workflow: SampleData.fxWorkflow, title: "오늘 환율 {{환율}}원", body: "전날보다 {{변동}}원이에요",
                       round: false, loadSources: { SampleData.dataSources },
                       loadOptions: { SampleData.dataOptions(source: $0, input: $1, query: $2, parent: $3) }) { _, _, _ in }
}
#endif
