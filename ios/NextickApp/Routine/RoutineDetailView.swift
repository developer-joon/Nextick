import NextickKit
import SwiftUI

/// ③ 기준 날짜형, ㉕ 목록형, ㉖ 주기형 상세와 ㉗ 중단된 루틴.
/// Checking, editing and deleting appear only while the routine is active (stopped keeps its delete),
/// so history can show finished and deleted routines read-only.
struct RoutineDetailView: View {
    let routineID: String
    let session: SessionStore
    let routines: RoutineStore
    /// Unit to scroll to once loaded (from a notification tap).
    var focusUnitKey: String?
    /// Preview seam: skips the network load.
    var preloaded: RoutineDetail?

    @Environment(\.dismiss) private var dismiss
    @State private var detail: RoutineDetail?
    @State private var loadFailed = false
    /// 404: unknown, someone else's, or a dev test routine (e.g. from a stale notification).
    @State private var notFound = false
    @State private var isOffline = false
    /// Checked here; kept even if a reload still says otherwise, since the queue delivers it later.
    @State private var checked: Set<String> = []
    @State private var showsEdit = false
    @State private var showsDelete = false
    @State private var deleteAfterEdit = false
    @State private var deleted = false
    @State private var isRemoving = false
    @State private var removeFailed = false
    @State private var showsNextDay = false
    @State private var showsShare = false
    @State private var showsSharedBanner = false
    @State private var didFocus = false
    @State private var openDelivery: DeliveryLink?
    @State private var confirmsMute = false
    @State private var showsReport = false
    @State private var reported = false
    @State private var asksEndConnection = false
    @State private var actionFailed = false

