import AuthenticationServices
import GoogleSignIn
import KakaoSDKAuth
import KakaoSDKCommon
import KakaoSDKUser
import NextickKit
import UIKit

struct ProviderCredential {
    let provider: AuthProvider
    /// Apple/Google: ID token. Kakao: access token.
    let credential: String
    /// Apple only.
    let authorizationCode: String?
}

enum ProviderSignInError: Error {
    case cancelled
    case failed(String)
}

@MainActor
enum ProviderSignIn {
    private static func infoValue(_ key: String) -> String {
        (Bundle.main.object(forInfoDictionaryKey: key) as? String) ?? ""
    }

    private static var googleClientID: String { infoValue("GIDClientID") }
    private static var kakaoAppKey: String { infoValue("KakaoNativeAppKey") }

    static var availableProviders: [AuthProvider] {
        var providers: [AuthProvider] = [.apple]
        if !googleClientID.isEmpty { providers.append(.google) }
        if !kakaoAppKey.isEmpty { providers.append(.kakao) }
        return providers
    }

    static func configureKakaoIfNeeded() {
        guard !kakaoAppKey.isEmpty else { return }
        KakaoSDK.initSDK(appKey: kakaoAppKey)
    }

    static func signIn(_ provider: AuthProvider) async throws -> ProviderCredential {
        switch provider {
        case .apple: return try await signInWithApple()
        case .google: return try await signInWithGoogle()
        case .kakao: return try await signInWithKakao()
        }
    }

    static func handleOpenURL(_ url: URL) -> Bool {
        if AuthApi.isKakaoTalkLoginUrl(url) { return AuthController.handleOpenUrl(url: url) }
        return GIDSignIn.sharedInstance.handle(url)
    }

    static func signOut(_ provider: AuthProvider) async {
        switch provider {
        case .apple: break
        case .google: GIDSignIn.sharedInstance.signOut()
        case .kakao:
            guard !kakaoAppKey.isEmpty else { return }
            await withCheckedContinuation { cont in
                UserApi.shared.logout { _ in cont.resume() }
            }
        }
    }

    static func disconnect(_ provider: AuthProvider) async {
        switch provider {
        case .apple: break
        case .google: try? await GIDSignIn.sharedInstance.disconnect()
        case .kakao:
            guard !kakaoAppKey.isEmpty else { return }
            await withCheckedContinuation { cont in
                UserApi.shared.unlink { _ in cont.resume() }
            }
        }
    }

    // MARK: Apple

    private static func signInWithApple() async throws -> ProviderCredential {
        let request = ASAuthorizationAppleIDProvider().createRequest()
        request.requestedScopes = []
        let delegate = AppleDelegate()
        let controller = ASAuthorizationController(authorizationRequests: [request])
        controller.delegate = delegate
        controller.presentationContextProvider = delegate
        return try await withCheckedThrowingContinuation { cont in
            delegate.continuation = cont
            controller.performRequests()
        }
    }

    private final class AppleDelegate: NSObject, ASAuthorizationControllerDelegate,
        ASAuthorizationControllerPresentationContextProviding
    {
        var continuation: CheckedContinuation<ProviderCredential, Error>?
        // The controller holds its delegate weakly; stay alive until finished.
        private var selfRetain: AppleDelegate?

        override init() {
            super.init()
            selfRetain = self
        }

        private func finish(_ result: Result<ProviderCredential, Error>) {
            continuation?.resume(with: result)
            continuation = nil
            selfRetain = nil
        }

        func authorizationController(controller: ASAuthorizationController,
                                     didCompleteWithAuthorization authorization: ASAuthorization) {
            guard let apple = authorization.credential as? ASAuthorizationAppleIDCredential,
                  let tokenData = apple.identityToken,
                  let token = String(data: tokenData, encoding: .utf8) else {
                return finish(.failure(ProviderSignInError.failed("apple: missing identity token")))
            }
            let code = apple.authorizationCode.flatMap { String(data: $0, encoding: .utf8) }
            finish(.success(ProviderCredential(provider: .apple, credential: token, authorizationCode: code)))
        }

        func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
            if (error as? ASAuthorizationError)?.code == .canceled {
                finish(.failure(ProviderSignInError.cancelled))
            } else {
                finish(.failure(ProviderSignInError.failed(error.localizedDescription)))
            }
        }

        func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
            ProviderSignIn.keyWindow ?? ASPresentationAnchor()
        }
    }

    // MARK: Google

    private static func signInWithGoogle() async throws -> ProviderCredential {
        guard let presenter = topViewController() else {
            throw ProviderSignInError.failed("google: no presenting view controller")
        }
        do {
            let result = try await GIDSignIn.sharedInstance.signIn(withPresenting: presenter)
            guard let idToken = result.user.idToken?.tokenString else {
                throw ProviderSignInError.failed("google: missing id token")
            }
            return ProviderCredential(provider: .google, credential: idToken, authorizationCode: nil)
        } catch let error as ProviderSignInError {
            throw error
        } catch {
            if (error as NSError).domain == kGIDSignInErrorDomain,
               (error as NSError).code == GIDSignInError.canceled.rawValue {
                throw ProviderSignInError.cancelled
            }
            throw ProviderSignInError.failed(error.localizedDescription)
        }
    }

    // MARK: Kakao

    private static func signInWithKakao() async throws -> ProviderCredential {
        let token: OAuthToken = try await withCheckedThrowingContinuation { cont in
            let completion: (OAuthToken?, Error?) -> Void = { token, error in
                if let token {
                    cont.resume(returning: token)
                } else if let sdkError = error as? SdkError, case .ClientFailed(.Cancelled, _) = sdkError {
                    cont.resume(throwing: ProviderSignInError.cancelled)
                } else {
                    cont.resume(throwing: ProviderSignInError.failed(error?.localizedDescription ?? "kakao: unknown"))
                }
            }
            if UserApi.isKakaoTalkLoginAvailable() {
                UserApi.shared.loginWithKakaoTalk(completion: completion)
            } else {
                UserApi.shared.loginWithKakaoAccount(completion: completion)
            }
        }
        return ProviderCredential(provider: .kakao, credential: token.accessToken, authorizationCode: nil)
    }

    // MARK: Presentation

    private static var keyWindow: UIWindow? {
        UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .flatMap(\.windows)
            .first(where: \.isKeyWindow)
    }

    static var rootHasNoPresentedViewController: Bool { keyWindow?.rootViewController?.presentedViewController == nil }

    static func topViewController() -> UIViewController? {
        var top = keyWindow?.rootViewController
        while let presented = top?.presentedViewController { top = presented }
        return top
    }
}
