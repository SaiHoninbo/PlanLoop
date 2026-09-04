import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite(.serialized)
struct OidcUserInfoCompatibilityProbeTests {
    @Test
    func trustedDiscoveryAndUserInfoProduceOnlyCompatibleSanitizedResult() async throws {
        let provider = Self.provider()
        let recorder = ProbeRequestRecorder()
        let token = "in-memory-only-token"
        let probe = OidcUserInfoCompatibilityProbe { request in
            recorder.append(request)
            guard let url = request.url else { throw TestProbeError.unexpectedRequest }
            if url.path.contains(".well-known") {
                return Self.response(
                    request: request,
                    statusCode: 200,
                    body: #"{"issuer":"https://team.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client","userinfo_endpoint":"https://team.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client/userinfo"}"#,
                )
            }
            #expect(request.httpMethod == "GET")
            #expect(request.value(forHTTPHeaderField: "Accept") == "application/json")
            #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer \(token)")
            return Self.response(
                request: request,
                statusCode: 200,
                body: #"{"sub":"user-123","email":"user@example.com","email_verified":true}"#,
            )
        }

        let outcome = await probe.probe(provider: provider, accessToken: token)

        guard case .completed(let diagnostic) = outcome else {
            Issue.record("Expected a completed diagnostic")
            return
        }
        #expect(diagnostic.compatible)
        #expect(diagnostic.httpStatusClass == "2xx")
        #expect(diagnostic.issuerLineageMatch)
        #expect(diagnostic.contentTypeValid)
        #expect(diagnostic.jsonShapeValid)
        #expect(diagnostic.subPresent)
        #expect(diagnostic.subNonBlank)
        #expect(diagnostic.subWithin512)
        #expect(diagnostic.emailPresent)
        #expect(diagnostic.emailVerifiedPresent)
        #expect(diagnostic.responseWithinBound)
        #expect(!diagnostic.redirectOccurred)
        #expect(recorder.requests.count == 2)
        #expect(recorder.requests[0].value(forHTTPHeaderField: "Authorization") == nil)
        #expect(!diagnostic.traceDetail.contains(token))
        #expect(!diagnostic.traceDetail.contains("user-123"))
        #expect(!diagnostic.traceDetail.contains("user@example.com"))
    }

    @Test
    func discoveryIssuerMismatchFailsBeforeUserInfoRequest() async throws {
        let recorder = ProbeRequestRecorder()
        let probe = OidcUserInfoCompatibilityProbe { request in
            recorder.append(request)
            return Self.response(
                request: request,
                statusCode: 200,
                body: #"{"issuer":"https://other.example","userinfo_endpoint":"https://team.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client/userinfo"}"#,
            )
        }

        let outcome = await probe.probe(provider: Self.provider(), accessToken: "token")

        #expect(outcome == .failed(.discoveryIssuerMismatch))
        #expect(recorder.requests.count == 1)
    }

    @Test(arguments: [401, 403, 500])
    func userInfoHTTPFailuresAreSanitizedAndNonAuthorizing(_ statusCode: Int) async throws {
        let probe = OidcUserInfoCompatibilityProbe { request in
            if request.url?.path.contains(".well-known") == true {
                return Self.response(
                    request: request,
                    statusCode: 200,
                    body: #"{"issuer":"https://team.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client","userinfo_endpoint":"https://team.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client/userinfo"}"#,
                )
            }
            return Self.response(request: request, statusCode: statusCode, body: "{}")
        }

        let outcome = await probe.probe(provider: Self.provider(), accessToken: "token")

        let expected: OidcUserInfoProbeFailureClass = switch statusCode {
        case 401: .httpUnauthorized
        case 403: .httpForbidden
        default: .httpOther
        }
        #expect(outcome == .failed(expected))
    }

