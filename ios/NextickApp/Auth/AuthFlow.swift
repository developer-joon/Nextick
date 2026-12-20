import NextickKit
import Observation
import SwiftUI

@MainActor
@Observable
final class AuthFlow {
    enum Step: Equatable {
        case idle, working, needsConsent(termsVersion: String), failed(String)
    }

    var step: Step = .idle

    private let store: SessionStore
    /// Kept only while the consent sheet is open. An Apple authorization code is single-use,
    /// so it is sent again exactly once (by `agree`) and then dropped.
    private var pending: ProviderCredential?

    init(store: SessionStore = .shared) {
        self.store = store
    }

    func start(_ provider: AuthProvider) async {
        step = .working
        let credential: ProviderCredential
        do {
            credential = try await ProviderSignIn.signIn(provider)
        } catch ProviderSignInError.cancelled {
            step = .idle
            return
        } catch {
            step = .failed(Self.genericFailure)
            return
        }
        await login(credential, consent: nil)
    }

    func agree(termsVersion: String) async {
        guard let credential = pending else { return }
        pending = nil
        step = .working
        await login(credential, consent: Consent(termsVersion: termsVersion, ageConfirmed: true))
    }

    func cancelConsent() {
        guard case .needsConsent = step else { return }
        pending = nil
        step = .idle
    }

    private func login(_ credential: ProviderCredential, consent: Consent?) async {
        do {
            switch try await store.login(credential, consent: consent) {
            case .signedIn(let tokens, let me, _):
                await store.signedIn(tokens, me)
                step = .idle
            case .signupRequired(let termsVersion):
                // Already answered with consent once: do not loop, and do not reuse the credential.
                if consent != nil { return step = .failed(Self.genericFailure) }
                pending = credential
                step = .needsConsent(termsVersion: termsVersion)
            }
        } catch APIError.http(status: 401, code: "invalid_credential", field: _) {
            step = .failed(String(localized: "로그인 시간이 지났어요. 다시 시도해 주세요."))
        } catch {
            step = .failed(Self.genericFailure)
        }
    }

    private static var genericFailure: String { String(localized: "로그인하지 못했어요. 다시 시도해 주세요.") }
}
