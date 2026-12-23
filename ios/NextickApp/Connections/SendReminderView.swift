import NextickKit
import SwiftUI

/// 알림 보내기. With `editing`, saving replaces that reminder and [이 알림 멈추기] stops it.
struct SendReminderView: View {
    let connectionID: String
    let editing: SentReminder?
    var session: SessionStore = .shared
    /// Called after a reminder was sent, replaced or stopped, with the sheet already asking to close.
    var onChanged: () -> Void = {}

    private enum Schedule: Hashable { case once, weekly }

    @Environment(\.dismiss) private var dismiss
    @State private var title = ""
    @State private var text = ""
    @State private var schedule = Schedule.weekly
    @State private var onceAt = ReminderForm.defaultOnceTime(now: Date(), calendar: .current)
    @State private var weekdays: Set<Int> = []
    @State private var weeklyAt = ReminderForm.defaultOnceTime(now: Date(), calendar: .current)
    /// `nil` = 직접 입력.
    @State private var labelChip: String? = ReminderForm.defaultButtonLabel
    @State private var customLabel = ""
    @State private var responseMinutes = ReminderForm.defaultResponseMinutes
    @State private var didPrefill = false
    @State private var sending = false
    @State private var confirmsStop = false
    @State private var failure: ReminderFailure?
    @State private var alertMessage: String?

    private var isActive: Bool { editing?.active ?? true }

    private var draft: ReminderDraft? {
        let s: ReminderSchedule
        switch schedule {
        case .once:
            let p = ReminderForm.dayAndMinutes(onceAt, calendar: .current)
            s = .once(date: p.date, minutes: p.minutes)
        case .weekly:
            s = .weekly(weekdays: Array(weekdays), minutes: ReminderForm.dayAndMinutes(weeklyAt, calendar: .current).minutes)
        }
        return ReminderForm.draft(title: title, body: text, buttonLabel: labelChip ?? customLabel,
                                  responseMinutes: responseMinutes, schedule: s)
    }

