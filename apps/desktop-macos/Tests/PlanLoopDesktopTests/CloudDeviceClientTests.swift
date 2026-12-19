import CryptoKit
import Foundation
import CryptoKit
import Testing
@testable import PlanLoopDesktop

@Suite(.serialized)
struct CloudDeviceClientTests {
    private struct DesktopNoChangeE2EFixture: Decodable {
        let facts: WriterLeaseNoChangeObservationFactsV1
        let terminalWorkspaceObservation: DesktopExecutionOwnerProtocolV2.WorkspaceObservation
        let accessToken: String
        let devicePrivateKeySeed: String
    }

    private struct DesktopNoChangeE2EDeviceSigner: DeviceProofSigner {
        let key: Curve25519.Signing.PrivateKey

        func publicKeyPEM() throws -> String {
            let prefix = Data([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00])
            return "-----BEGIN PUBLIC KEY-----\n\((prefix + key.publicKey.rawRepresentation).base64EncodedString())\n-----END PUBLIC KEY-----"
        }

        func sign(_ data: Data) throws -> String {
            try key.signature(for: data).base64URL
        }
    }

    @Test
    func semanticProgressReadUsesExactReadOnlyClaimGraphScope() async throws {
        let goalId = "33333333-3333-4333-8333-333333333333"
        let workspaceId = "22222222-2222-4222-8222-222222222222"
        let sessionId = "11111111-1111-4111-8111-111111111111"
        let jobId = "44444444-4444-4444-8444-444444444444"
        let runId = "55555555-5555-4555-8555-555555555555"
        let payload = try JSONSerialization.data(withJSONObject: [
            "goalId": goalId,
            "claims": [],
            "evidenceItems": [],
            "verifications": [],
            "edges": [],
            "goalClaimCoverage": ["state": "PROJECTED", "goalVersionId": "66666666-6666-4666-8666-666666666666", "goalVersionDigest": String(repeating: "a", count: 64), "semanticRevision": 7],
            "contradictionSearch": ["sourceSnapshot": ["digest": String(repeating: "b", count: 64)]],
            "goalGovernanceConvergence": ["state": "PROJECTED"],
            "evidenceDependencyApplicability": [],
            "claimEvidenceApplicability": [],
        ])
        TraceURLProtocol.reset(statusCode: 200, payload: payload)
        let client = traceClient(collector: LockedTraceCollector())

        let readback = try await client.fetchGoalClaimGraphWithRawBody(
            accessToken: "SEMANTIC_PROGRESS_READ_TOKEN",
            workspaceId: workspaceId,
            sessionId: sessionId,
            goalId: goalId,
            jobId: jobId,
            executionRunId: runId,
        )

        #expect(readback.goalId == goalId)
        #expect(readback.rawBody == payload)
        #expect(TraceURLProtocol.requestCount == 1)
        let request = try #require(TraceURLProtocol.lastRequest)
        #expect(request.httpMethod == "GET")
        #expect(request.url?.path == "/v1/goals/\(goalId)/claim-graph")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer SEMANTIC_PROGRESS_READ_TOKEN")
        let query = URLComponents(url: try #require(request.url), resolvingAgainstBaseURL: false)?.queryItems ?? []
        #expect(Dictionary(uniqueKeysWithValues: query.compactMap { item in item.value.map { (item.name, $0) } }) == [
            "workspaceId": workspaceId,
            "sessionId": sessionId,
            "jobId": jobId,
            "executionRunId": runId,
        ])
    }

    @Test
    func createControlSessionOmitsTheFenceAndResumeSendsTheExactExpectedSession() async throws {
        let sessionId = "11111111-1111-4111-8111-111111111111"
        let workspaceId = "22222222-2222-4222-8222-222222222222"
        let deviceId = "33333333-3333-4333-8333-333333333333"
        let payload = try JSONSerialization.data(withJSONObject: [
            "sessionId": sessionId,
            "workspaceId": workspaceId,
            "deviceId": deviceId,
            "projectRef": "m2c-internal-acceptance-20261119",
            "authorityRevision": 5,
            "status": "ACTIVE",
        ])
        TraceURLProtocol.reset(statusCode: 200, payload: payload)
        let client = traceClient(collector: LockedTraceCollector())

        let created = try await client.createControlSession(
            accessToken: "PLANLOOP_OWNER_ACCESS_TOKEN",
            deviceId: deviceId,
            workspaceId: workspaceId,
            projectRef: "m2c-internal-acceptance-20261119",
        )
        #expect(created.sessionId == sessionId)
        let createBody = try #require(TraceURLProtocol.lastRequestBody)
        let createObject = try #require(JSONSerialization.jsonObject(with: createBody) as? [String: Any])
        #expect(Set(createObject.keys) == Set(["deviceId", "workspaceId", "projectRef"]))

        TraceURLProtocol.reset(statusCode: 200, payload: payload)

        let response = try await client.resumeControlSession(
            accessToken: "PLANLOOP_OWNER_ACCESS_TOKEN",
            deviceId: deviceId,
            workspaceId: workspaceId,
            projectRef: "m2c-internal-acceptance-20261119",
            expectedSessionId: sessionId,
        )

        #expect(response.sessionId == sessionId)
        #expect(TraceURLProtocol.requestCount == 1)
        let request = try #require(TraceURLProtocol.lastRequest)
        #expect(request.httpMethod == "POST")
        #expect(request.url?.path == "/v1/control-sessions")
        let body = try #require(TraceURLProtocol.lastRequestBody)
        let object = try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
        #expect(Set(object.keys) == Set(["deviceId", "workspaceId", "projectRef", "expectedSessionId"]))
        #expect(object["expectedSessionId"] as? String == sessionId)
        #expect(object["deviceId"] as? String == deviceId)
        #expect(object["workspaceId"] as? String == workspaceId)
        #expect(object["projectRef"] as? String == "m2c-internal-acceptance-20261119")
    }

    @Test
    func acc2ShadowAttemptReportPOSTUsesTheSignedReportRouteAndValidatesReceipt() async throws {
        let signature = String(repeating: "A", count: 86)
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
            goalId: attempt.goalId,
            goalVersionId: "22222222-2222-4222-8222-222222222222",
            goalVersionDigest: String(repeating: "1", count: 64),
            repositoryId: attempt.repositoryId,
            repositoryBindingId: "44444444-4444-4444-8444-444444444444",
            authorityRevision: 7,
            jobId: "55555555-5555-4555-8555-555555555555",
            executionRunId: attempt.executionRunId,
            baselineSemanticRevision: 10,
            attempt: attempt,
        )
        let canonicalDigest = SHA256.hash(data: facts.canonicalBytes()).map { String(format: "%02x", $0) }.joined()
        let reportDigest = SHA256.hash(data: Data("\(canonicalDigest):\(signature)".utf8)).map { String(format: "%02x", $0) }.joined()
        let acceptedAt = facts.attempt.completedAt
        let gains = Dictionary(uniqueKeysWithValues: ["NEW_EVIDENCE", "NEW_STATE", "NEW_CLAIM", "NEW_ARTIFACT", "NEW_FAILURE_CLASS", "NEW_DEPENDENCY"].map { key in
            (key, ["value": "NOT_PROVEN", "sourceRefs": [String](), "observedAt": acceptedAt] as [String: Any])
        })
        let receipt: [String: Any] = [
            "state": "RECORDED",
            "reportId": "77777777-7777-4777-8777-777777777777",
            "sequence": 1,
            "requestId": facts.requestId,
            "reportDigest": reportDigest,
            "acceptedAt": acceptedAt,
            "scope": [
                "organizationId": facts.organizationId, "workspaceId": facts.workspaceId,
                "sessionId": facts.sessionId, "membershipId": "88888888-8888-4888-8888-888888888888",
                "deviceId": facts.deviceId, "goalId": facts.goalId,
                "goalVersionId": facts.goalVersionId, "goalVersionDigest": facts.goalVersionDigest,
                "repositoryId": facts.repositoryId, "repositoryBindingId": facts.repositoryBindingId,
                "authorityRevision": facts.authorityRevision, "jobId": facts.jobId,
                "executionRunId": facts.executionRunId,
            ],
            "attempt": try JSONSerialization.jsonObject(with: JSONEncoder().encode(attempt)),
            "source": "DEVICE_SIGNED_REPORT",
            "attemptAttribution": "NOT_PROVEN",
            "gains": gains,
            "executionControl": "NONE",
            "enforcement": "DISABLED",
        ] as [String: Any]
        TraceURLProtocol.reset(statusCode: 201, payload: try JSONSerialization.data(withJSONObject: receipt))
        let client = traceClient(collector: LockedTraceCollector())
        let response = try await client.submitAcc2ShadowAttemptReport(
            accessToken: "ACC2_SHADOW_OWNER_TOKEN",
            membershipId: "88888888-8888-4888-8888-888888888888",
            envelope: DesktopAcc2ShadowAttemptReportEnvelopeV1(facts: facts, deviceKeySignature: signature),
        )
        #expect(response.reportId == receipt["reportId"] as? String)
        #expect(response.attemptAttribution == "NOT_PROVEN")
        #expect(TraceURLProtocol.requestCount == 1)
        let request = try #require(TraceURLProtocol.lastRequest)
        #expect(request.httpMethod == "POST")
        #expect(request.url?.path == "/v1/goals/\(facts.goalId)/acc2-shadow-attempt-reports")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer ACC2_SHADOW_OWNER_TOKEN")
        #expect(request.value(forHTTPHeaderField: "Cache-Control") == "no-store")
        let requestBody = try #require(TraceURLProtocol.lastRequestBody)
        let decoded = try #require(JSONSerialization.jsonObject(with: requestBody) as? [String: Any])
        #expect(Set(decoded.keys) == ["contractVersion", "messageType", "facts", "deviceKeySignature"])
        #expect(decoded["deviceKeySignature"] as? String == signature)
    }

    @Test
    func acc2ShadowAttemptReportReadbackUsesBoundedPagedCurrentAuthorityRoute() async throws {
        let goalId = "11111111-1111-4111-8111-111111111111"
        let workspaceId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
        let sessionId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
        let runId = "66666666-6666-4666-8666-666666666666"
        let scope: [String: Any] = [
            "organizationId": "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
            "workspaceId": workspaceId,
            "sessionId": sessionId,
            "membershipId": "88888888-8888-4888-8888-888888888888",
            "deviceId": "ffffffff-ffff-4fff-8fff-ffffffffffff",
            "goalId": goalId,
            "goalVersionId": "22222222-2222-4222-8222-222222222222",
            "goalVersionDigest": String(repeating: "1", count: 64),
            "repositoryId": "33333333-3333-4333-8333-333333333333",
            "repositoryBindingId": "44444444-4444-4444-8444-444444444444",
            "authorityRevision": 7,
        ]
        var reportScope = scope
        reportScope["jobId"] = "55555555-5555-4555-8555-555555555555"
        reportScope["executionRunId"] = runId
        let attempt: [String: Any] = [
            "goalId": goalId, "repositoryId": "33333333-3333-4333-8333-333333333333",
            "executionRunId": runId, "authorityRevision": 7, "laneId": "writer:goal",
            "strategyId": "acc2-v1-\(String(repeating: "f", count: 64))", "turn": 2,
            "attemptOrdinal": 3, "completionOrdinal": 4,
            "startedAt": "2026-12-12T11:59:58.000Z", "completedAt": "2026-12-12T12:00:00.000Z",
        ]
        let acceptedAt = "2026-12-12T12:00:00.000Z"
        let gains = Dictionary(uniqueKeysWithValues: ["NEW_EVIDENCE", "NEW_STATE", "NEW_CLAIM", "NEW_ARTIFACT", "NEW_FAILURE_CLASS", "NEW_DEPENDENCY"].map { key in
            (key, ["value": "NOT_PROVEN", "sourceRefs": [String](), "observedAt": acceptedAt] as [String: Any])
        })
        let payload: [String: Any] = [
            "schemaVersion": 1, "state": "PROJECTED", "scope": scope,
            "observedThrough": "2026-12-12T12:00:01.000Z",
            "reports": [[
                "reportId": "77777777-7777-4777-8777-777777777777", "sequence": 4,
                "requestId": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "reportDigest": String(repeating: "d", count: 64),
                "acceptedAt": acceptedAt, "source": "DEVICE_SIGNED_REPORT", "attemptAttribution": "NOT_PROVEN",
                "scope": reportScope, "attempt": attempt, "gains": gains, "executionControl": "NONE", "enforcement": "DISABLED",
            ]],
            "nextBeforeSequence": 4, "hasMore": true, "truncated": true,
            "executionControl": "NONE", "enforcement": "DISABLED",
        ]
        TraceURLProtocol.reset(statusCode: 200, payload: try JSONSerialization.data(withJSONObject: payload))
        let client = traceClient(collector: LockedTraceCollector())
        let readback = try await client.readAcc2ShadowAttemptReports(
            accessToken: "ACC2_SHADOW_OWNER_TOKEN",
            workspaceId: workspaceId,
            sessionId: sessionId,
            goalId: goalId,
            beforeSequence: nil,
        )
        #expect(readback.reports.count == 1)
        #expect(readback.reports[0].attempt.executionRunId == runId)
        #expect(readback.reports[0].attemptAttribution == "NOT_PROVEN")
        let request = try #require(TraceURLProtocol.lastRequest)
        #expect(request.httpMethod == "GET")
        #expect(request.url?.path == "/v1/goals/\(goalId)/acc2-shadow-attempt-reports")
        let queryItems = URLComponents(url: try #require(request.url), resolvingAgainstBaseURL: false)?.queryItems ?? []
        #expect(Dictionary(uniqueKeysWithValues: queryItems.compactMap { item in item.value.map { (item.name, $0) } }) == [
            "workspaceId": workspaceId, "sessionId": sessionId, "limit": "64",
        ])
    }

    @Test
    func freshSessionNon2xxEmitsOrderedBoundedCloudStages() async throws {
        let accessToken = "FRESH_SESSION_ACCESS_TOKEN_CANARY"
        let workspaceId = "00000000-0000-0000-0000-000000000002"
        TraceURLProtocol.reset(
            statusCode: 403,
            payload: Data("{\"error\":\"MEMBERSHIP_NOT_AUTHORIZED\"}".utf8),
        )
        let collector = LockedTraceCollector()
        let client = traceClient(collector: collector)

        await expectRejected {
            _ = try await client.fetchFreshSessionWorkContext(
                accessToken: accessToken,
                workspaceId: workspaceId,
                repositoryId: nil,
                projectRef: nil,
            )
        }

        #expect(collector.events.map(\.stage) == [
            "freshSessionWorkContext.request.started",
            "freshSessionWorkContext.response.received",
            "cloud.request.rejected",
        ])
        let details = collector.events.map(\.detail).joined(separator: "\n")
        #expect(details.contains("status=403"))
        #expect(details.contains("MEMBERSHIP_NOT_AUTHORIZED"))
        #expect(!details.contains(accessToken))
        #expect(!details.contains(workspaceId))
    }

    @Test
    func freshSessionInvalidJsonAndInvalidDtoEmitDecodeFailure() async throws {
        for payload in [Data("not-json".utf8), Data("{}".utf8)] {
            TraceURLProtocol.reset(statusCode: 200, payload: payload)
            let collector = LockedTraceCollector()
            let client = traceClient(collector: collector)

            await expectInvalidResponse {
                _ = try await client.fetchFreshSessionWorkContext(
                    accessToken: "access-token",
                    workspaceId: nil,
                    repositoryId: nil,
                    projectRef: nil,
                )
            }

            #expect(collector.events.map(\.stage) == [
                "freshSessionWorkContext.request.started",
                "freshSessionWorkContext.response.received",
                "freshSessionWorkContext.decode.failed",
            ])
        }
    }

    @Test
    func freshSessionValidReadbackEmitsResponseStagesWithoutPersistingRequestDetails() async throws {
        TraceURLProtocol.reset(
            statusCode: 200,
            payload: try JSONSerialization.data(withJSONObject: Self.freshSessionWorkContextObject()),
        )
        let collector = LockedTraceCollector()
        let client = traceClient(collector: collector)

        let readback = try await client.fetchFreshSessionWorkContext(
            accessToken: "FRESH_SESSION_ACCESS_TOKEN_CANARY",
            workspaceId: nil,
            repositoryId: nil,
            projectRef: nil,
        )

        #expect(readback.kind == "planloop.fresh-session-work-context-discovery")
        #expect(collector.events.map(\.stage) == [
            "freshSessionWorkContext.request.started",
            "freshSessionWorkContext.response.received",
        ])
        let details = collector.events.map(\.detail).joined(separator: "\n")
        #expect(!details.contains("FRESH_SESSION_ACCESS_TOKEN_CANARY"))
        #expect(!details.contains("00000000-0000-0000-0000-000000000002"))
    }

    @Test
    func custodySigningFailsBeforeDeviceSignerWithoutOpaqueCloudDurabilityReadback() async throws {
        let signer = RecordingDeviceIdentity()
        let client = CloudDeviceClient(baseURL: URL(string: "https://cloud.example")!, identity: signer)
        let digest = String(repeating: "a", count: 64)
        let head = String(repeating: "b", count: 40)
        let worktree = ExecutionAdmissionObservationV1WorktreeIdentity(
            pathDigest: digest,
            device: "1",
            inode: "2",
            locationRevision: 1,
        )
        let facts = GoalGitCustodyObservationV1Facts(
            organizationId: "00000000-0000-4000-8000-000000000001",
            workspaceId: "00000000-0000-4000-8000-000000000002",
            sessionId: "00000000-0000-4000-8000-000000000003",
            deviceId: "00000000-0000-4000-8000-000000000004",
            intentId: "intent-1",
            repositoryId: "00000000-0000-4000-8000-000000000005",
            goalId: "00000000-0000-4000-8000-000000000006",
            goalVersionId: "00000000-0000-4000-8000-000000000007",
            repositoryBindingId: "00000000-0000-4000-8000-000000000008",
            branch: "main",
            head: head,
            statusDigest: digest,
            worktreeIdentity: worktree,
            requestId: "00000000-0000-4000-8000-000000000009",
            nonce: "nonce-12345678",
            issuedAt: "2026-10-03T00:00:00.000Z",
            engineeringExecutionJobId: "00000000-0000-4000-8000-000000000010",
            executionRunId: "00000000-0000-4000-8000-000000000011",
            writerLeaseId: "lease-epoch-3",
            terminalProofDigest: digest,
            custodyRevision: 1,
            baselineCommit: head,
            expectedCommitTreeOid: head,
            escrowDigest: digest,
            diffSha256: digest,
            changedPathsDigest: digest,
            observation: GoalGitCustodyObservationV1Observation(
                branchRef: "refs/heads/main",
                worktreeStatusDigest: digest,
                worktreeState: "CLEAN",
                indexState: "CLEAN",
                currentHead: head,
                canonicalHead: head,
                remoteHead: nil,
                committedSha: nil,
                commitTree: nil,
                expectedParent: nil,
                canonicalAncestors: [],
                remoteAncestors: [],
                uniqueCommits: [],
                changedPaths: ["src/main.ts"],
                changedPathsDigest: digest,
                currentCandidateBytesDigest: digest,
                escrowBytesDigest: digest,
                escrowStorageClass: "EXTERNAL_DURABLE",
                escrowManifestDigest: digest,
                remoteObservedAt: nil,
                integrationContainment: "EXACT",
                remoteContainment: "EXACT",
                retirementObservedAt: nil,
                retirementReferenceDigest: nil,
            ),
        )

        await expectInvalidResponse {
            _ = try await client.prepareGoalGitCustodyObservation(
                facts: facts,
                acceptedAuthority: nil,
                externalDurableAdmission: nil,
                terminalContext: nil,
            )
        }
        #expect(signer.signedBytes.isEmpty)
    }

    @Test
    func asyncEnrollmentAndHeartbeatBuildersUseAsyncSigner() async throws {
        let identity = AsyncCloudIdentity()
        let client = CloudDeviceClient(
            baseURL: URL(string: "https://cloud.example")!,
            identity: identity,
        )

        let enrollment = try await client.makeEnrollmentRequestAsync(
            accessToken: "access-token",
            deviceId: "00000000-0000-0000-0000-000000000001",
            organizationId: "00000000-0000-0000-0000-000000000002",
            workspaceId: "00000000-0000-0000-0000-000000000003",
            membershipId: "00000000-0000-0000-0000-000000000004",
            idempotencyKey: "idempotency-key",
            challengeId: "00000000-0000-0000-0000-000000000005",
            nonce: "nonce-12345678",
            issuedAt: "2026-07-28T00:00:00Z",
            identity: identity,
        )
        let heartbeat = try await client.makeHeartbeatRequestAsync(
            deviceId: "00000000-0000-0000-0000-000000000001",
            organizationId: "00000000-0000-0000-0000-000000000002",
            issuedAt: "2026-07-28T00:00:00Z",
            nonce: "nonce-12345678",
            status: "ONLINE",
            runtimeVersion: "PlanLoopDesktop/test",
            identity: identity,
        )

        #expect(enrollment.url?.path == "/v1/devices/enrollment")
        #expect(heartbeat.url?.path == "/v1/devices/00000000-0000-0000-0000-000000000001/heartbeat")
        #expect(identity.asyncPublicKeyCount == 1)
        #expect(identity.asyncSignCount == 2)
        #expect(identity.syncPublicKeyCount == 0)
        #expect(identity.syncSignCount == 0)
    }

    @Test
    func enrollmentUsesPreparedIdentitySignerInsteadOfCanonicalStoreSigner() async throws {
        let deviceId = "00000000-0000-0000-0000-000000000001"
        let accepted = try JSONSerialization.data(withJSONObject: [
            "requestId": "00000000-0000-0000-0000-000000000006",
            "deviceId": deviceId,
            "status": "APPROVED",
        ])
        TraceURLProtocol.reset(statusCode: 202, payload: accepted)
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [TraceURLProtocol.self]
        let canonicalIdentity = AsyncCloudIdentity()
        let preparedIdentity = AsyncCloudIdentity()
        let client = CloudDeviceClient(
            baseURL: URL(string: "https://cloud.example")!,
            session: URLSession(configuration: configuration),
            identity: canonicalIdentity,
        )

        let response = try await client.enroll(
            accessToken: "access-token",
            deviceId: deviceId,
            organizationId: "00000000-0000-0000-0000-000000000002",
            workspaceId: "00000000-0000-0000-0000-000000000003",
            membershipId: "00000000-0000-0000-0000-000000000004",
            idempotencyKey: "idempotency-key",
            challengeId: "00000000-0000-0000-0000-000000000005",
            nonce: "nonce-12345678",
            issuedAt: "2026-12-08T00:00:00Z",
            proofSigner: preparedIdentity,
        )

        #expect(response.deviceId == deviceId)
        #expect(canonicalIdentity.asyncPublicKeyCount == 0)
        #expect(canonicalIdentity.asyncSignCount == 0)
        #expect(preparedIdentity.asyncPublicKeyCount == 1)
        #expect(preparedIdentity.asyncSignCount == 1)
        let request = try #require(TraceURLProtocol.lastRequest)
        #expect(request.url?.path == "/v1/devices/enrollment")
        #expect(request.httpMethod == "POST")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer access-token")
        let body = try #require(TraceURLProtocol.lastRequestBody)
        let payload = try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
        #expect(payload["publicKeyPem"] as? String == "async-public-key")
        #expect(payload["deviceKeySignature"] as? String == "async-signature")
    }

    @Test
    func enrollmentUsesPreparedIdentitySignerWithoutPromotingItFirst() async throws {
        let deviceId = "00000000-0000-0000-0000-000000000001"
        let accepted = try JSONSerialization.data(withJSONObject: [
            "requestId": "00000000-0000-0000-0000-000000000006",
            "deviceId": deviceId,
            "status": "APPROVED",
        ])
        TraceURLProtocol.reset(statusCode: 202, payload: accepted)
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [TraceURLProtocol.self]
        let canonicalIdentity = AsyncCloudIdentity()
        let preparedIdentity = AsyncCloudIdentity()
        let client = CloudDeviceClient(
            baseURL: URL(string: "https://cloud.example")!,
            session: URLSession(configuration: configuration),
            identity: canonicalIdentity,
        )

        let result = try await client.enroll(
            accessToken: "access-token",
            deviceId: deviceId,
            organizationId: "00000000-0000-0000-0000-000000000002",
            workspaceId: "00000000-0000-0000-0000-000000000003",
            membershipId: "00000000-0000-0000-0000-000000000004",
            idempotencyKey: "idempotency-key",
            challengeId: "00000000-0000-0000-0000-000000000005",
            nonce: "nonce-12345678",
            issuedAt: "2026-12-08T00:00:00Z",
            proofSigner: preparedIdentity,
        )

        #expect(result.deviceId == deviceId)
        #expect(canonicalIdentity.asyncPublicKeyCount == 0)
        #expect(canonicalIdentity.asyncSignCount == 0)
        #expect(preparedIdentity.asyncPublicKeyCount == 1)
        #expect(preparedIdentity.asyncSignCount == 1)
        let request = try #require(TraceURLProtocol.lastRequest)
        #expect(request.url?.path == "/v1/devices/enrollment")
        #expect(request.httpMethod == "POST")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer access-token")
        let body = try #require(TraceURLProtocol.lastRequestBody)
        let payload = try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
        #expect(payload["publicKeyPem"] as? String == "async-public-key")
        #expect(payload["deviceKeySignature"] as? String == "async-signature")
    }

    @Test
    func firstPartyHumanAuthUsesOnlyCloudOwnedEndpoints() async throws {
        let client = CloudDeviceClient(baseURL: URL(string: "https://cloud.example")!)

        let provider = try await client.discoverPlanLoopHumanAuth()

        #expect(provider.providerBindingId == "planloop-first-party-human-auth")
        #expect(provider.authorizationIssuer == "https://cloud.example")
        #expect(provider.canonicalAudience == "planloop-desktop")
        #expect(provider.authorizationEndpoint.absoluteString == "https://cloud.example/v1/auth/human/authorize")
        #expect(provider.tokenEndpoint.absoluteString == "https://cloud.example/v1/auth/human/token")
        #expect(provider.clientId == "planloop-desktop")
        #expect(provider.scopes == ["openid", "offline_access"])
        #expect(provider.revocationEndpoint?.absoluteString == "https://cloud.example/v1/auth/human/revoke")
        #expect(provider.pkceMethod == "S256")
        #expect(provider.redirectUri == "com.planloop.desktop://oauth/callback")
    }

    @Test
    func challenge403EmitsExactOperationStatusAndErrorCode() async throws {
        TraceURLProtocol.reset(statusCode: 403, payload: Data("{\"error\":\"MEMBERSHIP_NOT_AUTHORIZED\"}".utf8))
        let collector = LockedTraceCollector()
        let client = traceClient(collector: collector)

        await expectRejected {
            _ = try await client.requestEnrollmentChallenge(
                accessToken: "access-token",
                deviceId: "00000000-0000-0000-0000-000000000001",
                organizationId: "00000000-0000-0000-0000-000000000002",
                workspaceId: "00000000-0000-0000-0000-000000000003",
                membershipId: "00000000-0000-0000-0000-000000000004",
            )
        }

        #expect(collector.rejectionDetails == [
            "operation=enrollmentChallenge method=POST route=/v1/devices/enrollment-challenges status=403 error=MEMBERSHIP_NOT_AUTHORIZED",
        ])
    }

    @Test
    func activeDeviceReenrollmentCodeIsPreservedForBoundedResume() async throws {
        TraceURLProtocol.reset(statusCode: 409, payload: Data("{\"error\":\"ACTIVE_DEVICE_REENROLLMENT_FORBIDDEN\"}".utf8))
        let client = traceClient(collector: LockedTraceCollector())

        do {
            _ = try await client.requestEnrollmentChallenge(
                accessToken: "access-token",
                deviceId: "00000000-0000-0000-0000-000000000001",
                organizationId: "00000000-0000-0000-0000-000000000002",
                workspaceId: "00000000-0000-0000-0000-000000000003",
                membershipId: "00000000-0000-0000-0000-000000000004",
            )
            Issue.record("challenge unexpectedly succeeded")
        } catch let error as CloudDeviceClientError {
            #expect(error.statusCode == 409)
            #expect(error.cloudErrorCode == "ACTIVE_DEVICE_REENROLLMENT_FORBIDDEN")
            #expect(error.isActiveDeviceReenrollmentForbidden)
        }
    }

    @Test
    func registrationReadbackRequiresExactMembershipAndActiveDevice() async throws {
        let deviceId = "00000000-0000-0000-0000-000000000001"
        let organizationId = "00000000-0000-0000-0000-000000000002"
        let workspaceId = "00000000-0000-0000-0000-000000000003"
        let membershipId = "00000000-0000-0000-0000-000000000004"
        let differentMembership = "00000000-0000-0000-0000-000000000005"
        let client = traceClient(collector: LockedTraceCollector())
        let cases = [
            (membershipId, "ACTIVE", true),
            (differentMembership, "ACTIVE", false),
            (membershipId, "REVOKED", false),
        ]

        for (returnedMembership, status, expected) in cases {
            let item = [
                "deviceId": deviceId,
                "organizationId": organizationId,
                "workspaceId": workspaceId,
                "membershipId": returnedMembership,
                "status": status,
            ]
            let payload = try JSONSerialization.data(withJSONObject: ["devices": [item]])
            TraceURLProtocol.reset(statusCode: 200, payload: payload)
            let registered = try await client.isRegisteredDeviceActive(
                accessToken: "access-token",
                deviceId: deviceId,
                organizationId: organizationId,
                workspaceId: workspaceId,
                membershipId: membershipId,
            )

            #expect(registered == expected)
            let request = try #require(TraceURLProtocol.lastRequest)
            #expect(request.httpMethod == "GET")
            #expect(request.url?.path == "/v1/workspaces/\(workspaceId)/memberships/\(membershipId)/devices")
            #expect(request.url?.query == "organizationId=\(organizationId)")
            #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer access-token")
        }
    }

    @Test
    func enrollmentRequestsNeverSendInternalBetaRecoveryHeader() throws {
        let client = CloudDeviceClient(
            baseURL: URL(string: "https://cloud.example")!,
            identity: AsyncCloudIdentity(),
        )

        let challenge = try client.makeEnrollmentChallengeRequest(
            accessToken: "access-token",
            deviceId: "00000000-0000-0000-0000-000000000001",
            organizationId: "00000000-0000-0000-0000-000000000002",
            workspaceId: "00000000-0000-0000-0000-000000000003",
            membershipId: "00000000-0000-0000-0000-000000000004",
        )
        let enrollment = try client.makeEnrollmentRequest(
            accessToken: "access-token",
            deviceId: "00000000-0000-0000-0000-000000000001",
            organizationId: "00000000-0000-0000-0000-000000000002",
            workspaceId: "00000000-0000-0000-0000-000000000003",
            membershipId: "00000000-0000-0000-0000-000000000004",
            idempotencyKey: "idempotency-key",
            challengeId: "00000000-0000-0000-0000-000000000005",
            nonce: "nonce-12345678",
            issuedAt: "2026-07-28T00:00:00Z",
        )

        #expect(challenge.value(forHTTPHeaderField: "X-PlanLoop-Internal-Beta-Recovery") == nil)
        #expect(enrollment.value(forHTTPHeaderField: "X-PlanLoop-Internal-Beta-Recovery") == nil)
    }

    @Test
    func enrollment403EmitsExactOperationStatusAndErrorCode() async throws {
        TraceURLProtocol.reset(statusCode: 403, payload: Data("{\"error\":\"MEMBERSHIP_BINDING_MISMATCH\"}".utf8))
        let collector = LockedTraceCollector()
        let client = traceClient(collector: collector)

        await expectRejected {
            _ = try await client.enroll(
                accessToken: "access-token",
                deviceId: "00000000-0000-0000-0000-000000000001",
                organizationId: "00000000-0000-0000-0000-000000000002",
                workspaceId: "00000000-0000-0000-0000-000000000003",
                membershipId: "00000000-0000-0000-0000-000000000004",
                idempotencyKey: "idempotency-key",
                challengeId: "00000000-0000-0000-0000-000000000005",
                nonce: "nonce-12345678",
                issuedAt: "2026-07-28T00:00:00Z",
            )
        }

        #expect(collector.rejectionDetails == [
            "operation=enrollmentSubmission method=POST route=/v1/devices/enrollment status=403 error=MEMBERSHIP_BINDING_MISMATCH",
        ])
    }

    @Test
    func status403UsesTemplateRouteWithoutRequestId() async throws {
        TraceURLProtocol.reset(statusCode: 403, payload: Data("{\"error\":\"ORGANIZATION_MISMATCH\"}".utf8))
        let collector = LockedTraceCollector()
        let client = traceClient(collector: collector)

        await expectRejected {
            _ = try await client.enrollmentStatus(
                accessToken: "access-token",
                requestId: "00000000-0000-0000-0000-000000000006",
            )
        }

        #expect(collector.rejectionDetails == [
            "operation=enrollmentStatus method=GET route=/v1/devices/enrollment-requests/:requestId status=403 error=ORGANIZATION_MISMATCH",
        ])
        #expect(!collector.rejectionDetails.joined().contains("00000000-0000-0000-0000-000000000006"))
    }

    @Test
    func allProtectedOperationTracesContainNoSensitiveRequestFields() async throws {
        TraceURLProtocol.reset(statusCode: 403, payload: Data("{\"error\":\"MEMBERSHIP_NOT_AUTHORIZED\"}".utf8))
        let collector = LockedTraceCollector()
        let client = traceClient(collector: collector)

        await expectRejected {
            _ = try await client.requestEnrollmentChallenge(
                accessToken: "access-token",
                deviceId: "00000000-0000-0000-0000-000000000001",
                organizationId: "00000000-0000-0000-0000-000000000002",
                workspaceId: "00000000-0000-0000-0000-000000000003",
                membershipId: "00000000-0000-0000-0000-000000000004",
            )
        }
        await expectRejected {
            _ = try await client.enroll(
                accessToken: "access-token",
                deviceId: "00000000-0000-0000-0000-000000000001",
                organizationId: "00000000-0000-0000-0000-000000000002",
                workspaceId: "00000000-0000-0000-0000-000000000003",
                membershipId: "00000000-0000-0000-0000-000000000004",
                idempotencyKey: "idempotency-key",
                challengeId: "00000000-0000-0000-0000-000000000005",
                nonce: "nonce-12345678",
                issuedAt: "2026-07-28T00:00:00Z",
            )
        }
        await expectRejected {
            _ = try await client.enrollmentStatus(accessToken: "access-token", requestId: "00000000-0000-0000-0000-000000000006")
        }
        await expectRejected {
            _ = try await client.approveEnrollment(accessToken: "access-token", requestId: "00000000-0000-0000-0000-000000000006")
        }
        await expectRejected {
            _ = try await client.createControlSession(
                accessToken: "access-token",
                deviceId: "00000000-0000-0000-0000-000000000001",
                workspaceId: "00000000-0000-0000-0000-000000000003",
                projectRef: "project-ref",
            )
        }
        await expectRejected {
            _ = try await client.issueReadonlyCapability(
                accessToken: "access-token",
                sessionId: "00000000-0000-0000-0000-000000000007",
                ttlSeconds: 300,
            )
        }

        let trace = collector.rejectionDetails.joined(separator: "\n")
        #expect(collector.rejectionDetails.count == 6)
        #expect(collector.rejectionDetails.allSatisfy { $0.contains("status=403") })
        #expect(trace.contains("operation=enrollmentChallenge"))
        #expect(trace.contains("operation=enrollmentSubmission"))
        #expect(trace.contains("operation=enrollmentStatus"))
        #expect(trace.contains("operation=enrollmentApproval"))
        #expect(trace.contains("operation=controlSession"))
        #expect(trace.contains("operation=capabilityIssuance"))
        for forbidden in [
            "Authorization",
            "access-token",
            "00000000-0000-0000-0000-000000000001",
            "00000000-0000-0000-0000-000000000002",
            "00000000-0000-0000-0000-000000000003",
            "00000000-0000-0000-0000-000000000004",
            "00000000-0000-0000-0000-000000000005",
            "00000000-0000-0000-0000-000000000006",
            "00000000-0000-0000-0000-000000000007",
            "nonce-12345678",
            "sync-public-key",
            "sync-signature",
        ] {
            #expect(!trace.contains(forbidden))
        }
    }

    @Test
    func issueReadonlyCapabilityUsesExistingSessionRouteAndValidatesCloudGrant() async throws {
        let sessionId = "00000000-0000-0000-0000-000000000007"
        let token = String(repeating: "opaque-token_", count: 5)
        let formatter = ISO8601DateFormatter()
        let expiresAt = formatter.string(from: Date(timeIntervalSinceNow: 120))
        let payload = try JSONSerialization.data(withJSONObject: [
            "capabilityId": "00000000-0000-0000-0000-000000000008",
            "token": token,
            "scope": ["readonly_filesystem"],
            "expiresAt": expiresAt,
        ])
        TraceURLProtocol.reset(statusCode: 200, payload: payload)
        let collector = LockedTraceCollector()
        let client = traceClient(collector: collector)

        let grant = try await client.issueReadonlyCapability(
            accessToken: "human-access-token",
            sessionId: sessionId,
            ttlSeconds: 120,
        )

        #expect(grant.capabilityId == "00000000-0000-0000-0000-000000000008")
        #expect(grant.sessionId == sessionId)
        #expect(grant.token == token)
        #expect(grant.scope == .readonlyFilesystem)
        #expect(grant.expiresAt > Date())

        let request = try #require(TraceURLProtocol.lastRequest)
        #expect(request.url?.path == "/v1/control-sessions/\(sessionId)/capabilities")
        #expect(request.httpMethod == "POST")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer human-access-token")
        #expect(request.value(forHTTPHeaderField: "Cache-Control") == "no-store")
        let requestBody = try #require(TraceURLProtocol.lastRequestBody)
        let body = try #require(JSONSerialization.jsonObject(with: requestBody) as? [String: Int])
        #expect(body == ["ttlSeconds": 120])
        let trace = collector.events.map(\.detail).joined(separator: "\n")
        #expect(!trace.contains("human-access-token"))
        #expect(!trace.contains(token))
    }

    @Test
    func writerLeaseAuthorityReadUsesExactRouteAndStrictCustodyProjection() async throws {
        let accessToken = "DESKTOP_OWNER_BEARER_CANARY_0123456789"
        TraceURLProtocol.reset(
            statusCode: 200,
            payload: try JSONSerialization.data(withJSONObject: Self.writerLeaseAuthorityObject()),
        )
        let collector = LockedTraceCollector()
        let client = traceClient(collector: collector)
        let workspaceId = "00000000-0000-0000-0000-000000000002"
        let repositoryBindingId = "goal-repo-binding-1"

        let readback = try await client.fetchWriterLeaseAuthority(
            accessToken: accessToken,
            workspaceId: workspaceId,
            repositoryBindingId: repositoryBindingId,
        )

        #expect(readback.authorityScope == "CUSTODY_LEDGER_ONLY")
        #expect(readback.resolutionStatus == .active)
        #expect(readback.writerAuthority == .active)
        #expect(readback.lease?.executionRunId == "execution-run-01")
        #expect(readback.lease?.repositoryBindingId == repositoryBindingId)
        #expect(readback.lease?.allowedRelativePaths == ["Sources/PlanLoopDesktop.swift"])

        let request = try #require(TraceURLProtocol.lastRequest)
        #expect(request.httpMethod == "GET")
        #expect(request.url?.path == "/v1/writer-leases/authority")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer \(accessToken)")
        #expect(request.value(forHTTPHeaderField: "Cache-Control") == "no-store")
        let url = try #require(request.url)
        #expect(!url.absoluteString.contains(accessToken))
        let queryItems = try #require(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems)
        #expect(Set(queryItems.map(\.name)) == Set(["workspaceId", "repositoryBindingId"]))
        let query = Dictionary(uniqueKeysWithValues: queryItems.map { ($0.name, $0.value ?? "") })
        #expect(query["workspaceId"] == workspaceId)
        #expect(query["repositoryBindingId"] == repositoryBindingId)
        #expect(collector.events.map(\.detail).joined().contains(accessToken) == false)
    }

    @Test
    func writerLeaseRenewalPostsTheExactRunIdentityAndCurrentRenewalWindow() async throws {
        let accessToken = "WRITER_RENEWAL_BEARER_CANARY_0123456789"
        let organizationId = "00000000-0000-0000-0000-000000000001"
        let workspaceId = "00000000-0000-0000-0000-000000000002"
        let sessionId = "00000000-0000-0000-0000-000000000003"
        let deviceId = "00000000-0000-0000-0000-000000000004"
        let goalId = "00000000-0000-0000-0000-000000000005"
        let goalVersionId = "00000000-0000-0000-0000-000000000006"
        let repositoryId = "00000000-0000-0000-0000-000000000007"
        let repositoryBindingId = "00000000-0000-0000-0000-00000000000a"
        let jobId = "00000000-0000-0000-0000-000000000008"
        let executionRunId = "00000000-0000-0000-0000-000000000009"
        let expectedExpiresAt = "2026-12-09T13:50:00.000Z"
        let expectedRenewBy = "2026-12-09T13:42:00.000Z"
        let locationPathDigest = String(repeating: "d", count: 64)
        let renewal = DesktopWriterLeaseRenewalRequest(
            organizationId: organizationId,
            workspaceId: workspaceId,
            sessionId: sessionId,
            deviceId: deviceId,
            goalId: goalId,
            goalVersionId: goalVersionId,
            repositoryId: repositoryId,
            repositoryBindingId: repositoryBindingId,
            jobId: jobId,
            executionRunId: executionRunId,
            leaseId: "writer-lease-01",
            expectedEpoch: 4,
            expectedFencingToken: 7,
            expectedExpiresAt: expectedExpiresAt,
            expectedRenewBy: expectedRenewBy,
            locationRevision: 9,
            locationPathDigest: locationPathDigest,
        )
        var response = Self.writerLeaseAuthorityObject(leaseId: renewal.leaseId)
        response["repositoryBindingId"] = repositoryBindingId
        response["currentEpoch"] = renewal.expectedEpoch
        response["currentFencingToken"] = renewal.expectedFencingToken
        if var lease = response["lease"] as? [String: Any] {
            lease["repositoryBindingId"] = repositoryBindingId
            lease["ownerId"] = deviceId
            lease["executionRunId"] = executionRunId
            lease["epoch"] = renewal.expectedEpoch
            lease["fencingToken"] = renewal.expectedFencingToken
            response["lease"] = lease
        }
        TraceURLProtocol.reset(statusCode: 200, payload: try JSONSerialization.data(withJSONObject: response))
        let collector = LockedTraceCollector()
        let signer = AdmissionRecordingIdentity()
        let client = traceClient(collector: collector, identity: signer)

        let readback = try await client.renewWriterLease(
            accessToken: accessToken,
            request: renewal,
        )
        #expect(readback.authorityScope == "CUSTODY_LEDGER_ONLY")
        #expect(readback.resolutionStatus == .active)
        #expect(readback.lease?.leaseId == renewal.leaseId)

        let request = try #require(TraceURLProtocol.lastRequest)
        #expect(request.httpMethod == "POST")
        #expect(request.url?.path == "/v1/writer-leases/renew")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer \(accessToken)")
        #expect(request.value(forHTTPHeaderField: "Cache-Control") == "no-store")
        let requestBody = try #require(TraceURLProtocol.lastRequestBody)
        let body = try #require(JSONSerialization.jsonObject(with: requestBody) as? [String: Any])
        #expect(Set(body.keys) == Set([
            "workspaceId", "sessionId", "deviceId", "goalId", "goalVersionId", "repositoryId",
            "repositoryBindingId", "jobId", "executionRunId", "leaseId", "expectedEpoch",
            "expectedFencingToken", "expectedExpiresAt", "expectedRenewBy", "deviceProof",
        ]))
        #expect(body["executionRunId"] as? String == executionRunId)
        #expect(body["expectedExpiresAt"] as? String == expectedExpiresAt)
        #expect(body["expectedRenewBy"] as? String == expectedRenewBy)
        let deviceProof = try #require(body["deviceProof"] as? [String: Any])
        #expect(Set(deviceProof.keys) == Set([
            "requestId", "nonce", "issuedAt", "locationRevision", "locationPathDigest", "deviceKeySignature",
        ]))
        let proofRequestId = try #require(deviceProof["requestId"] as? String)
        let proofNonce = try #require(deviceProof["nonce"] as? String)
        let proofIssuedAt = try #require(deviceProof["issuedAt"] as? String)
        let proofTimestampFormatter = ISO8601DateFormatter()
        proofTimestampFormatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        #expect(UUID(uuidString: proofRequestId) != nil)
        #expect(proofNonce.range(of: "^[A-Za-z0-9_-]{16,256}$", options: .regularExpression) != nil)
        #expect(proofTimestampFormatter.date(from: proofIssuedAt) != nil)
        #expect(deviceProof["locationRevision"] as? Int == renewal.locationRevision)
        #expect(deviceProof["locationPathDigest"] as? String == locationPathDigest)
        #expect(deviceProof["deviceKeySignature"] as? String == String(repeating: "A", count: 86))
        let proofFacts = DesktopWriterLeaseRenewalProofFactsV1(
            organizationId: organizationId,
            workspaceId: workspaceId,
            sessionId: sessionId,
            deviceId: deviceId,
            goalId: goalId,
            goalVersionId: goalVersionId,
            repositoryId: repositoryId,
            repositoryBindingId: repositoryBindingId,
            jobId: jobId,
            executionRunId: executionRunId,
            leaseId: renewal.leaseId,
            expectedEpoch: renewal.expectedEpoch,
            expectedFencingToken: renewal.expectedFencingToken,
            expectedExpiresAt: expectedExpiresAt,
            expectedRenewBy: expectedRenewBy,
            requestId: proofRequestId,
            nonce: proofNonce,
            issuedAt: proofIssuedAt,
            locationRevision: renewal.locationRevision,
            locationPathDigest: locationPathDigest,
        )
        let expectedProofBytes = ProviderContractV11.writerLeaseRenewalProofV1Bytes(facts: proofFacts)
        #expect(signer.signedBytes == [expectedProofBytes])
        #expect(String(decoding: expectedProofBytes, as: UTF8.self).contains("PLANLOOP_WRITER_LEASE_RENEWAL_PROOF_V1.1"))
        #expect(String(decoding: expectedProofBytes, as: UTF8.self).contains("/v1/writer-leases/renew"))
        #expect(!collector.events.map(\.detail).joined().contains(accessToken))
    }

    @Test
    func dispatchedRunReconciliationReadsTheExactJobWithCloudOwnerCredential() async throws {
        let workspaceId = "00000000-0000-0000-0000-000000000002"
        let sessionId = "00000000-0000-0000-0000-000000000003"
        let jobId = "00000000-0000-0000-0000-000000000004"
        let runId = "00000000-0000-0000-0000-000000000005"
        let accessToken = "DISPATCHED_RECONCILIATION_BEARER_CANARY"
        var payload: [String: Any] = [
            "contractVersion": 1, "messageType": "execution.run.dispatched-reconciliation.readback",
            "observedAt": "2026-11-22T02:00:00.000Z",
            "jobId": jobId, "executionRunId": runId,
            "goalId": "goal-1", "goalVersionId": "goal-version-1",
            "repositoryId": "repository-1", "repositoryBindingId": "binding-1",
            "deviceId": "device-1", "sessionId": sessionId, "authorityRevision": 4,
            "leaseId": "lease-1", "leaseEpoch": 5, "leaseFencingToken": 5,
            "approvedRelativePath": "Tests/Original.test.ts",
            "expectedHead": String(repeating: "a", count: 40),
            "scopeDigest": String(repeating: "b", count: 64),
            "custody": ["status": "FENCE_REQUIRED", "currentEpoch": 5, "currentFencingToken": 5, "recoveryId": NSNull()],
            "executionAuthority": false,
        ]
        let collector = LockedTraceCollector()
        let client = traceClient(collector: collector)
        TraceURLProtocol.reset(statusCode: 200, payload: try JSONSerialization.data(withJSONObject: payload))

        let result = try await client.fetchDispatchedRunReconciliation(
            accessToken: accessToken, workspaceId: workspaceId, sessionId: sessionId, jobId: jobId, executionRunId: runId,
        )
        #expect(result.executionRunId == runId)
        #expect(result.custody.status == .fenceRequired)
        #expect(!result.executionAuthority)

        let request = try #require(TraceURLProtocol.lastRequest)
        #expect(request.httpMethod == "GET")
        #expect(request.url?.path == "/v1/engineering-execution-jobs/\(jobId)/recovery-readback")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer \(accessToken)")
        #expect(request.value(forHTTPHeaderField: "Cache-Control") == "no-store")
        let url = try #require(request.url)
        let items = try #require(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems)
        let query = Dictionary(uniqueKeysWithValues: items.map { ($0.name, $0.value ?? "") })
        #expect(query == [
            "workspaceId": workspaceId, "sessionId": sessionId, "executionRunId": runId, "mode": "dispatched-reconciliation",
        ])
        #expect(!collector.events.map(\.detail).joined().contains(accessToken))

        payload["executionRunId"] = "00000000-0000-0000-0000-000000000008"
        TraceURLProtocol.reset(statusCode: 200, payload: try JSONSerialization.data(withJSONObject: payload))
        do {
            _ = try await client.fetchDispatchedRunReconciliation(
                accessToken: accessToken, workspaceId: workspaceId, sessionId: sessionId, jobId: jobId, executionRunId: runId,
            )
            Issue.record("readback with a different Run ID was accepted")
        } catch CloudDeviceClientError.invalidResponse {
            #expect(TraceURLProtocol.requestCount == 1)
        }
    }

    @Test
    func writerLeaseAuthorityRejectsUnknownFieldsAndRedactsBearerFromCloudErrors() async throws {
        let token = String(repeating: "A", count: 40)
        let client = traceClient(collector: LockedTraceCollector())

        for includeUnknownLeaseField in [false, true] {
            var payload = Self.writerLeaseAuthorityObject()
            if includeUnknownLeaseField {
                var lease = try #require(payload["lease"] as? [String: Any])
                lease["bearerToken"] = token
                payload["lease"] = lease
            } else {
                payload["unexpectedToken"] = token
            }
            TraceURLProtocol.reset(
                statusCode: 200,
                payload: try JSONSerialization.data(withJSONObject: payload),
            )
            do {
                _ = try await client.fetchWriterLeaseAuthority(
                    accessToken: token,
                    workspaceId: "00000000-0000-0000-0000-000000000002",
                    repositoryBindingId: "goal-repo-binding-1",
                )
                Issue.record("writer lease readback with an unknown field unexpectedly decoded")
            } catch CloudDeviceClientError.invalidResponse {
                #expect(TraceURLProtocol.requestCount == 1)
            } catch {
                Issue.record("writer lease unknown-field rejection returned an unexpected error")
            }
        }

        let collector = LockedTraceCollector()
        let tracedClient = traceClient(collector: collector)
        TraceURLProtocol.reset(
            statusCode: 403,
            payload: try JSONSerialization.data(withJSONObject: ["error": token]),
        )
        do {
            _ = try await tracedClient.fetchWriterLeaseAuthority(
                accessToken: token,
                workspaceId: "00000000-0000-0000-0000-000000000002",
                repositoryBindingId: "goal-repo-binding-1",
            )
            Issue.record("forbidden writer lease readback unexpectedly succeeded")
        } catch let error as CloudDeviceClientError {
            guard case .rejectedWithCode(let status, let code) = error else {
                Issue.record("writer lease HTTP rejection returned an unexpected Cloud error")
                return
            }
            #expect(status == 403)
            #expect(code == "CLOUD_REJECTED")
        }
        #expect(collector.events.map(\.detail).joined().contains(token) == false)
    }

    @Test
    func claimPreservesAmbiguousLeaseConflictWithoutRetrying() async throws {
        TraceURLProtocol.reset(
            statusCode: 409,
            payload: Data("{\"error\":\"WRITER_LEASE_LEDGER_ORDER_AMBIGUOUS\"}".utf8),
        )
        let client = traceClient(collector: LockedTraceCollector())

        do {
            _ = try await client.claimPendingEngineeringExecutionJob(
                accessToken: "TEST_BEARER_TOKEN",
                workspaceId: "22222222-2222-4222-8222-222222222222",
                sessionId: "99999999-9999-4999-8999-999999999999",
                deviceId: "77777777-7777-4777-8777-777777777777",
            )
            Issue.record("claim unexpectedly succeeded")
        } catch let error as CloudDeviceClientError {
            #expect(error.statusCode == 409)
            #expect(error.cloudErrorCode == "WRITER_LEASE_LEDGER_ORDER_AMBIGUOUS")
        }
        #expect(TraceURLProtocol.requestCount == 1)
    }

    @Test
    func claimPreservesCloudVerifiedSuccessorRoot() async throws {
        let payload: [String: Any] = ["job": [
            "jobId": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            "intentId": "successor-intent",
            "successorRootIntentId": "root-intent",
            "intentRevisionId": "successor-revision",
            "goalId": "33333333-3333-4333-8333-333333333333",
            "goalVersionId": "44444444-4444-4444-8444-444444444444",
            "repositoryId": "66666666-6666-4666-8666-666666666666",
            "repositoryBindingId": "55555555-5555-4555-8555-555555555555",
            "deviceId": "77777777-7777-4777-8777-777777777777",
            "executionRunId": NSNull(),
            "requestedPaths": ["Sources/Feature.swift"],
            "status": "CLAIMED",
            "createdAt": "2026-09-30T00:00:00.000Z",
            "claimedAt": "2026-09-30T00:00:01.000Z",
        ]]
        TraceURLProtocol.reset(statusCode: 200, payload: try JSONSerialization.data(withJSONObject: payload))
        let client = traceClient(collector: LockedTraceCollector())
        let job = try #require(try await client.claimPendingEngineeringExecutionJob(
            accessToken: "TEST_BEARER_TOKEN",
            workspaceId: "22222222-2222-4222-8222-222222222222",
            sessionId: "99999999-9999-4999-8999-999999999999",
            deviceId: "77777777-7777-4777-8777-777777777777",
        ))
        #expect(job.intentId == "successor-intent")
        #expect(job.successorRootIntentId == "root-intent")
        #expect(job.matchesBoundRootIntent("root-intent"))
        #expect(!job.matchesBoundRootIntent("other-root"))
        #expect(TraceURLProtocol.requestCount == 1)
    }

    @Test
    func claimsTheExactDeviceSessionAndPreservesImmutableRequestedPaths() async throws {
        let accessToken = "ENGINEERING_JOB_HUMAN_BEARER_CANARY_0123456789"
        let paths = ["Sources/Feature.swift", "tests/FeatureTests.swift"]
        let payload: [String: Any] = [
            "job": [
                "jobId": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                "intentId": "intent-1",
                "intentRevisionId": "intent-revision-1",
                "goalId": "33333333-3333-4333-8333-333333333333",
                "goalVersionId": "44444444-4444-4444-8444-444444444444",
                "repositoryId": "66666666-6666-4666-8666-666666666666",
                "repositoryBindingId": "55555555-5555-4555-8555-555555555555",
                "deviceId": "77777777-7777-4777-8777-777777777777",
                "executionRunId": NSNull(),
                "requestedPaths": paths,
                "status": "CLAIMED",
                "createdAt": "2026-09-30T00:00:00.000Z",
                "claimedAt": "2026-09-30T00:00:01.000Z",
            ],
        ]
        TraceURLProtocol.reset(statusCode: 200, payload: try JSONSerialization.data(withJSONObject: payload))
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [TraceURLProtocol.self]
        let client = CloudDeviceClient(
            baseURL: URL(string: "https://cloud.example")!,
            session: URLSession(configuration: configuration),
            identity: AsyncCloudIdentity(),
        )

        let job = try await client.claimPendingEngineeringExecutionJob(
            accessToken: accessToken,
            workspaceId: "22222222-2222-4222-8222-222222222222",
            sessionId: "99999999-9999-4999-8999-999999999999",
            deviceId: "77777777-7777-4777-8777-777777777777",
        )

        #expect(job?.jobId == "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")
        #expect(job?.requestedPaths == paths)
        #expect(TraceURLProtocol.requestCount == 1)
        let request = try #require(TraceURLProtocol.lastRequest)
        #expect(request.httpMethod == "POST")
        #expect(request.url?.path == "/v1/engineering-execution-jobs/claim")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer \(accessToken)")
        #expect(request.value(forHTTPHeaderField: "Cache-Control") == "no-store")
        let body = try #require(TraceURLProtocol.lastRequestBody)
        let bodyObject = try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
        #expect(Set(bodyObject.keys) == Set(["workspaceId", "sessionId", "deviceId"]))
        #expect(bodyObject["workspaceId"] as? String == "22222222-2222-4222-8222-222222222222")
        #expect(bodyObject["sessionId"] as? String == "99999999-9999-4999-8999-999999999999")
        #expect(bodyObject["deviceId"] as? String == "77777777-7777-4777-8777-777777777777")
        #expect(String(decoding: body, as: UTF8.self).contains(accessToken) == false)

        let claimed = try #require(job)
        let workspaceId = "22222222-2222-4222-8222-222222222222"
        let approvedPaths = [try #require(paths.last)]
        TraceURLProtocol.reset(statusCode: 201, payload: try JSONSerialization.data(withJSONObject: [
            "id": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            "organizationId": "11111111-1111-4111-8111-111111111111",
            "workspaceId": workspaceId,
            "goalId": claimed.goalId,
            "goalVersionId": claimed.goalVersionId,
            "repositoryBindingId": claimed.repositoryBindingId,
            "scopeDigest": String(repeating: "a", count: 64),
            "status": "ACTIVE",
            "allowedRelativePaths": approvedPaths,
        ]))
        let approvedAction = "Update the selected regression test"
        let approval = try await client.approveInitialExecutionScope(
            accessToken: accessToken, workspaceId: workspaceId, job: claimed,
            allowedRelativePaths: approvedPaths, action: approvedAction,
        )
        #expect(approval.allowedRelativePaths == approvedPaths)
        let approvalRequest = try #require(TraceURLProtocol.lastRequest)
        #expect(approvalRequest.httpMethod == "POST")
        #expect(approvalRequest.url?.path == "/v1/goals/\(claimed.goalId)/execution-scope-approvals")
        #expect(approvalRequest.value(forHTTPHeaderField: "Authorization") == "Bearer \(accessToken)")
        let approvalBody = try #require(TraceURLProtocol.lastRequestBody)
        let approvalObject = try #require(JSONSerialization.jsonObject(with: approvalBody) as? [String: Any])
        #expect(Set(approvalObject.keys) == Set([
            "workspaceId", "goalVersionId", "repositoryBindingId", "firstExecutionJobId", "planPayload", "allowedRelativePaths",
        ]))
        #expect(approvalObject["firstExecutionJobId"] as? String == claimed.jobId)
        #expect(approvalObject["repositoryBindingId"] as? String == claimed.repositoryBindingId)
        #expect(approvalObject["allowedRelativePaths"] as? [String] == approvedPaths)
        let approvedPlan = try #require(approvalObject["planPayload"] as? [String: Any])
        #expect(Set(approvedPlan.keys) == Set(["schema", "version", "operationClass", "action"]))
        #expect(approvedPlan["version"] as? Int == 2)
        #expect(approvedPlan["operationClass"] as? String == "SOURCE_MUTATION")
        #expect(approvedPlan["action"] as? String == approvedAction)
    }

    @Test
    func readsOnlyTheExactJobRunPmAcceptanceWithoutMutatingCloud() async throws {
        let accessToken = "PM_ACCEPTANCE_BEARER_CANARY_0123456789"
        let workspaceId = "22222222-2222-4222-8222-222222222222"
        let jobId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        let executionRunId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
        let payload: [String: Any] = [
            "id": "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
            "organizationId": "11111111-1111-4111-8111-111111111111",
            "workspaceId": workspaceId,
            "goalId": "33333333-3333-4333-8333-333333333333",
            "jobId": jobId,
            "goalVersionId": "44444444-4444-4444-8444-444444444444",
            "repositoryBindingId": "55555555-5555-4555-8555-555555555555",
            "repositoryId": "66666666-6666-4666-8666-666666666666",
            "deviceId": "77777777-7777-4777-8777-777777777777",
            "executionRunId": executionRunId,
            "terminalProofDigest": String(repeating: "a", count: 64),
            "reviewedCandidate": [
                "custodyRevision": 3,
                "baselineCommit": String(repeating: "b", count: 40),
                "escrowDigest": String(repeating: "c", count: 64),
                "diffSha256": String(repeating: "d", count: 64),
                "changedPathsDigest": String(repeating: "e", count: 64),
            ],
            "decision": "ACCEPTED",
            "acceptedClaimCeiling": "VERIFIED_EVIDENCE",
            "decisionDigest": String(repeating: "f", count: 64),
            "auditEventId": "88888888-8888-4888-8888-888888888888",
            "decidedAt": "2026-10-03T00:00:00.000Z",
            "verifierId": "planloop.qemu.readonly.candidate.v1",
            "verifierVersion": "1",
            "evidenceDigest": String(repeating: "9", count: 64),
        ]
        TraceURLProtocol.reset(statusCode: 200, payload: try JSONSerialization.data(withJSONObject: payload))
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [TraceURLProtocol.self]
        let client = CloudDeviceClient(
            baseURL: URL(string: "https://cloud.example")!,
            session: URLSession(configuration: configuration),
            identity: AsyncCloudIdentity(),
        )

        let acceptance = try await client.fetchEngineeringExecutionPmAcceptance(
            accessToken: accessToken,
            workspaceId: workspaceId,
            jobId: jobId,
            executionRunId: executionRunId,
        )

        #expect(acceptance?.jobId == jobId)
        #expect(acceptance?.executionRunId == executionRunId)
        #expect(acceptance?.decision == "ACCEPTED")
        #expect(acceptance?.acceptedClaimCeiling == "VERIFIED_EVIDENCE")
        #expect(acceptance?.reviewedCandidate.custodyRevision == 3)
        #expect(TraceURLProtocol.requestCount == 1)
        let request = try #require(TraceURLProtocol.lastRequest)
        #expect(request.httpMethod == "GET")
        #expect(request.url?.path == "/v1/engineering-execution-jobs/\(jobId)/pm-acceptance")
        let query = URLComponents(url: try #require(request.url), resolvingAgainstBaseURL: false)?.queryItems ?? []
        #expect(Dictionary(uniqueKeysWithValues: query.map { ($0.name, $0.value ?? "") }) == [
            "workspaceId": workspaceId,
            "executionRunId": executionRunId,
        ])
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer \(accessToken)")
        #expect(request.value(forHTTPHeaderField: "Cache-Control") == "no-store")
        #expect(TraceURLProtocol.lastRequestBody == nil)
        #expect(request.url?.absoluteString.contains(accessToken) == false)
    }

    @Test
    func acceptedEscrowComposeSendsMetadataOnlyAndRequiresExactAuthorityReadback() async throws {
        let accessToken = "ACCEPTED_ESCROW_BEARER_CANARY_0123456789"
        let workspaceId = "22222222-2222-4222-8222-222222222222"
        let jobId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        let executionRunId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
        let payload = Self.acceptedEscrowAuthorityObject()
        let payloadData = try JSONSerialization.data(withJSONObject: payload)
        TraceURLProtocol.reset(statusCode: 201, payload: payloadData)
        let client = traceClient(collector: LockedTraceCollector())
        let file = AcceptedCandidateEscrowFileIdentityV1(
            path: "Sources/example.swift",
            byteLength: 12,
            sha256: String(repeating: "f", count: 64),
        )
        let composed = try await client.composeAcceptedCandidateEscrowAuthority(
            accessToken: accessToken,
            workspaceId: workspaceId,
            jobId: jobId,
            executionRunId: executionRunId,
            terminalProofDigest: String(repeating: "a", count: 64),
            changedPaths: [file.path],
            files: [file],
            idempotencyKey: "accepted-escrow-v1:\(jobId):\(executionRunId)",
        )

        #expect(composed.durableEscrowProven == false)
        #expect(composed.candidateContentDigest == String(repeating: "c", count: 64))
        #expect(TraceURLProtocol.requestCount == 1)
        let postRequest = try #require(TraceURLProtocol.lastRequest)
        #expect(postRequest.httpMethod == "POST")
        #expect(postRequest.url?.path == "/v1/engineering-execution-jobs/\(jobId)/accepted-candidate-escrow")
        #expect(postRequest.value(forHTTPHeaderField: "Authorization") == "Bearer \(accessToken)")
        #expect(postRequest.value(forHTTPHeaderField: "Cache-Control") == "no-store")
        let body = try #require(TraceURLProtocol.lastRequestBody)
        let bodyObject = try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
        #expect(Set(bodyObject.keys) == Set(["workspaceId", "executionRunId", "terminalProofDigest", "changedPaths", "files", "idempotencyKey"]))
        let bodyFiles = try #require(bodyObject["files"] as? [[String: Any]])
        let bodyFile = try #require(bodyFiles.first)
        #expect(bodyFiles.count == 1)
        #expect(bodyFile["path"] as? String == file.path)
        #expect(bodyFile["byteLength"] as? Int == file.byteLength)
        #expect(bodyFile["sha256"] as? String == file.sha256)
        #expect(String(decoding: body, as: UTF8.self).contains(accessToken) == false)
        #expect(String(decoding: body, as: UTF8.self).contains("binaryPatch") == false)
        #expect(String(decoding: body, as: UTF8.self).contains("fileBytes") == false)
        #expect(postRequest.url?.absoluteString.contains(accessToken) == false)

        TraceURLProtocol.reset(statusCode: 200, payload: payloadData)
        let readback = try await client.fetchAcceptedCandidateEscrowAuthority(
            accessToken: accessToken,
            workspaceId: workspaceId,
            jobId: jobId,
            executionRunId: executionRunId,
        )
        #expect(readback == composed)
        #expect(TraceURLProtocol.requestCount == 1)
        let getRequest = try #require(TraceURLProtocol.lastRequest)
        #expect(getRequest.httpMethod == "GET")
        #expect(getRequest.url?.path == "/v1/engineering-execution-jobs/\(jobId)/accepted-candidate-escrow")
        let query = URLComponents(url: try #require(getRequest.url), resolvingAgainstBaseURL: false)?.queryItems ?? []
        #expect(Dictionary(uniqueKeysWithValues: query.map { ($0.name, $0.value ?? "") }) == [
            "workspaceId": workspaceId,
            "executionRunId": executionRunId,
        ])
        #expect(getRequest.value(forHTTPHeaderField: "Cache-Control") == "no-store")
        #expect(getRequest.url?.absoluteString.contains(accessToken) == false)
    }

    @Test
    func externalDurableAdmissionReadbackUsesExactAuthenticatedNoStoreGet() async throws {
        let accessToken = "EXTERNAL_ADMISSION_BEARER_CANARY_0123456789"
        let authority = try JSONDecoder().decode(
            AcceptedCandidateEscrowAuthorityReadback.self,
            from: JSONSerialization.data(withJSONObject: Self.acceptedEscrowAuthorityObject()),
        )
        let context = Self.externalDurableTerminalContext()
        let payload = try JSONSerialization.data(withJSONObject: Self.externalDurableEscrowAdmissionObject())
        let projection = try JSONDecoder().decode(ExternalDurableEscrowAdmissionV1Readback.self, from: payload)
        #expect(projection.schemaVersion == 1)
        #expect(projection.purpose == "EXTERNAL_DURABLE_ESCROW_ADMISSION")
        #expect(projection.organizationId == context.organizationId)
        #expect(projection.workspaceId == context.workspaceId)
        #expect(projection.goalId == context.goalId)
        #expect(projection.goalVersionId == context.goalVersionId)
        #expect(projection.repositoryBindingId == context.repositoryBindingId)
        #expect(projection.repositoryId == context.repositoryId)
        #expect(projection.deviceId == context.deviceId)
        #expect(projection.jobId == context.engineeringExecutionJobId)
        #expect(projection.executionRunId == context.executionRunId)
        #expect(projection.writerLeaseId == context.writerLeaseId)
        #expect(projection.writerEpoch == context.writerEpoch)
        #expect(projection.writerFencingToken == context.writerFencingToken)
        #expect(projection.terminalProofDigest == context.terminalProofDigest)
        #expect(projection.candidateContentDigest == context.candidateContentDigest)
        #expect(projection.baselineCommit == context.expectedHead)
        #expect(projection.custodyRevision == authority.custodyRevision)
        #expect(projection.acceptedDiffSha256 == authority.acceptedDiffSha256)
        #expect(projection.changedPathsDigest == authority.changedPathsDigest)
        #expect(projection.acceptedEscrowDigest == authority.acceptedEscrowDigest)
        #expect(projection.manifestDigest == authority.manifest.escrowDigest)
        #expect(projection.files == authority.manifest.files)
        #expect(projection.writeObjectBytesDigest == projection.readbackObjectBytesDigest)
        let externalDigests = [
            projection.terminalProofDigest, projection.candidateContentDigest, projection.acceptedDiffSha256,
            projection.changedPathsDigest, projection.acceptedEscrowDigest, projection.manifestDigest,
            projection.providerAccountScopeDigest, projection.objectIdentityDigest, projection.objectVersionDigest,
            projection.writeAcknowledgementDigest, projection.writeObjectBytesDigest,
            projection.independentReadbackDigest, projection.readbackObjectBytesDigest,
            projection.durabilityProvenanceDigest,
        ]
        let externalUUIDs = [
            projection.organizationId, projection.workspaceId, projection.goalId, projection.goalVersionId,
            projection.repositoryBindingId, projection.repositoryId, projection.deviceId, projection.jobId,
            projection.executionRunId,
        ]
        let verifiedAtFormatter = ISO8601DateFormatter()
        verifiedAtFormatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let remainingChecks: [String: Bool] = [
            "all external digests are canonical": externalDigests.allSatisfy { $0.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil },
            "all external identities are UUIDs": externalUUIDs.allSatisfy { UUID(uuidString: $0) != nil },
            "baseline commit is canonical": projection.baselineCommit.range(of: "^(?:[a-f0-9]{40}|[a-f0-9]{64})$", options: .regularExpression) != nil,
            "verifiedAt is ISO-8601": verifiedAtFormatter.date(from: projection.verifiedAt) != nil,
            "PM acceptance id is bounded UUID shape": authority.pmAcceptanceId.range(of: "^[0-9a-fA-F-]{36}$", options: .regularExpression) != nil,
            "accepted authority and audit identities are UUIDs": UUID(uuidString: authority.id) != nil && UUID(uuidString: authority.auditEventId) != nil,
            "accepted authority request digest is canonical": authority.requestDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
            "manifest is candidate-only and accepted": authority.manifest.durableEscrowProven == false && authority.manifest.schemaVersion == 2 && authority.manifest.status == "ACCEPTED" && authority.manifest.candidateIdentityPreserved && authority.manifest.exactBytesRecovered,
            "manifest evidence digests remain joined": authority.manifest.reviewEvidenceSetDigest == authority.reviewEvidenceSetDigest && authority.manifest.verifierEvidenceDigest == authority.verifierEvidenceDigest && authority.manifest.pmAcceptanceDigest == authority.pmAcceptanceDigest,
            "manifest path and file counts agree": authority.manifest.changedPaths.count == authority.manifest.files.count && authority.manifest.files.count <= 2_048,
        ]
        #expect(remainingChecks.values.allSatisfy { $0 }, "Failed 0032 admission checks: \(remainingChecks.filter { !$0.value }.map(\.key).sorted())")
        #expect(projection.matches(acceptedAuthority: authority, terminalContext: context))
        TraceURLProtocol.reset(statusCode: 200, payload: payload)
        let client = traceClient(collector: LockedTraceCollector())

        let readback = try await client.fetchExternalDurableEscrowAdmission(
            accessToken: accessToken,
            workspaceId: context.workspaceId,
            jobId: context.engineeringExecutionJobId,
            executionRunId: context.executionRunId,
            acceptedAuthority: authority,
            terminalContext: context,
        )

        #expect(readback?.matches(acceptedAuthority: authority, terminalContext: context) == true)
        #expect(TraceURLProtocol.requestCount == 1)
        let request = try #require(TraceURLProtocol.lastRequest)
        #expect(request.httpMethod == "GET")
        #expect(request.url?.path == "/v1/engineering-execution-jobs/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/external-durable-escrow-admission")
        let query = URLComponents(url: try #require(request.url), resolvingAgainstBaseURL: false)?.queryItems ?? []
        #expect(Dictionary(uniqueKeysWithValues: query.map { ($0.name, $0.value ?? "") }) == [
            "workspaceId": context.workspaceId,
            "executionRunId": context.executionRunId,
        ])
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer \(accessToken)")
        #expect(request.value(forHTTPHeaderField: "Cache-Control") == "no-store")
        #expect(TraceURLProtocol.lastRequestBody == nil)
        #expect(request.url?.absoluteString.contains(accessToken) == false)
    }

    @Test
    func externalDurableAdmissionNotFoundIsNilAndMismatchedReadbackFailsClosed() async throws {
        let accessToken = "EXTERNAL_ADMISSION_BEARER_CANARY_0123456789"
        let authority = try JSONDecoder().decode(
            AcceptedCandidateEscrowAuthorityReadback.self,
            from: JSONSerialization.data(withJSONObject: Self.acceptedEscrowAuthorityObject()),
        )
        let context = Self.externalDurableTerminalContext()
        let client = traceClient(collector: LockedTraceCollector())

        TraceURLProtocol.reset(statusCode: 404, payload: Data("{\"error\":\"EXTERNAL_DURABLE_ESCROW_ADMISSION_NOT_FOUND\"}".utf8))
        let absent = try await client.fetchExternalDurableEscrowAdmission(
            accessToken: accessToken,
            workspaceId: context.workspaceId,
            jobId: context.engineeringExecutionJobId,
            executionRunId: context.executionRunId,
            acceptedAuthority: authority,
            terminalContext: context,
        )
        #expect(absent == nil)
        #expect(TraceURLProtocol.requestCount == 1)

        var mismatched = Self.externalDurableEscrowAdmissionObject()
        mismatched["goalId"] = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        TraceURLProtocol.reset(statusCode: 200, payload: try JSONSerialization.data(withJSONObject: mismatched))
        do {
            _ = try await client.fetchExternalDurableEscrowAdmission(
                accessToken: accessToken,
                workspaceId: context.workspaceId,
                jobId: context.engineeringExecutionJobId,
                executionRunId: context.executionRunId,
                acceptedAuthority: authority,
                terminalContext: context,
            )
            Issue.record("A mismatched 0032 admission readback must be rejected.")
        } catch CloudDeviceClientError.invalidResponse {
            #expect(TraceURLProtocol.requestCount == 1)
        }
    }

    @Test
    func custodyObservationRetryAndPushAuthorityReadbackUseExactAuthenticatedNoStoreGet() async throws {
        let accessToken = "EXTERNAL_ADMISSION_BEARER_CANARY_0123456789"
        let acceptedAuthority = try JSONDecoder().decode(
            AcceptedCandidateEscrowAuthorityReadback.self,
            from: JSONSerialization.data(withJSONObject: Self.acceptedEscrowAuthorityObject()),
        )
        let terminalContext = Self.externalDurableTerminalContext()
        let signer = AdmissionRecordingIdentity()
        let collector = LockedTraceCollector()
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [TraceURLProtocol.self]
        let client = CloudDeviceClient(
            baseURL: URL(string: "https://cloud.example")!,
            session: URLSession(configuration: configuration),
            identity: signer,
        )
        client.setTraceHandler { event in collector.append(event) }

        TraceURLProtocol.reset(
            statusCode: 200,
            payload: try JSONSerialization.data(withJSONObject: Self.externalDurableEscrowAdmissionObject()),
        )
        let admission = try #require(try await client.fetchExternalDurableEscrowAdmission(
            accessToken: accessToken,
            workspaceId: terminalContext.workspaceId,
            jobId: terminalContext.engineeringExecutionJobId,
            executionRunId: terminalContext.executionRunId,
            acceptedAuthority: acceptedAuthority,
            terminalContext: terminalContext,
        ))
        let candidateDigest = String(repeating: "c", count: 64)
        let acceptedEscrowDigest = String(repeating: "4", count: 64)
        let digest = String(repeating: "9", count: 64)
        let head = String(repeating: "b", count: 40)
        let facts = GoalGitCustodyObservationV1Facts(
            organizationId: terminalContext.organizationId,
            workspaceId: terminalContext.workspaceId,
            sessionId: terminalContext.sessionId,
            deviceId: terminalContext.deviceId,
            intentId: terminalContext.intentId,
            repositoryId: terminalContext.repositoryId,
            goalId: terminalContext.goalId,
            goalVersionId: terminalContext.goalVersionId,
            repositoryBindingId: terminalContext.repositoryBindingId,
            branch: "main",
            head: head,
            statusDigest: digest,
            worktreeIdentity: ExecutionAdmissionObservationV1WorktreeIdentity(
                pathDigest: String(repeating: "6", count: 64),
                device: "42",
                inode: "9001",
                locationRevision: 7,
            ),
            requestId: "99999999-9999-4999-8999-999999999999",
            nonce: "custody-nonce-123456",
            issuedAt: "2026-10-03T00:00:00.000Z",
            engineeringExecutionJobId: terminalContext.engineeringExecutionJobId,
            executionRunId: terminalContext.executionRunId,
            writerLeaseId: terminalContext.writerLeaseId,
            terminalProofDigest: terminalContext.terminalProofDigest,
            custodyRevision: acceptedAuthority.custodyRevision,
            baselineCommit: terminalContext.expectedHead,
            expectedCommitTreeOid: String(repeating: "c", count: 40),
            escrowDigest: acceptedEscrowDigest,
            diffSha256: acceptedAuthority.acceptedDiffSha256,
            changedPathsDigest: terminalContext.changedPathsDigest,
            observation: GoalGitCustodyObservationV1Observation(
                branchRef: "refs/heads/main",
                worktreeStatusDigest: digest,
                worktreeState: "DIRTY",
                indexState: "EMPTY",
                currentHead: head,
                canonicalHead: head,
                remoteHead: nil,
                committedSha: nil,
                commitTree: nil,
                expectedParent: nil,
                canonicalAncestors: [],
                remoteAncestors: [],
                uniqueCommits: [],
                changedPaths: ["Sources/example.swift"],
                changedPathsDigest: terminalContext.changedPathsDigest,
                currentCandidateBytesDigest: candidateDigest,
                escrowBytesDigest: candidateDigest,
                escrowStorageClass: "EXTERNAL_DURABLE",
                escrowManifestDigest: acceptedEscrowDigest,
                remoteObservedAt: nil,
                integrationContainment: "UNKNOWN",
                remoteContainment: "UNKNOWN",
                retirementObservedAt: nil,
                retirementReferenceDigest: nil,
            ),
        )
        let prepared = try await client.prepareGoalGitCustodyObservation(
            facts: facts,
            acceptedAuthority: acceptedAuthority,
            externalDurableAdmission: admission,
            terminalContext: terminalContext,
        )
        let decodedPreparedBody = try JSONDecoder().decode(GoalGitCustodyObservationV1Request.self, from: prepared.encodedBody)
        #expect(decodedPreparedBody.requestVersion == 1)
        #expect(decodedPreparedBody.purpose == "GOAL_GIT_CUSTODY_OBSERVATION")
        #expect(decodedPreparedBody.facts == facts)
        #expect(decodedPreparedBody.signature.range(of: "^[A-Za-z0-9_-]{86}$", options: .regularExpression) != nil)
        #expect(admission.authorizes(
            facts: facts,
            acceptedAuthority: acceptedAuthority,
            terminalContext: terminalContext,
        ))
        #expect(prepared.matches(
            facts: facts,
            acceptedAuthority: acceptedAuthority,
            externalDurableAdmission: admission,
            terminalContext: terminalContext,
        ))
        #expect(signer.signedBytes.count == 1)
        #expect(prepared.requestId == facts.requestId)

        let committedReceipt = try JSONDecoder().decode(
            GoalGitCustodyObservationCloudReadback.self,
            from: JSONSerialization.data(withJSONObject: [
                "custodyId": "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
                "revisionId": "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
                "revision": 5,
                "state": "COMMITTED",
                "decisionDigest": digest,
            ]),
        )
        TraceURLProtocol.reset(statusCode: 200, payload: Data("{}".utf8))
        do {
            _ = try await client.fetchGoalGitCustodyPushAuthority(
                accessToken: accessToken,
                workspaceId: terminalContext.workspaceId,
                goalId: terminalContext.goalId,
                receipt: committedReceipt,
                preparedRequest: prepared,
                facts: facts,
                acceptedAuthority: acceptedAuthority,
                terminalContext: terminalContext,
            )
            Issue.record("An incomplete Cloud response must not produce an opaque push authority.")
        } catch CloudDeviceClientError.invalidResponse {
            #expect(TraceURLProtocol.requestCount == 1)
        }
        let pushAuthorityRequest = try #require(TraceURLProtocol.lastRequest)
        #expect(pushAuthorityRequest.httpMethod == "GET")
        #expect(pushAuthorityRequest.url?.path == "/v1/goals/\(terminalContext.goalId)/git-custody/push-authority")
        let pushAuthorityQuery = URLComponents(
            url: try #require(pushAuthorityRequest.url),
            resolvingAgainstBaseURL: false,
        )?.queryItems ?? []
        #expect(Dictionary(uniqueKeysWithValues: pushAuthorityQuery.map { ($0.name, $0.value ?? "") }) == [
            "workspaceId": terminalContext.workspaceId,
            "custodyId": committedReceipt.custodyId,
            "revision": String(committedReceipt.revision),
        ])
        #expect(pushAuthorityRequest.value(forHTTPHeaderField: "Authorization") == "Bearer \(accessToken)")
        #expect(pushAuthorityRequest.value(forHTTPHeaderField: "Cache-Control") == "no-store")
        #expect(TraceURLProtocol.lastRequestBody == nil)
        #expect(pushAuthorityRequest.url?.absoluteString.contains(accessToken) == false)

        TraceURLProtocol.reset(statusCode: 503, payload: Data("{\"error\":\"TEMPORARY_UNAVAILABLE\"}".utf8))
        do {
            _ = try await client.submitGoalGitCustodyObservation(prepared)
            Issue.record("The first custody observation transport attempt unexpectedly succeeded.")
        } catch let CloudDeviceClientError.rejectedWithCode(status, _) {
            #expect(status == 503)
        } catch {
            Issue.record("The custody observation failure returned an unexpected Cloud error.")
        }
        let firstBody = try #require(TraceURLProtocol.lastRequestBody)
        let firstRequest = try #require(TraceURLProtocol.lastRequest)
        #expect(firstRequest.httpMethod == "POST")
        #expect(firstRequest.url?.path == "/v1/goals/\(terminalContext.goalId)/git-custody/observations")
        #expect(firstRequest.value(forHTTPHeaderField: "Authorization") == nil)
        #expect(firstRequest.value(forHTTPHeaderField: "Cache-Control") == "no-store")

        let receiptPayload = try JSONSerialization.data(withJSONObject: [
            "custodyId": "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
            "revisionId": "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
            "revision": 4,
            "state": "COMMIT_ELIGIBLE",
            "decisionDigest": digest,
        ])
        TraceURLProtocol.reset(statusCode: 201, payload: receiptPayload)
        let receipt = try await client.submitGoalGitCustodyObservation(prepared)
        let secondBody = try #require(TraceURLProtocol.lastRequestBody)
        let secondRequest = try #require(TraceURLProtocol.lastRequest)
        let signedRequest = try JSONDecoder().decode(GoalGitCustodyObservationV1Request.self, from: firstBody)

        #expect(receipt.revision == 4)
        #expect(receipt.state == "COMMIT_ELIGIBLE")
        #expect(secondRequest.httpMethod == "POST")
        #expect(secondRequest.url == firstRequest.url)
        #expect(secondRequest.value(forHTTPHeaderField: "Authorization") == nil)
        #expect(firstBody == secondBody)
        #expect(signedRequest.facts.requestId == facts.requestId)
        #expect(signedRequest.facts.nonce == facts.nonce)
        #expect(signedRequest.signature == String(repeating: "A", count: 86))
        #expect(signer.signedBytes.count == 1)
        #expect(TraceURLProtocol.requestCount == 1)
        #expect(collector.events.map(\.detail).joined().contains(accessToken) == false)

        let priorPushReceipt = try JSONDecoder().decode(
            GoalGitCustodyObservationCloudReadback.self,
            from: JSONSerialization.data(withJSONObject: [
                "custodyId": receipt.custodyId,
                "revisionId": receipt.revisionId,
                "revision": receipt.revision,
                "state": "COMMITTED",
                "decisionDigest": digest,
            ]),
        )
        TraceURLProtocol.reset(statusCode: 201, payload: try JSONSerialization.data(withJSONObject: [
            "custodyId": receipt.custodyId,
            "revisionId": "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
            "revision": receipt.revision + 1,
            "state": "PUSH_OBSERVED",
            "decisionDigest": String(repeating: "f", count: 64),
        ]))
        let pushObservedReceipt = try await client.submitGoalGitCustodyObservation(prepared)
        #expect(GoalGitCustodyPostPushObservationV1.isPostPushReceipt(
            pushObservedReceipt,
            priorReceipt: priorPushReceipt,
        ))
        #expect(TraceURLProtocol.lastRequest?.httpMethod == "POST")
        #expect(TraceURLProtocol.lastRequest?.url?.path == "/v1/goals/\(terminalContext.goalId)/git-custody/observations")

        let custody = GoalGitCustodyObservationBindingCustodyV1(
            custodyId: receipt.custodyId,
            revisionId: receipt.revisionId,
            revision: receipt.revision,
        )
        let writerLease = GoalGitCustodyObservationBindingWriterLeaseV1(
            leaseId: terminalContext.writerLeaseId,
            epoch: terminalContext.writerEpoch,
            fencingToken: terminalContext.writerFencingToken,
        )
        let auditEventId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
        let integrity = GoalGitCustodyObservationBindingIntegrityV1(
            requestDigest: String(repeating: "1", count: 64),
            evaluationDigest: String(repeating: "2", count: 64),
            decisionDigest: receipt.decisionDigest,
            auditEventId: auditEventId,
            writerLeaseAuditEventId: nil,
        )
        let bindingDigest = try #require(GoalGitCustodyObservationBindingV1.computedBindingDigest(
            schemaVersion: 1,
            purpose: "GOAL_GIT_CUSTODY_OBSERVATION_BINDING",
            signedObservation: signedRequest,
            writerLease: writerLease,
            custody: custody,
            integrity: integrity,
        ))
        let signedObservationObject = try #require(
            JSONSerialization.jsonObject(with: JSONEncoder().encode(signedRequest)) as? [String: Any],
        )
        let currentReadbackPayload: [String: Any] = [
            "custodyId": receipt.custodyId,
            "organizationId": facts.organizationId,
            "workspaceId": facts.workspaceId,
            "goalId": facts.goalId,
            "repositoryId": facts.repositoryId,
            "repositoryBindingId": facts.repositoryBindingId,
            "goalVersionId": facts.goalVersionId,
            "mode": "SOURCE_CHANGE",
            "custodyRevision": facts.custodyRevision,
            "identityDigest": String(repeating: "3", count: 64),
            "currentRevision": receipt.revision,
            "currentState": receipt.state,
            "currentDecisionDigest": receipt.decisionDigest,
            "expectedCommitTreeOid": facts.expectedCommitTreeOid,
            "revisionId": receipt.revisionId,
            "revision": receipt.revision,
            "auditEventId": auditEventId,
            "writerLeaseAuditEventId": NSNull(),
            "signedObservationBinding": [
                "schemaVersion": 1,
                "purpose": "GOAL_GIT_CUSTODY_OBSERVATION_BINDING",
                "signedObservation": signedObservationObject,
                "writerLease": [
                    "leaseId": writerLease.leaseId,
                    "epoch": writerLease.epoch,
                    "fencingToken": writerLease.fencingToken,
                ],
                "custody": [
                    "custodyId": custody.custodyId,
                    "revisionId": custody.revisionId,
                    "revision": custody.revision,
                ],
                "integrity": [
                    "requestDigest": integrity.requestDigest,
                    "evaluationDigest": integrity.evaluationDigest,
                    "decisionDigest": integrity.decisionDigest,
                    "auditEventId": integrity.auditEventId,
                    "writerLeaseAuditEventId": NSNull(),
                ],
                "bindingDigest": bindingDigest,
            ],
        ]
        TraceURLProtocol.reset(
            statusCode: 200,
            payload: try JSONSerialization.data(withJSONObject: currentReadbackPayload),
        )
        let current = try await client.fetchGoalGitCustodyCurrentReadback(
            accessToken: accessToken,
            workspaceId: terminalContext.workspaceId,
            goalId: terminalContext.goalId,
            receipt: receipt,
            preparedRequest: prepared,
            terminalContext: terminalContext,
        )
        #expect(current.state == "COMMIT_ELIGIBLE")
        #expect(current.revision == receipt.revision)
        #expect(current.requestDigest == integrity.requestDigest)
        #expect(current.bindingDigest == bindingDigest)
        let actionAdmission = try #require(GoalGitCustodyCommitActionRouterV1.admit(
            readback: current,
            receipt: receipt,
            preparedRequest: prepared,
            facts: facts,
            acceptedAuthority: acceptedAuthority,
            externalDurableAdmission: admission,
            terminalContext: terminalContext,
        ))
        #expect(actionAdmission.stateMatchesCommitEligible)
        #expect(actionAdmission.isFresh())
        let committedSha = String(repeating: "d", count: 40)
        let commitTree = facts.expectedCommitTreeOid
        let postCommitReadback = GoalGitCustodyPostCommitReadbackV1(
            currentHead: committedSha,
            canonicalHead: committedSha,
            committedSha: committedSha,
            commitTree: commitTree,
            expectedParent: facts.baselineCommit,
            canonicalAncestors: [committedSha, facts.baselineCommit],
            uniqueCommits: [committedSha],
            indexState: "EMPTY",
            worktreeState: "CLEAN",
            worktreeStatusDigest: String(repeating: "8", count: 64),
            changedPaths: facts.observation.changedPaths,
            changedPathsDigest: facts.changedPathsDigest,
            candidateContentDigest: facts.observation.currentCandidateBytesDigest,
        )
        let postCommit = try GoalGitCustodyObservationV1FactsProducer.producePostCommit(
            from: facts,
            admission: actionAdmission,
            readback: postCommitReadback,
        )
        #expect(postCommit.facts.observation.committedSha == committedSha)
        #expect(postCommit.facts.observation.commitTree == commitTree)
        #expect(postCommit.facts.observation.expectedParent == facts.baselineCommit)
        #expect(postCommit.facts.observation.canonicalHead == committedSha)
        #expect(postCommit.facts.observation.uniqueCommits == [committedSha])
        #expect(postCommit.facts.observation.currentCandidateBytesDigest == facts.observation.currentCandidateBytesDigest)
        #expect(postCommit.facts.observation.escrowStorageClass == "EXTERNAL_DURABLE")
        #expect(postCommit.facts.observation.remoteHead == nil)
        #expect(postCommit.facts.observation.remoteObservedAt == nil)
        #expect(CloudDeviceClient.isValidGoalGitCustodyObservation(postCommit.facts))
        #expect(GoalGitCustodyObservationV1FactsProducer.postCommitFactsMatch(
            postCommit.facts,
            from: facts,
            readback: postCommitReadback,
        ))
        let remoteObservedAt = "2026-10-04T12:00:01.000Z"
        let remote = GoalGitCustodyRemoteObservationV1(
            registeredRemoteIdentity: "https://github.com/example/repo",
            registeredBranch: facts.branch,
            registeredRef: "refs/heads/\(facts.branch)",
            canonicalHead: committedSha,
            remoteHead: facts.baselineCommit,
            remoteObservedAt: remoteObservedAt,
            canonicalAncestors: postCommitReadback.canonicalAncestors,
            remoteAncestors: [facts.baselineCommit],
            uniqueCommits: [committedSha],
            remoteContainment: .notProven,
            integrationContainment: .notProven,
        )
        let retained = try remote.applying(to: postCommit.facts, issuedAt: remoteObservedAt)
        #expect(retained.issuedAt == retained.observation.remoteObservedAt)
        #expect(retained.requestId == postCommit.facts.requestId)
        #expect(GoalGitCustodyObservationV1FactsProducer.postCommitFactsMatch(
            retained,
            from: facts,
            readback: postCommitReadback,
        ))
        #expect(!GoalGitCustodyObservationV1FactsProducer.postCommitFactsMatch(
            postCommit.facts,
            from: facts,
            readback: GoalGitCustodyPostCommitReadbackV1(
                currentHead: committedSha,
                canonicalHead: committedSha,
                committedSha: committedSha,
                commitTree: commitTree,
                expectedParent: String(repeating: "f", count: 40),
                canonicalAncestors: [facts.baselineCommit],
                uniqueCommits: [committedSha],
                indexState: "EMPTY",
                worktreeState: "CLEAN",
                worktreeStatusDigest: String(repeating: "8", count: 64),
                changedPaths: facts.observation.changedPaths,
                changedPathsDigest: facts.changedPathsDigest,
                candidateContentDigest: facts.observation.currentCandidateBytesDigest,
            ),
        ))
        #expect(throws: GoalGitCustodyObservationV1FactsProducerError.self) {
            try GoalGitCustodyObservationV1FactsProducer.producePostCommit(
                from: facts,
                admission: actionAdmission,
                readback: GoalGitCustodyPostCommitReadbackV1(
                    currentHead: committedSha,
                    canonicalHead: committedSha,
                    committedSha: committedSha,
                    commitTree: commitTree,
                    expectedParent: String(repeating: "f", count: 40),
                    canonicalAncestors: [facts.baselineCommit],
                    uniqueCommits: [committedSha],
                    indexState: "EMPTY",
                    worktreeState: "CLEAN",
                    worktreeStatusDigest: String(repeating: "8", count: 64),
                    changedPaths: facts.observation.changedPaths,
                    changedPathsDigest: facts.changedPathsDigest,
                    candidateContentDigest: facts.observation.currentCandidateBytesDigest,
                ),
            )
        }
        #expect(TraceURLProtocol.requestCount == 1)
        let getRequest = try #require(TraceURLProtocol.lastRequest)
        #expect(getRequest.httpMethod == "GET")
        #expect(getRequest.url?.path == "/v1/goals/\(terminalContext.goalId)/git-custody")
        let query = URLComponents(url: try #require(getRequest.url), resolvingAgainstBaseURL: false)?.queryItems ?? []
        #expect(Dictionary(uniqueKeysWithValues: query.map { ($0.name, $0.value ?? "") }) == [
            "workspaceId": terminalContext.workspaceId,
            "custodyId": receipt.custodyId,
            "revision": String(receipt.revision),
        ])
        #expect(getRequest.value(forHTTPHeaderField: "Authorization") == "Bearer \(accessToken)")
        #expect(getRequest.value(forHTTPHeaderField: "Cache-Control") == "no-store")
        #expect(TraceURLProtocol.lastRequestBody == nil)
        #expect(getRequest.url?.absoluteString.contains(accessToken) == false)

        var stalePayload = currentReadbackPayload
        stalePayload["currentRevision"] = receipt.revision + 1
        TraceURLProtocol.reset(statusCode: 200, payload: try JSONSerialization.data(withJSONObject: stalePayload))
        await expectInvalidResponse {
            _ = try await client.fetchGoalGitCustodyCurrentReadback(
                accessToken: accessToken,
                workspaceId: terminalContext.workspaceId,
                goalId: terminalContext.goalId,
                receipt: receipt,
                preparedRequest: prepared,
                terminalContext: terminalContext,
            )
        }

        var mismatchedExpectedTreePayload = currentReadbackPayload
        mismatchedExpectedTreePayload["expectedCommitTreeOid"] = String(repeating: "f", count: 40)
        TraceURLProtocol.reset(statusCode: 200, payload: try JSONSerialization.data(withJSONObject: mismatchedExpectedTreePayload))
        await expectInvalidResponse {
            _ = try await client.fetchGoalGitCustodyCurrentReadback(
                accessToken: accessToken,
                workspaceId: terminalContext.workspaceId,
                goalId: terminalContext.goalId,
                receipt: receipt,
                preparedRequest: prepared,
                terminalContext: terminalContext,
            )
        }

        let postPushNow = Date()
        let pushCompletedAt = postPushNow.addingTimeInterval(-2)
        let postPushObservedAt = postPushNow.addingTimeInterval(-1)
        let remoteObservedAtFormatter = ISO8601DateFormatter()
        remoteObservedAtFormatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let pushResult = GoalGitCustodyPushResultV1(
            authorityId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            remoteIdentity: "https://github.com/example/planloop",
            ref: "refs/heads/main",
            expectedRemoteHead: facts.baselineCommit,
            pushedCommit: committedSha,
            observedRemoteHeadBeforePush: facts.baselineCommit,
            completedAt: pushCompletedAt,
        )
        let remoteObservation = GoalGitCustodyRemoteObservationV1(
            registeredRemoteIdentity: pushResult.remoteIdentity,
            registeredBranch: "main",
            registeredRef: pushResult.ref,
            canonicalHead: committedSha,
            remoteHead: committedSha,
            remoteObservedAt: remoteObservedAtFormatter.string(from: postPushObservedAt),
            canonicalAncestors: [committedSha, facts.baselineCommit],
            remoteAncestors: [committedSha, facts.baselineCommit],
            uniqueCommits: [],
            remoteContainment: .proven,
            integrationContainment: .proven,
        )
        let integrationFacts = try GoalGitCustodyPostPushObservationV1.compose(
            pushResult: pushResult,
            remoteObservation: remoteObservation,
            currentFacts: postCommit.facts,
            now: postPushNow,
        )
        let integrationPrepared = try await client.prepareGoalGitCustodyObservation(
            facts: integrationFacts,
            acceptedAuthority: acceptedAuthority,
            externalDurableAdmission: admission,
            terminalContext: terminalContext,
        )
        let integrationSignedRequest = try JSONDecoder().decode(
            GoalGitCustodyObservationV1Request.self,
            from: integrationPrepared.encodedBody,
        )
        let integrationReceipt = try JSONDecoder().decode(
            GoalGitCustodyObservationCloudReadback.self,
            from: JSONSerialization.data(withJSONObject: [
                "custodyId": receipt.custodyId,
                "revisionId": "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
                "revision": receipt.revision + 1,
                "state": "INTEGRATION_PROVEN",
                "decisionDigest": String(repeating: "f", count: 64),
            ]),
        )
        let integrationCustody = GoalGitCustodyObservationBindingCustodyV1(
            custodyId: integrationReceipt.custodyId,
            revisionId: integrationReceipt.revisionId,
            revision: integrationReceipt.revision,
        )
        let integrationLease = GoalGitCustodyObservationBindingWriterLeaseV1(
            leaseId: terminalContext.writerLeaseId,
            epoch: terminalContext.writerEpoch,
            fencingToken: terminalContext.writerFencingToken,
        )
        let integrationAuditId = "ffffffff-ffff-4fff-8fff-ffffffffffff"
        let integrationIntegrity = GoalGitCustodyObservationBindingIntegrityV1(
            requestDigest: String(repeating: "7", count: 64),
            evaluationDigest: String(repeating: "8", count: 64),
            decisionDigest: integrationReceipt.decisionDigest,
            auditEventId: integrationAuditId,
            writerLeaseAuditEventId: nil,
        )
        let integrationBindingDigest = try #require(GoalGitCustodyObservationBindingV1.computedBindingDigest(
            schemaVersion: 1,
            purpose: "GOAL_GIT_CUSTODY_OBSERVATION_BINDING",
            signedObservation: integrationSignedRequest,
            writerLease: integrationLease,
            custody: integrationCustody,
            integrity: integrationIntegrity,
        ))
        let integrationSignedObservationObject = try #require(
            JSONSerialization.jsonObject(with: JSONEncoder().encode(integrationSignedRequest)) as? [String: Any],
        )
        let integrationReadbackPayload: [String: Any] = [
            "custodyId": integrationReceipt.custodyId,
            "organizationId": integrationFacts.organizationId,
            "workspaceId": integrationFacts.workspaceId,
            "goalId": integrationFacts.goalId,
            "repositoryId": integrationFacts.repositoryId,
            "repositoryBindingId": integrationFacts.repositoryBindingId,
            "goalVersionId": integrationFacts.goalVersionId,
            "mode": "SOURCE_CHANGE",
            "custodyRevision": integrationFacts.custodyRevision,
            "identityDigest": String(repeating: "3", count: 64),
            "currentRevision": integrationReceipt.revision,
            "currentState": integrationReceipt.state,
            "currentDecisionDigest": integrationReceipt.decisionDigest,
            "revisionId": integrationReceipt.revisionId,
            "revision": integrationReceipt.revision,
            "auditEventId": integrationAuditId,
            "writerLeaseAuditEventId": NSNull(),
            "signedObservationBinding": [
                "schemaVersion": 1,
                "purpose": "GOAL_GIT_CUSTODY_OBSERVATION_BINDING",
                "signedObservation": integrationSignedObservationObject,
                "writerLease": [
                    "leaseId": integrationLease.leaseId,
                    "epoch": integrationLease.epoch,
                    "fencingToken": integrationLease.fencingToken,
                ],
                "custody": [
                    "custodyId": integrationCustody.custodyId,
                    "revisionId": integrationCustody.revisionId,
                    "revision": integrationCustody.revision,
                ],
                "integrity": [
                    "requestDigest": integrationIntegrity.requestDigest,
                    "evaluationDigest": integrationIntegrity.evaluationDigest,
                    "decisionDigest": integrationIntegrity.decisionDigest,
                    "auditEventId": integrationIntegrity.auditEventId,
                    "writerLeaseAuditEventId": NSNull(),
                ],
                "bindingDigest": integrationBindingDigest,
            ],
        ]
        TraceURLProtocol.reset(
            statusCode: 200,
            payload: try JSONSerialization.data(withJSONObject: integrationReadbackPayload),
        )
        let verifiedIntegrationReceipt = try await client.fetchGoalGitCustodyIntegrationReceipt(
            accessToken: accessToken,
            workspaceId: terminalContext.workspaceId,
            goalId: terminalContext.goalId,
            receipt: integrationReceipt,
            preparedRequest: integrationPrepared,
            terminalContext: terminalContext,
        )
        #expect(verifiedIntegrationReceipt.matches(
            receipt: integrationReceipt,
            preparedRequest: integrationPrepared,
            terminalContext: terminalContext,
        ))
        let integrationRequest = try #require(TraceURLProtocol.lastRequest)
        #expect(integrationRequest.httpMethod == "GET")
        #expect(integrationRequest.url?.path == "/v1/goals/\(terminalContext.goalId)/git-custody")
        let integrationQuery = URLComponents(url: try #require(integrationRequest.url), resolvingAgainstBaseURL: false)?.queryItems ?? []
        #expect(Dictionary(uniqueKeysWithValues: integrationQuery.map { ($0.name, $0.value ?? "") }) == [
            "workspaceId": terminalContext.workspaceId,
            "custodyId": integrationReceipt.custodyId,
            "revision": String(integrationReceipt.revision),
        ])
        #expect(integrationRequest.value(forHTTPHeaderField: "Authorization") == "Bearer \(accessToken)")
        #expect(integrationRequest.value(forHTTPHeaderField: "Cache-Control") == "no-store")
        #expect(TraceURLProtocol.lastRequestBody == nil)
        #expect(integrationRequest.url?.absoluteString.contains(accessToken) == false)
    }

    @Test
    func executionAdmissionReusesTheExactSignedRequestAfterAmbiguousResponse() async throws {
        let accessToken = "EXECUTION_ADMISSION_HUMAN_BEARER_CANARY_0123456789"
        ExecutionAdmissionURLProtocol.reset()
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ExecutionAdmissionURLProtocol.self]
        let signer = AdmissionRecordingIdentity()
        let collector = LockedTraceCollector()
        let client = CloudDeviceClient(
            baseURL: URL(string: "https://cloud.example")!,
            session: URLSession(configuration: configuration),
            identity: signer,
        )
        client.setTraceHandler { event in collector.append(event) }
        let worktree = try #require(EngineeringWorkStatusV2Context.WorktreeIdentityProjection(
            pathDigest: String(repeating: "c", count: 64), device: "42", inode: "9001", locationRevision: 7,
        ))
        let context = try #require(EngineeringWorkStatusV2Context(
            repositoryId: "77777777-7777-4777-8777-777777777777",
            goalId: "33333333-3333-4333-8333-333333333333",
            goalVersionId: "44444444-4444-4444-8444-444444444444",
            goalRepoBindingId: "55555555-5555-4555-8555-555555555555",
            worktreeIdentity: worktree,
        ))

        let prepared = try await client.prepareExecutionAdmission(
            organizationId: "11111111-1111-4111-8111-111111111111",
            workspaceId: "22222222-2222-4222-8222-222222222222",
            sessionId: "66666666-6666-4666-8666-666666666666",
            intentId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            deviceId: "99999999-9999-4999-8999-999999999999",
            currentBranch: "main",
            currentHead: String(repeating: "a", count: 40),
            currentStatusDigest: String(repeating: "b", count: 64),
            v2Context: context,
        )
        #expect(ExecutionAdmissionURLProtocol.requestCount == 0)

        let first = try await client.submitExecutionAdmission(accessToken: accessToken, preparedRequest: prepared)
        let retry = try await client.submitExecutionAdmission(accessToken: accessToken, preparedRequest: prepared)

        #expect(first.requestId == prepared.requestId)
        #expect(first.reused == false)
        #expect(retry.requestId == first.requestId)
        #expect(retry.executionRunId == first.executionRunId)
        #expect(retry.writerLease == first.writerLease)
        #expect(retry.reused == true)
        #expect(ExecutionAdmissionURLProtocol.requestCount == 2)

        let request = try #require(ExecutionAdmissionURLProtocol.lastRequest)
        let bodyData = try #require(ExecutionAdmissionURLProtocol.lastRequestBody)
        #expect(bodyData == ExecutionAdmissionURLProtocol.firstRequestBody)
        #expect(request.httpMethod == "POST")
        #expect(request.url?.path == "/v1/execution-admissions")
        #expect(request.url?.query == nil)
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer \(accessToken)")
        #expect(request.value(forHTTPHeaderField: "Cache-Control") == "no-store")
        #expect(!request.url!.absoluteString.contains(accessToken))

        let object = try #require(JSONSerialization.jsonObject(with: bodyData) as? [String: Any])
        #expect(Set(object.keys) == Set(["requestVersion", "purpose", "facts", "signature"]))
        #expect(object["requestVersion"] as? Int == 1)
        #expect(object["purpose"] as? String == "EXECUTION_ADMISSION")
        let facts = try #require(object["facts"] as? [String: Any])
        #expect(Set(facts.keys) == Set([
            "organizationId", "workspaceId", "sessionId", "deviceId", "intentId", "repositoryId", "goalId",
            "goalVersionId", "repositoryBindingId", "branch", "head", "statusDigest", "worktreeIdentity",
            "requestId", "nonce", "issuedAt",
        ]))
        #expect(facts["requestId"] as? String == prepared.requestId)
        #expect(facts["allowedRelativePaths"] == nil)
        #expect(facts["scopeDigest"] == nil)
        #expect(facts["epoch"] == nil)
        #expect(facts["fencingToken"] == nil)
        #expect(String(decoding: bodyData, as: UTF8.self).contains(accessToken) == false)
        #expect(signer.signedBytes.count == 1)

        let worktreeFacts = try #require(facts["worktreeIdentity"] as? [String: Any])
        let organizationId = try #require(facts["organizationId"] as? String)
        let workspaceId = try #require(facts["workspaceId"] as? String)
        let sessionId = try #require(facts["sessionId"] as? String)
        let deviceId = try #require(facts["deviceId"] as? String)
        let intentId = try #require(facts["intentId"] as? String)
        let repositoryId = try #require(facts["repositoryId"] as? String)
        let goalId = try #require(facts["goalId"] as? String)
        let goalVersionId = try #require(facts["goalVersionId"] as? String)
        let repositoryBindingId = try #require(facts["repositoryBindingId"] as? String)
        let branch = try #require(facts["branch"] as? String)
        let head = try #require(facts["head"] as? String)
        let digest = try #require(facts["statusDigest"] as? String)
        let pathDigest = try #require(worktreeFacts["pathDigest"] as? String)
        let worktreeDevice = try #require(worktreeFacts["device"] as? String)
        let inode = try #require(worktreeFacts["inode"] as? String)
        let locationRevision = try #require(worktreeFacts["locationRevision"] as? Int)
        let requestId = try #require(facts["requestId"] as? String)
        let nonce = try #require(facts["nonce"] as? String)
        let issuedAt = try #require(facts["issuedAt"] as? String)
        let proofBytes = ProviderContractV11.executionAdmissionObservationV1Bytes(
            organizationId: organizationId,
            workspaceId: workspaceId,
            sessionId: sessionId,
            deviceId: deviceId,
            intentId: intentId,
            repositoryId: repositoryId,
            goalId: goalId,
            goalVersionId: goalVersionId,
            repositoryBindingId: repositoryBindingId,
            branch: branch,
            head: head,
            statusDigest: digest,
            worktreePathDigest: pathDigest,
            worktreeDevice: worktreeDevice,
            worktreeInode: inode,
            worktreeLocationRevision: locationRevision,
            requestId: requestId,
            nonce: nonce,
            issuedAt: issuedAt,
        )
        #expect(signer.signedBytes == [proofBytes])
        #expect(collector.events.map(\.detail).joined(separator: "\n").contains(accessToken) == false)
    }

    @Test
    func executionAdmissionRedactsBearerWhenCloudErrorBodyEchoesIt() async throws {
        let accessToken = "EXECUTION_ADMISSION_ERROR_BEARER_CANARY_0123456789"
        ExecutionAdmissionURLProtocol.reset(statusCode: 409, errorPayload: ["error": accessToken])
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ExecutionAdmissionURLProtocol.self]
        let collector = LockedTraceCollector()
        let client = CloudDeviceClient(
            baseURL: URL(string: "https://cloud.example")!,
            session: URLSession(configuration: configuration),
            identity: AdmissionRecordingIdentity(),
        )
        client.setTraceHandler { event in collector.append(event) }
        let worktree = try #require(EngineeringWorkStatusV2Context.WorktreeIdentityProjection(
            pathDigest: String(repeating: "c", count: 64), device: "42", inode: "9001", locationRevision: 7,
        ))
        let context = try #require(EngineeringWorkStatusV2Context(
            repositoryId: "77777777-7777-4777-8777-777777777777",
            goalId: "33333333-3333-4333-8333-333333333333",
            goalVersionId: "44444444-4444-4444-8444-444444444444",
            goalRepoBindingId: "55555555-5555-4555-8555-555555555555",
            worktreeIdentity: worktree,
        ))
        let prepared = try await client.prepareExecutionAdmission(
            organizationId: "11111111-1111-4111-8111-111111111111",
            workspaceId: "22222222-2222-4222-8222-222222222222",
            sessionId: "66666666-6666-4666-8666-666666666666",
            intentId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            deviceId: "99999999-9999-4999-8999-999999999999",
            currentBranch: "main",
            currentHead: String(repeating: "a", count: 40),
            currentStatusDigest: String(repeating: "b", count: 64),
            v2Context: context,
        )

        do {
            _ = try await client.submitExecutionAdmission(accessToken: accessToken, preparedRequest: prepared)
            Issue.record("Cloud execution admission rejection unexpectedly succeeded")
        } catch let error as CloudDeviceClientError {
            guard case .rejectedWithCode(let status, let code) = error else {
                Issue.record("Cloud execution admission rejection returned an unexpected error")
                return
            }
            #expect(status == 409)
            #expect(code == "CLOUD_REJECTED")
        }
        #expect(ExecutionAdmissionURLProtocol.requestCount == 1)
        #expect(collector.events.map(\.detail).joined(separator: "\n").contains(accessToken) == false)
    }

    @Test
    func materialOperationInboxReadsOnlyStrictCloudEvents() async throws {
        let token = "OwnerAccessToken_Canary_123456"
        let context = Self.materialApprovalContext()
        let event = Self.materialOperationEventObject(context: context)
        let collector = LockedTraceCollector()
        let client = traceClient(collector: collector)

        TraceURLProtocol.reset(
            statusCode: 200,
            payload: try JSONSerialization.data(withJSONObject: ["source": "CLOUD_AUTHORITATIVE", "events": [event]], options: [.sortedKeys]),
        )
        let events = try await client.listPendingMaterialOperations(accessToken: token, context: context)
        #expect(events.count == 1)
        #expect(events[0].source == .cloudAuthoritative)
        #expect(events[0].targetDescription == "production database")
        let request = try #require(TraceURLProtocol.lastRequest)
        #expect(request.httpMethod == "GET")
        #expect(request.url?.path == "/v1/admin/workspaces/\(context.workspaceId)/material-operation-events")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer \(token)")
        #expect(request.value(forHTTPHeaderField: "Cache-Control") == "no-store")
        let listRequestURL = try #require(request.url)
        let listRequestComponents = try #require(URLComponents(url: listRequestURL, resolvingAgainstBaseURL: false))
        let queryItems = try #require(listRequestComponents.queryItems)
        #expect(Set(queryItems.map(\.name)) == Set(["sessionId", "deviceId"]))
        #expect(collector.events.map(\.detail).joined().contains(token) == false)

        var unsafe = event
        unsafe["accessToken"] = token
        TraceURLProtocol.reset(
            statusCode: 200,
            payload: try JSONSerialization.data(withJSONObject: ["source": "CLOUD_AUTHORITATIVE", "events": [unsafe]], options: [.sortedKeys]),
        )
        await expectInvalidResponse {
            _ = try await client.listPendingMaterialOperations(accessToken: token, context: context)
        }
    }

    @Test
    func materialOperationRequestAndOwnerApprovalUseExactCloudEvent() async throws {
        let token = "OwnerAccessToken_Canary_123456"
        let context = Self.materialApprovalContext()
        let eventObject = Self.materialOperationEventObject(context: context)
        let proposal = MaterialOperationProposal(
            operation: .schemaMigration,
            targetDescription: "production database",
            scopeDescription: "migration 0036 only",
            planDescription: "apply the reviewed migration",
        )
        let client = traceClient(collector: LockedTraceCollector())

        TraceURLProtocol.reset(
            statusCode: 201,
            payload: try JSONSerialization.data(withJSONObject: eventObject, options: [.sortedKeys]),
        )
        let event = try await client.createPendingMaterialOperation(accessToken: token, context: context, proposal: proposal)
        #expect(event.eventId == eventObject["eventId"] as? String)
        let createRequest = try #require(TraceURLProtocol.lastRequest)
        #expect(createRequest.httpMethod == "POST")
        #expect(createRequest.url?.path == "/v1/admin/workspaces/\(context.workspaceId)/material-operation-events")
        let createBodyData = try #require(TraceURLProtocol.lastRequestBody)
        let createBodyObject = try JSONSerialization.jsonObject(with: createBodyData)
        let createBody = try #require(createBodyObject as? [String: Any])
        #expect(createBody["targetDescription"] as? String == proposal.targetDescription)
        #expect(createBody["scopeDescription"] as? String == proposal.scopeDescription)
        #expect(createBody["planDescription"] as? String == proposal.planDescription)
        #expect(createBody["operation"] as? String == proposal.operation.rawValue)

        let grantPayload: [String: Any] = [
            "contractVersion": 1,
            "organizationId": context.organizationId,
            "approvalRef": event.eventId,
            "goalId": context.goalId,
            "operation": proposal.operation.rawValue,
            "scopeDigest": event.scopeDigest,
            "targetDigest": event.targetDigest,
            "planDigest": event.planDigest,
            "authorityRevision": context.authorityRevision,
            "status": "ACTIVE",
            "approvedAt": event.createdAt,
            "expiresAt": event.expiresAt,
            "replayPolicy": "SINGLE_USE",
            "replayCount": 0,
            "lastReplayedAt": NSNull(),
            "consumedAt": NSNull(),
            "consumedBy": NSNull(),
            "consumptionRef": NSNull(),
            "revokedAt": NSNull(),
            "revokedBy": NSNull(),
            "revocationReason": NSNull(),
        ]
        TraceURLProtocol.reset(statusCode: 201, payload: try JSONSerialization.data(withJSONObject: grantPayload, options: [.sortedKeys]))
        let grant = try await client.approveMaterialOperation(accessToken: token, context: context, event: event)
        #expect(grant.approvalRef == event.eventId)
        #expect(grant.operation == proposal.operation.rawValue)
        #expect(grant.replayPolicy == .singleUse)
        let approvalRequest = try #require(TraceURLProtocol.lastRequest)
        #expect(approvalRequest.httpMethod == "POST")
        #expect(approvalRequest.url?.path == "/v1/admin/workspaces/\(context.workspaceId)/material-operation-events/\(event.eventId)/approve")
        let approvalBodyData = try #require(TraceURLProtocol.lastRequestBody)
        let approvalBodyObject = try JSONSerialization.jsonObject(with: approvalBodyData)
        let body = try #require(approvalBodyObject as? [String: Any])
        #expect(body["confirmed"] as? Bool == true)
        #expect(body["scopeDigest"] as? String == event.scopeDigest)
        #expect(body["targetDigest"] as? String == event.targetDigest)
        #expect(body["planDigest"] as? String == event.planDigest)
    }

    @Test
    func materialAuthorizationReadMapsExactRouteQueryAndCloudProjection() async throws {
        let token = "ReadonlyCapabilityToken_0123456789"
        let targetDigest = String(repeating: "b", count: 64)
        let owner = Self.materialAuthorizationOwner()
        let expectation = Self.materialAuthorizationExpectation(targetDigest: targetDigest, planDigest: nil)
        TraceURLProtocol.reset(
            statusCode: 200,
            payload: try Self.materialAuthorizationPayload(
                owner: owner,
                expectation: expectation,
            ),
        )
        let collector = LockedTraceCollector()
        let client = traceClient(collector: collector)

        let grant = try #require(try await client.read(
            capability: Self.materialAuthorizationCapability(token: token),
            owner: owner,
            expectation: expectation,
        ))

        #expect(grant.contractVersion == 1)
        #expect(grant.approvalRef == expectation.approvalRef)
        #expect(grant.goalId == expectation.goalId)
        #expect(grant.targetDigest == targetDigest)
        #expect(grant.planDigest == nil)
        #expect(grant.status == .active)
        let request = try #require(TraceURLProtocol.lastRequest)
        #expect(request.httpMethod == "GET")
        #expect(request.url?.path == "/v1/control-capabilities/material-authorizations/\(expectation.approvalRef)")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer \(token)")
        #expect(request.value(forHTTPHeaderField: "Cache-Control") == "no-store")
        let url = try #require(request.url)
        #expect(!url.absoluteString.contains(token))
        let queryItems = try #require(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems)
        #expect(Set(queryItems.map(\.name)) == Set([
            "workspaceId", "sessionId", "deviceId", "goalId", "operation", "scopeDigest", "targetDigest", "authorityRevision",
        ]))
        let query = Dictionary(uniqueKeysWithValues: queryItems.map { ($0.name, $0.value ?? "") })
        #expect(query["workspaceId"] == owner.workspaceId)
        #expect(query["sessionId"] == owner.sessionId)
        #expect(query["deviceId"] == owner.deviceId)
        #expect(query["goalId"] == expectation.goalId)
        #expect(query["operation"] == expectation.operation)
        #expect(query["scopeDigest"] == expectation.scopeDigest)
        #expect(query["targetDigest"] == targetDigest)
        #expect(query["authorityRevision"] == String(expectation.authorityRevision))
        let projected = try JSONSerialization.jsonObject(with: JSONEncoder().encode(grant)) as? [String: Any]
        #expect(projected?["organizationId"] == nil)
        #expect(projected?["revokedAt"] == nil)
        #expect(projected?["revokedBy"] == nil)
        #expect(projected?["revocationReason"] == nil)
        #expect(collector.events.map(\.detail).joined().contains(token) == false)

        let noOptionalDigests = Self.materialAuthorizationExpectation()
        TraceURLProtocol.reset(
            statusCode: 200,
            payload: try Self.materialAuthorizationPayload(owner: owner, expectation: noOptionalDigests),
        )
        _ = try await client.read(
            capability: Self.materialAuthorizationCapability(token: token),
            owner: owner,
            expectation: noOptionalDigests,
        )
        let noDigestURL = try #require(TraceURLProtocol.lastRequest?.url)
        let noDigestComponents = try #require(URLComponents(url: noDigestURL, resolvingAgainstBaseURL: false))
        let noDigestQuery = try #require(noDigestComponents.queryItems)
        #expect(!noDigestQuery.contains(where: { $0.name == "targetDigest" || $0.name == "planDigest" }))
    }

    @Test
    func materialAuthorizationConsumeMapsExactBodyAndKeepsCloudLedgerTime() async throws {
        let token = "ReadonlyCapabilityToken_0123456789"
        let planDigest = String(repeating: "c", count: 64)
        let owner = Self.materialAuthorizationOwner()
        let expectation = Self.materialAuthorizationExpectation(targetDigest: nil, planDigest: planDigest)
        let consumedAt = Self.materialAuthorizationTimestamp(offset: -10)
        TraceURLProtocol.reset(
            statusCode: 200,
            payload: try Self.materialAuthorizationPayload(
                owner: owner,
                expectation: expectation,
                status: "CONSUMED",
                consumedBy: "desktop-runtime",
                consumptionRef: "consumption-ref-01",
                consumedAt: consumedAt,
            ),
        )
        let collector = LockedTraceCollector()
        let client = traceClient(collector: collector)

        let grant = try await client.consume(
            capability: Self.materialAuthorizationCapability(token: token),
            owner: owner,
            expectation: expectation,
            consumptionRef: "consumption-ref-01",
            consumedBy: "desktop-runtime",
        )

        #expect(grant.status == .consumed)
        #expect(grant.consumedAt == consumedAt)
        #expect(grant.consumedBy == "desktop-runtime")
        #expect(grant.consumptionRef == "consumption-ref-01")
        let request = try #require(TraceURLProtocol.lastRequest)
        #expect(request.httpMethod == "POST")
        #expect(request.url?.path == "/v1/control-capabilities/material-authorizations/\(expectation.approvalRef)/consume")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer \(token)")
        #expect(request.value(forHTTPHeaderField: "Cache-Control") == "no-store")
        #expect(request.value(forHTTPHeaderField: "Content-Type") == "application/json")
        #expect(request.url?.absoluteString.contains(token) == false)
        let bodyData = try #require(TraceURLProtocol.lastRequestBody)
        let body = try #require(JSONSerialization.jsonObject(with: bodyData) as? [String: Any])
        #expect(Set(body.keys) == Set([
            "workspaceId", "sessionId", "deviceId", "goalId", "operation", "scopeDigest", "targetDigest", "planDigest",
            "authorityRevision", "consumedBy", "consumptionRef",
        ]))
        #expect(body["workspaceId"] as? String == owner.workspaceId)
        #expect(body["sessionId"] as? String == owner.sessionId)
        #expect(body["deviceId"] as? String == owner.deviceId)
        #expect(body["goalId"] as? String == expectation.goalId)
        #expect(body["operation"] as? String == expectation.operation)
        #expect(body["scopeDigest"] as? String == expectation.scopeDigest)
        #expect(body["targetDigest"] is NSNull)
        #expect(body["planDigest"] as? String == planDigest)
        #expect(body["authorityRevision"] as? Int == expectation.authorityRevision)
        #expect(body["consumedBy"] as? String == "desktop-runtime")
        #expect(body["consumptionRef"] as? String == "consumption-ref-01")
        #expect(body["consumedAt"] == nil)
        #expect(collector.events.map(\.detail).joined().contains(token) == false)
    }

    @Test
    func materialAuthorizationRejectsOrganizationDriftAndCloudErrorsCannotLeakToken() async throws {
        let token = "TOKEN0123456789ABCDEFGHIJKLMN"
        let owner = Self.materialAuthorizationOwner()
        let expectation = Self.materialAuthorizationExpectation()
        TraceURLProtocol.reset(
            statusCode: 200,
            payload: try Self.materialAuthorizationPayload(
                owner: owner,
                expectation: expectation,
                organizationId: "00000000-0000-0000-0000-000000000099",
            ),
        )
        let client = traceClient(collector: LockedTraceCollector())
        await expectInvalidResponse {
            _ = try await client.read(
                capability: Self.materialAuthorizationCapability(token: token),
                owner: owner,
                expectation: expectation,
            )
        }
        #expect(TraceURLProtocol.requestCount == 1)

        let collector = LockedTraceCollector()
        TraceURLProtocol.reset(statusCode: 403, payload: try JSONSerialization.data(withJSONObject: ["error": token]))
        let rejectionClient = traceClient(collector: collector)
        do {
            _ = try await rejectionClient.read(
                capability: Self.materialAuthorizationCapability(token: token),
                owner: owner,
                expectation: expectation,
            )
            Issue.record("material authorization read unexpectedly succeeded")
        } catch let error as CloudDeviceClientError {
            #expect(error.cloudErrorCode == "CLOUD_REJECTED")
            #expect(!error.localizedDescription.contains(token))
        }
        #expect(TraceURLProtocol.lastRequest?.url?.absoluteString.contains(token) == false)
        #expect(collector.rejectionDetails == [
            "method=GET route=/v1/control-capabilities/material-authorizations/:approvalRef status=403 error=CLOUD_REJECTED",
        ])
        #expect(!collector.rejectionDetails.joined().contains(token))
    }

    @Test
    func materialAuthorizationValidatesInputsBeforeCloudRequest() async throws {
        TraceURLProtocol.reset(statusCode: 200, payload: Data())
        let client = traceClient(collector: LockedTraceCollector())
        let owner = Self.materialAuthorizationOwner()
        let expectation = Self.materialAuthorizationExpectation()
        let capability = Self.materialAuthorizationCapability()

        await expectInvalidResponse {
            _ = try await client.read(
                capability: DesktopReadonlyCapabilityGrant(
                    capabilityId: capability.capabilityId,
                    sessionId: capability.sessionId,
                    token: "token with whitespace and too few chars",
                    scope: capability.scope,
                    expiresAt: capability.expiresAt,
                ),
                owner: owner,
                expectation: expectation,
            )
        }
        await expectInvalidResponse {
            _ = try await client.read(
                capability: DesktopReadonlyCapabilityGrant(
                    capabilityId: capability.capabilityId,
                    sessionId: "00000000-0000-0000-0000-000000000099",
                    token: capability.token,
                    scope: capability.scope,
                    expiresAt: capability.expiresAt,
                ),
                owner: owner,
                expectation: expectation,
            )
        }
        await expectInvalidResponse {
            _ = try await client.read(
                capability: DesktopReadonlyCapabilityGrant(
                    capabilityId: capability.capabilityId,
                    sessionId: capability.sessionId,
                    token: capability.token,
                    scope: capability.scope,
                    expiresAt: Date().addingTimeInterval(-1),
                ),
                owner: owner,
                expectation: expectation,
            )
        }
        await expectInvalidResponse {
            _ = try await client.read(
                capability: capability,
                owner: owner,
                expectation: Self.materialAuthorizationExpectation(scopeDigest: "not-a-sha256-digest"),
            )
        }
        await expectInvalidResponse {
            _ = try await client.read(
                capability: capability,
                owner: owner,
                expectation: Self.materialAuthorizationExpectation(authorityRevision: 0),
            )
        }
        await expectInvalidResponse {
            _ = try await client.read(
                capability: capability,
                owner: DesktopMaterialAuthorizationOwnerContext(
                    organizationId: owner.organizationId,
                    workspaceId: owner.workspaceId,
                    sessionId: owner.sessionId,
                    deviceId: "not-a-uuid",
                ),
                expectation: expectation,
            )
        }
        #expect(TraceURLProtocol.requestCount == 0)
    }

    @Test
    func materialAuthorizationAcceptsOpaqueCapabilityValuesWithinIssuanceBounds() async throws {
        let owner = Self.materialAuthorizationOwner()
        let expectation = Self.materialAuthorizationExpectation()
        let cases = [
            (capabilityId: "capability-id-01", token: "opaque.capability+variant!"),
            (capabilityId: "capability-id-02", token: String(repeating: "q", count: 65)),
            (capabilityId: String(repeating: "c", count: 129), token: "ReadonlyCapabilityToken_0123456789"),
        ]

        for value in cases {
            TraceURLProtocol.reset(
                statusCode: 200,
                payload: try Self.materialAuthorizationPayload(owner: owner, expectation: expectation),
            )
            let client = traceClient(collector: LockedTraceCollector())
            let grant = try #require(try await client.read(
                capability: Self.materialAuthorizationCapability(
                    token: value.token,
                    capabilityId: value.capabilityId,
                ),
                owner: owner,
                expectation: expectation,
            ))
            #expect(grant.approvalRef == expectation.approvalRef)
            #expect(TraceURLProtocol.lastRequest?.value(forHTTPHeaderField: "Authorization") == "Bearer \(value.token)")
        }
    }

    @Test
    func materialAuthorizationMapsNotFoundToNilAndRejectsUnknownCloudFields() async throws {
        let owner = Self.materialAuthorizationOwner()
        let expectation = Self.materialAuthorizationExpectation()
        let capability = Self.materialAuthorizationCapability()
        let client = traceClient(collector: LockedTraceCollector())

        TraceURLProtocol.reset(statusCode: 404, payload: Data("{\"error\":\"MATERIAL_AUTHORIZATION_NOT_FOUND\"}".utf8))
        let missing = try await client.read(capability: capability, owner: owner, expectation: expectation)
        #expect(missing == nil)

        var unknownFieldPayload = try #require(JSONSerialization.jsonObject(with: Self.materialAuthorizationPayload(
            owner: owner,
            expectation: expectation,
        )) as? [String: Any])
        unknownFieldPayload["unexpectedCloudGrantField"] = "ignored fields are not accepted"
        TraceURLProtocol.reset(
            statusCode: 200,
            payload: try JSONSerialization.data(withJSONObject: unknownFieldPayload, options: [.sortedKeys]),
        )
        await expectInvalidResponse {
            _ = try await client.read(capability: capability, owner: owner, expectation: expectation)
        }
        #expect(TraceURLProtocol.requestCount == 1)

        var missingNullableFieldPayload = try #require(JSONSerialization.jsonObject(with: Self.materialAuthorizationPayload(
            owner: owner,
            expectation: expectation,
        )) as? [String: Any])
        missingNullableFieldPayload.removeValue(forKey: "revocationReason")
        TraceURLProtocol.reset(
            statusCode: 200,
            payload: try JSONSerialization.data(withJSONObject: missingNullableFieldPayload, options: [.sortedKeys]),
        )
        await expectInvalidResponse {
            _ = try await client.read(capability: capability, owner: owner, expectation: expectation)
        }
        #expect(TraceURLProtocol.requestCount == 1)
    }

    @Test
    func materialAuthorizationValidatesCloudRevocationFieldsBeforeProjection() async throws {
        let owner = Self.materialAuthorizationOwner()
        let expectation = Self.materialAuthorizationExpectation()
        TraceURLProtocol.reset(
            statusCode: 200,
            payload: try Self.materialAuthorizationPayload(
                owner: owner,
                expectation: expectation,
                status: "REVOKED",
                revokedBy: "security-operator",
                revocationReason: "SECURITY_RESPONSE",
                revokedAt: Self.materialAuthorizationTimestamp(offset: -10),
            ),
        )
        let client = traceClient(collector: LockedTraceCollector())

        let grant = try #require(try await client.read(
            capability: Self.materialAuthorizationCapability(),
            owner: owner,
            expectation: expectation,
        ))
        #expect(grant.status == .revoked)
        let projected = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(grant)) as? [String: Any])
        #expect(projected["revokedAt"] == nil)
        #expect(projected["revokedBy"] == nil)
        #expect(projected["revocationReason"] == nil)
    }

    @Test
    func issueReadonlyCapabilityOmitsDefaultTtlAndRejectsInvalidLocalBindings() async throws {
        let sessionId = "00000000-0000-0000-0000-000000000007"
        let token = String(repeating: "opaque-token-", count: 5)
        let formatter = ISO8601DateFormatter()
        let expiresAt = formatter.string(from: Date(timeIntervalSinceNow: 300))
        let payload = try JSONSerialization.data(withJSONObject: [
            "capabilityId": "00000000-0000-0000-0000-000000000008",
            "token": token,
            "scope": ["readonly_filesystem"],
            "expiresAt": expiresAt,
        ])
        TraceURLProtocol.reset(statusCode: 200, payload: payload)
        let client = traceClient(collector: LockedTraceCollector())

        _ = try await client.issueReadonlyCapability(
            accessToken: "human-access-token",
            sessionId: sessionId,
            ttlSeconds: nil,
        )
        let requestBody = try #require(TraceURLProtocol.lastRequestBody)
        let body = try #require(JSONSerialization.jsonObject(with: requestBody) as? [String: Int])
        #expect(body.isEmpty)

        TraceURLProtocol.reset(statusCode: 200, payload: payload)
        await expectInvalidResponse {
            _ = try await client.issueReadonlyCapability(
                accessToken: "human-access-token",
                sessionId: "../../not-a-session",
                ttlSeconds: 300,
            )
        }
        await expectInvalidResponse {
            _ = try await client.issueReadonlyCapability(
                accessToken: "human-access-token",
                sessionId: sessionId,
                ttlSeconds: 0,
            )
        }
        await expectInvalidResponse {
            _ = try await client.issueReadonlyCapability(
                accessToken: "human-access-token",
                sessionId: sessionId,
                ttlSeconds: 901,
            )
        }
        await expectInvalidResponse {
            _ = try await client.issueReadonlyCapability(
                accessToken: "   ",
                sessionId: sessionId,
                ttlSeconds: 300,
            )
        }
        #expect(TraceURLProtocol.requestCount == 0)
    }

    @Test
    func issueReadonlyCapabilityRejectsMalformedOrOutOfBoundsCloudGrants() async throws {
        let sessionId = "00000000-0000-0000-0000-000000000007"
        let token = String(repeating: "opaque-token-", count: 5)
        let formatter = ISO8601DateFormatter()
        let invalidResponses: [[String: Any]] = [
            [
                "capabilityId": "00000000-0000-0000-0000-000000000008",
                "token": token,
                "scope": ["readonly_filesystem"],
                "expiresAt": formatter.string(from: Date(timeIntervalSinceNow: -1)),
            ],
            [
                "capabilityId": "00000000-0000-0000-0000-000000000008",
                "token": token,
                "scope": ["readonly_filesystem", "writer"],
                "expiresAt": formatter.string(from: Date(timeIntervalSinceNow: 120)),
            ],
            [
                "capabilityId": "00000000-0000-0000-0000-000000000008",
                "token": "",
                "scope": ["readonly_filesystem"],
                "expiresAt": formatter.string(from: Date(timeIntervalSinceNow: 120)),
            ],
            [
                "capabilityId": "00000000-0000-0000-0000-000000000008",
                "token": "token with whitespace",
                "scope": ["readonly_filesystem"],
                "expiresAt": formatter.string(from: Date(timeIntervalSinceNow: 120)),
            ],
            [
                "capabilityId": "00000000-0000-0000-0000-000000000008",
                "token": "token\nwith-control",
                "scope": ["readonly_filesystem"],
                "expiresAt": formatter.string(from: Date(timeIntervalSinceNow: 120)),
            ],
            [
                "capabilityId": "00000000-0000-0000-0000-000000000008",
                "token": String(repeating: "x", count: 4_097),
                "scope": ["readonly_filesystem"],
                "expiresAt": formatter.string(from: Date(timeIntervalSinceNow: 120)),
            ],
            [
                "capabilityId": "",
                "token": token,
                "scope": ["readonly_filesystem"],
                "expiresAt": formatter.string(from: Date(timeIntervalSinceNow: 120)),
            ],
            [
                "capabilityId": "invalid\nidentifier",
                "token": token,
                "scope": ["readonly_filesystem"],
                "expiresAt": formatter.string(from: Date(timeIntervalSinceNow: 120)),
            ],
            [
                "capabilityId": String(repeating: "i", count: 257),
                "token": token,
                "scope": ["readonly_filesystem"],
                "expiresAt": formatter.string(from: Date(timeIntervalSinceNow: 120)),
            ],
            [
                "capabilityId": "00000000-0000-0000-0000-000000000008",
                "token": token,
                "scope": ["readonly_filesystem"],
                "expiresAt": formatter.string(from: Date(timeIntervalSinceNow: 400)),
            ],
        ]
        let client = traceClient(collector: LockedTraceCollector())

        for response in invalidResponses {
            TraceURLProtocol.reset(statusCode: 200, payload: try JSONSerialization.data(withJSONObject: response))
            await expectInvalidResponse {
                _ = try await client.issueReadonlyCapability(
                    accessToken: "human-access-token",
                    sessionId: sessionId,
                    ttlSeconds: 300,
                )
            }
            #expect(TraceURLProtocol.requestCount == 1)
        }
    }

    @Test
    func malformedErrorBodyIsUnparseableAndRejectedRequestIsNotRetried() async throws {
        TraceURLProtocol.reset(statusCode: 403, payload: Data("not-json".utf8))
        let collector = LockedTraceCollector()
        let client = traceClient(collector: collector)

        await expectRejected {
            _ = try await client.requestEnrollmentChallenge(
                accessToken: "access-token",
                deviceId: "00000000-0000-0000-0000-000000000001",
                organizationId: "00000000-0000-0000-0000-000000000002",
                workspaceId: "00000000-0000-0000-0000-000000000003",
                membershipId: "00000000-0000-0000-0000-000000000004",
            )
        }

        #expect(TraceURLProtocol.requestCount == 1)
        #expect(collector.rejectionDetails == [
            "operation=enrollmentChallenge method=POST route=/v1/devices/enrollment-challenges status=403 error=UNPARSEABLE",
        ])
    }

    @Test
    func desktopLeaseLimitRejectionIsFailClosedAndUsesBoundedRoute() async throws {
        TraceURLProtocol.reset(statusCode: 409, payload: Data("{\"error\":\"DESKTOP_CONCURRENCY_LIMIT_REACHED\"}".utf8))
        let client = traceClient(collector: LockedTraceCollector())

        do {
            _ = try await client.acquireDesktopLease(
                accessToken: "access-token",
                deviceId: "00000000-0000-0000-0000-000000000001",
                organizationId: "00000000-0000-0000-0000-000000000002",
                workspaceId: "00000000-0000-0000-0000-000000000003",
                membershipId: "00000000-0000-0000-0000-000000000004",
            )
            Issue.record("desktop lease unexpectedly succeeded")
        } catch let error as CloudDeviceClientError {
            #expect(error.isDesktopConcurrencyLimitReached)
        }
        #expect(TraceURLProtocol.requestCount == 1)
        #expect(TraceURLProtocol.lastRequest?.httpMethod == "POST")
        #expect(TraceURLProtocol.lastRequest?.url?.path == "/v1/devices/00000000-0000-0000-0000-000000000001/desktop-lease")
    }

    @Test
    func candidateVerifierUsesExactReadonlyGetAndNeverPlacesCapabilityInUrlOrBody() async throws {
        let object = Self.candidateVerifierAuthorityObject()
        TraceURLProtocol.reset(statusCode: 200, payload: try JSONSerialization.data(withJSONObject: object))
        let token = "CANDIDATE_VERIFIER_CAPABILITY_CANARY"
        let sessionId = object["sessionId"] as! String
        let jobId = object["jobId"] as! String
        let runId = object["executionRunId"] as! String
        let capability = DesktopReadonlyCapabilityGrant(capabilityId: "capability-fixture", sessionId: sessionId, token: token, scope: .readonlyFilesystem, expiresAt: Date().addingTimeInterval(60))
        let collector = LockedTraceCollector()
        let result = try await traceClient(collector: collector).fetchCandidateVerifierAuthority(capability: capability, jobId: jobId, executionRunId: runId)
        #expect(result.jobId == jobId && result.executionRunId == runId)
        #expect(result.allowedRelativePaths == ["Tests/FeatureTests.swift"])
        let request = try #require(TraceURLProtocol.lastRequest)
        #expect(request.httpMethod == "GET")
        #expect(request.httpBody == nil && request.httpBodyStream == nil)
        #expect(request.value(forHTTPHeaderField: "Cache-Control") == "no-store")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer \(token)")
        #expect(request.url?.path == "/v1/control-capabilities/goal-repo-bindings/current/\(sessionId)/candidate-verifier")
        let url = try #require(request.url)
        let query = try #require(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems)
        #expect(query == [URLQueryItem(name: "jobId", value: jobId), URLQueryItem(name: "executionRunId", value: runId)])
        #expect(request.url?.absoluteString.contains(token) == false)
        #expect(!collector.rejectionDetails.joined().contains(token))
        #expect(TraceURLProtocol.requestCount == 1)
    }

    @Test
    func candidateVerifierReadonlyClientPreservesExplicitV2ObligationClaimBindings() async throws {
        var object = Self.candidateVerifierAuthorityObject()
        object["contractSchemaVersion"] = 2
        object["proofObligationBindings"] = [["obligationId": "candidate-obligation", "claimId": "candidate-claim"]]
        object["verificationCriteria"] = [["criterionId": "candidate-obligation", "description": "exact candidate", "required": true,
            "verification": ["verifierId": RegisteredVerifierV1.qemuReadonlyCandidateId, "verifierVersion": RegisteredVerifierV1.version,
                "verifierPolicyVersion": RegisteredVerifierV1.policyVersion, "typedParameters": ["timeoutMs": 2_000], "expectedResult": ["status": "PASS"], "freeFormCommand": false]]]
        TraceURLProtocol.reset(statusCode: 200, payload: try JSONSerialization.data(withJSONObject: object))
        let capability = DesktopReadonlyCapabilityGrant(capabilityId: "v2-fixture", sessionId: object["sessionId"] as! String,
            token: "V2_READONLY_CAPABILITY_FIXTURE", scope: .readonlyFilesystem, expiresAt: Date().addingTimeInterval(60))
        let result = try await traceClient(collector: LockedTraceCollector()).fetchCandidateVerifierAuthority(capability: capability,
            jobId: object["jobId"] as! String, executionRunId: object["executionRunId"] as! String)
        #expect(result.contractSchemaVersion == 2)
        #expect(result.proofObligationBindings == [CandidateVerifierProofObligationBindingV1(obligationId: "candidate-obligation", claimId: "candidate-claim")])
        #expect(result.verificationCriteria.first?.criterionId == "candidate-obligation")
        #expect(TraceURLProtocol.lastRequest?.httpMethod == "GET")
        #expect(TraceURLProtocol.lastRequest?.httpBody == nil)
    }

    @Test
    func candidateVerifierRejectsExpiredCapabilityBeforeRequestAndWrongReadbackCorrelation() async throws {
        let object = Self.candidateVerifierAuthorityObject()
        let sessionId = object["sessionId"] as! String, jobId = object["jobId"] as! String, runId = object["executionRunId"] as! String
        let client = traceClient(collector: LockedTraceCollector())
        TraceURLProtocol.reset(statusCode: 200, payload: try JSONSerialization.data(withJSONObject: object))
        let expired = DesktopReadonlyCapabilityGrant(capabilityId: "capability-fixture", sessionId: sessionId, token: "capability-fixture-token", scope: .readonlyFilesystem, expiresAt: Date().addingTimeInterval(-1))
        do { _ = try await client.fetchCandidateVerifierAuthority(capability: expired, jobId: jobId, executionRunId: runId); Issue.record("Expired capability must reject") }
        catch CloudDeviceClientError.invalidResponse {}
        #expect(TraceURLProtocol.requestCount == 0)
        let capability = DesktopReadonlyCapabilityGrant(capabilityId: "capability-fixture", sessionId: sessionId, token: "capability-fixture-token", scope: .readonlyFilesystem, expiresAt: Date().addingTimeInterval(60))
        for key in ["sessionId", "jobId", "executionRunId"] {
            var wrong = object; wrong[key] = UUID().uuidString.lowercased()
            TraceURLProtocol.reset(statusCode: 200, payload: try JSONSerialization.data(withJSONObject: wrong))
            do { _ = try await client.fetchCandidateVerifierAuthority(capability: capability, jobId: jobId, executionRunId: runId); Issue.record("Wrong Cloud correlation must reject") }
            catch CloudDeviceClientError.invalidResponse {}
            #expect(TraceURLProtocol.requestCount == 1)
        }
    }

    @Test
    func goalRepoBindingSuccessorUsesExistingHumanBoundIdentityAndExactPredecessor() async throws {
        let predecessorBindingId = "99999999-9999-4999-8999-999999999999"
        let successorBindingId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        let workspaceId = "22222222-2222-4222-8222-222222222222"
        let sessionId = "66666666-6666-4666-8666-666666666666"
        let goalId = "33333333-3333-4333-8333-333333333333"
        let goalVersionId = "44444444-4444-4444-8444-444444444444"
        let repositoryId = "77777777-7777-4777-8777-777777777777"
        let actorId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
        let inheritedHead = String(repeating: "a", count: 40)
        let inheritedStatusDigest = String(repeating: "b", count: 64)
        let readback: [String: Any] = [
            "bindingId": successorBindingId,
            "workspaceId": workspaceId,
            "sessionId": sessionId,
            "goalId": goalId,
            "goalVersionId": goalVersionId,
            "goalVersion": 1,
            "legacyActiveGoalRef": "provider-goal-123",
            "repositoryId": repositoryId,
            "canonicalRemoteIdentity": "https://github.com/example/planloop.git",
            "branch": "main",
            "inheritedHead": inheritedHead,
            "inheritedStatusDigest": inheritedStatusDigest,
            "authorityRevision": 6,
            "boundAt": "2026-11-27T00:00:00.000Z",
            "boundByUserId": actorId,
        ]
        TraceURLProtocol.reset(statusCode: 201, payload: try JSONSerialization.data(withJSONObject: readback))
        let client = traceClient(collector: LockedTraceCollector())
        let input = GoalRepoBindingSuccessorRequest(
            predecessorBindingId: predecessorBindingId,
            workspaceId: workspaceId,
            sessionId: sessionId,
            goalId: goalId,
            goalVersionId: goalVersionId,
            expectedAuthorityRevision: 5,
            repositoryId: repositoryId,
            canonicalRemoteIdentity: "https://github.com/example/planloop.git",
            branch: "main",
            inheritedHead: inheritedHead,
            inheritedStatusDigest: inheritedStatusDigest,
        )

        let result = try await client.createGoalRepoBindingSuccessor(accessToken: "human-token", input: input)

        #expect(result.bindingId == successorBindingId)
        #expect(result.authorityRevision == 6)
        let request = try #require(TraceURLProtocol.lastRequest)
        #expect(request.url?.path == "/v1/goal-repo-bindings")
        #expect(request.httpMethod == "POST")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer human-token")
        #expect(request.value(forHTTPHeaderField: "Cache-Control") == "no-store")
        let body = try #require(TraceURLProtocol.lastRequestBody)
        let object = try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
        #expect(Set(object.keys) == Set([
            "predecessorBindingId", "workspaceId", "sessionId", "goalId", "goalVersionId",
            "expectedAuthorityRevision", "repositoryId", "canonicalRemoteIdentity", "branch",
            "inheritedHead", "inheritedStatusDigest",
        ]))
        #expect(object["predecessorBindingId"] as? String == predecessorBindingId)
        #expect(object["expectedAuthorityRevision"] as? Int == 5)
        #expect(object["writer"] == nil)
    }

    @Test
    func goalRepoBindingLocationHistoryProvesOnlyTheExactImmediatePathChange() async throws {
        let organizationId = "11111111-1111-4111-8111-111111111111"
        let workspaceId = "22222222-2222-4222-8222-222222222222"
        let sessionId = "66666666-6666-4666-8666-666666666666"
        let bindingId = "99999999-9999-4999-8999-999999999999"
        let repositoryId = "77777777-7777-4777-8777-777777777777"
        let deviceId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        let membershipId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
        let goalId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
        let goalVersionId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
        let boundByUserId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
        let locationId = "ffffffff-ffff-4fff-8fff-ffffffffffff"
        let currentPathHash = String(repeating: "b", count: 64)
        let previousPathHash = String(repeating: "a", count: 64)
        let currentBinding = CurrentGoalRepoBindingReadback(
            bindingId: bindingId,
            workspaceId: workspaceId,
            sessionId: sessionId,
            goalId: goalId,
            goalVersionId: goalVersionId,
            goalVersion: 1,
            legacyActiveGoalRef: goalId,
            repositoryId: repositoryId,
            canonicalRemoteIdentity: "https://github.com/example/planloop.git",
            branch: "main",
            inheritedHead: String(repeating: "f", count: 40),
            inheritedStatusDigest: String(repeating: "c", count: 64),
            authorityRevision: 1,
            boundAt: "2026-12-13T00:00:00.000Z",
            boundByUserId: boundByUserId,
        )
        let expectation = GoalRepoSessionBindingLocationHistoryExpectation(
            sessionId: sessionId,
            workspaceId: workspaceId,
            organizationId: organizationId,
            deviceId: deviceId,
            membershipId: membershipId,
            repositoryId: repositoryId,
            sessionAuthorityRevision: 2,
            currentBinding: currentBinding,
            deviceRepositoryLocationId: locationId,
            locationRevision: 2,
            canonicalRepoPathHash: currentPathHash,
        )
        let readback: [String: Any] = [
            "authority": "NOT_PROVEN",
            "source": "cloud_control_plane",
            "scope": "STORED_CURRENT_BINDING_PROJECTION",
            "executionAuthority": false,
            "bindingAuthority": "NOT_EVALUATED",
            "reason": "STALE_AUTHORITY_REVISION",
            "organizationId": organizationId,
            "workspaceId": workspaceId,
            "session": [
                "sessionId": sessionId,
                "status": "ACTIVE",
                "authorityRevision": 2,
                "activeGoalRef": goalId,
            ],
            "binding": [
                "bindingId": bindingId,
                "workspaceId": workspaceId,
                "sessionId": sessionId,
                "goalId": goalId,
                "goalVersionId": goalVersionId,
                "goalVersion": 1,
                "legacyActiveGoalRef": goalId,
                "repositoryId": repositoryId,
                "authorityRevision": 1,
            ],
            "diagnostics": [
                "sessionBinding": [
                    "bindingPresent": true,
                    "bindingIdMatches": true,
                    "bindingOrganizationIdMatches": true,
                    "bindingWorkspaceIdMatches": true,
                    "sessionIdMatches": true,
                    "repositoryIdMatches": true,
                    "activeGoalRefMatches": true,
                    "authorityRevisionMatches": false,
                ],
                "goalVersion": [
                    "present": true,
                    "goalIdMatches": true,
                    "versionMatches": true,
                    "contractDigestMatches": true,
                ],
                "locationHistory": [
                    "currentRevision": 2,
                    "previousRevision": 1,
                    "changedSincePrevious": true,
                    "historyAvailable": true,
                ],
            ],
        ]
        TraceURLProtocol.reset(statusCode: 200, payload: try JSONSerialization.data(withJSONObject: ["readback": readback]))
        let client = traceClient(collector: LockedTraceCollector())
        func expectProjectionFailure(_ response: [String: Any], reason: String) async throws {
            TraceURLProtocol.reset(statusCode: 200, payload: try JSONSerialization.data(withJSONObject: response))
            do {
                _ = try await client.fetchGoalRepoBindingLocationHistory(
                    accessToken: "owner-token",
                    expectation: expectation,
                )
                Issue.record("Expected Goal/Repo readback projection rejection: \(reason)")
            } catch CloudDeviceClientError.goalRepoBindingReadbackProjectionRejected(let actualReason) {
                #expect(actualReason == reason)
            }
        }

        let history = try await client.fetchGoalRepoBindingLocationHistory(
            accessToken: "owner-token",
            expectation: expectation,
        )

        #expect(history.provesImmediatePathChange(at: 2))
        #expect(!history.provesImmediatePathChange(at: 3))

        var mismatchedSessionFlagsReadback = readback
        var mismatchedSessionFlags = mismatchedSessionFlagsReadback["diagnostics"] as! [String: Any]
        var sessionBindingFlags = mismatchedSessionFlags["sessionBinding"] as! [String: Any]
        sessionBindingFlags["repositoryIdMatches"] = false
        mismatchedSessionFlags["sessionBinding"] = sessionBindingFlags
        mismatchedSessionFlagsReadback["diagnostics"] = mismatchedSessionFlags
        try await expectProjectionFailure(
            ["readback": mismatchedSessionFlagsReadback],
            reason: "stale-binding-diagnostics-identity-mismatch",
        )

        var mismatchedBindingPointerReadback = readback
        var mismatchedBindingPointerDiagnostics = mismatchedBindingPointerReadback["diagnostics"] as! [String: Any]
        var mismatchedBindingPointerFlags = mismatchedBindingPointerDiagnostics["sessionBinding"] as! [String: Any]
        mismatchedBindingPointerFlags["bindingWorkspaceIdMatches"] = false
        mismatchedBindingPointerDiagnostics["sessionBinding"] = mismatchedBindingPointerFlags
        mismatchedBindingPointerReadback["diagnostics"] = mismatchedBindingPointerDiagnostics
        try await expectProjectionFailure(
            ["readback": mismatchedBindingPointerReadback],
            reason: "stale-binding-diagnostics-identity-mismatch",
        )

        var mismatchedBindingOrganizationPointerReadback = readback
        var mismatchedBindingOrganizationPointerDiagnostics = mismatchedBindingOrganizationPointerReadback["diagnostics"] as! [String: Any]
        var mismatchedBindingOrganizationPointerFlags = mismatchedBindingOrganizationPointerDiagnostics["sessionBinding"] as! [String: Any]
        mismatchedBindingOrganizationPointerFlags["bindingOrganizationIdMatches"] = false
        mismatchedBindingOrganizationPointerDiagnostics["sessionBinding"] = mismatchedBindingOrganizationPointerFlags
        mismatchedBindingOrganizationPointerReadback["diagnostics"] = mismatchedBindingOrganizationPointerDiagnostics
        try await expectProjectionFailure(
            ["readback": mismatchedBindingOrganizationPointerReadback],
            reason: "stale-binding-diagnostics-identity-mismatch",
        )

        var mismatchedGoalVersionFlagsReadback = readback
        var mismatchedGoalVersionFlags = mismatchedGoalVersionFlagsReadback["diagnostics"] as! [String: Any]
        var goalVersionFlags = mismatchedGoalVersionFlags["goalVersion"] as! [String: Any]
        goalVersionFlags["contractDigestMatches"] = false
        mismatchedGoalVersionFlags["goalVersion"] = goalVersionFlags
        mismatchedGoalVersionFlagsReadback["diagnostics"] = mismatchedGoalVersionFlags
        try await expectProjectionFailure(
            ["readback": mismatchedGoalVersionFlagsReadback],
            reason: "stale-binding-diagnostics-identity-mismatch",
        )

        var wrongRevisionClassificationReadback = readback
        var wrongRevisionClassification = wrongRevisionClassificationReadback["diagnostics"] as! [String: Any]
        var wrongRevisionSessionBinding = wrongRevisionClassification["sessionBinding"] as! [String: Any]
        wrongRevisionSessionBinding["authorityRevisionMatches"] = true
        wrongRevisionClassification["sessionBinding"] = wrongRevisionSessionBinding
        wrongRevisionClassificationReadback["diagnostics"] = wrongRevisionClassification
        try await expectProjectionFailure(
            ["readback": wrongRevisionClassificationReadback],
            reason: "stale-binding-diagnostics-identity-mismatch",
        )

        var contradictoryAuthorityReadback = readback
        contradictoryAuthorityReadback["authority"] = "CLOUD_AUTHORITATIVE"
        try await expectProjectionFailure(
            ["readback": contradictoryAuthorityReadback],
            reason: "cloud-authority-not-eligible",
        )

        let request = try #require(TraceURLProtocol.lastRequest)
        #expect(request.httpMethod == "GET")
        #expect(request.url?.path == "/v1/admin/sessions/\(sessionId)/goal-authority-readback")
        let queryItems = URLComponents(url: try #require(request.url), resolvingAgainstBaseURL: false)?.queryItems
        #expect(queryItems?.first(where: { $0.name == "workspaceId" })?.value == workspaceId)
        #expect(queryItems?.first(where: { $0.name == "diagnostics" })?.value == "1")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer owner-token")
        #expect(request.value(forHTTPHeaderField: "Cache-Control") == "no-store")

        // The deployed A2 admin endpoint returns detailed revision rows and a
        // bounded change classification under readback.staleBindingDiagnostics.
        // The client reduces those rows to revision and boolean evidence only.
        var a2Readback = readback
        a2Readback.removeValue(forKey: "diagnostics")
        a2Readback["reason"] = "REPOSITORY_BINDING_MISMATCH"
        a2Readback["staleBindingDiagnostics"] = [
            "authority": "NOT_PROVEN",
            "source": "cloud_control_plane",
            "scope": "STALE_BINDING_DIAGNOSTICS",
            "executionAuthority": false,
            "session": [
                "id": sessionId,
                "deviceId": deviceId,
                "membershipId": membershipId,
                "repositoryId": repositoryId,
                "status": "ACTIVE",
                "authorityRevision": 2,
                "currentGoalRepoBindingId": bindingId,
                "currentGoalRepoBindingOrganizationId": organizationId,
                "currentGoalRepoBindingWorkspaceId": workspaceId,
                "activeGoalRef": goalId,
            ],
            "currentBinding": [
                "id": bindingId,
                "goalId": goalId,
                "goalVersionId": goalVersionId,
                "goalVersion": 1,
                "authorityRevision": 1,
                "boundAt": "2026-12-13T00:00:00.000Z",
                "inheritedHead": String(repeating: "f", count: 40),
                "inheritedStatusDigest": String(repeating: "c", count: 64),
            ],
            "device": [
                "id": deviceId,
                "status": "ACTIVE",
                "lastHeartbeatAt": "2026-12-16T00:00:00.000Z",
                "desktopLeaseExpiresAt": "2026-12-16T00:15:00.000Z",
            ],
            "bindingHistory": [[
                "id": "88888888-8888-4888-8888-888888888888",
                "goalId": goalId,
                "goalVersionId": goalVersionId,
                "goalVersion": 1,
                "authorityRevision": 3,
                "boundAt": "2026-12-12T00:00:00.000Z",
                "inheritedHead": String(repeating: "e", count: 40),
                "inheritedStatusDigest": String(repeating: "d", count: 64),
            ]],
            "location": ["id": locationId, "locationRevision": 2, "canonicalRepoPathHash": currentPathHash],
            "locationHistory": [
                ["locationRevision": 2, "canonicalRepoPathHash": currentPathHash],
                ["locationRevision": 1, "canonicalRepoPathHash": previousPathHash],
            ],
            "locationCurrentMatchesHistory": true,
            "adjacentLocationChange": "DIFFERENT_PATH",
            "audit": [[
                "id": "12121212-1212-4212-8212-121212121212",
                "resourceType": "GOAL_REPO_BINDING",
                "resourceId": bindingId,
                "action": "GOAL_REPO_BINDING_SUCCESSOR_CREATED",
                "createdAt": "2026-12-13T00:00:00.000Z",
                "revisions": ["authorityRevisionBefore": 4, "authorityRevisionAfter": 5, "locationRevision": 2],
            ]],
            "jobs": [[
                "id": "13131313-1313-4313-8313-131313131313",
                "intentId": "intent-2",
                "goalId": goalId,
                "goalVersionId": goalVersionId,
                "repositoryBindingId": bindingId,
                "executionRunId": "14141414-1414-4414-8414-141414141414",
                "status": "RUNNING",
                "writerLeaseId": "15151515-1515-4515-8515-151515151515",
                "createdAt": "2026-12-13T00:00:00.000Z",
                "startedAt": "2026-12-13T00:01:00.000Z",
                "terminalAt": NSNull(),
            ]],
            "writerCustody": [[
                "repositoryBindingId": bindingId,
                "authorityScope": "CUSTODY_LEDGER_ONLY",
                "resolutionStatus": "ACTIVE",
                "writerAuthority": "ACTIVE",
                "reason": NSNull(),
                "leaseId": "15151515-1515-4515-8515-151515151515",
                "expiresAt": "2026-12-13T00:15:00.000Z",
                "currentEpoch": 4,
            ]],
            "coverage": [
                "bindingHistoryTruncated": false,
                "locationHistoryTruncated": false,
                "auditTruncated": false,
                "jobsTruncated": false,
                "writerScope": "RETURNED_SESSION_REPOSITORY_BINDINGS_ONLY",
                "causeAndRepairEligibility": "NOT_EVALUATED",
            ],
        ]
        TraceURLProtocol.reset(statusCode: 200, payload: try JSONSerialization.data(withJSONObject: [
            "readback": a2Readback,
        ]))
        let a2History = try await client.fetchGoalRepoBindingLocationHistory(
            accessToken: "owner-token",
            expectation: expectation,
        )
        #expect(a2History.provesImmediatePathChange(at: 2))
        #expect(!String(describing: a2History).contains(currentPathHash))

        TraceURLProtocol.reset(statusCode: 200, payload: try JSONSerialization.data(withJSONObject: ["readback": a2Readback]))
        let detailedReadback = try await client.fetchWorkspaceAdminGoalAuthorityReadback(
            accessToken: "owner-token",
            sessionId: sessionId,
            workspaceId: workspaceId,
        )
        let productionDiagnostics = try #require(detailedReadback.readback.staleBindingDiagnostics)
        #expect(productionDiagnostics.bindingHistory?.first?.authorityRevision == 3)
        #expect(productionDiagnostics.audit?.first?.revisions?.authorityRevisionAfter == 5)
        #expect(productionDiagnostics.jobs?.first?.status == "RUNNING")
        #expect(productionDiagnostics.writerCustody?.first?.currentEpoch == 4)
        #expect(productionDiagnostics.coverage?.causeAndRepairEligibility == "NOT_EVALUATED")

        var inconsistentAuthorityReadback = a2Readback
        inconsistentAuthorityReadback["authority"] = "CLOUD_AUTHORITATIVE"
        try await expectProjectionFailure(
            ["readback": inconsistentAuthorityReadback],
            reason: "stale-binding-diagnostics-scope-mismatch",
        )

        // The active local Cloud route also returns an envelope-level summary alias.
        let staleBindingDiagnostics = try #require(readback["diagnostics"] as? [String: Any])
        TraceURLProtocol.reset(statusCode: 200, payload: try JSONSerialization.data(withJSONObject: [
            "readback": readback,
            "staleBindingDiagnostics": staleBindingDiagnostics,
        ]))
        let localAliasHistory = try await client.fetchGoalRepoBindingLocationHistory(
            accessToken: "owner-token",
            expectation: expectation,
        )
        #expect(localAliasHistory.provesImmediatePathChange(at: 2))

        var a2SamePathReadback = a2Readback
        var a2SamePathDiagnostics = a2SamePathReadback["staleBindingDiagnostics"] as! [String: Any]
        a2SamePathDiagnostics["locationHistory"] = [
            ["locationRevision": 2, "canonicalRepoPathHash": currentPathHash],
            ["locationRevision": 1, "canonicalRepoPathHash": currentPathHash],
        ]
        a2SamePathDiagnostics["adjacentLocationChange"] = "SAME_PATH"
        a2SamePathReadback["staleBindingDiagnostics"] = a2SamePathDiagnostics
        TraceURLProtocol.reset(statusCode: 200, payload: try JSONSerialization.data(withJSONObject: ["readback": a2SamePathReadback]))
        let a2SamePath = try await client.fetchGoalRepoBindingLocationHistory(
            accessToken: "owner-token",
            expectation: expectation,
        )
        #expect(!a2SamePath.provesImmediatePathChange(at: 2))

        var wrongGoalVersionReadback = a2Readback
        var wrongGoalVersionDiagnostics = wrongGoalVersionReadback["staleBindingDiagnostics"] as! [String: Any]
        var wrongGoalVersionBinding = wrongGoalVersionDiagnostics["currentBinding"] as! [String: Any]
        wrongGoalVersionBinding["goalVersionId"] = "12121212-1212-4212-8212-121212121212"
        wrongGoalVersionDiagnostics["currentBinding"] = wrongGoalVersionBinding
        wrongGoalVersionReadback["staleBindingDiagnostics"] = wrongGoalVersionDiagnostics
        try await expectProjectionFailure(["readback": wrongGoalVersionReadback], reason: "stale-binding-diagnostics-identity-mismatch")

        var wrongLocationRevisionReadback = a2Readback
        var wrongLocationRevisionDiagnostics = wrongLocationRevisionReadback["staleBindingDiagnostics"] as! [String: Any]
        var wrongLocation = wrongLocationRevisionDiagnostics["location"] as! [String: Any]
        wrongLocation["locationRevision"] = 3
        wrongLocationRevisionDiagnostics["location"] = wrongLocation
        wrongLocationRevisionReadback["staleBindingDiagnostics"] = wrongLocationRevisionDiagnostics
        try await expectProjectionFailure(["readback": wrongLocationRevisionReadback], reason: "stale-binding-current-location-mismatch")

        var unknownClassificationReadback = a2Readback
        var unknownClassificationDiagnostics = unknownClassificationReadback["staleBindingDiagnostics"] as! [String: Any]
        unknownClassificationDiagnostics["adjacentLocationChange"] = "UNKNOWN"
        unknownClassificationReadback["staleBindingDiagnostics"] = unknownClassificationDiagnostics
        try await expectProjectionFailure(["readback": unknownClassificationReadback], reason: "location-history-classification-mismatch")

        var outerIdentityConflictReadback = a2Readback
        var outerConflictBinding = outerIdentityConflictReadback["binding"] as! [String: Any]
        outerConflictBinding["sessionId"] = sessionId
        outerConflictBinding["workspaceId"] = workspaceId
        outerIdentityConflictReadback["binding"] = outerConflictBinding
        outerIdentityConflictReadback["session"] = ["sessionId": "12121212-1212-4212-8212-121212121212"]
        try await expectProjectionFailure(["readback": outerIdentityConflictReadback], reason: "response-session-mismatch")

        let conflictingSummaryAlias: [String: Any] = [
            "locationHistory": [
                "currentRevision": 2,
                "previousRevision": 1,
                "changedSincePrevious": false,
                "historyAvailable": true,
            ],
        ]
        try await expectProjectionFailure([
            "readback": a2Readback,
            "staleBindingDiagnostics": conflictingSummaryAlias,
        ], reason: "location-history-diagnostics-alias-conflict")

        var wrongDeviceReadback = a2Readback
        var wrongDeviceDiagnostics = wrongDeviceReadback["staleBindingDiagnostics"] as! [String: Any]
        var wrongDeviceSession = wrongDeviceDiagnostics["session"] as! [String: Any]
        wrongDeviceSession["deviceId"] = "12121212-1212-4212-8212-121212121212"
        wrongDeviceDiagnostics["session"] = wrongDeviceSession
        wrongDeviceReadback["staleBindingDiagnostics"] = wrongDeviceDiagnostics
        TraceURLProtocol.reset(statusCode: 200, payload: try JSONSerialization.data(withJSONObject: ["readback": wrongDeviceReadback]))
        do {
            _ = try await client.fetchGoalRepoBindingLocationHistory(
                accessToken: "owner-token",
                expectation: expectation,
            )
            Issue.record("A2 location history from a different Device must not be successor-eligible.")
        } catch CloudDeviceClientError.goalRepoBindingReadbackProjectionRejected(let reason) {
            #expect(reason == "stale-binding-diagnostics-identity-mismatch")
        }

        var wrongGoalNumberReadback = a2Readback
        var wrongGoalNumberDiagnostics = wrongGoalNumberReadback["staleBindingDiagnostics"] as! [String: Any]
        var wrongGoalNumberBinding = wrongGoalNumberDiagnostics["currentBinding"] as! [String: Any]
        wrongGoalNumberBinding["goalVersion"] = 2
        wrongGoalNumberDiagnostics["currentBinding"] = wrongGoalNumberBinding
        wrongGoalNumberReadback["staleBindingDiagnostics"] = wrongGoalNumberDiagnostics
        try await expectProjectionFailure(
            ["readback": wrongGoalNumberReadback],
            reason: "stale-binding-diagnostics-identity-mismatch",
        )

        var duplicateRevisionReadback = a2Readback
        var duplicateRevisionDiagnostics = duplicateRevisionReadback["staleBindingDiagnostics"] as! [String: Any]
        duplicateRevisionDiagnostics["locationHistory"] = [
            ["locationRevision": 2, "canonicalRepoPathHash": currentPathHash],
            ["locationRevision": 2, "canonicalRepoPathHash": currentPathHash],
            ["locationRevision": 1, "canonicalRepoPathHash": previousPathHash],
        ]
        duplicateRevisionReadback["staleBindingDiagnostics"] = duplicateRevisionDiagnostics
        TraceURLProtocol.reset(statusCode: 200, payload: try JSONSerialization.data(withJSONObject: ["readback": duplicateRevisionReadback]))
        do {
            _ = try await client.fetchGoalRepoBindingLocationHistory(
                accessToken: "owner-token",
                expectation: expectation,
            )
            Issue.record("Duplicate A2 location revisions must be rejected.")
        } catch CloudDeviceClientError.goalRepoBindingReadbackProjectionRejected(let reason) {
            #expect(reason == "duplicate-location-history-revision")
        }

        let conflictingSummary: [String: Any] = [
            "currentRevision": 3,
            "previousRevision": 2,
            "changedSincePrevious": true,
            "historyAvailable": true,
        ]
        try await expectProjectionFailure(
            [
                "readback": readback,
                "staleBindingDiagnostics": ["locationHistory": conflictingSummary],
            ],
            reason: "location-history-diagnostics-alias-conflict",
        )

        var samePathReadback = readback
        var samePathDiagnostics = samePathReadback["diagnostics"] as! [String: Any]
        samePathDiagnostics["locationHistory"] = [
            "currentRevision": 2,
            "previousRevision": 1,
            "changedSincePrevious": false,
            "historyAvailable": true,
        ]
        samePathReadback["diagnostics"] = samePathDiagnostics
        TraceURLProtocol.reset(statusCode: 200, payload: try JSONSerialization.data(withJSONObject: ["readback": samePathReadback]))
        let samePath = try await client.fetchGoalRepoBindingLocationHistory(
            accessToken: "owner-token",
            expectation: expectation,
        )
        #expect(!samePath.provesImmediatePathChange(at: 2))

        var repositoryMismatchReadback = readback
        repositoryMismatchReadback["reason"] = "REPOSITORY_BINDING_MISMATCH"
        let historyProjection = try #require((readback["diagnostics"] as? [String: Any])?["locationHistory"] as? [String: Any])
        TraceURLProtocol.reset(statusCode: 200, payload: try JSONSerialization.data(withJSONObject: [
            "readback": repositoryMismatchReadback,
            "staleBindingDiagnostics": ["locationHistory": historyProjection],
        ]))
        do {
            _ = try await client.fetchGoalRepoBindingLocationHistory(
                accessToken: "owner-token",
                expectation: expectation,
            )
            Issue.record("A repository binding mismatch must not become successor-eligible history evidence.")
        } catch CloudDeviceClientError.goalRepoBindingReadbackProjectionRejected(let reason) {
            #expect(reason == "cloud-repository-binding-mismatch")
        }
    }

    private static func candidateVerifierAuthorityObject() -> [String: Any] {
        ["schemaVersion": 1, "organizationId": "11111111-1111-4111-8111-111111111111", "workspaceId": "22222222-2222-4222-8222-222222222222",
         "sessionId": "66666666-6666-4666-8666-666666666666", "membershipId": "88888888-8888-4888-8888-888888888888", "deviceId": "99999999-9999-4999-8999-999999999999",
         "goalId": "33333333-3333-4333-8333-333333333333", "goalVersionId": "44444444-4444-4444-8444-444444444444", "repositoryId": "77777777-7777-4777-8777-777777777777", "repositoryBindingId": "55555555-5555-4555-8555-555555555555", "authorityRevision": 4,
         "canonicalRemoteIdentity": "https://github.com/example/planloop.git", "branch": "main", "baselineCommit": String(repeating: "f", count: 40),
         "jobId": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "executionRunId": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "writerLeaseId": "fixture-lease", "writerEpoch": 2, "writerFencingToken": 3,
         "allowedRelativePaths": ["Tests/FeatureTests.swift"],
         "terminalProofDigest": String(repeating: "a", count: 64), "changedPathsDigest": String(repeating: "b", count: 64), "candidateContentDigest": String(repeating: "c", count: 64), "contractDigest": String(repeating: "d", count: 64), "contractSchemaVersion": 1, "verificationCriteria": []]
    }

    @Test
    func noChangeClosureSignsAndPostsExactPurposeBoundObservation() async throws {
        let accessToken = "NO_CHANGE_ACCESS_TOKEN_CANARY"
        let facts = try Self.noChangeFactsFixture()
        let eventId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
        let digest = String(repeating: "d", count: 64)
        let closure = [
            "contractVersion": 1,
            "messageType": "writer.lease.custody.readback",
            "repositoryBindingId": facts.repositoryBindingId,
            "resolutionStatus": "FENCED",
            "lease": [
                "contractVersion": 1,
                "messageType": "writer.lease",
                "leaseId": facts.writerLeaseId,
                "ownerId": facts.deviceId,
                "repositoryBindingId": facts.repositoryBindingId,
                "executionRunId": facts.executionRunId,
                "scopeDigest": String(repeating: "e", count: 64),
                "expectedHead": facts.expectedHead,
                "allowedRelativePaths": ["apps/cloud/src"],
                "issuedAt": "2026-11-04T00:00:00.000Z",
                "expiresAt": "2026-11-04T01:00:00.000Z",
                "renewBy": "2026-11-04T00:50:00.000Z",
                "epoch": facts.writerEpoch,
                "fencingToken": facts.writerFencingToken,
            ] as [String: Any],
            "writerAuthority": "RELEASED",
            "authorityScope": "CUSTODY_LEDGER_ONLY",
            "reason": "NO_CHANGE_CLOSED",
            "currentEpoch": facts.writerEpoch + 1,
            "currentFencingToken": facts.writerFencingToken + 1,
            "renewalAfterRenewByObserved": false,
            "predecessor": ["completion": "NOT_CLAIMED", "pmPass": "NOT_CLAIMED", "disposition": "INTERRUPTED_ORPHANED"],
            "nextGoalAdmission": "ALLOWED_AFTER_FRESH_BASELINE",
            "recovery": NSNull(),
            "noChangeClosure": [
                "eventId": eventId,
                "closureDigest": digest,
                "requestId": facts.requestId,
                "requestDigest": String(repeating: "1", count: 64),
                "terminalAuditEventId": "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
                "terminalEventDigest": String(repeating: "2", count: 64),
                "terminalProofDigest": facts.terminalProofDigest,
                "observationDigest": String(repeating: "3", count: 64),
                "occurredAt": "2026-11-04T00:00:01.000Z",
            ] as [String: Any],
        ] as [String: Any]
        let custody: [String: Any] = [
            "mode": "NO_SOURCE_CHANGE",
            "goalId": facts.goalId,
            "repositoryBindingId": facts.repositoryBindingId,
            "revision": 1,
            "currentRevision": 1,
            "identityDigest": String(repeating: "4", count: 64),
            "writerLeaseAuditEventId": eventId,
            "evaluation": [
                "mode": "NO_SOURCE_CHANGE",
                "schemaVersion": 2,
                "closureEventId": eventId,
                "closureDigest": digest,
                "terminalAuditEventId": "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
                "terminalEventDigest": String(repeating: "2", count: 64),
                "terminalProofDigest": facts.terminalProofDigest,
                "observationDigest": String(repeating: "3", count: 64),
                "requestId": facts.requestId,
                "requestDigest": String(repeating: "1", count: 64),
                "writerLeaseId": facts.writerLeaseId,
                "writerEpoch": facts.writerEpoch,
                "writerFencingToken": facts.writerFencingToken,
                "writerLeaseDigest": facts.writerLeaseDigest,
                "jobId": facts.engineeringExecutionJobId,
                "executionRunId": facts.executionRunId,
                "repositoryId": facts.repositoryId,
                "goalVersionId": facts.goalVersionId,
                "baselineHead": facts.expectedHead,
            ],
        ]
        TraceURLProtocol.reset(statusCodes: [500, 201], payload: try JSONSerialization.data(withJSONObject: ["closure": closure, "custody": custody]))
        let signer = NoChangeRecordingDeviceIdentity()
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [TraceURLProtocol.self]
        let client = CloudDeviceClient(baseURL: URL(string: "https://cloud.example")!, session: URLSession(configuration: configuration), identity: signer)

        let result = try await client.closeNoChangeWriterLease(accessToken: accessToken, facts: facts)

        #expect(result.reason == .noChangeClosed)
        #expect(result.noChangeClosure?.eventId == eventId)
        #expect(signer.signedBytes == [ProviderContractV11.writerLeaseNoChangeObservationV1Bytes(facts: facts)])
        #expect(TraceURLProtocol.requestCount == 2)
        #expect(TraceURLProtocol.requestBodies.count == 2)
        #expect(TraceURLProtocol.requestBodies[0] == TraceURLProtocol.requestBodies[1])
        let request = try #require(TraceURLProtocol.lastRequest)
        #expect(request.httpMethod == "POST")
        #expect(request.url?.path == "/v1/goals/\(facts.goalId)/writer-lease/no-change-closures")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer \(accessToken)")
        #expect(request.value(forHTTPHeaderField: "Cache-Control") == "no-store")
        #expect(request.url?.absoluteString.contains(accessToken) == false)
        let bodyData = try #require(TraceURLProtocol.lastRequestBody)
        let body = try #require(JSONSerialization.jsonObject(with: bodyData) as? [String: Any])
        #expect(Set(body.keys) == Set(["requestVersion", "purpose", "facts", "signature"]))
        #expect(body["requestVersion"] as? Int == 1)
        #expect(body["purpose"] as? String == "WRITER_LEASE_NO_CHANGE_OBSERVATION")
        #expect(body["signature"] as? String == String(repeating: "A", count: 86))
        let signedFacts = try #require(body["facts"] as? [String: Any])
        #expect(signedFacts["requestId"] as? String == facts.requestId)
        #expect(signedFacts["nonce"] as? String == facts.nonce)
        #expect(signedFacts["engineeringExecutionJobId"] as? String == facts.engineeringExecutionJobId)
        #expect(String(decoding: bodyData, as: UTF8.self).contains("candidateContentDigest") == false)
        #expect(String(decoding: bodyData, as: UTF8.self).contains(accessToken) == false)
    }

    @Test
    func terminalJobResultPersistsTheExactManagedWorkspaceObservation() async throws {
        let jobId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        let runId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
        let workspaceId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
        let deviceId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
        let bindingId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
        let observation = DesktopExecutionOwnerProtocolV2.WorkspaceObservation(
            branchRef: "main",
            worktreeStatusDigest: String(repeating: "a", count: 64),
            worktreeState: "CLEAN",
            indexState: "EMPTY",
            currentHead: String(repeating: "b", count: 40),
            workspaceIdentity: DesktopExecutionOwnerProtocolV2.WorkspaceIdentity(
                pathDigest: String(repeating: "c", count: 64),
                device: "17",
                inode: "30419",
            ),
        )
        TraceURLProtocol.reset(statusCode: 200, payload: try JSONSerialization.data(withJSONObject: [
            "jobId": jobId,
            "executionRunId": runId,
            "status": "COMPLETED",
            "terminalAt": "2026-11-04T00:00:00.000Z",
        ]))
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [TraceURLProtocol.self]
        let client = CloudDeviceClient(baseURL: URL(string: "https://cloud.example")!, session: URLSession(configuration: configuration), identity: NoChangeRecordingDeviceIdentity())

        _ = try await client.persistEngineeringExecutionJobResult(
            accessToken: "terminal-workspace-e2e-token",
            jobId: jobId,
            workspaceId: workspaceId,
            deviceId: deviceId,
            repositoryBindingId: bindingId,
            executionRunId: runId,
            writerLeaseId: "writer-lease-terminal-workspace",
            status: "COMPLETED",
            finalHead: String(repeating: "b", count: 40),
            changedPathsDigest: ProviderContractV11.payloadDigest(canonicalJSON: "{\"changedPaths\":[]}"),
            terminalProofDigest: String(repeating: "e", count: 64),
            candidateContentDigest: nil,
            testSummary: nil,
            buildSummary: nil,
            failureReason: nil,
            workspaceObservation: observation,
        )

        let request = try #require(TraceURLProtocol.lastRequest)
        #expect(request.url?.path == "/v1/engineering-execution-jobs/\(jobId)/result")
        let bodyData = try #require(TraceURLProtocol.lastRequestBody)
        let body = try #require(JSONSerialization.jsonObject(with: bodyData) as? [String: Any])
        #expect((body["changedPaths"] as? [String]) == [])
        let persistedObservation = try #require(body["workspaceObservation"] as? [String: Any])
        #expect(persistedObservation["branchRef"] as? String == "main")
        #expect(persistedObservation["currentHead"] as? String == String(repeating: "b", count: 40))
        #expect(persistedObservation["worktreeState"] as? String == "CLEAN")
        #expect(persistedObservation["indexState"] as? String == "EMPTY")
        let identity = try #require(persistedObservation["workspaceIdentity"] as? [String: Any])
        #expect(identity["pathDigest"] as? String == String(repeating: "c", count: 64))
        #expect(identity["device"] as? String == "17")
        #expect(identity["inode"] as? String == "30419")
    }

    @Test(.enabled(if: ProcessInfo.processInfo.environment["PLANLOOP_DESKTOP_E2E_FIXTURE"] != nil, "Requires the isolated Cloud/PostgreSQL E2E fixture"))
    func desktopProducerAndClientCloseLeaseThroughLiveCloudRoute() async throws {
        let environment = ProcessInfo.processInfo.environment
        let fixturePath = try #require(environment["PLANLOOP_DESKTOP_E2E_FIXTURE"])
        let repositoryPath = try #require(environment["PLANLOOP_DESKTOP_E2E_REPOSITORY"])
        let baseURL = try #require(environment["PLANLOOP_DESKTOP_E2E_BASE_URL"])
        let fixture = try JSONDecoder().decode(
            DesktopNoChangeE2EFixture.self,
            from: Data(contentsOf: URL(fileURLWithPath: fixturePath)),
        )
        let rootURL = URL(fileURLWithPath: repositoryPath).standardizedFileURL.resolvingSymlinksInPath()
        let head = try Self.gitOutput(["rev-parse", "HEAD"], root: rootURL).lowercased()
        let branch = try Self.gitOutput(["symbolic-ref", "--short", "HEAD"], root: rootURL)
        #expect(head == fixture.facts.expectedHead)
        #expect(branch == fixture.facts.branch)

        let attributes = try FileManager.default.attributesOfItem(atPath: rootURL.path)
        let device = try #require((attributes[.systemNumber] as? NSNumber)?.stringValue)
        let inode = try #require((attributes[.systemFileNumber] as? NSNumber)?.stringValue)
        let root = RepoRoot(
            alias: "planloop",
            path: rootURL.path,
            observedHead: head,
            observedStatusDigest: String(repeating: "0", count: 64),
            filesystemDeviceId: device,
            filesystemInode: inode,
        )
        let sourceStatus = try WriterLeaseNoChangeObservationV1Producer.sourceStatus(root: root)
        let statusDigest = try WriterLeaseNoChangeObservationV1Producer.statusDigest(sourceStatus)
        let registeredPathDigest = SHA256.hash(data: Data(rootURL.path.utf8)).map { String(format: "%02x", Int($0)) }.joined()
        #expect(registeredPathDigest == fixture.facts.worktreeIdentity.pathDigest)
        #expect(fixture.terminalWorkspaceObservation.workspaceIdentity?.pathDigest != registeredPathDigest)
        #expect(try WriterLeaseNoChangeObservationV1Producer.terminalWorkspaceObservationDigest(fixture.terminalWorkspaceObservation)
            == fixture.facts.terminalWorkspaceObservationDigest)

        let facts = WriterLeaseNoChangeObservationFactsV1(
            organizationId: fixture.facts.organizationId,
            workspaceId: fixture.facts.workspaceId,
            sessionId: fixture.facts.sessionId,
            deviceId: fixture.facts.deviceId,
            intentId: fixture.facts.intentId,
            repositoryId: fixture.facts.repositoryId,
            goalId: fixture.facts.goalId,
            goalVersionId: fixture.facts.goalVersionId,
            repositoryBindingId: fixture.facts.repositoryBindingId,
            branch: branch,
            head: head,
            statusDigest: statusDigest,
            worktreeIdentity: WriterLeaseNoChangeWorktreeIdentityV1(
                pathDigest: registeredPathDigest,
                device: device,
                inode: inode,
                locationRevision: fixture.facts.worktreeIdentity.locationRevision,
            ),
            requestId: fixture.facts.requestId,
            nonce: fixture.facts.nonce,
            issuedAt: fixture.facts.issuedAt,
            engineeringExecutionJobId: fixture.facts.engineeringExecutionJobId,
            executionRunId: fixture.facts.executionRunId,
            writerLeaseId: fixture.facts.writerLeaseId,
            writerEpoch: fixture.facts.writerEpoch,
            writerFencingToken: fixture.facts.writerFencingToken,
            writerLeaseDigest: fixture.facts.writerLeaseDigest,
            expectedHead: fixture.facts.expectedHead,
            terminalProofDigest: fixture.facts.terminalProofDigest,
            terminalStatus: fixture.facts.terminalStatus,
            terminalChangedPathsDigest: fixture.facts.terminalChangedPathsDigest,
            terminalWorkspaceObservationDigest: fixture.facts.terminalWorkspaceObservationDigest,
            sourceStatus: sourceStatus,
        )
        let seed = try #require(Data(base64Encoded: fixture.devicePrivateKeySeed))
        let signer = DesktopNoChangeE2EDeviceSigner(key: try Curve25519.Signing.PrivateKey(rawRepresentation: seed))
        let client = CloudDeviceClient(baseURL: try #require(URL(string: baseURL)), identity: signer)

        let recordedTerminal = try await client.recordWriterLeaseTerminal(
            accessToken: fixture.accessToken,
            workspaceId: facts.workspaceId,
            repositoryBindingId: facts.repositoryBindingId,
            leaseId: facts.writerLeaseId,
            expectedEpoch: facts.writerEpoch,
            expectedFencingToken: facts.writerFencingToken,
            expectedLeaseDigest: facts.writerLeaseDigest,
            terminalProofDigest: facts.terminalProofDigest,
            candidateContentDigest: nil,
            canonicalHead: facts.expectedHead,
            changedPathsDigest: facts.terminalChangedPathsDigest,
            executionStatus: "completed",
            testSummary: nil,
            buildSummary: nil,
        )
        #expect(recordedTerminal.resolutionStatus == .active)
        #expect(recordedTerminal.writerAuthority == .active)

        func persistTerminalResult() async throws -> EngineeringExecutionJobResultReadback {
            try await client.persistEngineeringExecutionJobResult(
                accessToken: fixture.accessToken,
                jobId: facts.engineeringExecutionJobId,
                workspaceId: facts.workspaceId,
                deviceId: facts.deviceId,
                repositoryBindingId: facts.repositoryBindingId,
                executionRunId: facts.executionRunId,
                writerLeaseId: facts.writerLeaseId,
                status: "COMPLETED",
                finalHead: facts.expectedHead,
                changedPathsDigest: facts.terminalChangedPathsDigest,
                terminalProofDigest: facts.terminalProofDigest,
                candidateContentDigest: nil,
                testSummary: nil,
                buildSummary: nil,
                failureReason: nil,
                workspaceObservation: fixture.terminalWorkspaceObservation,
            )
        }
        let terminal = try await persistTerminalResult()
        let terminalReplay = try await persistTerminalResult()
        #expect(terminal.jobId == facts.engineeringExecutionJobId)
        #expect(terminal.status == "COMPLETED")
        #expect(terminalReplay.jobId == facts.engineeringExecutionJobId)
        #expect(terminalReplay.status == "COMPLETED")

        let issuedFormatter = ISO8601DateFormatter()
        issuedFormatter.timeZone = TimeZone(secondsFromGMT: 0)
        issuedFormatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let closureFacts = facts.reissuedForNoChangeClosure(
            requestId: UUID().uuidString.lowercased(),
            nonce: "nonce_\(UUID().uuidString.lowercased())",
            issuedAt: issuedFormatter.string(from: Date()),
        )
        let readback = try await client.closeNoChangeWriterLease(accessToken: fixture.accessToken, facts: closureFacts)

        #expect(readback.resolutionStatus == .fenced)
        #expect(readback.writerAuthority == .released)
        #expect(readback.reason == .noChangeClosed)
        #expect(readback.noChangeClosure?.terminalProofDigest == closureFacts.terminalProofDigest)
        #expect(readback.noChangeClosure?.observationDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil)
    }

    private func traceClient(
        collector: LockedTraceCollector,
        identity: any DeviceProofSigner = AsyncCloudIdentity(),
    ) -> CloudDeviceClient {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [TraceURLProtocol.self]
        let client = CloudDeviceClient(
            baseURL: URL(string: "https://cloud.example")!,
            session: URLSession(configuration: configuration),
            identity: identity,
        )
        client.setTraceHandler { event in collector.append(event) }
        return client
    }

    private static func gitOutput(_ arguments: [String], root: URL) throws -> String {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/git")
        process.arguments = ["--no-pager", "--no-optional-locks", "-C", root.path] + arguments
        let output = Pipe()
        process.standardOutput = output
        process.standardError = Pipe()
        try process.run()
        let data = output.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        guard process.terminationStatus == 0,
              let value = String(data: data, encoding: .utf8) else {
            throw CloudDeviceClientError.invalidResponse
        }
        return value.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func sha256Hex(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", Int($0)) }.joined()
    }

    private static func noChangeFactsFixture() throws -> WriterLeaseNoChangeObservationFactsV1 {
        let emptyChangedPathsDigest = ProviderContractV11.payloadDigest(canonicalJSON: "{\"changedPaths\":[]}")
        let sourceStatus = WriterLeaseNoChangeSourceStatusV1(
            policyVersion: "PLANLOOP_WRITER_LEASE_NO_CHANGE_SOURCE_STATUS_V1",
            gitStatusOutputDigest: String(repeating: "a", count: 64),
            indexState: "EMPTY",
            worktreeState: "CLEAN",
            changedPaths: [],
            changedPathsDigest: emptyChangedPathsDigest,
            generatedMetadataPaths: [],
            generatedMetadataPathsDigest: ProviderContractV11.payloadDigest(canonicalJSON: "{\"generatedMetadataPaths\":[]}"),
            untrackedState: "NONE",
            untrackedPaths: [],
            untrackedPathsDigest: ProviderContractV11.payloadDigest(canonicalJSON: "{\"untrackedPaths\":[]}"),
            ignoredPaths: [],
            ignoredPathsDigest: ProviderContractV11.payloadDigest(canonicalJSON: "{\"ignoredPaths\":[]}"),
            submoduleState: "CLEAN",
            submoduleStatusDigest: String(repeating: "b", count: 64),
        )
        let terminalWorkspaceObservation = DesktopExecutionOwnerProtocolV2.WorkspaceObservation(
            branchRef: "main",
            worktreeStatusDigest: String(repeating: "b", count: 64),
            worktreeState: "CLEAN",
            indexState: "EMPTY",
            currentHead: String(repeating: "c", count: 40),
            workspaceIdentity: DesktopExecutionOwnerProtocolV2.WorkspaceIdentity(
                pathDigest: String(repeating: "c", count: 64),
                device: "1",
                inode: "42",
            ),
        )
        return WriterLeaseNoChangeObservationFactsV1(
            organizationId: "11111111-1111-4111-8111-111111111111",
            workspaceId: "22222222-2222-4222-8222-222222222222",
            sessionId: "33333333-3333-4333-8333-333333333333",
            deviceId: "44444444-4444-4444-8444-444444444444",
            intentId: "intent-no-change",
            repositoryId: "55555555-5555-4555-8555-555555555555",
            goalId: "66666666-6666-4666-8666-666666666666",
            goalVersionId: "77777777-7777-4777-8777-777777777777",
            repositoryBindingId: "88888888-8888-4888-8888-888888888888",
            branch: "main",
            head: String(repeating: "c", count: 40),
            statusDigest: try WriterLeaseNoChangeObservationV1Producer.statusDigest(sourceStatus),
            worktreeIdentity: WriterLeaseNoChangeWorktreeIdentityV1(
                pathDigest: String(repeating: "d", count: 64), device: "1", inode: "2", locationRevision: 1,
            ),
            requestId: "99999999-9999-4999-8999-999999999999",
            nonce: "nonce-12345678",
            issuedAt: "2026-11-04T00:00:00.000Z",
            engineeringExecutionJobId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            executionRunId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            writerLeaseId: "lease-no-change",
            writerEpoch: 2,
            writerFencingToken: 3,
            writerLeaseDigest: String(repeating: "e", count: 64),
            expectedHead: String(repeating: "c", count: 40),
            terminalProofDigest: String(repeating: "f", count: 64),
            terminalStatus: "completed",
            terminalChangedPathsDigest: emptyChangedPathsDigest,
            terminalWorkspaceObservationDigest: try WriterLeaseNoChangeObservationV1Producer.terminalWorkspaceObservationDigest(terminalWorkspaceObservation),
            sourceStatus: sourceStatus,
        )
    }

    private static func acceptedEscrowAuthorityObject() -> [String: Any] {
        let organizationId = "11111111-1111-4111-8111-111111111111"
        let workspaceId = "22222222-2222-4222-8222-222222222222"
        let goalId = "33333333-3333-4333-8333-333333333333"
        let goalVersionId = "44444444-4444-4444-8444-444444444444"
        let repositoryBindingId = "55555555-5555-4555-8555-555555555555"
        let repositoryId = "66666666-6666-4666-8666-666666666666"
        let deviceId = "77777777-7777-4777-8777-777777777777"
        let jobId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        let executionRunId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
        let pmAcceptanceId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
        let terminal = String(repeating: "a", count: 64)
        let candidate = String(repeating: "c", count: 64)
        let diff = String(repeating: "d", count: 64)
        let paths = String(repeating: "e", count: 64)
        let review = String(repeating: "1", count: 64)
        let verifier = String(repeating: "2", count: 64)
        let pm = String(repeating: "3", count: 64)
        let escrow = String(repeating: "4", count: 64)
        let file = ["path": "Sources/example.swift", "byteLength": 12, "sha256": String(repeating: "f", count: 64)] as [String: Any]
        let manifest: [String: Any] = [
            "schemaVersion": 2,
            "status": "ACCEPTED",
            "organizationId": organizationId,
            "workspaceId": workspaceId,
            "goalId": goalId,
            "goalVersionId": goalVersionId,
            "repositoryBindingId": repositoryBindingId,
            "repositoryId": repositoryId,
            "deviceId": deviceId,
            "jobId": jobId,
            "executionRunId": executionRunId,
            "terminalProofDigest": terminal,
            "candidateContentDigest": candidate,
            "custodyRevision": 3,
            "baselineCommit": String(repeating: "b", count: 40),
            "acceptedDiffSha256": diff,
            "changedPathsDigest": paths,
            "changedPaths": ["Sources/example.swift"],
            "files": [file],
            "reviewEvidenceSetDigest": review,
            "verifierEvidenceDigest": verifier,
            "pmAcceptanceDigest": pm,
            "candidateIdentityPreserved": true,
            "exactBytesRecovered": true,
            "durableEscrowProven": false,
            "escrowDigest": escrow,
        ]
        return [
            "id": "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
            "organizationId": organizationId,
            "workspaceId": workspaceId,
            "goalId": goalId,
            "goalVersionId": goalVersionId,
            "repositoryBindingId": repositoryBindingId,
            "repositoryId": repositoryId,
            "deviceId": deviceId,
            "jobId": jobId,
            "executionRunId": executionRunId,
            "pmAcceptanceId": pmAcceptanceId,
            "terminalProofDigest": terminal,
            "candidateContentDigest": candidate,
            "custodyRevision": 3,
            "baselineCommit": String(repeating: "b", count: 40),
            "acceptedDiffSha256": diff,
            "changedPathsDigest": paths,
            "reviewEvidenceSetDigest": review,
            "verifierEvidenceDigest": verifier,
            "pmAcceptanceDigest": pm,
            "acceptedEscrowDigest": escrow,
            "durableEscrowProven": false,
            "manifest": manifest,
            "requestDigest": String(repeating: "5", count: 64),
            "auditEventId": "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
            "createdAt": "2026-10-03T00:00:00.000Z",
        ]
    }

    private static func externalDurableEscrowAdmissionObject() -> [String: Any] {
        let identity = acceptedEscrowAuthorityObject()
        let files = identity["manifest"].flatMap { $0 as? [String: Any] }?["files"] as? [[String: Any]] ?? []
        let terminal = String(repeating: "a", count: 64)
        let candidate = String(repeating: "c", count: 64)
        let escrow = String(repeating: "4", count: 64)
        return [
            "schemaVersion": 1,
            "purpose": "EXTERNAL_DURABLE_ESCROW_ADMISSION",
            "organizationId": identity["organizationId"]!,
            "workspaceId": identity["workspaceId"]!,
            "goalId": identity["goalId"]!,
            "goalVersionId": identity["goalVersionId"]!,
            "repositoryBindingId": identity["repositoryBindingId"]!,
            "repositoryId": identity["repositoryId"]!,
            "deviceId": identity["deviceId"]!,
            "jobId": identity["jobId"]!,
            "executionRunId": identity["executionRunId"]!,
            "writerLeaseId": "writer-lease-01",
            "writerEpoch": 2,
            "writerFencingToken": 3,
            "terminalProofDigest": terminal,
            "custodyRevision": 3,
            "baselineCommit": String(repeating: "b", count: 40),
            "candidateContentDigest": candidate,
            "acceptedDiffSha256": String(repeating: "d", count: 64),
            "changedPathsDigest": String(repeating: "e", count: 64),
            "acceptedEscrowDigest": escrow,
            "manifestDigest": escrow,
            "files": files,
            "providerAccountScopeDigest": String(repeating: "6", count: 64),
            "objectIdentityDigest": String(repeating: "7", count: 64),
            "objectVersionDigest": String(repeating: "8", count: 64),
            "writeAcknowledgementDigest": String(repeating: "9", count: 64),
            "writeObjectBytesDigest": candidate,
            "independentReadbackDigest": String(repeating: "a", count: 64),
            "readbackObjectBytesDigest": candidate,
            "durabilityProvenanceDigest": String(repeating: "b", count: 64),
            "verifiedAt": "2026-10-03T00:00:00.000Z",
            "durableEscrowProven": true,
        ]
    }

    private static func externalDurableTerminalContext() -> DesktopVerifiedTerminalExecutionContext {
        DesktopVerifiedTerminalExecutionContext(
            organizationId: "11111111-1111-4111-8111-111111111111",
            workspaceId: "22222222-2222-4222-8222-222222222222",
            sessionId: "00000000-0000-4000-8000-000000000001",
            membershipId: "00000000-0000-4000-8000-000000000002",
            deviceId: "77777777-7777-4777-8777-777777777777",
            intentId: "intent-1",
            repositoryId: "66666666-6666-4666-8666-666666666666",
            goalId: "33333333-3333-4333-8333-333333333333",
            goalVersionId: "44444444-4444-4444-8444-444444444444",
            repositoryBindingId: "55555555-5555-4555-8555-555555555555",
            authorityRevision: 1,
            engineeringExecutionJobId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            executionRunId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            writerLeaseId: "writer-lease-01",
            writerEpoch: 2,
            writerFencingToken: 3,
            expectedHead: String(repeating: "b", count: 40),
            terminalProofDigest: String(repeating: "a", count: 64),
            terminalStatus: "COMPLETED",
            canonicalHead: String(repeating: "b", count: 40),
            changedPathsDigest: String(repeating: "e", count: 64),
            candidateContentDigest: String(repeating: "c", count: 64),
            retainedAt: "2026-10-03T00:00:00.000Z",
        )
    }

    private static func freshSessionWorkContextObject() -> [String: Any] {
        [
            "kind": "planloop.fresh-session-work-context-discovery",
            "version": 1,
            "authority": "CLOUD_AUTHORITATIVE",
            "source": "CLOUD_CONTROL_PLANE",
            "observedAt": "2026-09-11T00:00:00.000Z",
            "identityResolution": "NEW_ONLY",
            "workspaceResolution": "AUTO_BOUND_SINGLE_WORKSPACE",
            "workspaceCandidates": [[
                "organizationId": "00000000-0000-0000-0000-000000000001",
                "workspaceId": "00000000-0000-0000-0000-000000000002",
                "membershipId": "00000000-0000-0000-0000-000000000003",
                "role": "OWNER",
                "status": "ACTIVE",
                "displayName": "PlanLoop",
            ]],
            "selectedWorkspaceId": "00000000-0000-0000-0000-000000000002",
            "workspaceScopeCompleteness": "COMPLETE",
            "repositoryResolution": "FIRST_USE_ZERO_REPOSITORY",
            "repositoryCandidates": [],
            "selectedRepositoryId": NSNull(),
            "repositoryScopeCompleteness": "COMPLETE",
            "repositoryId": NSNull(),
            "intentResolution": "AUTO_BOUND_SINGLE_INTENT",
            "candidates": [[
                "intentId": "intent-1",
                "revision": 1,
                "state": "INTENT_READY",
                "goalLinked": false,
                "goalId": NSNull(),
                "updatedAt": "2026-09-11T00:00:00.000Z",
            ]],
            "selectedIntentId": "intent-1",
            "intentScopeCompleteness": "COMPLETE",
            "conflicts": [],
            "executionAuthorized": false,
            "contentDigest": String(repeating: "a", count: 64),
        ]
    }

    private func expectInvalidResponse(operation: () async throws -> Void) async {
        do {
            try await operation()
            Issue.record("request unexpectedly succeeded")
        } catch let error as CloudDeviceClientError {
            switch error {
            case .invalidResponse, .rejected(403), .rejectedWithCode(403, _):
                break
            case .rejected, .rejectedWithCode:
                Issue.record("unexpected rejection status")
            case .goalRepoBindingReadbackProjectionRejected:
                Issue.record("unexpected Goal/Repo readback projection rejection")
            }
        } catch {
            Issue.record("unexpected error type")
        }
    }

    private func expectRejected(operation: () async throws -> Void) async {
        do {
            try await operation()
            Issue.record("request unexpectedly succeeded")
        } catch let error as CloudDeviceClientError {
            if case .rejected(let status) = error {
                #expect(status == 403)
            } else if case .rejectedWithCode(let status, _) = error {
                #expect(status == 403)
            } else {
                Issue.record("unexpected CloudDeviceClientError")
            }
        } catch {
            Issue.record("unexpected error type")
        }
    }

    private static func materialAuthorizationOwner() -> DesktopMaterialAuthorizationOwnerContext {
        DesktopMaterialAuthorizationOwnerContext(
            organizationId: "00000000-0000-0000-0000-000000000004",
            workspaceId: "00000000-0000-0000-0000-000000000001",
            sessionId: "00000000-0000-0000-0000-000000000002",
            deviceId: "00000000-0000-0000-0000-000000000003",
        )
    }

    private static func materialApprovalContext() -> MaterialApprovalCloudContext {
        MaterialApprovalCloudContext(
            organizationId: "00000000-0000-0000-0000-000000000004",
            workspaceId: "00000000-0000-0000-0000-000000000001",
            sessionId: "00000000-0000-0000-0000-000000000002",
            deviceId: "00000000-0000-0000-0000-000000000003",
            repositoryId: "00000000-0000-0000-0000-000000000007",
            goalId: "00000000-0000-0000-0000-000000000005",
            authorityRevision: 9,
        )
    }

    private static func materialOperationEventObject(
        context: MaterialApprovalCloudContext,
        targetDescription: String = "production database",
        scopeDescription: String = "migration 0036 only",
        planDescription: String = "apply the reviewed migration",
    ) -> [String: Any] {
        let createdAt = Date()
        let formatter = OwnerCapabilityProtocolV1DateFormatter.make()
        return [
            "eventId": "00000000-0000-0000-0000-000000000008",
            "organizationId": context.organizationId,
            "workspaceId": context.workspaceId,
            "sessionId": context.sessionId,
            "deviceId": context.deviceId,
            "repositoryId": context.repositoryId,
            "goalId": context.goalId,
            "operation": "SCHEMA_MIGRATION",
            "scopeDigest": String(repeating: "a", count: 64),
            "targetDigest": String(repeating: "b", count: 64),
            "planDigest": String(repeating: "c", count: 64),
            "authorityRevision": context.authorityRevision,
            "targetDescription": targetDescription,
            "scopeDescription": scopeDescription,
            "planDescription": planDescription,
            "createdAt": formatter.string(from: createdAt),
            "expiresAt": formatter.string(from: createdAt.addingTimeInterval(300)),
            "source": "CLOUD_AUTHORITATIVE",
        ]
    }

    private static func materialAuthorizationCapability(
        token: String = "ReadonlyCapabilityToken_0123456789",
        capabilityId: String = "00000000-0000-0000-0000-000000000008",
    ) -> DesktopReadonlyCapabilityGrant {
        DesktopReadonlyCapabilityGrant(
            capabilityId: capabilityId,
            sessionId: "00000000-0000-0000-0000-000000000002",
            token: token,
            scope: .readonlyFilesystem,
            expiresAt: Date().addingTimeInterval(300),
        )
    }

    private static func materialAuthorizationExpectation(
        targetDigest: String? = nil,
        planDigest: String? = nil,
        scopeDigest: String? = nil,
        authorityRevision: Int = 9,
    ) -> DesktopMaterialAuthorizationExpectation {
        DesktopMaterialAuthorizationExpectation(grant: OwnerCapabilityProtocolV1.MaterialAuthorizationGrant(
            contractVersion: 1,
            approvalRef: "approval-reference-01",
            goalId: "00000000-0000-0000-0000-000000000005",
            operation: "PRODUCTION_MUTATION",
            scopeDigest: scopeDigest ?? String(repeating: "a", count: 64),
            targetDigest: targetDigest,
            planDigest: planDigest,
            authorityRevision: authorityRevision,
            approvedAt: "2026-09-27T12:00:00.000Z",
            expiresAt: "2026-09-29T00:00:00.000Z",
            status: .active,
            replayPolicy: .replayableUntilConsumed,
            replayCount: 0,
            lastReplayedAt: nil,
            consumedAt: nil,
            consumedBy: nil,
            consumptionRef: nil,
        ))
    }

    private static func materialAuthorizationPayload(
        owner: DesktopMaterialAuthorizationOwnerContext,
        expectation: DesktopMaterialAuthorizationExpectation,
        status: String = "ACTIVE",
        consumedBy: String? = nil,
        consumptionRef: String? = nil,
        revokedBy: String? = nil,
        revocationReason: String? = nil,
        consumedAt: String? = nil,
        revokedAt: String? = nil,
        organizationId: String? = nil,
    ) throws -> Data {
        try JSONSerialization.data(withJSONObject: [
            "contractVersion": 1,
            "organizationId": organizationId ?? owner.organizationId,
            "approvalRef": expectation.approvalRef,
            "goalId": expectation.goalId,
            "operation": expectation.operation,
            "scopeDigest": expectation.scopeDigest,
            "targetDigest": expectation.targetDigest ?? NSNull() as Any,
            "planDigest": expectation.planDigest ?? NSNull() as Any,
            "authorityRevision": expectation.authorityRevision,
            "status": status,
            "approvedAt": materialAuthorizationTimestamp(offset: -120),
            "expiresAt": materialAuthorizationTimestamp(offset: 3_600),
            "replayPolicy": "REPLAYABLE_UNTIL_CONSUMED",
            "replayCount": 0,
            "lastReplayedAt": NSNull(),
            "consumedAt": status == "CONSUMED" ? (consumedAt ?? materialAuthorizationTimestamp(offset: -10)) : NSNull() as Any,
            "consumedBy": status == "CONSUMED" ? (consumedBy ?? "desktop-runtime") : NSNull() as Any,
            "consumptionRef": status == "CONSUMED" ? (consumptionRef ?? "consumption-ref-01") : NSNull() as Any,
            "revokedAt": status == "REVOKED" ? (revokedAt ?? materialAuthorizationTimestamp(offset: -10)) : NSNull() as Any,
            "revokedBy": status == "REVOKED" ? (revokedBy ?? "security-operator") : NSNull() as Any,
            "revocationReason": status == "REVOKED" ? (revocationReason ?? "SECURITY_RESPONSE") : NSNull() as Any,
        ], options: [.sortedKeys])
    }

    private static func writerLeaseAuthorityObject(
        leaseId: String = "writer-lease-01",
    ) -> [String: Any] {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let now = Date()
        let lease: [String: Any] = [
            "contractVersion": 1,
            "messageType": "writer.lease",
            "leaseId": leaseId,
            "ownerId": "owner-01",
            "repositoryBindingId": "goal-repo-binding-1",
            "executionRunId": "execution-run-01",
            "scopeDigest": String(repeating: "a", count: 64),
            "expectedHead": String(repeating: "b", count: 40),
            "allowedRelativePaths": ["Sources/PlanLoopDesktop.swift"],
            "issuedAt": formatter.string(from: now.addingTimeInterval(-60)),
            "expiresAt": formatter.string(from: now.addingTimeInterval(600)),
            "renewBy": formatter.string(from: now.addingTimeInterval(300)),
            "epoch": 1,
            "fencingToken": 1,
        ]
        return [
            "contractVersion": 1,
            "messageType": "writer.lease.custody.readback",
            "repositoryBindingId": "goal-repo-binding-1",
            "resolutionStatus": "ACTIVE",
            "lease": lease,
            "writerAuthority": "ACTIVE",
            "authorityScope": "CUSTODY_LEDGER_ONLY",
            "reason": "LEASE_ACTIVE",
            "currentEpoch": 1,
            "currentFencingToken": 1,
            "renewalAfterRenewByObserved": false,
            "predecessor": [
                "completion": "NOT_CLAIMED",
                "pmPass": "NOT_CLAIMED",
                "disposition": "INTERRUPTED_ORPHANED",
            ],
            "nextGoalAdmission": "HOLD",
            "recovery": NSNull(),
        ]
    }

    private static func materialAuthorizationTimestamp(offset: TimeInterval) -> String {
        OwnerCapabilityProtocolV1DateFormatter.make().string(from: Date().addingTimeInterval(offset))
    }

    @Test
    func approvalRouteUsesExistingBearerOnceAndValidatesResponse() async throws {
        ApprovalURLProtocol.reset(statusCode: 200)
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ApprovalURLProtocol.self]
        let client = CloudDeviceClient(
            baseURL: URL(string: "https://cloud.example")!,
            session: URLSession(configuration: configuration),
            identity: AsyncCloudIdentity(),
        )

        let response = try await client.approveEnrollment(
            accessToken: "access-token",
            requestId: "00000000-0000-0000-0000-000000000006",
        )

        #expect(response.requestId == "00000000-0000-0000-0000-000000000006")
        #expect(response.deviceId == "00000000-0000-0000-0000-000000000007")
        #expect(response.status == "ACTIVE")
        #expect(ApprovalURLProtocol.requestCount == 1)
        #expect(ApprovalURLProtocol.lastRequest?.httpMethod == "POST")
        #expect(ApprovalURLProtocol.lastRequest?.url?.path == "/v1/devices/enrollment-requests/00000000-0000-0000-0000-000000000006/approve")
        #expect(ApprovalURLProtocol.lastRequest?.value(forHTTPHeaderField: "Authorization") == "Bearer access-token")
        #expect(ApprovalURLProtocol.lastRequest?.httpBody != nil || ApprovalURLProtocol.lastRequest?.httpBodyStream != nil)
    }

    @Test
    func approvalRouteFailsClosedWithoutRetryOnForbidden() async throws {
        ApprovalURLProtocol.reset(statusCode: 403)
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ApprovalURLProtocol.self]
        let client = CloudDeviceClient(
            baseURL: URL(string: "https://cloud.example")!,
            session: URLSession(configuration: configuration),
            identity: AsyncCloudIdentity(),
        )

        do {
            _ = try await client.approveEnrollment(
                accessToken: "access-token",
                requestId: "00000000-0000-0000-0000-000000000006",
            )
            Issue.record("approval unexpectedly succeeded")
        } catch let error as CloudDeviceClientError {
            if case .rejected(let status) = error {
                #expect(status == 403)
            } else if case .rejectedWithCode(let status, _) = error {
                #expect(status == 403)
            } else {
                Issue.record("unexpected CloudDeviceClientError")
            }
        }

        #expect(ApprovalURLProtocol.requestCount == 1)
    }

    @Test
    func endpointRegistrationUsesExistingBearerAndOpaqueIdentity() async throws {
        EndpointRegistrationURLProtocol.reset()
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [EndpointRegistrationURLProtocol.self]
        let client = CloudDeviceClient(
            baseURL: URL(string: "https://cloud.example")!,
            session: URLSession(configuration: configuration),
            identity: AsyncCloudIdentity(),
        )

        let response = try await client.registerEndpoint(
            accessToken: "access-token",
            deviceId: "00000000-0000-0000-0000-000000000007",
            endpointIdentity: "endpoint_identity_123456",
        )

        #expect(response.deviceId == "00000000-0000-0000-0000-000000000007")
        #expect(response.endpointIdentity == "endpoint_identity_123456")
        #expect(response.status == "ACTIVE")
        #expect(EndpointRegistrationURLProtocol.lastRequest?.httpMethod == "PUT")
        #expect(EndpointRegistrationURLProtocol.lastRequest?.url?.path == "/v1/devices/00000000-0000-0000-0000-000000000007/endpoint")
        #expect(EndpointRegistrationURLProtocol.lastRequest?.value(forHTTPHeaderField: "Authorization") == "Bearer access-token")
        #expect(EndpointRegistrationURLProtocol.lastRequest?.httpBody != nil || EndpointRegistrationURLProtocol.lastRequest?.httpBodyStream != nil)
    }

    @Test
    func productionRuntimeBuildIdentityReadbackUsesExactBearerAndRoute() async throws {
        let payload = try JSONSerialization.data(withJSONObject: [
            "service": "planloop-cloud",
            "commitSha": "2705ce218cc4c8b667ba438a78cb8ad2f93d4f9b",
            "branch": "main",
            "sourceRepository": "saihoninbo/planloop",
            "deployment": [
                "projectId": "629cd4fa-9a36-4979-b19b-fa90e9c1b488",
                "environmentId": "5a6f30b7-0326-44f4-95e0-a4cc9602bc5b",
                "environmentName": "production",
                "serviceId": "beaa1268-13a6-429c-a988-b2e577ab7180",
            ],
            "rebindCompatibilityContract": "planloop.repository-rebind/v1",
            "buildIdentityStatus": "PROVEN",
        ], options: [.sortedKeys])
        ProductionRuntimeBuildIdentityURLProtocol.reset(statusCode: 200, payload: payload)
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ProductionRuntimeBuildIdentityURLProtocol.self]
        let client = CloudDeviceClient(
            baseURL: URL(string: "https://cloud.example")!,
            session: URLSession(configuration: configuration),
            identity: AsyncCloudIdentity(),
        )

        let readback = try await client.fetchProductionRuntimeBuildIdentity(accessToken: "access-token")

        #expect(readback.service == "planloop-cloud")
        #expect(readback.commitSha == "2705ce218cc4c8b667ba438a78cb8ad2f93d4f9b")
        #expect(readback.branch == "main")
        #expect(readback.sourceRepository == "saihoninbo/planloop")
        #expect(readback.deployment == .expectedProduction)
        #expect(readback.rebindCompatibilityContract == "planloop.repository-rebind/v1")
        #expect(readback.buildIdentityStatus == "PROVEN")
        let request = ProductionRuntimeBuildIdentityURLProtocol.lastRequest
        #expect(ProductionRuntimeBuildIdentityURLProtocol.requestCount == 1)
        #expect(request?.httpMethod == "GET")
        #expect(request?.url?.path == "/v1/admin/runtime/readback")
        #expect(request?.value(forHTTPHeaderField: "Authorization") == "Bearer access-token")
        #expect(request?.httpBody == nil)
    }

    @Test
    func productionRuntimeBuildIdentityReadbackRejectsMalformedAndUnprovenPayloads() async throws {
        let validSHA = "2705ce218cc4c8b667ba438a78cb8ad2f93d4f9b"
        let deployment: [String: Any] = [
            "projectId": "629cd4fa-9a36-4979-b19b-fa90e9c1b488",
            "environmentId": "5a6f30b7-0326-44f4-95e0-a4cc9602bc5b",
            "environmentName": "production",
            "serviceId": "beaa1268-13a6-429c-a988-b2e577ab7180",
        ]
        let baseIdentity: [String: Any] = [
            "service": "planloop-cloud",
            "commitSha": validSHA,
            "branch": "main",
            "sourceRepository": "saihoninbo/planloop",
            "deployment": deployment,
            "rebindCompatibilityContract": "planloop.repository-rebind/v1",
            "buildIdentityStatus": "PROVEN",
        ]
        func identity(_ overrides: [String: Any]) -> [String: Any] {
            baseIdentity.merging(overrides) { _, replacement in replacement }
        }
        var missingCompatibility = baseIdentity
        missingCompatibility.removeValue(forKey: "rebindCompatibilityContract")
        let invalidPayloads: [[String: Any]] = [
            identity(["commitSha": "not-a-sha"]),
            identity(["commitSha": String(repeating: "0", count: 40)]),
            identity(["service": "unexpected-cloud"]),
            identity(["buildIdentityStatus": "UNPROVEN"]),
            identity(["extra": true]),
            identity(["branch": ""]),
            identity(["branch": String(repeating: "b", count: 256)]),
            identity(["sourceRepository": "bad repo"]),
            identity(["deployment": [
                "projectId": "629cd4fa-9a36-4979-b19b-fa90e9c1b488",
                "environmentId": "production",
                "environmentName": "production",
                "serviceId": "beaa1268-13a6-429c-a988-b2e577ab7180",
            ]]),
            identity(["rebindCompatibilityContract": ""]),
            missingCompatibility,
        ]
        for payloadObject in invalidPayloads {
            let payload = try JSONSerialization.data(withJSONObject: payloadObject, options: [.sortedKeys])
            ProductionRuntimeBuildIdentityURLProtocol.reset(statusCode: 200, payload: payload)
            let configuration = URLSessionConfiguration.ephemeral
            configuration.protocolClasses = [ProductionRuntimeBuildIdentityURLProtocol.self]
            let client = CloudDeviceClient(
                baseURL: URL(string: "https://cloud.example")!,
                session: URLSession(configuration: configuration),
                identity: AsyncCloudIdentity(),
            )

            do {
                _ = try await client.fetchProductionRuntimeBuildIdentity(accessToken: "access-token")
                Issue.record("invalid production runtime identity unexpectedly succeeded")
            } catch let error as CloudDeviceClientError {
                guard case .invalidResponse = error else {
                    Issue.record("unexpected Cloud runtime identity error: \(error.localizedDescription)")
                    continue
                }
            }
            #expect(ProductionRuntimeBuildIdentityURLProtocol.requestCount == 1)
        }
    }

    @Test
    func productionRuntimeBuildIdentityReadbackRejectsUnauthorizedWithoutRetry() async throws {
        ProductionRuntimeBuildIdentityURLProtocol.reset(
            statusCode: 401,
            payload: Data("{\"error\":\"MISSING_BEARER_TOKEN\"}".utf8),
        )
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ProductionRuntimeBuildIdentityURLProtocol.self]
        let client = CloudDeviceClient(
            baseURL: URL(string: "https://cloud.example")!,
            session: URLSession(configuration: configuration),
            identity: AsyncCloudIdentity(),
        )

        do {
            _ = try await client.fetchProductionRuntimeBuildIdentity(accessToken: "access-token")
            Issue.record("unauthorized runtime readback unexpectedly succeeded")
        } catch let error as CloudDeviceClientError {
            #expect(error.statusCode == 401)
        }
        #expect(ProductionRuntimeBuildIdentityURLProtocol.requestCount == 1)
    }

    @Test
    func repositoryDiscoveryUsesExactBearerAndDeviceScopedQuery() async throws {
        RepositoryDiscoveryURLProtocol.reset(statusCode: 200)
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [RepositoryDiscoveryURLProtocol.self]
        let client = CloudDeviceClient(baseURL: URL(string: "https://cloud.example")!, session: URLSession(configuration: configuration), identity: AsyncCloudIdentity())

        _ = try await client.discoverDeclaredRepositories(
            accessToken: "access-token",
            workspaceId: "00000000-0000-0000-0000-000000000003",
            deviceId: "00000000-0000-0000-0000-000000000001",
        )

        let request = RepositoryDiscoveryURLProtocol.lastRequest
        #expect(RepositoryDiscoveryURLProtocol.requestCount == 1)
        #expect(request?.httpMethod == "GET")
        #expect(request?.url?.path == "/v1/repositories/discovery")
        #expect(request?.value(forHTTPHeaderField: "Authorization") == "Bearer access-token")
        let items = URLComponents(url: request!.url!, resolvingAgainstBaseURL: false)?.queryItems ?? []
        #expect(Set(items.map { "\($0.name)=\($0.value ?? "")" }) == Set([
            "workspaceId=00000000-0000-0000-0000-000000000003",
            "deviceId=00000000-0000-0000-0000-000000000001",
        ]))
    }

    @Test
    func repositoryDiscoveryRejectsForbiddenWithoutRetry() async throws {
        RepositoryDiscoveryURLProtocol.reset(statusCode: 403)
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [RepositoryDiscoveryURLProtocol.self]
        let client = CloudDeviceClient(baseURL: URL(string: "https://cloud.example")!, session: URLSession(configuration: configuration), identity: AsyncCloudIdentity())

        do {
            _ = try await client.discoverDeclaredRepositories(accessToken: "access-token", workspaceId: "00000000-0000-0000-0000-000000000003", deviceId: "00000000-0000-0000-0000-000000000001")
            Issue.record("repository discovery unexpectedly succeeded")
        } catch let error as CloudDeviceClientError {
            #expect(error.statusCode == 403)
        }
        #expect(RepositoryDiscoveryURLProtocol.requestCount == 1)
    }

    @Test
    func repositoryBindingValidatesScopeAndRevisionBeforeReturning() async throws {
        RepositoryBindingURLProtocol.reset(statusCode: 201, workspaceId: "00000000-0000-0000-0000-000000000003", authorityRevision: 8)
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [RepositoryBindingURLProtocol.self]
        let client = CloudDeviceClient(baseURL: URL(string: "https://cloud.example")!, session: URLSession(configuration: configuration), identity: AsyncCloudIdentity())
        let input = RepositoryBindingBody(
            organizationId: "00000000-0000-0000-0000-000000000001",
            workspaceId: "00000000-0000-0000-0000-000000000003",
            membershipId: "00000000-0000-0000-0000-000000000004",
            deviceId: "00000000-0000-0000-0000-000000000001",
            sessionId: "00000000-0000-0000-0000-000000000005",
            repositoryId: "00000000-0000-4000-8000-000000000006",
            expectedLocationRevision: 3,
            expectedRegistryRevision: 7,
            expectedAuthorityRevision: 7,
        )
        let response = try await client.bindDeclaredRepository(accessToken: "access-token", input: input)
        #expect(response.repositoryId == input.repositoryId)
        #expect(response.authorityRevision == 8)
        #expect(RepositoryBindingURLProtocol.requestCount == 1)
        #expect(RepositoryBindingURLProtocol.lastRequest?.url?.path == "/v1/repositories/bind")
        #expect(RepositoryBindingURLProtocol.lastRequest?.value(forHTTPHeaderField: "Authorization") == "Bearer access-token")
    }

    @Test(arguments: [("DEVICE_DECLARED_REPOSITORY", 9), ("REPOSITORY_BINDING", 8)])
    func repositoryBindingRejectsWrongKindOrAuthorityRevision(authorityKind: String, returnedRevision: Int) async throws {
        RepositoryBindingURLProtocol.reset(
            statusCode: 201, workspaceId: "00000000-0000-0000-0000-000000000003",
            authorityRevision: returnedRevision, authorityKind: authorityKind,
        )
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [RepositoryBindingURLProtocol.self]
        let client = CloudDeviceClient(baseURL: URL(string: "https://cloud.example")!, session: URLSession(configuration: configuration), identity: AsyncCloudIdentity())
        let input = RepositoryBindingBody(
            organizationId: "00000000-0000-0000-0000-000000000001",
            workspaceId: "00000000-0000-0000-0000-000000000003",
            membershipId: "00000000-0000-0000-0000-000000000004",
            deviceId: "00000000-0000-0000-0000-000000000001",
            sessionId: "00000000-0000-0000-0000-000000000005",
            repositoryId: "00000000-0000-4000-8000-000000000006",
            expectedLocationRevision: 3,
            expectedRegistryRevision: 7,
            expectedAuthorityRevision: 7,
        )
        do {
            _ = try await client.bindDeclaredRepository(accessToken: "access-token", input: input)
            Issue.record("repository binding accepted a mismatched authority")
        } catch let error as CloudDeviceClientError {
            guard case .invalidResponse = error else {
                Issue.record("unexpected repository binding error: \(error.localizedDescription)")
                return
            }
        }
        #expect(RepositoryBindingURLProtocol.requestCount == 1)
    }

    private func traceField(_ detail: String, key: String) -> String? {
        detail.split(separator: " ").first(where: { $0.hasPrefix("\(key)=") }).map {
            String($0.dropFirst(key.count + 1))
        }
    }
}

