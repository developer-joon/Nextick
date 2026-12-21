import Foundation
import NextickKit
import Observation

/// Input limits from the global constraints. Lengths are UTF-16 units, the same as the server's `String.length`.
enum CreateLimit {
    static let name = 40, description = 500, sourceNote = 200, dateLabel = 20, buttonLabel = 20
    static let title = 100, body = 500, field = 200, column = 20, emoji = 16
    static let steps = 100, listItems = 1000
    static let offsetDays = 0...3650, interval = 1...365, count = 1...1000, perDay = 1...100
}

/// Workflow rules from the global constraints (the server's `parseWorkflow`).
enum WorkflowRules {
    static let values = 1...5
    static let label = 20, fallbackTitle = 100, fallbackBody = 500, detail = 1000

    /// `{{이름}}` names in `text`, same pattern as the server's `tokens`.
    static func tokens(_ text: String) -> [String] {
        text.matches(of: #/\{\{([^{}]*)\}\}/#).map { String($0.output.1) }
    }

    /// The unit's title/body and the workflow's detail may only use the value labels (plus `회차` for a cycle).
    /// Without a workflow only `회차` (cycle) is allowed.
    static func tokensAllowed(_ texts: [String], workflow: Workflow?, round: Bool) -> Bool {
        let allowed = Set((workflow?.values.map(\.label) ?? []) + (round ? ["회차"] : []))
        return (texts + [workflow?.detail ?? ""]).flatMap(tokens).allSatisfy(allowed.contains)
    }
}

/// One step of a date routine (㉜).
struct DateStepDraft: Identifiable, Equatable {
    let id = UUID()
    var title = ""
    var offsetDays = 0
    var body = ""
    /// `nil` uses the routine's default button label.
    var buttonLabel: String?
    /// ⑳ 데이터 연결.
    var workflow: Workflow?
}

enum CycleUnit: String, CaseIterable { case day, week, month }

struct CycleDraft: Equatable {
    var unit: CycleUnit = .month
    var interval = 1
    var count = 12
    var title = ""
    var body = ""
    /// 1 (Mon) ~ 7 (Sun); only sent with `.week`. Empty means the start date's weekday.
    var weekdays: Set<Int> = []
    /// 공휴일엔 쉬기.
    var skipHolidays = false
    /// ⑳ 데이터 연결.
    var workflow: Workflow?
}

/// Filled by the list form (⑱ ㊹ ㊺).
struct ListDraft: Equatable {
    var format: ListFormat = .vocab
    /// Column names for `.custom` (1~3). Presets come from `format.presetColumns`.
    var columns: [String] = [""]
    var items: [[String]] = []
    var perDay = 10
    var sendMode: SendMode = .each
    var buttonLabel = "완료"
}

/// State of the create flow (⑰ → 2/3 → ⑲): the values being made, validation and saving.
@MainActor
@Observable
final class CreateStore {
    enum Step: Int { case kind = 1, form, publish }
    enum SaveResult: Equatable { case saved(String), banned(String), failed }

    var step: Step = .kind
    var kind: RoutineKind?

    var name = ""
    var emoji = ""
    /// Routine default button label (date, cycle). The list kind uses `listDraft.buttonLabel`.
    var buttonLabel = "완료"
    var dateLabel = ""
    var dateSteps: [DateStepDraft] = []
    var cycle = CycleDraft()
    var listDraft = ListDraft()

    var description = ""
    var sourceNote = ""
    var category: NextickKit.Category?
    var published = true

    /// Field the server rejected with `banned_word`; shown under that field until the next save.
    private(set) var bannedField: String?
    private(set) var saveFailed = false
    private(set) var isSaving = false
    private(set) var categories: [NextickKit.Category] = []
    /// Edit mode (from ㊲): saving updates this template and the start sheet is not opened.
    private(set) var isEditing = false
    /// Edit mode: the saved category, picked once the categories are loaded.
    private var pendingCategoryID: String?

    private let createTemplate: @MainActor (CreateTemplateRequest) async throws -> String
    private let loadCategories: @MainActor () async throws -> [NextickKit.Category]

