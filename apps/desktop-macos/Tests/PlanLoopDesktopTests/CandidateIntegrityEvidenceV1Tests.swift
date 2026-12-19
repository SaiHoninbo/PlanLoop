import CryptoKit
import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite(.serialized)
struct CandidateIntegrityEvidenceV1Tests {
    private func fixture() throws -> [String: Any] {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        return try #require(JSONSerialization.jsonObject(with: Data(contentsOf: root.appendingPathComponent("packages/shared-contracts/fixtures/candidate-integrity-evidence-v1.json"))) as? [String: Any])
    }
    private func facts(_ object: [String: Any]? = nil) throws -> CandidateIntegrityEvidenceFactsV1 {
        try JSONDecoder().decode(CandidateIntegrityEvidenceFactsV1.self, from: JSONSerialization.data(withJSONObject: object ?? fixture()["facts"]!))
    }
    private func prepared(_ facts: CandidateIntegrityEvidenceFactsV1) throws -> PreparedCandidateIntegrityEvidenceRequestV1 {
        let signature = Data(repeating: 0, count: 64).base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
        let envelope = CandidateIntegrityEvidenceEnvelopeV1(schemaVersion: 1, purpose: CandidateIntegrityEvidenceFactsV1.purpose, facts: facts, signature: signature)
        return PreparedCandidateIntegrityEvidenceRequestV1(envelope: envelope, encodedBody: try JSONEncoder().encode(envelope))
    }
    private func receiptObject(_ facts: CandidateIntegrityEvidenceFactsV1) -> [String: Any] {
        ["schemaVersion": 1, "purpose": CandidateIntegrityEvidenceFactsV1.purpose, "evidenceClass": "CANDIDATE_INTEGRITY", "producerId": "planloop.cloud.candidate-integrity.v1", "requestId": facts.requestId,
         "requestDigest": facts.requestDigest!, "evidenceId": "ffffffff-ffff-4fff-8fff-ffffffffffff", "verificationId": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "graphClaimId": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
         "obligationId": facts.obligationId, "claimId": facts.claimId, "candidateContentDigest": facts.candidateContentDigest, "approvalDigest": String(repeating: "7", count: 64),
         "observedAt": facts.issuedAt, "freshnessExpiresAt": CandidateIntegrityEvidenceFactsV1.timestamp(CandidateIntegrityEvidenceFactsV1.date(facts.completedAt)!.addingTimeInterval(300))]
    }
    @Test func canonicalProofMatchesSharedUnicodeBytesAndDigest() throws {
        let golden = try fixture(), f = try facts()
        #expect(f.isValid)
        #expect(try f.canonicalBytes().base64EncodedString() == golden["canonicalBytesBase64"] as? String)
        #expect(f.requestDigest == golden["requestDigest"] as? String)
    }