@Suite(.serialized)
struct EngineeringWorkStatusCloudClientTests {
    private let organizationId = "org-1"
    private let workspaceId = "workspace-1"
    private let sessionId = "session-1"
    private let deviceId = "device-1"
    private let intentId = "intent-1"
    private let branch = "main"
    private let head = String(repeating: "a", count: 40)
    private let statusDigest = String(repeating: "b", count: 64)

    @Test
    func productionCloudClientEmitsV2WithExactBindingAndWorktreeContext() async throws {
        EngineeringWorkStatusURLProtocol.reset()
        let signer = RecordingDeviceIdentity()
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [EngineeringWorkStatusURLProtocol.self]
        let client = CloudDeviceClient(
            baseURL: URL(string: "https://cloud.example")!,
            session: URLSession(configuration: configuration),
            identity: signer,
        )
        let projection = EngineeringWorkStatusV2Context.WorktreeIdentityProjection(
            pathDigest: String(repeating: "c", count: 64),
            device: "43",
            inode: "9002",
            locationRevision: 8,
        )!
        let context = EngineeringWorkStatusV2Context(
            repositoryId: "repo-1",
            goalId: "goal-1",
            goalVersionId: "goal-version-1",
            goalRepoBindingId: "goal-repo-binding-1",
            worktreeIdentity: projection,
        )!

        let response = try await client.fetchEngineeringWorkStatus(
            accessToken: "access-token",
            organizationId: organizationId,
            workspaceId: workspaceId,
            sessionId: sessionId,
            intentId: intentId,
            deviceId: deviceId,
            currentBranch: branch,
            currentHead: head,
            currentStatusDigest: statusDigest,
            v2Context: context,
        )

        let request = try #require(EngineeringWorkStatusURLProtocol.lastRequest)
        let query = Self.query(from: request)
        #expect(query["proofVersion"] == "V2")
        #expect(query["repositoryId"] == context.repositoryId)
        #expect(query["goalId"] == context.goalId)
        #expect(query["goalVersionId"] == context.goalVersionId)
        #expect(query["goalRepoBindingId"] == context.goalRepoBindingId)
        #expect(query["worktreePathDigest"] == projection.pathDigest)
        #expect(query["worktreeDevice"] == projection.device)
        #expect(query["worktreeInode"] == projection.inode)
        #expect(query["worktreeLocationRevision"] == String(projection.locationRevision))
        #expect(query["currentBranch"] == branch)
        #expect(query["currentHead"] == head)
        #expect(query["currentStatusDigest"] == statusDigest)
        #expect(response.executionAuthority == false)
        #expect(response.automaticContinuation == false)

        let requestId = try #require(query["observationRequestId"])
        let nonce = try #require(query["observationNonce"])
        let issuedAt = try #require(query["observationIssuedAt"])
        let expectedBytes = ProviderContractV11.engineeringWorkStatusObservationV2Bytes(
            organizationId: organizationId,
            workspaceId: workspaceId,
            sessionId: sessionId,
            deviceId: deviceId,
            intentId: intentId,
            repositoryId: context.repositoryId,
            goalId: context.goalId,
            goalVersionId: context.goalVersionId,
            goalRepoBindingId: context.goalRepoBindingId,
            currentBranch: branch,
            currentHead: head,
            currentStatusDigest: statusDigest,
            worktreePathDigest: projection.pathDigest,
            worktreeDevice: projection.device,
            worktreeInode: projection.inode,
            worktreeLocationRevision: projection.locationRevision,
            requestId: requestId,
            nonce: nonce,
            issuedAt: issuedAt,
        )
        #expect(signer.signedBytes == [expectedBytes])
    }

