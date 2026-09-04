#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Foundation

/// A deliberately narrow, non-authorizing result from the disposable UserInfo
/// compatibility check. It contains no endpoint, token, claim, subject, or
/// response-body values.
struct OidcUserInfoCompatibilityDiagnostic: Equatable, Sendable {
    let httpStatusClass: String?
    let issuerLineageMatch: Bool
    let contentTypeValid: Bool
    let jsonShapeValid: Bool
    let subPresent: Bool
    let subNonBlank: Bool
    let subWithin512: Bool
    let emailPresent: Bool
    let emailVerifiedPresent: Bool
    let responseWithinBound: Bool
    let redirectOccurred: Bool

    var compatible: Bool {
        httpStatusClass == "2xx" &&
        issuerLineageMatch &&
        contentTypeValid &&
        jsonShapeValid &&
        subPresent &&
        subNonBlank &&
        subWithin512 &&
        responseWithinBound &&
        !redirectOccurred
    }

    /// Only fixed field names and booleans/status class are emitted. No
    /// endpoint, token, claim, subject, header, or response value is included.
    var traceDetail: String {
        let status = httpStatusClass ?? "none"
        return [
            "httpStatusClass=\(status)",
            "issuerLineageMatch=\(issuerLineageMatch)",
            "contentTypeValid=\(contentTypeValid)",
            "jsonShapeValid=\(jsonShapeValid)",
            "subPresent=\(subPresent)",
            "subNonBlank=\(subNonBlank)",
            "subWithin512=\(subWithin512)",
            "emailPresent=\(emailPresent)",
            "emailVerifiedPresent=\(emailVerifiedPresent)",
            "responseWithinBound=\(responseWithinBound)",
            "redirectOccurred=\(redirectOccurred)",
            "compatible=\(compatible)",
        ].joined(separator: " ")
    }
}

enum OidcUserInfoProbeFailureClass: String, Equatable, Sendable {
    case discoveryFailed = "DISCOVERY_FAILED"
    case discoveryIssuerMismatch = "DISCOVERY_ISSUER_MISMATCH"
    case userInfoEndpointInvalid = "USERINFO_ENDPOINT_INVALID"
    case networkFailure = "NETWORK_FAILURE"
    case timeout = "TIMEOUT"
    case httpUnauthorized = "HTTP_UNAUTHORIZED"
    case httpForbidden = "HTTP_FORBIDDEN"
    case httpOther = "HTTP_OTHER"
    case malformedResponse = "MALFORMED_RESPONSE"
    case subjectInvalid = "SUBJECT_INVALID"
}

enum OidcUserInfoCompatibilityProbeOutcome: Equatable, Sendable {
    case completed(OidcUserInfoCompatibilityDiagnostic)
    case failed(OidcUserInfoProbeFailureClass)
}

struct OidcUserInfoProbeHTTPResponse: Sendable {
    let statusCode: Int
    let headers: [String: String]
    let finalURL: URL
    let data: Data
    let redirectOccurred: Bool
}

/// The transport is injectable only for deterministic tests. Production uses
/// `URLSession` with a private ephemeral, no-redirect session and hard bounds.
typealias OidcUserInfoProbeRequester = @Sendable (URLRequest) async throws -> OidcUserInfoProbeHTTPResponse

protocol OidcUserInfoCompatibilityProbing: Sendable {
    func probe(
        provider: OAuthProviderMetadata,
        accessToken: String,
    ) async -> OidcUserInfoCompatibilityProbeOutcome
}

final class OidcUserInfoCompatibilityProbe: OidcUserInfoCompatibilityProbing, @unchecked Sendable {
    private static let maximumURLLength = 2_048
    private static let maximumResponseBytes = 64 * 1_024
    private static let timeout: TimeInterval = 2

    private let requester: OidcUserInfoProbeRequester

    init(requester: @escaping OidcUserInfoProbeRequester = OidcUserInfoCompatibilityProbe.defaultRequester) {
        self.requester = requester
    }

