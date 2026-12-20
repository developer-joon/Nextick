import NextickKit
import SwiftUI

/// ㉚ 만들기 2: 기준 날짜형.
struct DateRoutineForm: View {
    @Bindable var store: CreateStore
    @State private var editing: DateStepDraft?

    var body: some View {
        Form {
            CreateNameSection(store: store)
            Section {
                TextField("예: 출국일", text: $store.dateLabel)
                    .limit($store.dateLabel, CreateLimit.dateLabel)
            } header: {
                Text("기준 날짜 이름")
            } footer: {
                BannedNote(store: store, field: "dateLabel")
            }
            Section {
                TextField("완료", text: $store.buttonLabel)
                    .limit($store.buttonLabel, CreateLimit.buttonLabel)
            } header: {
                Text("기본 버튼 문구")
            } footer: {
                BannedNote(store: store, field: "buttonLabel")
            }
            Section {
                ForEach(store.sortedSteps) { step in
                    Button { editing = step } label: { row(step) }
                        .buttonStyle(.plain)
                }
                .onMove { store.moveSteps(from: $0, to: $1) }
                .onDelete { store.deleteSteps(at: $0) }
                if store.dateSteps.count < CreateLimit.steps {
                    Button("＋ 단계 추가") { editing = DateStepDraft() }
                        .foregroundStyle(Theme.link)
                }
            } header: {
                Text("단계")
            } footer: {
                BannedNote(store: store, field: "items")
            }
        }
        .createFormStyle()
        .sheet(item: $editing) { step in
            StepEditorSheet(step: step, dateLabel: store.dateLabel) { store.upsertStep($0) }
        }
    }

    private func row(_ step: DateStepDraft) -> some View {
        HStack(spacing: 10) {
            Text(verbatim: "≡").foregroundStyle(Theme.tertiaryText)
            Text(verbatim: step.title).lineLimit(1)
            Spacer()
            Text(verbatim: RoutineFormat.dday(step.offsetDays))
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(Theme.link)
            Image(systemName: "chevron.right").font(.system(size: 12)).foregroundStyle(Theme.tertiaryText)
        }
        .contentShape(Rectangle())
    }
}

#if DEBUG
#Preview("㉚ 기준 날짜형") {
    CreateFlowView(session: .shared, routines: RoutineStore(loadRoutines: { [] }, loadRecommended: { [] }),
                   store: .preview(step: .form, kind: .date))
}

#Preview("㉚ 기준 날짜형 · 빈 상태 (다음 꺼짐)") {
    CreateFlowView(session: .shared, routines: RoutineStore(loadRoutines: { [] }, loadRecommended: { [] }),
                   store: { let s = CreateStore.preview(step: .form); s.kind = .date; return s }())
}
#endif