    @Test
    func incompleteContextDoesNotFakeV2AndV1FallbackRemainsByteCompatible() async throws {
        let incompleteProjection = EngineeringWorkStatusV2Context.WorktreeIdentityProjection(
            pathDigest: nil,
            device: "43",
            inode: "9002",
            locationRevision: 8,
        )
        #expect(incompleteProjection == nil)
        #expect(EngineeringWorkStatusV2Context(
            repositoryId: "repo-1",
            goalId: nil,
            goalVersionId: "goal-version-1",
            goalRepoBindingId: "goal-repo-binding-1",
            worktreeIdentity: incompleteProjection,
        ) == nil)
        EngineeringWorkStatusURLProtocol.reset()
        let signer = RecordingDeviceIdentity()
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [EngineeringWorkStatusURLProtocol.self]
        let client = CloudDeviceClient(
            baseURL: URL(string: "https://cloud.example")!,
            session: URLSession(configuration: configuration),
            identity: signer,
        )

        _ = try await client.fetchEngineeringWorkStatus(
            accessToken: "access-token",
            organizationId: organizationId,
            workspaceId: workspaceId,
            sessionId: sessionId,
            intentId: intentId,
            deviceId: deviceId,
            currentBranch: branch,
            currentHead: head,
            currentStatusDigest: statusDigest,
            v2Context: nil,
        )

        let request = try #require(EngineeringWorkStatusURLProtocol.lastRequest)
        let query = Self.query(from: request)
        #expect(query["proofVersion"] == nil)
        #expect(query["repositoryId"] == nil)
        #expect(query["goalId"] == nil)
        #expect(query["goalVersionId"] == nil)
        #expect(query["goalRepoBindingId"] == nil)
        #expect(query["worktreePathDigest"] == nil)
        let requestId = try #require(query["observationRequestId"])
        let nonce = try #require(query["observationNonce"])
        let issuedAt = try #require(query["observationIssuedAt"])
        let expectedBytes = ProviderContractV11.engineeringWorkStatusObservationBytes(
            organizationId: organizationId,
            workspaceId: workspaceId,
            sessionId: sessionId,
            deviceId: deviceId,
            intentId: intentId,
            currentBranch: branch,
            currentHead: head,
            currentStatusDigest: statusDigest,
            requestId: requestId,
            nonce: nonce,
            issuedAt: issuedAt,
        )
        #expect(signer.signedBytes == [expectedBytes])
    }

    private static func query(from request: URLRequest) -> [String: String] {
        guard let url = request.url,
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems else {
            return [:]
        }
        return Dictionary(uniqueKeysWithValues: items.compactMap { item in
            item.value.map { (item.name, $0) }
        })
    }
}

