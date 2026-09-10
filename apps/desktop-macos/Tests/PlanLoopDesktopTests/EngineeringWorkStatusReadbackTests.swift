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
}
