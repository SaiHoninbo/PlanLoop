import CryptoKit
import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite(.serialized)
struct GenesisAdmissionTests {
    @Test
    func canonicalProofKnownAnswerMatchesCloudStableJsonContract() throws {
        let input = makeInput()
        let proof = try GenesisProofCanonicalizer.proofBytes(for: input)
        #expect(proof.base64EncodedString() == "eyJicmFuY2giOiJtYWluIiwiY2Fub25pY2FsUmVtb3RlSWRlbnRpdHkiOiJodHRwczovL2dpdGh1Yi5jb20vZXhhbXBsZS9wbGFubG9vcC5naXQiLCJkZXZpY2VJZCI6IjU1NTU1NTU1LTU1NTUtNDU1NS04NTU1LTU1NTU1NTU1NTU1NSIsImRldmljZVJlcG9zaXRvcnlMb2NhdGlvbklkIjoiNzc3Nzc3NzctNzc3Ny00Nzc3LTg3NzctNzc3Nzc3Nzc3Nzc3IiwiZGV2aWNlUmVwb3NpdG9yeUxvY2F0aW9uUmV2aXNpb24iOjMsImRldmljZVJlcG9zaXRvcnlPYnNlcnZlZEF0IjoiMjAyNi0wOS0wNVQwMDowMDowMC4wMDBaIiwiZGV2aWNlUmVwb3NpdG9yeVBhdGhEaWdlc3QiOiIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyIiwiZXhwZWN0ZWRBdXRob3JpdHlSZXZpc2lvbiI6NywiZ29hbENvbnRyYWN0UGF5bG9hZCI6eyJhY2NlcHRhbmNlQ3JpdGVyaWEiOlt7ImNyaXRlcmlvbklkIjoiY3JpdGVyaW9uLTEiLCJkZXNjcmlwdGlvbiI6IlRoZSBHZW5lc2lzIGNoYWluIGlzIGFjdGl2ZSIsInJlcXVpcmVkIjp0cnVlLCJ2ZXJpZmljYXRpb24iOnsiZXhwZWN0ZWRSZXN1bHQiOnsic3RhdHVzIjoiQUNUSVZFIn0sImZyZWVGb3JtQ29tbWFuZCI6ZmFsc2UsInR5cGVkUGFyYW1ldGVycyI6eyJzY29wZSI6IndvcmtzcGFjZSJ9LCJ2ZXJpZmllcklkIjoiZGVza3RvcC5nZW5lc2lzIiwidmVyaWZpZXJQb2xpY3lWZXJzaW9uIjoicG9saWN5LTEiLCJ2ZXJpZmllclZlcnNpb24iOiIxLjAuMCJ9fV0sImNvbnN0cmFpbnRzIjpbInJlYWRvbmx5LXNvdXJjZS1ldmlkZW5jZSJdLCJub25Hb2FscyI6WyJwcm92aWRlci1hZG9wdGlvbiJdLCJvYmplY3RpdmUiOiJDcmVhdGUgdGhlIGZpcnN0IEdvYWwiLCJzdG9wQ29uZGl0aW9ucyI6WyJhdXRob3JpdHktbWlzbWF0Y2giXSwidmVyaWZpY2F0aW9uUG9saWN5Ijp7Im1vZGUiOiJzdHJpY3QifX0sImdvYWxDb250cmFjdFNjaGVtYVZlcnNpb24iOjEsImdvYWxSZWYiOiJnb2FsL2dlbmVzaXMtMSIsImluaGVyaXRlZEhlYWQiOiJhYmNkZWYxMjM0NTY3ODkwIiwiaW5oZXJpdGVkU3RhdHVzRGlnZXN0IjoiMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMSIsIm1lbWJlcnNoaXBJZCI6IjY2NjY2NjY2LTY2NjYtNDY2Ni04NjY2LTY2NjY2NjY2NjY2NiIsIm9wZXJhdGlvbklkIjoiODg4ODg4ODgtODg4OC00ODg4LTg4ODgtODg4ODg4ODg4ODg4Iiwib3JnYW5pemF0aW9uSWQiOiIxMTExMTExMS0xMTExLTQxMTEtODExMS0xMTExMTExMTExMTEiLCJwcm9vZklzc3VlZEF0IjoiMjAyNi0wOS0wNVQwMDowMDowMS4wMDBaIiwicHJvb2ZOb25jZSI6ImdlbmVzaXMtbm9uY2UtMSIsInByb29mUmVxdWVzdElkIjoiOTk5OTk5OTktOTk5OS00OTk5LTg5OTktOTk5OTk5OTk5OTk5IiwicmVwb3NpdG9yeUlkIjoiMzMzMzMzMzMtMzMzMy00MzMzLTgzMzMtMzMzMzMzMzMzMzMzIiwic2Vzc2lvbklkIjoiNDQ0NDQ0NDQtNDQ0NC00NDQ0LTg0NDQtNDQ0NDQ0NDQ0NDQ0Iiwid29ya3NwYWNlSWQiOiIyMjIyMjIyMi0yMjIyLTQyMjItODIyMi0yMjIyMjIyMjIyMjIifQ==")
        #expect(hexDigest(proof) == "7479c3fa0a21e04bfb05d8fdaa7d09ceffe8dc87ae94fe7e3c7f6565c3bd0b4b")
    }

