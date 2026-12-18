import Foundation
import CryptoKit
import Testing
@testable import PlanLoopDesktop

struct DesktopSemanticProgressReadV1Tests {
    private let scope = DesktopSemanticProgressScopeV1(
        organizationId: "00000000-0000-4000-8000-000000000001",
        workspaceId: "00000000-0000-4000-8000-000000000002",
        sessionId: "00000000-0000-4000-8000-000000000003",
        deviceId: "00000000-0000-4000-8000-000000000004",
        goalId: "00000000-0000-4000-8000-000000000005",
        goalVersionId: "00000000-0000-4000-8000-000000000006",
        goalVersionDigest: String(repeating: "a", count: 64),
        repositoryId: "00000000-0000-4000-8000-000000000007",
        repositoryBindingId: "00000000-0000-4000-8000-000000000008",
        jobId: "00000000-0000-4000-8000-000000000009",
        executionRunId: "00000000-0000-4000-8000-00000000000a",
        authorityRevision: 7,
    )
    private let attempt = DesktopSemanticProgressAttemptV1(
        goalId: "00000000-0000-4000-8000-000000000005",
        repositoryId: "00000000-0000-4000-8000-000000000007",
        executionRunId: "00000000-0000-4000-8000-00000000000a",
        authorityRevision: 7,
        laneId: "writer:goal",
        strategyId: "acc2-v1-" + String(repeating: "b", count: 64),
        turn: 1,
        attemptOrdinal: 1,
        completionOrdinal: 2,
        startedAt: "2026-12-11T10:00:00.000Z",
        completedAt: "2026-12-11T11:00:00.000Z",
    )