    func probe(
        provider: OAuthProviderMetadata,
        accessToken: String,
    ) async -> OidcUserInfoCompatibilityProbeOutcome {
        guard !accessToken.isEmpty else { return .failed(.networkFailure) }
        guard let issuer = Self.validatedHTTPSURL(provider.authorizationIssuer) else {
            return .failed(.discoveryFailed)
        }
        guard Self.isTrustedCloudflareGenericOIDCIssuer(issuer, clientId: provider.clientId) else {
            return .failed(.userInfoEndpointInvalid)
        }
        guard let discoveryURL = Self.discoveryURL(for: issuer) else {
            return .failed(.discoveryFailed)
        }

        let discoveryRequest = Self.makeRequest(url: discoveryURL)
        let discoveryResponse: OidcUserInfoProbeHTTPResponse
        do {
            discoveryResponse = try await requestWithTimeout(discoveryRequest)
        } catch is CancellationError {
            return .failed(.timeout)
        } catch let error as OidcUserInfoProbeTransportError {
            return .failed(error.failureClass)
        } catch {
            return .failed(.networkFailure)
        }

        guard !discoveryResponse.redirectOccurred,
              discoveryResponse.finalURL == discoveryURL else {
            return .failed(.discoveryFailed)
        }
        guard discoveryResponse.statusCode == 200 else {
            return .failed(Self.failureClass(for: discoveryResponse.statusCode))
        }
        guard Self.isJSONContentType(discoveryResponse.headers),
              discoveryResponse.data.count <= Self.maximumResponseBytes,
              let discovery = try? JSONDecoder().decode(DiscoveryDocument.self, from: discoveryResponse.data) else {
            return .failed(.malformedResponse)
        }

        guard let discoveredIssuer = Self.validatedHTTPSURL(discovery.issuer),
              Self.canonicalURLString(discoveredIssuer) == Self.canonicalURLString(issuer) else {
            return .failed(.discoveryIssuerMismatch)
        }
        guard let userInfoEndpoint = Self.validatedUserInfoEndpoint(
            discovery.userInfoEndpoint,
            issuer: issuer,
            clientId: provider.clientId,
        ) else {
            return .failed(.userInfoEndpointInvalid)
        }

        var userInfoRequest = Self.makeRequest(url: userInfoEndpoint)
        userInfoRequest.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        let response: OidcUserInfoProbeHTTPResponse
        do {
            response = try await requestWithTimeout(userInfoRequest)
        } catch is CancellationError {
            return .failed(.timeout)
        } catch let error as OidcUserInfoProbeTransportError {
            return .failed(error.failureClass)
        } catch {
            return .failed(.networkFailure)
        }

        guard !response.redirectOccurred, response.finalURL == userInfoEndpoint else {
            return .failed(.userInfoEndpointInvalid)
        }
        guard response.statusCode == 200 else {
            return .failed(Self.failureClass(for: response.statusCode))
        }
        guard response.data.count <= Self.maximumResponseBytes else {
            return .failed(.malformedResponse)
        }
        guard Self.isJSONContentType(response.headers) else {
            return .failed(.malformedResponse)
        }
        guard let object = try? JSONSerialization.jsonObject(with: response.data),
              let body = object as? [String: Any] else {
            return .failed(.malformedResponse)
        }
        if let responseIssuer = body["iss"] as? String {
            guard let validatedResponseIssuer = Self.validatedHTTPSURL(responseIssuer),
                  Self.canonicalURLString(validatedResponseIssuer) == Self.canonicalURLString(issuer) else {
                return .failed(.discoveryIssuerMismatch)
            }
        } else if body["iss"] != nil {
            return .failed(.malformedResponse)
        }
        guard let sub = body["sub"] as? String else {
            return .failed(.subjectInvalid)
        }
        let subNonBlank = !sub.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let subWithin512 = sub.utf8.count <= 512
        guard subNonBlank, subWithin512 else {
            return .failed(.subjectInvalid)
        }

        let diagnostic = OidcUserInfoCompatibilityDiagnostic(
            httpStatusClass: Self.statusClass(response.statusCode),
            issuerLineageMatch: true,
            contentTypeValid: true,
            jsonShapeValid: true,
            subPresent: true,
            subNonBlank: subNonBlank,
            subWithin512: subWithin512,
            emailPresent: body["email"] != nil,
            emailVerifiedPresent: body["email_verified"] != nil,
            responseWithinBound: true,
            redirectOccurred: false,
        )
        return .completed(diagnostic)
    }

