import CryptoKit
import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite
struct GoalGitCustodyObservationV2Tests {
    @Test
    func authorityDigestMatchesSharedLeaseAndIdentityProjection() throws {
        let fixtureURL = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "packages/shared-contracts/fixtures/goalGitCustodyObservationV1.json")
        let fixture = try #require(JSONSerialization.jsonObject(with: Data(contentsOf: fixtureURL)) as? [String: Any])
        let payload = try #require(fixture["payload"] as? [String: Any])
        let facts = try JSONDecoder().decode(GoalGitCustodyObservationV1Facts.self, from: JSONSerialization.data(withJSONObject: payload))
        let lease: [String: Any] = [
            "contractVersion": 1, "messageType": "writer.lease", "leaseId": facts.writerLeaseId,
            "ownerId": facts.deviceId, "repositoryBindingId": facts.repositoryBindingId,
            "executionRunId": facts.executionRunId, "scopeDigest": String(repeating: "a", count: 64),
            "expectedHead": facts.baselineCommit, "allowedRelativePaths": ["src/a.ts", "src/測試.ts"],
            "issuedAt": "2026-10-02T00:00:00.000Z", "expiresAt": "2026-10-02T00:10:00.000Z",
            "renewBy": "2026-10-02T00:05:00.000Z", "epoch": 4, "fencingToken": 5,
        ]
        let decoded = try JSONDecoder().decode(DesktopWriterLeaseCustodyReadback.Lease.self, from: JSONSerialization.data(withJSONObject: lease))
        // Shared computeWriterLeaseDigest followed by goalGitCustodyIdentityDigest.
        #expect(try GoalGitCustodyAuthorityDigestV2.compute(facts: facts, lease: decoded)
            == "d3244062b2f220362d3aec90d52e83ca714ed3ee643080e162a26c24c3649ddf")
    }

    /// The expected digest comes from the shared TypeScript canonicalizer on
    /// these exact facts. The legacy V1 fixture remains the input projection.
    @Test
    func canonicalBytesMatchSharedTypeScript() throws {
        let fixtureURL = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "packages/shared-contracts/fixtures/goalGitCustodyObservationV1.json")
        let fixture = try #require(JSONSerialization.jsonObject(with: Data(contentsOf: fixtureURL)) as? [String: Any])
        var facts = try #require(fixture["payload"] as? [String: Any])
        let observation = try #require(facts["observation"] as? [String: Any])
        let head = try #require(observation["currentHead"] as? String)
        let branch = try #require(observation["branchRef"] as? String)
        let repositoryIdentity = try #require(facts["worktreeIdentity"] as? [String: Any])
        let repositoryPath = try #require(repositoryIdentity["pathDigest"] as? String)
        let identity = ["pathDigest": String(repeating: "d", count: 64), "device": "43", "inode": "9002"]
        let timestamp = "2026-10-02T00:00:00.000Z"
        let status = String(repeating: "9", count: 64)
        let anchors: [String: Any] = [
            "observedAt": timestamp, "headAnchor": head, "statusDigest": status,
            "observationId": try #require(facts["requestId"] as? String),
            "observationCoherence": "COHERENT", "gitProbeStatus": "COMPLETE",
            "worktreeIdentity": identity.merging(["status": "PROVEN"]) { _, new in new },
        ]
        let binding: [String: Any] = [
            "repositoryBindingId": try #require(facts["repositoryBindingId"] as? String),
            "goalId": try #require(facts["goalId"] as? String),
            "goalVersionId": try #require(facts["goalVersionId"] as? String),
            "custodyRevision": try #require(facts["custodyRevision"] as? Int),
            "writerLeaseId": try #require(facts["writerLeaseId"] as? String),
            "writerEpoch": 4, "writerFencingToken": 5, "authorityDigest": String(repeating: "e", count: 64),
        ]
        let worktree: [String: Any] = [
            "head": head, "branchRef": branch, "detached": false, "bare": false, "locked": false, "prunable": false,
            "statusCompleteness": "COMPLETE", "cleanliness": "DIRTY", "stagedPaths": [],
            "unstagedPaths": ["src/a.ts"], "untrackedPaths": [], "changedPaths": ["src/a.ts"],
            "changedPathDigest": String(repeating: "1", count: 64), "owner": "CURRENT_GOAL",
            "bindingStatus": "MATCHED", "goalId": try #require(facts["goalId"] as? String), "goalState": "ACTIVE",
            "writerCustody": "ACTIVE", "overlap": "NONE", "retirement": "BLOCKED_DIRTY",
            "canonicalPathDigest": identity["pathDigest"]!, "device": "43", "inode": "9002",
            "rawStatusDigest": status, "identityStatus": "PROVEN", "binding": binding,
        ]
        facts["writerWorktreeIdentity"] = identity
        facts["readObservationAnchors"] = anchors
        facts["companionInventory"] = [
            "contractVersion": 2, "repositoryPathDigest": repositoryPath, "observedAt": timestamp,
            "status": "PASS", "completeness": "COMPLETE", "worktrees": [worktree],
        ] as [String: Any]
        let decoded = try JSONDecoder().decode(GoalGitCustodyObservationV2Facts.self, from: JSONSerialization.data(withJSONObject: facts))
        let digest = SHA256.hash(data: decoded.canonicalBytes).map { String(format: "%02x", $0) }.joined()
        #expect(digest == "b8504b33b66db3d03c52ab2e6af1284283af6ef84737ab267323fe0b14558ffe")
        let encoded = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(decoded)) as? NSDictionary)
        let roundTrip = try JSONDecoder().decode(GoalGitCustodyObservationV2Facts.self, from: JSONSerialization.data(withJSONObject: encoded))
        #expect(roundTrip == decoded)
        #expect(roundTrip.canonicalBytes == decoded.canonicalBytes)
    }
}