    @Test
    func readRequestRequiresExactJobRunAndAuthorityScope() throws {
        var scopeValue = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(scope)) as? [String: Any])
        var attemptValue = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(attempt)) as? [String: Any])
        let valid: [String: Any] = [
            "contractVersion": 1,
            "messageType": "semantic.progress.read.request",
            "requestId": "00000000-0000-4000-8000-00000000000b",
            "scope": scopeValue,
            "attempt": attemptValue,
            "baselineSemanticRevision": 10,
        ]
        let parsed = try DesktopSemanticProgressReadRequestV1.parse(JSONSerialization.data(withJSONObject: valid))
        #expect(parsed.scope.jobId == scope.jobId)
        #expect(parsed.attempt.executionRunId == scope.executionRunId)

        attemptValue["completionOrdinal"] = attempt.attemptOrdinal
        var nonAdvancingAttempt = valid
        nonAdvancingAttempt["attempt"] = attemptValue
        #expect(throws: DesktopSemanticProgressReadRequestV1.ParseError.self) {
            _ = try DesktopSemanticProgressReadRequestV1.parse(JSONSerialization.data(withJSONObject: nonAdvancingAttempt))
        }

        attemptValue = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(attempt)) as? [String: Any])
        attemptValue["startedAt"] = "2026-12-11T10:00:00Z"
        var nonCanonicalTimestamp = valid
        nonCanonicalTimestamp["attempt"] = attemptValue
        #expect(throws: DesktopSemanticProgressReadRequestV1.ParseError.self) {
            _ = try DesktopSemanticProgressReadRequestV1.parse(JSONSerialization.data(withJSONObject: nonCanonicalTimestamp))
        }

        attemptValue = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(attempt)) as? [String: Any])
        attemptValue["strategyId"] = "NORMAL_GOVERNED_CONTINUATION_V1"
        var normalFallback = valid
        normalFallback["attempt"] = attemptValue
        #expect(throws: DesktopSemanticProgressReadRequestV1.ParseError.self) {
            _ = try DesktopSemanticProgressReadRequestV1.parse(JSONSerialization.data(withJSONObject: normalFallback))
        }

        attemptValue = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(attempt)) as? [String: Any])
        attemptValue["executionRunId"] = "00000000-0000-4000-8000-00000000000c"
        var mismatchedAttempt = valid
        mismatchedAttempt["attempt"] = attemptValue
        #expect(throws: DesktopSemanticProgressReadRequestV1.ParseError.self) {
            _ = try DesktopSemanticProgressReadRequestV1.parse(JSONSerialization.data(withJSONObject: mismatchedAttempt))
        }

        attemptValue = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(attempt)) as? [String: Any])
        scopeValue["authorityRevision"] = 8
        var mismatchedAuthority = valid
        mismatchedAuthority["scope"] = scopeValue
        #expect(throws: DesktopSemanticProgressReadRequestV1.ParseError.self) {
            _ = try DesktopSemanticProgressReadRequestV1.parse(JSONSerialization.data(withJSONObject: mismatchedAuthority))
        }
    }

    @Test
    func acc2ShadowSummaryParserAcceptsOnlyBoundedObservationOnlyCounts() {
        let summary = "closeout paused. ACC2_SHADOW_V1 attempts=2 present=1 none=0 not_proven=1 would_block_strategies=0 reported_attempts=0 reported_strategies=0 history_more=0 history_attribution=NOT_PROVEN control=NONE enforcement=DISABLED"
        #expect(DesktopStore.acc2ShadowSummaryV1(from: summary)
            == "ACC2_SHADOW_V1 attempts=2 present=1 none=0 not_proven=1 would_block_strategies=0 reported_attempts=0 reported_strategies=0 history_more=0 history_attribution=NOT_PROVEN control=NONE enforcement=DISABLED")
        #expect(DesktopStore.acc2ShadowSummaryV1(from: "ACC2_SHADOW_V1 attempts=2 present=1 none=1 not_proven=1 would_block_strategies=0 reported_attempts=0 reported_strategies=0 history_more=0 history_attribution=NOT_PROVEN control=NONE enforcement=DISABLED") == nil)
        #expect(DesktopStore.acc2ShadowSummaryV1(from: "ACC2_SHADOW_V1 attempts=3 present=1 none=2 not_proven=0 would_block_strategies=1 reported_attempts=0 reported_strategies=0 history_more=0 history_attribution=NOT_PROVEN control=NONE enforcement=DISABLED") != nil)
        #expect(DesktopStore.acc2ShadowSummaryV1(from: "ACC2_SHADOW_V1 attempts=2 present=1 none=0 not_proven=1 would_block_strategies=0 reported_attempts=3 reported_strategies=2 history_more=1 history_attribution=NOT_PROVEN control=NONE enforcement=DISABLED") != nil)
        #expect(DesktopStore.acc2ShadowSummaryV1(from: "ACC2_SHADOW_V1 attempts=1 present=1 none=0 not_proven=0 would_block_strategies=0 reported_attempts=0 reported_strategies=0 history_more=1 history_attribution=NOT_PROVEN control=NONE enforcement=DISABLED") == nil)
        #expect(DesktopStore.acc2ShadowSummaryV1(from: "ACC2_SHADOW_V1 attempts=1 present=1 none=0 not_proven=0 would_block_strategies=1 reported_attempts=0 reported_strategies=0 history_more=0 history_attribution=NOT_PROVEN control=WRITER enforcement=ENABLED") == nil)
        #expect(DesktopStore.acc2ShadowSummaryV1(from: "ACC2_SHADOW_V1 attempts=1 present=0 none=1 not_proven=0 would_block_strategies=1 reported_attempts=0 reported_strategies=0 history_more=0 history_attribution=NOT_PROVEN control=NONE enforcement=DISABLED") == nil)
        #expect(DesktopStore.acc2ShadowSummaryV1(from: "ACC2_SHADOW_V1 attempts=1 present=1 none=0 not_proven=0 would_block_strategies=0 reported_attempts=0 reported_strategies=0 history_more=0 history_attribution=NOT_PROVEN control=NONE enforcement=DISABLED extra") == nil)
    }

    @Test
    func acc2AttemptReportUsesTheSharedCanonicalDeviceSignatureContract() throws {
        let strategyId = "acc2-v1-" + String(repeating: "f", count: 64)
        let attempt = DesktopSemanticProgressAttemptV1(
            goalId: "11111111-1111-4111-8111-111111111111",
            repositoryId: "33333333-3333-4333-8333-333333333333",
            executionRunId: "66666666-6666-4666-8666-666666666666",
            authorityRevision: 7,
            laneId: "writer:goal",
            strategyId: strategyId,
            turn: 2,
            attemptOrdinal: 3,
            completionOrdinal: 4,
            startedAt: "2026-12-12T11:59:58.000Z",
            completedAt: "2026-12-12T12:00:00.000Z",
        )
        let facts = DesktopAcc2ShadowAttemptReportFactsV1(
            requestId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            nonce: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            issuedAt: "2026-12-12T12:00:00.000Z",
            organizationId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
            workspaceId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
            sessionId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
            deviceId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
            goalId: "11111111-1111-4111-8111-111111111111",
            goalVersionId: "22222222-2222-4222-8222-222222222222",
            goalVersionDigest: String(repeating: "1", count: 64),
            repositoryId: "33333333-3333-4333-8333-333333333333",
            repositoryBindingId: "44444444-4444-4444-8444-444444444444",
            authorityRevision: 7,
            jobId: "55555555-5555-4555-8555-555555555555",
            executionRunId: "66666666-6666-4666-8666-666666666666",
            baselineSemanticRevision: 10,
            attempt: attempt,
        )
        #expect(facts.isValid)
        let canonicalDigest = SHA256.hash(data: facts.canonicalBytes()).map { String(format: "%02x", $0) }.joined()
        #expect(canonicalDigest == "e99b369def8f4e1da80495d6920c8919a569c94bfa95b8a2f71298a3e03a50a4")

        let wire = [
            "contractVersion": 1,
            "messageType": "semantic.progress.attempt.report.request",
            "requestId": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            "nonce": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            "issuedAt": "2026-12-12T12:00:00.000Z",
            "scope": try JSONSerialization.jsonObject(with: JSONEncoder().encode(DesktopSemanticProgressScopeV1(
                organizationId: facts.organizationId,
                workspaceId: facts.workspaceId,
                sessionId: facts.sessionId,
                deviceId: facts.deviceId,
                goalId: facts.goalId,
                goalVersionId: facts.goalVersionId,
                goalVersionDigest: facts.goalVersionDigest,
                repositoryId: facts.repositoryId,
                repositoryBindingId: facts.repositoryBindingId,
                jobId: facts.jobId,
                executionRunId: facts.executionRunId,
                authorityRevision: facts.authorityRevision,
            ))),
            "attempt": try JSONSerialization.jsonObject(with: JSONEncoder().encode(attempt)),
            "baselineSemanticRevision": facts.baselineSemanticRevision,
        ] as [String: Any]
        let parsedRequest = try DesktopSemanticProgressAttemptReportRequestV1.parse(JSONSerialization.data(withJSONObject: wire))
        #expect(parsedRequest.attempt == attempt)
        #expect(parsedRequest.scope.goalVersionDigest == facts.goalVersionDigest)

        let signature = String(repeating: "A", count: 86)
        let envelope = DesktopAcc2ShadowAttemptReportEnvelopeV1(facts: facts, deviceKeySignature: signature)
        let envelopeObject = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(envelope)) as? [String: Any])
        #expect(Set(envelopeObject.keys) == ["contractVersion", "messageType", "facts", "deviceKeySignature"])

        let requestDigest = canonicalDigest
        let reportDigest = SHA256.hash(data: Data("\(requestDigest):\(signature)".utf8)).map { String(format: "%02x", $0) }.joined()
        let acceptedAt = facts.attempt.completedAt
        let gains = Dictionary(uniqueKeysWithValues: ["NEW_EVIDENCE", "NEW_STATE", "NEW_CLAIM", "NEW_ARTIFACT", "NEW_FAILURE_CLASS", "NEW_DEPENDENCY"].map { key in
            (key, DesktopAcc2ShadowAttemptReportReceiptV1.Gain(value: "NOT_PROVEN", sourceRefs: [], observedAt: acceptedAt))
        })
        let receipt = DesktopAcc2ShadowAttemptReportReceiptV1(
            state: "RECORDED",
            reportId: "77777777-7777-4777-8777-777777777777",
            sequence: 1,
            requestId: facts.requestId,
            reportDigest: reportDigest,
            acceptedAt: acceptedAt,
            scope: DesktopAcc2ShadowAttemptReportReceiptV1.Scope(
                organizationId: facts.organizationId,
                workspaceId: facts.workspaceId,
                sessionId: facts.sessionId,
                membershipId: "88888888-8888-4888-8888-888888888888",
                deviceId: facts.deviceId,
                goalId: facts.goalId,
                goalVersionId: facts.goalVersionId,
                goalVersionDigest: facts.goalVersionDigest,
                repositoryId: facts.repositoryId,
                repositoryBindingId: facts.repositoryBindingId,
                authorityRevision: facts.authorityRevision,
                jobId: facts.jobId,
                executionRunId: facts.executionRunId,
            ),
            attempt: facts.attempt,
            source: "DEVICE_SIGNED_REPORT",
            attemptAttribution: "NOT_PROVEN",
            gains: gains,
            executionControl: "NONE",
            enforcement: "DISABLED",
        )
        #expect(receipt.matches(facts, deviceKeySignature: signature, membershipId: "88888888-8888-4888-8888-888888888888"))
        let historyScope = DesktopAcc2ShadowAttemptReportReadbackV1.Scope(
            organizationId: receipt.scope.organizationId,
            workspaceId: receipt.scope.workspaceId,
            sessionId: receipt.scope.sessionId,
            membershipId: receipt.scope.membershipId,
            deviceId: receipt.scope.deviceId,
            goalId: receipt.scope.goalId,
            goalVersionId: receipt.scope.goalVersionId,
            goalVersionDigest: receipt.scope.goalVersionDigest,
            repositoryId: receipt.scope.repositoryId,
            repositoryBindingId: receipt.scope.repositoryBindingId,
            authorityRevision: receipt.scope.authorityRevision,
        )
        let history = DesktopAcc2ShadowAttemptReportReadbackV1(
            schemaVersion: 1,
            state: "PROJECTED",
            scope: historyScope,
            observedThrough: acceptedAt,
            reports: [DesktopAcc2ShadowAttemptReportReadbackV1.Report(
                reportId: receipt.reportId,
                sequence: receipt.sequence,
                requestId: facts.requestId,
                reportDigest: reportDigest,
                acceptedAt: acceptedAt,
                source: "DEVICE_SIGNED_REPORT",
                attemptAttribution: "NOT_PROVEN",
                scope: receipt.scope,
                attempt: facts.attempt,
                gains: gains,
                executionControl: "NONE",
                enforcement: "DISABLED",
            )],
            nextBeforeSequence: receipt.sequence,
            hasMore: true,
            executionControl: "NONE",
            enforcement: "DISABLED",
        )
        #expect(history.isValid(expectedScope: historyScope))
        let semanticResponse: [String: Any] = ["sharedGoalProgressV1": [
            "contractVersion": 1,
            "scope": "GOAL_SHARED",
            "attemptAttribution": "NOT_PROVEN",
            "baselineSemanticRevision": 10,
            "observedSemanticRevision": 11,
            "revisionAdvanced": true,
            "sourceSnapshotDigest": String(repeating: "9", count: 64),
            "observedAt": acceptedAt,
        ]]
        let historyResponse = try #require(DesktopSemanticProgressProjectionV1.attachingReportedAttemptHistoryV1(
            history,
            expectedScope: parsedRequest.scope,
            expectedMembershipId: receipt.scope.membershipId,
            to: semanticResponse,
        ))
        let goalProgress = try #require(historyResponse["sharedGoalProgressV1"] as? [String: Any])
        let attemptHistory = try #require(goalProgress["reportedAttemptHistoryV1"] as? [String: Any])
        #expect((attemptHistory["source"] as? String) == "CLOUD_DEVICE_SIGNED_SHADOW_REPORTS")
        #expect((attemptHistory["attemptAttribution"] as? String) == "NOT_PROVEN")
        #expect((attemptHistory["reports"] as? [[String: Any]])?.count == 1)

        // A separately fetched but internally valid history page can belong to
        // another GoalVersion. It must not be merged with this request's graph.
        let otherGoalVersionId = "99999999-9999-4999-8999-999999999999"
        let otherGoalVersionDigest = String(repeating: "b", count: 64)
        let otherHistoryScope = DesktopAcc2ShadowAttemptReportReadbackV1.Scope(
            organizationId: historyScope.organizationId,
            workspaceId: historyScope.workspaceId,
            sessionId: historyScope.sessionId,
            membershipId: historyScope.membershipId,
            deviceId: historyScope.deviceId,
            goalId: historyScope.goalId,
            goalVersionId: otherGoalVersionId,
            goalVersionDigest: otherGoalVersionDigest,
            repositoryId: historyScope.repositoryId,
            repositoryBindingId: historyScope.repositoryBindingId,
            authorityRevision: historyScope.authorityRevision,
        )
        let otherReport = DesktopAcc2ShadowAttemptReportReadbackV1.Report(
            reportId: receipt.reportId,
            sequence: receipt.sequence,
            requestId: facts.requestId,
            reportDigest: reportDigest,
            acceptedAt: acceptedAt,
            source: "DEVICE_SIGNED_REPORT",
            attemptAttribution: "NOT_PROVEN",
            scope: DesktopAcc2ShadowAttemptReportReceiptV1.Scope(
                organizationId: receipt.scope.organizationId,
                workspaceId: receipt.scope.workspaceId,
                sessionId: receipt.scope.sessionId,
                membershipId: receipt.scope.membershipId,
                deviceId: receipt.scope.deviceId,
                goalId: receipt.scope.goalId,
                goalVersionId: otherGoalVersionId,
                goalVersionDigest: otherGoalVersionDigest,
                repositoryId: receipt.scope.repositoryId,
                repositoryBindingId: receipt.scope.repositoryBindingId,
                authorityRevision: receipt.scope.authorityRevision,
                jobId: receipt.scope.jobId,
                executionRunId: receipt.scope.executionRunId,
            ),
            attempt: facts.attempt,
            gains: gains,
            executionControl: "NONE",
            enforcement: "DISABLED",
        )
        let otherHistory = DesktopAcc2ShadowAttemptReportReadbackV1(
            schemaVersion: 1,
            state: "PROJECTED",
            scope: otherHistoryScope,
            observedThrough: acceptedAt,
            reports: [otherReport],
            nextBeforeSequence: receipt.sequence,
            hasMore: true,
            executionControl: "NONE",
            enforcement: "DISABLED",
        )
        #expect(otherHistory.isValid(expectedScope: otherHistoryScope))
        #expect(DesktopSemanticProgressProjectionV1.attachingReportedAttemptHistoryV1(
            otherHistory,
            expectedScope: parsedRequest.scope,
            expectedMembershipId: receipt.scope.membershipId,
            to: semanticResponse,
        ) == nil)
    }

    @Test
    func goalLevelClaimGraphDoesNotAttributeEventsToThisAttempt() throws {
        let request = makeRequest(baseline: 10)
        let observedThrough = date("2026-12-11T11:00:02.000Z")
        let positiveGraph = graph(
            revision: 11,
            claimCreated: "2026-12-11T10:05:00.000Z",
            claimUpdated: "2026-12-11T10:30:00.000Z",
            evidenceObserved: "2026-12-11T10:20:00.000Z",
            artifactRefs: ["artifact:proof-1"],
            verificationAt: "2026-12-11T10:40:00.000Z",
            verificationReason: "INSUFFICIENT_EVIDENCE",
            dependencyObserved: "2026-12-11T10:45:00.000Z",
        )
        let response = try DesktopSemanticProgressProjectionV1.response(
            request: request,
            currentScope: scope,
            rawCloudBody: JSONSerialization.data(withJSONObject: positiveGraph),
            observedThrough: observedThrough,
        )
        let gains = try #require(response["gains"] as? [String: [String: Any]])
        #expect(gains.count == 6)
        #expect(gains.values.allSatisfy { $0["value"] as? String == "NOT_PROVEN" })
        #expect(gains.values.allSatisfy { ($0["sourceRefs"] as? [String]) == ["claim-graph:\(String(repeating: "c", count: 64))"] })
        let sharedProgress = try #require(response["sharedGoalProgressV1"] as? [String: Any])
        #expect(sharedProgress["scope"] as? String == "GOAL_SHARED")
        #expect(sharedProgress["attemptAttribution"] as? String == "NOT_PROVEN")
        #expect(sharedProgress["baselineSemanticRevision"] as? Int == 10)
        #expect(sharedProgress["observedSemanticRevision"] as? Int == 11)
        #expect(sharedProgress["revisionAdvanced"] as? Bool == true)
        #expect(sharedProgress["sourceSnapshotDigest"] as? String == String(repeating: "c", count: 64))

        let negativeGraph = graph(revision: 10)
        let negative = try DesktopSemanticProgressProjectionV1.response(
            request: request,
            currentScope: scope,
            rawCloudBody: JSONSerialization.data(withJSONObject: negativeGraph),
            observedThrough: observedThrough,
        )
        let negativeGains = try #require(negative["gains"] as? [String: [String: Any]])
        #expect(negativeGains.count == 6)
        #expect(negativeGains.values.allSatisfy { $0["value"] as? String == "NOT_PROVEN" })
        let unchangedSharedProgress = try #require(negative["sharedGoalProgressV1"] as? [String: Any])
        #expect(unchangedSharedProgress["revisionAdvanced"] as? Bool == false)
    }

    @Test
    func missingDependencyAttestationAndGoalVersionMismatchStayNotProven() throws {
        let request = makeRequest(baseline: 10)
        var incomplete = graph(revision: 10)
        incomplete["evidenceDependencyApplicability"] = [[
            "evidenceId": "00000000-0000-4000-8000-00000000000d",
            "applicability": "NOT_PROVEN",
            "attestation": NSNull(),
        ]]
        let response = try DesktopSemanticProgressProjectionV1.response(
            request: request,
            currentScope: scope,
            rawCloudBody: JSONSerialization.data(withJSONObject: incomplete),
            observedThrough: date("2026-12-11T11:00:02.000Z"),
        )
        let gains = try #require(response["gains"] as? [String: [String: Any]])
        #expect(gains["NEW_DEPENDENCY"]?["value"] as? String == "NOT_PROVEN")

        var wrongVersion = graph(revision: 10)
        wrongVersion["goalClaimCoverage"] = [
            "state": "PROJECTED",
            "goalVersionId": "00000000-0000-4000-8000-000000000099",
            "goalVersionDigest": scope.goalVersionDigest,
            "semanticRevision": 10,
        ]
        #expect(throws: DesktopSemanticProgressProjectionV1.ProjectionError.self) {
            _ = try DesktopSemanticProgressProjectionV1.response(
                request: request,
                currentScope: scope,
                rawCloudBody: JSONSerialization.data(withJSONObject: wrongVersion),
                observedThrough: date("2026-12-11T11:00:02.000Z"),
            )
        }
        let crossTenantScope = DesktopSemanticProgressScopeV1(
            organizationId: "99999999-9999-4999-8999-999999999999",
            workspaceId: scope.workspaceId,
            sessionId: scope.sessionId,
            deviceId: scope.deviceId,
            goalId: scope.goalId,
            goalVersionId: scope.goalVersionId,
            goalVersionDigest: scope.goalVersionDigest,
            repositoryId: scope.repositoryId,
            repositoryBindingId: scope.repositoryBindingId,
            jobId: scope.jobId,
            executionRunId: scope.executionRunId,
            authorityRevision: scope.authorityRevision,
        )
        #expect(throws: DesktopSemanticProgressProjectionV1.ProjectionError.self) {
            _ = try DesktopSemanticProgressProjectionV1.response(
                request: request,
                currentScope: crossTenantScope,
                rawCloudBody: JSONSerialization.data(withJSONObject: graph(revision: 10)),
                observedThrough: date("2026-12-11T11:00:02.000Z"),
            )
        }
        let fallback = try DesktopSemanticProgressProjectionV1.notProvenResponse(
            request: request,
            observedThrough: date("2026-12-11T11:00:02.000Z"),
        )
        let fallbackGains = try #require(fallback["gains"] as? [String: [String: Any]])
        #expect(fallbackGains.values.allSatisfy { $0["value"] as? String == "NOT_PROVEN" })
    }

    private func makeRequest(baseline: Int) -> DesktopSemanticProgressReadRequestV1 {
        DesktopSemanticProgressReadRequestV1(
            requestId: "00000000-0000-4000-8000-00000000000b",
            scope: scope,
            attempt: attempt,
            baselineSemanticRevision: baseline,
        )
    }

    private func graph(
        revision: Int,
        claimCreated: String = "2026-12-11T09:00:00.000Z",
        claimUpdated: String = "2026-12-11T09:00:00.000Z",
        evidenceObserved: String = "2026-12-11T09:00:00.000Z",
        artifactRefs: [String] = [],
        verificationAt: String = "2026-12-11T09:00:00.000Z",
        verificationReason: String = "NONE",
        dependencyObserved: String = "2026-12-11T09:00:00.000Z",
    ) -> [String: Any] {
        let claimId = "00000000-0000-4000-8000-00000000000c"
        let evidenceId = "00000000-0000-4000-8000-00000000000d"
        let evidenceAttestation: [String: Any] = [
            "contractVersion": 1,
            "goalId": scope.goalId,
            "workspaceId": scope.workspaceId,
            "evidenceId": evidenceId,
            "producerId": "planloop.test.dependency-producer.v1",
            "payloadDigest": String(repeating: "d", count: 64),
            "sourceRevision": "test-source-revision",
            "sourceDigest": String(repeating: "e", count: 64),
            "contentDigest": String(repeating: "f", count: 64),
            "observedAt": dependencyObserved,
            "dependencies": ["goalVersionId": scope.goalVersionId, "repositoryBindingId": scope.repositoryBindingId],
        ]
        return [
            "goalId": scope.goalId,
            "claims": [["id": claimId, "goalId": scope.goalId, "createdAt": claimCreated, "updatedAt": claimUpdated]],
            "evidenceItems": [["id": evidenceId, "goalId": scope.goalId, "observedAt": evidenceObserved, "artifactRefs": artifactRefs]],
            "verifications": [["id": "00000000-0000-4000-8000-00000000000e", "goalId": scope.goalId, "evaluatedAt": verificationAt, "classificationReason": verificationReason, "epistemicState": "UNVERIFIED"]],
            "edges": [["id": "00000000-0000-4000-8000-00000000000f", "goalId": scope.goalId, "createdAt": "2026-12-11T09:00:00.000Z"]],
            "goalClaimCoverage": ["state": "PROJECTED", "goalVersionId": scope.goalVersionId, "goalVersionDigest": scope.goalVersionDigest, "semanticRevision": revision],
            "contradictionSearch": ["sourceSnapshot": ["digest": String(repeating: "c", count: 64)]],
            "evidenceDependencyApplicability": [["evidenceId": evidenceId, "applicability": "REUSABLE", "attestation": evidenceAttestation]],
            "claimEvidenceApplicability": [],
            "goalGovernanceConvergence": ["state": "PROJECTED"],
        ]
    }

    private func date(_ value: String) -> Date {
        try! #require(DesktopSemanticProgressReadRequestV1.date(value))
    }
}