    private struct DiscoveryDocument: Decodable {
        let issuer: String
        let userInfoEndpoint: String

        enum CodingKeys: String, CodingKey {
            case issuer
            case userInfoEndpoint = "userinfo_endpoint"
        }
    }

    private enum OidcUserInfoProbeTransportError: Error {
        case timeout
        case oversizedResponse
        case network

        var failureClass: OidcUserInfoProbeFailureClass {
            switch self {
            case .timeout: return .timeout
            case .oversizedResponse: return .malformedResponse
            case .network: return .networkFailure
            }
        }
    }

    private static func defaultRequester(_ request: URLRequest) async throws -> OidcUserInfoProbeHTTPResponse {
        guard request.url != nil else { throw OidcUserInfoProbeTransportError.network }
        let delegate = NoRedirectDelegate()
        let configuration = URLSessionConfiguration.ephemeral
        configuration.waitsForConnectivity = false
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.timeoutIntervalForRequest = timeout
        configuration.timeoutIntervalForResource = timeout
        let session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
        defer { session.invalidateAndCancel() }

        do {
            let (bytes, response) = try await session.bytes(for: request)
            guard let http = response as? HTTPURLResponse,
                  let finalURL = response.url,
                  !delegate.redirectOccurred else {
                if delegate.redirectOccurred {
                    return OidcUserInfoProbeHTTPResponse(
                        statusCode: 0,
                        headers: [:],
                        finalURL: request.url!,
                        data: Data(),
                        redirectOccurred: true,
                    )
                }
                throw OidcUserInfoProbeTransportError.network
            }
            if let contentLength = http.value(forHTTPHeaderField: "Content-Length"),
               let length = Int(contentLength),
               length > maximumResponseBytes {
                throw OidcUserInfoProbeTransportError.oversizedResponse
            }
            var data = Data()
            data.reserveCapacity(min(maximumResponseBytes, 8 * 1_024))
            for try await byte in bytes {
                data.append(byte)
                if data.count > maximumResponseBytes {
                    throw OidcUserInfoProbeTransportError.oversizedResponse
                }
            }
            return OidcUserInfoProbeHTTPResponse(
                statusCode: http.statusCode,
                headers: Self.headers(from: http),
                finalURL: finalURL,
                data: data,
                redirectOccurred: false,
            )
        } catch let error as OidcUserInfoProbeTransportError {
            throw error
        } catch is CancellationError {
            throw OidcUserInfoProbeTransportError.timeout
        } catch {
            if delegate.redirectOccurred {
                return OidcUserInfoProbeHTTPResponse(
                    statusCode: 0,
                    headers: [:],
                    finalURL: request.url!,
                    data: Data(),
                    redirectOccurred: true,
                )
            }
            throw OidcUserInfoProbeTransportError.network
        }
    }

    private static func makeRequest(url: URL) -> URLRequest {
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.timeoutInterval = timeout
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.httpShouldHandleCookies = false
        request.httpShouldUsePipelining = false
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        return request
    }

    private func requestWithTimeout(_ request: URLRequest) async throws -> OidcUserInfoProbeHTTPResponse {
        try await withThrowingTaskGroup(of: OidcUserInfoProbeHTTPResponse.self) { group in
            group.addTask { [requester] in
                try await requester(request)
            }
            group.addTask {
                try await Task.sleep(nanoseconds: 2_000_000_000)
                throw OidcUserInfoProbeTransportError.timeout
            }
            defer { group.cancelAll() }
            return try await group.next()!
        }
    }

