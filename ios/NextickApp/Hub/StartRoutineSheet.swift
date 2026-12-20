import NextickKit
import SwiftUI

/// "내 루틴에 추가" area of ⑦. Reused by the history restart: the caller decides what submitting does
/// (template start, restart) and returns the new routine id.
struct StartRoutineSheet: View {
    let kind: RoutineKind
    var dateLabel: String?
    var defaultPerDay: Int?
    var defaultSendMode: SendMode?
    var submitTitle: LocalizedStringKey = "루틴 시작하기"
    let onSubmit: (StartRequest) async throws -> String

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

    init(kind: RoutineKind, dateLabel: String? = nil, defaultPerDay: Int? = nil, defaultSendMode: SendMode? = nil,
         initialNotifyMinutes: Int? = nil, initialBaseDate: Date? = nil, initialStartDate: Date? = nil,
         submitTitle: LocalizedStringKey = "루틴 시작하기", onSubmit: @escaping (StartRequest) async throws -> String) {
        self.kind = kind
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

    private var canSubmit: Bool { !isSubmitting && (kind != .date || baseDate != nil) }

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
            sendMode: kind == .list ? sendMode : nil)
    }

    /// Starts `templateId` and moves to the new routine on home. Shared by ⑦ and the create flow.
    static func startTemplate(_ templateId: String, _ request: StartRequest,
                              session: SessionStore, routines: RoutineStore) async throws -> String {
        let id = try await session.call { try await $0.start(templateId: templateId, request) }
        await session.syncCategories()
        await routines.reload()
        routines.selectedTab = .home
        routines.selectedRoutineID = id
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

#Preview("시작 · 목록") {
    StartRoutineSheet(kind: .list, defaultPerDay: 10, defaultSendMode: .each) { _ in throw URLError(.notConnectedToInternet) }
        .frame(maxHeight: .infinity, alignment: .bottom)
        .background(Theme.background)
        .preferredColorScheme(.dark)
}
#endif
