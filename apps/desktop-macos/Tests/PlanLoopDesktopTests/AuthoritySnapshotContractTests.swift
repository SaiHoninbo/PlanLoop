import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite
struct AuthoritySnapshotContractTests {
    @Test
    func canonicalBytesMatchSharedGoldenVector() throws {
        let request = AuthoritySnapshotRequest(
            deviceId: "11111111-1111-4111-8111-111111111111",
            sessionId: "22222222-2222-4222-8222-222222222222",
            requestId: "request-1",
            runId: "run-1",
            purpose: .closureIntake,
            expectedAuthorityRevision: nil,
            issuedAt: "2026-07-19T00:00:00.000Z",
            nonce: "nonce-1234567890",
            requestPath: "/v1/control-sessions/22222222-2222-4222-8222-222222222222/authority-snapshot",
            deviceKeySignature: String(repeating: "A", count: 86),
        )

        #expect(
            ProviderContractV11.authoritySnapshotBytes(request: request).base64EncodedString()
                == "UExBTkxPT1BfQVVUSE9SSVRZX1NOQVBTSE9UX1JFUVVFU1RfVjEuMQoyNDpzbmFwc2hvdF9yZXF1ZXN0X3ZlcnNpb24xOjE5OmRldmljZV9pZDM2OjExMTExMTExLTExMTEtNDExMS04MTExLTExMTExMTExMTExMTEwOnNlc3Npb25faWQzNjoyMjIyMjIyMi0yMjIyLTQyMjItODIyMi0yMjIyMjIyMjIyMjIxMDpyZXF1ZXN0X2lkOTpyZXF1ZXN0LTE2OnJ1bl9pZDU6cnVuLTE3OnB1cnBvc2UxNDpDTE9TVVJFX0lOVEFLRTI3OmV4cGVjdGVkX2F1dGhvcml0eV9yZXZpc2lvbjQ6bnVsbDk6aXNzdWVkX2F0MjQ6MjAyNi0wNy0xOVQwMDowMDowMC4wMDBaNTpub25jZTE2Om5vbmNlLTEyMzQ1Njc4OTAxMTpodHRwX21ldGhvZDQ6UE9TVDEyOnJlcXVlc3RfcGF0aDc2Oi92MS9jb250cm9sLXNlc3Npb25zLzIyMjIyMjIyLTIyMjItNDIyMi04MjIyLTIyMjIyMjIyMjIyMi9hdXRob3JpdHktc25hcHNob3Q="
        )
    }

    @Test
    func canonicalBytesBindIntegerRevisionAndExcludeSignature() throws {
        let request = AuthoritySnapshotRequest(
            deviceId: "device-1",
            sessionId: "session-1",
            requestId: "request-1",
            runId: "run-1",
            purpose: .executionGate,
            expectedAuthorityRevision: 7,
            issuedAt: "2026-07-19T00:00:00.000Z",
            nonce: "nonce-1234567890",
            requestPath: "/v1/control-sessions/session-1/authority-snapshot",
            deviceKeySignature: "signature-a",
        )
        let changedSignature = AuthoritySnapshotRequest(
            deviceId: request.deviceId,
            sessionId: request.sessionId,
            requestId: request.requestId,
            runId: request.runId,
            purpose: request.purpose,
            expectedAuthorityRevision: request.expectedAuthorityRevision,
            issuedAt: request.issuedAt,
            nonce: request.nonce,
            requestPath: request.requestPath,
            deviceKeySignature: "signature-b",
        )

        #expect(
            ProviderContractV11.authoritySnapshotBytes(request: request)
                == ProviderContractV11.authoritySnapshotBytes(request: changedSignature)
        )
        #expect(
            String(data: ProviderContractV11.authoritySnapshotBytes(request: request), encoding: .utf8)?
                .contains("expected_authority_revision1:7") == true
        )
    }

    @Test
    func strictBrokerRequestRejectsUnknownFieldsAndInvalidPurpose() throws {
        let validJSON = """
        {"brokerProtocolVersion":1,"requestId":"request-1","runId":"run-1","purpose":"PLAN_IDENTITY_VERIFY","expectedSessionId":"session-1","expectedAuthorityRevision":null}
        """
        let valid = validJSON.data(using: .utf8)!

        #expect(try AuthorityBrokerRequest.decodeStrict(valid).purpose == .planIdentityVerify)

        let missing = validJSON.replacingOccurrences(of: ",\"expectedAuthorityRevision\":null", with: "")
        expectThrows { _ = try AuthorityBrokerRequest.decodeStrict(missing.data(using: .utf8)!) }

        let unknown = """
        {"brokerProtocolVersion":1,"requestId":"request-1","runId":"run-1","purpose":"PLAN_IDENTITY_VERIFY","expectedSessionId":"session-1","expectedAuthorityRevision":null,"repoId":"repo-1"}
        """.data(using: .utf8)!
        expectThrows { _ = try AuthorityBrokerRequest.decodeStrict(unknown) }

        let invalidPurpose = """
        {"brokerProtocolVersion":1,"requestId":"request-1","runId":"run-1","purpose":"UNKNOWN","expectedSessionId":"session-1","expectedAuthorityRevision":null}
        """.data(using: .utf8)!
        expectThrows { _ = try AuthorityBrokerRequest.decodeStrict(invalidPurpose) }

        let invalidRevision = validJSON.replacingOccurrences(of: "\"expectedAuthorityRevision\":null", with: "\"expectedAuthorityRevision\":0")
        expectThrows { _ = try AuthorityBrokerRequest.decodeStrict(invalidRevision.data(using: .utf8)!) }
    }

    @Test
    func strictSnapshotUnionRejectsMixedAuthorizationShape() throws {
        let activeJSON = """
        {"snapshotVersion":1,"snapshotKind":"ACTIVE_AUTHORITY","requestId":"request-1","runId":"run-1","purpose":"HANDOFF_COMPILE","sessionId":"session-1","workspaceId":"workspace-1","deviceId":"device-1","projectId":"project_ref-01","repositoryId":"repo-1","activeGoalRef":"PL_CONTROL_PLANE_G1","authorityRevision":7,"expectedAuthorityRevision":7,"sessionStatus":"ACTIVE","deviceStatus":"ACTIVE","observedAt":"2026-07-19T00:00:00.000Z","expiresAt":"2026-07-19T00:01:00.000Z","classificationReasons":[]}
        """
        let active = activeJSON.data(using: .utf8)!
        #expect(try SessionAuthoritySnapshot.decodeStrict(active).snapshotKind == .activeAuthority)

        let mixed = """
        {"snapshotVersion":1,"snapshotKind":"ACTIVE_AUTHORITY","requestId":"request-1","runId":"run-1","purpose":"HANDOFF_COMPILE","sessionId":"session-1","workspaceId":"workspace-1","deviceId":"device-1","projectId":"project_ref-01","repositoryId":"repo-1","activeGoalRef":"PL_CONTROL_PLANE_G1","authorityRevision":7,"expectedAuthorityRevision":7,"sessionStatus":"ACTIVE","deviceStatus":"ACTIVE","observedAt":"2026-07-19T00:00:00.000Z","expiresAt":"2026-07-19T00:01:00.000Z","classificationReasons":[],"executionAuthorized":false}
        """.data(using: .utf8)!
        expectThrows { _ = try SessionAuthoritySnapshot.decodeStrict(mixed) }

        let malformed = activeJSON.replacingOccurrences(of: "\"projectId\":\"project_ref-01\"", with: "\"projectId\":\"bad project\"")
        expectThrows { _ = try SessionAuthoritySnapshot.decodeStrict(malformed.data(using: .utf8)!) }
    }

    @Test
    func strictTombstoneRejectsAuthorizationAndRequiresClosurePurpose() throws {
        let tombstoneJSON = """
        {"snapshotVersion":1,"snapshotKind":"CLOSURE_TOMBSTONE","requestId":"request-1","runId":"run-1","purpose":"CLOSURE_INTAKE","sessionId":"session-1","workspaceId":"workspace-1","deviceId":"device-1","projectId":null,"repositoryId":null,"activeGoalRef":null,"authorityRevision":8,"expectedAuthorityRevision":7,"sessionStatus":"CLOSED","deviceStatus":"REVOKED","observedAt":"2026-07-20T00:00:00.000Z","expiresAt":"2026-07-20T00:01:00.000Z","classificationReasons":["SESSION_CLOSED","DEVICE_REVOKED","STALE_AUTHORITY_REVISION"],"authorityUsable":false,"closureSuccessAuthorized":false,"executionAuthorized":false}
        """
        let tombstone = tombstoneJSON.data(using: .utf8)!
        #expect(try SessionAuthoritySnapshot.decodeStrict(tombstone).snapshotKind == .closureTombstone)

        let authorized = tombstoneJSON.replacingOccurrences(of: "\"executionAuthorized\":false", with: "\"executionAuthorized\":true")
        expectThrows { _ = try SessionAuthoritySnapshot.decodeStrict(authorized.data(using: .utf8)!) }

        let wrongPurpose = tombstoneJSON.replacingOccurrences(of: "\"purpose\":\"CLOSURE_INTAKE\"", with: "\"purpose\":\"EXECUTION_GATE\"")
        expectThrows { _ = try SessionAuthoritySnapshot.decodeStrict(wrongPurpose.data(using: .utf8)!) }

        let malformed = tombstoneJSON.replacingOccurrences(of: "\"classificationReasons\":[\"SESSION_CLOSED\",\"DEVICE_REVOKED\",\"STALE_AUTHORITY_REVISION\"]", with: "\"classificationReasons\":[]")
        expectThrows { _ = try SessionAuthoritySnapshot.decodeStrict(malformed.data(using: .utf8)!) }
    }

    private func expectThrows(_ body: () throws -> Void) {
        do {
            try body()
            Issue.record("Expected operation to throw")
        } catch {
            // Expected.
        }
    }
}
