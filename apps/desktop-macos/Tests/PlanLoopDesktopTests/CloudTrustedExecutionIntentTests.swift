import Foundation
import Testing
import CryptoKit
@testable import PlanLoopDesktop

@Suite(.serialized)
struct CloudTrustedExecutionIntentTests {
    private let requestId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
    private let bearer = "TRUSTED_INTENT_BEARER_CANARY_0123456789"

    @Test
    func readsCloudProjectionWithExactNoStoreRouteAndNeverLeaksBearer() async throws {
        TrustedExecutionIntentURLProtocol.reset(payload: Self.payload(requestId: requestId))
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [TrustedExecutionIntentURLProtocol.self]
        let trace = TrustedIntentTraceCollector()
        let client = CloudDeviceClient(
            baseURL: URL(string: "https://cloud.example")!,
            session: URLSession(configuration: configuration),
            identity: TrustedIntentTestIdentity(),
        )
        client.setTraceHandler { event in trace.append(event) }

        let paths = ["Sources/Feature.swift", "Tests/FeatureTests.swift"]
        let response = try await client.fetchTrustedExecutionIntent(
            accessToken: bearer,
            requestId: requestId,
            requestedPaths: paths,
        )

        #expect(response.requestId == requestId)
        #expect(response.directiveIntent.operationClass == "SOURCE_MUTATION")
        #expect(response.capabilityPolicyV2.sessionId == "99999999-9999-4999-8999-999999999999")
        #expect(response.allowsSourceMutation())
        #expect(TrustedExecutionIntentURLProtocol.requestCount == 1)
        let request = try #require(TrustedExecutionIntentURLProtocol.lastRequest)
        #expect(request.httpMethod == "POST")
        #expect(request.url?.path == "/v1/execution-admissions/\(requestId)/trusted-intent")
        #expect(request.url?.query == nil)
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer \(bearer)")
        #expect(request.value(forHTTPHeaderField: "Cache-Control") == "no-store")
        #expect(request.url?.absoluteString.contains(bearer) == false)
        let body = try #require(readBody(request))
        let object = try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
        #expect(Set(object.keys) == Set(["requestedPaths"]))
        #expect(object["requestedPaths"] as? [String] == paths)
        #expect(String(decoding: body, as: UTF8.self).contains(bearer) == false)
        #expect(trace.events.map(\.detail).joined(separator: "\n").contains(bearer) == false)
    }

    @Test
    func rejectsUnknownNestedProjectionField() async throws {
        var payload = try #require(JSONSerialization.jsonObject(with: Self.payload(requestId: requestId)) as? [String: Any])
        var intent = try #require(payload["directiveIntent"] as? [String: Any])
        intent["authorityToken"] = "must-not-be-accepted"
        payload["directiveIntent"] = intent
        TrustedExecutionIntentURLProtocol.reset(payload: try JSONSerialization.data(withJSONObject: payload))
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [TrustedExecutionIntentURLProtocol.self]
        let client = CloudDeviceClient(
            baseURL: URL(string: "https://cloud.example")!,
            session: URLSession(configuration: configuration),
            identity: TrustedIntentTestIdentity(),
        )

        do {
            _ = try await client.fetchTrustedExecutionIntent(
                accessToken: bearer,
                requestId: requestId,
                requestedPaths: ["Sources/Feature.swift"],
            )
            Issue.record("unknown nested trusted-intent field unexpectedly decoded")
        } catch let error as CloudDeviceClientError {
            guard case .invalidResponse = error else {
                Issue.record("unexpected error while rejecting unknown field")
                return
            }
        }
    }

    @Test
    func freshCapabilityPolicyMustExplicitlyAllowSourceMutation() throws {
        let allowed = try JSONDecoder().decode(
            DesktopTrustedExecutionIntentReadback.self,
            from: Self.payload(requestId: requestId),
        )
        #expect(allowed.allowsSourceMutation())

        let denied = try JSONDecoder().decode(
            DesktopTrustedExecutionIntentReadback.self,
            from: Self.payload(requestId: requestId, sourceMutationEffect: "DENY"),
        )
        #expect(!denied.allowsSourceMutation())
    }