    @Test func issuedTimestampNeverRoundsIntoTheFuture() throws {
        let source = Date(timeIntervalSince1970: 1_000.0009)
        let serialized = CandidateIntegrityEvidenceFactsV1.timestamp(source)
        let parsed = try #require(CandidateIntegrityEvidenceFactsV1.date(serialized))
        #expect(parsed <= source)
    }
    @Test func rejectsUnsafeFencingAndWrongSemanticResultBeforeSigning() throws {
        let golden = try #require(fixture()["facts"] as? [String: Any])
        for key in ["authorityRevision", "writerEpoch", "writerFencingToken", "exitStatus", "executionResult", "verifierVersion", "candidateContentDigest"] {
            var changed = golden
            changed[key] = ["authorityRevision", "writerEpoch", "writerFencingToken"].contains(key) ? 9_007_199_254_740_992 : key == "exitStatus" ? 1 : "wrong" as Any
            #expect(try !facts(changed).isValid)
        }
    }
    @Test func exactPreparedBodyRejectsBooleanNumbersUnknownFieldsAndTamper() throws {
        let request = try prepared(facts())
        #expect(request.isValid())
        for variant in ["schemaBoolean", "exitBoolean", "rawBytes", "claim"] {
            var body = try #require(JSONSerialization.jsonObject(with: request.encodedBody) as? [String: Any])
            if variant == "schemaBoolean" { body["schemaVersion"] = true }
            if variant == "rawBytes" { body["binaryPatch"] = "raw-canary" }
            if variant == "exitBoolean" || variant == "claim" {
                var f = body["facts"] as! [String: Any]
                if variant == "exitBoolean" { f["exitStatus"] = false } else { f["claimId"] = "other" }
                body["facts"] = f
            }
            #expect(!PreparedCandidateIntegrityEvidenceRequestV1(envelope: request.envelope, encodedBody: try JSONSerialization.data(withJSONObject: body)).isValid())
        }
    }
    @Test func boundedQueuePreservesExactAmbiguousBodyAndAcceptsAgedReceiptOnlyWithExactCorrelation() throws {
        let f = try facts(), request = try prepared(f)
        var queue = CandidateIntegrityEvidencePendingV1()
        let firstRetain = queue.retain(request); #expect(firstRetain); let secondRetain = queue.retain(request); #expect(secondRetain)
        let keepsAmbiguous = !queue.rejectUnadmitted(f.requestId, error: CloudDeviceClientError.rejected(503)); #expect(keepsAmbiguous)
        #expect(queue.requests[f.requestId]?.encodedBody == request.encodedBody)
        for key in ["requestId", "requestDigest", "claimId", "candidateContentDigest", "freshnessExpiresAt", "observedAt"] {
            var object = receiptObject(f); object[key] = key == "freshnessExpiresAt" ? f.completedAt : key == "observedAt" ? f.startedAt : "wrong"
            let invalid = try JSONDecoder().decode(CandidateIntegrityEvidenceCloudReceiptV1.self, from: JSONSerialization.data(withJSONObject: object))
            let keepsInvalid = !queue.accept(invalid); #expect(keepsInvalid); #expect(queue.requests.count == 1)
        }
        let exact = try JSONDecoder().decode(CandidateIntegrityEvidenceCloudReceiptV1.self, from: JSONSerialization.data(withJSONObject: receiptObject(f)))
        #expect(!f.isFresh(now: CandidateIntegrityEvidenceFactsV1.date(f.completedAt)!.addingTimeInterval(3600)))
        let acceptsExact = queue.accept(exact); #expect(acceptsExact); #expect(queue.requests.isEmpty)
        let retainsAgain = queue.retain(request); #expect(retainsAgain)
        let removesUnadmitted = queue.rejectUnadmitted(f.requestId, error: CloudDeviceClientError.rejectedWithCode(401, "STALE_DEVICE_PROOF")); #expect(removesUnadmitted)
        #expect(queue.requests.isEmpty)
        var object = try #require(fixture()["facts"] as? [String: Any])
        for index in 0..<33 {
            object["requestId"] = String(format: "%08x-eeee-4eee-8eee-eeeeeeeeeeee", index)
            let retained = queue.retain(try prepared(facts(object)))
            #expect(retained == (index < 32))
        }
        #expect(queue.requests.count == 32)
    }
    @Test func receiptMustMatchApprovalRetainedWithTheExactRequestBody() throws {
        let f = try facts()
        let original = try prepared(f)
        let approved = String(repeating: "7", count: 64)
        let request = PreparedCandidateIntegrityEvidenceRequestV1(
            envelope: original.envelope,
            encodedBody: original.encodedBody,
            expectedApprovalDigest: approved,
        )
        var queue = CandidateIntegrityEvidencePendingV1()
        let retained = queue.retain(request)
        #expect(retained)
        var rotated = receiptObject(f)
        rotated["approvalDigest"] = String(repeating: "9", count: 64)
        let unexpected = try JSONDecoder().decode(CandidateIntegrityEvidenceCloudReceiptV1.self, from: JSONSerialization.data(withJSONObject: rotated))
        let acceptedRotation = queue.accept(unexpected)
        #expect(!acceptedRotation)
        #expect(queue.requests[f.requestId]?.encodedBody == original.encodedBody)
        let exact = try JSONDecoder().decode(CandidateIntegrityEvidenceCloudReceiptV1.self, from: JSONSerialization.data(withJSONObject: receiptObject(f)))
        let acceptedOriginal = queue.accept(exact)
        #expect(acceptedOriginal)
        #expect(queue.requests.isEmpty)
    }

