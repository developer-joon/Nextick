import NextickKit
import SwiftUI

/// 내 정보 > 연결. Ended connections on top, then the active one, or the two ways to connect.
struct ConnectionsView: View {
    let session: SessionStore
    var onOpen: (String) -> Void
    var onShowMyCode: () -> Void
    var onEnterCode: () -> Void

    @State private var active: [Connection] = []
    @State private var ended: [EndedConnection] = []
    @State private var loaded = false
    @State private var loadFailed = false
    @State private var reloadToken = 0
    /// The connection the code creator has not been told about yet.
    @State private var consent: Connection?

    var body: some View {
        Group {
            if loadFailed {
                ConnectionLoadFailed { reloadToken += 1 }
            } else if !loaded {
                ProgressView()
            } else {
                content
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.background)
        .navigationTitle("연결")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { reloadToken += 1 }
        .task(id: reloadToken) { await load() }
        .alert("\(ConnectionConsent.name(consent?.partner.nickname)) 님과 연결됐어요.", isPresented: Binding(
            get: { consent != nil }, set: { if !$0 { consent = nil } })) {
            Button("확인", role: .cancel) {}
        } message: {
            Text("서로 알림을 보낼 수 있고, 상대가 내 응답 시각을 볼 수 있어요.")
        }
    }

    private var content: some View {
        ScrollView {
            VStack(spacing: 10) {
                ForEach(ended) { item in
                    Text("\(ConnectionConsent.name(item.partnerNickname)) 님과 연결이 끊겼어요")
                        .font(.system(size: 14)).foregroundStyle(Theme.secondaryText)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(14)
                        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 18))
                }
                if active.contains(where: { $0.kind == "couple" }) {
                    ForEach(active) { row($0) }
                } else {
                    connectCard
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
        }
    }

    private func row(_ connection: Connection) -> some View {
        Button { onOpen(connection.id) } label: {
            HStack(spacing: 12) {
                Text(verbatim: ConnectionConsent.name(connection.partner.nickname)).font(.system(size: 16, weight: .bold))
                Text(connection.kind == "couple" ? "연인" : "보호자").font(.system(size: 13)).foregroundStyle(Theme.secondaryText)
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").font(.footnote).foregroundStyle(Theme.tertiaryText)
            }
            .padding(14)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 18))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private var connectCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("연인 연결하기").font(.system(size: 17, weight: .bold))
            Text("한 사람이 코드를 보여 주고, 다른 사람이 그 코드를 입력하면 연결돼요.")
                .font(.system(size: 14)).foregroundStyle(Theme.secondaryText)
            Button(action: onShowMyCode) { ConnectionButtonLabel(title: "내 코드 보여 주기", filled: true) }
                .buttonStyle(.plain)
            Button(action: onEnterCode) { ConnectionButtonLabel(title: "상대 코드 입력하기", filled: false) }
                .buttonStyle(.plain)
        }
        .padding(16)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 18))
    }

    private func load() async {
        loadFailed = false
        do {
            let result = try await session.call { try await $0.connections() }
            active = result.active
            ended = result.ended
            loaded = true
            if consent == nil, let unseen = active.first(where: { !ConnectionConsent.isSeen($0.id) }) {
                ConnectionConsent.markSeen(unseen.id)
                consent = unseen
            }
        } catch {
            if !(error is CancellationError) { loadFailed = true }
        }
    }
}

/// Which connections this device has already shown the "상대가 내 응답 시각을 볼 수 있어요" notice for.
/// The person who entered the code saw it on the confirm screen; the code creator sees it once on 연결.
enum ConnectionConsent {
    private static let key = "connections.consentSeen"

    static func isSeen(_ id: String) -> Bool {
        UserDefaults.standard.stringArray(forKey: key)?.contains(id) ?? false
    }

    static func markSeen(_ id: String) {
        var ids = UserDefaults.standard.stringArray(forKey: key) ?? []
        guard !ids.contains(id) else { return }
        ids.append(id)
        UserDefaults.standard.set(ids, forKey: key)
    }

    /// A partner without a nickname (or who left) is shown as 상대.
    static func name(_ nickname: String?) -> String {
        nickname ?? String(localized: "상대")
    }
}

struct ConnectionButtonLabel: View {
    let title: LocalizedStringKey
    let filled: Bool

    var body: some View {
        Text(title)
            .font(.system(size: 16, weight: .semibold))
            .foregroundStyle(.white)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 14)
            .background(filled ? Theme.accent : Theme.secondaryButton, in: RoundedRectangle(cornerRadius: 14))
    }
}

struct ConnectionLoadFailed: View {
    let retry: () -> Void

    var body: some View {
        VStack(spacing: 6) {
            Text("연결을 불러오지 못했어요").font(.system(size: 16, weight: .bold))
            Text("잠시 후 다시 시도해 주세요").font(.system(size: 14)).foregroundStyle(Theme.tertiaryText)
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