    @Test
    func canonicalNumbersMatchEcmaJsonStringifyBoundaries() throws {
        let vectors: [(Double, String)] = [
            (0.0, "0"),
            (-0.0, "0"),
            (1.0, "1"),
            (-1.0, "-1"),
            (1.25, "1.25"),
            (-12.5, "-12.5"),
            (1e-7, "1e-7"),
            (1e-6, "0.000001"),
            (1e20, "100000000000000000000"),
            (1e21, "1e+21"),
            (1.2345678901234567, "1.2345678901234567"),
            (Double.pi, "3.141592653589793"),
        ]

        for (value, expected) in vectors {
            #expect(try GenesisProofCanonicalizer.canonicalNumber(value) == expected)
        }
    }

    @Test
    func nestedNumericContractProofMatchesCloudStableJsonContract() throws {
        let payload = GoalContractPayload(
            objective: "Create the first Goal",
            acceptanceCriteria: [
                GoalAcceptanceCriterion(
                    criterionId: "criterion-numeric",
                    description: "Numeric values remain byte stable",
                    required: true,
                    verification: GoalVerificationContract(
                        verifierId: "desktop.genesis",
                        verifierVersion: "1.0.0",
                        verifierPolicyVersion: "policy-1",
                        typedParameters: [
                            "tiny": .number(1e-7),
                            "micro": .number(1e-6),
                            "large": .number(1e20),
                            "huge": .number(1e21),
                            "nested": .array([
                                .number(-0.0),
                                .object(["pi": .number(Double.pi)]),
                            ]),
                        ],
                        expectedResult: [
                            "values": .array([.number(0.5), .number(-12.5)]),
                        ],
                    ),
                ),
            ],
            constraints: ["readonly-source-evidence"],
            nonGoals: ["provider-adoption"],
            stopConditions: ["authority-mismatch"],
            verificationPolicy: ["threshold": .number(1.2345678901234567)],
        )
        let proof = try GenesisProofCanonicalizer.proofBytes(for: makeInput(goalContractPayload: payload))
        #expect(hexDigest(proof) == "acb3c98b30e618318a01d2c3ed49f2a960a39b3d8936ff4d180abcaf4107f79c")
    }

