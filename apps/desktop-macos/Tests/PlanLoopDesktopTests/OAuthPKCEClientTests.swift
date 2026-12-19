import Foundation
import Testing
import AppKit
import AuthenticationServices
@testable import PlanLoopDesktop

@MainActor
@Suite
struct OAuthPKCEClientTests {
    @Test
    func rfc7636S256Challenge() {
        let pair = PKCEPair(verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
        #expect(pair.challenge == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
    }

    @Test
    func authorizationRequestUsesS256AndNoClientSecret() {
        let config = OAuthConfiguration(
            authorizationEndpoint: URL(string: "https://idp.example/authorize")!,
            tokenEndpoint: URL(string: "https://idp.example/token")!,
            clientId: "planloop-desktop",
            audience: "https://api.planloop.example",
            redirectURI: "com.planloop.desktop://oauth/callback",
            scopes: ["openid", "profile"],
        )
        let request = OAuthPKCEClient(configuration: config).authorizationRequest(
            state: "state-1",
            pkce: PKCEPair(verifier: "verifier-1"),
        )
        let query = URLComponents(url: request.url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        #expect(query.first(where: { $0.name == "code_challenge_method" })?.value == "S256")
        #expect(query.first(where: { $0.name == "audience" })?.value == "https://api.planloop.example")
        #expect(query.first(where: { $0.name == "client_secret" }) == nil)
    }

    @Test
    func desktopAuthorizationRequestsExplicitBoundOfflineAccess() {
        let config = OAuthConfiguration(
            authorizationEndpoint: URL(string: "https://cloud.example/v1/auth/human/authorize")!,
            tokenEndpoint: URL(string: "https://cloud.example/v1/auth/human/token")!,
            revocationEndpoint: URL(string: "https://cloud.example/v1/auth/human/revoke")!,
            clientId: "planloop-desktop",
            audience: "planloop-desktop",
            redirectURI: "com.planloop.desktop://oauth/callback",
            scopes: ["openid", "offline_access"],
        )
        let request = OAuthPKCEClient(configuration: config).authorizationRequest(
            state: "state-1", pkce: PKCEPair(verifier: "verifier-1"),
        )
        let query = URLComponents(url: request.url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        #expect(query.first(where: { $0.name == "scope" })?.value == "openid offline_access")
        #expect(config.requiresRefreshTokenRotation)
        #expect(config.revocationEndpoint?.absoluteString == "https://cloud.example/v1/auth/human/revoke")
    }

    @Test
    func pendingRefreshRequestIdSurvivesCredentialCodableRoundTrip() throws {
        let id = UUID().uuidString.lowercased()
        let tokens = OAuthTokens(
            accessToken: "access-fixture",
            tokenType: "Bearer",
            expiresIn: 900,
            refreshToken: "refresh-fixture",
            pendingRefreshRequestId: id,
        )

        let decoded = try JSONDecoder().decode(OAuthTokens.self, from: JSONEncoder().encode(tokens))

        #expect(decoded.pendingRefreshRequestId == id)
        #expect(decoded.refreshToken == tokens.refreshToken)
    }

    @Test
    func authorizeUsesRealAnchorAndStartsExactlyOnce() async throws {
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 320, height: 200),
            styleMask: [.titled],
            backing: .buffered,
            defer: true,
        )
        var traces: [OAuthPKCETraceEvent] = []
        var mockSession: MockOAuthAuthenticationSession?
        let client = OAuthPKCEClient(
            configuration: makeConfiguration(),
            authenticationSessionFactory: { _, _, completion in
                let session = MockOAuthAuthenticationSession(
                    completion: completion,
                    callbackURL: URL(string: "com.planloop.desktop://oauth/callback?code=code-1&state=state-1"),
                )
                mockSession = session
                return session
            },
            presentationAnchorProvider: { window },
        )
        client.setTraceHandler { traces.append($0) }

        let authorization = try await client.authorize(state: "state-1")
        await Task.yield()

        #expect(authorization.code == "code-1")
        #expect(mockSession?.startCount == 1)
        #expect(mockSession?.presentationContextProvider != nil)
        #expect(traces.map(\.stage).contains("oauth.authorize.enter"))
        #expect(traces.map(\.stage).contains("oauth.presentationAnchor.resolved"))
        #expect(traces.map(\.stage).contains("oauth.authenticationSession.created"))
        #expect(traces.map(\.stage).contains("oauth.authenticationSession.start.called"))
        #expect(traces.map(\.stage).contains("oauth.authenticationSession.start.returned_true"))
        #expect(traces.map(\.stage).contains("oauth.callback.received"))
    }

    @Test
    func missingRealAnchorFailsClosedWithoutCreatingSession() async {
        var factoryCallCount = 0
        let client = OAuthPKCEClient(
            configuration: makeConfiguration(),
            authenticationSessionFactory: { _, _, completion in
                factoryCallCount += 1
                return MockOAuthAuthenticationSession(completion: completion)
            },
            presentationAnchorProvider: { nil },
        )

        do {
            _ = try await client.authorize(state: "state-1")
            Issue.record("authorize unexpectedly succeeded without a real presentation anchor")
        } catch {
            #expect(error.localizedDescription == OAuthPKCEError.presentationUnavailable.localizedDescription)
        }
        #expect(factoryCallCount == 0)
    }

    @Test
    func startFalseFailsClosedAndIsTraced() async {
        var traces: [OAuthPKCETraceEvent] = []
        var mockSession: MockOAuthAuthenticationSession?
        let client = OAuthPKCEClient(
            configuration: makeConfiguration(),
            authenticationSessionFactory: { _, _, completion in
                let session = MockOAuthAuthenticationSession(completion: completion, startResult: false)
                mockSession = session
                return session
            },
            presentationAnchorProvider: { NSWindow() },
        )
        client.setTraceHandler { traces.append($0) }

        do {
            _ = try await client.authorize(state: "state-1")
            Issue.record("authorize unexpectedly succeeded when start returned false")
        } catch {
            #expect(error.localizedDescription == OAuthPKCEError.presentationUnavailable.localizedDescription)
        }
        #expect(mockSession?.startCount == 1)
        #expect(traces.map(\.stage).contains("oauth.authenticationSession.start.returned_false"))
    }

    @Test
    func backgroundAuthenticationErrorReachesCaller() async {
        let client = OAuthPKCEClient(
            configuration: makeConfiguration(),
            authenticationSessionFactory: { _, _, completion in
                MockOAuthAuthenticationSession(
                    completion: completion,
                    callbackError: OAuthPKCEError.authorizationCancelled,
                )
            },
            presentationAnchorProvider: { NSWindow() },
        )
        var stages: [String] = []
        client.setTraceHandler { stages.append($0.stage) }

        do {
            _ = try await client.authorize(state: "state-1")
            Issue.record("The authentication cancellation was not returned to the caller")
        } catch {
            #expect(error.localizedDescription == OAuthPKCEError.authorizationCancelled.localizedDescription)
        }
        #expect(stages.contains("oauth.callback.failed"))
    }

    @Test
    func callbackStateMismatchFailsClosed() async {
        let client = OAuthPKCEClient(
            configuration: makeConfiguration(),
            authenticationSessionFactory: { _, _, completion in
                MockOAuthAuthenticationSession(
                    completion: completion,
                    callbackURL: URL(string: "com.planloop.desktop://oauth/callback?code=code-1&state=wrong-state"),
                )
            },
            presentationAnchorProvider: { NSWindow() },
        )

        do {
            _ = try await client.authorize(state: "state-1")
            Issue.record("authorize unexpectedly accepted a mismatched callback state")
        } catch {
            #expect(error.localizedDescription == OAuthPKCEError.invalidCallback.localizedDescription)
        }
    }

    @Test
    func callbackAuthorityComponentsFailClosed() async {
        let invalidCallbacks = [
            "attacker.app://oauth/callback?code=code-1&state=state-1",
            "com.planloop.desktop://attacker/callback?code=code-1&state=state-1",
            "com.planloop.desktop://oauth/other?code=code-1&state=state-1",
            "com.planloop.desktop://user@oauth/callback?code=code-1&state=state-1",
            "com.planloop.desktop://oauth:443/callback?code=code-1&state=state-1",
            "com.planloop.desktop://oauth/callback?code=code-1&state=state-1#fragment",
            "com.planloop.desktop://oauth/callback?state=state-1",
            "com.planloop.desktop://oauth/callback?code=code-1",
            "com.planloop.desktop://oauth/callback?code=&state=state-1",
            "com.planloop.desktop://oauth/callback?code=code-1&code=code-2&state=state-1",
            "com.planloop.desktop://oauth/callback?code=code-1&state=state-1&state=state-1",
        ]

        for callback in invalidCallbacks {
            let client = OAuthPKCEClient(
                configuration: makeConfiguration(),
                authenticationSessionFactory: { _, _, completion in
                    MockOAuthAuthenticationSession(
                        completion: completion,
                        callbackURL: URL(string: callback),
                    )
                },
                presentationAnchorProvider: { NSWindow() },
            )

            do {
                _ = try await client.authorize(state: "state-1")
                Issue.record("authorize unexpectedly accepted invalid callback: \(callback)")
            } catch {
                #expect(error.localizedDescription == OAuthPKCEError.invalidCallback.localizedDescription)
            }
        }
    }

    @Test
    func cancellationCancelsAndRetainsSessionUntilCancelled() async {
        var mockSession: MockOAuthAuthenticationSession?
        let client = OAuthPKCEClient(
            configuration: makeConfiguration(),
            authenticationSessionFactory: { _, _, completion in
                let session = MockOAuthAuthenticationSession(completion: completion)
                mockSession = session
                return session
            },
            presentationAnchorProvider: { NSWindow() },
        )

        let task = Task { try await client.authorize(state: "state-1") }
        await Task.yield()
        task.cancel()

        do {
            _ = try await task.value
            Issue.record("cancelled authorize unexpectedly succeeded")
        } catch {
            #expect(mockSession?.cancelCount == 1)
        }
    }

    @Test
    func traceDoesNotContainAuthorizationSecrets() async throws {
        var traces: [OAuthPKCETraceEvent] = []
        let client = OAuthPKCEClient(
            configuration: makeConfiguration(),
            authenticationSessionFactory: { _, _, completion in
                MockOAuthAuthenticationSession(
                    completion: completion,
                    callbackURL: URL(string: "com.planloop.desktop://oauth/callback?code=code-1&state=state-1"),
                )
            },
            presentationAnchorProvider: { NSWindow() },
        )
        client.setTraceHandler { traces.append($0) }

        _ = try await client.authorize(state: "state-1")
        await Task.yield()

        let details = traces.map(\.detail).joined(separator: "|")
        #expect(!details.contains("state-1"))
        #expect(!details.contains("code-1"))
        #expect(!details.contains("verifier"))
        #expect(!details.contains("token"))
    }

    @Test
    func desktopRefreshSendsPersistedIdempotencyKeyAsHeader() async throws {
        let sessionConfiguration = URLSessionConfiguration.ephemeral
        sessionConfiguration.protocolClasses = [RefreshIdempotencyURLProtocol.self]
        let session = URLSession(configuration: sessionConfiguration)
        defer { session.invalidateAndCancel() }
        let idempotencyKey = UUID().uuidString.lowercased()
        let client = OAuthPKCEClient(configuration: makeConfiguration(), session: session)

        let tokens = try await client.refreshAccessToken("refresh-fixture", idempotencyKey: idempotencyKey)

        let request = try #require(RefreshIdempotencyURLProtocol.capturedRequest)
        #expect(request.value(forHTTPHeaderField: "Idempotency-Key") == idempotencyKey)
        let requestBody = request.httpBody.flatMap { String(data: $0, encoding: .utf8) } ?? ""
        #expect(!requestBody.contains(idempotencyKey))
        #expect(tokens.refreshToken == "rotated-refresh-fixture")
    }

    private func makeConfiguration() -> OAuthConfiguration {
        OAuthConfiguration(
            authorizationEndpoint: URL(string: "https://idp.example/authorize")!,
            tokenEndpoint: URL(string: "https://idp.example/token")!,
            clientId: "planloop-desktop",
            audience: "https://api.planloop.example",
            redirectURI: "com.planloop.desktop://oauth/callback",
            scopes: ["openid", "profile"],
        )
    }
}

private final class RefreshIdempotencyURLProtocol: URLProtocol {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var storedRequest: URLRequest?

