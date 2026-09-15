import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite
struct CloudDeviceClientContractTests {
    @Test
    func enrollmentChallengeAndRequestCarryCloudMembershipContract() throws {
        let client = CloudDeviceClient(baseURL: URL(string: "https://cloud.example")!, identity: ContractTestSigner())
        let challenge = try client.makeEnrollmentChallengeRequest(
            accessToken: "human-token",
            deviceId: "00000000-0000-0000-0000-000000000001",
            organizationId: "00000000-0000-0000-0000-000000000002",
            workspaceId: "00000000-0000-0000-0000-000000000003",
            membershipId: "00000000-0000-0000-0000-000000000004",
        )
        let challengeBody = try JSONSerialization.jsonObject(with: challenge.httpBody ?? Data()) as? [String: String]
        #expect(challenge.url?.path == "/v1/devices/enrollment-challenges")
        #expect(challenge.value(forHTTPHeaderField: "Authorization") == "Bearer human-token")
        #expect(challengeBody?["membershipId"] == "00000000-0000-0000-0000-000000000004")

        let enrollment = try client.makeEnrollmentRequest(
            accessToken: "human-token",
            deviceId: "00000000-0000-0000-0000-000000000001",
            organizationId: "00000000-0000-0000-0000-000000000002",
            workspaceId: "00000000-0000-0000-0000-000000000003",
            membershipId: "00000000-0000-0000-0000-000000000004",
            idempotencyKey: "00000000-0000-0000-0000-000000000005",
            challengeId: "00000000-0000-0000-0000-000000000006",
            nonce: "nonce-12345678",
            issuedAt: "2026-07-23T00:00:00.000Z",
        )
        let enrollmentBody = try JSONSerialization.jsonObject(with: enrollment.httpBody ?? Data()) as? [String: String]
        #expect(enrollment.url?.path == "/v1/devices/enrollment")
        #expect(enrollmentBody?["membershipId"] == "00000000-0000-0000-0000-000000000004")
        #expect(enrollmentBody?["idempotencyKey"] == "00000000-0000-0000-0000-000000000005")

        let status = client.enrollmentStatusRequest(accessToken: "human-token", requestId: "00000000-0000-0000-0000-000000000006")
        #expect(status.url?.path == "/v1/devices/enrollment-requests/00000000-0000-0000-0000-000000000006")
        #expect(status.httpMethod == "GET")
        #expect(status.value(forHTTPHeaderField: "Authorization") == "Bearer human-token")
    }

    @Test
    func managedTransportBootstrapRequestCarriesOnlyDerivedSessionAndEndpoint() throws {
        let client = CloudDeviceClient(baseURL: URL(string: "https://cloud.example")!, identity: ContractTestSigner())
        let request = try client.makeManagedTransportBootstrapRequest(
            accessToken: "human-token",
            deviceId: "00000000-0000-4000-8000-000000000001",
            sessionId: "00000000-0000-4000-8000-000000000002",
            endpointIdentity: "endpoint_identity_123456",
        )
        let body = try JSONSerialization.jsonObject(with: request.httpBody ?? Data()) as? [String: String]
        #expect(request.url?.path == "/v1/devices/00000000-0000-4000-8000-000000000001/managed-transport/bootstrap")
        #expect(request.httpMethod == "POST")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer human-token")
        #expect(request.value(forHTTPHeaderField: "Cache-Control") == "no-store")
        #expect(body?.keys.sorted() == ["endpointIdentity", "sessionId"])
        #expect(body?["sessionId"] == "00000000-0000-4000-8000-000000000002")
        #expect(body?["endpointIdentity"] == "endpoint_identity_123456")
    }
}

private struct ContractTestSigner: DeviceProofSigner {
    func publicKeyPEM() throws -> String { "test-public-key" }
    func sign(_ data: Data) throws -> String { "signature" }
}
