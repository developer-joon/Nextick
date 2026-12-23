import NextickKit
import SwiftUI
import UIKit
import UserNotifications

/// ② 홈, with ㊷'s offline banner and retry screen.
struct HomeView: View {
    let store: RoutineStore
    let session: SessionStore

    @State private var path = NavigationPath()
    @Environment(\.scenePhase) private var scenePhase
    @State private var notificationStatus: UNAuthorizationStatus?

    var body: some View {
        NavigationStack(path: $path) {
            content
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Theme.background)
                .navigationTitle("내 루틴")
                .navigationDestination(for: RoutineLink.self) { link in
                    RoutineDetailView(routineID: link.routineID, session: session, routines: store, focusUnitKey: link.unitKey)
                }
                .navigationDestination(for: DeliveryLink.self) { link in
                    DeliveryDetailView(deliveryID: link.deliveryID, session: session, routines: store)
                }
        }
        .onChange(of: store.selectedRoutineID, initial: true) { _, id in
            guard let id else { return }
            // A data notification opens ㉑ over the routine, so back leads to the routine.
            var next = NavigationPath([RoutineLink(routineID: id, unitKey: store.focusUnitKey)])
            if let delivery = store.focusDeliveryID { next.append(DeliveryLink(deliveryID: delivery)) }
            path = next
            store.selectedRoutineID = nil
            store.focusUnitKey = nil
            store.focusDeliveryID = nil
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            VStack(spacing: 0) {
                if store.isOffline, store.routines != nil { OfflineBanner() }
                if let status = notificationStatus, status == .denied || status == .notDetermined,
                   store.routines?.contains(where: { $0.sender != nil }) == true {
                    NotificationsOffBanner(undecided: status == .notDetermined) {
                        await session.requestNotifications()
                        await refreshNotificationStatus()
                    }
                }
            }
        }
        .onChange(of: scenePhase, initial: true) { _, phase in
            guard phase == .active else { return }
            Task { await refreshNotificationStatus() }
        }
    }

    private func refreshNotificationStatus() async {
        notificationStatus = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
    }

    @ViewBuilder private var content: some View {
        if let routines = store.routines {
            if routines.isEmpty {
                EmptyHomeView(store: store)
            } else {
                ScrollView {
                    LazyVStack(spacing: 12) {
                        ForEach(routines) { routine in
                            Button { store.selectedRoutineID = routine.id } label: { RoutineCard(routine: routine) }
                                .buttonStyle(.plain)
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.bottom, 88)
                }
                .refreshable { await store.reload() }
                .overlay(alignment: .bottomTrailing) { addButton }
            }
        } else if store.loadFailed {
            LoadFailedView(isOffline: store.isOffline) { Task { await store.reload() } }
        } else {
            ProgressView()
        }
    }

    private var addButton: some View {
        Button { store.selectedTab = .hub } label: {
            Image(systemName: "plus")
                .font(.system(size: 26, weight: .medium))
                .foregroundStyle(.white)
                .frame(width: 56, height: 56)
                .background(Theme.accent, in: Circle())
        }
        .accessibilityLabel("루틴 추가")
        .padding(20)
    }
}

