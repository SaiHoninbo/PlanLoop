import AuthenticationServices
import AppKit
import CryptoKit
import Foundation

struct PKCEPair {
    let verifier: String
    let challenge: String

    init(verifier: String) {
        self.verifier = verifier
        self.challenge = Data(SHA256.hash(data: Data(verifier.utf8))).base64URL
    }

    static func make() -> PKCEPair {
        let bytes = (0..<32).map { _ in UInt8.random(in: 0...255) }
        return PKCEPair(verifier: Data(bytes).base64URL)
    }
}

struct OAuthConfiguration {
    let authorizationEndpoint: URL
    let tokenEndpoint: URL
    let clientId: String
    let audience: String?
    let redirectURI: String
    let scopes: [String]
    let additionalAuthorizationParameters: [URLQueryItem]

    init(
        authorizationEndpoint: URL,
        tokenEndpoint: URL,
        clientId: String,
        audience: String? = nil,
        redirectURI: String,
        scopes: [String],
        additionalAuthorizationParameters: [URLQueryItem] = [],
    ) {
        self.authorizationEndpoint = authorizationEndpoint
        self.tokenEndpoint = tokenEndpoint
        self.clientId = clientId
        self.audience = audience
        self.redirectURI = redirectURI
        self.scopes = scopes
        self.additionalAuthorizationParameters = additionalAuthorizationParameters
    }
}

struct OAuthAuthorizationRequest {
    let url: URL
    let pkce: PKCEPair

    init(configuration: OAuthConfiguration, state: String, pkce: PKCEPair) {
        self.pkce = pkce
        var components = URLComponents(url: configuration.authorizationEndpoint, resolvingAgainstBaseURL: false)!
        components.queryItems = [
            URLQueryItem(name: "response_type", value: "code"),
            URLQueryItem(name: "client_id", value: configuration.clientId),
            URLQueryItem(name: "redirect_uri", value: configuration.redirectURI),
            URLQueryItem(name: "scope", value: configuration.scopes.joined(separator: " ")),
            URLQueryItem(name: "state", value: state),
            URLQueryItem(name: "code_challenge", value: pkce.challenge),
            URLQueryItem(name: "code_challenge_method", value: "S256"),
        ] + (configuration.audience.map { [URLQueryItem(name: "audience", value: $0)] } ?? [])
            + configuration.additionalAuthorizationParameters
        self.url = components.url!
    }
}

struct OAuthTokens: Codable, Equatable, Sendable {
    let accessToken: String
    let tokenType: String
    let expiresIn: Int?
    let refreshToken: String?
    let idToken: String?

    init(
        accessToken: String,
        tokenType: String,
        expiresIn: Int?,
        refreshToken: String?,
        idToken: String? = nil,
    ) {
        self.accessToken = accessToken
        self.tokenType = tokenType
        self.expiresIn = expiresIn
        self.refreshToken = refreshToken
        self.idToken = idToken
    }

    enum CodingKeys: String, CodingKey {
        case accessToken = "access_token"
        case tokenType = "token_type"
        case expiresIn = "expires_in"
        case refreshToken = "refresh_token"
        case idToken = "id_token"
    }
}

enum OAuthPKCEError: LocalizedError {
    case presentationUnavailable
    case authorizationCancelled
    case invalidCallback
    case stagingVerificationOAuthUnavailable
    case tokenExchangeFailed

    var errorDescription: String? {
        switch self {
        case .presentationUnavailable: return "找不到可用的 macOS OAuth 瀏覽器 presentation anchor"
        case .authorizationCancelled: return "OAuth 授權已取消"
        case .invalidCallback: return "OAuth callback 無效"
        case .stagingVerificationOAuthUnavailable: return "Staging verification builds do not support OAuth callbacks"
        case .tokenExchangeFailed: return "OAuth token exchange 失敗"
        }
    }
}

struct OAuthPKCETraceEvent: Equatable, Sendable {
    let stage: String
    let detail: String
}

typealias OAuthAuthenticationCompletion = (URL?, Error?) -> Void
typealias OAuthAuthenticationSessionFactory = @MainActor (
    URL,
    String?,
    @escaping OAuthAuthenticationCompletion
) -> any OAuthAuthenticationSession

@MainActor
protocol OAuthAuthenticationSession: AnyObject {
    var presentationContextProvider: ASWebAuthenticationPresentationContextProviding? { get set }
    func start() -> Bool
    func cancel()
}

extension ASWebAuthenticationSession: OAuthAuthenticationSession {}