private final class NoChangeRecordingDeviceIdentity: DeviceProofSigner, @unchecked Sendable {
    private let lock = NSLock()
    private var storedSignedBytes: [Data] = []

    var signedBytes: [Data] {
        lock.lock()
        defer { lock.unlock() }
        return storedSignedBytes
    }

    func publicKeyPEM() throws -> String { "public-key" }

    func sign(_ data: Data) throws -> String {
        lock.lock()
        storedSignedBytes.append(data)
        lock.unlock()
        return String(repeating: "A", count: 86)
    }
}

private final class RecordingDeviceIdentity: DeviceProofSigner, @unchecked Sendable {
    private let lock = NSLock()
    private var storedSignedBytes: [Data] = []

    var signedBytes: [Data] {
        lock.lock()
        defer { lock.unlock() }
        return storedSignedBytes
    }

    func publicKeyPEM() throws -> String { "public-key" }

    func sign(_ data: Data) throws -> String {
        lock.lock()
        storedSignedBytes.append(data)
        lock.unlock()
        return "signature"
    }
}

private final class EngineeringWorkStatusURLProtocol: URLProtocol {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var storedLastRequest: URLRequest?

    static var lastRequest: URLRequest? {
        lock.lock()
        defer { lock.unlock() }
        return storedLastRequest
    }

