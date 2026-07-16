import Foundation

struct EnrollmentResponse: Decodable {
    let deviceId: String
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

final class CloudDeviceClient {
    private let baseURL: URL
    private let session: URLSession
    private let identity: any DeviceProofSigner

    init(baseURL: URL, session: URLSession = .shared, identity: any DeviceProofSigner = DeviceIdentityStore()) {
        self.baseURL = baseURL
        self.session = session
        self.identity = identity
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

    func makeEnrollmentRequest(
        accessToken: String,
        deviceId: String,
        organizationId: String,
        workspaceId: String,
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
}

private struct EnrollmentBody: Encodable {
    let deviceId: String
    let organizationId: String
    let workspaceId: String
    let challengeId: String
    let nonce: String
    let issuedAt: String
    let publicKeyPem: String
    let deviceKeySignature: String
}

private struct HeartbeatBody: Encodable {
    let organizationId: String
    let issuedAt: String
    let nonce: String
    let status: String
    let runtimeVersion: String
    let deviceKeySignature: String
}