    static var capturedRequest: URLRequest? {
        lock.lock()
        defer { lock.unlock() }
        return storedRequest
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.lock.lock()
        Self.storedRequest = request
        Self.lock.unlock()
        let responseBody = Data(#"{"access_token":"access-fixture","token_type":"Bearer","expires_in":900,"refresh_token":"rotated-refresh-fixture"}"#.utf8)
        let response = HTTPURLResponse(
            url: request.url!, statusCode: 200, httpVersion: nil,
            headerFields: ["Content-Type": "application/json"],
        )!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: responseBody)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

@MainActor
private final class MockOAuthAuthenticationSession: OAuthAuthenticationSession {
    var presentationContextProvider: ASWebAuthenticationPresentationContextProviding?
    let completion: OAuthAuthenticationCompletion
    let callbackURL: URL?
    let callbackError: OAuthPKCEError?
    let startResult: Bool
    private(set) var startCount = 0
    private(set) var cancelCount = 0

    init(
        completion: @escaping OAuthAuthenticationCompletion,
        callbackURL: URL? = nil,
        callbackError: OAuthPKCEError? = nil,
        startResult: Bool = true,
    ) {
        self.completion = completion
        self.callbackURL = callbackURL
        self.callbackError = callbackError
        self.startResult = startResult
    }

    func start() -> Bool {
        startCount += 1
        if startResult && (callbackURL != nil || callbackError != nil) {
            DispatchQueue.global().async { [completion, callbackURL, callbackError] in
                completion(callbackURL, callbackError)
            }
        }
        return startResult
    }

    func cancel() {
        cancelCount += 1
        completion(nil, OAuthPKCEError.authorizationCancelled)
    }
}
