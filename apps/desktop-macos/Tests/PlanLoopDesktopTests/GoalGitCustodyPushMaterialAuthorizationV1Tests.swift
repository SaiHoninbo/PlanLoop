import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite(.serialized)
struct GoalGitCustodyPushMaterialAuthorizationV1Tests {
    @Test @MainActor
    func missingOrMismatchedPushAuthorizationNeverTakesGrantOrInvokesAdapter() async throws {
        let now = Self.now
        let binding = Self.binding()
        let preview = Self.pushGrant(expiresAt: Self.timestamp(now.addingTimeInterval(600)))
        let backend = MaterialAuthorizationBackendStub(now: now)
        let capability = Self.capability(now: now)
        var takeGrantCount = 0
        var adapterCount = 0

        await #expect(throws: GoalGitCustodyPushMaterialAuthorizationError.missingAuthorization) {
            try await GoalGitCustodyPushMaterialAuthorizationV1.run(
                readback: nil,
                binding: binding,
                previewGrant: preview,
                capability: capability,
                backend: backend,
                now: now,
                takeGrant: {
                    takeGrantCount += 1
                    return preview
                },
                invokeAdapter: { _, _ in
                    adapterCount += 1
                    return true
                },
            )
        }

        let wrongTarget = Self.readback(now: now, targetDigest: String(repeating: "9", count: 64))
        await #expect(throws: GoalGitCustodyPushMaterialAuthorizationError.authorizationMismatch) {
            try await GoalGitCustodyPushMaterialAuthorizationV1.run(
                readback: wrongTarget,
                binding: binding,
                previewGrant: preview,
                capability: capability,
                backend: backend,
                now: now,
                takeGrant: {
                    takeGrantCount += 1
                    return preview
                },
                invokeAdapter: { _, _ in
                    adapterCount += 1
                    return true
                },
            )
        }

        let rejectedReadbacks: [(MaterialAuthorizationReadback, GoalGitCustodyPushMaterialAuthorizationError)] = [
            (
                Self.readback(now: now, goalId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"),
                .authorizationMismatch,
            ),
            (Self.readback(now: now, scopeDigest: String(repeating: "8", count: 64)), .authorizationMismatch),
            (Self.readback(now: now, authorityRevision: Self.authorityRevision + 1), .authorizationMismatch),
            (Self.readback(now: now, expiresAt: Self.timestamp(now.addingTimeInterval(-1))), .authorizationExpired),
            (Self.readback(now: now, status: .consumed), .authorizationExpired),
        ]
        for (readback, expectedError) in rejectedReadbacks {
            await #expect(throws: expectedError) {
                try await GoalGitCustodyPushMaterialAuthorizationV1.run(
                    readback: readback,
                    binding: binding,
                    previewGrant: preview,
                    capability: capability,
                    backend: backend,
                    now: now,
                    takeGrant: {
                        takeGrantCount += 1
                        return preview
                    },
                    invokeAdapter: { _, _ in
                        adapterCount += 1
                        return true
                    },
                )
            }
        }

        #expect(takeGrantCount == 0)
        #expect(adapterCount == 0)
        #expect(await backend.readCount == 0)
        #expect(await backend.consumeCount == 0)
    }

    @Test @MainActor
    func exactActivePushAuthorizationIsConsumedBeforeGrantAndAdapter() async throws {
        let now = Self.now
        let binding = Self.binding()
        let preview = Self.pushGrant(expiresAt: Self.timestamp(now.addingTimeInterval(600)))
        let readback = Self.readback(now: now)
        let backend = MaterialAuthorizationBackendStub(now: now)
        let capability = Self.capability(now: now)
        var events: [String] = []

        let result = try await GoalGitCustodyPushMaterialAuthorizationV1.run(
            readback: readback,
            binding: binding,
            previewGrant: preview,
            capability: capability,
            backend: backend,
            now: now,
            takeGrant: {
                events.append("take-grant")
                return preview
            },
            invokeAdapter: { grant, consumed in
                events.append("adapter")
                return consumed.authorizes(
                    identity: binding.identity,
                    goalId: binding.goalId,
                    authorityRevision: binding.authorityRevision,
                    grant: grant,
                    now: now,
                )
            },
        )

        #expect(result)
        #expect(await backend.readCount == 1)
        #expect(await backend.consumeCount == 1)
        #expect(events == ["take-grant", "adapter"])
    }

    private static let now = Date(timeIntervalSince1970: 1_791_000_000)
    private static let goalId = "66666666-6666-4666-8666-666666666666"
    private static let organizationId = "11111111-1111-4111-8111-111111111111"
    private static let workspaceId = "22222222-2222-4222-8222-222222222222"
    private static let sessionId = "33333333-3333-4333-8333-333333333333"
    private static let deviceId = "44444444-4444-4444-8444-444444444444"
    private static let repositoryId = "55555555-5555-4555-8555-555555555555"
    private static let custodyDigest = String(repeating: "a", count: 64)
    private static let scopeDigest = String(repeating: "b", count: 64)
    private static let targetDigest = String(repeating: "c", count: 64)
    private static let authorityRevision = 7

    private static func binding() -> GoalGitCustodyPushAuthorizationBindingV1 {
        let terminal = DesktopVerifiedTerminalExecutionContext(
            organizationId: organizationId,
            workspaceId: workspaceId,
            sessionId: sessionId,
            membershipId: "77777777-7777-4777-8777-777777777777",
            deviceId: deviceId,
            intentId: "intent-1",
            repositoryId: repositoryId,
            goalId: goalId,
            goalVersionId: "88888888-8888-4888-8888-888888888888",
            repositoryBindingId: "repository-binding-1",
            authorityRevision: authorityRevision,
            engineeringExecutionJobId: "99999999-9999-4999-8999-999999999999",
            executionRunId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            writerLeaseId: "lease-1",
            writerEpoch: 2,
            writerFencingToken: 3,
            expectedHead: String(repeating: "d", count: 40),
            terminalProofDigest: String(repeating: "e", count: 64),
            terminalStatus: "COMPLETED",
            canonicalHead: String(repeating: "d", count: 40),
            changedPathsDigest: String(repeating: "f", count: 64),
            candidateContentDigest: String(repeating: "1", count: 64),
            repositoryObservation: nil,
            workspaceObservation: nil,
            retainedAt: timestamp(now),
        )
        let preview = pushGrant(expiresAt: timestamp(now.addingTimeInterval(600)))
        return GoalGitCustodyPushAuthorizationBindingV1(
            identity: GoalGitCustodyPushAuthorizationIdentityV1(
                targetDigest: targetDigest,
                scopeDigest: scopeDigest,
            ),
            terminalContext: terminal,
            grant: preview,
        )
    }

    private static func readback(
        now: Date,
        operation: MaterialApprovalOperation = .push,
        goalId: String = goalId,
        scopeDigest: String = scopeDigest,
        targetDigest: String? = targetDigest,
        authorityRevision: Int = authorityRevision,
        status: MaterialAuthorizationStatus = .active,
        expiresAt: String? = nil,
        planDigest: String? = nil,
    ) -> MaterialAuthorizationReadback {
        MaterialAuthorizationReadback(
            contractVersion: 1,
            approvalRef: "approval-push-1",
            goalId: goalId,
            operation: operation,
            scopeDigest: scopeDigest,
            targetDigest: targetDigest,
            planDigest: planDigest,
            authorityRevision: authorityRevision,
            approvedAt: timestamp(now),
            expiresAt: expiresAt ?? timestamp(now.addingTimeInterval(600)),
            status: status,
            replayPolicy: .singleUse,
        )
    }

    private static func capability(now: Date) -> DesktopReadonlyCapabilityGrant {
        DesktopReadonlyCapabilityGrant(
            capabilityId: "capability-1",
            sessionId: sessionId,
            token: "opaque-test-token",
            scope: .readonlyFilesystem,
            expiresAt: now.addingTimeInterval(600),
        )
    }

    private static func pushGrant(expiresAt: String) -> PushGrantStub {
        PushGrantStub(
            authorityId: "push-authority-1",
            remoteIdentity: "https://github.com/example/planloop",
            ref: "refs/heads/main",
            expectedRemoteHead: String(repeating: "d", count: 40),
            commitSha: String(repeating: "d", count: 40),
            commitTree: String(repeating: "2", count: 40),
            expiresAt: expiresAt,
        )
    }

    private static func timestamp(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        return formatter.string(from: date)
    }
}

