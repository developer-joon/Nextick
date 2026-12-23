import NextickKit
import SwiftUI

/// 연결 상세: partner, reminders each way, my reminders' last 30 days, 연결 끊기.
struct ConnectionDetailView: View {
    let connectionID: String
    var session: SessionStore = .shared

    @Environment(\.dismiss) private var dismiss
    @State private var detail: ConnectionDetail?
    @State private var loadFailed = false
    @State private var gone = false
    @State private var confirmsEnd = false
    @State private var ending = false
    @State private var failure: CommunityFailure?
    @State private var composing = false
    @State private var editing: SentReminder?
    @State private var changed = false

    var body: some View {
        Group {
            if gone {
                Text("연결이 끊겼어요").font(.system(size: 15)).foregroundStyle(Theme.secondaryText)
            } else if loadFailed {
                ConnectionLoadFailed { Task { await load() } }
            } else if let detail {
                content(detail)
            } else {
                ProgressView()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.background)
        .navigationTitle("연결")
        .navigationBarTitleDisplayMode(.inline)
        .failureAlert($failure)
        .alert("연결을 끊을까요?", isPresented: $confirmsEnd) {
            Button("연결 끊기", role: .destructive) { Task { await end() } }
            Button("취소", role: .cancel) {}
        } message: {
            Text("연결을 끊으면 서로 보낸 알림이 모두 멈춰요")
        }
        .task { if detail == nil { await load() } }
        .sheet(isPresented: $composing, onDismiss: reloadIfChanged) {
            SendReminderView(connectionID: connectionID, editing: nil, session: session) { changed = true }
        }
        .sheet(item: $editing, onDismiss: reloadIfChanged) { reminder in
            SendReminderView(connectionID: connectionID, editing: reminder, session: session) { changed = true }
        }
    }

    private func content(_ detail: ConnectionDetail) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 8) {
                    Text(verbatim: ConnectionConsent.name(detail.partner.nickname)).font(.system(size: 22, weight: .bold))
                    Text(detail.kind == "couple" ? "연인" : "보호자").font(.system(size: 14)).foregroundStyle(Theme.secondaryText)
                }
                .padding(.bottom, 6)

                header("보낸 알림")
                if detail.sent.isEmpty { empty("보낸 알림이 없어요") }
                ForEach(detail.sent) { reminder in
                    Button { editing = reminder } label: {
                        card {
                            Text(verbatim: reminder.title).font(.system(size: 16, weight: .semibold))
                            Text("\(reminder.schedule.text) · 응답 \(reminder.responseMinutes)분")
                                .font(.system(size: 13)).foregroundStyle(Theme.secondaryText)
                            if reminder.stoppedBy == "recipient" {
                                Text("상대가 이 알림을 껐어요").font(.system(size: 13)).foregroundStyle(Theme.warning)
                            }
                        }
                    }
                    .buttonStyle(.plain)
                }

                header("받은 알림")
                if detail.received.isEmpty { empty("받은 알림이 없어요") }
                ForEach(detail.received) { reminder in
                    card {
                        Text(verbatim: reminder.title).font(.system(size: 16, weight: .semibold))
                        Text(verbatim: reminder.schedule.text).font(.system(size: 13)).foregroundStyle(Theme.secondaryText)
                        if !reminder.active {
                            Text("내가 끈 알림이에요").font(.system(size: 13)).foregroundStyle(Theme.tertiaryText)
                        }
                    }
                }

                header("기록")
                if detail.history.isEmpty { empty("최근 30일 기록이 없어요") }
                ForEach(detail.history) { item in
                    card {
                        HStack {
                            Text(verbatim: Self.dateText(item.sendAt)).font(.system(size: 13)).foregroundStyle(Theme.secondaryText)
                            Text(verbatim: item.title).font(.system(size: 14, weight: .semibold)).lineLimit(1)
                            Spacer(minLength: 8)
                            Text(verbatim: item.state.label(completedAt: item.completedAt, buttonLabel: item.buttonLabel,
                                                            timeZone: .current))
                                .font(.system(size: 13, weight: .semibold))
                                .foregroundStyle(Self.color(item.state))
                        }
                    }
                }

                Button { composing = true } label: {
                    Text("알림 보내기").font(.system(size: 16, weight: .bold)).foregroundStyle(.white)
                        .frame(maxWidth: .infinity, minHeight: 50)
                        .background(Theme.accent, in: RoundedRectangle(cornerRadius: 14))
                }
                .buttonStyle(.plain)
                .padding(.top, 16)

                Button { confirmsEnd = true } label: {
                    Text("연결 끊기").font(.system(size: 16, weight: .semibold)).foregroundStyle(Theme.destructive)
                        .frame(maxWidth: .infinity).padding(.vertical, 14)
                }
                .buttonStyle(.plain)
                .disabled(ending)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
        }
    }

    private func header(_ title: LocalizedStringKey) -> some View {
        Text(title).font(.system(size: 14, weight: .bold)).foregroundStyle(Theme.secondaryText).padding(.top, 10)
    }

    private func empty(_ text: LocalizedStringKey) -> some View {
        Text(text).font(.system(size: 14)).foregroundStyle(Theme.tertiaryText)
    }

    private func card<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 4, content: content)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(14)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 18))
    }

    /// `12/23(수) 21:00` in this device's time zone.
    static func dateText(_ date: Date) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "ko_KR")
        f.dateFormat = "M/d(E) HH:mm"
        return f.string(from: date)
    }

    private static func color(_ state: ResponseState) -> Color {
        switch state {
        case .done: Theme.done
        case .waiting: Theme.secondaryText
        case .missed: Theme.tertiaryText
        case .undelivered: Theme.warning
        }
    }

    private func reloadIfChanged() {
        guard changed else { return }
        changed = false
        Task { await load() }
    }

    private func load() async {
        loadFailed = false
        do {
            detail = try await session.call { try await $0.connection(id: connectionID) }
        } catch is CancellationError {
        } catch {
            if isGone(error) { gone = true } else { loadFailed = true }
        }
    }

    private func end() async {
        guard !ending else { return }
        ending = true
        defer { ending = false }
        do {
            try await session.call { try await $0.endConnection(id: connectionID) }
            dismiss()
        } catch {
            if isGone(error) { dismiss() } else { failure = CommunityFailure(error) }
        }
    }
}
