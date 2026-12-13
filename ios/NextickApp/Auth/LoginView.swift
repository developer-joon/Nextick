import AuthenticationServices
import NextickKit
import SwiftUI

struct LoginView: View {
    @State private var flow = AuthFlow()
    @Environment(\.colorScheme) private var colorScheme

    private var isWorking: Bool { flow.step == .working }

    var body: some View {
        VStack(spacing: 12) {
            Spacer()
            Text("Nextick").font(.largeTitle.bold())
            Text("알림이 오면 버튼 하나로 끝내는 루틴")
                .font(.subheadline)
                .foregroundStyle(.secondary)
            Spacer()
            if case .failed(let message) = flow.step {
                Text(message).font(.footnote).foregroundStyle(.red).multilineTextAlignment(.center)
            }
            ForEach(ProviderSignIn.availableProviders, id: \.self) { provider in
                button(for: provider)
                    .frame(height: 50)
                    .disabled(isWorking)
            }
        }
        .padding(24)
        .overlay { if isWorking { ProgressView().controlSize(.large) } }
        .sheet(isPresented: Binding(
            get: { if case .needsConsent = flow.step { true } else { false } },
            set: { if !$0 { flow.cancelConsent() } })
        ) {
            if case .needsConsent(let termsVersion) = flow.step {
                ConsentView(onAgree: { Task { await flow.agree(termsVersion: termsVersion) } },
                            onCancel: { flow.cancelConsent() })
            }
        }
    }

    @ViewBuilder
    private func button(for provider: AuthProvider) -> some View {
        switch provider {
        case .apple:
            AppleSignInButton(style: colorScheme == .dark ? .white : .black) { Task { await flow.start(.apple) } }
        case .kakao:
            Button { Task { await flow.start(.kakao) } } label: {
                Text("카카오로 계속하기").frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .tint(Color(red: 0.98, green: 0.88, blue: 0))
            .foregroundStyle(.black)
        case .google:
            Button { Task { await flow.start(.google) } } label: {
                Text("Google로 계속하기").frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            .buttonStyle(.bordered)
        }
    }
}

/// System button. The sign-in itself runs in `ProviderSignIn`, so SwiftUI's own
/// `SignInWithAppleButton` (which starts its own request) is not used.
private struct AppleSignInButton: UIViewRepresentable {
    let style: ASAuthorizationAppleIDButton.Style
    let action: () -> Void

    func makeUIView(context: Context) -> ASAuthorizationAppleIDButton {
        let button = ASAuthorizationAppleIDButton(type: .signIn, style: style)
        button.addTarget(context.coordinator, action: #selector(Coordinator.tapped), for: .touchUpInside)
        return button
    }

    func updateUIView(_ button: ASAuthorizationAppleIDButton, context: Context) {
        context.coordinator.action = action
    }

    func makeCoordinator() -> Coordinator { Coordinator(action: action) }

    final class Coordinator: NSObject {
        var action: () -> Void
        init(action: @escaping () -> Void) { self.action = action }
        @objc func tapped() { action() }
    }
}