private struct PushGrantStub: GoalGitCustodyPushGrantV1 {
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

private actor MaterialAuthorizationBackendStub: DesktopMaterialAuthorizationCloudAPI {
    private let now: Date
    private(set) var readCount = 0
    private(set) var consumeCount = 0

    init(now: Date) { self.now = now }

    func read(
        capability: DesktopReadonlyCapabilityGrant,
        owner: DesktopMaterialAuthorizationOwnerContext,
        expectation: DesktopMaterialAuthorizationExpectation,
    ) async throws -> OwnerCapabilityProtocolV1.MaterialAuthorizationGrant? {
        readCount += 1
        guard expectation.operation == "PUSH",
              expectation.goalId == "66666666-6666-4666-8666-666666666666",
              expectation.scopeDigest == String(repeating: "b", count: 64),
              expectation.targetDigest == String(repeating: "c", count: 64),
              expectation.authorityRevision == 7,
              owner.sessionId == capability.sessionId else { return nil }
        return grant(status: .active, consumptionRef: nil, consumedBy: nil, consumedAt: nil)
    }

    func consume(
        capability: DesktopReadonlyCapabilityGrant,
        owner: DesktopMaterialAuthorizationOwnerContext,
        expectation: DesktopMaterialAuthorizationExpectation,
        consumptionRef: String,
        consumedBy: String,
    ) async throws -> OwnerCapabilityProtocolV1.MaterialAuthorizationGrant {
        consumeCount += 1
        return grant(
            status: .consumed,
            consumptionRef: consumptionRef,
            consumedBy: consumedBy,
            consumedAt: Self.timestamp(now),
        )
    }

    private func grant(
        status: OwnerCapabilityProtocolV1.MaterialAuthorizationGrant.Status,
        consumptionRef: String?,
        consumedBy: String?,
        consumedAt: String?,
    ) -> OwnerCapabilityProtocolV1.MaterialAuthorizationGrant {
        OwnerCapabilityProtocolV1.MaterialAuthorizationGrant(
            contractVersion: 1,
            approvalRef: "approval-push-1",
            goalId: "66666666-6666-4666-8666-666666666666",
            operation: "PUSH",
            scopeDigest: String(repeating: "b", count: 64),
            targetDigest: String(repeating: "c", count: 64),
            planDigest: nil,
            authorityRevision: 7,
            approvedAt: Self.timestamp(now),
            expiresAt: Self.timestamp(now.addingTimeInterval(600)),
            status: status,
            replayPolicy: .singleUse,
            replayCount: 0,
            lastReplayedAt: nil,
            consumedAt: consumedAt,
            consumedBy: consumedBy,
            consumptionRef: consumptionRef,
        )
    }

    private static func timestamp(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        return formatter.string(from: date)
    }
}