    static func reset() {
        lock.lock()
        storedLastRequest = nil
        lock.unlock()
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.lock.lock()
        Self.storedLastRequest = request
        Self.lock.unlock()
        guard let url = request.url,
              let response = HTTPURLResponse(
                  url: url,
                  statusCode: 200,
                  httpVersion: nil,
                  headerFields: ["Content-Type": "application/json"],
              ),
              let payload = Self.payload(for: request) else {
            client?.urlProtocol(self, didFailWithError: CloudDeviceClientError.invalidResponse)
            return
        }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: payload)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}

    private static func payload(for request: URLRequest) -> Data? {
        let query = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let values = Dictionary(uniqueKeysWithValues: query.compactMap { item in item.value.map { (item.name, $0) } })
        let body: [String: Any] = [
            "contractVersion": 1,
            "authority": "CLOUD_AUTHORITATIVE",
            "source": "CLOUD_CONTROL_PLANE",
            "observedAt": "2026-09-16T00:00:00.000Z",
            "freshness": "FRESH",
            "identity": [
                "organizationId": values["organizationId"] ?? "org-1",
                "workspaceId": values["workspaceId"] ?? "workspace-1",
                "sessionId": values["sessionId"] ?? "session-1",
                "deviceId": values["deviceId"] ?? "device-1",
                "membershipId": NSNull(),
                "authorityRevision": 1,
                "sessionStatus": "ACTIVE",
            ],
            "goal": [
                "goalId": values["goalId"] ?? "goal-1",
                "goalRef": "goal-ref-1",
                "goalVersionId": values["goalVersionId"] ?? "goal-version-1",
                "goalVersion": 1,
                "intentId": values["intentId"] ?? "intent-1",
                "intentRevision": 1,
                "intentRevisionId": "intent-revision-1",
                "intentState": "INTENT_READY",
                "frozenScopeDigest": NSNull(),
                "terminal": false,
            ],
            "repository": [
                "repositoryId": values["repositoryId"] ?? "repo-1",
                "repositoryBindingId": values["goalRepoBindingId"] ?? "goal-repo-binding-1",
                "canonicalRemoteIdentity": "https://github.com/example/repo",
                "branch": "main",
                "inheritedHead": String(repeating: "a", count: 40),
                "inheritedStatusDigest": String(repeating: "b", count: 64),
                "currentBranch": values["currentBranch"] ?? "main",
                "currentHead": values["currentHead"] ?? String(repeating: "a", count: 40),
                "currentStatusDigest": values["currentStatusDigest"] ?? String(repeating: "b", count: 64),
            ],
            "writer": ["status": "ACTIVE", "writerAuthority": "ACTIVE", "leaseId": NSNull(), "epoch": NSNull(), "fencingToken": NSNull(), "expiresAt": NSNull(), "reason": "LEASE_ACTIVE"],
            "authorityRevision": ["value": 1, "status": "MATCH", "reason": "authority matches"],
            "runtime": ["status": "NOT_PROVEN", "reason": "readback is not execution"],
            "localObservationAttestation": [
                "status": "ATTESTED",
                "requestId": values["observationRequestId"] ?? "request-1",
                "issuedAt": values["observationIssuedAt"] ?? "2026-09-16T00:00:00.000Z",
                "reason": "device attested",
            ],
            "evidence": ["applicability": "REUSABLE", "reasons": ["IDENTITY_MATCH"], "contentDigest": String(repeating: "d", count: 64)],
            "evidenceCeiling": ["level": "FRESH_REPO_EVIDENCE", "reason": "fresh repo"],
            "reconciliation": ["decision": "CONTINUE_ALLOWED", "reasons": ["IDENTITY_MATCH"], "contentDigest": String(repeating: "d", count: 64)],
            "provenance": [["field": "goal", "source": "CLOUD_CONTROL_PLANE", "observedAt": "2026-09-16T00:00:00.000Z"]],
            "executionAuthority": false,
            "automaticContinuation": false,
            "contentDigest": String(repeating: "d", count: 64),
        ]
        return try? JSONSerialization.data(withJSONObject: body)
    }
}