struct RoutineCard: View {
    let routine: RoutineSummary

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top, spacing: 8) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: "\(routine.emoji) \(routine.name)")
                        .font(.system(size: 14))
                        .opacity(0.85)
                    if let sender = routine.sender {
                        Text("\(ConnectionConsent.name(sender.nickname)) 님이 보냄")
                            .font(.system(size: 12))
                            .opacity(0.75)
                    }
                    Text(headline).font(.system(size: 20, weight: .bold))
                }
                .lineLimit(1)
                Spacer(minLength: 0)
                trailing.lineLimit(1).fixedSize()
            }
            // A received reminder has no end, so it shows no count or progress.
            if routine.sender == nil { ProgressBar(fraction: fraction) }
        }
        .padding(18)
        .foregroundStyle(.white)
        .background(Theme.cardGradient(for: routine.id), in: RoundedRectangle(cornerRadius: 22))
    }

    private var headline: String {
        let p = routine.progress
        if routine.sender != nil { return RoutineFormat.nextReminderText(routine.next?.sendAt, calendar: .current) }
        switch routine.kind {
        case .date:
            if let next = routine.next { return String(localized: "다음: \(next.title)") }
            return RoutineFormat.progressText(done: p.done, total: p.total)
        case .cycle: return RoutineFormat.cycleProgress(done: p.done, total: p.total)
        case .list: return RoutineFormat.progressText(done: p.done, total: p.total)
        }
    }

    @ViewBuilder private var trailing: some View {
        switch routine.kind {
        case .date:
            if let days = routine.ddays { Text(RoutineFormat.dday(days)).font(.system(size: 26, weight: .heavy)) }
        case .cycle:
            if routine.sender == nil, let next = routine.next {
                Text(Self.monthDay.string(from: next.sendAt)).font(.system(size: 18, weight: .heavy)).padding(.top, 3)
            }
        case .list:
            if let streak = routine.streak, streak > 0 {
                Text(RoutineFormat.streakText(streak)).font(.system(size: 14, weight: .heavy)).padding(.top, 3)
            }
        }
    }

    private var fraction: Double {
        routine.progress.total > 0 ? Double(routine.progress.done) / Double(routine.progress.total) : 0
    }

    private static let monthDay: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "M/d"
        f.timeZone = .autoupdatingCurrent
        return f
    }()
}

struct ProgressBar: View {
    let fraction: Double

    var body: some View {
        Capsule()
            .fill(.white.opacity(0.3))
            .frame(height: 6)
            .overlay(alignment: .leading) {
                GeometryReader { geo in
                    Capsule().fill(.white).frame(width: geo.size.width * min(max(fraction, 0), 1))
                }
            }
            .clipShape(Capsule())
    }
}

private struct OfflineBanner: View {
    var body: some View {
        Text("오프라인 · 체크는 연결되면 저장돼요")
            .font(.system(size: 13, weight: .bold))
            .foregroundStyle(Theme.offlineBannerText)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 8)
            .background(Theme.offlineBanner)
    }
}

/// Received reminders can't arrive while notifications are off; the sender would only see 응답 없음.
/// Undecided permission asks in place; denied permission can only be changed in Settings.
private struct NotificationsOffBanner: View {
    let undecided: Bool
    let requestPermission: () async -> Void

    var body: some View {
        HStack(spacing: 8) {
            Text("보낸 알림을 받으려면 알림을 켜 주세요")
                .font(.system(size: 13, weight: .bold))
            Spacer(minLength: 8)
            Button("설정") {
                if undecided {
                    Task { await requestPermission() }
                } else if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
                    UIApplication.shared.open(url)
                }
            }
            .font(.system(size: 13, weight: .bold))
            .foregroundStyle(Theme.link)
        }
        .foregroundStyle(.white)
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .background(Theme.surface)
    }
}

/// ㊷ when nothing has loaded yet.
struct LoadFailedView: View {
    let isOffline: Bool
    let retry: () -> Void

    var body: some View {
        VStack(spacing: 6) {
            Text(verbatim: "📡").font(.system(size: 36))
            Text("루틴을 불러오지 못했어요").font(.system(size: 16, weight: .bold)).padding(.top, 6)
            Text(isOffline ? "네트워크를 확인하고 다시 시도해 주세요" : "잠시 후 다시 시도해 주세요")
                .font(.system(size: 14))
                .foregroundStyle(Theme.tertiaryText)
            Button("다시 시도", action: retry)
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(Theme.link)
                .padding(.top, 8)
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
        .padding(20)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 18))
        .padding(.horizontal, 16)
    }
}

#if DEBUG
#Preview("홈") {
    let store = RoutineStore(loadRoutines: { SampleData.routines }, loadRecommended: { [] })
    return HomeView(store: store, session: .shared).task { await store.reload() }.preferredColorScheme(.dark)
}

#Preview("불러오기 실패") {
    let store = RoutineStore(loadRoutines: { throw URLError(.notConnectedToInternet) }, loadRecommended: { [] })
    return HomeView(store: store, session: .shared).task { await store.reload() }.preferredColorScheme(.dark)
}
#endif
