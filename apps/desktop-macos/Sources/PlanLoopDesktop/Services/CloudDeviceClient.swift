import Foundation

struct OAuthProviderMetadata: Decodable {
    let authorizationIssuer: String
    let authorizationEndpoint: URL
    let tokenEndpoint: URL
    let clientId: String
    let scopes: [String]
    let pkceMethod: String
    let redirectUri: String
}

struct OAuthProviderDiscoveryResponse: Decodable {
    let organizationId: String
    let organizationSlug: String
    let providers: [OAuthProviderMetadata]
}

struct EnrollmentChallengeResponse: Decodable {
    let challengeId: String
    let deviceId: String
    let organizationId: String
    let workspaceId: String
    let nonce: String
    let expiresAt: String
}

struct EnrollmentResponse: Decodable {
    let requestId: String
    let deviceId: String
    let status: String
}

struct EnrollmentStatusResponse: Decodable {
    let requestId: String
    let deviceId: String
    let requestStatus: String
    let deviceStatus: String
}

struct ControlSessionResponse: Decodable {
    let sessionId: String
    let workspaceId: String
    let deviceId: String
    let projectRef: String
    let repositoryId: String?
    let activeGoalRef: String?
    let authorityRevision: Int
    let status: String
}

struct HeartbeatResponse: Decodable {
    let deviceId: String
    let receivedAt: Double
}

enum CloudDeviceClientError: LocalizedError {
    case invalidResponse
    case rejected(Int)

    var errorDescription: String? {
        switch self {
        case .invalidResponse: return "Cloud 回應格式無效"
        case .rejected(let status): return "Cloud request 被拒絕（HTTP \(status)）"
        }
    }
}

final class CloudDeviceClient: @unchecked Sendable {
    private let baseURL: URL
    private let session: URLSession
    private let identity: any DeviceProofSigner

    init(baseURL: URL, session: URLSession = .shared, identity: any DeviceProofSigner = DeviceIdentityStore()) {
        self.baseURL = baseURL
        self.session = session
        self.identity = identity
    }

