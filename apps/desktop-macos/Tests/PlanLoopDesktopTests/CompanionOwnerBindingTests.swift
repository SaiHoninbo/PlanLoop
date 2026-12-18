import Foundation
import Testing
@testable import PlanLoopDesktop

struct CompanionOwnerBindingTests {
    @Test
    func cloudReadbackProducesTokenFreeOwnerEnvelope() throws {
        let now = Date(timeIntervalSince1970: 1_788_998_400)
        let digest = String(repeating: "a", count: 64)
        let head = String(repeating: "b", count: 40)
        let authority = DesktopIdentityAuthority(
            deviceId: "device-1",
            sessionId: "session-1",
            organizationId: "org-1",
            workspaceId: "workspace-1",
            membershipId: "membership-1",
            deviceStatus: "ACTIVE",
            sessionStatus: "ACTIVE",
            repositoryId: "repo-1",
            activeGoalRef: "goal-ref-1",
            goalId: "goal-1",
            goalVersionId: "goal-version-1",
            goalRepoBindingId: "binding-1",
            authorityRevision: 8,
            endpointIdentity: nil,
            managedRuntime: nil,
            repositoryBindings: [],
        )
        let readback = Self.readback(head: head, digest: digest)
        let binding = try #require(DesktopCompanionOwnerBinding(authority: authority, readback: readback, now: now))
        let envelope = binding.bridgeEnvelope
        #expect(envelope["messageType"] as? String == "owner.binding")
        #expect(envelope["expectedHead"] as? String == head)
        #expect(envelope["writerLeaseId"] as? String == "lease-1")
        #expect(envelope["authorization"] == nil)
        #expect(envelope["accessToken"] == nil)
        let refs = try #require(envelope["capabilityReferences"] as? [String: String])
        #expect(refs["writerAdmission"] == "cloud.writer.admission")
    }

    @Test
    func freshReadbackOfSameWriterLeaseKeepsStableOwnerIdentity() throws {
        let now = Date(timeIntervalSince1970: 1_788_998_400)
        let digest = String(repeating: "a", count: 64)
        let head = String(repeating: "b", count: 40)
        let authority = DesktopIdentityAuthority(
            deviceId: "device-1", sessionId: "session-1", organizationId: "org-1", workspaceId: "workspace-1", membershipId: "membership-1",
            deviceStatus: "ACTIVE", sessionStatus: "ACTIVE", repositoryId: "repo-1", activeGoalRef: "goal-ref-1", goalId: "goal-1", goalVersionId: "goal-version-1", goalRepoBindingId: "binding-1", authorityRevision: 8, endpointIdentity: nil, managedRuntime: nil, repositoryBindings: [],
        )
        let readback = Self.readback(head: head, digest: digest)
        let initial = try #require(DesktopCompanionOwnerBinding(authority: authority, readback: readback, now: now))
        let refreshed = try #require(DesktopCompanionOwnerBinding(authority: authority, readback: readback, now: now.addingTimeInterval(1)))
        #expect(initial.issuedAt != refreshed.issuedAt)
        #expect(initial.expiresAt != refreshed.expiresAt)
        #expect(initial.hasSameAuthorityIdentity(as: refreshed))
        #expect(!initial.hasSameLocalEnvelope(as: refreshed))
        #expect(initial == refreshed)

        let newLeaseReadback = Self.readback(head: head, digest: digest, leaseId: "lease-2")
        let newLease = try #require(DesktopCompanionOwnerBinding(authority: authority, readback: newLeaseReadback, now: now))
        #expect(initial != newLease)
    }

    @Test
    func missingActiveWriterOrGoalBindingFailsClosed() {
        let now = Date(timeIntervalSince1970: 1_788_998_400)
        let digest = String(repeating: "a", count: 64)
        let head = String(repeating: "b", count: 40)
        let authority = DesktopIdentityAuthority(
            deviceId: "device-1", sessionId: "session-1", organizationId: "org-1", workspaceId: "workspace-1", membershipId: "membership-1",
            deviceStatus: "ACTIVE", sessionStatus: "ACTIVE", repositoryId: "repo-1", activeGoalRef: "goal-ref-1", goalId: "goal-1", goalVersionId: "goal-version-1", goalRepoBindingId: "binding-1", authorityRevision: 8, endpointIdentity: nil, managedRuntime: nil, repositoryBindings: [],
        )
        let inactive = Self.readback(head: head, digest: digest, writerStatus: "RELEASED")
        #expect(DesktopCompanionOwnerBinding(authority: authority, readback: inactive, now: now) == nil)
        let mismatched = Self.readback(head: head, digest: digest, goalVersionId: "other-goal-version")
        #expect(DesktopCompanionOwnerBinding(authority: authority, readback: mismatched, now: now) == nil)
    }

    private static func readback(head: String, digest: String, writerStatus: String = "ACTIVE", goalVersionId: String = "goal-version-1", leaseId: String = "lease-1") -> EngineeringWorkStatusCloudReadback {
        EngineeringWorkStatusCloudReadback(
            contractVersion: 1, authority: "CLOUD_AUTHORITATIVE", source: "CLOUD_CONTROL_PLANE", observedAt: "2026-09-10T00:00:00.000Z", freshness: "FRESH",
            identity: EngineeringWorkStatusCloudIdentity(organizationId: "org-1", workspaceId: "workspace-1", sessionId: "session-1", deviceId: "device-1", membershipId: "membership-1", authorityRevision: 8, sessionStatus: "ACTIVE"),
            goal: EngineeringWorkStatusCloudGoal(goalId: "goal-1", goalRef: "goal-ref-1", goalVersionId: goalVersionId, goalVersion: 1, intentId: "intent-1", intentRevision: 2, intentRevisionId: "intent-revision-2", intentState: "INTENT_READY", frozenScopeDigest: digest, terminal: false),
            repository: EngineeringWorkStatusCloudRepository(repositoryId: "repo-1", repositoryBindingId: "binding-1", canonicalRemoteIdentity: "https://github.com/example/planloop", branch: "main", inheritedHead: head, inheritedStatusDigest: digest, currentBranch: "main", currentHead: head, currentStatusDigest: digest),
            writer: EngineeringWorkStatusCloudWriter(status: writerStatus, writerAuthority: writerStatus == "ACTIVE" ? "ACTIVE" : "RELEASED", leaseId: leaseId, epoch: 1, fencingToken: 1, expiresAt: "2026-09-10T00:10:00.000Z", reason: "fixture"),
            authorityRevision: EngineeringWorkStatusCloudAuthorityRevision(value: 8, status: "MATCH", reason: "fixture"),
            runtime: EngineeringWorkStatusCloudRuntime(status: "NOT_PROVEN", reason: "fixture"),
            localObservationAttestation: EngineeringWorkStatusCloudObservationAttestation(status: "ATTESTED", requestId: "observation-1", issuedAt: "2026-09-10T00:00:00.000Z", reason: "fixture"),
            evidence: EngineeringWorkStatusCloudEvidence(applicability: "REUSABLE", reasons: ["fixture"], contentDigest: digest),
            evidenceCeiling: EngineeringWorkStatusCloudEvidenceCeiling(level: "FRESH_REPO_EVIDENCE", reason: "fixture"),
            reconciliation: EngineeringWorkStatusCloudReconciliation(decision: "CONTINUE_ALLOWED", reasons: ["fixture"], contentDigest: digest),
            provenance: [], executionAuthority: false, automaticContinuation: false, contentDigest: digest,
        )
    }
}
