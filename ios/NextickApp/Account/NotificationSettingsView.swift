import NextickKit
import SwiftUI

/// ㊱ 알림 설정. Every change sends the whole fetched object with one field changed.
struct NotificationSettingsView: View {
    let store: SessionStore
    /// Preview seam: skips the network load.
    var preloaded: NotificationSettings?

    private static let defaultQuietHours = QuietHours(start: 22 * 60, end: 7 * 60)

    @State private var settings: NotificationSettings?
    @State private var loadFailed = false
    @State private var saving = false
    @State private var failure: CommunityFailure?

    var body: some View {
        Group {
            if loadFailed {
                LoadFailedView(isOffline: false) { Task { await load() } }
            } else {
                form
            }
        }
        .background(Theme.background)
        .navigationTitle("알림 설정")
        .navigationBarTitleDisplayMode(.inline)
        .failureAlert($failure)
        .task {
            guard settings == nil else { return }
            if let preloaded { settings = preloaded } else { await load() }
        }
    }

    private var form: some View {
        Form {
            Section("루틴") {
                toggle("루틴 알림", \.notifyRoutine)
                Toggle("방해 금지 시간", isOn: Binding(
                    get: { settings?.dnd != nil },
                    set: { on in change { $0.dnd = on ? Self.defaultQuietHours : nil } }))
                    .disabled(settings == nil || saving)
                if let dnd = settings?.dnd {
                    DatePicker("시작", selection: time(\.start, dnd.start), displayedComponents: .hourAndMinute)
                        .disabled(settings == nil || saving)
                    DatePicker("끝", selection: time(\.end, dnd.end), displayedComponents: .hourAndMinute)
                        .disabled(settings == nil || saving)
                }
            }
            Section {
                toggle("팔로우한 작성자의 새 루틴", \.notifyFollowNew)
                toggle("내 루틴에 달린 댓글", \.notifyComment)
                toggle("새 팔로워", \.notifyNewFollower)
            } header: {
                Text("커뮤니티")
            } footer: {
                Text("iPhone 설정에서 알림이 꺼져 있으면 여기서 켜도 오지 않아요.")
            }
        }
    }

    private func toggle(_ title: LocalizedStringKey, _ keyPath: WritableKeyPath<NotificationSettings, Bool>) -> some View {
        Toggle(title, isOn: Binding(
            get: { settings?[keyPath: keyPath] ?? false },
            set: { value in change { $0[keyPath: keyPath] = value } }))
            .disabled(settings == nil || saving)
    }

    /// Minutes since midnight as a time-of-day picker value.
    private func time(_ keyPath: WritableKeyPath<QuietHours, Int>, _ minutes: Int) -> Binding<Date> {
        Binding(
            get: { Calendar.current.date(bySettingHour: minutes / 60, minute: minutes % 60, second: 0, of: Date()) ?? Date() },
            set: { date in
                let parts = Calendar.current.dateComponents([.hour, .minute], from: date)
                let value = (parts.hour ?? 0) * 60 + (parts.minute ?? 0)
                change { settings in settings.dnd?[keyPath: keyPath] = value }
            })
    }

    private func load() async {
        loadFailed = false
        do {
            settings = try await store.call { try await $0.settings() }
        } catch {
            if !(error is CancellationError) { loadFailed = true }
        }
    }

    /// Optimistic; the server's reply becomes the state, and a failure restores the previous one.
    private func change(_ mutate: (inout NotificationSettings) -> Void) {
        guard var next = settings, !saving else { return }
        let previous = next
        mutate(&next)
        next.timeZone = TimeZone.current.identifier
        guard next != previous else { return }
        settings = next
        if preloaded != nil { return }
        saving = true
        Task {
            defer { saving = false }
            do {
                settings = try await store.call { [next] in try await $0.updateSettings(next) }
            } catch {
                settings = previous
                if case APIError.signedOut = error { return }
                failure = CommunityFailure(error)
            }
        }
    }
}

#if DEBUG
#Preview("알림 설정") {
    NavigationStack { NotificationSettingsView(store: .shared, preloaded: SampleData.notificationSettings) }
        .preferredColorScheme(.dark)
}
#endif
