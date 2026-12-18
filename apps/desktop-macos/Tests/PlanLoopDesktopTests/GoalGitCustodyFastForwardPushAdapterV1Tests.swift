import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite(.serialized)
struct GoalGitCustodyFastForwardPushAdapterV1Tests {
    @Test
    func exactPushPlanBindsTheGrantedCommitRefAndExpectedRemoteHead() throws {
        let expectedRemoteHead = String(repeating: "b", count: 40)
        let args = try GoalGitCustodyFastForwardPushAdapterV1.exactPushArguments(
            commitSha: String(repeating: "a", count: 40),
            ref: "refs/heads/main",
            expectedRemoteHead: expectedRemoteHead,
        )
        #expect(args == ["push", "--porcelain", "--no-follow-tags", "--recurse-submodules=no",
                         "--force-with-lease=refs/heads/main:\(expectedRemoteHead)", "origin", "\(String(repeating: "a", count: 40)):refs/heads/main"])
        #expect(!args.contains(where: { $0.hasPrefix("+") }))
        #expect(!args.contains(where: { $0.contains("@")}))
    }

    @Test
    func exactPushPlanRejectsRevisionExpressionsAndUnsafeRefs() {
        #expect(throws: GoalGitCustodyFastForwardPushAdapterV1Error.repositoryMismatch) {
            try GoalGitCustodyFastForwardPushAdapterV1.exactPushArguments(
                commitSha: "HEAD~1",
                ref: "refs/heads/main",
                expectedRemoteHead: String(repeating: "b", count: 40),
            )
        }
        #expect(throws: GoalGitCustodyFastForwardPushAdapterV1Error.repositoryMismatch) {
            try GoalGitCustodyFastForwardPushAdapterV1.exactPushArguments(
                commitSha: String(repeating: "a", count: 40),
                ref: "refs/heads/main..other",
                expectedRemoteHead: String(repeating: "b", count: 40),
            )
        }
        #expect(throws: GoalGitCustodyFastForwardPushAdapterV1Error.repositoryMismatch) {
            try GoalGitCustodyFastForwardPushAdapterV1.exactPushArguments(
                commitSha: String(repeating: "a", count: 40),
                ref: "refs/heads/main@{1}",
                expectedRemoteHead: String(repeating: "b", count: 40),
            )
        }
        #expect(throws: GoalGitCustodyFastForwardPushAdapterV1Error.repositoryMismatch) {
            try GoalGitCustodyFastForwardPushAdapterV1.exactPushArguments(
                commitSha: String(repeating: "a", count: 40),
                ref: "refs/heads/main",
                expectedRemoteHead: "HEAD",
            )
        }
    }

    @Test
    func pushPreflightRequiresTheRemoteHeadInObservedLocalAncestry() {
        let expected = String(repeating: "b", count: 40)
        #expect(GoalGitCustodyFastForwardPushAdapterV1.isAncestor(expected, in: [String(repeating: "a", count: 40), expected]))
        #expect(!GoalGitCustodyFastForwardPushAdapterV1.isAncestor(expected, in: [String(repeating: "a", count: 40)]))
    }

    @Test
    func pushPreflightRejectsExpiredAuthorityWrongRemoteOrRefAndChangedLocalCommit() throws {
        let now = ISO8601DateFormatter().date(from: "2026-10-04T12:00:00Z")!
        #expect(throws: GoalGitCustodyFastForwardPushAdapterV1Error.authorityExpired) {
            try GoalGitCustodyFastForwardPushAdapterV1.validateExpiry("2026-10-04T11:59:59Z", now: now)
        }
        #expect(throws: GoalGitCustodyFastForwardPushAdapterV1Error.repositoryMismatch) {
            try GoalGitCustodyFastForwardPushAdapterV1.validateRepositoryBinding(
                remoteIdentity: "https://github.com/other/repo",
                registeredBranch: "main",
                grantRemoteIdentity: "https://github.com/example/repo",
                grantRef: "refs/heads/main",
                expectedRemoteHead: String(repeating: "a", count: 40),
            )
        }
        #expect(throws: GoalGitCustodyFastForwardPushAdapterV1Error.repositoryMismatch) {
            try GoalGitCustodyFastForwardPushAdapterV1.validateRepositoryBinding(
                remoteIdentity: "https://github.com/example/repo",
                registeredBranch: "main",
                grantRemoteIdentity: "https://github.com/example/repo",
                grantRef: "refs/heads/release",
                expectedRemoteHead: String(repeating: "a", count: 40),
            )
        }
        #expect(throws: GoalGitCustodyFastForwardPushAdapterV1Error.localCommitChanged) {
            try GoalGitCustodyFastForwardPushAdapterV1.validateLocalCommit(
                actualSha: String(repeating: "b", count: 40),
                actualTree: String(repeating: "c", count: 40),
                expectedSha: String(repeating: "a", count: 40),
                expectedTree: String(repeating: "c", count: 40),
            )
        }
    }

    @Test
    func exactPushUsesOnlyTheMockRunnerAndRejectsItsFailure() throws {
        let sha = String(repeating: "a", count: 40)
        let expectedRemoteHead = String(repeating: "b", count: 40)
        let directory = URL(fileURLWithPath: "/private/tmp/mock-goal-worktree", isDirectory: true)
        let runner = PushRunnerStub(exitStatus: 0)
        try GoalGitCustodyFastForwardPushAdapterV1.executeExactPush(
            commitSha: sha,
            ref: "refs/heads/main",
            expectedRemoteHead: expectedRemoteHead,
            workingDirectory: directory,
            commandRunner: runner,
        )
        #expect(runner.callCount == 1)
        #expect(runner.lastWorkingDirectory == directory)
        #expect(runner.lastArguments == ["push", "--porcelain", "--no-follow-tags", "--recurse-submodules=no",
                                         "--force-with-lease=refs/heads/main:\(expectedRemoteHead)", "origin", "\(sha):refs/heads/main"])

        let rejectingRunner = PushRunnerStub(exitStatus: 1)
        #expect(throws: GoalGitCustodyFastForwardPushAdapterV1Error.gitCommandFailed) {
            try GoalGitCustodyFastForwardPushAdapterV1.executeExactPush(
                commitSha: sha,
                ref: "refs/heads/main",
                expectedRemoteHead: expectedRemoteHead,
                workingDirectory: directory,
                commandRunner: rejectingRunner,
            )
        }
        #expect(rejectingRunner.callCount == 1)
    }

    @Test
    func pushPreflightRejectsChangedRemoteHeadAndStaleObservation() throws {
        let now = ISO8601DateFormatter().date(from: "2026-10-04T12:00:02Z")!
        let grant = GrantStub(
            authorityId: "00000000-0000-4000-8000-000000000101",
            remoteIdentity: "https://github.com/example/repo",
            ref: "refs/heads/main",
            expectedRemoteHead: String(repeating: "b", count: 40),
            commitSha: String(repeating: "a", count: 40),
            commitTree: String(repeating: "c", count: 40),
            expiresAt: "2026-10-04T12:05:00Z",
        )
        let observation = GoalGitCustodyRemoteObservationV1(
            registeredRemoteIdentity: grant.remoteIdentity,
            registeredBranch: "main",
            registeredRef: grant.ref,
            canonicalHead: grant.commitSha,
            remoteHead: String(repeating: "d", count: 40),
            remoteObservedAt: "2026-10-04T12:00:01Z",
            canonicalAncestors: [grant.commitSha, grant.expectedRemoteHead],
            remoteAncestors: [],
            uniqueCommits: [grant.commitSha],
            remoteContainment: .notProven,
            integrationContainment: .notProven,
        )
        #expect(throws: GoalGitCustodyFastForwardPushAdapterV1Error.remoteHeadChanged) {
            try GoalGitCustodyFastForwardPushAdapterV1.validateRemoteObservation(observation, grant: grant, now: now)
        }
        let stale = GoalGitCustodyRemoteObservationV1(
            registeredRemoteIdentity: grant.remoteIdentity,
            registeredBranch: "main",
            registeredRef: grant.ref,
            canonicalHead: grant.commitSha,
            remoteHead: grant.expectedRemoteHead,
            remoteObservedAt: "2026-10-04T11:59:56Z",
            canonicalAncestors: [grant.commitSha, grant.expectedRemoteHead],
            remoteAncestors: [],
            uniqueCommits: [grant.commitSha],
            remoteContainment: .notProven,
            integrationContainment: .notProven,
        )
        #expect(throws: GoalGitCustodyFastForwardPushAdapterV1Error.remoteObservationStale) {
            try GoalGitCustodyFastForwardPushAdapterV1.validateRemoteObservation(stale, grant: grant, now: now)
        }
    }

    @Test
    func pushPreflightRechecksGrantExpiryAfterRemoteObservationBeforeGit() throws {
        let grant = GrantStub(
            authorityId: "00000000-0000-4000-8000-000000000101",
            remoteIdentity: "https://github.com/example/repo",
            ref: "refs/heads/main",
            expectedRemoteHead: String(repeating: "b", count: 40),
            commitSha: String(repeating: "a", count: 40),
            commitTree: String(repeating: "c", count: 40),
            expiresAt: "2026-10-04T12:00:01Z",
        )
        let observation = GoalGitCustodyRemoteObservationV1(
            registeredRemoteIdentity: grant.remoteIdentity,
            registeredBranch: "main",
            registeredRef: grant.ref,
            canonicalHead: grant.commitSha,
            remoteHead: grant.expectedRemoteHead,
            remoteObservedAt: "2026-10-04T12:00:00Z",
            canonicalAncestors: [grant.commitSha, grant.expectedRemoteHead],
            remoteAncestors: [grant.expectedRemoteHead],
            uniqueCommits: [grant.commitSha],
            remoteContainment: .notProven,
            integrationContainment: .notProven,
        )
        var currentTime = ISO8601DateFormatter().date(from: "2026-10-04T12:00:00Z")!
        let expiredAfterObservation = ISO8601DateFormatter().date(from: "2026-10-04T12:00:02Z")!
        var observationCount = 0
        var gitPushCount = 0

        #expect(throws: GoalGitCustodyFastForwardPushAdapterV1Error.authorityExpired) {
            try GoalGitCustodyFastForwardPushAdapterV1.executeAuthorizedPushAfterFreshRemoteObservation(
                grant: grant,
                now: { currentTime },
                remoteObservation: {
                    observationCount += 1
                    currentTime = expiredAfterObservation
                    return observation
                },
                executePush: { _, _ in gitPushCount += 1 },
            )
        }
        #expect(observationCount == 1)
        #expect(gitPushCount == 0)
    }

    @Test
    func cloudGrantConsumptionIsOneShotAndProcessMemoryOnly() throws {
        let consumer = GoalGitCustodyPushAuthorityConsumptionV1()
        let id = "00000000-0000-4000-8000-000000000101"
        try consumer.consume(id, now: Date())
        #expect(throws: GoalGitCustodyFastForwardPushAdapterV1Error.authorityConsumed) {
            try consumer.consume(id, now: Date())
        }
    }

    @Test
    func postPushObservationRequiresFreshDerivedContainmentAndExactCommit() throws {
        let pushed = String(repeating: "a", count: 40)
        let before = String(repeating: "b", count: 40)
        let tree = String(repeating: "c", count: 40)
        let completedAt = ISO8601DateFormatter().date(from: "2026-10-04T12:00:00Z")!
        let now = completedAt.addingTimeInterval(2)
        let push = GoalGitCustodyPushResultV1(
            authorityId: "00000000-0000-4000-8000-000000000101",
            remoteIdentity: "https://github.com/example/repo",
            ref: "refs/heads/main",
            expectedRemoteHead: before,
            pushedCommit: pushed,
            observedRemoteHeadBeforePush: before,
            completedAt: completedAt,
        )
        let facts = Self.facts(commit: pushed, tree: tree)
        let observation = GoalGitCustodyRemoteObservationV1(
            registeredRemoteIdentity: push.remoteIdentity,
            registeredBranch: "main",
            registeredRef: push.ref,
            canonicalHead: pushed,
            remoteHead: pushed,
            remoteObservedAt: "2026-10-04T12:00:01.000Z",
            canonicalAncestors: [pushed, before],
            remoteAncestors: [pushed, before],
            uniqueCommits: [],
            remoteContainment: .proven,
            integrationContainment: .proven,
        )

        let composed = try GoalGitCustodyPostPushObservationV1.compose(
            pushResult: push,
            remoteObservation: observation,
            currentFacts: facts,
            now: now,
        )
        #expect(composed.observation.remoteHead == pushed)
        #expect(composed.observation.remoteContainment == "PROVEN")
        #expect(composed.observation.integrationContainment == "PROVEN")
        #expect(composed.requestId != facts.requestId)
        #expect(composed.nonce != facts.nonce)
        #expect(UUID(uuidString: composed.requestId) != nil)
        #expect(UUID(uuidString: composed.nonce) != nil)
        #expect(composed.issuedAt == "2026-10-04T12:00:02.000Z")
        #expect(composed.terminalProofDigest == facts.terminalProofDigest)

        let uncertain = GoalGitCustodyRemoteObservationV1(
            registeredRemoteIdentity: observation.registeredRemoteIdentity,
            registeredBranch: observation.registeredBranch,
            registeredRef: observation.registeredRef,
            canonicalHead: observation.canonicalHead,
            remoteHead: observation.remoteHead,
            remoteObservedAt: observation.remoteObservedAt,
            canonicalAncestors: observation.canonicalAncestors,
            remoteAncestors: observation.remoteAncestors,
            uniqueCommits: observation.uniqueCommits,
            remoteContainment: .proven,
            integrationContainment: .notProven,
        )
        #expect(throws: GoalGitCustodyPostPushObservationV1Error.containmentNotProven) {
            try GoalGitCustodyPostPushObservationV1.compose(
                pushResult: push,
                remoteObservation: uncertain,
                currentFacts: facts,
                now: now,
            )
        }

        let stale = GoalGitCustodyRemoteObservationV1(
            registeredRemoteIdentity: observation.registeredRemoteIdentity,
            registeredBranch: observation.registeredBranch,
            registeredRef: observation.registeredRef,
            canonicalHead: observation.canonicalHead,
            remoteHead: observation.remoteHead,
            remoteObservedAt: "2026-10-04T11:59:59.000Z",
            canonicalAncestors: observation.canonicalAncestors,
            remoteAncestors: observation.remoteAncestors,
            uniqueCommits: observation.uniqueCommits,
            remoteContainment: .proven,
            integrationContainment: .proven,
        )
        #expect(throws: GoalGitCustodyPostPushObservationV1Error.observationNotFresh) {
            try GoalGitCustodyPostPushObservationV1.compose(
                pushResult: push,
                remoteObservation: stale,
                currentFacts: facts,
                now: now,
            )
        }
    }

    @Test
    func postPushReceiptMustAdvanceTheSameCustodyIntoAnAllowedState() throws {
        let custodyId = "00000000-0000-4000-8000-000000000102"
        let prior = try Self.receipt(
            custodyId: custodyId,
            revisionId: "00000000-0000-4000-8000-000000000103",
            revision: 2,
            state: "COMMITTED",
            decisionDigest: String(repeating: "d", count: 64),
        )
        let accepted = try Self.receipt(
            custodyId: custodyId,
            revisionId: "00000000-0000-4000-8000-000000000104",
            revision: 3,
            state: "INTEGRATION_PROVEN",
            decisionDigest: String(repeating: "e", count: 64),
        )
        let wrongCustody = try Self.receipt(
            custodyId: "00000000-0000-4000-8000-000000000105",
            revisionId: "00000000-0000-4000-8000-000000000106",
            revision: 3,
            state: "PUSH_OBSERVED",
            decisionDigest: String(repeating: "e", count: 64),
        )
        let wrongState = try Self.receipt(
            custodyId: custodyId,
            revisionId: "00000000-0000-4000-8000-000000000107",
            revision: 3,
            state: "COMMITTED",
            decisionDigest: String(repeating: "e", count: 64),
        )
        #expect(GoalGitCustodyPostPushObservationV1.isPostPushReceipt(accepted, priorReceipt: prior))
        #expect(!GoalGitCustodyPostPushObservationV1.isPostPushReceipt(wrongCustody, priorReceipt: prior))
        #expect(!GoalGitCustodyPostPushObservationV1.isPostPushReceipt(wrongState, priorReceipt: prior))
    }

    private static func facts(commit: String, tree: String) -> GoalGitCustodyObservationV1Facts {
        let digest = String(repeating: "d", count: 64)
        return GoalGitCustodyObservationV1Facts(
            organizationId: "org-1",
            workspaceId: "workspace-1",
            sessionId: "session-1",
            deviceId: "device-1",
            intentId: "intent-1",
            repositoryId: "repository-1",
            goalId: "goal-1",
            goalVersionId: "goal-version-1",
            repositoryBindingId: "binding-1",
            branch: "main",
            head: commit,
            statusDigest: digest,
            worktreeIdentity: ExecutionAdmissionObservationV1WorktreeIdentity(
                pathDigest: digest,
                device: "1",
                inode: "2",
                locationRevision: 1,
            ),
            requestId: "00000000-0000-4000-8000-000000000108",
            nonce: "post-push-nonce-123456",
            issuedAt: "2026-10-04T12:00:00.000Z",
            engineeringExecutionJobId: "00000000-0000-4000-8000-000000000109",
            executionRunId: "00000000-0000-4000-8000-000000000110",
            writerLeaseId: "00000000-0000-4000-8000-000000000111",
            terminalProofDigest: digest,
            custodyRevision: 1,
            baselineCommit: String(repeating: "b", count: 40),
            expectedCommitTreeOid: String(repeating: "c", count: 40),
            escrowDigest: digest,
            diffSha256: digest,
            changedPathsDigest: digest,
            observation: GoalGitCustodyObservationV1Observation(
                branchRef: "refs/heads/main",
                worktreeStatusDigest: digest,
                worktreeState: "CLEAN",
                indexState: "EMPTY",
                currentHead: commit,
                canonicalHead: commit,
                remoteHead: nil,
                committedSha: commit,
                commitTree: tree,
                expectedParent: String(repeating: "b", count: 40),
                canonicalAncestors: [commit],
                remoteAncestors: [],
                uniqueCommits: [commit],
                changedPaths: ["Sources/example.swift"],
                changedPathsDigest: digest,
                currentCandidateBytesDigest: digest,
                escrowBytesDigest: digest,
                escrowStorageClass: "EXTERNAL_DURABLE",
                escrowManifestDigest: digest,
                remoteObservedAt: nil,
                integrationContainment: "UNKNOWN",
                remoteContainment: "UNKNOWN",
                retirementObservedAt: nil,
                retirementReferenceDigest: nil,
            ),
        )
    }

    private static func receipt(
        custodyId: String,
        revisionId: String,
        revision: Int,
        state: String,
        decisionDigest: String,
    ) throws -> GoalGitCustodyObservationCloudReadback {
        let data = try JSONSerialization.data(withJSONObject: [
            "custodyId": custodyId,
            "revisionId": revisionId,
            "revision": revision,
            "state": state,
            "decisionDigest": decisionDigest,
        ])
        return try JSONDecoder().decode(GoalGitCustodyObservationCloudReadback.self, from: data)
    }

    private struct GrantStub: GoalGitCustodyPushGrantV1 {
        let authorityId: String
        let remoteIdentity: String
        let ref: String
        let expectedRemoteHead: String
        let commitSha: String
        let commitTree: String
        let expiresAt: String

        func matches(
            receipt: GoalGitCustodyObservationCloudReadback,
            preparedRequest: PreparedGoalGitCustodyObservationRequest,
            facts: GoalGitCustodyObservationV1Facts,
            acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
            terminalContext: DesktopVerifiedTerminalExecutionContext,
            now: Date,
        ) -> Bool { true }
    }

    private final class PushRunnerStub: GoalGitCustodyPushGitCommandRunningV1, @unchecked Sendable {
        let exitStatus: Int32
        private(set) var callCount = 0
        private(set) var lastArguments: [String] = []
        private(set) var lastWorkingDirectory: URL?

        init(exitStatus: Int32) { self.exitStatus = exitStatus }

        func run(arguments: [String], workingDirectory: URL) throws -> GoalGitCustodyLocalGitCommandResultV1 {
            callCount += 1
            lastArguments = arguments
            lastWorkingDirectory = workingDirectory
            return GoalGitCustodyLocalGitCommandResultV1(exitStatus: exitStatus, standardOutput: Data())
        }
    }
}
