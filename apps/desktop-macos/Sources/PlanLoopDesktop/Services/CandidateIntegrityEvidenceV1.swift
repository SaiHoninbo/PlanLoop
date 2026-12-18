import Foundation
import CryptoKit

enum CandidateIntegrityEvidenceV1Error: Error { case rejected }

/// Path-free projection. Local result paths and arbitrary references never cross the wire.
struct CandidateIntegrityRuntimeIdentityV1: Codable, Equatable, Sendable {
    let qemuExecutableSha256: String
    let qemuDependencyManifestSha256: String
    let guestKernelSha256: String
    let guestInitrdSha256: String
    let verificationInputDigest: String
    let candidateTreeSha256: String
    let candidateMountMode: String
    let scratchMountMode: String

    init(_ result: VerifierRuntimeIdentityV1) {
        qemuExecutableSha256 = result.qemuExecutableSha256
        qemuDependencyManifestSha256 = result.qemuDependencyManifestSha256
        guestKernelSha256 = result.guestKernelSha256
        guestInitrdSha256 = result.guestInitrdSha256
        verificationInputDigest = result.verificationInputDigest
        candidateTreeSha256 = result.candidateTreeSha256
        candidateMountMode = result.candidateMountMode
        scratchMountMode = result.scratchMountMode
    }

    init(qemuExecutableSha256: String, qemuDependencyManifestSha256: String,
         guestKernelSha256: String, guestInitrdSha256: String,
         verificationInputDigest: String, candidateTreeSha256: String,
         candidateMountMode: String = "ro", scratchMountMode: String = "rw") {
        self.qemuExecutableSha256 = qemuExecutableSha256
        self.qemuDependencyManifestSha256 = qemuDependencyManifestSha256
        self.guestKernelSha256 = guestKernelSha256
        self.guestInitrdSha256 = guestInitrdSha256
        self.verificationInputDigest = verificationInputDigest
        self.candidateTreeSha256 = candidateTreeSha256
        self.candidateMountMode = candidateMountMode
        self.scratchMountMode = scratchMountMode
    }

    var isValid: Bool {
        [qemuExecutableSha256, qemuDependencyManifestSha256, guestKernelSha256, guestInitrdSha256,
         verificationInputDigest, candidateTreeSha256].allSatisfy(CandidateIntegrityEvidenceFactsV1.isDigest)
            && candidateMountMode == "ro" && scratchMountMode == "rw"
    }
}

struct CandidateIntegrityEvidenceFactsV1: Codable, Equatable, Sendable {
    let organizationId: String; let workspaceId: String; let sessionId: String; let membershipId: String; let deviceId: String
    let goalId: String; let goalVersionId: String; let repositoryId: String; let repositoryBindingId: String; let authorityRevision: Int
    let jobId: String; let executionRunId: String; let writerLeaseId: String; let writerEpoch: Int; let writerFencingToken: Int
    let baselineCommit: String; let terminalProofDigest: String; let changedPathsDigest: String; let candidateContentDigest: String; let contractDigest: String
    let obligationId: String; let claimId: String; let verifierId: String; let verifierVersion: String; let verifierPolicyVersion: String
    let executionResult: String; let exitStatus: Int32; let startedAt: String; let completedAt: String
    let runtimeIdentity: CandidateIntegrityRuntimeIdentityV1
    let requestId: String; let nonce: String; let issuedAt: String

    static let purpose = "CANDIDATE_INTEGRITY_EVIDENCE_V1"
    static let semanticScope = "CANDIDATE_INTEGRITY_V1"
    static let fields = [
        "organizationId", "workspaceId", "sessionId", "membershipId", "deviceId", "goalId", "goalVersionId",
        "repositoryId", "repositoryBindingId", "authorityRevision", "jobId", "executionRunId", "writerLeaseId",
        "writerEpoch", "writerFencingToken", "baselineCommit", "terminalProofDigest", "changedPathsDigest", "candidateContentDigest", "contractDigest",
        "obligationId", "claimId", "verifierId", "verifierVersion", "verifierPolicyVersion", "executionResult", "exitStatus", "startedAt", "completedAt", "runtimeIdentity", "requestId", "nonce", "issuedAt",
    ]

