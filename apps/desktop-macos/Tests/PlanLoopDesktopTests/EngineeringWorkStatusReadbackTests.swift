import Foundation
import Testing
@testable import PlanLoopDesktop

struct EngineeringWorkStatusReadbackTests {
    @Test
    func emptyConfigurationIsExplicitlyReadOnlyAndNotProven() {
        let result = EngineeringWorkStatusReadbackResolver.resolve(
            configuration: DesktopConfiguration(),
            identity: DesktopIdentityLifecycleSnapshot(),
            authority: nil,
            repositoryObservation: nil,
        )

        #expect(result.goalIntent.status == .notProven)
        #expect(result.localReality.status == .unavailable)
        #expect(result.continuation == .pmDecisionRequired)
        #expect(result.executionAuthority == false)
        #expect(result.contentIsReadonly)
    }

    @Test
    func freshRepoReadbackShowsIdentityAndFreshRepoEvidenceButNotExecution() {
        let root = RepoRoot(
            alias: "planloop",
            path: "/Users/test/PlanLoop",
            normalizedRemoteIdentity: "https://github.com/example/planloop",
            defaultBranch: "main",
            observedHead: String(repeating: "a", count: 40),
            observedStatusDigest: String(repeating: "b", count: 64),
        )
        let authority = DesktopIdentityAuthority(
            deviceId: "device-1",
            sessionId: "session-1",
            organizationId: "org-1",
            workspaceId: "workspace-1",
            membershipId: "membership-1",
            deviceStatus: "ACTIVE",
            sessionStatus: "ACTIVE",
            repositoryId: "repository-1",
            activeGoalRef: "goal-1",
            authorityRevision: 8,
            endpointIdentity: nil,
            managedRuntime: nil,
            repositoryBindings: [],
        )
        let result = EngineeringWorkStatusReadbackResolver.resolve(
            configuration: DesktopConfiguration(projectRef: "intent-1"),
            identity: DesktopIdentityLifecycleSnapshot(state: .active, deviceId: "device-1", sessionId: "session-1"),
            authority: authority,
            repositoryObservation: EngineeringRepositoryObservation(
                root: root,
                currentBranch: "feature/p2",
                currentHead: root.observedHead,
                currentStatusDigest: root.observedStatusDigest,
                status: .fresh,
                reason: "fixture fresh readback",
            ),
        )

        #expect(result.goalIntent.value.contains("goal-1"))
        #expect(result.goalIntent.value.contains("intent-1"))
        #expect(result.goalIntent.status == .fresh)
        #expect(result.repository.value.contains("planloop"))
        #expect(result.branch.value == "feature/p2")
        #expect(result.localReality.status == .fresh)
        #expect(result.evidenceCeiling.value == EngineeringReadbackClaimLevel.freshRepoEvidence.title)
        #expect(result.authority.value.contains("revision 8"))
        #expect(result.writer.status == .notProven)
        #expect(result.continuation == .pmDecisionRequired)
        #expect(result.executionAuthority == false)
    }

    @Test
    func staleRepoReadbackDoesNotClaimFreshEvidence() {
        let root = RepoRoot(
            alias: "planloop",
            path: "/Users/test/PlanLoop",
            normalizedRemoteIdentity: "https://github.com/example/planloop",
            defaultBranch: "main",
            observedHead: String(repeating: "a", count: 40),
            observedStatusDigest: String(repeating: "b", count: 64),
        )
        let refreshed = RepoRoot(
            alias: root.alias,
            path: root.path,
            normalizedRemoteIdentity: root.normalizedRemoteIdentity,
            defaultBranch: root.defaultBranch,
            observedHead: String(repeating: "c", count: 40),
            observedStatusDigest: root.observedStatusDigest,
        )
        let result = EngineeringWorkStatusReadbackResolver.resolve(
            configuration: DesktopConfiguration(roots: [root]),
            identity: DesktopIdentityLifecycleSnapshot(state: .active),
            authority: nil,
            repositoryObservation: EngineeringRepositoryObservation(
                root: refreshed,
                currentBranch: "main",
                currentHead: refreshed.observedHead,
                currentStatusDigest: refreshed.observedStatusDigest,
                status: .stale,
                reason: "HEAD changed",
            ),
        )

        #expect(result.localReality.status == .stale)
        #expect(result.evidenceCeiling.status == .stale)
        #expect(result.evidenceCeiling.value != EngineeringReadbackClaimLevel.freshRepoEvidence.title)
        #expect(result.continuation == .pmDecisionRequired)
    }

    @Test
    func localProjectReferenceDoesNotBecomeAuthoritativeGoalClaim() {
        let result = EngineeringWorkStatusReadbackResolver.resolve(
            configuration: DesktopConfiguration(projectRef: "intent-1"),
            identity: DesktopIdentityLifecycleSnapshot(),
            authority: nil,
            repositoryObservation: nil,
        )

        #expect(result.goalIntent.status == .partial)
        #expect(result.goalIntent.value.contains("intent-1"))
    }