    var body: some View {
        Group {
            if notFound {
                notFoundView
            } else if let detail {
                content(detail)
            } else if loadFailed {
                LoadFailedView(isOffline: isOffline) { Task { await load() } }
            } else {
                ProgressView()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.background)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let d = detail, d.sender != nil {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        if d.status == "active" { Button("이 알림 끄기") { confirmsMute = true } }
                        Button("신고", role: .destructive) { showsReport = true }
                    } label: {
                        Image(systemName: "ellipsis")
                    }
                    .accessibilityLabel("더보기")
                }
            } else if detail?.status == "active" {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        Button("수정") { showsEdit = true }
                        Button("허브에 공유") { showsShare = true }
                        Button("삭제", role: .destructive) { showsDelete = true }
                    } label: {
                        Image(systemName: "ellipsis")
                    }
                    .accessibilityLabel("더보기")
                }
            }
        }
        .task {
            guard detail == nil else { return }
            if let preloaded { detail = preloaded } else { await load() }
        }
        .sheet(isPresented: $showsEdit, onDismiss: {
            if deleteAfterEdit { deleteAfterEdit = false; showsDelete = true }
        }) {
            if let detail {
                RoutineEditView(detail: detail, session: session, onSaved: { fresh in
                    self.detail = fresh
                    Task { await routines.reload() }
                }, onDelete: {
                    deleteAfterEdit = true
                    showsEdit = false
                })
            }
        }
        .sheet(isPresented: $showsShare) {
            if let detail {
                ShareRoutineSheet(detail: detail, session: session, onShared: {
                    withAnimation { showsSharedBanner = true }
                    Task {
                        try? await Task.sleep(for: .seconds(2))
                        withAnimation { showsSharedBanner = false }
                    }
                })
            }
        }
        .overlay(alignment: .top) {
            if showsSharedBanner {
                Text("허브에 올렸어요")
                    .font(.system(size: 13, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 8)
                    .background(Theme.done)
                    .transition(.move(edge: .top).combined(with: .opacity))
            }
        }
        .navigationDestination(item: $openDelivery) { link in
            DeliveryDetailView(deliveryID: link.deliveryID, session: session, routines: routines, onCompleted: {
                if let key = detail?.units.first(where: { $0.deliveryId == link.deliveryID })?.unitKey { checked.insert(key) }
            })
        }
        .sheet(isPresented: $showsDelete, onDismiss: { if deleted { dismiss() } }) {
            DeleteRoutineSheet(upcomingCount: upcomingCount) { try await deleteRoutine() }
        }
        .sheet(isPresented: $showsReport, onDismiss: {
            if reported { reported = false; asksEndConnection = true }
        }) {
            ReportSheet(target: ReportTarget(type: .sentReminder, id: routineID), session: session) { reported = true }
        }
        .alert("이 알림을 끌까요?", isPresented: $confirmsMute) {
            Button("끄기", role: .destructive) { Task { await mute() } }
            Button("취소", role: .cancel) {}
        } message: {
            Text("보낸 사람에게 꺼졌다고 보여요.")
        }
        .alert("연결도 끊을까요?", isPresented: $asksEndConnection) {
            Button("연결 끊기", role: .destructive) { Task { await endConnection() } }
            Button("아니요", role: .cancel) {}
        }
        .alert("잠시 후 다시 시도해 주세요.", isPresented: $actionFailed) {
            Button("확인", role: .cancel) {}
        }
    }

    // MARK: - Layout

    private func content(_ d: RoutineDetail) -> some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    if d.status == "stopped", d.sender == nil {
                        stopped(d)
                    } else {
                        if let sender = d.sender {
                            Text("\(ConnectionConsent.name(sender.nickname)) 님이 보낸 알림")
                                .font(.system(size: 13)).foregroundStyle(Theme.secondaryText).padding(.bottom, 8)
                        }
                        header(d).padding(.bottom, 8)
                        switch d.kind {
                        case .date: dateUnits(d)
                        case .list: listUnits(d)
                        case .cycle: cycleUnits(d)
                        }
                    }
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 24)
            }
            .refreshable { await load() }
            .task {
                guard !didFocus, let key = focusUnitKey else { return }
                didFocus = true
                try? await Task.sleep(for: .milliseconds(150))
                withAnimation { proxy.scrollTo(key, anchor: .center) }
            }
        }
    }

    private func header(_ d: RoutineDetail) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .top, spacing: 8) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: "\(d.emoji) \(d.name)").font(.system(size: 14)).opacity(0.85)
                    Text(verbatim: headline(d)).font(.system(size: 22, weight: .bold))
                }
                .lineLimit(1)
                Spacer(minLength: 0)
                if d.kind == .date, let days = d.ddays {
                    Text(verbatim: RoutineFormat.dday(days)).font(.system(size: 28, weight: .heavy)).fixedSize()
                }
            }
            // A received reminder has no end, so it shows no count or progress.
            if d.sender == nil {
                ProgressBar(fraction: d.progress.total > 0 ? Double(doneCount(d)) / Double(d.progress.total) : 0)
                    .padding(.top, 12)
            }
            Text(verbatim: footnote(d)).font(.system(size: 13)).opacity(0.9).padding(.top, 8)
        }
        .padding(20)
        .foregroundStyle(.white)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.cardGradient(for: d.id), in: RoundedRectangle(cornerRadius: 22))
    }

    private func headline(_ d: RoutineDetail) -> String {
        let done = doneCount(d)
        if d.sender != nil { return RoutineFormat.nextReminderText(d.next?.sendAt, calendar: .current) }
        switch d.kind {
        case .date:
            let label = d.dateLabel ?? String(localized: "기준 날짜")
            guard let base = d.baseDate.flatMap(DayFormat.parse) else { return label }
            return "\(label) \(DayFormat.longDay.string(from: base))"
        case .cycle:
            return RoutineFormat.cycleProgress(done: done, total: d.progress.total)
        case .list:
            if let streak = d.streak, streak > 0 { return RoutineFormat.streakText(streak) }
            return RoutineFormat.progressText(done: done, total: d.progress.total)
        }
    }

    private func footnote(_ d: RoutineDetail) -> String {
        let done = doneCount(d)
        switch d.kind {
        case .date: return RoutineFormat.progressText(done: done, total: d.progress.total)
        case .cycle: return cycleSchedule(d)
        case .list: return String(localized: "\(done) / \(d.progress.total)개")
        }
    }

    // ③: every step in order, today's step highlighted.
    private func dateUnits(_ d: RoutineDetail) -> some View {
        ForEach(d.units, id: \.unitKey) { u in
            let today = isDueToday(u)
            row(u, d, trailing: u.offsetDays.map(RoutineFormat.dday) ?? "", highlight: today, strike: true,
                subtitle: subtitle(u, today: today))
        }
    }

    // ㉕: today's items (or the next day's, before the first one) and their times.
    @ViewBuilder private func listUnits(_ d: RoutineDetail) -> some View {
        let days = Dictionary(grouping: d.units.filter { $0.sendAt != nil }) { Calendar.current.startOfDay(for: $0.sendAt!) }
        let todayStart = Calendar.current.startOfDay(for: Date())
        let shownDay = days[todayStart] != nil ? todayStart
            : d.units.filter { $0.state == .upcoming }.compactMap(\.sendAt).min().map(Calendar.current.startOfDay)
        if let shownDay {
            let label = shownDay == todayStart ? String(localized: "오늘") : DayFormat.longDay.string(from: shownDay)
            sectionLabel("\(label) · \(listSchedule(d))")
            ForEach(days[shownDay] ?? [], id: \.unitKey) { u in
                row(u, d, trailing: u.sendAt.map(DayFormat.clock.string) ?? "", subtitle: subtitle(u, today: false))
            }
            if let nextDay = Calendar.current.date(byAdding: .day, value: 1, to: shownDay), let next = days[nextDay] {
                if showsNextDay {
                    sectionLabel(DayFormat.longDay.string(from: nextDay))
                    ForEach(next, id: \.unitKey) { u in
                        row(u, d, trailing: u.sendAt.map(DayFormat.clock.string) ?? "", subtitle: nil)
                    }
                } else {
                    Button { showsNextDay = true } label: {
                        Text("다음 날 나올 항목 \(next.count)개 ›")
                            .font(.system(size: 14)).foregroundStyle(Color(hex: 0x666666))
                            .frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 12)
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    // ㉖: the next two payments, then past ones (still checkable) newest first.
    @ViewBuilder private func cycleUnits(_ d: RoutineDetail) -> some View {
        let upcoming = d.units.filter { ($0.state == .upcoming && !isDone($0)) || isDueToday($0) }
            .sorted { ($0.sendAt ?? .distantFuture) < ($1.sendAt ?? .distantFuture) }
            .prefix(2)
        let upcomingKeys = Set(upcoming.map(\.unitKey))
        let pastUnits = d.units.filter { !upcomingKeys.contains($0.unitKey) && ($0.state != .upcoming || isDone($0)) }
            .sorted { ($0.sendAt ?? .distantPast) > ($1.sendAt ?? .distantPast) }
        if !upcoming.isEmpty {
            sectionLabel(d.sender == nil ? String(localized: "다음 납입") : String(localized: "다음 알림"))
            ForEach(Array(upcoming.enumerated()), id: \.element.unitKey) { index, u in
                row(u, d, trailing: u.sendAt.map(DayFormat.monthDay.string) ?? "",
                    titleColor: index == 0 ? .white : Theme.tertiaryText,
                    subtitle: isDueToday(u) ? subtitle(u, today: true) : nil)
            }
        }
        if !pastUnits.isEmpty {
            sectionLabel(String(localized: "지난 기록"))
            ForEach(pastUnits, id: \.unitKey) { u in
                row(u, d, trailing: u.sendAt.map(DayFormat.monthDay.string) ?? "",
                    titleColor: u.state == .missed && !isDone(u) ? Theme.warning : .white,
                    subtitle: subtitle(u, today: false))
            }
        }
    }

    // ㉗
    private func stopped(_ d: RoutineDetail) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 4) {
                Text("⚠️ 운영 정책으로 중단됨").font(.system(size: 13)).opacity(0.85)
                Text(verbatim: d.name).font(.system(size: 20, weight: .bold))
                Text("남은 알림이 모두 멈췄어요").font(.system(size: 14)).opacity(0.85)
            }
            .padding(20)
            .foregroundStyle(.white)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.stoppedGradient, in: RoundedRectangle(cornerRadius: 22))
            Text("이 루틴은 신고 후 운영 정책 위반으로 허브에서 내려갔어요. 지금까지의 기록은 히스토리에서 볼 수 있어요.")
                .font(.system(size: 14))
                .foregroundStyle(Color(hex: 0xAAAAAA))
                .lineSpacing(3)
                .padding(.vertical, 16)
            Button { Task { await removeStopped() } } label: {
                Group { if isRemoving { ProgressView() } else { Text("내 루틴에서 지우기") } }
                    .font(.system(size: 16, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity, minHeight: 50)
                    .background(Theme.secondaryButton, in: RoundedRectangle(cornerRadius: 14))
            }
            .disabled(isRemoving)
            if removeFailed {
                Text("삭제하지 못했어요. 다시 시도해 주세요.").font(.system(size: 13)).foregroundStyle(.red).padding(.top, 8)
            }
        }
        .padding(.top, 8)
    }

    private func sectionLabel(_ text: String) -> some View {
        Text(verbatim: text)
            .font(.system(size: 12))
            .foregroundStyle(Theme.tertiaryText)
            .padding(.top, 16)
            .padding(.bottom, 4)
    }

    private var notFoundView: some View {
        VStack(spacing: 6) {
            Text("찾을 수 없는 루틴이에요").font(.system(size: 16, weight: .bold))
            Button("돌아가기") { dismiss() }
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(Theme.link)
                .padding(.top, 8)
        }
        .frame(maxWidth: .infinity)
        .padding(20)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 18))
        .padding(.horizontal, 16)
    }

    /// Date-kind unit titles are push titles (`이름 · D-n`); the step name is the raw item title.
    private func stepTitle(_ u: UnitView, _ d: RoutineDetail) -> String {
        if d.kind == .cycle { return RoutineFormat.cycleRound(unitKey: u.unitKey) ?? u.title }
        guard d.kind == .date else { return u.title }
        return d.items.first { "item:\($0.id)" == u.unitKey }?.title ?? u.title
    }

    private func row(_ u: UnitView, _ d: RoutineDetail, trailing: String, highlight: Bool = false, strike: Bool = false,
                     titleColor: Color = .white, subtitle: Text?) -> some View {
        let done = isDone(u)
        let checkable = canCheck(u, d)
        let title = stepTitle(u, d)
        let link = DeliveryLink(u)
        return HStack(spacing: 12) {
            if u.state == .skipped {
                Color.clear.frame(width: 24, height: 24)
            } else {
                Button { check(u) } label: { CheckCircle(isOn: done) }
                    .buttonStyle(.plain)
                    .disabled(!checkable)
                    .accessibilityLabel(Text(verbatim: title))
                    .accessibilityValue(done ? Text("완료") : Text(verbatim: ""))
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: title)
                    .font(.system(size: 15, weight: highlight ? .bold : .regular))
                    .strikethrough(done && strike)
                    .foregroundStyle(done ? Color(hex: 0x777777) : titleColor)
                if let subtitle { subtitle.font(.system(size: 12)) }
                DataBadges(hasData: u.hasData ?? false, conditional: u.conditional ?? false)
            }
            Spacer(minLength: 8)
            Text(verbatim: trailing).font(.system(size: 13)).foregroundStyle(Theme.tertiaryText)
        }
        .padding(.vertical, 12)
        .padding(.horizontal, highlight ? 10 : 0)
        .background(highlight ? Theme.surface : .clear, in: RoundedRectangle(cornerRadius: 10))
        .overlay(alignment: .bottom) { if !highlight { Theme.divider.frame(height: 1) } }
        .opacity(u.state == .past || u.state == .skipped ? 0.45 : 1)
        .contentShape(Rectangle())
        .onTapGesture { if let link { openDelivery = link } }
        .accessibilityAddTraits(link != nil ? .isButton : [])
        .id(u.unitKey)
    }

    private func subtitle(_ u: UnitView, today: Bool) -> Text? {
        if isDone(u) { return nil }
        if today, let at = u.sendAt {
            return Text("오늘 · \(RoutineFormat.timeText(minutes: DayFormat.minutes(of: at))) 알림").foregroundColor(Theme.warning)
        }
        switch u.state {
        case .past: return Text("지난 단계").foregroundColor(Theme.tertiaryText)
        case .missed: return isToday(u) ? nil : Text("못 함").foregroundColor(Theme.warning)
        case .skipped: return Text("건너뜀").foregroundColor(Theme.tertiaryText)
        default: return nil
        }
    }

    private func cycleSchedule(_ d: RoutineDetail) -> String {
        let time = RoutineFormat.timeText(minutes: DayFormat.minutes(of: d.notifyTime))
        guard let c = d.cycle, let n = c.interval, let start = d.startDate.flatMap(DayFormat.parse) else { return time }
        let when: String
        switch c.unit {
        case "month":
            let day = Calendar.current.component(.day, from: start)
            when = n == 1 ? String(localized: "매월 \(day)일") : String(localized: "\(n)개월마다 \(day)일")
        case "week":
            let weekday = c.weekdays.map(RoutineFormat.weekdaysText) ?? DayFormat.weekday.string(from: start)
            when = n == 1 ? String(localized: "매주 \(weekday)") : String(localized: "\(n)주마다 \(weekday)")
        default:
            when = n == 1 ? String(localized: "매일") : String(localized: "\(n)일마다")
        }
        return "\(when) · \(time)"
    }

    private func listSchedule(_ d: RoutineDetail) -> String {
        let time = RoutineFormat.timeText(minutes: DayFormat.minutes(of: d.notifyTime))
        if d.list?.sendMode == .bundle { return String(localized: "매일 \(time)") }
        return String(localized: "매일 \(time)부터 \(d.list?.spacingMinutes ?? 30)분 간격")
    }

    // MARK: - State

    private func isDone(_ u: UnitView) -> Bool { u.state == .done || checked.contains(u.unitKey) }

    private func canCheck(_ u: UnitView, _ d: RoutineDetail) -> Bool {
        d.status == "active" && !isDone(u) && u.deliveryId != nil && (u.state == .upcoming || u.state == .missed)
    }

    private func isToday(_ u: UnitView) -> Bool { u.sendAt.map(Calendar.current.isDateInToday) ?? false }

    /// Today's unit not yet done: still "today" after its alert went out, not "못 함" until the day ends.
    private func isDueToday(_ u: UnitView) -> Bool {
        isToday(u) && !isDone(u) && (u.state == .upcoming || u.state == .missed)
    }

    private func doneCount(_ d: RoutineDetail) -> Int {
        d.progress.done + d.units.filter { $0.state != .done && checked.contains($0.unitKey) }.count
    }

    private var upcomingCount: Int {
        detail?.units.filter { $0.state == .upcoming && !checked.contains($0.unitKey) }.count ?? 0
    }

    // MARK: - Actions

    private func load() async {
        do {
            detail = try await session.call { try await $0.routine(id: routineID) }
            loadFailed = false
        } catch APIError.http(404, _, _) {
            notFound = true
        } catch {
            if error is CancellationError || (error as? URLError)?.code == .cancelled { return }
            // Keep what is on screen; only an empty screen turns into the retry view.
            if detail == nil {
                loadFailed = true
                isOffline = error is URLError
            }
        }
    }

    /// Optimistic: shows done at once, then goes through the completion queue (works offline).
    private func check(_ u: UnitView) {
        guard let deliveryId = u.deliveryId else { return }
        checked.insert(u.unitKey)
        Task {
            await session.complete(deliveryId: deliveryId, source: .app)
            await load()
            await routines.reload()
        }
    }

    /// The recipient turns a received reminder off; it leaves the routine list.
    private func mute() async {
        do {
            try await session.call { try await $0.muteReceived(routineID: routineID) }
            await routines.reload()
            dismiss()
        } catch {
            if isGone(error) { dismiss() } else { actionFailed = true }
        }
    }

    /// After reporting a received reminder: ends the connection with its sender, found by partner id.
    private func endConnection() async {
        guard let senderID = detail?.sender?.id else { return }
        do {
            let active = try await session.call { try await $0.connections() }.active
            if let connection = active.first(where: { $0.partner.id == senderID }) {
                try await session.call { try await $0.endConnection(id: connection.id) }
            }
            await routines.reload()
            dismiss()
        } catch {
            if isGone(error) { dismiss() } else { actionFailed = true }
        }
    }

    private func deleteRoutine() async throws {
        try await session.call { try await $0.deleteRoutine(id: routineID) }
        deleted = true
        await routines.reload()
    }

    private func removeStopped() async {
        removeFailed = false
        isRemoving = true
        defer { isRemoving = false }
        do {
            try await deleteRoutine()
            dismiss()
        } catch {
            removeFailed = true
        }
    }
}