    private static func validatedHTTPSURL(_ raw: String) -> URL? {
        let value = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty, value.utf8.count <= maximumURLLength,
              let url = URL(string: value),
              let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              components.scheme?.lowercased() == "https",
              let host = components.host, !host.isEmpty,
              components.user == nil,
              components.password == nil,
              components.query == nil,
              components.fragment == nil else {
            return nil
        }
        return url
    }

    private static func discoveryURL(for issuer: URL) -> URL? {
        var components = URLComponents(url: issuer, resolvingAgainstBaseURL: false)
        let path = components?.path ?? ""
        let basePath = path == "/" ? "" : path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        components?.path = "/" + ([basePath, ".well-known", "openid-configuration"].filter { !$0.isEmpty }.joined(separator: "/"))
        guard let url = components?.url, url.absoluteString.utf8.count <= maximumURLLength else { return nil }
        return url
    }

    private static func isTrustedCloudflareGenericOIDCIssuer(_ issuer: URL, clientId: String) -> Bool {
        let normalizedClientId = clientId.trimmingCharacters(in: .whitespacesAndNewlines)
        let components = issuer.path.split(separator: "/").map(String.init)
        guard let host = issuer.host?.lowercased(),
              host.hasSuffix(".cloudflareaccess.com"),
              !normalizedClientId.isEmpty,
              normalizedClientId.utf8.count <= 512,
              components.count == 5 else {
            return false
        }
        // The generic OIDC issuer is app-specific and ends in the exact client
        // id. This prevents treating a team-root Access issuer as a UserInfo
        // trust anchor for a different application.
        return components.count >= 5 &&
            components[0] == "cdn-cgi" &&
            components[1] == "access" &&
            components[2] == "sso" &&
            components[3] == "oidc" &&
            components.last == normalizedClientId
    }

    private static func validatedUserInfoEndpoint(_ raw: String, issuer: URL, clientId: String) -> URL? {
        let issuerPath = issuer.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let requiredPath = issuerPath.isEmpty ? "/userinfo" : "/\(issuerPath)/userinfo"
        guard let endpoint = validatedHTTPSURL(raw),
              endpoint.host?.lowercased() == issuer.host?.lowercased(),
              endpoint.port == issuer.port,
              endpoint.path == requiredPath,
              clientId.utf8.count <= 512 else {
            return nil
        }
        return endpoint
    }

    private static func canonicalURLString(_ url: URL) -> String {
        var components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        let path = components?.path ?? ""
        if path != "/" {
            components?.path = path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        }
        return components?.url?.absoluteString ?? url.absoluteString
    }

    private static func isJSONContentType(_ headers: [String: String]) -> Bool {
        guard let contentType = headers.first(where: { $0.key.caseInsensitiveCompare("Content-Type") == .orderedSame })?.value else { return false }
        let mediaType = contentType.split(separator: ";", maxSplits: 1).first?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
        return mediaType == "application/json"
    }

    private static func headers(from response: HTTPURLResponse) -> [String: String] {
        response.allHeaderFields.reduce(into: [String: String]()) { result, pair in
            guard let key = pair.key as? String else { return }
            result[key] = String(describing: pair.value)
        }
    }

    private static func statusClass(_ statusCode: Int) -> String {
        "\(statusCode / 100)xx"
    }

    private static func failureClass(for statusCode: Int) -> OidcUserInfoProbeFailureClass {
        switch statusCode {
        case 401: return .httpUnauthorized
        case 403: return .httpForbidden
        default: return .httpOther
        }
    }

    private final class NoRedirectDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
        private let lock = NSLock()
        private var didRedirect = false

        var redirectOccurred: Bool {
            lock.lock()
            defer { lock.unlock() }
            return didRedirect
        }

        func urlSession(
            _ session: URLSession,
            task: URLSessionTask,
            willPerformHTTPRedirection response: HTTPURLResponse,
            newRequest request: URLRequest,
            completionHandler: @escaping (URLRequest?) -> Void,
        ) {
            lock.lock()
            didRedirect = true
            lock.unlock()
            completionHandler(nil)
        }
    }
}
