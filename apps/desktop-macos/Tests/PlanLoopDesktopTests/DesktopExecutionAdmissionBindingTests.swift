import Foundation
import Testing
@testable import PlanLoopDesktop

struct DesktopExecutionAdmissionBindingTests {
    @Test
    func ambiguousLeaseStopsHeartbeatClaimsForTheSameSessionOnly() {
        let authority = Self.authority()
        var hold = DesktopAutomaticExecutionRetryHold()
        var claims = 0

        for _ in 0..<5 {
            guard !hold.blocks(authority) else { continue }
            claims += 1
            hold.record(CloudDeviceClientError.rejectedWithCode(409, "WRITER_LEASE_LEDGER_ORDER_AMBIGUOUS"), for: authority)
        }
        #expect(claims == 1)
        #expect(hold.blocks(authority))
        #expect(hold.blocks(nil))
        #expect(!hold.blocks(Self.authority(sessionId: "new-session")))
    }

    @Test
    func unrelatedOrUnspecifiedCloudErrorsDoNotLatchTheSession() {
        let authority = Self.authority()
        var hold = DesktopAutomaticExecutionRetryHold()
        let unspecified = hold.record(CloudDeviceClientError.rejected(409), for: authority)
        let otherConflict = hold.record(CloudDeviceClientError.rejectedWithCode(409, "OTHER_CONFLICT"), for: authority)
        let wrongStatus = hold.record(CloudDeviceClientError.rejectedWithCode(503, "WRITER_LEASE_LEDGER_ORDER_AMBIGUOUS"), for: authority)
        #expect(!unspecified)
        #expect(!otherConflict)
        #expect(!wrongStatus)
        #expect(!hold.blocks(authority))
        #expect(!hold.blocks(nil))
    }

    @Test
    func terminalReleaseProtocolPreservesCandidateDigestAndRejectsMalformedValues() throws {
        let now = Date(timeIntervalSince1970: 1_791_000_000)
        let formatter = ISO8601DateFormatter()
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let candidateDigest = String(repeating: "f", count: 64)
        let identity: [String: Any] = [
            "bindingId": "binding-1",
            "admissionRequestId": "11111111-1111-4111-8111-111111111111",
            "workspaceId": "22222222-2222-4222-8222-222222222222",
            "sessionId": "33333333-3333-4333-8333-333333333333",
            "deviceId": "44444444-4444-4444-8444-444444444444",
            "repositoryId": "55555555-5555-4555-8555-555555555555",
            "goalId": "66666666-6666-4666-8666-666666666666",
            "authorityRevision": 3,
            "executionRunId": "run-1",
            "goalVersionId": "77777777-7777-4777-8777-777777777777",
            "planVersionId": "88888888-8888-4888-8888-888888888888",
            "repositoryBindingId": "repository-binding-1",
            "leaseId": "lease-1",
            "scopeDigest": String(repeating: "e", count: 64),
            "expectedHead": String(repeating: "a", count: 40),
            "epoch": 4,
            "fencingToken": 5,
        ]
        let terminalProof: [String: Any] = [
            "threadId": "thread-1",
            "turnId": "turn-1",
            "status": "completed",
            "expectedLeaseDigest": String(repeating: "b", count: 64),
            "terminalProofDigest": String(repeating: "c", count: 64),
            "canonicalHead": String(repeating: "a", count: 40),
            "changedPathsDigest": String(repeating: "d", count: 64),
            "testSummary": NSNull(),
            "buildSummary": NSNull(),
            "candidateContentDigest": candidateDigest,
        ]

        func encodedRequest(terminalProof: [String: Any]) throws -> Data {
            try JSONSerialization.data(withJSONObject: [
                "protocolVersion": 2,
                "requestId": "99999999-9999-4999-8999-999999999999",
                "operation": "execution.authority.release",
                "requestedAt": formatter.string(from: now.addingTimeInterval(-1)),
                "requestExpiresAt": formatter.string(from: now.addingTimeInterval(10)),
                "identity": identity,
                "terminalProof": terminalProof,
            ])
        }

        let decoded = try DesktopExecutionOwnerProtocolV2.decodeRequest(encodedRequest(terminalProof: terminalProof), now: now)
        #expect(decoded.terminalProof?.candidateContentDigest == candidateDigest)

        var releaseRevisionClaim = terminalProof
        releaseRevisionClaim["integrationCustodyRevision"] = 9
        #expect(throws: DesktopExecutionOwnerProtocolV2.ParseError.self) {
            try DesktopExecutionOwnerProtocolV2.decodeRequest(encodedRequest(terminalProof: releaseRevisionClaim), now: now)
        }