private final class ProductionRuntimeBuildIdentityURLProtocol: URLProtocol {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var storedStatusCode = 200
    nonisolated(unsafe) private static var storedPayload = Data("{}".utf8)
    nonisolated(unsafe) private static var storedRequestCount = 0
    nonisolated(unsafe) private static var storedLastRequest: URLRequest?

    static var requestCount: Int { lock.lock(); defer { lock.unlock() }; return storedRequestCount }
    static var lastRequest: URLRequest? { lock.lock(); defer { lock.unlock() }; return storedLastRequest }

    static func reset(statusCode: Int, payload: Data) {
        lock.lock()
        storedStatusCode = statusCode
        storedPayload = payload
        storedRequestCount = 0
        storedLastRequest = nil
        lock.unlock()
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.lock.lock()
        Self.storedRequestCount += 1
        Self.storedLastRequest = request
        let statusCode = Self.storedStatusCode
        let payload = Self.storedPayload
        Self.lock.unlock()
        guard let url = request.url,
              let response = HTTPURLResponse(
                url: url,
                statusCode: statusCode,
                httpVersion: nil,
                headerFields: ["Content-Type": "application/json"],
              ) else {
            client?.urlProtocol(self, didFailWithError: CloudDeviceClientError.invalidResponse)
            return
        }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: payload)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

private final class RepositoryDiscoveryURLProtocol: URLProtocol {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var storedStatusCode = 200
    nonisolated(unsafe) private static var storedRequestCount = 0
    nonisolated(unsafe) private static var storedLastRequest: URLRequest?

