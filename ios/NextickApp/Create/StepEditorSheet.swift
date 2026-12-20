import NextickKit
import SwiftUI

/// ㉜ 단계 설정. A step's button label overrides the routine default; `완료` means "use the default" (null).
struct StepEditorSheet: View {
    let dateLabel: String
    let onSave: (DateStepDraft) -> Void

    private enum LabelChoice: Hashable { case useDefault, preset(String), custom }
    private static let presets = ["확인했어요", "했어요"]

    @Environment(\.dismiss) private var dismiss
    @State private var draft: DateStepDraft
    @State private var choice: LabelChoice
    @State private var customLabel: String
    @State private var editsWorkflow = false

    init(step: DateStepDraft, dateLabel: String, onSave: @escaping (DateStepDraft) -> Void) {
        self.dateLabel = dateLabel
        self.onSave = onSave
        _draft = State(initialValue: step)
        switch step.buttonLabel {
        case nil:
            _choice = State(initialValue: .useDefault)
            _customLabel = State(initialValue: "")
        case let label? where Self.presets.contains(label):
            _choice = State(initialValue: .preset(label))
            _customLabel = State(initialValue: "")
        case let label?:
            _choice = State(initialValue: .custom)
            _customLabel = State(initialValue: label)
        }
    }

    private var canSave: Bool {
        CreateStore.filled(draft.title) && (choice != .custom || CreateStore.filled(customLabel)) && tokensValid
    }

    private var tokensValid: Bool {
        WorkflowRules.tokensAllowed([draft.title, draft.body], workflow: draft.workflow, round: false)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("할 일") {
                    TextField("할 일", text: $draft.title)
                        .limit($draft.title, CreateLimit.title)
                }
                Section("언제") {
                    HStack {
                        whenText
                        Spacer()
                        Text(verbatim: RoutineFormat.dday(draft.offsetDays))
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundStyle(Theme.link)
                    }
                    Picker("언제", selection: $draft.offsetDays) {
                        ForEach(CreateLimit.offsetDays, id: \.self) { days in
                            if days == 0 { Text("당일") } else { Text("\(days)일 전") }
                        }
                    }
                    .pickerStyle(.wheel)
                    .labelsHidden()
                }
                Section("알림 내용") {
                    TextField("선택", text: $draft.body, axis: .vertical)
                        .lineLimit(2...6)
                        .limit($draft.body, CreateLimit.body)
                }
                Section {
                    WorkflowLinkRow(workflow: draft.workflow) { editsWorkflow = true }
                } footer: {
                    if !tokensValid {
                        Text("문구에는 고른 값의 이름만 넣을 수 있어요").foregroundStyle(Theme.destructive)
                    }
                }
                Section("버튼 문구") {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            Chip(title: "완료", isOn: choice == .useDefault) { choice = .useDefault }
                            ForEach(Self.presets, id: \.self) { label in
                                Chip(title: label, isOn: choice == .preset(label)) { choice = .preset(label) }
                            }
                            Chip(title: String(localized: "직접 입력"), isOn: choice == .custom) { choice = .custom }
                        }
                    }
                    if choice == .custom {
                        TextField("버튼 문구", text: $customLabel)
                            .limit($customLabel, CreateLimit.buttonLabel)
                    }
                }
            }
            .createFormStyle()
            .sheet(isPresented: $editsWorkflow) {
                WorkflowEditorView(workflow: draft.workflow, title: draft.title, body: draft.body, round: false) { workflow, title, body in
                    draft.workflow = workflow
                    draft.title = title
                    draft.body = body
                }
            }
            .navigationTitle("단계 설정")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("취소") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("저장") { save() }.disabled(!canSave)
                }
            }
        }
        .tint(Theme.link)
        .preferredColorScheme(.dark)
    }

    @ViewBuilder private var whenText: some View {
        if draft.offsetDays == 0 {
            Text("당일")
        } else {
            let label = CreateStore.filled(dateLabel) ? CreateStore.trimmed(dateLabel) : String(localized: "기준 날짜")
            Text("\(label) \(draft.offsetDays)일 전")
        }
    }

    private func save() {
        var step = draft
        switch choice {
        case .useDefault: step.buttonLabel = nil
        case let .preset(label): step.buttonLabel = label
        case .custom: step.buttonLabel = CreateStore.trimmed(customLabel)
        }
        onSave(step)
        dismiss()
    }
}

#if DEBUG
#Preview("㉜ 단계 설정") {
    StepEditorSheet(step: DateStepDraft(title: "환전하기", offsetDays: 3, body: "환율을 확인하세요", buttonLabel: "확인했어요"),
                    dateLabel: "출국일") { _ in }
}

#Preview("㉜ 단계 설정 · 데이터 연결") {
    StepEditorSheet(step: DateStepDraft(title: "오늘 환율 {{환율}}원", offsetDays: 7, body: "전날보다 {{변동}}원이에요",
                                        workflow: SampleData.fxWorkflow),
                    dateLabel: "출국일") { _ in }
}

#Preview("㉜ 단계 설정 · 새 단계 (저장 꺼짐)") {
    StepEditorSheet(step: DateStepDraft(), dateLabel: "출국일") { _ in }
}
#endif
