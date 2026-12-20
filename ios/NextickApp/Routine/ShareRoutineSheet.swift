import NextickKit
import SwiftUI

/// ⑧ 내 루틴을 허브에 공유. Only the structure goes up; the server drops dates and check history.
struct ShareRoutineSheet: View {
    let detail: RoutineDetail
    let session: SessionStore
    let onShared: () -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var name: String
    @State private var description = ""
    @State private var sourceNote = ""
    @State private var category: NextickKit.Category?
    @State private var categories: [NextickKit.Category] = []
    @State private var isSending = false
    @State private var failed = false
    @State private var bannedField: String?
    @State private var failure: CommunityFailure?

    init(detail: RoutineDetail, session: SessionStore, onShared: @escaping () -> Void) {
        self.detail = detail
        self.session = session
        self.onShared = onShared
        _name = State(initialValue: CreateStore.clip(detail.name, CreateLimit.name))
    }

    private var canSend: Bool {
        !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && category != nil && !isSending
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("루틴") {
                    Text(verbatim: "\(detail.emoji) \(detail.name) \(summary)")
                }
                Section {
                    TextField("제목", text: $name)
                        .limit($name, CreateLimit.name)
                } header: {
                    Text("제목")
                } footer: {
                    banned("name")
                }
                Section {
                    TextField("설명", text: $description, axis: .vertical)
                        .lineLimit(3...8)
                        .limit($description, CreateLimit.description)
                } header: {
                    Text("설명")
                } footer: {
                    banned("description")
                }
                Section("카테고리") {
                    NavigationLink {
                        CategoryListView(categories: categories, onPick: { category = $0 })
                    } label: {
                        if let category {
                            Text(verbatim: "\(category.emoji) \(category.name)")
                        } else {
                            Text("카테고리 선택").foregroundStyle(Theme.tertiaryText)
                        }
                    }
                }
                Section {
                    TextField("예: NGSL, CC BY-SA 4.0", text: $sourceNote)
                        .limit($sourceNote, CreateLimit.sourceNote)
                } header: {
                    Text("자료 출처")
                } footer: {
                    banned("sourceNote")
                }
                Section {
                } footer: {
                    VStack(alignment: .leading, spacing: 8) {
                        if failed {
                            Text("올리지 못했어요. 다시 시도해 주세요.").foregroundStyle(Theme.destructive)
                        }
                        if bannedField == "other" {
                            Text("단계나 항목에 부적절한 표현이 있어요. 루틴을 수정한 뒤 다시 올려 주세요.")
                                .foregroundStyle(Theme.destructive)
                        }
                        Text("내 날짜·체크 기록은 공유되지 않고, 단계와 D-day 간격만 올라가요.")
                    }
                }
            }
            .createFormStyle()
            .navigationTitle("허브에 공유")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("취소") { dismiss() }.disabled(isSending)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("올리기") { Task { await send() } }.disabled(!canSend)
                }
            }
            .task { await loadCategories() }
            .failureAlert($failure)
        }
        .preferredColorScheme(.dark)
        .interactiveDismissDisabled(isSending)
    }

    @ViewBuilder private func banned(_ field: String) -> some View {
        if bannedField == field {
            Text("부적절한 표현이 있어요. 고쳐서 다시 저장해 주세요.").foregroundStyle(Theme.destructive)
        }
    }

    private var summary: String {
        switch detail.kind {
        case .date: String(localized: "\(detail.items.count)단계")
        case .cycle: String(localized: "\(detail.cycle?.count ?? detail.progress.total)회")
        case .list: String(localized: "\(detail.list?.itemCount ?? detail.items.count)개")
        }
    }

    private func loadCategories() async {
        guard categories.isEmpty else { return }
        categories = (try? await session.call { try await $0.categories() }) ?? []
        if category == nil, let id = detail.categoryId { category = categories.first { $0.id == id } }
    }

    private func send() async {
        guard let category else { return }
        failed = false
        bannedField = nil
        isSending = true
        defer { isSending = false }
        func nilIfBlank(_ s: String) -> String? {
            let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
            return t.isEmpty ? nil : t
        }
        let request = ShareRoutineRequest(
            name: name.trimmingCharacters(in: .whitespacesAndNewlines), description: nilIfBlank(description),
            categoryId: category.id, sourceNote: nilIfBlank(sourceNote))
        do {
            _ = try await session.call { try await $0.shareRoutine(id: detail.id, request) }
            onShared()
            dismiss()
        } catch let APIError.http(status, code, field) where status == 422 && code == "banned_word" {
            // 제목·설명·출처만 이 화면에서 고칠 수 있다. 나머지(단계·항목 등)는 따로 안내한다.
            switch field {
            case "name", "description", "sourceNote": bannedField = field
            default: bannedField = "other"
            }
        } catch {
            // 409 hidden: 원본 템플릿이 운영 정책으로 숨겨져 다시 올릴 수 없다.
            if CommunityFailure(error) == .hidden { failure = .hidden } else { failed = true }
        }
    }
}