    @Test
    func buildsSignedZeroToOneRequestWithMatchingDigests() throws {
        let input = makeInput()
        let client = CloudDeviceClient(
            baseURL: URL(string: "https://cloud.example")!,
            identity: GenesisTestSigner(),
        )
        let request = try client.makeInitialGenesisRequest(accessToken: "human-token", input: input)
        let body = try #require(try JSONSerialization.jsonObject(with: request.httpBody ?? Data()) as? [String: Any])
        #expect(request.url?.path == "/v1/genesis")
        #expect(request.httpMethod == "POST")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer human-token")
        #expect(body["goalRef"] as? String == "goal/genesis-1")
        #expect(body["goalContractSchemaVersion"] as? Int == 1)
        #expect(body["goalId"] == nil)
        #expect(body["providerGoalId"] == nil)

        let expectedProof = try GenesisProofCanonicalizer.proofBytes(for: input)
        let expectedProofDigest = hexDigest(expectedProof)
        #expect(body["deviceProofDigest"] as? String == expectedProofDigest)
        let signature = try #require(body["deviceKeySignature"] as? String)
        #expect(signature.count == 86)
        let signedBody = GenesisAdmissionRequestBody(
            input: input,
            deviceProofDigest: expectedProofDigest,
            deviceKeySignature: signature,
        )
        let expectedRequestDigest = hexDigest(try GenesisProofCanonicalizer.requestBytes(for: signedBody))
        #expect(body["requestDigest"] as? String == expectedRequestDigest)
    }

    @Test
    func deviceEd25519SignatureVerifiesAgainstTheCanonicalProof() throws {
        let input = makeInput()
        let signer = RealGenesisTestSigner()
        let client = CloudDeviceClient(baseURL: URL(string: "https://cloud.example")!, identity: signer)
        let request = try client.makeInitialGenesisRequest(accessToken: "human-token", input: input)
        let body = try #require(try JSONSerialization.jsonObject(with: request.httpBody ?? Data()) as? [String: Any])
        let encodedSignature = try #require(body["deviceKeySignature"] as? String)
        let signature = try #require(Data(base64URL: encodedSignature))
        let proof = try GenesisProofCanonicalizer.proofBytes(for: input)
        #expect(signer.publicKey.isValidSignature(signature, for: proof))
    }

    @Test
    func acceptsCreatedAndIdempotentReplayResponses() async throws {
        let input = makeInput()
        let client = makeClient()
        let probe = try client.makeInitialGenesisRequest(accessToken: "human-token", input: input)
        let probeBody = try #require(try JSONSerialization.jsonObject(with: probe.httpBody ?? Data()) as? [String: Any])
        let expectedRequestDigest = try #require(probeBody["requestDigest"] as? String)
        GenesisURLProtocol.reset(statusCode: 201, created: true, expectedRequestDigest: expectedRequestDigest)
        let created = try await client.admitInitialGenesis(accessToken: "human-token", input: input)
        #expect(created.created)
        #expect(created.status == "ACTIVE")
        #expect(created.operationId == input.operationId)
        #expect(GenesisURLProtocol.requestCount == 1)

        GenesisURLProtocol.reset(statusCode: 200, created: false, expectedRequestDigest: expectedRequestDigest)
        let replay = try await client.admitInitialGenesis(accessToken: "human-token", input: input)
        #expect(!replay.created)
        #expect(replay.operationId == input.operationId)
        #expect(GenesisURLProtocol.requestCount == 1)
    }

    @Test
    func rejectsMalformedAndMismatchedReadback() async throws {
        let input = makeInput()
        let client = makeClient()

        GenesisURLProtocol.reset(statusCode: 201, created: true, malformed: true)
        await #expect(throws: CloudDeviceClientError.self) {
            _ = try await client.admitInitialGenesis(accessToken: "human-token", input: input)
        }