    @Test
    func timeoutMalformedSubjectAndRedirectFailClosed() async throws {
        let timeoutProbe = OidcUserInfoCompatibilityProbe { _ in throw CancellationError() }
        #expect(await timeoutProbe.probe(provider: Self.provider(), accessToken: "token") == .failed(.timeout))

        let malformedProbe = Self.probeWithUserInfoBody("not-json")
        #expect(await malformedProbe.probe(provider: Self.provider(), accessToken: "token") == .failed(.malformedResponse))

        let blankSubjectProbe = Self.probeWithUserInfoBody(#"{"sub":"   "}"#)
        #expect(await blankSubjectProbe.probe(provider: Self.provider(), accessToken: "token") == .failed(.subjectInvalid))

        let overlongSubjectBody = "{\"sub\":\"" + String(repeating: "x", count: 513) + "\"}"
        let overlongSubjectProbe = Self.probeWithUserInfoBody(overlongSubjectBody)
        #expect(await overlongSubjectProbe.probe(provider: Self.provider(), accessToken: "token") == .failed(.subjectInvalid))

        let oversizedProbe = Self.probeWithUserInfoBody(String(repeating: "x", count: 65 * 1_024))
        #expect(await oversizedProbe.probe(provider: Self.provider(), accessToken: "token") == .failed(.malformedResponse))

        let redirectProbe = OidcUserInfoCompatibilityProbe { request in
            if request.url?.path.contains(".well-known") == true {
                return Self.response(
                    request: request,
                    statusCode: 200,
                    body: #"{"issuer":"https://team.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client","userinfo_endpoint":"https://team.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client/userinfo"}"#,
                )
            }
            return OidcUserInfoProbeHTTPResponse(
                statusCode: 302,
                headers: ["Content-Type": "application/json"],
                finalURL: URL(string: "https://other.example/userinfo")!,
                data: Data(),
                redirectOccurred: true,
            )
        }
        #expect(await redirectProbe.probe(provider: Self.provider(), accessToken: "token") == .failed(.userInfoEndpointInvalid))
    }

    @Test
    func invalidIssuerAndUntrustedEndpointNeverSendBearer() async throws {
        let invalidIssuer = OAuthProviderMetadata(
            providerBindingId: "provider-binding-01",
            authorizationIssuer: "http://idp.example",
            canonicalAudience: "https://api.planloop.example",
            authorizationEndpoint: URL(string: "https://team.cloudflareaccess.com/authorize")!,
            tokenEndpoint: URL(string: "https://team.cloudflareaccess.com/token")!,
            clientId: "client",
            scopes: ["openid"],
            pkceMethod: "S256",
            redirectUri: "com.planloop.desktop://oauth/callback",
        )
        #expect(await OidcUserInfoCompatibilityProbe().probe(provider: invalidIssuer, accessToken: "secret") == .failed(.discoveryFailed))

        let endpointProbe = OidcUserInfoCompatibilityProbe { request in
            Self.response(
                request: request,
                statusCode: 200,
                body: #"{"issuer":"https://team.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client","userinfo_endpoint":"https://attacker.example/userinfo"}"#,
            )
        }
        #expect(await endpointProbe.probe(provider: Self.provider(), accessToken: "secret") == .failed(.userInfoEndpointInvalid))
    }

    @Test
    func responseIssuerAndContentTypeMustRemainTrusted() async throws {
        let wrongIssuerProbe = Self.probeWithUserInfoBody(#"{"iss":"https://other.example","sub":"user-123"}"#)
        #expect(await wrongIssuerProbe.probe(provider: Self.provider(), accessToken: "secret") == .failed(.discoveryIssuerMismatch))

        let wrongContentTypeProbe = OidcUserInfoCompatibilityProbe { request in
            if request.url?.path.contains(".well-known") == true {
                return Self.response(
                    request: request,
                    statusCode: 200,
                    body: #"{"issuer":"https://team.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client","userinfo_endpoint":"https://team.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client/userinfo"}"#,
                )
            }
            return OidcUserInfoProbeHTTPResponse(
                statusCode: 200,
                headers: ["Content-Type": "application/jwt"],
                finalURL: request.url!,
                data: Data(#"{"sub":"user-123"}"#.utf8),
                redirectOccurred: false,
            )
        }
        #expect(await wrongContentTypeProbe.probe(provider: Self.provider(), accessToken: "secret") == .failed(.malformedResponse))
    }

    @Test
    func userInfoEndpointMustBeExactAppPath() async throws {
        let nestedEndpointProbe = OidcUserInfoCompatibilityProbe { request in
            #expect(request.url?.path.contains(".well-known") == true)
            return Self.response(
                request: request,
                statusCode: 200,
                body: #"{"issuer":"https://team.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client","userinfo_endpoint":"https://team.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client/nested/userinfo"}"#,
            )
        }

        #expect(await nestedEndpointProbe.probe(provider: Self.provider(), accessToken: "secret") == .failed(.userInfoEndpointInvalid))
    }

    private static func provider() -> OAuthProviderMetadata {
        OAuthProviderMetadata(
            providerBindingId: "provider-binding-01",
            authorizationIssuer: "https://team.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client",
            canonicalAudience: "https://api.planloop.example",
            authorizationEndpoint: URL(string: "https://team.cloudflareaccess.com/authorize")!,
            tokenEndpoint: URL(string: "https://team.cloudflareaccess.com/token")!,
            clientId: "client",
            scopes: ["openid"],
            pkceMethod: "S256",
            redirectUri: "com.planloop.desktop://oauth/callback",
        )
    }

    private static func response(request: URLRequest, statusCode: Int, body: String) -> OidcUserInfoProbeHTTPResponse {
        OidcUserInfoProbeHTTPResponse(
            statusCode: statusCode,
            headers: ["Content-Type": "application/json; charset=utf-8"],
            finalURL: request.url!,
            data: Data(body.utf8),
            redirectOccurred: false,
        )
    }

    private static func probeWithUserInfoBody(_ body: String) -> OidcUserInfoCompatibilityProbe {
        OidcUserInfoCompatibilityProbe { request in
            if request.url?.path.contains(".well-known") == true {
                return response(
                    request: request,
                    statusCode: 200,
                    body: #"{"issuer":"https://team.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client","userinfo_endpoint":"https://team.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client/userinfo"}"#,
                )
            }
            return response(request: request, statusCode: 200, body: body)
        }
    }
}

private enum TestProbeError: Error {
    case unexpectedRequest
}

private final class ProbeRequestRecorder: @unchecked Sendable {
    private let lock = NSLock()
    private var storedRequests: [URLRequest] = []

    func append(_ request: URLRequest) {
        lock.lock()
        storedRequests.append(request)
        lock.unlock()
    }

    var requests: [URLRequest] {
        lock.lock()
        defer { lock.unlock() }
        return storedRequests
    }
}