    static func produce(_ product: CandidateBoundVerifierProductResultV1, context: DesktopVerifiedTerminalExecutionContext,
                        repository: RepoRoot, authority: CandidateVerifierCloudAuthorityV1, now: Date = Date()) throws -> Self {
        let result = product.result
        guard authority.hasSameExecutionAuthority(as: product.authority),
              authority.matches(context, repository: repository), authority.contractSchemaVersion == 2,
              product.jobId == authority.jobId, product.executionRunId == authority.executionRunId,
              product.goalVersionId == authority.goalVersionId, product.repositoryBindingId == authority.repositoryBindingId,
              product.contractDigest == authority.contractDigest,
              let claimId = product.claimId,
              let binding = authority.proofObligationBindings?.first(where: { $0.obligationId.utf8.elementsEqual(product.criterionId.utf8) }),
              binding.claimId.utf8.elementsEqual(claimId.utf8), binding.semanticScope == semanticScope,
              result.schemaVersion == 1, result.candidateContentDigest == authority.candidateContentDigest else { throw CandidateIntegrityEvidenceV1Error.rejected }
        let value = Self(
            organizationId: authority.organizationId, workspaceId: authority.workspaceId, sessionId: authority.sessionId,
            membershipId: authority.membershipId, deviceId: authority.deviceId, goalId: authority.goalId, goalVersionId: authority.goalVersionId,
            repositoryId: authority.repositoryId, repositoryBindingId: authority.repositoryBindingId, authorityRevision: authority.authorityRevision,
            jobId: authority.jobId, executionRunId: authority.executionRunId, writerLeaseId: authority.writerLeaseId,
            writerEpoch: authority.writerEpoch, writerFencingToken: authority.writerFencingToken,
            baselineCommit: authority.baselineCommit, terminalProofDigest: authority.terminalProofDigest, changedPathsDigest: authority.changedPathsDigest,
            candidateContentDigest: authority.candidateContentDigest, contractDigest: authority.contractDigest,
            obligationId: product.criterionId, claimId: claimId, verifierId: result.verifierId, verifierVersion: result.verifierVersion,
            verifierPolicyVersion: result.verifierPolicyVersion, executionResult: result.executionResult.rawValue, exitStatus: result.exitStatus,
            startedAt: result.startedAt, completedAt: result.completedAt, runtimeIdentity: CandidateIntegrityRuntimeIdentityV1(result.runtimeIdentity),
            requestId: UUID().uuidString.lowercased(), nonce: UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased(), issuedAt: timestamp(now)
        )
        guard value.matches(authority), value.isFresh(now: now) else { throw CandidateIntegrityEvidenceV1Error.rejected }
        return value
    }