    func discoverProvider(organizationSlug: String) async throws -> OAuthProviderMetadata {
        var request = URLRequest(url: baseURL.appendingPathComponent("v1/identity/providers/discovery"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(ProviderDiscoveryBody(organizationSlug: organizationSlug))
        let response: OAuthProviderDiscoveryResponse = try await execute(request)
        guard let provider = response.providers.first(where: { $0.pkceMethod == "S256" }) else {
            throw CloudDeviceClientError.invalidResponse
        }
        return provider
    }

    func requestEnrollmentChallenge(
        accessToken: String,
        deviceId: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
    ) async throws -> EnrollmentChallengeResponse {
        let request = try makeEnrollmentChallengeRequest(
            accessToken: accessToken,
            deviceId: deviceId,
            organizationId: organizationId,
            workspaceId: workspaceId,
            membershipId: membershipId,
        )
        return try await execute(request)
    }

    func enroll(
        accessToken: String,
        deviceId: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
        idempotencyKey: String,
        challengeId: String,
        nonce: String,
        issuedAt: String,
    ) async throws -> EnrollmentResponse {
        let request = try makeEnrollmentRequest(
            accessToken: accessToken,
            deviceId: deviceId,
            organizationId: organizationId,
            workspaceId: workspaceId,
            membershipId: membershipId,
            idempotencyKey: idempotencyKey,
            challengeId: challengeId,
            nonce: nonce,
            issuedAt: issuedAt,
        )
        return try await execute(request)
    }

    func enrollmentStatus(accessToken: String, requestId: String) async throws -> EnrollmentStatusResponse {
        let request = enrollmentStatusRequest(accessToken: accessToken, requestId: requestId)
        return try await execute(request)
    }

    func enrollmentStatusRequest(accessToken: String, requestId: String) -> URLRequest {
        bearerRequest(path: "v1/devices/enrollment-requests/\(requestId)", accessToken: accessToken)
    }

    func createControlSession(
        accessToken: String,
        deviceId: String,
        workspaceId: String,
        projectRef: String,
    ) async throws -> ControlSessionResponse {
        var request = bearerRequest(path: "v1/control-sessions", accessToken: accessToken)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(ControlSessionBody(
            deviceId: deviceId,
            workspaceId: workspaceId,
            projectRef: projectRef,
        ))
        return try await execute(request)
    }

    func closeControlSession(accessToken: String, sessionId: String) async throws {
        var request = bearerRequest(path: "v1/control-sessions/\(sessionId)/close", accessToken: accessToken)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = Data("{}".utf8)
        let _: ControlSessionCloseResponse = try await execute(request)
    }

    func makeHeartbeatRequest(
        deviceId: String,
        organizationId: String,
        issuedAt: String,
        nonce: String,
        status: String,
        runtimeVersion: String,
    ) throws -> URLRequest {
        let bytes = ProviderContractV11.heartbeatBytes(
            organizationId: organizationId,
            deviceId: deviceId,
            issuedAt: issuedAt,
            nonce: nonce,
            status: status,
            runtimeVersion: runtimeVersion,
        )
        let body = HeartbeatBody(
            organizationId: organizationId,
            issuedAt: issuedAt,
            nonce: nonce,
            status: status,
            runtimeVersion: runtimeVersion,
            deviceKeySignature: try identity.sign(bytes),
        )
        var request = URLRequest(url: baseURL.appendingPathComponent("v1/devices/\(deviceId)/heartbeat"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(body)
        return request
    }

    func sendHeartbeat(
        deviceId: String,
        organizationId: String,
        issuedAt: String,
        nonce: String,
        status: String,
        runtimeVersion: String,
    ) async throws -> HeartbeatResponse {
        try await sendHeartbeat(request: makeHeartbeatRequest(
            deviceId: deviceId,
            organizationId: organizationId,
            issuedAt: issuedAt,
            nonce: nonce,
            status: status,
            runtimeVersion: runtimeVersion,
        ))
    }

    func makeEnrollmentChallengeRequest(
        accessToken: String,
        deviceId: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
    ) throws -> URLRequest {
        var request = bearerRequest(path: "v1/devices/enrollment-challenges", accessToken: accessToken)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(EnrollmentChallengeBody(
            deviceId: deviceId,
            organizationId: organizationId,
            workspaceId: workspaceId,
            membershipId: membershipId,
        ))
        return request
    }

    func makeEnrollmentRequest(
        accessToken: String,
        deviceId: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
        idempotencyKey: String,
        challengeId: String,
        nonce: String,
        issuedAt: String,
    ) throws -> URLRequest {
        let bytes = ProviderContractV11.deviceProofBytes(
            organizationId: organizationId,
            workspaceId: workspaceId,
            deviceId: deviceId,
            challengeId: challengeId,
            nonce: nonce,
            issuedAt: issuedAt,
        )
        let body = EnrollmentBody(
            deviceId: deviceId,
            organizationId: organizationId,
            workspaceId: workspaceId,
            membershipId: membershipId,
            idempotencyKey: idempotencyKey,
            challengeId: challengeId,
            nonce: nonce,
            issuedAt: issuedAt,
            publicKeyPem: try identity.publicKeyPEM(),
            deviceKeySignature: try identity.sign(bytes),
        )
        var request = URLRequest(url: baseURL.appendingPathComponent("v1/devices/enrollment"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.httpBody = try JSONEncoder().encode(body)
        return request
    }

    func sendHeartbeat(request: URLRequest) async throws -> HeartbeatResponse {
        let (data, response) = try await session.data(for: request)
        try validate(response)
        return try JSONDecoder().decode(HeartbeatResponse.self, from: data)
    }

    func enroll(request: URLRequest) async throws -> EnrollmentResponse {
        let (data, response) = try await session.data(for: request)
        try validate(response)
        return try JSONDecoder().decode(EnrollmentResponse.self, from: data)
    }

    private func validate(_ response: URLResponse) throws {
        guard let http = response as? HTTPURLResponse else { throw CloudDeviceClientError.invalidResponse }
        guard (200..<300).contains(http.statusCode) else { throw CloudDeviceClientError.rejected(http.statusCode) }
    }

    private func execute<Response: Decodable>(_ request: URLRequest) async throws -> Response {
        let (data, response) = try await session.data(for: request)
        try validate(response)
        do {
            return try JSONDecoder().decode(Response.self, from: data)
        } catch {
            throw CloudDeviceClientError.invalidResponse
        }
    }

    private func bearerRequest(path: String, accessToken: String) -> URLRequest {
        var request = URLRequest(url: baseURL.appendingPathComponent(path))
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        return request
    }
}

private struct ProviderDiscoveryBody: Encodable { let organizationSlug: String }

private struct EnrollmentChallengeBody: Encodable {
    let deviceId: String
    let organizationId: String
    let workspaceId: String
    let membershipId: String
}

private struct EnrollmentBody: Encodable {
    let deviceId: String
    let organizationId: String
    let workspaceId: String
    let membershipId: String
    let idempotencyKey: String
    let challengeId: String
    let nonce: String
    let issuedAt: String
    let publicKeyPem: String
    let deviceKeySignature: String
}

private struct ControlSessionBody: Encodable {
    let deviceId: String
    let workspaceId: String
    let projectRef: String
}

private struct ControlSessionCloseResponse: Decodable {
    let sessionId: String
    let status: String
}

private struct HeartbeatBody: Encodable {
    let organizationId: String
    let issuedAt: String
    let nonce: String
    let status: String
    let runtimeVersion: String
    let deviceKeySignature: String
}
