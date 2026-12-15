import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite
struct DesktopExecutionOwnerProtocolV2Tests {
    private let head = String(repeating: "a", count: 40)
    private let digest = String(repeating: "b", count: 64)
    private let pathDigest = String(repeating: "c", count: 64)

    private func requestTime() throws -> Date {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return try #require(formatter.date(from: "2026-12-15T00:00:05.000Z"))
    }

    private func request() -> [String: Any] {
        let identity: [String: Any] = [
            "bindingId": "owner-binding-v2",
            "admissionRequestId": "11111111-1111-4111-8111-111111111111",
            "workspaceId": "22222222-2222-4222-8222-222222222222",
            "sessionId": "33333333-3333-4333-8333-333333333333",
            "deviceId": "44444444-4444-4444-8444-444444444444",
            "repositoryId": "55555555-5555-4555-8555-555555555555",
            "goalId": "66666666-6666-4666-8666-666666666666",
            "authorityRevision": 3,
            "executionRunId": "execution-run-v2",
            "goalVersionId": "77777777-7777-4777-8777-777777777777",
            "planVersionId": "88888888-8888-4888-8888-888888888888",
            "repositoryBindingId": "repo-binding-v2",
            "leaseId": "lease-v2",
            "scopeDigest": digest,
            "expectedHead": head,
            "epoch": 4,
            "fencingToken": 5,
        ]
        let workspaceIdentity: [String: Any] = ["pathDigest": pathDigest, "device": "1", "inode": "2"]
        let workspaceObservation: [String: Any] = [
            "branchRef": "refs/heads/codex/planloop-run-v2",
            "worktreeStatusDigest": digest,
            "worktreeState": "DIRTY",
            "indexState": "EMPTY",
            "currentHead": head,
            "workspaceIdentity": workspaceIdentity,
        ]
        let worktree: [String: Any] = [
            "head": head,
            "branchRef": "refs/heads/codex/planloop-run-v2",
            "detached": false,
            "bare": false,
            "locked": false,
            "prunable": false,
            "statusCompleteness": "COMPLETE",
            "cleanliness": "DIRTY",
            "stagedPaths": [],
            "unstagedPaths": ["src/file.ts"],
            "untrackedPaths": [],
            "changedPaths": ["src/file.ts"],
            "changedPathDigest": digest,
            "owner": "CURRENT_GOAL",
            "bindingStatus": "MATCHED",
            "goalId": "66666666-6666-4666-8666-666666666666",
            "goalState": "ACTIVE",
            "writerCustody": "ACTIVE",
            "overlap": "NONE",
            "retirement": "BLOCKED_DIRTY",
            "canonicalPathDigest": pathDigest,
            "device": "1",
            "inode": "2",
            "rawStatusDigest": digest,
            "identityStatus": "PROVEN",
        ]
        let inventory: [String: Any] = [
            "contractVersion": 2,
            "repositoryPathDigest": String(repeating: "d", count: 64),
            "observedAt": "2026-12-15T00:00:00.000Z",
            "status": "PASS",
            "completeness": "COMPLETE",
            "worktrees": [worktree],
        ]
        let terminalProof: [String: Any] = [
            "threadId": "thread-v2",
            "turnId": "turn-v2",
            "status": "completed",
            "expectedLeaseDigest": digest,
            "terminalProofDigest": digest,
            "canonicalHead": head,
            "changedPathsDigest": digest,
            "testSummary": NSNull(),
            "buildSummary": NSNull(),
            "workspaceObservation": workspaceObservation,
            "companionInventory": inventory,
            "companionInventoryStatus": "PASS",
        ]
        return [
            "protocolVersion": 2,
            "requestId": "99999999-9999-4999-8999-999999999999",
            "operation": "execution.authority.terminal",
            "requestedAt": "2026-12-15T00:00:00.000Z",
            "requestExpiresAt": "2026-12-15T00:00:10.000Z",
            "identity": identity,
            "terminalProof": terminalProof,
        ]
    }

    @Test
    func terminalReceiverAcceptsSanitizedV2InventoryAndPreservesItTyped() throws {
        let value = request()
        let data = try JSONSerialization.data(withJSONObject: value)
        let now = try requestTime()
        let decoded = try DesktopExecutionOwnerProtocolV2.decodeRequest(data, now: now)
        #expect(decoded.terminalProof?.companionInventoryStatus == .pass)
        #expect(decoded.terminalProof?.companionInventory?.worktrees.first?.canonicalPathDigest == pathDigest)
        #expect(decoded.terminalProof?.companionInventory?.worktrees.first?.changedPaths == ["src/file.ts"])
    }

    @Test
    func terminalReceiverRejectsAbsolutePathAndOversizedFrames() throws {
        var leaked = request()
        var proof = leaked["terminalProof"] as! [String: Any]
        var inventory = proof["companionInventory"] as! [String: Any]
        var worktrees = inventory["worktrees"] as! [[String: Any]]
        worktrees[0]["path"] = "/private/tmp/isolated-writer"
        inventory["worktrees"] = worktrees
        proof["companionInventory"] = inventory
        leaked["terminalProof"] = proof
        let now = try requestTime()
        #expect(throws: DesktopExecutionOwnerProtocolV2.ParseError.self) {
            try DesktopExecutionOwnerProtocolV2.decodeRequest(JSONSerialization.data(withJSONObject: leaked), now: now)
        }

        var oversized = request()
        var oversizedProof = oversized["terminalProof"] as! [String: Any]
        oversizedProof["testSummary"] = String(repeating: "x", count: 70_000)
        oversized["terminalProof"] = oversizedProof
        #expect(throws: DesktopExecutionOwnerProtocolV2.ParseError.self) {
            try DesktopExecutionOwnerProtocolV2.decodeRequest(JSONSerialization.data(withJSONObject: oversized), now: now)
        }
    }
}
