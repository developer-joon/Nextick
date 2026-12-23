import NextickKit
import SwiftUI

/// ㉝ 히스토리 상세: period, completed steps, and 다시 하기.
struct HistoryDetailView: View {
    let item: HistoryItem
    let session: SessionStore
    let routines: RoutineStore
    /// Reloads the history list after a restart.
    var onRestarted: () async -> Void = {}
    /// Preview seam: skips the network load.
    var preloaded: RoutineDetail?

    @Environment(\.dismiss) private var dismiss
    @State private var detail: RoutineDetail?
    @State private var loadFailed = false
    @State private var notFound = false
    @State private var isOffline = false
    @State private var showsRestart = false
    /// 409 `hidden` from 다시 하기; shown once the restart sheet is gone.
    @State private var restartFailure: CommunityFailure?
    @State private var failure: CommunityFailure?
    @State private var showsAll = false
    @State private var openDelivery: DeliveryLink?

    private let previewCount = 3

    var body: some View {
        Group {
            if notFound {
                Text("찾을 수 없는 루틴이에요").font(.system(size: 16, weight: .bold))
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
        .task {
            guard detail == nil else { return }
            if let preloaded { detail = preloaded } else { await load() }
        }
        .sheet(isPresented: $showsRestart, onDismiss: {
            failure = restartFailure
            restartFailure = nil
        }) {
            if let detail { restartSheet(detail) }
        }
        .failureAlert($failure)
        .navigationDestination(item: $openDelivery) {
            DeliveryDetailView(deliveryID: $0.deliveryID, session: session, routines: routines, canComplete: false)
        }
    }

    private func content(_ d: RoutineDetail) -> some View {
        let done = completedUnits(d)
        let shown = showsAll ? done : Array(done.prefix(previewCount))
        return ScrollView {
            VStack(spacing: 0) {
                header(d).padding(.bottom, 8)
                ForEach(shown, id: \.unitKey) { u in
                    let skipped = u.state == .skipped
                    let link = DeliveryLink(u)
                    HStack(spacing: 12) {
                        if skipped {
                            Color.clear.frame(width: 24, height: 24)
                        } else {
                            Circle().fill(Theme.done).frame(width: 24, height: 24)
                                .overlay { Image(systemName: "checkmark").font(.system(size: 11, weight: .bold)).foregroundStyle(.white) }
                        }
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: stepTitle(u, d)).font(.system(size: 15))
                            if skipped { Text("건너뜀").font(.system(size: 12)).foregroundStyle(Theme.tertiaryText) }
                            DataBadges(hasData: u.hasData ?? false, conditional: u.conditional ?? false)
                        }
                        Spacer(minLength: 8)
                        if let at = u.completedAt ?? (skipped ? u.sendAt : nil) {
                            Text(verbatim: DayFormat.monthDay.string(from: at)).font(.system(size: 13)).foregroundStyle(Theme.tertiaryText)
                        }
                    }
                    .padding(.vertical, 12)
                    .overlay(alignment: .bottom) { Theme.divider.frame(height: 1) }
                    .opacity(skipped ? 0.45 : 1)
                    .contentShape(Rectangle())
                    .onTapGesture { if let link { openDelivery = link } }
                    .accessibilityAddTraits(link != nil ? .isButton : [])
                }
                if !showsAll, done.count > previewCount {
                    Button { showsAll = true } label: {
                        Text("+ \(done.count - previewCount)단계 더보기")
                            .font(.system(size: 14)).foregroundStyle(Theme.secondaryText)
                            .frame(maxWidth: .infinity).padding(12)
                    }
                    .buttonStyle(.plain)
                }
                if !done.contains(where: { $0.state == .done }) {
                    Text("완료한 단계가 없어요").font(.system(size: 14)).foregroundStyle(Theme.tertiaryText).padding(.top, 16)
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            // A received reminder can't be restarted by its recipient.
            if d.sender == nil {
                Button { showsRestart = true } label: {
                    Text("다시 하기")
                        .font(.system(size: 17, weight: .bold))
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity, minHeight: 50)
                        .background(Theme.accent, in: RoundedRectangle(cornerRadius: 14))
                }
                .padding(16)
                .background(Theme.background)
            }
        }
    }

    private func header(_ d: RoutineDetail) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: "\(item.emoji) \(item.name)").font(.system(size: 14)).opacity(0.85)
            HStack {
                Text("\(item.progress.done) / \(item.progress.total) 완료").font(.system(size: 20, weight: .bold))
                if item.rate == 100 { Text(verbatim: "🏆").font(.system(size: 20)) }
            }
            ProgressBar(fraction: item.progress.total > 0 ? Double(item.progress.done) / Double(item.progress.total) : 0)
                .padding(.top, 4)
            Text(verbatim: period(d)).font(.system(size: 13)).opacity(0.9).padding(.top, 2)
        }
        .padding(20)
        .foregroundStyle(.white)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.cardGradient(for: item.id), in: RoundedRectangle(cornerRadius: 22))
    }

    private func restartSheet(_ d: RoutineDetail) -> some View {
        StartRoutineSheet(
            kind: d.kind, dateLabel: d.dateLabel,
            defaultPerDay: d.list?.perDay, defaultSendMode: d.list?.sendMode,
            initialNotifyMinutes: DayFormat.minutes(of: d.notifyTime),
            submitTitle: "다시 하기") { request in
                try await restart(request)
            }
            .presentationDetents([.medium, .large])
            .preferredColorScheme(.dark)
    }

    // MARK: - Data

    /// Done and skipped units by completion (or send) time, newest first. Date-kind titles are push titles, so step names come from `items`.
    private func completedUnits(_ d: RoutineDetail) -> [UnitView] {
        func time(_ u: UnitView) -> Date { u.completedAt ?? u.sendAt ?? .distantPast }
        return d.units.filter { $0.state == .done || $0.state == .skipped }.sorted { time($0) > time($1) }
    }

    private func stepTitle(_ u: UnitView, _ d: RoutineDetail) -> String {
        if d.kind == .cycle { return RoutineFormat.cycleRound(unitKey: u.unitKey) ?? u.title }
        guard d.kind == .date else { return u.title }
        return d.items.first { "item:\($0.id)" == u.unitKey }?.title ?? u.title
    }

    /// `start ~ end`: startDate, else the base date minus the earliest step, else the first send time.
    private func period(_ d: RoutineDetail) -> String {
        let cal = Calendar.current
        var start = d.startDate.flatMap(DayFormat.parse)
        if start == nil, let base = d.baseDate.flatMap(DayFormat.parse),
           let first = d.units.compactMap(\.offsetDays).max() {
            start = cal.date(byAdding: .day, value: -first, to: base)
        }
        if start == nil { start = d.units.compactMap(\.sendAt).min() }
        let end = HistoryFormat.date(item.endedAt)
        guard let start else { return end }
        return "\(HistoryFormat.date(start)) ~ \(end)"
    }

    private func load() async {
        do {
            detail = try await session.call { try await $0.routine(id: item.id) }
            loadFailed = false
        } catch APIError.http(404, _, _) {
            notFound = true
        } catch {
            if error is CancellationError || (error as? URLError)?.code == .cancelled { return }
            if detail == nil {
                loadFailed = true
                isOffline = error is URLError
            }
        }
    }

    /// 409 `hidden`: the source template was hidden by moderation, so the sheet closes and an alert explains why.
    private func restart(_ request: StartRequest) async throws -> String {
        let id: String
        do {
            id = try await session.call { try await $0.restart(routineId: item.id, request) }
        } catch {
            if CommunityFailure(error) == .hidden {
                restartFailure = .hidden
                showsRestart = false
            }
            throw error
        }
        await session.syncCategories()
        await routines.reload()
        await onRestarted()
        showsRestart = false
        routines.selectedTab = .home
        routines.selectedRoutineID = id
        AdsManager.shared.routineStarted()
        dismiss()
        return id
    }
}

#if DEBUG
#Preview("히스토리 상세") {
    NavigationStack {
        HistoryDetailView(item: HistorySample.items[0], session: .shared,
                          routines: RoutineStore(loadRoutines: { [] }, loadRecommended: { [] }),
                          preloaded: HistorySample.detail)
    }
    .preferredColorScheme(.dark)
}
#endif