    init(createTemplate: @escaping @MainActor (CreateTemplateRequest) async throws -> String,
         loadCategories: @escaping @MainActor () async throws -> [NextickKit.Category]) {
        self.createTemplate = createTemplate
        self.loadCategories = loadCategories
    }

    convenience init(session: SessionStore) {
        self.init(
            createTemplate: { request in try await session.call { try await $0.createTemplate(request) } },
            loadCategories: { try await session.call { try await $0.categories() } })
    }

    /// Edit mode for one of my templates. `detail` must come from the author's `template(id:edit: true)`,
    /// which carries every item, the item bodies and buttons, the cycle text and `published`.
    /// `published` (from the ㊲ row) is used only when the detail lacks it.
    convenience init(session: SessionStore, editing detail: TemplateDetail, published: Bool = true) {
        self.init(
            createTemplate: { request in try await session.call { try await $0.updateTemplate(id: detail.id, request) } },
            loadCategories: { try await session.call { try await $0.categories() } })
        prefill(detail, published: published)
    }

    /// Fills every field from a saved template and starts on 2/3; the kind stays fixed.
    func prefill(_ detail: TemplateDetail, published fallback: Bool = true) {
        isEditing = true
        step = .form
        kind = detail.kind
        name = detail.name
        emoji = detail.emoji
        description = detail.description
        sourceNote = detail.sourceNote
        published = detail.published ?? fallback
        pendingCategoryID = detail.categoryId
        switch detail.kind {
        case .date:
            buttonLabel = detail.buttonLabel
            dateLabel = detail.dateLabel ?? ""
            dateSteps = detail.items.map {
                DateStepDraft(title: $0.title, offsetDays: $0.offsetDays ?? 0, body: $0.body ?? "", buttonLabel: $0.buttonLabel,
                              workflow: $0.workflow)
            }
        case .cycle:
            buttonLabel = detail.buttonLabel
            let c = detail.cycle
            cycle = CycleDraft(unit: c?.unit.flatMap(CycleUnit.init(rawValue:)) ?? .month, interval: c?.interval ?? 1,
                               count: c?.count ?? 12, title: c?.title ?? "", body: c?.body ?? "",
                               weekdays: Set(c?.weekdays ?? []), skipHolidays: c?.skipHolidays ?? false,
                               workflow: c?.workflow)
        case .list:
            let l = detail.list
            let format = l?.format ?? .custom
            listDraft = ListDraft(format: format, columns: format == .custom ? (l?.columns ?? [""]) : [""],
                                  items: detail.items.map(\.fields), perDay: l?.perDay ?? 10,
                                  sendMode: l?.sendMode ?? .each, buttonLabel: detail.buttonLabel)
        }
    }

    func loadCategoriesIfNeeded() async {
        if categories.isEmpty { categories = (try? await loadCategories()) ?? [] }
        if category == nil, let id = pendingCategoryID { category = categories.first { $0.id == id } }
    }

    // MARK: - Steps (date kind)

    /// Largest D-n first, whatever the stored order. Equal D-n keep the stored (dragged) order.
    var sortedSteps: [DateStepDraft] {
        dateSteps.enumerated().sorted { a, b in
            a.element.offsetDays != b.element.offsetDays ? a.element.offsetDays > b.element.offsetDays : a.offset < b.offset
        }.map(\.element)
    }

    func upsertStep(_ step: DateStepDraft) {
        if let i = dateSteps.firstIndex(where: { $0.id == step.id }) {
            dateSteps[i] = step
        } else if dateSteps.count < CreateLimit.steps {
            dateSteps.append(step)
        }
    }

    /// Offsets are positions in `sortedSteps`. A move across different D-n snaps back to D-n order.
    func moveSteps(from source: IndexSet, to destination: Int) {
        var ordered = sortedSteps
        ordered.move(fromOffsets: source, toOffset: destination)
        dateSteps = ordered
    }

    func deleteSteps(at offsets: IndexSet) {
        let ids = Set(offsets.map { sortedSteps[$0].id })
        dateSteps.removeAll { ids.contains($0.id) }
    }

    // MARK: - Items (list kind)

    /// Column names of the chosen format; the user's names for `.custom`.
    var listColumns: [String] { listDraft.format.presetColumns ?? listDraft.columns }