    @Test func asyncSignerAndExactHttpRetryNeverEncodeCredentialPathOrRawCandidateBytes() async throws {
        var object = try #require(fixture()["facts"] as? [String: Any]); let now = Date()
        object["startedAt"] = CandidateIntegrityEvidenceFactsV1.timestamp(now.addingTimeInterval(-2)); object["completedAt"] = CandidateIntegrityEvidenceFactsV1.timestamp(now.addingTimeInterval(-1)); object["issuedAt"] = CandidateIntegrityEvidenceFactsV1.timestamp(now)
        let f = try facts(object), signer = IntegrityTestSigner()
        let configuration = URLSessionConfiguration.ephemeral; configuration.protocolClasses = [IntegrityURLProtocol.self]
        let client = CloudDeviceClient(baseURL: URL(string: "https://integrity-fixture.example")!, session: URLSession(configuration: configuration), identity: signer)
        let receipt = try JSONSerialization.data(withJSONObject: receiptObject(f))
        IntegrityURLProtocol.reset(payload: receipt)
        let signed = try await client.prepareCandidateIntegrityEvidence(facts: f)
        let approvalDigest = String(repeating: "7", count: 64)
        let request = PreparedCandidateIntegrityEvidenceRequestV1(
            envelope: signed.envelope,
            encodedBody: signed.encodedBody,
            expectedApprovalDigest: approvalDigest,
        )
        #expect(signer.signedBytes == [try f.canonicalBytes()]); #expect(IntegrityURLProtocol.requests.isEmpty)
        do { _ = try await client.submitCandidateIntegrityEvidence(request: request); Issue.record("fixture ambiguity must fail") } catch {}
        let result = try await client.submitCandidateIntegrityEvidence(request: request)
        #expect(result.matches(f)); #expect(signer.signedBytes.count == 1)
        let requests = IntegrityURLProtocol.requests
        #expect(requests.count == 2); #expect(requests[0].httpBody == requests[1].httpBody); #expect(requests[1].httpBody == request.encodedBody)
        #expect(requests.allSatisfy { $0.value(forHTTPHeaderField: "If-Match") == "\"\(approvalDigest)\"" })
        #expect(requests[1].httpMethod == "POST"); #expect(requests[1].url?.path == "/v1/goals/\(f.goalId)/candidate-integrity-evidence")
        #expect(requests[1].value(forHTTPHeaderField: "Authorization") == nil); #expect(requests[1].value(forHTTPHeaderField: "Cache-Control") == "no-store")
        let json = try #require(JSONSerialization.jsonObject(with: request.encodedBody) as? [String: Any])
        #expect(Set(json.keys) == ["schemaVersion", "purpose", "facts", "signature"])
        for key in ["binaryPatch", "files", "qemuExecutablePath", "boundedReferences", "accessToken", "independent", "complete", "fresh"] { #expect(String(data: request.encodedBody, encoding: .utf8)?.contains("\"\(key)\"") == false) }
    }
}

private final class IntegrityTestSigner: DeviceProofSigner, AsyncDeviceProofSigner, @unchecked Sendable {
    let key = Curve25519.Signing.PrivateKey()
    var signedBytes: [Data] = []
    func publicKeyPEM() throws -> String { "fixture-unused" }
    func sign(_ data: Data) throws -> String { throw CloudDeviceClientError.invalidResponse }
    func publicKeyPEMAsync() async throws -> String { "fixture-unused" }
    func signAsync(_ data: Data) async throws -> String {
        signedBytes.append(data)
        return try key.signature(for: data).base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
}
private final class IntegrityURLProtocol: URLProtocol {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var capturedRequests: [URLRequest] = []
    nonisolated(unsafe) private static var payload = Data()
    static var requests: [URLRequest] { lock.withLock { capturedRequests } }
    static func reset(payload: Data) { lock.withLock { Self.payload = payload; capturedRequests = [] } }
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        // URLSession may deliver the exact body as a stream to URLProtocol.
        // Capture it before comparing retries; a nil httpBody is not evidence.
        var captured = request
        if captured.httpBody == nil, let stream = captured.httpBodyStream {
            stream.open()
            defer { stream.close() }
            var body = Data(), buffer = [UInt8](repeating: 0, count: 4_096)
            while stream.hasBytesAvailable {
                let count = stream.read(&buffer, maxLength: buffer.count)
                guard count > 0 else { break }
                body.append(contentsOf: buffer[..<count])
                guard body.count <= 16_384 else { break }
            }
            captured.httpBody = body
        }
        let (first, payload) = Self.lock.withLock {
            Self.capturedRequests.append(captured)
            return (Self.capturedRequests.count == 1, Self.payload)
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: first ? 503 : 201, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: first ? Data("{\"error\":\"TEMPORARY_UNAVAILABLE\"}".utf8) : payload)
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
