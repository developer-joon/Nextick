import NextickKit
import SwiftUI

/// ㉑ 알림 상세: the values a data notification went out (or was skipped) with, kept as they were then.
struct DeliveryDetailView: View {
    let deliveryID: String
    let session: SessionStore
    let routines: RoutineStore
    /// False where the routine is over (history), so no completion button.
    var canComplete = true
    /// Preview seam: skips the network load.
    var preloaded: DeliveryDetail?
    /// Called when completed here, so the screen underneath can show the unit done.
    var onCompleted: (() -> Void)?

    @Environment(\.dismiss) private var dismiss
    @State private var delivery: DeliveryDetail?
    @State private var loadFailed = false
    @State private var notFound = false
    @State private var isOffline = false
    /// Completed here; the queue delivers it later if offline.
    @State private var completed = false

    var body: some View {
        Group {
            if notFound {
                notFoundView
            } else if let delivery {
                content(delivery)
            } else if loadFailed {
                LoadFailedView(isOffline: isOffline) { Task { await load() } }
            } else {
                ProgressView()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.background)
        .navigationTitle("알림 상세")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            guard delivery == nil else { return }
            if let preloaded { delivery = preloaded } else { await load() }
        }
    }

    private func content(_ d: DeliveryDetail) -> some View {
        let values = d.data?.values ?? []
        return ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                card(d, first: values.first)
                if values.count > 1 {
                    VStack(spacing: 0) {
                        ForEach(Array(values.dropFirst().enumerated()), id: \.offset) { _, v in
                            row(Text(verbatim: v.label), v.display)
                        }
                    }
                    .padding(.horizontal, 14)
                    .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14))
                    .padding(.top, 10)
                }
                if let detail = d.detail, !detail.isEmpty {
                    Text(verbatim: detail)
                        .font(.system(size: 15))
                        .lineSpacing(3)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.top, 16)
                }
                VStack(spacing: 0) {
                    if let sent = d.sentAt { row(Text("보낸 시각"), Self.timeText(sent)) }
                    if let data = d.data {
                        row(Text("기준 시각"), Self.timeText(data.fetchedAt))
                        row(Text("출처"), data.attribution)
                    }
                }
                .padding(.top, 12)
                if let data = d.data, data.stale {
                    Text("최근 값이에요 (\(Self.staleTime.string(from: data.fetchedAt)) 기준)")
                        .font(.system(size: 13))
                        .foregroundStyle(Theme.warning)
                        .padding(.top, 10)
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .refreshable { await load() }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if showsComplete(d) {
                Button { complete(d) } label: {
                    Text(verbatim: "✓ \(d.buttonLabel)")
                        .font(.system(size: 17, weight: .bold))
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity, minHeight: 50)
                        .background(Theme.done, in: RoundedRectangle(cornerRadius: 14))
                }
                .padding(16)
                .background(Theme.background)
            }
        }
    }

    /// `{emoji} {루틴 이름} · {단위 제목}`, then the first value large. Without values: the skip reason or the text that went out.
    private func card(_ d: DeliveryDetail, first: DeliveryValue?) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: "\(d.emoji) \(d.routineName) · \(Self.unitTitle(d))").font(.system(size: 14)).opacity(0.85)
            if let first {
                Text(verbatim: first.display).font(.system(size: 32, weight: .heavy))
                Text(verbatim: first.label).font(.system(size: 13)).opacity(0.9)
            } else if d.status != "skipped" {
                Text(verbatim: d.body.isEmpty ? d.title : d.body).font(.system(size: 17, weight: .bold)).padding(.top, 2)
            }
            if d.status == "skipped" {
                Text(verbatim: RoutineFormat.skipReasonText(d.skipReason))
                    .font(.system(size: 14, weight: .semibold))
                    .padding(.top, first == nil ? 2 : 6)
            }
        }
        .padding(18)
        .foregroundStyle(.white)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(d.status == "skipped" ? Theme.stoppedGradient : Theme.cardGradient(for: d.routineId),
                    in: RoundedRectangle(cornerRadius: 20))
    }

    private func row(_ label: Text, _ value: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            label.foregroundStyle(Theme.tertiaryText)
            Spacer(minLength: 8)
            Text(verbatim: value).multilineTextAlignment(.trailing)
        }
        .font(.system(size: 14))
        .padding(.vertical, 12)
        .overlay(alignment: .bottom) { Theme.divider.frame(height: 1) }
    }

    private var notFoundView: some View {
        VStack(spacing: 6) {
            Text("찾을 수 없는 알림이에요").font(.system(size: 16, weight: .bold))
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

    private func showsComplete(_ d: DeliveryDetail) -> Bool {
        canComplete && !completed && d.completedAt == nil && d.status != "skipped" && d.status != "cancelled"
    }

    // MARK: - Actions

    private func load() async {
        do {
            delivery = try await session.call { try await $0.delivery(id: deliveryID) }
            loadFailed = false
        } catch APIError.http(404, _, _) {
            notFound = true
        } catch {
            if error is CancellationError || (error as? URLError)?.code == .cancelled { return }
            if delivery == nil {
                loadFailed = true
                isOffline = error is URLError
            }
        }
    }

    /// Optimistic, through the completion queue like ③'s check circle.
    private func complete(_ d: DeliveryDetail) {
        completed = true
        onCompleted?()
        Task {
            await session.complete(deliveryId: d.id, source: .app)
            await routines.reload()
        }
    }

    // MARK: - Formatting

    /// `N회차` for a cycle; otherwise the delivery's title, which the server already swapped for the fallback
    /// title when it still held `{{...}}`. Date-kind push titles start with the routine name (`이름 · D-n`),
    /// so only the step part is kept.
    static func unitTitle(_ d: DeliveryDetail) -> String {
        if let round = d.unitKey.flatMap(RoutineFormat.cycleRound(unitKey:)) { return round }
        let prefix = "\(d.routineName) · "
        return d.title.hasPrefix(prefix) ? String(d.title.dropFirst(prefix.count)) : d.title
    }

    /// `12월 20일 오전 9:00`
    static func timeText(_ date: Date) -> String {
        "\(DayFormat.longDay.string(from: date)) \(RoutineFormat.timeText(minutes: DayFormat.minutes(of: date)))"
    }

    /// `M월 d일 HH:mm` of the stale note.
    private static let staleTime: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "ko_KR")
        f.calendar = Calendar(identifier: .gregorian)
        f.timeZone = .autoupdatingCurrent
        f.dateFormat = "M월 d일 HH:mm"
        return f
    }()
}

#if DEBUG
@MainActor private func previewDelivery(_ d: DeliveryDetail) -> some View {
    NavigationStack {
        DeliveryDetailView(deliveryID: d.id, session: .shared,
                           routines: RoutineStore(loadRoutines: { [] }, loadRecommended: { [] }), preloaded: d)
    }
    .preferredColorScheme(.dark)
}

#Preview("알림 상세") { previewDelivery(SampleData.fxDelivery) }
#Preview("알림 상세 · 건너뜀") { previewDelivery(SampleData.skippedDelivery) }
#endif