        GenesisURLProtocol.reset(statusCode: 201, created: true, mismatchedScope: true)
        await #expect(throws: CloudDeviceClientError.self) {
            _ = try await client.admitInitialGenesis(accessToken: "human-token", input: input)
        }
    }

    @Test
    func rejectsGenesisReadbackWithWrongAuthoritativeRevision() async throws {
        let input = makeInput()
        let client = makeClient()
        GenesisURLProtocol.reset(statusCode: 201, created: true, wrongAuthorityRevision: true)
        await #expect(throws: CloudDeviceClientError.self) {
            _ = try await client.admitInitialGenesis(accessToken: "human-token", input: input)
        }
    }

    @Test
    func rejectsGenesisReadbackMissingAuthoritativeRevision() async throws {
        let input = makeInput()
        let client = makeClient()
        GenesisURLProtocol.reset(statusCode: 201, created: true, missingAuthorityRevision: true)
        await #expect(throws: CloudDeviceClientError.self) {
            _ = try await client.admitInitialGenesis(accessToken: "human-token", input: input)
        }
    }

    @Test
    func rejectsGenesisReadbackWithMalformedGoalIdentity() async throws {
        let input = makeInput()
        let client = makeClient()
        GenesisURLProtocol.reset(statusCode: 201, created: true, malformedGoalIds: true)
        await #expect(throws: CloudDeviceClientError.self) {
            _ = try await client.admitInitialGenesis(accessToken: "human-token", input: input)
        }
    }

    @Test
    func rejectsGenesisReadbackWithWrongZeroToOneVersion() async throws {
        let input = makeInput()
        let client = makeClient()
        GenesisURLProtocol.reset(statusCode: 201, created: true, wrongGoalVersion: true)
        await #expect(throws: CloudDeviceClientError.self) {
            _ = try await client.admitInitialGenesis(accessToken: "human-token", input: input)
        }
    }

    @Test
    @MainActor
    func genesisIsExplicitAndDoesNotBecomeNormalLifecycleSideEffect() async throws {
        let spy = ExplicitGenesisSpy()
        let input = makeInput()
        let service = DesktopIdentityLifecycleService(lifecycleTraceFileChannel: nil)
        let result = try await service.admitInitialGenesis(cloud: spy, accessToken: "token", input: input)
        #expect(result.created)
        #expect(spy.genesisCallCount == 1)
        // `start` has no call site for this protocol; the only increment above
        // came from the explicit operation itself.
    }

    private func makeClient() -> CloudDeviceClient {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [GenesisURLProtocol.self]
        return CloudDeviceClient(
            baseURL: URL(string: "https://cloud.example")!,
            session: URLSession(configuration: configuration),
            identity: GenesisTestSigner(),
        )
    }

    private func makeInput(goalContractPayload: GoalContractPayload? = nil) -> InitialGenesisAdmissionInput {
        InitialGenesisAdmissionInput(
            organizationId: "11111111-1111-4111-8111-111111111111",
            workspaceId: "22222222-2222-4222-8222-222222222222",
            repositoryId: "33333333-3333-4333-8333-333333333333",
            sessionId: "44444444-4444-4444-8444-444444444444",
            deviceId: "55555555-5555-4555-8555-555555555555",
            membershipId: "66666666-6666-4666-8666-666666666666",
            expectedAuthorityRevision: 7,
            canonicalRemoteIdentity: "https://github.com/example/planloop.git",
            branch: "main",
            inheritedHead: "abcdef1234567890",
            inheritedStatusDigest: String(repeating: "1", count: 64),
            deviceRepositoryLocationId: "77777777-7777-4777-8777-777777777777",
            deviceRepositoryLocationRevision: 3,
            deviceRepositoryPathDigest: String(repeating: "2", count: 64),
            deviceRepositoryObservedAt: "2026-09-05T00:00:00.000Z",
            goalRef: "goal/genesis-1",
            goalContractPayload: goalContractPayload ?? GoalContractPayload(
                objective: "Create the first Goal",
                acceptanceCriteria: [
                    GoalAcceptanceCriterion(
                        criterionId: "criterion-1",
                        description: "The Genesis chain is active",
                        required: true,
                        verification: GoalVerificationContract(
                            verifierId: "desktop.genesis",
                            verifierVersion: "1.0.0",
                            verifierPolicyVersion: "policy-1",
                            typedParameters: ["scope": .string("workspace")],
                            expectedResult: ["status": .string("ACTIVE")],
                        ),
                    ),
                ],
                constraints: ["readonly-source-evidence"],
                nonGoals: ["provider-adoption"],
                stopConditions: ["authority-mismatch"],
                verificationPolicy: ["mode": .string("strict")],
            ),
            goalContractSchemaVersion: 1,
            operationId: "88888888-8888-4888-8888-888888888888",
            proofRequestId: "99999999-9999-4999-8999-999999999999",
            proofNonce: "genesis-nonce-1",
            proofIssuedAt: "2026-09-05T00:00:01.000Z",
        )
    }

    private func hexDigest(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }
}