    /// How many more items fit under the 1000-item limit.
    var listRoom: Int { CreateLimit.listItems - listDraft.items.count }

    /// Adding needs room and, for `.custom`, every column named.
    var canAddListItems: Bool {
        listRoom > 0 && (listDraft.format != .custom || listDraft.columns.allSatisfy(Self.filled))
    }

    /// Changing the format clears the items (the form confirms first when there are any).
    func setListFormat(_ format: ListFormat) {
        guard format != listDraft.format else { return }
        listDraft.format = format
        listDraft.items = []
        if format == .custom { listDraft.columns = [""] }
    }

    func addListColumn() {
        guard listDraft.columns.count < 3 else { return }
        listDraft.columns.append("")
        for i in listDraft.items.indices { listDraft.items[i].append("") }
    }

    /// The first column can't be removed. Items lose that column's field.
    func removeListColumn(at index: Int) {
        guard index > 0, index < listDraft.columns.count else { return }
        listDraft.columns.remove(at: index)
        for i in listDraft.items.indices where index < listDraft.items[i].count { listDraft.items[i].remove(at: index) }
    }

    /// Adds up to the 1000-item limit; fields are cut to 200 characters.
    func addListItems(_ items: [[String]]) {
        guard listRoom > 0 else { return }
        listDraft.items += items.prefix(listRoom).map { $0.map { Self.clip($0, CreateLimit.field) } }
    }

    func updateListItem(at index: Int, _ fields: [String]) {
        guard listDraft.items.indices.contains(index) else { return }
        listDraft.items[index] = fields.map { Self.clip($0, CreateLimit.field) }
    }

    func moveListItems(from source: IndexSet, to destination: Int) {
        listDraft.items.move(fromOffsets: source, toOffset: destination)
    }

    func deleteListItems(at offsets: IndexSet) {
        listDraft.items.remove(atOffsets: offsets)
    }

    // MARK: - Validation

    static func trimmed(_ s: String) -> String { s.trimmingCharacters(in: .whitespacesAndNewlines) }
    static func filled(_ s: String) -> Bool { !trimmed(s).isEmpty }

    /// Cuts `text` to at most `max` UTF-16 units without splitting a character.
    static func clip(_ text: String, _ max: Int) -> String {
        guard text.utf16.count > max else { return text }
        var out = ""
        for ch in text {
            if out.utf16.count + String(ch).utf16.count > max { break }
            out.append(ch)
        }
        return out
    }

    var canProceed: Bool {
        switch step {
        case .kind: kind != nil
        case .form: formReady
        case .publish: false
        }
    }

    /// "다음" on 2/3.
    var formReady: Bool {
        guard Self.filled(name) else { return false }
        switch kind {
        case .date:
            return Self.filled(dateLabel) && Self.filled(buttonLabel) && !dateSteps.isEmpty
                && dateSteps.allSatisfy {
                    Self.filled($0.title) && WorkflowRules.tokensAllowed([$0.title, $0.body], workflow: $0.workflow, round: false)
                }
        case .cycle:
            return Self.filled(buttonLabel) && Self.filled(cycle.title)
                && CreateLimit.interval.contains(cycle.interval) && CreateLimit.count.contains(cycle.count)
                && WorkflowRules.tokensAllowed([cycle.title, cycle.body], workflow: cycle.workflow, round: true)
        case .list:
            return listReady
        case nil:
            return false
        }
    }

    private var listReady: Bool {
        let l = listDraft
        guard Self.filled(l.buttonLabel), CreateLimit.perDay.contains(l.perDay),
              (1...CreateLimit.listItems).contains(l.items.count) else { return false }
        if l.format == .custom, !(1...3).contains(l.columns.count) || !l.columns.allSatisfy(Self.filled) { return false }
        let required = l.format.requiredCount
        return l.items.allSatisfy { fields in (0..<required).allSatisfy { $0 < fields.count && Self.filled(fields[$0]) } }
    }

    var canSave: Bool { formReady && category != nil && !isSaving }

    func next() {
        guard canProceed, let next = Step(rawValue: step.rawValue + 1) else { return }
        step = next
    }

