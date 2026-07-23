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
    let redirectURI: String
    let scopes: [String]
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
        ]
        self.url = components.url!
    }
}

struct OAuthTokens: Codable, Sendable {
    let accessToken: String
    let tokenType: String
    let expiresIn: Int?
    let refreshToken: String?

    enum CodingKeys: String, CodingKey {
        case accessToken = "access_token"
        case tokenType = "token_type"
        case expiresIn = "expires_in"
        case refreshToken = "refresh_token"
    }
}

enum OAuthPKCEError: LocalizedError {
    case presentationUnavailable
    case authorizationCancelled
    case invalidCallback
    case tokenExchangeFailed

    var errorDescription: String? {
        switch self {
        case .presentationUnavailable: return "找不到可用的 macOS OAuth 瀏覽器 presentation anchor"
        case .authorizationCancelled: return "OAuth 授權已取消"
        case .invalidCallback: return "OAuth callback 無效"
        case .tokenExchangeFailed: return "OAuth token exchange 失敗"
        }
    }
}

final class OAuthPKCEClient: NSObject, ASWebAuthenticationPresentationContextProviding, @unchecked Sendable {
    private let configuration: OAuthConfiguration
    private let session: URLSession
    private var authenticationSession: ASWebAuthenticationSession?

    init(configuration: OAuthConfiguration, session: URLSession = .shared) {
        self.configuration = configuration
        self.session = session
    }

    func authorizationRequest(state: String, pkce: PKCEPair = .make()) -> OAuthAuthorizationRequest {
        OAuthAuthorizationRequest(configuration: configuration, state: state, pkce: pkce)
    }

    func authorize(state: String) async throws -> (code: String, verifier: String) {
        let request = authorizationRequest(state: state)
        let callbackURL: URL = try await withCheckedThrowingContinuation { continuation in
            let authSession = ASWebAuthenticationSession(
                url: request.url,
                callbackURLScheme: URL(string: configuration.redirectURI)?.scheme,
            ) { [weak self] callback, error in
                self?.authenticationSession = nil
                if let error {
                    continuation.resume(throwing: error)
                    return
                }
                guard let callback else {
                    continuation.resume(throwing: OAuthPKCEError.invalidCallback)
                    return
                }
                continuation.resume(returning: callback)
            }
            authSession.presentationContextProvider = self
            self.authenticationSession = authSession
            guard authSession.start() else {
                self.authenticationSession = nil
                continuation.resume(throwing: OAuthPKCEError.presentationUnavailable)
                return
            }
        }

        guard let components = URLComponents(url: callbackURL, resolvingAgainstBaseURL: false),
              let code = components.queryItems?.first(where: { $0.name == "code" })?.value,
              let returnedState = components.queryItems?.first(where: { $0.name == "state" })?.value,
              returnedState == state else {
            throw OAuthPKCEError.invalidCallback
        }
        return (code, request.pkce.verifier)
    }

    func exchangeCode(_ code: String, verifier: String) async throws -> OAuthTokens {
        var request = URLRequest(url: configuration.tokenEndpoint)
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        request.httpBody = [
            "grant_type=authorization_code",
            "client_id=\(configuration.clientId.formEncoded)",
            "code=\(code.formEncoded)",
            "redirect_uri=\(configuration.redirectURI.formEncoded)",
            "code_verifier=\(verifier.formEncoded)",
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
        NSApplication.shared.keyWindow ?? NSApplication.shared.windows.first ?? NSWindow()
    }
}

private extension String {
    var formEncoded: String {
        addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-._~"))) ?? self
    }
}