private final class GenesisTestSigner: DeviceProofSigner, @unchecked Sendable {
    func publicKeyPEM() throws -> String { "test-public-key" }
    func sign(_ data: Data) throws -> String { String(repeating: "a", count: 86) }
}

private final class RealGenesisTestSigner: DeviceProofSigner, @unchecked Sendable {
    let privateKey = try! Curve25519.Signing.PrivateKey(rawRepresentation: Data((0..<32).map(UInt8.init)))
    var publicKey: Curve25519.Signing.PublicKey { privateKey.publicKey }

    func publicKeyPEM() throws -> String { "test-public-key" }
    func sign(_ data: Data) throws -> String { try privateKey.signature(for: data).base64URL }
}

private extension Data {
    init?(base64URL value: String) {
        var encoded = value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        encoded += String(repeating: "=", count: (4 - encoded.count % 4) % 4)
        self.init(base64Encoded: encoded)
    }
}

private final class ExplicitGenesisSpy: DesktopIdentityCloudAPI, DesktopGenesisAdmissionCloudAPI, @unchecked Sendable {
    private(set) var genesisCallCount = 0

    func admitInitialGenesis(accessToken: String, input: InitialGenesisAdmissionInput) async throws -> GenesisAdmissionResponse {
        genesisCallCount += 1
        return GenesisAdmissionResponseFixture.make(input: input, created: true)
    }

    func discoverProvider(organizationSlug: String) async throws -> OAuthProviderMetadata { fatalError() }
    func requestEnrollmentChallenge(accessToken: String, deviceId: String, organizationId: String, workspaceId: String, membershipId: String) async throws -> EnrollmentChallengeResponse { fatalError() }
    func enroll(accessToken: String, deviceId: String, organizationId: String, workspaceId: String, membershipId: String, idempotencyKey: String, challengeId: String, nonce: String, issuedAt: String) async throws -> EnrollmentResponse { fatalError() }
    func enrollmentStatus(accessToken: String, requestId: String) async throws -> EnrollmentStatusResponse { fatalError() }
    func approveEnrollment(accessToken: String, requestId: String) async throws -> EnrollmentApprovalResponse { fatalError() }
    func createControlSession(accessToken: String, deviceId: String, workspaceId: String, projectRef: String?) async throws -> ControlSessionResponse { fatalError() }
    func registerEndpoint(accessToken: String, deviceId: String, endpointIdentity: String) async throws -> EndpointRegistrationResponse { fatalError() }
    func sendHeartbeat(deviceId: String, organizationId: String, issuedAt: String, nonce: String, status: String, runtimeVersion: String) async throws -> HeartbeatResponse { fatalError() }
    func closeControlSession(accessToken: String, sessionId: String) async throws {}
}

private enum GenesisAdmissionResponseFixture {
    static func make(input: InitialGenesisAdmissionInput, created: Bool) -> GenesisAdmissionResponse {
        let object: [String: Any] = [
            "created": created,
            "genesisId": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            "guardId": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            "operationId": input.operationId,
            "organizationId": input.organizationId,
            "workspaceId": input.workspaceId,
            "repositoryId": input.repositoryId,
            "actorUserId": "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
            "status": "ACTIVE",
            "goalId": "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
            "goalVersionId": "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
            "goalVersion": 1,
            "goalRepoBindingId": "ffffffff-ffff-4fff-8fff-ffffffffffff",
            "authorityRevision": input.expectedAuthorityRevision + 1,
            "requestDigest": String(repeating: "0", count: 64),
            "resultDigest": String(repeating: "1", count: 64),
            "auditDigest": String(repeating: "2", count: 64),
            "createdAt": "2026-09-05T00:00:02.000Z",
        ]
        return try! JSONDecoder().decode(GenesisAdmissionResponse.self, from: try! JSONSerialization.data(withJSONObject: object))
    }
}

