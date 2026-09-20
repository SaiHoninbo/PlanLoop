import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite
struct CapabilityPolicyV2ContractTests {
    private var validJSON: Data {
        """
        {"snapshotVersion":2,"sessionId":"session-1","workspaceId":"workspace-1","deviceId":"device-1","repositoryId":"repo-1","canonicalAlias":"planloop","canonicalRepoPathHash":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","locationRevision":1,"registryRevision":1,"activeGoalRef":"goal-1","authorityRevision":3,"defaultEffect":"DENY","capabilities":[{"capabilityId":"LOCAL_REPO_READONLY","effect":"ALLOW","binding":{"workspaceId":"workspace-1","sessionId":"session-1","deviceId":"device-1","repositoryId":"repo-1","goalRef":"goal-1"},"authorityRevision":3,"issuedAt":"2026-09-18T00:00:00.000Z","expiresAt":"2099-01-01T00:00:00.000Z"}],"issuedAt":"2026-09-18T00:00:00.000Z","expiresAt":"2099-01-01T00:00:00.000Z"}
        """.data(using: .utf8)!
    }

    @Test
    func strictDecodePreservesBindingAndAllowsOnlyExplicitCapability() throws {
        let snapshot = try CapabilityPolicyV2Snapshot.decodeStrict(
            validJSON,
            now: ISO8601DateFormatter().date(from: "2026-09-18T12:00:00Z")!,
        )
        #expect(snapshot.snapshotVersion == 2)
        #expect(snapshot.capabilities.count == 1)
        #expect(snapshot.allows("LOCAL_REPO_READONLY", now: ISO8601DateFormatter().date(from: "2026-09-18T12:00:00Z")!))
        #expect(!snapshot.allows("LOCAL_SOURCE_WRITE", now: ISO8601DateFormatter().date(from: "2026-09-18T12:00:00Z")!))
    }

    @Test
    func strictDecodeRejectsUnknownFieldsAndDuplicateCapabilities() throws {
        let unknown = String(data: validJSON, encoding: .utf8)!.replacingOccurrences(
            of: "\"expiresAt\":\"2099-01-01T00:00:00.000Z\"}",
            with: "\"expiresAt\":\"2099-01-01T00:00:00.000Z\",\"unexpected\":true}",
        )
        #expect(throws: CapabilityPolicyV2ContractError.self) {
            _ = try CapabilityPolicyV2Snapshot.decodeStrict(unknown.data(using: .utf8)!)
        }

        let duplicate = String(data: validJSON, encoding: .utf8)!.replacingOccurrences(
            of: "}],\"issuedAt\"",
            with: "},{\"capabilityId\":\"LOCAL_REPO_READONLY\",\"effect\":\"ALLOW\",\"binding\":{\"workspaceId\":\"workspace-1\",\"sessionId\":\"session-1\",\"deviceId\":\"device-1\",\"repositoryId\":\"repo-1\",\"goalRef\":\"goal-1\"},\"authorityRevision\":3,\"issuedAt\":\"2026-09-18T00:00:00.000Z\",\"expiresAt\":\"2099-01-01T00:00:00.000Z\"}],\"issuedAt\"",
        )
        #expect(throws: CapabilityPolicyV2ContractError.self) {
            _ = try CapabilityPolicyV2Snapshot.decodeStrict(duplicate.data(using: .utf8)!)
        }

        let unknownCapability = String(data: validJSON, encoding: .utf8)!.replacingOccurrences(
            of: "LOCAL_REPO_READONLY",
            with: "UNREGISTERED_CAPABILITY",
        )
        #expect(throws: CapabilityPolicyV2ContractError.self) {
            _ = try CapabilityPolicyV2Snapshot.decodeStrict(unknownCapability.data(using: .utf8)!)
        }
    }
}
