import NextickKit
import SwiftUI

/// ⑰ 종류 고르기와 단계 이동 (`새 루틴 n/3`). Saving opens the start sheet; starting or closing it ends the flow.
/// In edit mode (`루틴 수정 n/3`, from ㊲) the flow starts on 2/3 and saving just closes it.
struct CreateFlowView: View {
    let session: SessionStore
    let routines: RoutineStore
    @State private var store: CreateStore
    @State private var savedTemplate: SavedTemplate?
    @Environment(\.dismiss) private var dismiss

    private struct SavedTemplate: Identifiable { let id: String }

    init(session: SessionStore, routines: RoutineStore, store: CreateStore? = nil) {
        self.session = session
        self.routines = routines
        _store = State(initialValue: store ?? CreateStore(session: session))
    }

    var body: some View {
        NavigationStack {
            content
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Theme.background)
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) {
                        if store.step == .kind || (store.isEditing && store.step == .form) {
                            Button("취소") { dismiss() }
                        } else {
                            Button { store.back() } label: {
                                HStack(spacing: 2) { Image(systemName: "chevron.left"); Text("뒤로") }
                            }
                            .disabled(store.isSaving)
                        }
                    }
                    if store.step != .publish {
                        ToolbarItem(placement: .topBarTrailing) {
                            Button("다음") { store.next() }.disabled(!store.canProceed)
                        }
                    }
                }
        }
        .tint(Theme.link)
        .preferredColorScheme(.dark)
        .sheet(item: $savedTemplate, onDismiss: { dismiss() }) { saved in
            StartRoutineSheet(kind: store.kind ?? .date,
                              dateLabel: store.kind == .date ? CreateStore.trimmed(store.dateLabel) : nil,
                              defaultPerDay: store.kind == .list ? store.listDraft.perDay : nil,
                              defaultSendMode: store.kind == .list ? store.listDraft.sendMode : nil,
                              dataTargets: dataTargets) { request in
                let id = try await StartRoutineSheet.startTemplate(saved.id, request, session: session, routines: routines)
                savedTemplate = nil
                return id
            }
            .presentationDetents(dataTargets.isEmpty ? [.medium] : [.medium, .large])
            .presentationBackground(Theme.surface)
            .preferredColorScheme(.dark)
        }
    }

    /// The saved template's workflows, keyed like the server: `cycle`, or the step's 1-based position.
    private var dataTargets: [StartDataTarget] {
        switch store.kind {
        case .date:
            store.sortedSteps.enumerated().compactMap { i, step in
                step.workflow.map {
                    StartDataTarget(key: String(i + 1), title: StartDataTarget.stepTitle(CreateStore.trimmed(step.title), offsetDays: step.offsetDays),
                                    workflow: $0)
                }
            }
        case .cycle: store.cycle.workflow.map { [StartDataTarget(key: "cycle", title: "", workflow: $0)] } ?? []
        default: []
        }
    }

    private var title: LocalizedStringKey {
        store.isEditing ? "루틴 수정 \(store.step.rawValue)/3" : "새 루틴 \(store.step.rawValue)/3"
    }

    @ViewBuilder private var content: some View {
        switch store.step {
        case .kind: KindPicker(store: store)
        case .form:
            switch store.kind {
            case .date: DateRoutineForm(store: store)
            case .cycle: CycleRoutineForm(store: store)
            case .list: ListRoutineForm(store: store)
            case nil: EmptyView()
            }
        case .publish:
            PublishForm(store: store) { id in
                if store.isEditing { dismiss() } else { savedTemplate = SavedTemplate(id: id) }
            }
        }
    }
}

/// ⑰ 종류 고르기.
private struct KindPicker: View {
    @Bindable var store: CreateStore

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                Text("언제 알릴까요?")
                    .font(.system(size: 14))
                    .foregroundStyle(Theme.tertiaryText)
                    .padding(.horizontal, 4)
                card(.date, title: "📅 기준 날짜로부터", detail: "출국일 D-45처럼 날짜에 맞춰 알림", example: "예: 여행, 이사, 결혼")
                card(.cycle, title: "🔁 정해진 주기로", detail: "매월 25일, 120회처럼 반복", example: "예: 적금, 약 복용")
                card(.list, title: "📚 매일 다른 내용으로", detail: "목록을 하루 몇 개씩 순서대로", example: "예: 영어 단어, 명언, 운동")
                Text("가져온 사람은 날짜와 알림 시간만 넣으면 시작할 수 있어요.")
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.tertiaryText)
                    .padding(.horizontal, 4)
                    .padding(.top, 4)
            }
            .padding(16)
        }
    }

    private func card(_ kind: RoutineKind, title: LocalizedStringKey, detail: LocalizedStringKey,
                      example: LocalizedStringKey) -> some View {
        Button { store.kind = kind } label: {
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.system(size: 17, weight: .bold)).foregroundStyle(.white)
                Text(detail).font(.system(size: 14)).foregroundStyle(Theme.secondaryText)
                Text(example).font(.system(size: 14)).foregroundStyle(Theme.secondaryText)
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 16))
            .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(store.kind == kind ? Theme.accent : .clear, lineWidth: 2))
        }
        .buttonStyle(.plain)
    }
}

// MARK: - Shared form parts

/// 이름 칸 with the emoji box in front. An empty emoji means the category's emoji.
struct CreateNameSection: View {
    @Bindable var store: CreateStore

    var body: some View {
        Section {
            HStack(spacing: 10) {
                TextField(text: $store.emoji) { Text(verbatim: store.category?.emoji ?? "🙂") }
                    .multilineTextAlignment(.center)
                    .frame(width: 32)
                    .onChange(of: store.emoji) { _, new in
                        let one = CreateStore.clip(String(new.suffix(1)), CreateLimit.emoji)
                        if one != new { store.emoji = one }
                    }
                Divider()
                TextField("이름", text: $store.name)
                    .limit($store.name, CreateLimit.name)
            }
        } header: {
            Text("이름")
        } footer: {
            BannedNote(store: store, field: "name")
        }
    }
}

/// Red note under a field the server rejected with `banned_word`.
struct BannedNote: View {
    let store: CreateStore
    let field: String

    var body: some View {
        if store.bannedField == field {
            Text("부적절한 표현이 있어요. 고쳐서 다시 저장해 주세요.").foregroundStyle(Theme.destructive)
        }
    }
}

extension View {
    /// Keeps `text` within `max` UTF-16 units while typing.
    func limit(_ text: Binding<String>, _ max: Int) -> some View {
        onChange(of: text.wrappedValue) { _, new in
            let clipped = CreateStore.clip(new, max)
            if clipped != new { text.wrappedValue = clipped }
        }
    }

    /// Dark grouped form look shared by the create screens.
    func createFormStyle() -> some View {
        scrollContentBackground(.hidden)
            .background(Theme.background)
            .scrollDismissesKeyboard(.interactively)
    }
}

#if DEBUG
#Preview("⑰ 종류 고르기") {
    CreateFlowView(session: .shared, routines: RoutineStore(loadRoutines: { [] }, loadRecommended: { [] }),
                   store: .preview(kind: .date))
}

#Preview("루틴 수정") {
    let store = CreateStore.preview()
    store.prefill(SampleData.templateDetail)
    return CreateFlowView(session: .shared, routines: RoutineStore(loadRoutines: { [] }, loadRecommended: { [] }), store: store)
}
#endif
