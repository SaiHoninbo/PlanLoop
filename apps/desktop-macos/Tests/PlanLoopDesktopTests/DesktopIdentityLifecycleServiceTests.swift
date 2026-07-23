import Foundation
import Testing
@testable import PlanLoopDesktop

@MainActor
@Suite
struct DesktopIdentityLifecycleServiceTests {
    @Test
    func activeCloudResponseCreatesSessionBindsAuthorityAndStartsHeartbeat() async throws {
        let cloud = MockLifecycleCloud()
        let oauth = MockLifecycleOAuth()
        let tokenStore = MemoryOAuthTokenStore()
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in oauth },
            heartbeatIntervalNanoseconds: 1_000_000,
        )
        var authorities: [DesktopIdentityAuthority?] = []
        service.onAuthorityChanged = { authorities.append($0) }

        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .active && cloud.heartbeatCount > 0 }

        #expect(oauth.authorizeCount == 1)
        #expect(cloud.requestedMembershipId == Self.configuration().membershipId)
        #expect(cloud.requestedIdempotencyKey == "idempotency-1")
        #expect(cloud.createdSessionDeviceId == FixedLifecycleIdentity.device)
        #expect(service.snapshot.deviceId == FixedLifecycleIdentity.device)
        #expect(service.snapshot.sessionId == MockLifecycleCloud.session)
        #expect(authorities.compactMap { $0 }.last?.sessionId == MockLifecycleCloud.session)

        service.signOut()
        #expect(service.snapshot.state == .stopped)
        #expect((authorities.last ?? nil) == nil)
        #expect(tokenStore.value == nil)
    }

    @Test
    func heartbeatBindingFailureStopsAuthorityAndFailsClosed() async throws {
        let cloud = MockLifecycleCloud()
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: MemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            heartbeatIntervalNanoseconds: 1_000_000,
        )

        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .active }
        cloud.heartbeatError = CloudDeviceClientError.rejected(403)
        try await waitUntil { service.snapshot.state == .revoked }

        #expect(service.snapshot.deviceId.isEmpty)
        #expect(service.snapshot.sessionId.isEmpty)
        #expect(cloud.heartbeatCount > 0)
    }

    @Test
    func pendingEnrollmentQueriesStatusAndNeverStartsHeartbeat() async throws {
        let cloud = MockLifecycleCloud()
        cloud.requestStatus = "PENDING"
        cloud.deviceStatus = "PENDING"
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: MemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            heartbeatIntervalNanoseconds: 1_000_000,
        )

        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .awaitingApproval }
        try await Task.sleep(nanoseconds: 5_000_000)

        #expect(cloud.heartbeatCount == 0)
        #expect(cloud.statusRequestCount == 1)
        #expect(cloud.createdSessionDeviceId == nil)
        #expect(service.snapshot.sessionId.isEmpty)
    }

    private static func configuration() -> DesktopConfiguration {
        DesktopConfiguration(
            cloudBaseURL: "https://cloud.example",
            organizationSlug: "example-org",
            organizationId: "00000000-0000-0000-0000-000000000001",
            workspaceId: "00000000-0000-0000-0000-000000000002",
            membershipId: "00000000-0000-0000-0000-000000000003",
            projectRef: "project_ref-01",
        )
    }

    private func waitUntil(
        _ predicate: @escaping @MainActor () -> Bool,
    ) async throws {
        for _ in 0..<200 {
            if predicate() { return }
            try await Task.sleep(nanoseconds: 1_000_000)
        }
        Issue.record("Timed out waiting for lifecycle state")
    }
}

private final class MockLifecycleCloud: DesktopIdentityCloudAPI, @unchecked Sendable {
    static let device = FixedLifecycleIdentity.device
    static let session = "00000000-0000-0000-0000-000000000004"

    var requestedMembershipId = ""
    var requestedIdempotencyKey = ""
    var createdSessionDeviceId: String?
    var heartbeatCount = 0
    var heartbeatError: Error?
    var statusRequestCount = 0
    var requestStatus = "APPROVED"
    var deviceStatus = "ACTIVE"

