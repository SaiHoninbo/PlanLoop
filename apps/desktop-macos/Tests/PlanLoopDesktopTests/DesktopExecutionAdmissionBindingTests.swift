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
    func candidateIntegrityReadbackProtocolBindsAnExactJobWithoutTerminalMutationFields() throws {
        let now = Date(timeIntervalSince1970: 1_791_000_000)
        let formatter = ISO8601DateFormatter()
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let jobId = "99999999-9999-4999-8999-999999999999"
        let identity: [String: Any] = [
            "bindingId": "binding-1",
            "admissionRequestId": "11111111-1111-4111-8111-111111111111",
            "workspaceId": "22222222-2222-4222-8222-222222222222",
            "sessionId": "33333333-3333-4333-8333-333333333333",
            "deviceId": "44444444-4444-4444-8444-444444444444",
            "repositoryId": "55555555-5555-4555-8555-555555555555",
            "goalId": "66666666-6666-4666-8666-666666666666",
            "authorityRevision": 3,
            "executionRunId": "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
            "goalVersionId": "77777777-7777-4777-8777-777777777777",
            "planVersionId": "88888888-8888-4888-8888-888888888888",
            "repositoryBindingId": "repository-binding-1",
            "leaseId": "lease-1",
            "scopeDigest": String(repeating: "e", count: 64),
            "expectedHead": String(repeating: "a", count: 40),
            "epoch": 4,
            "fencingToken": 5,
        ]
        func encoded(jobId: Any, extraFields: [String: Any] = [:]) throws -> Data {
            var request: [String: Any] = [
                "protocolVersion": 2,
                "requestId": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                "operation": "execution.candidate-integrity.readback",
                "requestedAt": formatter.string(from: now.addingTimeInterval(-1)),
                "requestExpiresAt": formatter.string(from: now.addingTimeInterval(10)),
                "identity": identity,
                "jobId": jobId,
            ]
            extraFields.forEach { request[$0.key] = $0.value }
            return try JSONSerialization.data(withJSONObject: request)
        }

        let request = try DesktopExecutionOwnerProtocolV2.decodeRequest(encoded(jobId: jobId), now: now)
        #expect(request.operation == "execution.candidate-integrity.readback")
        #expect(request.jobId == jobId)
        #expect(request.terminalProof == nil)
        let verify = try DesktopExecutionOwnerProtocolV2.decodeRequest(
            encoded(jobId: jobId, extraFields: ["operation": "execution.candidate-integrity.verify"]), now: now,
        )
        #expect(verify.operation == "execution.candidate-integrity.verify")
        #expect(verify.jobId == jobId)
        #expect(verify.identity == request.identity)
        #expect(verify.terminalProof == nil)
        #expect(throws: DesktopExecutionOwnerProtocolV2.ParseError.self) {
            try DesktopExecutionOwnerProtocolV2.decodeRequest(
                encoded(jobId: jobId, extraFields: ["operation": "execution.candidate-integrity.verify", "requestedPaths": ["src/file.swift"]]), now: now,
            )
        }
        #expect(throws: DesktopExecutionOwnerProtocolV2.ParseError.self) {
            try DesktopExecutionOwnerProtocolV2.decodeRequest(encoded(jobId: "job-1"), now: now)
        }
        #expect(throws: DesktopExecutionOwnerProtocolV2.ParseError.self) {
            try DesktopExecutionOwnerProtocolV2.decodeRequest(encoded(jobId: jobId, extraFields: ["terminalProof": [:]]), now: now)
        }
    }

    @Test
    func pmAcceptanceReadbackProtocolBindsExactJobRunAndRejectsExtraFields() throws {
        let now = Date(timeIntervalSince1970: 1_791_000_000)
        let formatter = ISO8601DateFormatter()
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let jobId = "99999999-9999-4999-8999-999999999999"
        let executionRunId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
        let identity: [String: Any] = [
            "bindingId": "binding-1",
            "admissionRequestId": "11111111-1111-4111-8111-111111111111",
            "workspaceId": "22222222-2222-4222-8222-222222222222",
            "sessionId": "33333333-3333-4333-8333-333333333333",
            "deviceId": "44444444-4444-4444-8444-444444444444",
            "repositoryId": "55555555-5555-4555-8555-555555555555",
            "goalId": "66666666-6666-4666-8666-666666666666",
            "authorityRevision": 3,
            "executionRunId": executionRunId,
            "goalVersionId": "77777777-7777-4777-8777-777777777777",
            "planVersionId": "88888888-8888-4888-8888-888888888888",
            "repositoryBindingId": "repository-binding-1",
            "leaseId": "lease-1",
            "scopeDigest": String(repeating: "e", count: 64),
            "expectedHead": String(repeating: "a", count: 40),
            "epoch": 4,
            "fencingToken": 5,
        ]
        func encoded(jobId: Any, extraFields: [String: Any] = [:]) throws -> Data {
            var request: [String: Any] = [
                "protocolVersion": 2,
                "requestId": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                "operation": "execution.pm-acceptance.readback",
                "requestedAt": formatter.string(from: now.addingTimeInterval(-1)),
                "requestExpiresAt": formatter.string(from: now.addingTimeInterval(10)),
                "identity": identity,
                "jobId": jobId,
            ]
            extraFields.forEach { request[$0.key] = $0.value }
            return try JSONSerialization.data(withJSONObject: request)
        }

        let request = try DesktopExecutionOwnerProtocolV2.decodeRequest(encoded(jobId: jobId), now: now)
        #expect(request.operation == "execution.pm-acceptance.readback")
        #expect(request.jobId == jobId)
        #expect(request.identity.executionRunId == executionRunId)
        #expect(request.terminalProof == nil)
        #expect(throws: DesktopExecutionOwnerProtocolV2.ParseError.self) {
            try DesktopExecutionOwnerProtocolV2.decodeRequest(encoded(jobId: "not-a-uuid"), now: now)
        }
        #expect(throws: DesktopExecutionOwnerProtocolV2.ParseError.self) {
            try DesktopExecutionOwnerProtocolV2.decodeRequest(encoded(jobId: jobId, extraFields: ["actorUserId": "user-1"]), now: now)
        }
    }

    @Test @MainActor
    func pmAcceptanceOwnerProjectionDistinguishesAbsentAndRecordedWithoutSensitiveFields() throws {
        let timestamp = "2026-12-10T15:00:00.000Z"
        let absentData = try DesktopStore.engineeringExecutionPmAcceptanceOwnerReadbackPayload(nil, readbackAt: timestamp)
        let absentPayload = try #require(JSONSerialization.jsonObject(with: absentData) as? [String: Any])
        #expect(Set(absentPayload.keys) == Set(["pmAcceptanceReadbackV1"]))
        let absent = try #require(absentPayload["pmAcceptanceReadbackV1"] as? [String: Any])
        #expect(Set(absent.keys) == Set(["state", "readbackAt"]))
        #expect(absent["state"] as? String == "ABSENT")
        #expect(absent["readbackAt"] as? String == timestamp)

        let digest = String(repeating: "a", count: 64)
        let readback = EngineeringExecutionPmAcceptanceReadback(
            id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            organizationId: "11111111-1111-4111-8111-111111111111",
            workspaceId: "22222222-2222-4222-8222-222222222222",
            goalId: "33333333-3333-4333-8333-333333333333",
            jobId: "44444444-4444-4444-8444-444444444444",
            goalVersionId: "55555555-5555-4555-8555-555555555555",
            repositoryBindingId: "66666666-6666-4666-8666-666666666666",
            repositoryId: "77777777-7777-4777-8777-777777777777",
            deviceId: "88888888-8888-4888-8888-888888888888",
            executionRunId: "99999999-9999-4999-8999-999999999999",
            terminalProofDigest: digest,
            reviewedCandidate: EngineeringExecutionPmAcceptanceCandidateReadback(
                custodyRevision: 4,
                baselineCommit: String(repeating: "b", count: 40),
                escrowDigest: nil,
                candidateContentDigest: digest,
                diffSha256: digest,
                changedPathsDigest: digest,
            ),
            decision: "ACCEPTED_WITH_DECLARED_LIMITS",
            acceptedClaimCeiling: "FRESH_REPO_EVIDENCE",
            decisionDigest: String(repeating: "c", count: 64),
            auditEventId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            decidedAt: timestamp,
            verifierId: "planloop.test.readonly.v1",
            verifierVersion: "1.0.0",
            evidenceDigest: String(repeating: "d", count: 64),
        )
        let recordedData = try DesktopStore.engineeringExecutionPmAcceptanceOwnerReadbackPayload(readback, readbackAt: timestamp)
        let recordedPayload = try #require(JSONSerialization.jsonObject(with: recordedData) as? [String: Any])
        #expect(Set(recordedPayload.keys) == Set(["pmAcceptanceReadbackV1"]))
        let recorded = try #require(recordedPayload["pmAcceptanceReadbackV1"] as? [String: Any])
        #expect(Set(recorded.keys) == Set(["state", "readbackAt", "acceptance"]))
        #expect(recorded["state"] as? String == "RECORDED")
        let acceptance = try #require(recorded["acceptance"] as? [String: Any])
        #expect(Set(acceptance.keys) == Set([
            "id", "organizationId", "workspaceId", "goalId", "jobId", "executionRunId", "goalVersionId",
            "repositoryBindingId", "repositoryId", "deviceId", "terminalProofDigest", "reviewedCandidate",
            "decision", "acceptedClaimCeiling", "decisionDigest", "auditEventId", "decidedAt", "verifierId", "verifierVersion", "evidenceDigest",
        ]))
        #expect(acceptance["decision"] as? String == "ACCEPTED_WITH_DECLARED_LIMITS")
        #expect(acceptance["acceptedClaimCeiling"] as? String == "FRESH_REPO_EVIDENCE")
        #expect(acceptance["actorUserId"] == nil)
        #expect(acceptance["evidenceItemIds"] == nil)
        #expect(acceptance["idempotencyKey"] == nil)
        #expect(acceptance["verificationId"] == nil)
        let reviewedCandidate = try #require(acceptance["reviewedCandidate"] as? [String: Any])
        #expect(reviewedCandidate["candidateContentDigest"] as? String == digest)
        #expect(reviewedCandidate["escrowDigest"] == nil)
    }

    @Test
    func candidateIntegrityRunReadbackMustMatchTheRetainedTerminalRun() throws {
        let context = DesktopVerifiedTerminalExecutionContext(
            organizationId: "00000000-0000-4000-8000-000000000001",
            workspaceId: "00000000-0000-4000-8000-000000000002",
            sessionId: "00000000-0000-4000-8000-000000000003",
            membershipId: "00000000-0000-4000-8000-000000000004",
            deviceId: "00000000-0000-4000-8000-000000000005",
            intentId: "intent-1",
            repositoryId: "00000000-0000-4000-8000-000000000006",
            goalId: "00000000-0000-4000-8000-000000000007",
            goalVersionId: "00000000-0000-4000-8000-000000000008",
            repositoryBindingId: "00000000-0000-4000-8000-000000000009",
            authorityRevision: 3,
            engineeringExecutionJobId: "00000000-0000-4000-8000-000000000010",
            executionRunId: "00000000-0000-4000-8000-000000000011",
            writerLeaseId: "writer-lease-1",
            writerEpoch: 4,
            writerFencingToken: 5,
            expectedHead: String(repeating: "a", count: 40),
            terminalProofDigest: String(repeating: "b", count: 64),
            terminalStatus: "COMPLETED",
            canonicalHead: String(repeating: "a", count: 40),
            changedPathsDigest: String(repeating: "c", count: 64),
            candidateContentDigest: String(repeating: "d", count: 64),
            retainedAt: "2026-09-05T00:00:00.000Z",
            ownerBindingId: "owner-binding-1",
            admissionRequestId: "00000000-0000-4000-8000-000000000012",
            planVersionId: "00000000-0000-4000-8000-000000000013",
            scopeDigest: String(repeating: "e", count: 64),
        )
        let scope: [String: MCPJSONValue] = [
            "organizationId": .string(context.organizationId),
            "workspaceId": .string(context.workspaceId),
            "sessionId": .string(context.sessionId),
            "goalId": .string(context.goalId),
            "goalVersionId": .string(context.goalVersionId),
            "repositoryId": .string(context.repositoryId),
            "repositoryBindingId": .string(context.repositoryBindingId),
            "authorityRevision": .number(Double(context.authorityRevision)),
            "jobId": .string(context.engineeringExecutionJobId),
            "executionRunId": .string(context.executionRunId),
        ]
        let readback = MCPJSONValue.object(["state": .string("PROVEN_COMPLETE"), "scope": .object(scope)])
        #expect(DesktopStore.candidateIntegrityRunReadbackMatches(readback, context: context))

        var wrongScope = scope
        wrongScope["executionRunId"] = .string("00000000-0000-4000-8000-000000000014")
        #expect(!DesktopStore.candidateIntegrityRunReadbackMatches(
            .object(["state": .string("PROVEN_COMPLETE"), "scope": .object(wrongScope)]),
            context: context,
        ))

        let goalDagScope: [String: MCPJSONValue] = [
            "organizationId": .string(context.organizationId),
            "workspaceId": .string(context.workspaceId),
            "sessionId": .string(context.sessionId),
            "membershipId": .string(context.membershipId),
            "deviceId": .string(context.deviceId),
            "goalId": .string(context.goalId),
            "goalVersionId": .string(context.goalVersionId),
            "repositoryId": .string(context.repositoryId),
            "repositoryBindingId": .string(context.repositoryBindingId),
            "authorityRevision": .number(Double(context.authorityRevision)),
            "jobId": .string(context.engineeringExecutionJobId),
            "executionRunId": .string(context.executionRunId),
            "writerLeaseId": .string(context.writerLeaseId),
            "writerEpoch": .number(Double(context.writerEpoch)),
            "writerFencingToken": .number(Double(context.writerFencingToken)),
            "terminalProofDigest": .string(context.terminalProofDigest),
            "candidateContentDigest": .string(context.candidateContentDigest!),
        ]
        let goalDagReadback = MCPJSONValue.object([
            "state": .string("NOT_PROVEN"),
            "executionAuthority": .string("NONE"),
            "scope": .object(goalDagScope),
        ])
        #expect(DesktopStore.candidateVerifierGoalDagReadbackMatches(goalDagReadback, context: context))

        var wrongGoalDagScope = goalDagScope
        wrongGoalDagScope["writerFencingToken"] = .number(Double(context.writerFencingToken + 1))
        #expect(!DesktopStore.candidateVerifierGoalDagReadbackMatches(
            .object(["state": .string("NOT_PROVEN"), "executionAuthority": .string("NONE"), "scope": .object(wrongGoalDagScope)]),
            context: context,
        ))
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

    @Test
    func recoveryRequiresTheSameRunLeaseDesktopAndOriginalCheckout() throws {
        let observedAt = "2026-12-01T12:00:00.000Z"
        let clock = ISO8601DateFormatter()
        clock.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let now = try #require(clock.date(from: observedAt))
        let root = RepoRoot(
            alias: "fixture", path: "/fixture/repository", normalizedRemoteIdentity: "https://example.test/repository",
            defaultBranch: "main", filesystemDeviceId: "12", filesystemInode: "34",
        )
        let repositoryId = try #require(Self.authorityForTrustedIntent().repositoryId)
        let location = ManagedMCPRepositoryBinding(
            root: root, repositoryId: repositoryId, deviceRepositoryLocationId: "00000000-0000-4000-8000-000000000001",
            deviceRepositoryObservedAt: observedAt, canonicalRepoPathHash: String(repeating: "a", count: 64),
            locationRevision: 2, registryRevision: 3,
        )
        let authority = Self.authorityForTrustedIntent(repositoryBindings: [location])
        let bindingId = try #require(authority.goalRepoBindingId)
        let goalId = try #require(authority.goalId)
        let goalVersionId = try #require(authority.goalVersionId)
        let intent = try #require(authority.projectRef)
        let head = String(repeating: "b", count: 40)
        let statusDigest = String(repeating: "c", count: 64)
        let scope = String(repeating: "d", count: 64)
        let paths = ["Sources/Feature.swift", "Tests/FeatureTests.swift"]
        let jobId = "00000000-0000-4000-8000-000000000002"
        let runId = "00000000-0000-4000-8000-000000000003"
        let leaseId = "00000000-0000-4000-8000-000000000004"
        let requestId = "00000000-0000-4000-8000-000000000005"
        let approvalId = "00000000-0000-4000-8000-000000000006"
        let lease: [String: Any] = [
            "contractVersion": 1, "messageType": "writer.lease", "leaseId": leaseId,
            "ownerId": authority.deviceId, "repositoryBindingId": bindingId, "executionRunId": runId,
            "scopeDigest": scope, "expectedHead": head, "allowedRelativePaths": paths, "epoch": 2, "fencingToken": 3,
            "issuedAt": "2026-12-01T11:59:00.000Z", "renewBy": "2026-12-01T12:05:00.000Z",
            "expiresAt": "2026-12-01T12:10:00.000Z",
        ]
        let job: [String: Any] = [
            "jobId": jobId, "intentId": intent, "intentRevisionId": "intent-revision-1", "executionRunId": runId,
            "repositoryId": repositoryId, "repositoryBindingId": bindingId, "deviceId": authority.deviceId,
            "status": "RUNNING", "repositoryObservationId": requestId, "writerLeaseId": leaseId,
            "repositoryObservationDigest": String(repeating: "e", count: 64),
            "repositoryObservationHead": head, "repositoryObservationBranch": "main",
        ]
        var lastReadback: DesktopExecutionRunRecoveryReadback?
        var lastLocalObservation: EngineeringRepositoryObservation?
        func matches(
            session: String? = nil, jobChanges: [String: Any] = [:], leaseChanges: [String: Any] = [:],
            reused: Bool = true, approval: String? = nil, dispatchPaths: [String]? = nil,
            localHead: String? = nil, localStatus: String? = nil, inode: String = "34",
        ) throws -> Bool {
            let admission: [String: Any] = [
                "contractVersion": 1, "messageType": "execution.admission.result", "requestId": requestId,
                "executionRunId": runId, "engineeringExecutionJobId": jobId, "scopeApprovalId": approval ?? approvalId,
                "scopeDigest": scope, "reused": reused, "writerLease": lease.merging(leaseChanges) { _, new in new },
            ]
            let payload: [String: Any] = [
                "contractVersion": 1, "messageType": "execution.run.recovery.readback", "status": "RECOVERABLE",
                "observedAt": observedAt, "rootIntentId": intent, "job": job.merging(jobChanges) { _, new in new },
                "identity": [
                    "organizationId": authority.organizationId, "workspaceId": authority.workspaceId,
                    "sessionId": session ?? authority.sessionId, "deviceId": authority.deviceId,
                    "membershipId": authority.membershipId, "authorityRevision": authority.authorityRevision,
                    "sessionStatus": "ACTIVE",
                ],
                "binding": [
                    "goalId": goalId, "goalVersionId": goalVersionId,
                    "repositoryId": repositoryId, "repositoryBindingId": bindingId,
                    "authorityRevision": authority.authorityRevision,
                ],
                "scopeApproval": [
                    "id": approvalId, "planVersionId": "00000000-0000-4000-8000-000000000007",
                    "planDigest": String(repeating: "f", count: 64), "scopeVersion": 1, "scopeDigest": scope,
                    "allowedRelativePaths": paths, "status": "ACTIVE",
                ],
                "admission": admission, "automaticDispatchPaths": dispatchPaths ?? paths,
                "originalRepositoryObservation": [
                    "branch": "main", "head": head, "statusDigest": statusDigest,
                    "worktreeIdentity": [
                        "device": "12", "inode": inode, "pathDigest": location.canonicalRepoPathHash,
                        "locationRevision": location.locationRevision,
                    ],
                ],
                "executionAuthority": false, "automaticContinuation": false, "noRunOrLeaseCreated": true,
            ]
            let readback = try JSONDecoder().decode(
                DesktopExecutionRunRecoveryReadback.self, from: JSONSerialization.data(withJSONObject: payload),
            )
            let local = EngineeringRepositoryObservation(
                root: root, currentBranch: "main", currentHead: localHead ?? head,
                currentStatusDigest: localStatus ?? statusDigest, status: .fresh, reason: "fixture",
            )
            lastReadback = readback
            lastLocalObservation = local
            return readback.isExactForCurrentDesktop(authority: authority, localObservation: local, now: now)
        }

        let otherId = "00000000-0000-4000-8000-000000000008"
        let otherHead = String(repeating: "f", count: 40)
        #expect(try matches())
        let recoveryReadback = try #require(lastReadback)
        let recoveryObservation = try #require(lastLocalObservation)
        let ownerStatus = Self.ownerReadback(
            authority: authority,
            now: now,
            writerLeaseId: leaseId,
            writerEpoch: 2,
            writerFencingToken: 3,
            expectedHead: head,
        )
        let owner = try #require(DesktopCompanionOwnerBinding(authority: authority, readback: ownerStatus, now: now))
        let recoveryAdmission = try #require(DesktopExecutionAdmissionBinding(
            ownerBinding: owner,
            readback: recoveryReadback.admission,
            repositoryObservation: recoveryReadback.originalRepositoryObservation,
            intentId: intent,
            recoveryRequired: true,
            recoveryRequestedPaths: paths,
            now: now,
        ))
        var recoveryProof = DesktopStore.AutomaticRunRecovery(
            readback: recoveryReadback,
            localRecordDigest: String(repeating: "9", count: 64),
        )
        let validRecoveryDispatch = recoveryProof.allowsDispatch(
            recordDigest: String(repeating: "9", count: 64),
            ownerBinding: owner,
            admission: recoveryAdmission,
            authority: authority,
            rootIntentId: intent,
            requestedPaths: paths,
            localObservation: recoveryObservation,
            now: now,
        )
        #expect(validRecoveryDispatch)
        let consumedRecoveryProof = recoveryProof.consume(recordDigest: String(repeating: "9", count: 64))
        #expect(consumedRecoveryProof)
        let consumedRecoveryDispatch = recoveryProof.allowsDispatch(
            recordDigest: String(repeating: "9", count: 64),
            ownerBinding: owner,
            admission: recoveryAdmission,
            authority: authority,
            rootIntentId: intent,
            requestedPaths: paths,
            localObservation: recoveryObservation,
            now: now,
        )
        #expect(!consumedRecoveryDispatch)
        let consumedAgain = recoveryProof.consume(recordDigest: String(repeating: "9", count: 64))
        #expect(!consumedAgain)
        #expect(try !matches(session: otherId))
        #expect(try !matches(reused: false))
        #expect(try !matches(approval: otherId))
        for key in ["jobId", "executionRunId", "repositoryObservationId", "writerLeaseId", "deviceId"] {
            #expect(try !matches(jobChanges: [key: otherId]), "Job drift in \(key)")
        }
        for key in ["executionRunId", "ownerId", "repositoryBindingId"] {
            #expect(try !matches(leaseChanges: [key: otherId]), "Lease drift in \(key)")
        }
        #expect(try !matches(leaseChanges: ["scopeDigest": statusDigest]))
        #expect(try !matches(leaseChanges: ["expectedHead": otherHead]))
        #expect(try !matches(leaseChanges: ["expiresAt": observedAt]))
        #expect(try !matches(leaseChanges: ["epoch": 0]))
        #expect(try !matches(leaseChanges: ["fencingToken": 0]))
        #expect(try !matches(jobChanges: ["repositoryObservationHead": otherHead]))
        #expect(try !matches(localHead: otherHead))
        #expect(try !matches(localStatus: scope))
        #expect(try !matches(inode: "35"))
        #expect(try !matches(dispatchPaths: [paths[0]]))
        let successor = ["intentId": "successor-1"]
        #expect(try matches(jobChanges: successor, dispatchPaths: [paths[0]]))
        #expect(try !matches(jobChanges: successor, dispatchPaths: ["Sources/Other.swift"]))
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

    static func authorityForTrustedIntent(repositoryBindings: [ManagedMCPRepositoryBinding] = []) -> DesktopIdentityAuthority {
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
            repositoryBindings: repositoryBindings,
        )
    }

    static func ownerReadback(
        authority: DesktopIdentityAuthority,
        now: Date,
        writerLeaseId: String = "old-lease",
        writerEpoch: Int = 1,
        writerFencingToken: Int = 1,
        expectedHead: String = String(repeating: "b", count: 40),
    ) -> EngineeringWorkStatusCloudReadback {
        let timestamp = ISO8601DateFormatter()
        timestamp.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let digest = String(repeating: "a", count: 64)
        let head = expectedHead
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
                status: "ACTIVE", writerAuthority: "ACTIVE", leaseId: writerLeaseId, epoch: writerEpoch, fencingToken: writerFencingToken,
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
        requestId: String = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        runId: String = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    ) throws -> ExecutionAdmissionCloudReadback {
        let timestamp = ISO8601DateFormatter()
        timestamp.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let object: [String: Any] = [
            "contractVersion": 1,
            "messageType": "execution.admission.result",
            "requestId": requestId,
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