    @Test
    func authoritativeCloudCompositionReplacesOnlyProvenFieldsAndKeepsAuthorityReadOnly() {
        let root = RepoRoot(alias: "planloop", path: "/Users/test/PlanLoop")
        let digest = String(repeating: "a", count: 64)
        let head = String(repeating: "b", count: 40)
        let cloud = EngineeringWorkStatusCloudReadback(
            contractVersion: 1,
            authority: "CLOUD_AUTHORITATIVE",
            source: "CLOUD_CONTROL_PLANE",
            observedAt: "2026-09-10T00:00:00.000Z",
            freshness: "FRESH",
            identity: EngineeringWorkStatusCloudIdentity(organizationId: "org-1", workspaceId: "workspace-1", sessionId: "session-1", deviceId: "device-1", membershipId: "membership-1", authorityRevision: 8, sessionStatus: "ACTIVE"),
            goal: EngineeringWorkStatusCloudGoal(goalId: "goal-1", goalRef: "goal-ref-1", goalVersionId: "goal-version-1", goalVersion: 1, intentId: "intent-1", intentRevision: 2, intentRevisionId: "intent-revision-2", intentState: "INTENT_READY", frozenScopeDigest: digest, terminal: false),
            providerThread: nil,
            repositoryExecutions: [],
            repositoryExecutionCoverage: nil,
            repository: EngineeringWorkStatusCloudRepository(repositoryId: "repo-1", repositoryBindingId: "binding-1", canonicalRemoteIdentity: "https://github.com/example/planloop", branch: "main", inheritedHead: head, inheritedStatusDigest: digest, currentBranch: "main", currentHead: head, currentStatusDigest: digest),
            writer: EngineeringWorkStatusCloudWriter(status: "ACTIVE", writerAuthority: "ACTIVE", leaseId: "lease-1", epoch: 1, fencingToken: 1, expiresAt: "2026-09-10T00:10:00.000Z", reason: "LEASE_ACTIVE"),
            authorityRevision: EngineeringWorkStatusCloudAuthorityRevision(value: 8, status: "MATCH", reason: "authority matches"),
            runtime: EngineeringWorkStatusCloudRuntime(status: "NOT_PROVEN", reason: "runtime is not an execution grant"),
            localObservationAttestation: EngineeringWorkStatusCloudObservationAttestation(status: "ATTESTED", requestId: "observation-1", issuedAt: "2026-09-10T00:00:00.000Z", reason: "device attested"),
            evidence: EngineeringWorkStatusCloudEvidence(applicability: "REUSABLE", reasons: ["DECLARED_DEPENDENCIES_MATCH"], contentDigest: digest),
            evidenceCeiling: EngineeringWorkStatusCloudEvidenceCeiling(level: "FRESH_REPO_EVIDENCE", reason: "fresh repo"),
            reconciliation: EngineeringWorkStatusCloudReconciliation(decision: "CONTINUE_ALLOWED", reasons: ["IDENTITY_MATCH"], contentDigest: digest),
            provenance: [EngineeringWorkStatusCloudProvenance(field: "goal", source: "CLOUD_CONTROL_PLANE", observedAt: "2026-09-10T00:00:00.000Z")],
            executionAuthority: false,
            automaticContinuation: false,
            contentDigest: digest,
        )
        let result = EngineeringWorkStatusReadbackResolver.resolve(
            authoritative: cloud,
            localObservation: EngineeringRepositoryObservation(root: root, currentBranch: "main", currentHead: head, currentStatusDigest: digest, status: .fresh, reason: "fresh local readback"),
        )

        #expect(result.goalIntent.status == .fresh)
        #expect(result.frozenRequiredScope.status == .fresh)
        #expect(result.evidenceCeiling.status == .fresh)
        #expect(result.writer.status == .fresh)
        #expect(result.continuation == .continueAllowed)
        #expect(result.contentIsReadonly)
        #expect(result.executionAuthority == false)

        let untrustedCloud = EngineeringWorkStatusCloudReadback(
            contractVersion: cloud.contractVersion,
            authority: cloud.authority,
            source: cloud.source,
            observedAt: cloud.observedAt,
            freshness: cloud.freshness,
            identity: cloud.identity,
            goal: cloud.goal,
            providerThread: nil,
            repositoryExecutions: [],
            repositoryExecutionCoverage: nil,
            repository: cloud.repository,
            writer: cloud.writer,
            authorityRevision: cloud.authorityRevision,
            runtime: cloud.runtime,
            localObservationAttestation: EngineeringWorkStatusCloudObservationAttestation(status: "NOT_PROVEN", requestId: nil, issuedAt: nil, reason: "bearer-only readback"),
            evidence: cloud.evidence,
            evidenceCeiling: cloud.evidenceCeiling,
            reconciliation: cloud.reconciliation,
            provenance: cloud.provenance,
            executionAuthority: cloud.executionAuthority,
            automaticContinuation: cloud.automaticContinuation,
            contentDigest: cloud.contentDigest,
        )
        let untrustedResult = EngineeringWorkStatusReadbackResolver.resolve(
            authoritative: untrustedCloud,
            localObservation: EngineeringRepositoryObservation(root: root, currentBranch: "main", currentHead: head, currentStatusDigest: digest, status: .fresh, reason: "fresh local readback"),
        )
        #expect(untrustedResult.localReality.status == .notProven)
        #expect(untrustedResult.evidenceCeiling.value == EngineeringReadbackClaimLevel.partialRepoEvidence.rawValue)
        #expect(untrustedResult.evidenceCeiling.status != .fresh)
    }
}