@MainActor
protocol OAuthPKCETraceConfigurable {
    func setTraceHandler(_ handler: ((OAuthPKCETraceEvent) -> Void)?)
}

@MainActor
final class OAuthPKCEClient: NSObject, ASWebAuthenticationPresentationContextProviding, OAuthPKCETraceConfigurable, @unchecked Sendable {
    private let configuration: OAuthConfiguration
    private let session: URLSession
    private let authenticationSessionFactory: OAuthAuthenticationSessionFactory
    private let presentationAnchorProvider: @MainActor () -> ASPresentationAnchor?
    private let applicationBundleIdentifier: String?
    private var authenticationSession: (any OAuthAuthenticationSession)?
    private var currentPresentationAnchor: ASPresentationAnchor?
    /// State is retained only for the active authorization transaction so the
    /// PlanLoop Cloud auth boundary can bind token exchange to the same signed
    /// upstream transaction. It is cleared when the browser callback arrives.
    private var currentAuthorizationState: String?
    private var traceHandler: ((OAuthPKCETraceEvent) -> Void)?

    init(
        configuration: OAuthConfiguration,
        session: URLSession = .shared,
        authenticationSessionFactory: @escaping OAuthAuthenticationSessionFactory = { url, callbackURLScheme, completion in
            ASWebAuthenticationSession(
                url: url,
                callbackURLScheme: callbackURLScheme,
                completionHandler: completion,
            )
        },
        presentationAnchorProvider: @escaping @MainActor () -> ASPresentationAnchor? = {
            OAuthPKCEClient.defaultPresentationAnchor()
        },
        applicationBundleIdentifier: String? = Bundle.main.bundleIdentifier,
    ) {
        self.configuration = configuration
        self.session = session
        self.authenticationSessionFactory = authenticationSessionFactory
        self.presentationAnchorProvider = presentationAnchorProvider
        self.applicationBundleIdentifier = applicationBundleIdentifier
    }

    func setTraceHandler(_ handler: ((OAuthPKCETraceEvent) -> Void)?) {
        traceHandler = handler
    }

    func authorizationRequest(state: String, pkce: PKCEPair = .make()) -> OAuthAuthorizationRequest {
        OAuthAuthorizationRequest(configuration: configuration, state: state, pkce: pkce)
    }