    static var requestCount: Int { lock.lock(); defer { lock.unlock() }; return storedRequestCount }
    static var lastRequest: URLRequest? { lock.lock(); defer { lock.unlock() }; return storedLastRequest }
    static func reset(statusCode: Int) {
        lock.lock()
        storedStatusCode = statusCode
        storedRequestCount = 0
        storedLastRequest = nil
        lock.unlock()
    }
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.lock.lock()
        Self.storedRequestCount += 1
        Self.storedLastRequest = request
        let statusCode = Self.storedStatusCode
        Self.lock.unlock()
        guard let url = request.url, let response = HTTPURLResponse(url: url, statusCode: statusCode, httpVersion: nil, headerFields: ["Content-Type": "application/json"]) else {
            client?.urlProtocol(self, didFailWithError: CloudDeviceClientError.invalidResponse)
            return
        }
        let payload = statusCode == 200
            ? Data("{\"authority\":{\"authorityVersion\":1,\"authorityKind\":\"WORKSPACE_REPO_DISCOVERY\",\"authorityId\":\"authority-1\",\"workspaceId\":\"00000000-0000-0000-0000-000000000003\",\"deviceId\":\"00000000-0000-0000-0000-000000000001\",\"membershipId\":\"00000000-0000-0000-0000-000000000004\",\"projectionDigest\":\"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\",\"scope\":[\"repository:list\",\"repository:resolve\"],\"authorityRevision\":1,\"issuedAt\":\"2026-08-09T00:00:00.000Z\",\"expiresAt\":\"2026-08-09T00:05:00.000Z\"},\"projection\":{\"projectionVersion\":1,\"workspaceId\":\"00000000-0000-0000-0000-000000000003\",\"deviceId\":\"00000000-0000-0000-0000-000000000001\",\"membershipId\":\"00000000-0000-0000-0000-000000000004\",\"registryRevision\":1,\"projectionDigest\":\"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\",\"issuedAt\":\"2026-08-09T00:00:00.000Z\",\"expiresAt\":\"2026-08-09T00:05:00.000Z\",\"repositories\":[]}}".utf8)
            : Data("{\"error\":\"MEMBERSHIP_NOT_AUTHORIZED\"}".utf8)
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: payload)
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

private final class RepositoryBindingURLProtocol: URLProtocol {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var storedStatusCode = 201
    nonisolated(unsafe) private static var storedWorkspaceId = "00000000-0000-0000-0000-000000000003"
    nonisolated(unsafe) private static var storedAuthorityRevision = 8
    nonisolated(unsafe) private static var storedAuthorityKind = "DEVICE_DECLARED_REPOSITORY"
    nonisolated(unsafe) private static var storedRequestCount = 0
    nonisolated(unsafe) private static var storedLastRequest: URLRequest?