private final class GenesisURLProtocol: URLProtocol {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var storedStatusCode = 201
    nonisolated(unsafe) private static var storedCreated = true
    nonisolated(unsafe) private static var storedMalformed = false
    nonisolated(unsafe) private static var storedMismatchedScope = false
    nonisolated(unsafe) private static var storedWrongAuthorityRevision = false
    nonisolated(unsafe) private static var storedMissingAuthorityRevision = false
    nonisolated(unsafe) private static var storedMalformedGoalIds = false
    nonisolated(unsafe) private static var storedWrongGoalVersion = false
    nonisolated(unsafe) private static var storedExpectedRequestDigest = String(repeating: "0", count: 64)
    nonisolated(unsafe) private static var storedRequestCount = 0

    static var requestCount: Int {
        lock.lock(); defer { lock.unlock() }
        return storedRequestCount
    }

    static func reset(
        statusCode: Int,
        created: Bool,
        malformed: Bool = false,
        mismatchedScope: Bool = false,
        wrongAuthorityRevision: Bool = false,
        missingAuthorityRevision: Bool = false,
        malformedGoalIds: Bool = false,
        wrongGoalVersion: Bool = false,
        expectedRequestDigest: String = String(repeating: "0", count: 64),
    ) {
        lock.lock()
        storedStatusCode = statusCode
        storedCreated = created
        storedMalformed = malformed
        storedMismatchedScope = mismatchedScope
        storedWrongAuthorityRevision = wrongAuthorityRevision
        storedMissingAuthorityRevision = missingAuthorityRevision
        storedMalformedGoalIds = malformedGoalIds
        storedWrongGoalVersion = wrongGoalVersion
        storedExpectedRequestDigest = expectedRequestDigest
        storedRequestCount = 0
        lock.unlock()
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.lock.lock()
        Self.storedRequestCount += 1
        let statusCode = Self.storedStatusCode
        let created = Self.storedCreated
        let malformed = Self.storedMalformed
        let mismatchedScope = Self.storedMismatchedScope
        let wrongAuthorityRevision = Self.storedWrongAuthorityRevision
        let missingAuthorityRevision = Self.storedMissingAuthorityRevision
        let malformedGoalIds = Self.storedMalformedGoalIds
        let wrongGoalVersion = Self.storedWrongGoalVersion
        let expectedRequestDigest = Self.storedExpectedRequestDigest
        Self.lock.unlock()

        var payload: [String: Any] = [
            "created": created,
            "genesisId": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            "guardId": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            "operationId": "88888888-8888-4888-8888-888888888888",
            "organizationId": mismatchedScope ? "dddddddd-dddd-4ddd-8ddd-dddddddddddd" : "11111111-1111-4111-8111-111111111111",
            "workspaceId": "22222222-2222-4222-8222-222222222222",
            "repositoryId": "33333333-3333-4333-8333-333333333333",
            "actorUserId": "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
            "status": "ACTIVE",
            "requestDigest": expectedRequestDigest,
            "resultDigest": String(repeating: "1", count: 64),
            "auditDigest": String(repeating: "2", count: 64),
            "createdAt": "2026-09-05T00:00:02.000Z",
        ]
        payload["goalId"] = malformedGoalIds ? "not-a-uuid" : "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
        payload["goalVersionId"] = malformedGoalIds ? "not-a-uuid" : "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
        payload["goalVersion"] = wrongGoalVersion ? 2 : 1
        payload["goalRepoBindingId"] = malformedGoalIds ? "not-a-uuid" : "ffffffff-ffff-4fff-8fff-ffffffffffff"
        if !missingAuthorityRevision {
            payload["authorityRevision"] = wrongAuthorityRevision ? 9 : 8
        }
        if malformed { payload["unexpected"] = true }
        let data = try! JSONSerialization.data(withJSONObject: payload)
        let response = HTTPURLResponse(url: request.url!, statusCode: statusCode, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}