    var body: some View {
        NavigationStack {
            Form {
                if isActive { fields } else {
                    Section {
                        Text("상대가 이 알림을 껐어요").foregroundStyle(Theme.warning)
                    }
                }
                if editing != nil {
                    Section {
                        Button("이 알림 멈추기", role: .destructive) { confirmsStop = true }
                            .disabled(sending)
                    }
                }
            }
            .createFormStyle()
            .navigationTitle(editing == nil ? "알림 보내기" : "보낸 알림")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("취소") { dismiss() } }
                if isActive {
                    ToolbarItem(placement: .confirmationAction) {
                        Button(editing == nil ? "보내기" : "저장") { Task { await save() } }
                            .disabled(draft == nil || sending)
                    }
                }
            }
            .alert(alertMessage ?? "", isPresented: Binding(
                get: { alertMessage != nil }, set: { if !$0 { alertMessage = nil } })) {
                Button("확인", role: .cancel) {}
            }
            .alert("이 알림을 멈출까요?", isPresented: $confirmsStop) {
                Button("멈추기", role: .destructive) { Task { await stop() } }
                Button("취소", role: .cancel) {}
            }
        }
        .interactiveDismissDisabled(sending)
        .onAppear(perform: prefill)
    }

    @ViewBuilder private var fields: some View {
        Section {
            TextField("예: 약 먹을 시간이에요", text: $title)
                .limit($title, ReminderForm.titleMax)
        } header: {
            Text("제목")
        } footer: {
            banned("title")
        }
        Section {
            TextField("내용 (선택)", text: $text, axis: .vertical)
                .lineLimit(2...6)
                .limit($text, ReminderForm.bodyMax)
        } header: {
            Text("내용")
        } footer: {
            banned("body")
        }
        Section {
            Picker("일정", selection: $schedule) {
                Text("한 번").tag(Schedule.once)
                Text("매주").tag(Schedule.weekly)
            }
            .pickerStyle(.segmented)
            switch schedule {
            case .once:
                DatePicker("날짜와 시각", selection: $onceAt, in: Calendar.current.startOfDay(for: Date())...,
                           displayedComponents: [.date, .hourAndMinute])
            case .weekly:
                WeekdayChips(selection: $weekdays)
                DatePicker("시각", selection: $weeklyAt, displayedComponents: .hourAndMinute)
            }
        } header: {
            Text("일정")
        } footer: {
            if failure == .inPast {
                Text("지난 시각에는 보낼 수 없어요").foregroundStyle(Theme.destructive)
            } else if schedule == .weekly, weekdays.isEmpty {
                Text("요일을 하나 이상 골라 주세요")
            }
        }
        Section {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(ReminderForm.buttonLabelChips, id: \.self) { label in
                        Chip(title: label, isOn: labelChip == label) { labelChip = label }
                    }
                    Chip(title: String(localized: "직접 입력"), isOn: labelChip == nil) { labelChip = nil }
                }
            }
            if labelChip == nil {
                TextField("버튼 글자", text: $customLabel)
                    .limit($customLabel, ReminderForm.buttonLabelMax)
            }
        } header: {
            Text("버튼 글자")
        } footer: {
            banned("buttonLabel")
        }
        Section("응답 기다리는 시간") {
            Picker("응답 기다리는 시간", selection: $responseMinutes) {
                ForEach(ReminderForm.responseMinuteOptions, id: \.self) { Text("\($0)분").tag($0) }
            }
            .pickerStyle(.segmented)
        }
    }

    @ViewBuilder private func banned(_ field: String) -> some View {
        if failure == .bannedWord(field: field) {
            Text("사용할 수 없는 단어가 있어요").foregroundStyle(Theme.destructive)
        }
    }

    private func prefill() {
        guard !didPrefill, let r = editing else { return }
        didPrefill = true
        title = r.title
        text = r.body
        responseMinutes = r.responseMinutes
        if ReminderForm.buttonLabelChips.contains(r.buttonLabel) {
            labelChip = r.buttonLabel
        } else {
            labelChip = nil
            customLabel = r.buttonLabel
        }
        switch r.schedule {
        case let .once(date, minutes):
            schedule = .once
            if let at = ReminderForm.date(day: date, minutes: minutes, calendar: .current) { onceAt = at }
        case let .weekly(days, minutes):
            schedule = .weekly
            weekdays = Set(days)
            let today = ReminderForm.dayAndMinutes(Date(), calendar: .current).date
            if let at = ReminderForm.date(day: today, minutes: minutes, calendar: .current) { weeklyAt = at }
        }
    }

    private func save() async {
        guard let draft, !sending else { return }
        sending = true
        defer { sending = false }
        failure = nil
        do {
            if let editing {
                _ = try await session.call {
                    try await $0.replaceReminder(connectionID: connectionID, routineID: editing.routineId, draft: draft)
                }
            } else {
                _ = try await session.call { try await $0.sendReminder(connectionID: connectionID, draft: draft) }
            }
            dismiss()
            onChanged()
        } catch {
            let f = ReminderFailure(error)
            failure = f
            switch f {
            case .limitReached: alertMessage = String(localized: "보낼 수 있는 알림은 10개까지예요")
            case .inPast, .bannedWord: break
            case .other: alertMessage = String(localized: "잠시 후 다시 시도해 주세요.")
            }
        }
    }

    private func stop() async {
        guard let editing, !sending else { return }
        sending = true
        defer { sending = false }
        do {
            try await session.call { try await $0.stopReminder(connectionID: connectionID, routineID: editing.routineId) }
            dismiss()
            onChanged()
        } catch {
            if isGone(error) { dismiss(); onChanged() } else { alertMessage = String(localized: "잠시 후 다시 시도해 주세요.") }
        }
    }
}

#if DEBUG
#Preview("알림 보내기") {
    SendReminderView(connectionID: "c1", editing: nil).preferredColorScheme(.dark)
}
#endif