    static func timestamp(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter(); formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        // ISO8601DateFormatter emits millisecond precision here. Truncate
        // rather than round so a freshly issued timestamp cannot land a few
        // milliseconds in the future and fail its own freshness check.
        let milliseconds = (date.timeIntervalSince1970 * 1_000).rounded(.down)
        return formatter.string(from: Date(timeIntervalSince1970: milliseconds / 1_000))
    }
    static func date(_ value: String) -> Date? {
        let formatter = ISO8601DateFormatter(); formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let result = formatter.date(from: value), timestamp(result) == value else { return nil }
        return result
    }
    static func isDigest(_ value: String) -> Bool { value.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil }
    private static func hasValidTextBoundary(_ value: String) -> Bool {
        guard let first = value.unicodeScalars.first, let last = value.unicodeScalars.last else { return false }
        return ![first, last].contains { $0.properties.isWhitespace || $0.value == 0xFEFF }
    }
    var isValid: Bool {
        let ids = [organizationId, workspaceId, sessionId, membershipId, deviceId, goalId, goalVersionId, repositoryId, repositoryBindingId, jobId, executionRunId, requestId]
        guard ids.allSatisfy({ $0.range(of: "^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$", options: .regularExpression) != nil }),
              [writerLeaseId, obligationId, claimId].allSatisfy({ !$0.isEmpty && $0.utf8.count <= 256 && Self.hasValidTextBoundary($0) && $0.unicodeScalars.allSatisfy({ $0.value >= 32 && $0.value != 127 }) }),
              [authorityRevision, writerEpoch, writerFencingToken].allSatisfy({ $0 > 0 && $0 <= 9_007_199_254_740_991 }),
              [terminalProofDigest, changedPathsDigest, candidateContentDigest, contractDigest].allSatisfy(Self.isDigest),
              baselineCommit.range(of: "^(?:[a-f0-9]{40}|[a-f0-9]{64})$", options: .regularExpression) != nil,
              verifierId == RegisteredVerifierV1.qemuReadonlyCandidateId, verifierVersion == RegisteredVerifierV1.version,
              verifierPolicyVersion == RegisteredVerifierV1.policyVersion, executionResult == "PASS", exitStatus == 0,
              nonce.range(of: "^[A-Za-z0-9_-]{8,256}$", options: .regularExpression) != nil, runtimeIdentity.isValid,
              let start = Self.date(startedAt), let end = Self.date(completedAt), let issued = Self.date(issuedAt) else { return false }
        return start <= end && end <= issued && end.timeIntervalSince(start) <= 360
    }
    func isFresh(now: Date) -> Bool {
        guard let issued = Self.date(issuedAt), let completed = Self.date(completedAt) else { return false }
        return issued <= now && now.timeIntervalSince(issued) <= 300 && now.timeIntervalSince(completed) < 300
    }
    func canonicalBytes() throws -> Data {
        guard isValid else { throw CandidateIntegrityEvidenceV1Error.rejected }
        let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        let root = try JSONSerialization.jsonObject(with: encoder.encode(self)) as! [String: Any]
        let runtime = String(data: try encoder.encode(runtimeIdentity), encoding: .utf8)!
        var bytes = Data("PLANLOOP_\(Self.purpose)_V1.1\n".utf8)
        let fields = [("method", "POST"), ("path", "/v1/goals/\(goalId)/candidate-integrity-evidence")]
            + Self.fields.map { key in (key, key == "runtimeIdentity" ? runtime : String(describing: root[key]!)) }
        for (key, value) in fields {
            for item in [key, value] { bytes.append(Data("\(item.utf8.count):\(item)".utf8)) }
        }
        return bytes
    }
    var requestDigest: String? { (try? canonicalBytes()).map { SHA256.hash(data: $0).map { String(format: "%02x", $0) }.joined() } }
    func matches(_ authority: CandidateVerifierCloudAuthorityV1) -> Bool {
        guard isValid, authority.contractSchemaVersion == 2,
              authority.candidateIntegrityApprovedRuntimeV1?.matches(runtimeIdentity) ?? true,
              let binding = authority.proofObligationBindings?.first(where: { $0.obligationId.utf8.elementsEqual(obligationId.utf8) }),
              binding.claimId.utf8.elementsEqual(claimId.utf8), binding.semanticScope == Self.semanticScope else { return false }
        return organizationId == authority.organizationId && workspaceId == authority.workspaceId && sessionId == authority.sessionId
            && membershipId == authority.membershipId && deviceId == authority.deviceId && goalId == authority.goalId
            && goalVersionId == authority.goalVersionId && repositoryId == authority.repositoryId && repositoryBindingId == authority.repositoryBindingId
            && authorityRevision == authority.authorityRevision && jobId == authority.jobId && executionRunId == authority.executionRunId
            && writerLeaseId == authority.writerLeaseId && writerEpoch == authority.writerEpoch && writerFencingToken == authority.writerFencingToken
            && baselineCommit == authority.baselineCommit && terminalProofDigest == authority.terminalProofDigest
            && changedPathsDigest == authority.changedPathsDigest && candidateContentDigest == authority.candidateContentDigest && contractDigest == authority.contractDigest
    }
}

struct CandidateIntegrityEvidenceEnvelopeV1: Codable, Equatable, Sendable {
    let schemaVersion: Int
    let purpose: String
    let facts: CandidateIntegrityEvidenceFactsV1
    let signature: String
}
struct PreparedCandidateIntegrityEvidenceRequestV1: Equatable, Sendable {
    let envelope: CandidateIntegrityEvidenceEnvelopeV1
    let encodedBody: Data
    let expectedApprovalDigest: String?

    init(envelope: CandidateIntegrityEvidenceEnvelopeV1, encodedBody: Data, expectedApprovalDigest: String? = nil) {
        self.envelope = envelope
        self.encodedBody = encodedBody
        self.expectedApprovalDigest = expectedApprovalDigest
    }

