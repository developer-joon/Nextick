import NextickKit
import SwiftUI

/// ⑲ 만들기 3: 설명과 공개. `제목` is the same value as 2/3's name.
struct PublishForm: View {
    @Bindable var store: CreateStore
    let onSaved: (String) -> Void

    var body: some View {
        Form {
            Section {
                TextField("제목", text: $store.name)
                    .limit($store.name, CreateLimit.name)
            } header: {
                Text("제목")
            } footer: {
                BannedNote(store: store, field: "name")
            }
            Section {
                TextField("설명", text: $store.description, axis: .vertical)
                    .lineLimit(3...8)
                    .limit($store.description, CreateLimit.description)
            } header: {
                Text("설명")
            } footer: {
                BannedNote(store: store, field: "description")
            }
            Section("카테고리") {
                NavigationLink {
                    CategoryListView(categories: store.categories, onPick: { store.category = $0 })
                } label: {
                    if let category = store.category {
                        Text(verbatim: "\(category.emoji) \(category.name)")
                    } else {
                        Text("카테고리 선택").foregroundStyle(Theme.tertiaryText)
                    }
                }
            }
            Section {
                TextField("예: NGSL, CC BY-SA 4.0", text: $store.sourceNote)
                    .limit($store.sourceNote, CreateLimit.sourceNote)
            } header: {
                Text("자료 출처 (남의 자료를 썼다면)")
            } footer: {
                BannedNote(store: store, field: "sourceNote")
            }
            Section {
                Toggle("허브에 공개", isOn: $store.published).tint(Theme.done)
            }
            Section {
                Button { Task { await save() } } label: {
                    Group { if store.isSaving { ProgressView() } else { Text("저장") } }
                        .font(.system(size: 17, weight: .bold))
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity, minHeight: 50)
                        .background(Theme.accent.opacity(store.canSave ? 1 : 0.4), in: RoundedRectangle(cornerRadius: 14))
                }
                .buttonStyle(.plain)
                .disabled(!store.canSave)
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets())
            } footer: {
                VStack(alignment: .leading, spacing: 8) {
                    if store.saveFailed {
                        Text("저장하지 못했어요. 다시 시도해 주세요.").foregroundStyle(Theme.destructive)
                    }
                    Text("내 날짜와 체크 기록은 올라가지 않아요. 저작권을 침해한 루틴은 신고로 내려갈 수 있어요.")
                }
                .padding(.top, 8)
            }
        }
        .createFormStyle()
        .task { await store.loadCategoriesIfNeeded() }
    }

    private func save() async {
        if case let .saved(id) = await store.save() { onSaved(id) }
    }
}

#if DEBUG
#Preview("⑲ 설명과 공개 · 카테고리 전 (저장 꺼짐)") {
    CreateFlowView(session: .shared, routines: RoutineStore(loadRoutines: { [] }, loadRecommended: { [] }),
                   store: .preview(step: .publish, kind: .date))
}

#Preview("⑲ 설명과 공개 · 금칙어") {
    let store = CreateStore.preview(step: .publish, kind: .cycle,
                                    save: { _ in throw APIError.http(status: 422, code: "banned_word", field: "description") })
    store.category = SampleData.categories.first
    store.description = "설명"
    return CreateFlowView(session: .shared, routines: RoutineStore(loadRoutines: { [] }, loadRecommended: { [] }), store: store)
}
#endif
