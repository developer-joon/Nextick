import NextickKit
import SwiftUI

/// 내 코드 보여 주기: makes a new code (the old one stops working) and counts down its 30 minutes.
struct MyConnectionCodeView: View {
    let session: SessionStore

    @State private var code: (value: String, expiresAt: Date)?
    @State private var errorText: String?
    @State private var loading = false

    var body: some View {
        VStack(spacing: 16) {
            if let code {
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    let remaining = code.expiresAt.timeIntervalSince(context.date)
                    if remaining > 0 {
                        VStack(spacing: 12) {
                            Text(verbatim: ConnectionCode.display(code.value))
                                .font(.system(size: 44, weight: .bold, design: .monospaced))
                                .textSelection(.enabled)
                            Text("\(Int((remaining / 60).rounded(.up)))분 남음")
                                .font(.system(size: 15, weight: .semibold)).foregroundStyle(Theme.link)
                            Text("이 코드는 30분 동안 한 번만 쓸 수 있어요")
                                .font(.system(size: 14)).foregroundStyle(Theme.secondaryText)
                        }
                    } else {
                        expired
                    }
                }
            } else if let errorText {
                Text(verbatim: errorText).font(.system(size: 15)).foregroundStyle(Theme.secondaryText)
                Button("다시 시도") { Task { await create() } }.foregroundStyle(Theme.link)
            } else {
                ProgressView()
            }
        }
        .multilineTextAlignment(.center)
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.background)
        .navigationTitle("내 코드")
        .navigationBarTitleDisplayMode(.inline)
        .task { if code == nil { await create() } }
    }

    private var expired: some View {
        VStack(spacing: 16) {
            Text("코드가 만료됐어요").font(.system(size: 17, weight: .bold))
            Button { Task { await create() } } label: { ConnectionButtonLabel(title: "새 코드 만들기", filled: true) }
                .buttonStyle(.plain)
                .disabled(loading)
        }
    }

    private func create() async {
        guard !loading else { return }
        loading = true
        defer { loading = false }
        errorText = nil
        do {
            let result = try await session.call { try await $0.createConnectionCode() }
            code = (result.code, result.expiresAt)
        } catch is CancellationError {
        } catch {
            code = nil
            errorText = connectionErrorText(error)
        }
    }
}

/// 상대 코드 입력하기 → preview → 확인 화면. Connecting records the consent, so 연결 does not show it again.
struct EnterConnectionCodeView: View {
    let session: SessionStore
    var onConnected: (String) -> Void

    @State private var input = ""
    @State private var inviter: PersonRef?
    @State private var errorText: String?
    @State private var busy = false
    @FocusState private var focused: Bool

    var body: some View {
        VStack(spacing: 16) {
            if let inviter { confirm(inviter) } else { entry }
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(Theme.background)
        .navigationTitle("코드 입력")
        .navigationBarTitleDisplayMode(.inline)
    }

    private var entry: some View {
        VStack(spacing: 16) {
            Text("상대 앱에 보이는 6자리 코드를 입력해 주세요")
                .font(.system(size: 15)).foregroundStyle(Theme.secondaryText)
            TextField("427-913", text: $input)
                .keyboardType(.numberPad)
                .textContentType(.oneTimeCode)
                .font(.system(size: 28, weight: .bold, design: .monospaced))
                .multilineTextAlignment(.center)
                .padding(.vertical, 12)
                .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14))
                .focused($focused)
                .onChange(of: input) { errorText = nil }
            if let errorText {
                Text(verbatim: errorText).font(.system(size: 14)).foregroundStyle(Theme.destructive)
            }
            Button { Task { await preview() } } label: { ConnectionButtonLabel(title: "다음", filled: true) }
                .buttonStyle(.plain)
                .disabled(ConnectionCode.normalize(input) == nil || busy)
                .opacity(ConnectionCode.normalize(input) == nil ? 0.5 : 1)
        }
        .onAppear { focused = true }
    }

    private func confirm(_ inviter: PersonRef) -> some View {
        VStack(spacing: 16) {
            Text("\(ConnectionConsent.name(inviter.nickname)) 님과 연결할까요?").font(.system(size: 20, weight: .bold))
            Text("서로 알림을 보낼 수 있고, 상대가 내 응답 시각을 볼 수 있어요.")
                .font(.system(size: 15)).foregroundStyle(Theme.secondaryText)
            if let errorText {
                Text(verbatim: errorText).font(.system(size: 14)).foregroundStyle(Theme.destructive)
            }
            Button { Task { await connect() } } label: { ConnectionButtonLabel(title: "연결하기", filled: true) }
                .buttonStyle(.plain)
                .disabled(busy)
        }
        .multilineTextAlignment(.center)
    }

    private func preview() async {
        guard let code = ConnectionCode.normalize(input), !busy else { return }
        busy = true
        defer { busy = false }
        do {
            inviter = try await session.call { try await $0.previewConnectionCode(code) }
            errorText = nil
        } catch is CancellationError {
        } catch {
            errorText = connectionErrorText(error)
        }
    }

    private func connect() async {
        guard let code = ConnectionCode.normalize(input), !busy else { return }
        busy = true
        defer { busy = false }
        do {
            let id = try await session.call { try await $0.connect(code: code) }
            ConnectionConsent.markSeen(id)
            onConnected(id)
        } catch is CancellationError {
        } catch {
            errorText = connectionErrorText(error)
        }
    }
}

/// Copy for the connection code errors; anything else is the generic retry message.
func connectionErrorText(_ error: Error) -> String {
    if case APIError.http(_, let code, _) = error {
        switch code {
        case "invalid_code": return String(localized: "코드가 맞지 않거나 만료됐어요")
        case "self_code": return String(localized: "내 코드는 입력할 수 없어요")
        case "already_connected": return String(localized: "이미 연결된 사람이 있어요")
        case "too_many_attempts": return String(localized: "잠시 후 다시 시도해 주세요")
        default: break
        }
    }
    return String(localized: "잠시 후 다시 시도해 주세요")
}
