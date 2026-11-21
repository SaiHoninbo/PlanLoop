import Foundation

struct CandidateVerifierProofObligationBindingV1: Decodable, Equatable, Sendable {
    let obligationId: String
    let claimId: String
    var semanticScope: String? = nil
}

/// A sanitized Cloud-owned positive applicability projection. It contains no
/// proof payload or signing material and can only suppress its exact typed
/// Candidate Integrity obligation after local runtime identity is rechecked.
struct CandidateVerifierReusableCandidateIntegrityEvidenceV1: Decodable, Equatable, Sendable {
    let schemaVersion: Int
    let evidenceId: String
    let obligationId: String
    let claimId: String
    let candidateContentDigest: String
    let contractDigest: String
    let verifierId: String
    let verifierVersion: String
    let verifierPolicyVersion: String
    let runtimeIdentity: CandidateIntegrityRuntimeIdentityV1
    let completedAt: String
    let freshnessExpiresAt: String
    let applicabilityDigest: String

    func matches(
        authority: CandidateVerifierCloudAuthorityV1,
        criterion: GoalAcceptanceCriterion,
        now: Date,
    ) -> Bool {
        guard schemaVersion == 1,
              authority.contractSchemaVersion == 2,
              candidateContentDigest == authority.candidateContentDigest,
              contractDigest == authority.contractDigest,
              verifierId == criterion.verification.verifierId,
              verifierVersion == criterion.verification.verifierVersion,
              verifierPolicyVersion == criterion.verification.verifierPolicyVersion,
              let bindings = authority.proofObligationBindings,
              bindings.filter({ $0.obligationId.utf8.elementsEqual(obligationId.utf8) && $0.claimId.utf8.elementsEqual(claimId.utf8) && $0.semanticScope == "CANDIDATE_INTEGRITY_V1" }).count == 1,
              criterion.criterionId.utf8.elementsEqual(obligationId.utf8),
              runtimeIdentity.isValid,
              CandidateIntegrityEvidenceFactsV1.isDigest(candidateContentDigest),
              CandidateIntegrityEvidenceFactsV1.isDigest(contractDigest),
              CandidateIntegrityEvidenceFactsV1.isDigest(applicabilityDigest),
              evidenceId.range(of: "^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$", options: .regularExpression) != nil,
              let completed = CandidateIntegrityEvidenceFactsV1.date(completedAt),
              let expires = CandidateIntegrityEvidenceFactsV1.date(freshnessExpiresAt),
              completed <= now, expires > now, expires.timeIntervalSince(completed) == 300 else { return false }
        return true
    }
}

/// A read-only projection delivered through the authenticated Cloud adapter.
struct CandidateVerifierCloudAuthorityV1: Decodable, Equatable, Sendable {
    let schemaVersion: Int
    let organizationId: String
    let workspaceId: String
    let sessionId: String
    let membershipId: String
    let deviceId: String
    let goalId: String
    let goalVersionId: String
    let repositoryId: String
    let repositoryBindingId: String
    let authorityRevision: Int
    let canonicalRemoteIdentity: String
    let branch: String
    let baselineCommit: String
    let jobId: String
    let executionRunId: String
    let writerLeaseId: String
    let writerEpoch: Int
    let writerFencingToken: Int
    let allowedRelativePaths: [String]
    let terminalProofDigest: String
    let changedPathsDigest: String
    let candidateContentDigest: String
    let contractDigest: String
    let contractSchemaVersion: Int
    let verificationCriteria: [GoalAcceptanceCriterion]
    let proofObligationBindings: [CandidateVerifierProofObligationBindingV1]?
    let reusableCandidateIntegrityEvidence: [CandidateVerifierReusableCandidateIntegrityEvidenceV1]?

    private var hasExactExecutableMapping: Bool {
        if contractSchemaVersion == 1 { return proofObligationBindings == nil }
        guard contractSchemaVersion == 2, let bindings = proofObligationBindings,
              !bindings.isEmpty, bindings.count <= 16, bindings.count == verificationCriteria.count,
              Set(bindings.map { Data($0.obligationId.utf8) }).count == bindings.count,
              Set(bindings.map { Data($0.obligationId.utf8) }) == Set(verificationCriteria.map { Data($0.criterionId.utf8) }) else { return false }
        return bindings.allSatisfy { binding in
            [binding.obligationId, binding.claimId].allSatisfy { value in
                !value.isEmpty && value.utf16.count <= 256 && value == value.trimmingCharacters(in: .whitespacesAndNewlines)
            }
        }
    }

    func matches(_ context: DesktopVerifiedTerminalExecutionContext, repository: RepoRoot) -> Bool {
        schemaVersion == 1 && hasExactExecutableMapping && context.isValid
            && organizationId == context.organizationId && workspaceId == context.workspaceId
            && sessionId == context.sessionId && membershipId == context.membershipId && deviceId == context.deviceId
            && goalId == context.goalId && goalVersionId == context.goalVersionId
            && repositoryId == context.repositoryId && repositoryBindingId == context.repositoryBindingId
            && authorityRevision == context.authorityRevision
            && jobId == context.engineeringExecutionJobId && executionRunId == context.executionRunId
            && writerLeaseId == context.writerLeaseId && writerEpoch == context.writerEpoch
            && writerFencingToken == context.writerFencingToken
            && terminalProofDigest == context.terminalProofDigest && changedPathsDigest == context.changedPathsDigest
            && candidateContentDigest == context.candidateContentDigest && baselineCommit == context.expectedHead
            && contractDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil
            && DesktopStore.normalizeRemoteIdentity(canonicalRemoteIdentity) == repository.normalizedRemoteIdentity
            && branch == repository.defaultBranch && verificationCriteria.count <= 64
            && (contractSchemaVersion == 2 || Set(verificationCriteria.map(\.criterionId)).count == verificationCriteria.count)
    }

    /// Compare all execution authority while treating the read-only reuse
    /// projection as independently refreshable evidence, not authority.
    func hasSameExecutionAuthority(as other: CandidateVerifierCloudAuthorityV1) -> Bool {
        schemaVersion == other.schemaVersion
            && organizationId == other.organizationId && workspaceId == other.workspaceId
            && sessionId == other.sessionId && membershipId == other.membershipId && deviceId == other.deviceId
            && goalId == other.goalId && goalVersionId == other.goalVersionId
            && repositoryId == other.repositoryId && repositoryBindingId == other.repositoryBindingId
            && authorityRevision == other.authorityRevision
            && canonicalRemoteIdentity == other.canonicalRemoteIdentity && branch == other.branch
            && baselineCommit == other.baselineCommit && jobId == other.jobId && executionRunId == other.executionRunId
            && writerLeaseId == other.writerLeaseId && writerEpoch == other.writerEpoch && writerFencingToken == other.writerFencingToken
            && allowedRelativePaths == other.allowedRelativePaths
            && terminalProofDigest == other.terminalProofDigest && changedPathsDigest == other.changedPathsDigest
            && candidateContentDigest == other.candidateContentDigest && contractDigest == other.contractDigest
            && contractSchemaVersion == other.contractSchemaVersion
            && verificationCriteria == other.verificationCriteria && proofObligationBindings == other.proofObligationBindings
    }
}

protocol DesktopCandidateVerifierCloudAPI: Sendable {
    func fetchCandidateVerifierAuthority(
        capability: DesktopReadonlyCapabilityGrant,
        jobId: String,
        executionRunId: String,
    ) async throws -> CandidateVerifierCloudAuthorityV1
}