    func discoverProvider(organizationSlug: String) async throws -> OAuthProviderMetadata {
        OAuthProviderMetadata(
            authorizationIssuer: "https://idp.example",
            authorizationEndpoint: URL(string: "https://idp.example/authorize")!,
            tokenEndpoint: URL(string: "https://idp.example/token")!,
            clientId: "desktop-client",
            scopes: ["openid", "profile"],
            pkceMethod: "S256",
            redirectUri: "planloop://oauth/callback",
        )
    }

    func requestEnrollmentChallenge(accessToken: String, deviceId: String, organizationId: String, workspaceId: String, membershipId: String) async throws -> EnrollmentChallengeResponse {
        requestedMembershipId = membershipId
        return EnrollmentChallengeResponse(
            challengeId: "00000000-0000-0000-0000-000000000005",
            deviceId: deviceId,
            organizationId: organizationId,
            workspaceId: workspaceId,
            nonce: "nonce-12345678",
            expiresAt: "2026-07-23T00:01:00.000Z",
        )
    }

    func enroll(accessToken: String, deviceId: String, organizationId: String, workspaceId: String, membershipId: String, idempotencyKey: String, challengeId: String, nonce: String, issuedAt: String) async throws -> EnrollmentResponse {
        requestedIdempotencyKey = idempotencyKey
        return EnrollmentResponse(requestId: "00000000-0000-0000-0000-000000000006", deviceId: deviceId, status: "PENDING")
    }

    func enrollmentStatus(accessToken: String, requestId: String) async throws -> EnrollmentStatusResponse {
        statusRequestCount += 1
        return EnrollmentStatusResponse(requestId: requestId, deviceId: Self.device, requestStatus: requestStatus, deviceStatus: deviceStatus)
    }

    func createControlSession(accessToken: String, deviceId: String, workspaceId: String, projectRef: String) async throws -> ControlSessionResponse {
        createdSessionDeviceId = deviceId
        return ControlSessionResponse(sessionId: Self.session, workspaceId: workspaceId, deviceId: deviceId, projectRef: projectRef, repositoryId: nil, activeGoalRef: nil, authorityRevision: 1, status: "ACTIVE")
    }

    func sendHeartbeat(deviceId: String, organizationId: String, issuedAt: String, nonce: String, status: String, runtimeVersion: String) async throws -> HeartbeatResponse {
        heartbeatCount += 1
        if let heartbeatError { throw heartbeatError }
        return HeartbeatResponse(deviceId: deviceId, receivedAt: Date().timeIntervalSince1970)
    }

    func closeControlSession(accessToken: String, sessionId: String) async throws {}
}

private final class MockLifecycleOAuth: DesktopOAuthAPI, @unchecked Sendable {
    var authorizeCount = 0

    func authorize(state: String) async throws -> (code: String, verifier: String) {
        authorizeCount += 1
        return ("code-1", "verifier-1")
    }

    func exchangeCode(_ code: String, verifier: String) async throws -> OAuthTokens {
        OAuthTokens(accessToken: "access-token", tokenType: "Bearer", expiresIn: 3600, refreshToken: "refresh-token")
    }

    func refreshAccessToken(_ refreshToken: String) async throws -> OAuthTokens {
        OAuthTokens(accessToken: "refreshed-access-token", tokenType: "Bearer", expiresIn: 3600, refreshToken: refreshToken)
    }
}

private final class MemoryOAuthTokenStore: DesktopOAuthTokenPersistence, @unchecked Sendable {
    var value: StoredOAuthTokens?

    func save(_ tokens: OAuthTokens, savedAt: Date) throws {
        value = StoredOAuthTokens(tokens: tokens, savedAt: savedAt)
    }

    func read() throws -> StoredOAuthTokens? { value }
    func delete() throws { value = nil }
}

private struct FixedLifecycleIdentity: DesktopDeviceIdentity {
    static let device = "00000000-0000-0000-0000-000000000007"

    func publicKeyPEM() throws -> String { "test-public-key" }
    func sign(_ data: Data) throws -> String { "signature" }
    func deviceId() throws -> String { Self.device }
    func enrollmentIdempotencyKey(membershipId: String) throws -> String { "idempotency-1" }
}