    func back() {
        guard let previous = Step(rawValue: step.rawValue - 1) else { return }
        step = previous
    }

    // MARK: - Save

    func request() -> CreateTemplateRequest? {
        guard let kind, let category else { return nil }
        let t = Self.trimmed
        let content: CreateTemplateRequest.Content
        let label: String
        switch kind {
        case .date:
            content = .date(dateLabel: t(dateLabel), items: sortedSteps.map {
                .init(title: t($0.title), body: $0.body, buttonLabel: $0.buttonLabel.map(t), offsetDays: $0.offsetDays,
                      workflow: $0.workflow)
            })
            label = buttonLabel
        case .cycle:
            let weekdays = cycle.unit == .week && !cycle.weekdays.isEmpty ? cycle.weekdays.sorted() : nil
            content = .cycle(unit: cycle.unit.rawValue, interval: cycle.interval, count: cycle.count,
                             title: t(cycle.title), body: cycle.body, weekdays: weekdays,
                             skipHolidays: cycle.skipHolidays, workflow: cycle.workflow)
            label = buttonLabel
        case .list:
            let l = listDraft
            content = .list(format: l.format, columns: l.format == .custom ? l.columns.map(t) : nil,
                             perDay: l.perDay, sendMode: l.sendMode, items: l.items.map { $0.map(t) })
            label = l.buttonLabel
        }
        return CreateTemplateRequest(
            name: t(name), emoji: emoji.isEmpty ? nil : emoji, categoryId: category.id,
            description: Self.filled(description) ? description : nil,
            sourceNote: Self.filled(sourceNote) ? t(sourceNote) : nil,
            published: published, buttonLabel: t(label), content: content)
    }

    /// 2/3 holds name, dateLabel, buttonLabel, items, cycle and list; 3/3 holds description and sourceNote.
    static func step(forBannedField field: String) -> Step {
        field == "description" || field == "sourceNote" ? .publish : .form
    }

    func save() async -> SaveResult {
        guard canSave, let request = request() else { return .failed }
        bannedField = nil
        saveFailed = false
        isSaving = true
        defer { isSaving = false }
        do {
            return .saved(try await createTemplate(request))
        } catch let APIError.http(status, code, field?) where status == 422 && code == "banned_word" {
            bannedField = field
            step = Self.step(forBannedField: field)
            return .banned(field)
        } catch {
            saveFailed = true
            return .failed
        }
    }
}

#if DEBUG
extension CreateStore {
    /// Preview state: no network, categories from sample data.
    static func preview(step: Step = .kind, kind: RoutineKind? = nil,
                        save: @escaping @MainActor (CreateTemplateRequest) async throws -> String = { _ in "t-new" }) -> CreateStore {
        let store = CreateStore(createTemplate: save, loadCategories: { SampleData.categories })
        store.step = step
        store.kind = kind
        switch kind {
        case .date:
            store.name = "해외여행 환전"
            store.emoji = "💰"
            store.dateLabel = "출국일"
            store.dateSteps = [
                DateStepDraft(title: "짐 싸기", offsetDays: 1),
                DateStepDraft(title: "여권 만료일 확인", offsetDays: 45, buttonLabel: "확인했어요"),
                DateStepDraft(title: "환전하기", offsetDays: 3, body: "환율을 확인하세요"),
            ]
        case .cycle:
            store.name = "10년 내집마련 적금"
            store.emoji = "🏠"
            store.cycle = CycleDraft(unit: .month, interval: 1, count: 120, title: "이번 달 납입일이에요", body: "{{회차}}회차 납입할 차례예요")
            store.buttonLabel = "납입했어요"
        case .list:
            store.name = "토익 필수 영단어"
            store.emoji = "📖"
            store.listDraft.items = [
                ["deadline", "마감 기한", "The deadline is next Friday."],
                ["agree", "동의하다", ""],
                ["budget", "예산", "We need a budget, a big one."],
                ["receipt", "영수증", ""],
                ["schedule", "일정", "Let me check my schedule."],
            ]
            store.listDraft.buttonLabel = "외웠어요"
        case nil:
            break
        }
        return store
    }
}
#endif