/// ㉑ 알림 상세 of a data unit that went out or was skipped.
struct DeliveryLink: Hashable {
    let deliveryID: String

    init?(_ u: UnitView, now: Date = Date()) {
        guard u.hasData == true, let id = u.deliveryId,
              u.state == .skipped || (u.state != .past && (u.sendAt.map { $0 <= now } ?? false)) else { return nil }
        deliveryID = id
    }

    /// From a push tap (`hasData: true`).
    init(deliveryID: String) { self.deliveryID = deliveryID }
}

private struct CheckCircle: View {
    let isOn: Bool

    var body: some View {
        Circle()
            .strokeBorder(isOn ? Theme.done : Color(hex: 0x555555), lineWidth: 2)
            .background(Circle().fill(isOn ? Theme.done : .clear))
            .overlay { if isOn { Image(systemName: "checkmark").font(.system(size: 11, weight: .bold)).foregroundStyle(.white) } }
            .frame(width: 24, height: 24)
            .contentShape(Circle())
    }
}

/// Server dates are `yyyy-MM-dd` / `HH:mm` in the device's zone, like `StartRoutineSheet`.
enum DayFormat {
    static func parse(_ day: String) -> Date? { make("yyyy-MM-dd", posix: true).date(from: day) }

    static func minutes(of hhmm: String) -> Int {
        let parts = hhmm.split(separator: ":").compactMap { Int($0) }
        return parts.count == 2 ? parts[0] * 60 + parts[1] : 0
    }