    static var requestCount: Int { lock.lock(); defer { lock.unlock() }; return storedRequestCount }
    static var lastRequest: URLRequest? { lock.lock(); defer { lock.unlock() }; return storedLastRequest }

    static func reset(statusCode: Int, workspaceId: String, authorityRevision: Int, authorityKind: String = "DEVICE_DECLARED_REPOSITORY") {
        lock.lock()
        storedStatusCode = statusCode
        storedWorkspaceId = workspaceId
        storedAuthorityRevision = authorityRevision
        storedAuthorityKind = authorityKind
        storedRequestCount = 0
        storedLastRequest = nil
        lock.unlock()
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.lock.lock()
        Self.storedRequestCount += 1
        Self.storedLastRequest = request
        let statusCode = Self.storedStatusCode
        let workspaceId = Self.storedWorkspaceId
        let authorityRevision = Self.storedAuthorityRevision
        let authorityKind = Self.storedAuthorityKind
        Self.lock.unlock()
        guard let url = request.url, let response = HTTPURLResponse(url: url, statusCode: statusCode, httpVersion: nil, headerFields: ["Content-Type": "application/json"]) else {
            client?.urlProtocol(self, didFailWithError: CloudDeviceClientError.invalidResponse)
            return
        }
        let payload = Data("{\"authorityVersion\":1,\"authorityKind\":\"\(authorityKind)\",\"bindingId\":\"00000000-0000-4000-8000-000000000010\",\"workspaceId\":\"\(workspaceId)\",\"membershipId\":\"00000000-0000-0000-0000-000000000004\",\"deviceId\":\"00000000-0000-0000-0000-000000000001\",\"repositoryId\":\"00000000-0000-4000-8000-000000000006\",\"canonicalAlias\":\"planloop\",\"locationRevision\":3,\"registryRevision\":7,\"authorityRevision\":\(authorityRevision),\"issuedAt\":\"2026-09-05T00:00:00.000Z\",\"expiresAt\":\"2099-09-05T00:05:00.000Z\"}".utf8)
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: payload)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

private final class EndpointRegistrationURLProtocol: URLProtocol {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var storedLastRequest: URLRequest?

    static var lastRequest: URLRequest? {
        lock.lock()
        defer { lock.unlock() }
        return storedLastRequest
    }

    static func reset() {
        lock.lock()
        storedLastRequest = nil
        lock.unlock()
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.lock.lock()
        Self.storedLastRequest = request
        Self.lock.unlock()
        guard let url = request.url,
              let response = HTTPURLResponse(
                  url: url,
                  statusCode: 200,
                  httpVersion: nil,
                  headerFields: ["Content-Type": "application/json"],
              ) else {
            client?.urlProtocol(self, didFailWithError: CloudDeviceClientError.invalidResponse)
            return
        }
        let payload = Data("{\"deviceId\":\"00000000-0000-0000-0000-000000000007\",\"endpointIdentity\":\"endpoint_identity_123456\",\"status\":\"ACTIVE\",\"revokedAt\":null}".utf8)
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: payload)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

private final class ApprovalURLProtocol: URLProtocol {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var storedStatusCode = 200
    nonisolated(unsafe) private static var storedRequestCount = 0
    nonisolated(unsafe) private static var storedLastRequest: URLRequest?

    static var requestCount: Int {
        lock.lock()
        defer { lock.unlock() }
        return storedRequestCount
    }

    static var lastRequest: URLRequest? {
        lock.lock()
        defer { lock.unlock() }
        return storedLastRequest
    }

    static func reset(statusCode: Int) {
        lock.lock()
        storedStatusCode = statusCode
        storedRequestCount = 0
        storedLastRequest = nil
        lock.unlock()
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.lock.lock()
        Self.storedRequestCount += 1
        Self.storedLastRequest = request
        let statusCode = Self.storedStatusCode
        Self.lock.unlock()

        guard let url = request.url,
              let response = HTTPURLResponse(
                  url: url,
                  statusCode: statusCode,
                  httpVersion: nil,
                  headerFields: ["Content-Type": "application/json"],
              ) else {
            client?.urlProtocol(self, didFailWithError: CloudDeviceClientError.invalidResponse)
            return
        }
        let payload = statusCode == 200
            ? Data("{\"requestId\":\"00000000-0000-0000-0000-000000000006\",\"deviceId\":\"00000000-0000-0000-0000-000000000007\",\"status\":\"ACTIVE\"}".utf8)
            : Data("{\"error\":\"MEMBERSHIP_NOT_AUTHORIZED\"}".utf8)
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: payload)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

private final class LockedTraceCollector: @unchecked Sendable {
    private let lock = NSLock()
    private var values: [CloudDeviceClientTraceEvent] = []

    func append(_ event: CloudDeviceClientTraceEvent) {
        lock.lock()
        values.append(event)
        lock.unlock()
    }

    var events: [CloudDeviceClientTraceEvent] {
        lock.lock()
        defer { lock.unlock() }
        return values
    }

    var rejectionDetails: [String] {
        events.filter { $0.stage == "cloud.request.rejected" }.map(\.detail)
    }
}

private final class TraceURLProtocol: URLProtocol {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var storedStatusCode = 403
    nonisolated(unsafe) private static var storedStatusCodes: [Int] = []
    nonisolated(unsafe) private static var storedPayload = Data("{\"error\":\"MEMBERSHIP_NOT_AUTHORIZED\"}".utf8)
    nonisolated(unsafe) private static var storedRequestCount = 0
    nonisolated(unsafe) private static var storedRequestBodies: [Data?] = []
    nonisolated(unsafe) private static var storedLastRequest: URLRequest?
    nonisolated(unsafe) private static var storedLastRequestBody: Data?

    static var requestCount: Int {
        lock.lock()
        defer { lock.unlock() }
        return storedRequestCount
    }

    static var lastRequest: URLRequest? {
        lock.lock()
        defer { lock.unlock() }
        return storedLastRequest
    }

    static var lastRequestBody: Data? {
        lock.lock()
        defer { lock.unlock() }
        return storedLastRequestBody
    }

    static var requestBodies: [Data?] {
        lock.lock()
        defer { lock.unlock() }
        return storedRequestBodies
    }

    static func reset(statusCode: Int, payload: Data) {
        lock.lock()
        storedStatusCode = statusCode
        storedStatusCodes = [statusCode]
        storedPayload = payload
        storedRequestCount = 0
        storedRequestBodies = []
        storedLastRequest = nil
        storedLastRequestBody = nil
        lock.unlock()
    }

    static func reset(statusCodes: [Int], payload: Data) {
        lock.lock()
        storedStatusCode = statusCodes.last ?? 403
        storedStatusCodes = statusCodes.isEmpty ? [storedStatusCode] : statusCodes
        storedPayload = payload
        storedRequestCount = 0
        storedRequestBodies = []
        storedLastRequest = nil
        storedLastRequestBody = nil
        lock.unlock()
    }

    private static func bodyData(for request: URLRequest) -> Data? {
        if let body = request.httpBody { return body }
        guard let stream = request.httpBodyStream else { return nil }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 1_024)
        while true {
            let count = stream.read(&buffer, maxLength: buffer.count)
            if count < 0 { return nil }
            if count == 0 { return data }
            data.append(buffer, count: count)
        }
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.lock.lock()
        Self.storedRequestCount += 1
        Self.storedLastRequest = request
        Self.storedLastRequestBody = Self.bodyData(for: request)
        Self.storedRequestBodies.append(Self.storedLastRequestBody)
        let statusIndex = min(Self.storedRequestCount - 1, Self.storedStatusCodes.count - 1)
        let statusCode = Self.storedStatusCodes.indices.contains(statusIndex) ? Self.storedStatusCodes[statusIndex] : Self.storedStatusCode
        let payload = Self.storedPayload
        Self.lock.unlock()

        guard let url = request.url,
              let response = HTTPURLResponse(
                  url: url,
                  statusCode: statusCode,
                  httpVersion: nil,
                  headerFields: ["Content-Type": "application/json"],
              ) else {
            client?.urlProtocol(self, didFailWithError: CloudDeviceClientError.invalidResponse)
            return
        }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: payload)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

private final class ExecutionAdmissionURLProtocol: URLProtocol {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var storedStatusCode = 200
    nonisolated(unsafe) private static var storedErrorPayload: [String: String]?
    nonisolated(unsafe) private static var storedRequestCount = 0
    nonisolated(unsafe) private static var storedLastRequest: URLRequest?
    nonisolated(unsafe) private static var storedLastRequestBody: Data?
    nonisolated(unsafe) private static var storedFirstRequestBody: Data?
    nonisolated(unsafe) private static var storedSuccessPayload: [String: Any]?

    static var requestCount: Int {
        lock.lock()
        defer { lock.unlock() }
        return storedRequestCount
    }

    static var lastRequest: URLRequest? {
        lock.lock()
        defer { lock.unlock() }
        return storedLastRequest
    }

    static var lastRequestBody: Data? {
        lock.lock()
        defer { lock.unlock() }
        return storedLastRequestBody
    }

    static var firstRequestBody: Data? {
        lock.lock()
        defer { lock.unlock() }
        return storedFirstRequestBody
    }

    static func reset(statusCode: Int = 200, errorPayload: [String: String]? = nil) {
        lock.lock()
        storedStatusCode = statusCode
        storedErrorPayload = errorPayload
        storedRequestCount = 0
        storedLastRequest = nil
        storedLastRequestBody = nil
        storedFirstRequestBody = nil
        storedSuccessPayload = nil
        lock.unlock()
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let bodyData: Data? = {
            if let body = request.httpBody { return body }
            guard let stream = request.httpBodyStream else { return nil }
            stream.open()
            defer { stream.close() }
            var data = Data()
            var buffer = [UInt8](repeating: 0, count: 1_024)
            while true {
                let count = stream.read(&buffer, maxLength: buffer.count)
                if count < 0 { return nil }
                if count == 0 { return data }
                data.append(buffer, count: count)
            }
        }()

        Self.lock.lock()
        Self.storedRequestCount += 1
        let requestCount = Self.storedRequestCount
        Self.storedLastRequest = request
        Self.storedLastRequestBody = bodyData
        if requestCount == 1 { Self.storedFirstRequestBody = bodyData }
        let statusCode = Self.storedStatusCode
        let errorPayload = Self.storedErrorPayload
        var successPayload = Self.storedSuccessPayload
        if successPayload == nil, let bodyData,
           let envelope = try? JSONSerialization.jsonObject(with: bodyData) as? [String: Any],
           let facts = envelope["facts"] as? [String: Any],
           let requestId = facts["requestId"] as? String,
           let deviceId = facts["deviceId"] as? String,
           let repositoryBindingId = facts["repositoryBindingId"] as? String,
           let expectedHead = facts["head"] as? String {
            let formatter = ISO8601DateFormatter()
            formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            let now = Date()
            let executionRunId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
            successPayload = [
                "contractVersion": 1,
                "messageType": "execution.admission.result",
                "requestId": requestId,
                "executionRunId": executionRunId,
                "writerLease": [
                    "contractVersion": 1,
                    "messageType": "writer.lease",
                    "leaseId": "ffffffff-ffff-4fff-8fff-ffffffffffff",
                    "ownerId": deviceId,
                    "repositoryBindingId": repositoryBindingId,
                    "executionRunId": executionRunId,
                    "scopeDigest": String(repeating: "d", count: 64),
                    "expectedHead": expectedHead,
                    "allowedRelativePaths": ["src/example.ts"],
                    "issuedAt": formatter.string(from: now.addingTimeInterval(-1)),
                    "expiresAt": formatter.string(from: now.addingTimeInterval(900)),
                    "renewBy": formatter.string(from: now.addingTimeInterval(720)),
                    "epoch": 1,
                    "fencingToken": 1,
                ],
                "scopeApprovalId": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
                "scopeDigest": String(repeating: "d", count: 64),
                "reused": false,
            ]
            Self.storedSuccessPayload = successPayload
        }
        Self.lock.unlock()

        guard let url = request.url,
              let response = HTTPURLResponse(
                  url: url,
                  statusCode: statusCode,
                  httpVersion: nil,
                  headerFields: ["Content-Type": "application/json"],
              ) else {
            client?.urlProtocol(self, didFailWithError: CloudDeviceClientError.invalidResponse)
            return
        }
        var responsePayload: [String: Any]
        if let errorPayload {
            responsePayload = errorPayload
        } else if var successPayload {
            successPayload["reused"] = requestCount > 1
            responsePayload = successPayload
        } else {
            client?.urlProtocol(self, didFailWithError: CloudDeviceClientError.invalidResponse)
            return
        }
        guard let payload = try? JSONSerialization.data(withJSONObject: responsePayload) else {
            client?.urlProtocol(self, didFailWithError: CloudDeviceClientError.invalidResponse)
            return
        }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: payload)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

private final class AdmissionRecordingIdentity: DeviceProofSigner, @unchecked Sendable {
    private let lock = NSLock()
    private var storedSignedBytes: [Data] = []

    var signedBytes: [Data] {
        lock.lock()
        defer { lock.unlock() }
        return storedSignedBytes
    }

    func publicKeyPEM() throws -> String { "admission-test-public-key" }

    func sign(_ data: Data) throws -> String {
        lock.lock()
        storedSignedBytes.append(data)
        lock.unlock()
        return String(repeating: "A", count: 86)
    }
}

private final class AsyncCloudIdentity: DeviceProofSigner, AsyncDeviceProofSigner, @unchecked Sendable {
    var syncPublicKeyCount = 0
    var syncSignCount = 0
    var asyncPublicKeyCount = 0
    var asyncSignCount = 0

    func publicKeyPEM() throws -> String {
        syncPublicKeyCount += 1
        return "sync-public-key"
    }

    func sign(_ data: Data) throws -> String {
        syncSignCount += 1
        return "sync-signature"
    }

    func publicKeyPEMAsync() async throws -> String {
        asyncPublicKeyCount += 1
        return "async-public-key"
    }

    func signAsync(_ data: Data) async throws -> String {
        asyncSignCount += 1
        return "async-signature"
    }
}

private extension WriterLeaseNoChangeObservationFactsV1 {
    func reissuedForNoChangeClosure(requestId: String, nonce: String, issuedAt: String) -> Self {
        Self(
            organizationId: organizationId,
            workspaceId: workspaceId,
            sessionId: sessionId,
            deviceId: deviceId,
            intentId: intentId,
            repositoryId: repositoryId,
            goalId: goalId,
            goalVersionId: goalVersionId,
            repositoryBindingId: repositoryBindingId,
            branch: branch,
            head: head,
            statusDigest: statusDigest,
            worktreeIdentity: worktreeIdentity,
            requestId: requestId,
            nonce: nonce,
            issuedAt: issuedAt,
            engineeringExecutionJobId: engineeringExecutionJobId,
            executionRunId: executionRunId,
            writerLeaseId: writerLeaseId,
            writerEpoch: writerEpoch,
            writerFencingToken: writerFencingToken,
            writerLeaseDigest: writerLeaseDigest,
            expectedHead: expectedHead,
            terminalProofDigest: terminalProofDigest,
            terminalStatus: terminalStatus,
            terminalChangedPathsDigest: terminalChangedPathsDigest,
            terminalWorkspaceObservationDigest: terminalWorkspaceObservationDigest,
            sourceStatus: sourceStatus,
        )
    }
}