    func authorize(state: String) async throws -> (code: String, verifier: String) {
        trace("oauth.authorize.enter", detail: "host=\(configuration.authorizationEndpoint.host ?? "-")")
        guard applicationBundleIdentifier != DisposableDesktopStagingProfile.stagingVerificationBundleIdentifier else {
            trace("oauth.authorize.blocked", detail: "stagingVerificationOAuthUnavailable")
            throw OAuthPKCEError.stagingVerificationOAuthUnavailable
        }
        let request = authorizationRequest(state: state)
        currentAuthorizationState = state
        let callbackURLScheme = URL(string: configuration.redirectURI)?.scheme
        trace("oauth.request.prepared", detail: "callbackScheme=\(callbackURLScheme ?? "-")")
        guard let anchor = presentationAnchorProvider() else {
            trace("oauth.presentationAnchor.unavailable", detail: "windowCount=\(NSApplication.shared.windows.count)")
            throw OAuthPKCEError.presentationUnavailable
        }
        currentPresentationAnchor = anchor
        trace("oauth.presentationAnchor.resolved", detail: anchorDetail(anchor))
        NSApplication.shared.activate(ignoringOtherApps: true)
        anchor.makeKeyAndOrderFront(nil)

        let callbackURL: URL = try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                let authSession = authenticationSessionFactory(
                    request.url,
                    callbackURLScheme,
                ) { [weak self] callback, error in
                    let hasCallback = callback != nil
                    let errorType = error.map { String(reflecting: type(of: $0)) }
                    if let error {
                        continuation.resume(throwing: error)
                    } else if let callback {
                        continuation.resume(returning: callback)
                    } else {
                        continuation.resume(throwing: OAuthPKCEError.invalidCallback)
                    }
                    Task { @MainActor [weak self] in
                        if let errorType {
                            self?.trace("oauth.callback.failed", detail: "errorType=\(errorType)")
                        } else if hasCallback {
                            self?.trace("oauth.callback.received", detail: "hasURL=true")
                        } else {
                            self?.trace("oauth.callback.failed", detail: "errorType=missingCallback")
                        }
                        self?.authenticationSession = nil
                        self?.currentPresentationAnchor = nil
                    }
                }
                trace("oauth.authenticationSession.created")
                authSession.presentationContextProvider = self
                authenticationSession = authSession
                trace("oauth.authenticationSession.start.called")
                guard authSession.start() else {
                    trace("oauth.authenticationSession.start.returned_false")
                    authenticationSession = nil
                    currentPresentationAnchor = nil
                    continuation.resume(throwing: OAuthPKCEError.presentationUnavailable)
                    return
                }
                trace("oauth.authenticationSession.start.returned_true")
            }
        } onCancel: {
            Task { @MainActor [weak self] in
                self?.trace("oauth.session.cancelled")
                self?.authenticationSession?.cancel()
                self?.authenticationSession = nil
                self?.currentPresentationAnchor = nil
            }
        }

        guard let components = URLComponents(url: callbackURL, resolvingAgainstBaseURL: false),
              components.scheme == "com.planloop.desktop",
              components.host == "oauth",
              components.path == "/callback",
              components.user == nil,
              components.password == nil,
              components.port == nil,
              components.fragment == nil,
              let queryItems = components.queryItems,
              queryItems.filter({ $0.name == "code" }).count == 1,
              queryItems.filter({ $0.name == "state" }).count == 1,
              let code = queryItems.first(where: { $0.name == "code" })?.value,
              !code.isEmpty,
              let returnedState = queryItems.first(where: { $0.name == "state" })?.value,
              (returnedState == state || (configuration.clientId == "planloop-desktop" && returnedState.hasPrefix("\(state)."))) else {
            throw OAuthPKCEError.invalidCallback
        }
        currentAuthorizationState = returnedState
        return (code, request.pkce.verifier)
    }

    func exchangeCode(_ code: String, verifier: String) async throws -> OAuthTokens {
        var request = URLRequest(url: configuration.tokenEndpoint)
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        var fields = [
            "grant_type=authorization_code",
            "client_id=\(configuration.clientId.formEncoded)",
            "code=\(code.formEncoded)",
            "redirect_uri=\(configuration.redirectURI.formEncoded)",
            "code_verifier=\(verifier.formEncoded)",
        ]
        // Only the Cloud-owned broker consumes the signed transaction state at
        // token exchange. External OAuth providers retain their historical
        // form contract and must not receive this internal field.
        if configuration.clientId == "planloop-desktop", let currentAuthorizationState {
            fields.append("state=\(currentAuthorizationState.formEncoded)")
        }
        request.httpBody = fields.joined(separator: "&").data(using: .utf8)
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            throw OAuthPKCEError.tokenExchangeFailed
        }
        do {
            let tokens = try JSONDecoder().decode(OAuthTokens.self, from: data)
            currentAuthorizationState = nil
            return tokens
        } catch {
            throw OAuthPKCEError.tokenExchangeFailed
        }
    }

    func refreshAccessToken(_ refreshToken: String) async throws -> OAuthTokens {
        var request = URLRequest(url: configuration.tokenEndpoint)
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        request.httpBody = [
            "grant_type=refresh_token",
            "client_id=\(configuration.clientId.formEncoded)",
            "refresh_token=\(refreshToken.formEncoded)",
        ].joined(separator: "&").data(using: .utf8)
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            throw OAuthPKCEError.tokenExchangeFailed
        }
        do {
            return try JSONDecoder().decode(OAuthTokens.self, from: data)
        } catch {
            throw OAuthPKCEError.tokenExchangeFailed
        }
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        guard let currentPresentationAnchor else {
            preconditionFailure("OAuth presentation anchor unavailable after session start")
        }
        return currentPresentationAnchor
    }

    private static func defaultPresentationAnchor() -> ASPresentationAnchor? {
        let windows = NSApplication.shared.windows
        return [NSApplication.shared.keyWindow, NSApplication.shared.mainWindow]
            .compactMap { $0 }
            .first(where: { $0.isVisible && !$0.isMiniaturized })
            ?? windows.first(where: { $0.isVisible && !$0.isMiniaturized })
    }

    private func anchorDetail(_ anchor: ASPresentationAnchor) -> String {
        "visible=\(anchor.isVisible) key=\(anchor.isKeyWindow) main=\(anchor.isMainWindow)"
    }

    private func trace(_ stage: String, detail: String = "") {
        traceHandler?(OAuthPKCETraceEvent(stage: stage, detail: detail))
    }
}

private extension String {
    var formEncoded: String {
        addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-._~"))) ?? self
    }
}