    @Test
    func compilesValidatedOwnerIntentToExactBridgeV2ExecuteEnvelope() throws {
        let now = Date()
        let authority = DesktopExecutionAdmissionBindingTests.authorityForTrustedIntent()
        let workStatus = DesktopExecutionAdmissionBindingTests.ownerReadback(authority: authority, now: now)
        let owner = try #require(DesktopCompanionOwnerBinding(authority: authority, readback: workStatus, now: now))
        let cloudAdmission = try DesktopExecutionAdmissionBindingTests.admissionReadback(
            now: now,
            leaseRepositoryBindingId: authority.goalRepoBindingId!,
            leaseOwnerId: authority.deviceId,
        )
        let admission = try #require(DesktopExecutionAdmissionBinding(
            ownerBinding: owner,
            readback: cloudAdmission,
            now: now,
        ))
        let readback = try JSONDecoder().decode(
            DesktopTrustedExecutionIntentReadback.self,
            from: Self.payload(requestId: cloudAdmission.requestId),
        )
        let projection = try DesktopDirectiveRequestV2.compile(
            readback: readback,
            ownerBinding: owner,
            admission: admission,
            requestedPaths: ["Sources/Feature.swift", "Tests/FeatureTests.swift"],
            now: now,
            requestId: UUID(uuidString: "01234567-89ab-4cde-8fab-0123456789ab")!,
            correlationId: UUID(uuidString: "fedcba98-7654-4321-8abc-fedcba987654")!,
        )
        let envelope = projection.bridgeEnvelope

        #expect(Set(envelope.keys) == Set([
            "contractVersion", "messageType", "messageId", "correlationId", "idempotencyKey",
            "issuedAt", "expiresAt", "timeoutMs", "identity", "directive", "operationClass",
            "allowedRelativePaths", "expectedHead", "requiredCapabilities", "parameters",
        ]))
        #expect(envelope["contractVersion"] as? Int == 2)
        #expect(envelope["directive"] as? String == "EXECUTE")
        #expect(envelope["operationClass"] as? String == "SOURCE_MUTATION")
        #expect(envelope["allowedRelativePaths"] as? [String] == ["Sources/Feature.swift", "Tests/FeatureTests.swift"])
        #expect(envelope["expectedHead"] as? String == String(repeating: "c", count: 40))
        let identity = try #require(envelope["identity"] as? [String: Any])
        #expect(Set(identity.keys) == Set([
            "workspaceId", "sessionId", "executionRunId", "goalVersionId", "planVersionId",
            "repositoryBindingId", "authorityRevision",
        ]))
        #expect(identity["executionRunId"] as? String == cloudAdmission.executionRunId)
        #expect(identity["planVersionId"] as? String == "cccccccc-cccc-4ccc-8ccc-cccccccccccc")
        let parameters = try #require(envelope["parameters"] as? [String: Any])
        #expect(Set(parameters.keys) == Set(["action"]))
        #expect(parameters["action"] as? String == "Implement the approved feature")
        let encoded = String(decoding: try JSONSerialization.data(withJSONObject: envelope), as: UTF8.self).lowercased()
        #expect(encoded.contains("verified") == false)
        #expect(encoded.contains("bearer") == false)
        #expect(encoded.contains("accessToken") == false)
        #expect(encoded.contains("capabilityToken") == false)
    }

    @Test
    func compilesCloseoutOnlyWhenCloudProvidesTheBoundGoalDag() throws {
        let now = Date()
        let authority = DesktopExecutionAdmissionBindingTests.authorityForTrustedIntent()
        let workStatus = DesktopExecutionAdmissionBindingTests.ownerReadback(authority: authority, now: now)
        let owner = try #require(DesktopCompanionOwnerBinding(authority: authority, readback: workStatus, now: now))
        let cloudAdmission = try DesktopExecutionAdmissionBindingTests.admissionReadback(
            now: now,
            leaseRepositoryBindingId: authority.goalRepoBindingId!,
            leaseOwnerId: authority.deviceId,
        )
        let admission = try #require(DesktopExecutionAdmissionBinding(ownerBinding: owner, readback: cloudAdmission, now: now))
        let readback = try JSONDecoder().decode(
            DesktopTrustedExecutionIntentReadback.self,
            from: Self.payload(requestId: cloudAdmission.requestId, includeContinuationAuthority: true),
        )
        #expect(readback.directiveIntent.continuationAuthority?.goalDagCompilerInput?.isValid(maximumPayloadBytes: 1_048_576) == true)

        let projection = try DesktopDirectiveRequestV2.compile(
            readback: readback,
            ownerBinding: owner,
            admission: admission,
            requestedPaths: ["Sources/Feature.swift", "Tests/FeatureTests.swift"],
            directive: .continueCloseout,
            now: now,
        )
        #expect(projection.bridgeEnvelope["directive"] as? String == "CONTINUE_CLOSEOUT")

        var pausedEvent: [String: Any] = [
            "contractVersion": 1,
            "parentRequestId": projection.messageId,
            "correlationId": projection.correlationId,
            "executionRunId": projection.executionRunId,
            "leaseId": admission.writerLease.leaseId,
            "fencingToken": admission.writerLease.fencingToken,
            "eventType": "PROGRESS",
            "status": "PAUSED",
            "safeError": ["code": "EXTERNAL_DEPENDENCY", "retryable": true],
        ]
        #expect(projection.canReevaluateCloseout(event: pausedEvent, admission: admission, now: now))
        var waiting = DesktopStore.AutomaticCloseoutDispatch(request: projection, semanticRevision: 5)
        waiting.recordPause(pausedEvent, sequence: 0, now: now)
        #expect(!waiting.canResume(at: 5, now: now.addingTimeInterval(2)))
        #expect(waiting.canResume(at: 6, now: now.addingTimeInterval(2)))
        var transient = pausedEvent
        transient["safeError"] = ["code": "INTERNAL_RETRYABLE", "retryable": true, "retryAfterMs": 1_000]
        #expect(projection.canReevaluateCloseout(event: transient, admission: admission, now: now))
        waiting.recordPause(transient, sequence: 1, now: now)
        #expect(!waiting.canResume(at: 5, now: now))
        #expect(!waiting.canResume(at: 4, now: now.addingTimeInterval(2)))
        #expect(waiting.canResume(at: 5, now: now.addingTimeInterval(2)))
        #expect(!waiting.canResume(at: 6, now: now.addingTimeInterval(61)))
        waiting.usedPreflightRetry = true
        waiting.recordPause(transient, sequence: 2, now: now)
        #expect(!waiting.canResume(at: 5, now: now.addingTimeInterval(2)))
        #expect(waiting.canResume(at: 6, now: now.addingTimeInterval(2)))
        transient["safeError"] = ["code": "INTERNAL_RETRYABLE", "retryable": true]
        #expect(!projection.canReevaluateCloseout(event: transient, admission: admission, now: now))

        var delayedRetry = DesktopStore.AutomaticCloseoutDispatch(request: projection, semanticRevision: 5)
        delayedRetry.recordPause(transient, sequence: 3, now: now)
        delayedRetry.expiredPreflightRetry = true
        #expect(delayedRetry.canResume(at: 5, now: now.addingTimeInterval(61)))
        #expect(!delayedRetry.canResume(at: 4, now: now.addingTimeInterval(61)))
        delayedRetry.usedPreflightRetry = true
        #expect(!delayedRetry.canResume(at: 5, now: now.addingTimeInterval(61)))
        #expect(!projection.canReevaluateCloseout(event: pausedEvent, admission: admission, now: now.addingTimeInterval(61)))
        pausedEvent["fencingToken"] = admission.writerLease.fencingToken + 1
        #expect(!projection.canReevaluateCloseout(event: pausedEvent, admission: admission, now: now))
        pausedEvent["fencingToken"] = admission.writerLease.fencingToken
        pausedEvent["safeError"] = ["code": "EXTERNAL_DEPENDENCY", "retryable": false]
        #expect(!projection.canReevaluateCloseout(event: pausedEvent, admission: admission, now: now))

        let paths = projection.requestedPaths
        let rootProjection = try DesktopDirectiveRequestV2.compile(
            readback: readback, ownerBinding: owner, admission: admission, requestedPaths: paths, now: now,
        )
        #expect(rootProjection.directive == .execute)
        #expect(throws: DesktopDirectiveRequestV2Error.trustedIntentInvalid) {
            try DesktopDirectiveRequestV2.compile(
                readback: readback, ownerBinding: owner, admission: admission,
                requestedPaths: paths, requiresSuccessorLineage: true, now: now,
            )
        }

        var envelope = try #require(JSONSerialization.jsonObject(
            with: Self.payload(requestId: cloudAdmission.requestId, includeContinuationAuthority: true),
        ) as? [String: Any])
        var intent = try #require(envelope["directiveIntent"] as? [String: Any])
        var continuation = try #require(intent["continuationAuthority"] as? [String: Any])
        continuation["successorLineageV1"] = continuation["goalDagCompilerInput"]
        intent["continuationAuthority"] = continuation
        envelope["directiveIntent"] = intent
        let successor = try JSONDecoder().decode(
            DesktopTrustedExecutionIntentReadback.self, from: JSONSerialization.data(withJSONObject: envelope),
        )
        let successorProjection = try DesktopDirectiveRequestV2.compile(
            readback: successor, ownerBinding: owner, admission: admission,
            requestedPaths: paths, requiresSuccessorLineage: true, now: now,
        )
        #expect(successorProjection.directive == .continueCloseout)
        #expect(successorProjection.executionRunId == admission.writerLease.executionRunId)
        #expect(successorProjection.requestedPaths == paths)
        #expect(throws: DesktopDirectiveRequestV2Error.trustedIntentInvalid) {
            try DesktopDirectiveRequestV2.compile(
                readback: successor, ownerBinding: owner, admission: admission,
                requestedPaths: paths, directive: .execute, now: now,
            )
        }

        let withoutDag = try JSONDecoder().decode(
            DesktopTrustedExecutionIntentReadback.self,
            from: Self.payload(requestId: cloudAdmission.requestId),
        )
        #expect(throws: DesktopDirectiveRequestV2Error.trustedIntentInvalid) {
            try DesktopDirectiveRequestV2.compile(
                readback: withoutDag,
                ownerBinding: owner,
                admission: admission,
                requestedPaths: ["Sources/Feature.swift", "Tests/FeatureTests.swift"],
                directive: .continueCloseout,
                now: now,
            )
        }
    }

    @Test
    @MainActor
    func desktopOwnerWireProjectionPreservesTheCloudContinuationEnvelope() throws {
        let readback = try JSONDecoder().decode(
            DesktopTrustedExecutionIntentReadback.self,
            from: Self.payload(requestId: requestId, includeContinuationAuthority: true),
        )
        let wire = try DesktopStore.trustedIntentWireObject(readback.directiveIntent)
        let continuation = try #require(wire["continuationAuthority"] as? [String: Any])
        let dag = try #require(continuation["goalDagCompilerInput"] as? [String: Any])
        #expect(dag["contractVersion"] as? Int == 1)
        #expect(dag["payloadDigest"] as? String == readback.directiveIntent.continuationAuthority?.goalDagCompilerInput?.payloadDigest)
        #expect(dag["payloadBase64"] as? String == readback.directiveIntent.continuationAuthority?.goalDagCompilerInput?.payloadBase64)
        #expect(wire["approvedRelativePaths"] == nil, "the Desktop still reconstructs approved scope from the admitted lease")
    }

    @Test
    func v2ProjectionFailsClosedWhenFreshPolicyDeniesLocalSourceWrite() throws {
        let now = Date()
        let authority = DesktopExecutionAdmissionBindingTests.authorityForTrustedIntent()
        let owner = try #require(DesktopCompanionOwnerBinding(
            authority: authority,
            readback: DesktopExecutionAdmissionBindingTests.ownerReadback(authority: authority, now: now),
            now: now,
        ))
        let cloudAdmission = try DesktopExecutionAdmissionBindingTests.admissionReadback(
            now: now,
            leaseRepositoryBindingId: authority.goalRepoBindingId!,
            leaseOwnerId: authority.deviceId,
        )
        let admission = try #require(DesktopExecutionAdmissionBinding(ownerBinding: owner, readback: cloudAdmission, now: now))
        let denied = try JSONDecoder().decode(
            DesktopTrustedExecutionIntentReadback.self,
            from: Self.payload(requestId: cloudAdmission.requestId, sourceMutationEffect: "DENY"),
        )

        #expect(throws: DesktopDirectiveRequestV2Error.trustedIntentInvalid) {
            try DesktopDirectiveRequestV2.compile(
                readback: denied,
                ownerBinding: owner,
                admission: admission,
                requestedPaths: ["Sources/Feature.swift", "Tests/FeatureTests.swift"],
                now: now,
            )
        }
    }

    static func payload(requestId: String, sourceMutationEffect: String = "ALLOW", includeContinuationAuthority: Bool = false) -> Data {
        let now = Date()
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let issuedAt = formatter.string(from: now.addingTimeInterval(-5))
        let expiresAt = formatter.string(from: now.addingTimeInterval(300))
        let policyBinding: [String: Any] = [
            "workspaceId": "22222222-2222-4222-8222-222222222222",
            "sessionId": "99999999-9999-4999-8999-999999999999",
            "deviceId": "66666666-6666-4666-8666-666666666666",
            "repositoryId": "77777777-7777-4777-8777-777777777777",
            "goalRef": "88888888-8888-4888-8888-888888888888",
        ]
        let capabilityPolicyV2: [String: Any] = [
            "snapshotVersion": 2,
            "sessionId": policyBinding["sessionId"]!,
            "workspaceId": policyBinding["workspaceId"]!,
            "deviceId": policyBinding["deviceId"]!,
            "repositoryId": policyBinding["repositoryId"]!,
            "canonicalAlias": "planloop",
            "canonicalRepoPathHash": String(repeating: "b", count: 64),
            "locationRevision": 1,
            "registryRevision": 1,
            "activeGoalRef": policyBinding["goalRef"]!,
            "authorityRevision": 7,
            "defaultEffect": "DENY",
            "capabilities": [[
                "capabilityId": "LOCAL_SOURCE_WRITE",
                "effect": sourceMutationEffect,
                "binding": policyBinding,
                "authorityRevision": 7,
                "issuedAt": issuedAt,
                "expiresAt": expiresAt,
            ]],
            "issuedAt": issuedAt,
            "expiresAt": expiresAt,
        ]
        let request: [String: Any] = [
            "goal": "33333333-3333-4333-8333-333333333333",
            "action": "Implement the approved feature",
            "scope": ["Sources/Feature.swift", "Tests/FeatureTests.swift"],
            "source": "USER",
            "authority": [
                "kind": "USER_DELEGATION",
                "authorityRef": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
                "verified": true,
            ],
        ]
        var intent: [String: Any] = [
            "organizationId": "11111111-1111-4111-8111-111111111111",
            "workspaceId": "22222222-2222-4222-8222-222222222222",
            "goalId": "33333333-3333-4333-8333-333333333333",
            "goalVersionId": "44444444-4444-4444-8444-444444444444",
            "planVersionId": "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
            "repositoryBindingId": "55555555-5555-4555-8555-555555555555",
            "executionRunId": "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
            "writerLeaseId": "ffffffff-ffff-4fff-8fff-ffffffffffff",
            "scopeApprovalId": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            "scopeDigest": String(repeating: "d", count: 64),
            "expectedHead": String(repeating: "c", count: 40),
            "approvedRelativePaths": ["Sources/Feature.swift", "Tests/FeatureTests.swift"],
            "requestedPaths": ["Sources/Feature.swift", "Tests/FeatureTests.swift"],
            "action": "Implement the approved feature",
            "operationClass": "SOURCE_MUTATION",
            "executionRequest": request,
        ]
        if includeContinuationAuthority {
            let compilerInput = Data("{}".utf8)
            let compilerDigest = SHA256.hash(data: compilerInput).map { String(format: "%02x", $0) }.joined()
            intent["continuationAuthority"] = [
                "contractVersion": 1,
                "approvedByUserId": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
                "approvedAt": issuedAt,
                "goalVersionId": "44444444-4444-4444-8444-444444444444",
                "goalVersionDigest": String(repeating: "a", count: 64),
                "acceptanceCriteria": [["criterionId": "claim-1", "required": true]],
                "goalDagCompilerInput": [
                    "contractVersion": 1,
                    "payloadDigest": compilerDigest,
                    "payloadBase64": compilerInput.base64EncodedString(),
                ],
            ]
        }
        return try! JSONSerialization.data(withJSONObject: [
            "contractVersion": 1,
            "messageType": "trusted.execution.intent",
            "requestId": requestId,
            "directiveIntent": intent,
            "capabilityPolicyV2": capabilityPolicyV2,
        ])
    }

    private func readBody(_ request: URLRequest) -> Data? {
        if let body = request.httpBody { return body }
        guard let stream = request.httpBodyStream else { return nil }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4_096)
        while stream.hasBytesAvailable {
            let count = stream.read(&buffer, maxLength: buffer.count)
            if count <= 0 { break }
            data.append(contentsOf: buffer.prefix(count))
        }
        return data
    }
}

private struct TrustedIntentTestIdentity: DeviceProofSigner {
    func publicKeyPEM() throws -> String { "test-public-key" }
    func sign(_ data: Data) throws -> String { "test-signature" }
}

private final class TrustedIntentTraceCollector: @unchecked Sendable {
    private let lock = NSLock()
    private var storedEvents: [CloudDeviceClientTraceEvent] = []

    func append(_ event: CloudDeviceClientTraceEvent) {
        lock.lock()
        storedEvents.append(event)
        lock.unlock()
    }

    var events: [CloudDeviceClientTraceEvent] {
        lock.lock()
        defer { lock.unlock() }
        return storedEvents
    }
}

private final class TrustedExecutionIntentURLProtocol: URLProtocol {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var storedPayload = Data()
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

    static func reset(payload: Data) {
        lock.lock()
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
        let payload = Self.storedPayload
        Self.lock.unlock()
        let response = HTTPURLResponse(
            url: request.url!,
            statusCode: 200,
            httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": "application/json"],
        )!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: payload)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}
