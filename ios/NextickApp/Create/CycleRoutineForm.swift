import NextickKit
import SwiftUI

/// ㉛ 만들기 2: 주기형.
struct CycleRoutineForm: View {
    @Bindable var store: CreateStore
    @State private var editsWorkflow = false

    private var tokensValid: Bool {
        WorkflowRules.tokensAllowed([store.cycle.title, store.cycle.body], workflow: store.cycle.workflow, round: true)
    }

    var body: some View {
        Form {
            CreateNameSection(store: store)
            Section {
                Picker("주기", selection: $store.cycle.unit) {
                    Text("매일").tag(CycleUnit.day)
                    Text("매주").tag(CycleUnit.week)
                    Text("매월").tag(CycleUnit.month)
                }
                .pickerStyle(.segmented)
                if store.cycle.unit == .week {
                    weekdayChips
                }
                HStack {
                    Text("간격")
                    Spacer()
                    NumberField(value: $store.cycle.interval, range: CreateLimit.interval)
                    Text(unitSuffix)
                }
                HStack {
                    Text("총 횟수")
                    Spacer()
                    NumberField(value: $store.cycle.count, range: CreateLimit.count)
                    Text("회")
                }
            } header: {
                HStack {
                    Text("주기 · 총 횟수")
                    Spacer()
                    Text(summary).foregroundStyle(Theme.link)
                }
            } footer: {
                BannedNote(store: store, field: "cycle")
            }
            Section {
                Toggle("공휴일엔 쉬기", isOn: $store.cycle.skipHolidays)
            } footer: {
                Text("켜면 공휴일과 대체공휴일에는 알림을 보내지 않아요. 쉰 날도 한 회차로 세요.")
            }
            Section("알림 제목") {
                TextField("예: 이번 달 납입일이에요", text: $store.cycle.title)
                    .limit($store.cycle.title, CreateLimit.title)
            }
            Section {
                TextField("알림 내용", text: $store.cycle.body, axis: .vertical)
                    .lineLimit(2...6)
                    .limit($store.cycle.body, CreateLimit.body)
            } header: {
                Text("알림 내용")
            } footer: {
                Text("{{회차}}를 넣으면 회차 숫자로 바뀌어요")
            }
            Section {
                WorkflowLinkRow(workflow: store.cycle.workflow) { editsWorkflow = true }
            } footer: {
                if !tokensValid {
                    Text("문구에는 고른 값의 이름만 넣을 수 있어요").foregroundStyle(Theme.destructive)
                }
            }
            Section {
                TextField("완료", text: $store.buttonLabel)
                    .limit($store.buttonLabel, CreateLimit.buttonLabel)
            } header: {
                Text("버튼 문구")
            } footer: {
                VStack(alignment: .leading, spacing: 8) {
                    BannedNote(store: store, field: "buttonLabel")
                    Text("날짜는 받는 사람의 시작일로 정해져요.")
                }
            }
        }
        .createFormStyle()
        .sheet(isPresented: $editsWorkflow) {
            WorkflowEditorView(workflow: store.cycle.workflow, title: store.cycle.title, body: store.cycle.body,
                               round: true) { workflow, title, body in
                store.cycle.workflow = workflow
                store.cycle.title = title
                store.cycle.body = body
            }
        }
    }

    private var weekdayChips: some View { WeekdayChips(selection: $store.cycle.weekdays) }

    private var unitSuffix: LocalizedStringKey {
        switch store.cycle.unit {
        case .day: "일마다"
        case .week: "주마다"
        case .month: "개월마다"
        }
    }

    /// e.g. `매월 120회`, `2주마다 10회`.
    private var summary: LocalizedStringKey {
        let c = store.cycle
        switch (c.unit, c.interval) {
        case (.day, 1): return "매일 \(c.count)회"
        case (.week, 1): return "매주 \(c.count)회"
        case (.month, 1): return "매월 \(c.count)회"
        case (.day, _): return "\(c.interval)일마다 \(c.count)회"
        case (.week, _): return "\(c.interval)주마다 \(c.count)회"
        case (.month, _): return "\(c.interval)개월마다 \(c.count)회"
        }
    }
}

/// 요일 칩 (several), shared by ㉛ and ④. None picked keeps the start date's weekday.
struct WeekdayChips: View {
    @Binding var selection: Set<Int>

    private static let weekdayNames: [LocalizedStringKey] = ["월", "화", "수", "목", "금", "토", "일"]

    var body: some View {
        HStack(spacing: 4) {
            Text("요일")
            Spacer(minLength: 8)
            ForEach(1...7, id: \.self) { day in
                let isOn = selection.contains(day)
                Button {
                    if isOn { selection.remove(day) } else { selection.insert(day) }
                } label: {
                    Text(Self.weekdayNames[day - 1])
                        .font(.system(size: 14, weight: .semibold))
                        .frame(width: 32, height: 32)
                        .foregroundStyle(isOn ? .white : Theme.secondaryText)
                        .background(isOn ? Theme.accent : Theme.secondaryButton, in: Circle())
                }
                .buttonStyle(.plain)
            }
        }
    }
}

/// Digits-only field for an Int kept within `range`. Values above the range are cut to its top;
/// an empty field leaves 0, which the store's validation rejects.
private struct NumberField: View {
    @Binding var value: Int
    let range: ClosedRange<Int>
    @State private var text = ""

    var body: some View {
        TextField(text: $text) { Text(verbatim: "\(range.lowerBound)") }
            .keyboardType(.numberPad)
            .multilineTextAlignment(.trailing)
            .frame(width: 64)
            .onAppear { text = "\(value)" }
            .onChange(of: text) { _, new in
                let digits = String(new.filter(\.isWholeNumber).prefix(String(range.upperBound).count))
                let number = min(Int(digits) ?? 0, range.upperBound)
                let shown = digits.isEmpty ? "" : "\(number)"
                if shown != new { text = shown }
                value = number
            }
    }
}

#if DEBUG
#Preview("㉛ 주기형") {
    CreateFlowView(session: .shared, routines: RoutineStore(loadRoutines: { [] }, loadRecommended: { [] }),
                   store: .preview(step: .form, kind: .cycle))
}

#Preview("㉛ 주기형 · 요일과 데이터 연결") {
    let store = CreateStore.preview()
    store.prefill(SampleData.cycleDataTemplateDetail)
    return CreateFlowView(session: .shared, routines: RoutineStore(loadRoutines: { [] }, loadRecommended: { [] }), store: store)
}
#endif