    func isValid() -> Bool {
        guard envelope.schemaVersion == 1, envelope.purpose == CandidateIntegrityEvidenceFactsV1.purpose, envelope.facts.isValid,
              expectedApprovalDigest.map(CandidateIntegrityEvidenceFactsV1.isDigest) ?? true,
              envelope.signature.range(of: "^[A-Za-z0-9_-]{86}$", options: .regularExpression) != nil,
              let signature = Data(base64Encoded: envelope.signature.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/") + "=="), signature.count == 64,
              signature.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "") == envelope.signature,
              encodedBody.count <= 16_384 else { return false }
        let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys]
        guard let expected = try? JSONSerialization.jsonObject(with: encoder.encode(envelope)) as? NSDictionary,
              let actual = try? JSONSerialization.jsonObject(with: encodedBody) as? NSDictionary else { return false }
        return (try? JSONSerialization.data(withJSONObject: expected, options: [.sortedKeys]))
            == (try? JSONSerialization.data(withJSONObject: actual, options: [.sortedKeys]))
    }
}
struct CandidateIntegrityEvidenceCloudReceiptV1: Decodable, Equatable, Sendable {
    let schemaVersion: Int; let purpose: String; let evidenceClass: String; let producerId: String
    let requestId: String; let requestDigest: String; let evidenceId: String; let verificationId: String; let graphClaimId: String
    let obligationId: String; let claimId: String; let candidateContentDigest: String; let approvalDigest: String
    let observedAt: String; let freshnessExpiresAt: String
    func matches(_ facts: CandidateIntegrityEvidenceFactsV1) -> Bool {
        guard let observed = CandidateIntegrityEvidenceFactsV1.date(observedAt),
              let expiry = CandidateIntegrityEvidenceFactsV1.date(freshnessExpiresAt),
              let completed = CandidateIntegrityEvidenceFactsV1.date(facts.completedAt),
              let issued = CandidateIntegrityEvidenceFactsV1.date(facts.issuedAt),
              observed >= issued, observed < expiry, expiry.timeIntervalSince(completed) == 300 else { return false }
        return schemaVersion == 1 && purpose == CandidateIntegrityEvidenceFactsV1.purpose && evidenceClass == "CANDIDATE_INTEGRITY"
            && producerId == "planloop.cloud.candidate-integrity.v1" && requestId == facts.requestId && requestDigest == facts.requestDigest
            && obligationId.utf8.elementsEqual(facts.obligationId.utf8) && claimId.utf8.elementsEqual(facts.claimId.utf8)
            && candidateContentDigest == facts.candidateContentDigest && [evidenceId, verificationId, graphClaimId].allSatisfy({ UUID(uuidString: $0) != nil })
            && CandidateIntegrityEvidenceFactsV1.isDigest(approvalDigest)
            && CandidateIntegrityEvidenceFactsV1.date(observedAt) != nil && CandidateIntegrityEvidenceFactsV1.date(freshnessExpiresAt) != nil
    }
}
protocol DesktopCandidateIntegrityEvidenceCloudAPI: Sendable {
    func prepareCandidateIntegrityEvidence(facts: CandidateIntegrityEvidenceFactsV1) async throws -> PreparedCandidateIntegrityEvidenceRequestV1
    func submitCandidateIntegrityEvidence(request: PreparedCandidateIntegrityEvidenceRequestV1) async throws -> CandidateIntegrityEvidenceCloudReceiptV1
}

/// Bounded process-memory retry state; an ambiguous POST retains the same signed body.
struct CandidateIntegrityEvidencePendingV1 {
    private(set) var requests: [String: PreparedCandidateIntegrityEvidenceRequestV1] = [:]
    mutating func retain(_ request: PreparedCandidateIntegrityEvidenceRequestV1) -> Bool {
        guard request.isValid() else { return false }
        let key = request.envelope.facts.requestId
        if let old = requests[key] { return old == request }
        guard requests.count < 32 else { return false }
        requests[key] = request; return true
    }
    /// Only a definite server rejection proves no receipt was committed. Ambiguity remains retryable.
    mutating func rejectUnadmitted(_ requestId: String, error: Error) -> Bool {
        guard let cloudError = error as? CloudDeviceClientError,
              cloudError.statusCode == 401, cloudError.cloudErrorCode == "STALE_DEVICE_PROOF" else { return false }
        return requests.removeValue(forKey: requestId) != nil
    }
    mutating func accept(_ receipt: CandidateIntegrityEvidenceCloudReceiptV1) -> Bool {
        guard let request = requests[receipt.requestId], receipt.matches(request.envelope.facts),
              request.expectedApprovalDigest.map({ $0 == receipt.approvalDigest }) ?? true else { return false }
        requests.removeValue(forKey: receipt.requestId); return true
    }
}