    static func minutes(of date: Date) -> Int {
        let c = Calendar.current.dateComponents([.hour, .minute], from: date)
        return (c.hour ?? 0) * 60 + (c.minute ?? 0)
    }

    static let longDay = make("M월 d일")
    static let monthDay = make("M/d")
    static let clock = make("H:mm")
    static let weekday = make("EEEE")

    private static func make(_ format: String, posix: Bool = false) -> DateFormatter {
        let f = DateFormatter()
        f.locale = Locale(identifier: posix ? "en_US_POSIX" : "ko_KR")
        f.calendar = Calendar(identifier: .gregorian)
        f.timeZone = .autoupdatingCurrent
        f.dateFormat = format
        return f
    }
}

#if DEBUG
@MainActor private func previewDetail(_ d: RoutineDetail) -> some View {
    NavigationStack {
        RoutineDetailView(routineID: d.id, session: .shared,
                          routines: RoutineStore(loadRoutines: { [] }, loadRecommended: { [] }), preloaded: d)
    }
    .preferredColorScheme(.dark)
}

#Preview("상세 · 날짜") { previewDetail(SampleData.dateDetail) }
#Preview("상세 · 목록") { previewDetail(SampleData.listDetail) }
#Preview("상세 · 주기") { previewDetail(SampleData.cycleDetail) }
#Preview("상세 · 데이터 건너뜀") { previewDetail(SampleData.dataCycleDetail) }
#Preview("상세 · 중단") { previewDetail(SampleData.stoppedDetail) }
#endif