        var workspaceProof = terminalProof
        workspaceProof["workspaceObservation"] = [
            "branchRef": "goal/run-1",
            "worktreeStatusDigest": String(repeating: "1", count: 64),
            "worktreeState": "DIRTY",
            "indexState": "EMPTY",
            "currentHead": String(repeating: "a", count: 40),
            "workspaceIdentity": [
                "pathDigest": String(repeating: "2", count: 64),
                "device": "1",
                "inode": "42",
            ],
        ]
        let workspaceDecoded = try DesktopExecutionOwnerProtocolV2.decodeRequest(encodedRequest(terminalProof: workspaceProof), now: now)
        #expect(workspaceDecoded.terminalProof?.workspaceObservation?.branchRef == "goal/run-1")
        #expect(workspaceDecoded.terminalProof?.workspaceObservation?.workspaceIdentity?.inode == "42")

        var mismatchedWorkspaceProof = workspaceProof
        mismatchedWorkspaceProof["workspaceObservation"] = [
            "branchRef": "goal/run-1",
            "worktreeStatusDigest": String(repeating: "1", count: 64),
            "worktreeState": "DIRTY",
            "indexState": "EMPTY",
            "currentHead": String(repeating: "9", count: 40),
            "workspaceIdentity": NSNull(),
        ]
        #expect(throws: DesktopExecutionOwnerProtocolV2.ParseError.self) {
            try DesktopExecutionOwnerProtocolV2.decodeRequest(encodedRequest(terminalProof: mismatchedWorkspaceProof), now: now)
        }

        var malformedProof = terminalProof
        malformedProof["candidateContentDigest"] = "not-a-sha256"
        #expect(throws: DesktopExecutionOwnerProtocolV2.ParseError.self) {
            try DesktopExecutionOwnerProtocolV2.decodeRequest(encodedRequest(terminalProof: malformedProof), now: now)
        }

        var legacyProof = terminalProof
        legacyProof.removeValue(forKey: "candidateContentDigest")
        let legacy = try DesktopExecutionOwnerProtocolV2.decodeRequest(encodedRequest(terminalProof: legacyProof), now: now)
        #expect(legacy.terminalProof?.candidateContentDigest == nil)
    }

    @Test
    func successorDispatchRequiresCloudVerifiedRootAndExactOwner() throws {
        let now = Date()
        let authority = Self.authorityForTrustedIntent()
        let owner = try #require(DesktopCompanionOwnerBinding(
            authority: authority,
            readback: Self.ownerReadback(authority: authority, now: now),
            now: now,
        ))
        func job(intent: String, root: String?, repository: String? = nil) -> EngineeringExecutionJobClaim {
            EngineeringExecutionJobClaim(
                jobId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                intentId: intent,
                intentRevisionId: "revision-1",
                goalId: owner.goalId,
                goalVersionId: owner.goalVersionId,
                repositoryId: repository ?? owner.repositoryId,
                repositoryBindingId: owner.goalRepoBindingId,
                deviceId: owner.deviceId,
                executionRunId: nil,
                requestedPaths: ["Sources/Feature.swift"],
                status: "CLAIMED",
                createdAt: "2026-09-30T00:00:00Z",
                claimedAt: "2026-09-30T00:00:01Z",
                successorRootIntentId: root,
            )
        }
        func matches(_ job: EngineeringExecutionJobClaim) -> Bool {
            DesktopAutomaticExecutionDispatchPolicy.matches(
                job: job, ownerBinding: owner, authority: authority, intentId: "intent-1",
            )
        }

        #expect(matches(job(intent: "successor-1", root: "intent-1")))
        #expect(!matches(job(intent: "successor-1", root: nil)))
        #expect(!matches(job(intent: "successor-1", root: "other-root")))
        #expect(!matches(job(intent: "intent-1", root: "intent-1")))
        #expect(!matches(job(intent: "successor-1", root: "intent-1", repository: "other-repository")))
    }

    @Test
    func firstJobDispatchUsesOnlyThePathsInTheAuthoritativeLease() throws {
        let approval = ["Tests/FeatureTests.swift"]
        let requested = ["Sources/Feature.swift"] + approval
        let authority = Self.authorityForTrustedIntent()
        let job = EngineeringExecutionJobClaim(
            jobId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            intentId: "intent-1",
            intentRevisionId: "intent-revision-1",
            goalId: try #require(authority.goalId),
            goalVersionId: try #require(authority.goalVersionId),
            repositoryId: try #require(authority.repositoryId),
            repositoryBindingId: try #require(authority.goalRepoBindingId),
            deviceId: authority.deviceId,
            executionRunId: nil,
            requestedPaths: requested,
            status: "CLAIMED",
            createdAt: "2026-09-30T00:00:00Z",
            claimedAt: "2026-09-30T00:00:01Z",
            successorRootIntentId: nil,
        )
        let now = Date()
        let receipt = try Self.admissionReadback(
            now: now, leaseRepositoryBindingId: job.repositoryBindingId, leaseOwnerId: job.deviceId,
            engineeringExecutionJobId: job.jobId, allowedRelativePaths: approval,
        )
        #expect(DesktopCompanionOwnerBinding(authority: authority, admitted: receipt, job: job, now: now) != nil)
        #expect(DesktopAutomaticExecutionDispatchPolicy.executionPaths(for: job, leasePaths: approval) == approval)
        #expect(DesktopAutomaticExecutionDispatchPolicy.executionPaths(for: job, leasePaths: requested) == requested)
        for paths in [[], ["Tests/Other.swift"], approval + ["Sources"], ["Tests/FeatureTests.swift/nested.swift"]] {
            #expect(DesktopAutomaticExecutionDispatchPolicy.executionPaths(for: job, leasePaths: paths) == nil)
        }
        #expect(job.requestedPaths == requested)
    }

    @Test
    func automaticDispatchRequiresOneExactClaimedJobBeforeItsFirstRun() throws {
        let now = Date()
        let authority = Self.authorityForTrustedIntent()
        let owner = try #require(DesktopCompanionOwnerBinding(
            authority: authority,
            readback: Self.ownerReadback(authority: authority, now: now),
            now: now,
        ))
        let jobId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        let job = EngineeringExecutionJobClaim(
            jobId: jobId,
            intentId: "intent-1",
            intentRevisionId: "intent-revision-1",
            goalId: owner.goalId,
            goalVersionId: owner.goalVersionId,
            repositoryId: owner.repositoryId,
            repositoryBindingId: owner.goalRepoBindingId,
            deviceId: owner.deviceId,
            executionRunId: nil,
            requestedPaths: ["Sources/Feature.swift"],
            status: "CLAIMED",
            createdAt: "2026-09-30T00:00:00Z",
            claimedAt: "2026-09-30T00:00:01Z",
            successorRootIntentId: nil,
        )

        let receipt = try Self.admissionReadback(
            now: now, leaseRepositoryBindingId: job.repositoryBindingId, leaseOwnerId: job.deviceId,
            engineeringExecutionJobId: job.jobId, allowedRelativePaths: job.requestedPaths,
        )
        let firstOwner = try #require(DesktopCompanionOwnerBinding(authority: authority, admitted: receipt, job: job, now: now))
        #expect(firstOwner.writerLeaseId == receipt.writerLease.leaseId)
        #expect(firstOwner.writerEpoch == receipt.writerLease.epoch)
        #expect(firstOwner.writerFencingToken == receipt.writerLease.fencingToken)
        #expect(DesktopExecutionAdmissionBinding(ownerBinding: firstOwner, readback: receipt, now: now) != nil)
        let wrongReceipt = try Self.admissionReadback(
            now: now, leaseRepositoryBindingId: job.repositoryBindingId, leaseOwnerId: "other-device",
            engineeringExecutionJobId: job.jobId,
        )
        #expect(DesktopCompanionOwnerBinding(authority: authority, admitted: wrongReceipt, job: job, now: now) == nil)

        #expect(DesktopAutomaticExecutionDispatchPolicy.matches(
            job: job,
            ownerBinding: owner,
            authority: authority,
            intentId: "intent-1",
        ))
        #expect(!DesktopAutomaticExecutionDispatchPolicy.matches(
            job: EngineeringExecutionJobClaim(
                jobId: jobId,
                intentId: "intent-1",
                intentRevisionId: "intent-revision-1",
                goalId: owner.goalId,
                goalVersionId: owner.goalVersionId,
                repositoryId: owner.repositoryId,
                repositoryBindingId: owner.goalRepoBindingId,
                deviceId: owner.deviceId,
                executionRunId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
                requestedPaths: ["Sources/Feature.swift"],
                status: "CLAIMED",
                createdAt: "2026-09-30T00:00:00Z",
                claimedAt: "2026-09-30T00:00:01Z",
                successorRootIntentId: nil,
            ),
            ownerBinding: owner,
            authority: authority,
            intentId: "intent-1",
        ))
        #expect(!DesktopAutomaticExecutionDispatchPolicy.matches(
            job: EngineeringExecutionJobClaim(
                jobId: jobId,
                intentId: "intent-1",
                intentRevisionId: "intent-revision-1",
                goalId: owner.goalId,
                goalVersionId: owner.goalVersionId,
                repositoryId: owner.repositoryId,
                repositoryBindingId: "other-repository-binding",
                deviceId: owner.deviceId,
                executionRunId: nil,
                requestedPaths: ["Sources/Feature.swift"],
                status: "CLAIMED",
                createdAt: "2026-09-30T00:00:00Z",
                claimedAt: "2026-09-30T00:00:01Z",
                successorRootIntentId: nil,
            ),
            ownerBinding: owner,
            authority: authority,
            intentId: "intent-1",
        ))
    }

    @Test
    func projectsExactCloudLeaseIntoSeparateTokenFreeExecutionEnvelope() throws {
        let now = Date()
        let authority = Self.authority()
        let ownerReadback = Self.ownerReadback(authority: authority, now: now)
        let ownerBinding = try #require(DesktopCompanionOwnerBinding(
            authority: authority,
            readback: ownerReadback,
            now: now,
        ))
        let cloudReadback = try Self.admissionReadback(now: now)

        let binding = try #require(DesktopExecutionAdmissionBinding(
            ownerBinding: ownerBinding,
            readback: cloudReadback,
            now: now,
        ))
        let envelope = binding.bridgeEnvelope
        #expect(binding.matches(ownerBinding: ownerBinding))
        #expect(envelope["messageType"] as? String == "execution.admission.binding")
        #expect(Set(envelope.keys) == Set([
            "contractVersion", "messageType", "requestId", "ownerBindingId", "organizationId",
            "workspaceId", "sessionId", "deviceId", "repositoryId", "goalId", "goalVersionId",
            "repositoryBindingId", "authorityRevision", "scopeApprovalId", "writerLease",
        ]))
        #expect(envelope["requestId"] as? String == cloudReadback.requestId)
        #expect(envelope["ownerBindingId"] as? String == ownerBinding.bindingId)
        #expect(envelope["accessToken"] == nil)
        #expect(envelope["authorization"] == nil)
        let lease = try #require(envelope["writerLease"] as? [String: Any])
        #expect(lease["executionRunId"] as? String == cloudReadback.executionRunId)
        #expect(lease["allowedRelativePaths"] as? [String] == ["Sources/Feature.swift", "Tests/FeatureTests.swift"])
        #expect(lease["scopeDigest"] as? String == cloudReadback.scopeDigest)
        let serialized = try JSONSerialization.data(withJSONObject: envelope)
        let payload = String(decoding: serialized, as: UTF8.self).lowercased()
        #expect(payload.contains("bearer") == false)
        #expect(payload.contains("\"accesstoken\"") == false)
        #expect(payload.contains("\"capabilitytoken\"") == false)
        #expect(payload.contains("secret") == false)
    }

    @Test
    func forwardsExactCloudEngineeringExecutionJobIdentityWithoutCredentials() throws {
        let now = Date()
        let authority = Self.authority()
        let ownerBinding = try #require(DesktopCompanionOwnerBinding(
            authority: authority,
            readback: Self.ownerReadback(authority: authority, now: now),
            now: now,
        ))
        let jobId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        let cloudReadback = try Self.admissionReadback(now: now, engineeringExecutionJobId: jobId)
        let binding = try #require(DesktopExecutionAdmissionBinding(
            ownerBinding: ownerBinding,
            readback: cloudReadback,
            now: now,
        ))

        #expect(binding.engineeringExecutionJobId == jobId)
        #expect(binding.bridgeEnvelope["engineeringExecutionJobId"] as? String == jobId)
        #expect(binding.bridgeEnvelope["accessToken"] == nil)
        #expect(binding.bridgeEnvelope["authorization"] == nil)
    }

    @Test
    func rejectsCloudReadbackWhenLeaseIdentityOrScopeDigestDrifts() throws {
        let now = Date()
        let authority = Self.authority()
        let ownerBinding = try #require(DesktopCompanionOwnerBinding(
            authority: authority,
            readback: Self.ownerReadback(authority: authority, now: now),
            now: now,
        ))

        let wrongScope = try Self.admissionReadback(now: now, scopeDigest: String(repeating: "e", count: 64))
        #expect(DesktopExecutionAdmissionBinding(ownerBinding: ownerBinding, readback: wrongScope, now: now) == nil)

        let wrongRepository = try Self.admissionReadback(
            now: now,
            leaseRepositoryBindingId: "other-binding",
        )
        #expect(DesktopExecutionAdmissionBinding(ownerBinding: ownerBinding, readback: wrongRepository, now: now) == nil)
    }

    static func authority(sessionId: String = "session-1") -> DesktopIdentityAuthority {
        DesktopIdentityAuthority(
            deviceId: "device-1",
            sessionId: sessionId,
            organizationId: "organization-1",
            workspaceId: "workspace-1",
            membershipId: "membership-1",
            projectRef: "intent-1",
            deviceStatus: "ACTIVE",
            sessionStatus: "ACTIVE",
            repositoryId: "repository-1",
            activeGoalRef: "goal-ref-1",
            goalId: "goal-1",
            goalVersionId: "goal-version-1",
            goalRepoBindingId: "repository-binding-1",
            authorityRevision: 4,
            endpointIdentity: nil,
            managedRuntime: nil,
            repositoryBindings: [],
        )
    }

    static func authorityForTrustedIntent() -> DesktopIdentityAuthority {
        DesktopIdentityAuthority(
            deviceId: "66666666-6666-4666-8666-666666666666",
            sessionId: "99999999-9999-4999-8999-999999999999",
            organizationId: "11111111-1111-4111-8111-111111111111",
            workspaceId: "22222222-2222-4222-8222-222222222222",
            membershipId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            projectRef: "intent-1",
            deviceStatus: "ACTIVE",
            sessionStatus: "ACTIVE",
            repositoryId: "77777777-7777-4777-8777-777777777777",
            activeGoalRef: "88888888-8888-4888-8888-888888888888",
            goalId: "33333333-3333-4333-8333-333333333333",
            goalVersionId: "44444444-4444-4444-8444-444444444444",
            goalRepoBindingId: "55555555-5555-4555-8555-555555555555",
            authorityRevision: 7,
            endpointIdentity: nil,
            managedRuntime: nil,
            repositoryBindings: [],
        )
    }

    static func ownerReadback(
        authority: DesktopIdentityAuthority,
        now: Date,
    ) -> EngineeringWorkStatusCloudReadback {
        let timestamp = ISO8601DateFormatter()
        timestamp.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let digest = String(repeating: "a", count: 64)
        let head = String(repeating: "b", count: 40)
        return EngineeringWorkStatusCloudReadback(
            contractVersion: 1,
            authority: "CLOUD_AUTHORITATIVE",
            source: "CLOUD_CONTROL_PLANE",
            observedAt: timestamp.string(from: now),
            freshness: "FRESH",
            identity: EngineeringWorkStatusCloudIdentity(
                organizationId: authority.organizationId,
                workspaceId: authority.workspaceId,
                sessionId: authority.sessionId,
                deviceId: authority.deviceId,
                membershipId: authority.membershipId,
                authorityRevision: authority.authorityRevision,
                sessionStatus: "ACTIVE",
            ),
            goal: EngineeringWorkStatusCloudGoal(
                goalId: authority.goalId ?? "goal-1", goalRef: authority.activeGoalRef ?? "goal-ref-1", goalVersionId: authority.goalVersionId ?? "goal-version-1", goalVersion: 1,
                intentId: authority.projectRef ?? "intent-1", intentRevision: 1, intentRevisionId: "intent-revision-1",
                intentState: "INTENT_READY", frozenScopeDigest: digest, terminal: false,
            ),
            repository: EngineeringWorkStatusCloudRepository(
                repositoryId: authority.repositoryId ?? "repository-1", repositoryBindingId: authority.goalRepoBindingId ?? "repository-binding-1",
                canonicalRemoteIdentity: "https://example.test/repository", branch: "main", inheritedHead: head,
                inheritedStatusDigest: digest, currentBranch: "main", currentHead: head, currentStatusDigest: digest,
            ),
            writer: EngineeringWorkStatusCloudWriter(
                status: "ACTIVE", writerAuthority: "ACTIVE", leaseId: "old-lease", epoch: 1, fencingToken: 1,
                expiresAt: timestamp.string(from: now.addingTimeInterval(600)), reason: "fixture",
            ),
            authorityRevision: EngineeringWorkStatusCloudAuthorityRevision(value: authority.authorityRevision, status: "MATCH", reason: "fixture"),
            runtime: EngineeringWorkStatusCloudRuntime(status: "NOT_PROVEN", reason: "fixture"),
            localObservationAttestation: EngineeringWorkStatusCloudObservationAttestation(
                status: "ATTESTED", requestId: "observation-1", issuedAt: timestamp.string(from: now), reason: "fixture",
            ),
            evidence: EngineeringWorkStatusCloudEvidence(applicability: "NOT_PROVEN", reasons: ["fixture"], contentDigest: digest),
            evidenceCeiling: EngineeringWorkStatusCloudEvidenceCeiling(level: "FRESH_REPO_EVIDENCE", reason: "fixture"),
            reconciliation: EngineeringWorkStatusCloudReconciliation(decision: "CONTINUE_ALLOWED", reasons: ["fixture"], contentDigest: digest),
            provenance: [],
            executionAuthority: false,
            automaticContinuation: false,
            contentDigest: digest,
        )
    }

    static func admissionReadback(
        now: Date,
        scopeDigest: String = String(repeating: "d", count: 64),
        leaseRepositoryBindingId: String = "repository-binding-1",
        leaseOwnerId: String = "device-1",
        engineeringExecutionJobId: String? = nil,
        allowedRelativePaths: [String] = ["Sources/Feature.swift", "Tests/FeatureTests.swift"],
        expectedHead: String = String(repeating: "c", count: 40),
    ) throws -> ExecutionAdmissionCloudReadback {
        let timestamp = ISO8601DateFormatter()
        timestamp.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let runId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
        let object: [String: Any] = [
            "contractVersion": 1,
            "messageType": "execution.admission.result",
            "requestId": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            "executionRunId": runId,
            "engineeringExecutionJobId": engineeringExecutionJobId as Any? ?? NSNull(),
            "scopeApprovalId": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            "scopeDigest": scopeDigest,
            "reused": false,
            "writerLease": [
                "contractVersion": 1,
                "messageType": "writer.lease",
                "leaseId": "ffffffff-ffff-4fff-8fff-ffffffffffff",
                "ownerId": leaseOwnerId,
                "repositoryBindingId": leaseRepositoryBindingId,
                "executionRunId": runId,
                "scopeDigest": String(repeating: "d", count: 64),
                "expectedHead": expectedHead,
                "allowedRelativePaths": allowedRelativePaths,
                "issuedAt": timestamp.string(from: now.addingTimeInterval(-1)),
                "expiresAt": timestamp.string(from: now.addingTimeInterval(600)),
                "renewBy": timestamp.string(from: now.addingTimeInterval(300)),
                "epoch": 2,
                "fencingToken": 3,
            ],
        ]
        return try JSONDecoder().decode(
            ExecutionAdmissionCloudReadback.self,
            from: JSONSerialization.data(withJSONObject: object),
        )
    }
}
