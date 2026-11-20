import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite
struct ManagedTransportBootstrapTests {
    private let binding = ManagedTransportBootstrapBinding(
        organizationId: "00000000-0000-4000-8000-000000000000",
        deviceId: "00000000-0000-4000-8000-000000000001",
        workspaceId: "00000000-0000-4000-8000-000000000002",
        membershipId: "00000000-0000-4000-8000-000000000003",
        sessionId: "00000000-0000-4000-8000-000000000004",
        endpointIdentity: "endpoint_identity_123456",
    )

    @Test
    func acceptsBoundedBootstrapAndRejectsExpiredOrMismatchedResponses() throws {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let response = try makeResponse(binding: binding, now: now)
        try response.validate(for: binding, now: now)

        let expired = try makeResponse(binding: binding, now: now.addingTimeInterval(-600), expiresAt: now.addingTimeInterval(-1))
        #expect(throws: ManagedTransportBootstrapError.expired) {
            try expired.validate(for: binding, now: now)
        }

        let mismatched = try makeResponse(binding: binding, now: now, endpointIdentity: "endpoint_identity_other")
        #expect(throws: ManagedTransportBootstrapError.bindingMismatch) {
            try mismatched.validate(for: binding, now: now)
        }
    }

    @Test
    func preservesPaddedCloudflareTokenAndRejectsMalformedInput() throws {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let token = Data(repeating: 0xfb, count: 34).base64EncodedString()
        let response = try makeResponse(binding: binding, now: now, token: token)
        try response.validate(for: binding, now: now)
        #expect(response.token == token)

        for invalid in [token + "\n", token + "=", String(repeating: "a", count: 513)] {
            let rejected = try makeResponse(binding: binding, now: now, token: invalid)
            #expect(throws: ManagedTransportBootstrapError.invalidResponse) {
                try rejected.validate(for: binding, now: now)
            }
        }
    }

    @Test
    func rejectsUnknownShape() throws {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let response = try makeResponse(binding: binding, now: now)
        let encoded = try JSONSerialization.data(withJSONObject: [
            "kind": response.kind,
            "version": response.version,
            "transport": response.transport,
            "bootstrapId": response.bootstrapId,
            "organizationId": response.organizationId,
            "deviceId": response.deviceId,
            "workspaceId": response.workspaceId,
            "membershipId": response.membershipId,
            "sessionId": response.sessionId,
            "endpointIdentity": response.endpointIdentity,
            "tunnelHostname": response.tunnelHostname,
            "token": response.token,
            "issuedAt": response.issuedAt,
            "expiresAt": response.expiresAt,
            "oneShot": response.oneShot,
            "unexpected": true,
        ])
        #expect(throws: ManagedTransportBootstrapError.invalidResponse) {
            try JSONDecoder().decode(ManagedTransportBootstrapResponse.self, from: encoded)
        }
    }

    private func makeResponse(
        binding: ManagedTransportBootstrapBinding,
        now: Date,
        expiresAt: Date? = nil,
        endpointIdentity: String? = nil,
        token: String = String(repeating: "a", count: 48),
    ) throws -> ManagedTransportBootstrapResponse {
        let json: [String: Any] = [
            "kind": "planloop.managed-transport-bootstrap",
            "version": 1,
            "transport": "cloudflared",
            "bootstrapId": "00000000-0000-4000-8000-000000000005",
            "organizationId": binding.organizationId,
            "deviceId": binding.deviceId,
            "workspaceId": binding.workspaceId,
            "membershipId": binding.membershipId,
            "sessionId": binding.sessionId,
            "endpointIdentity": endpointIdentity ?? binding.endpointIdentity,
            "tunnelHostname": "mcp.example.test",
            "token": token,
            "issuedAt": ISO8601DateFormatter().string(from: now),
            "expiresAt": ISO8601DateFormatter().string(from: expiresAt ?? now.addingTimeInterval(90)),
            "oneShot": true,
        ]
        let data = try JSONSerialization.data(withJSONObject: json)
        return try JSONDecoder().decode(ManagedTransportBootstrapResponse.self, from: data)
    }
}
