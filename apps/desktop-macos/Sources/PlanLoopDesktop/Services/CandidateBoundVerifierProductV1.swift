import Foundation
import CryptoKit

enum CandidateBoundVerifierProductV1Error: Error, Equatable {
    case authorityMismatch
    case verificationContractUnavailable
    case candidateReadbackMismatch
    case mutationProjectionRejected
}

struct CandidateBoundVerifierProductResultV1: Equatable, Sendable {
    let authority: CandidateVerifierCloudAuthorityV1
    let jobId: String
    let executionRunId: String
    let goalVersionId: String
    let repositoryBindingId: String
    let contractDigest: String
    let criterionId: String
    let claimId: String?
    let result: VerifierResultV1
}

struct CandidateBoundVerifierProductRunV1: Equatable, Sendable {
    /// Only executions that actually invoked the verifier appear here and can
    /// be considered by the Candidate Integrity evidence publisher.
    let executedResults: [CandidateBoundVerifierProductResultV1]
    /// Exact current Cloud evidence considered by the bounded Candidate
    /// Integrity review. It suppresses QEMU only when the independent product
    /// review is eligible and the immediate Cloud readback still matches.
    let proposedReuseEvidence: [CandidateVerifierReusableCandidateIntegrityEvidenceV1]
    /// Exact Cloud evidence used instead of running the verifier after the
    /// Candidate Integrity-only ACC-1/ACC-3/ACC-3.5 review is eligible.
    let reusedEvidence: [CandidateVerifierReusableCandidateIntegrityEvidenceV1]
    let reuseReviews: [CandidateIntegrityReuseProductReviewV1]
}

/// Product-scoped ACC review. ACC-2 is explicitly outside this capability;
/// this review is an observation and never grants authority by itself.
struct CandidateIntegrityReuseProductReviewV1: Equatable, Sendable {
    enum Disposition: String, Equatable, Sendable {
        case eligible = "ELIGIBLE"
        case ineligible = "INELIGIBLE"
        case notProven = "NOT_PROVEN"
    }

    struct SemanticOutputs: Equatable, Sendable {
        struct Evidence: Equatable, Sendable {
            let evidenceId: String
            let applicability: String
        }
        struct WriterEligibility: Equatable, Sendable {
            let disposition: String
            let writerLeaseId: String?
            let writerEpoch: Int?
            let writerFencingToken: Int?
        }
        struct MaterialOperation: Equatable, Sendable {
            let operation: String
            let disposition: String
        }

        let authorityDisposition: String
        let authorityReasonCode: String
        let authorityRevision: Int
        let scopeApprovalId: String
        let evidenceApplicability: [Evidence]
        let readyLaneSet: [String]
        let writerEligibility: WriterEligibility
        let requiredVerificationObligations: [String]
        let materialOperationDisposition: [MaterialOperation]
    }

    struct SemanticComparison: Equatable, Sendable {
        enum State: String, Equatable, Sendable { case equivalent = "EQUIVALENT", diverged = "DIVERGED", notComparable = "NOT_COMPARABLE" }
        let state: State
        let divergedOutputs: [String]
    }

    struct NormalVerifierOutcome: Equatable, Sendable {
        let status: String
        let necessaryNewEvidence: Bool
        let candidateContentDigest: String
        let runtimeIdentityDigest: String
        let sourceRefs: [String]
    }

    /// ACC-3.5 candidate-only proof shape. This is a projection of the exact
    /// authenticated Cloud readback and the locally rechecked QEMU identity.
    struct CandidateReuseProof: Equatable, Sendable {
        let evidenceId: String
        let goalId: String
        let goalVersionId: String
        let repositoryBindingId: String
        let jobId: String
        let executionRunId: String
        let authorityRevision: Int
        let writerLeaseId: String
        let writerEpoch: Int
        let writerFencingToken: Int
        let obligationId: String
        let claimId: String
        let verifierLaneId: String
        let semanticScope: String
        let candidateContentDigest: String
        let currentCandidateContentDigest: String
        let contractDigest: String
        let verifierId: String
        let verifierVersion: String
        let verifierPolicyVersion: String
        let runtimeIdentityDigest: String
        let currentRuntimeIdentityDigest: String
        let applicabilityDigest: String
        let freshnessExpiresAt: String
        let normalVerifierOutcome: NormalVerifierOutcome
        let sourceRefs: [String]
    }

    struct ProposedOmission: Equatable, Sendable {
        let verifierLaneId: String
        let obligationIds: [String]
        let evidenceId: String
    }

    struct ImpactScopedVerification: Equatable, Sendable {
        let disposition: String
        let proposedOmissions: [ProposedOmission]
        let sourceRefs: [String]
    }

    let evidenceId: String
    let obligationId: String
    let candidateContentDigest: String
    let normalSemanticOutputs: SemanticOutputs?
    let shadowSemanticOutputs: SemanticOutputs?
    let semanticComparison: SemanticComparison
    let semanticEquivalence: String
    let candidateReuseProof: CandidateReuseProof?
    let impactScopedVerification: ImpactScopedVerification
    let acc2Participation: String
    let acc3Disposition: String
    let verificationQuality: String
    let falseFastPathAdmissionCount: Int
    let falseEvidenceReuseCount: Int
    let falseStrategyBlockCount: Int
    let regressionEscapeDisposition: String
    let latencyDisposition: String
    let evidenceCoverage: String
    let sourceRefs: [String]
    let activationDisposition: Disposition
    let executionControl: String

    static func review(
        authority: CandidateVerifierCloudAuthorityV1,
        context: DesktopVerifiedTerminalExecutionContext,
        criterion: GoalAcceptanceCriterion,
        evidence: CandidateVerifierReusableCandidateIntegrityEvidenceV1,
        currentRuntimeIdentity: CandidateIntegrityRuntimeIdentityV1,
        freshAuthority: CandidateVerifierCloudAuthorityV1,
        repository: RepoRoot,
        now: Date,
    ) -> Self {
        let exactAuthorityContext = authority.matches(context, repository: repository)
            && freshAuthority.matches(context, repository: repository)
        let exactProof = exactAuthorityContext
            && authority.hasSameExecutionAuthority(as: freshAuthority)
            && freshAuthority.hasSameExecutionAuthority(as: authority)
            && (freshAuthority.reusableCandidateIntegrityEvidence ?? []).filter({ $0 == evidence }).count == 1
            && evidence.matches(authority: freshAuthority, criterion: criterion, now: now)
            && evidence.candidateContentDigest == context.candidateContentDigest
            && evidence.runtimeIdentity == currentRuntimeIdentity
            && evidence.verifierId == RegisteredVerifierV1.qemuReadonlyCandidateId
            && evidence.verifierVersion == RegisteredVerifierV1.version
            && evidence.verifierPolicyVersion == RegisteredVerifierV1.policyVersion

        let candidateOnlyScope = authority.contractSchemaVersion == 2
            && authority.verificationCriteria.count == 1
            && criterion.criterionId.utf8.elementsEqual(evidence.obligationId.utf8)
            && authority.proofObligationBindings?.count == 1
            && authority.proofObligationBindings?.first?.obligationId.utf8.elementsEqual(evidence.obligationId.utf8) == true
            && authority.proofObligationBindings?.first?.claimId.utf8.elementsEqual(evidence.claimId.utf8) == true
            && authority.proofObligationBindings?.first?.semanticScope == "CANDIDATE_INTEGRITY_V1"
        // The normal projection is compiled from the current Goal contract,
        // obligation binding, retained execution context, and Cloud evidence
        // applicability. The candidate-only shadow projection is derived
        // separately from the exact reuse proof below. Neither side copies
        // the other's output.
        let reuseProof = exactProof && candidateOnlyScope
            ? Self.makeCandidateReuseProof(authority: freshAuthority, evidence: evidence, runtimeIdentity: currentRuntimeIdentity)
            : nil
        let normal = exactProof && candidateOnlyScope
            ? Self.projectNormalSemanticOutputs(authority: authority, context: context, criterion: criterion, freshAuthority: freshAuthority, evidence: evidence, repository: repository, now: now)
            : nil
        let shadow = reuseProof.map(Self.projectCandidateReuseSemanticOutputs)
        let comparison: SemanticComparison
        if let normal, let shadow {
            let diverged = Self.divergedOutputs(normal, shadow)
            comparison = SemanticComparison(state: diverged.isEmpty ? .equivalent : .diverged, divergedOutputs: diverged)
        } else {
            comparison = SemanticComparison(state: .notComparable, divergedOutputs: [])
        }
        let acc3 = Self.projectImpactScopedVerification(proof: reuseProof)
        let falseEvidenceReuseCount = reuseProof.map {
            $0.normalVerifierOutcome.status == "PASS" && !$0.normalVerifierOutcome.necessaryNewEvidence ? 0 : 1
        } ?? 0
        let qualityPass = exactProof && candidateOnlyScope && reuseProof?.normalVerifierOutcome.status == "PASS"
            && reuseProof?.currentCandidateContentDigest == context.candidateContentDigest
            && reuseProof?.currentRuntimeIdentityDigest == reuseProof?.runtimeIdentityDigest
        let regressionPass = exactProof && candidateOnlyScope && reuseProof != nil
            && evidence.matches(authority: freshAuthority, criterion: criterion, now: now)
            && evidence.candidateContentDigest == context.candidateContentDigest
            && evidence.runtimeIdentity == currentRuntimeIdentity
        let eligible = exactProof && candidateOnlyScope && reuseProof != nil
            && acc3.proposedOmissions.count == 1
            && comparison.state == .equivalent
            && qualityPass && regressionPass && falseEvidenceReuseCount == 0
        let evidenceAvailable = exactProof && candidateOnlyScope && reuseProof != nil
            && acc3.proposedOmissions.count == 1
            && comparison.state != .notComparable
        let activationDisposition: Disposition = eligible ? .eligible : (evidenceAvailable ? .ineligible : .notProven)
        let productSourceRefs = Self.productSourceRefs(evidenceId: evidence.evidenceId)

        return Self(
            evidenceId: evidence.evidenceId,
            obligationId: evidence.obligationId,
            candidateContentDigest: evidence.candidateContentDigest,
            normalSemanticOutputs: normal,
            shadowSemanticOutputs: shadow,
            semanticComparison: comparison,
            semanticEquivalence: comparison.state.rawValue,
            candidateReuseProof: reuseProof,
            impactScopedVerification: acc3,
            acc2Participation: "NOT_ACTIVATED",
            acc3Disposition: acc3.disposition,
            verificationQuality: qualityPass ? "PASS" : "NOT_PROVEN",
            falseFastPathAdmissionCount: 0,
            falseEvidenceReuseCount: falseEvidenceReuseCount,
            falseStrategyBlockCount: 0,
            regressionEscapeDisposition: regressionPass ? "PASS" : "NOT_PROVEN",
            latencyDisposition: "NOT_PROVEN",
            evidenceCoverage: exactProof && candidateOnlyScope && reuseProof != nil ? "AVAILABLE" : "NOT_PROVEN",
            sourceRefs: productSourceRefs,
            activationDisposition: activationDisposition,
            executionControl: "NONE"
        )
    }

    private static func projectNormalSemanticOutputs(
        authority: CandidateVerifierCloudAuthorityV1,
        context: DesktopVerifiedTerminalExecutionContext,
        criterion: GoalAcceptanceCriterion,
        freshAuthority: CandidateVerifierCloudAuthorityV1,
        evidence: CandidateVerifierReusableCandidateIntegrityEvidenceV1,
        repository: RepoRoot,
        now: Date,
    ) -> SemanticOutputs? {
        guard authority.matches(context, repository: repository),
              freshAuthority.matches(context, repository: repository),
              authority.hasSameExecutionAuthority(as: freshAuthority),
              criterion.criterionId.utf8.elementsEqual(evidence.obligationId.utf8),
              authority.verificationCriteria.count == 1,
              authority.verificationCriteria.first?.criterionId.utf8.elementsEqual(criterion.criterionId.utf8) == true,
              (freshAuthority.reusableCandidateIntegrityEvidence ?? []).filter({ $0 == evidence }).count == 1,
              evidence.matches(authority: freshAuthority, criterion: criterion, now: now) else { return nil }
        return SemanticOutputs(
            authorityDisposition: "AUTHORIZED",
            authorityReasonCode: "CANDIDATE_VERIFIER_CONTEXT_MATCHED",
            authorityRevision: authority.authorityRevision,
            scopeApprovalId: "NOT_APPLICABLE_READ_ONLY_CANDIDATE_VERIFIER",
            evidenceApplicability: [.init(evidenceId: evidence.evidenceId, applicability: "REUSABLE")],
            readyLaneSet: ["verifier:\(criterion.criterionId)"],
            writerEligibility: .init(
                disposition: "UNKNOWN",
                writerLeaseId: authority.writerLeaseId,
                writerEpoch: authority.writerEpoch,
                writerFencingToken: authority.writerFencingToken,
            ),
            requiredVerificationObligations: [evidence.obligationId],
            materialOperationDisposition: [.init(
                operation: "CANDIDATE_INTEGRITY_EVIDENCE_REUSE_V1",
                disposition: "NON_MATERIAL",
            )],
        )
    }

    private static func makeCandidateReuseProof(
        authority: CandidateVerifierCloudAuthorityV1,
        evidence: CandidateVerifierReusableCandidateIntegrityEvidenceV1,
        runtimeIdentity: CandidateIntegrityRuntimeIdentityV1,
    ) -> CandidateReuseProof? {
        guard let runtimeDigest = digest(runtimeIdentity) else { return nil }
        let laneId = "verifier:\(evidence.obligationId)"
        let evidenceRef = "cloud:candidate-integrity-evidence:\(evidence.evidenceId)"
        let sourceRefs = productSourceRefs(evidenceId: evidence.evidenceId)
        return CandidateReuseProof(
            evidenceId: evidence.evidenceId,
            goalId: authority.goalId,
            goalVersionId: authority.goalVersionId,
            repositoryBindingId: authority.repositoryBindingId,
            jobId: authority.jobId,
            executionRunId: authority.executionRunId,
            authorityRevision: authority.authorityRevision,
            writerLeaseId: authority.writerLeaseId,
            writerEpoch: authority.writerEpoch,
            writerFencingToken: authority.writerFencingToken,
            obligationId: evidence.obligationId,
            claimId: evidence.claimId,
            verifierLaneId: laneId,
            semanticScope: "CANDIDATE_INTEGRITY_V1",
            candidateContentDigest: evidence.candidateContentDigest,
            currentCandidateContentDigest: authority.candidateContentDigest,
            contractDigest: evidence.contractDigest,
            verifierId: evidence.verifierId,
            verifierVersion: evidence.verifierVersion,
            verifierPolicyVersion: evidence.verifierPolicyVersion,
            runtimeIdentityDigest: runtimeDigest,
            currentRuntimeIdentityDigest: runtimeDigest,
            applicabilityDigest: evidence.applicabilityDigest,
            freshnessExpiresAt: evidence.freshnessExpiresAt,
            normalVerifierOutcome: NormalVerifierOutcome(
                status: "PASS",
                necessaryNewEvidence: false,
                candidateContentDigest: evidence.candidateContentDigest,
                runtimeIdentityDigest: runtimeDigest,
                sourceRefs: [evidenceRef],
            ),
            sourceRefs: sourceRefs,
        )
    }

    private static func projectCandidateReuseSemanticOutputs(_ proof: CandidateReuseProof) -> SemanticOutputs {
        SemanticOutputs(
            authorityDisposition: "AUTHORIZED",
            authorityReasonCode: "CANDIDATE_VERIFIER_CONTEXT_MATCHED",
            authorityRevision: proof.authorityRevision,
            scopeApprovalId: "NOT_APPLICABLE_READ_ONLY_CANDIDATE_VERIFIER",
            evidenceApplicability: [.init(evidenceId: proof.evidenceId, applicability: "REUSABLE")],
            // Keep the canonical verifier:<obligationId> lane identity used by
            // the existing Goal Continuation DAG compiler.
            readyLaneSet: [proof.verifierLaneId],
            writerEligibility: .init(
                disposition: "UNKNOWN",
                writerLeaseId: proof.writerLeaseId,
                writerEpoch: proof.writerEpoch,
                writerFencingToken: proof.writerFencingToken,
            ),
            requiredVerificationObligations: [proof.obligationId],
            materialOperationDisposition: [.init(
                operation: "CANDIDATE_INTEGRITY_EVIDENCE_REUSE_V1",
                disposition: "NON_MATERIAL",
            )],
        )
    }

    private static func projectImpactScopedVerification(proof: CandidateReuseProof?) -> ImpactScopedVerification {
        guard let proof else {
            return ImpactScopedVerification(disposition: "REQUIRED", proposedOmissions: [], sourceRefs: [])
        }
        return ImpactScopedVerification(
            disposition: "PROPOSED_EXACT_CANDIDATE_INTEGRITY_OMISSION",
            proposedOmissions: [.init(
                verifierLaneId: proof.verifierLaneId,
                obligationIds: [proof.obligationId],
                evidenceId: proof.evidenceId,
            )],
            sourceRefs: proof.sourceRefs,
        )
    }

    private static func divergedOutputs(_ normal: SemanticOutputs, _ shadow: SemanticOutputs) -> [String] {
        var result: [String] = []
        if normal.authorityDisposition != shadow.authorityDisposition
            || normal.authorityReasonCode != shadow.authorityReasonCode
            || normal.authorityRevision != shadow.authorityRevision
            || normal.scopeApprovalId != shadow.scopeApprovalId { result.append("AUTHORITY_DISPOSITION") }
        if normalizedEvidence(normal.evidenceApplicability) != normalizedEvidence(shadow.evidenceApplicability) { result.append("EVIDENCE_APPLICABILITY") }
        if normal.readyLaneSet.sorted(by: utf8Less) != shadow.readyLaneSet.sorted(by: utf8Less) { result.append("READY_LANE_SET") }
        if normal.writerEligibility != shadow.writerEligibility { result.append("WRITER_ELIGIBILITY") }
        if normal.requiredVerificationObligations.sorted(by: utf8Less) != shadow.requiredVerificationObligations.sorted(by: utf8Less) { result.append("REQUIRED_VERIFICATION_OBLIGATIONS") }
        if normal.materialOperationDisposition != shadow.materialOperationDisposition { result.append("MATERIAL_OPERATION_DISPOSITION") }
        return result
    }

    private static func normalizedEvidence(_ values: [SemanticOutputs.Evidence]) -> [SemanticOutputs.Evidence] {
        values.sorted { utf8Less($0.evidenceId, $1.evidenceId) }
    }

    private static func utf8Less(_ lhs: String, _ rhs: String) -> Bool {
        lhs.utf8.lexicographicallyPrecedes(rhs.utf8)
    }

    private static func digest<T: Encodable>(_ value: T) -> String? {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        guard let bytes = try? encoder.encode(value) else { return nil }
        return SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    }

    private static func productSourceRefs(evidenceId: String) -> [String] {
        [
            "cloud:candidate-verifier-authority-readback",
            "cloud:candidate-integrity-applicability:\(evidenceId)",
            "desktop:e1-candidate-content-identity",
            "desktop:registered-qemu-runtime-identity",
            "contract:acc1-six-output-candidate-projection",
            "contract:acc3-exact-candidate-omission",
            "desktop:candidate-reuse-fail-closed-guards",
        ]
    }
}

/// Bounded process-local scheduling only. These contexts already passed the
/// terminal retention checks; queue membership creates no execution authority.
struct CandidateVerifierPendingContextsV1 {
    private var pending: [DesktopVerifiedTerminalExecutionContext] = []
    private var active: DesktopVerifiedTerminalExecutionContext?

    mutating func enqueue(_ context: DesktopVerifiedTerminalExecutionContext) -> Bool {
        guard context.isValid, context.candidateContentDigest != nil else { return false }
        if let existing = ([active].compactMap { $0 } + pending).first(where: { $0.key == context.key }) {
            return existing == context
        }
        guard pending.count + (active == nil ? 0 : 1) < 32 else { return false }
        pending.append(context)
        return true
    }

    mutating func takeNext() -> DesktopVerifiedTerminalExecutionContext? {
        guard active == nil, !pending.isEmpty else { return nil }
        active = pending.removeFirst()
        return active
    }

    mutating func completeActive() { active = nil }
}

/// Formal local caller. It reads the current Cloud contract, opens the exact
/// retained E1 object, runs the product-approved implementation unless an
/// exact Candidate Integrity observation is freshly Cloud-proven reusable,
/// and rereads authority before accepting any result. No Cloud Evidence is
/// written here.
@MainActor
final class CandidateBoundVerifierProductV1 {
    private let execution: CandidateBoundVerifierExecutionV1

    init(execution: CandidateBoundVerifierExecutionV1 = CandidateBoundVerifierExecutionV1()) {
        self.execution = execution
    }

    func verify(
        context: DesktopVerifiedTerminalExecutionContext,
        repository: RepoRoot,
        candidateBytesRoot: URL,
        scratchRoot: URL,
        readAuthority: () async throws -> CandidateVerifierCloudAuthorityV1,
    ) async throws -> CandidateBoundVerifierProductRunV1 {
        let authority = try await readAuthority()
        guard authority.matches(context, repository: repository) else { throw CandidateBoundVerifierProductV1Error.authorityMismatch }
        // V2 contains only explicit executable selections. Never silently drop
        // an unsupported selected verifier or treat a TEST class as a default.
        let criteria = authority.contractSchemaVersion == 2 ? authority.verificationCriteria
            : authority.verificationCriteria.filter { $0.verification.verifierId == RegisteredVerifierV1.qemuReadonlyCandidateId }
        guard !criteria.isEmpty, criteria.count <= 16 else { throw CandidateBoundVerifierProductV1Error.verificationContractUnavailable }
        for criterion in criteria { try execution.validateContract(criterion.verification) }
        let run = try await AcceptedCandidateEscrowLocalReadbackV1.withVerifiedBytes(
            rootURL: candidateBytesRoot, terminalContext: context,
            expectedCandidateContentDigest: authority.candidateContentDigest,
            expectedChangedPathsDigest: authority.changedPathsDigest,
        ) { metadata, patch, files in
            guard metadata.candidateContentDigest == authority.candidateContentDigest,
                  metadata.changedPathsDigest == authority.changedPathsDigest else {
                throw CandidateBoundVerifierProductV1Error.candidateReadbackMismatch
            }
            let candidate = try CandidateVerifierEscrowProjectionV1.project(
                baselineCommit: authority.baselineCommit, patch: patch, files: files,
                candidateDigest: metadata.candidateContentDigest, allowedRelativePaths: authority.allowedRelativePaths,
                repository: repository, under: scratchRoot,
            )
            var results: [CandidateBoundVerifierProductResultV1] = []
            var pendingReuse: [(criterion: GoalAcceptanceCriterion, evidence: CandidateVerifierReusableCandidateIntegrityEvidenceV1, runtimeIdentity: CandidateIntegrityRuntimeIdentityV1)] = []
            var reused: [CandidateVerifierReusableCandidateIntegrityEvidenceV1] = []
            var reviews: [CandidateIntegrityReuseProductReviewV1] = []
            for criterion in criteria {
                try Task.checkCancellation()
                let offeredReuse = (authority.reusableCandidateIntegrityEvidence ?? []).filter {
                    $0.matches(authority: authority, criterion: criterion, now: Date())
                }
                if offeredReuse.count == 1,
                   let localIdentity = try? self.execution.currentCandidateIntegrityRuntimeIdentity(
                    candidate: candidate,
                    registeredRepository: repository,
                    scratchRoot: scratchRoot,
                    verification: criterion.verification,
                   ),
                   localIdentity == offeredReuse[0].runtimeIdentity {
                    let evidence = offeredReuse[0]
                    pendingReuse.append((criterion, evidence, localIdentity))
                    // ACC-1/ACC-3/ACC-3.5 product review is deliberately
                    // restricted to this exact Cloud-projected Candidate
                    // Integrity proof; no generic obligation mapping is used.
                    // ACC-2 strategy blocking is explicitly not activated.
                    // Revalidate Cloud authority immediately before suppressing
                    // QEMU; a missing/expired row falls through to normal QEMU.
                    var currentAuthority: CandidateVerifierCloudAuthorityV1?
                    do {
                        let current = try await readAuthority()
                        if authority.hasSameExecutionAuthority(as: current), current.matches(context, repository: repository) {
                            currentAuthority = current
                        }
                    } catch is CancellationError {
                        throw CancellationError()
                    } catch {
                        // Fresh readback failure disables reuse and retains
                        // Normal QEMU verification.
                    }
                    if let current = currentAuthority {
                        let review = CandidateIntegrityReuseProductReviewV1.review(
                            authority: authority,
                            context: context,
                            criterion: criterion,
                            evidence: evidence,
                            currentRuntimeIdentity: localIdentity,
                            freshAuthority: current,
                            repository: repository,
                            now: Date(),
                        )
                        reviews.append(review)
                        if review.activationDisposition == .eligible {
                            reused.append(evidence)
                            continue
                        }
                    }
                }
                let result = try await self.execution.execute(candidate: candidate, registeredRepository: repository, scratchRoot: scratchRoot, verification: criterion.verification)
                results.append(CandidateBoundVerifierProductResultV1(
                    authority: authority,
                    jobId: authority.jobId, executionRunId: authority.executionRunId,
                    goalVersionId: authority.goalVersionId, repositoryBindingId: authority.repositoryBindingId,
                    contractDigest: authority.contractDigest, criterionId: criterion.criterionId,
                    claimId: authority.proofObligationBindings?.first(where: { $0.obligationId.utf8.elementsEqual(criterion.criterionId.utf8) })?.claimId,
                    result: result,
                ))
            }
            if results.isEmpty, reused.count == criteria.count {
                return CandidateBoundVerifierProductRunV1(
                    executedResults: [],
                    proposedReuseEvidence: reused,
                    reusedEvidence: reused,
                    reuseReviews: reviews,
                )
            }
            // The applicability projection is refreshed after normal QEMU
            // verification. Authority changes reject the whole product result.
            // Evidence that expired or disappeared while the candidate was
            // being checked only removes the shadow reuse proposal; it never
            // changes the verifier work that already ran.
            let refreshedAuthority: CandidateVerifierCloudAuthorityV1?
            do {
                let current = try await readAuthority()
                guard authority.hasSameExecutionAuthority(as: current) else {
                    throw CandidateBoundVerifierProductV1Error.authorityMismatch
                }
                refreshedAuthority = current
            } catch is CancellationError {
                throw CancellationError()
            } catch CandidateBoundVerifierProductV1Error.authorityMismatch {
                throw CandidateBoundVerifierProductV1Error.authorityMismatch
            } catch {
                // A failed freshness read disables the shadow reuse proposal.
                // The normal verifier result remains available to the existing
                // Cloud publisher, which performs its own authority checks.
                refreshedAuthority = nil
            }
            var proposedReuse: [CandidateVerifierReusableCandidateIntegrityEvidenceV1] = []
            proposedReuse.append(contentsOf: reused)
            for pending in pendingReuse where !proposedReuse.contains(where: { $0.evidenceId == pending.evidence.evidenceId }) {
                let refreshed = refreshedAuthority.map { current in
                    (current.reusableCandidateIntegrityEvidence ?? []).filter {
                        $0 == pending.evidence && $0.matches(authority: current, criterion: pending.criterion, now: Date())
                    }
                } ?? []
                // `candidate` is the immutable value decoded from E1 and has
                // already been materialized and tree-hashed by the preflight.
                // Recheck its content identity after the Cloud readback before
                // reusing the observation.
                if refreshed.count == 1,
                   candidate.candidateContentDigest == pending.evidence.candidateContentDigest {
                    proposedReuse.append(pending.evidence)
                }
            }
            return CandidateBoundVerifierProductRunV1(
                executedResults: results,
                proposedReuseEvidence: proposedReuse,
                reusedEvidence: reused,
                reuseReviews: reviews,
            )
        }
        return run
    }
}

/// E1 has exact bytes, but deliberately carries no invented file-state flag.
/// Git derives deletion state by applying the unchanged patch to a private
/// baseline index. This projection does not replace or alter the materializer.
enum CandidateVerifierEscrowProjectionV1 {
    static func project(
        baselineCommit: String, patch: Data, files: [(path: String, bytes: Data)],
        candidateDigest: String, allowedRelativePaths: [String], repository: RepoRoot, under scratchRoot: URL,
    ) throws -> CandidateVerifierMaterialInputV1 {
        guard !allowedRelativePaths.isEmpty,
              allowedRelativePaths.allSatisfy(DesktopTrustedExecutionPathSelection.isCanonicalRelativePath) else {
            throw CandidateBoundVerifierProductV1Error.mutationProjectionRejected
        }
        let root = scratchRoot.resolvingSymlinksInPath().appendingPathComponent("verifier-index-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? FileManager.default.removeItem(at: root) }
        let clone = root.appendingPathComponent("repository")
        let patchURL = root.appendingPathComponent("candidate.patch")
        try patch.write(to: patchURL, options: .atomic)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: patchURL.path)
        _ = try git(["clone", "--local", "--no-hardlinks", "--no-checkout", "--", repository.path, clone.path], under: root)
        _ = try git(["-C", clone.path, "read-tree", baselineCommit], under: root)
        _ = try git(["-C", clone.path, "apply", "--cached", "--binary", "--", patchURL.path], under: root)
        let allPaths = try paths(git(["-C", clone.path, "diff", "--cached", "--no-ext-diff", "--no-renames", "--name-only", "-z", baselineCommit, "--"], under: root))
        let deleted = try paths(git(["-C", clone.path, "diff", "--cached", "--no-ext-diff", "--no-renames", "--name-only", "--diff-filter=D", "-z", baselineCommit, "--"], under: root))
        guard allPaths == Set(files.map(\.path)), deleted.isSubset(of: allPaths),
              files.filter({ deleted.contains($0.path) }).allSatisfy({ $0.bytes.isEmpty }) else {
            throw CandidateBoundVerifierProductV1Error.mutationProjectionRejected
        }
        // A deleted tracked file cannot serve as a directory prefix after the
        // patch replaces it with a directory.
        guard allPaths.allSatisfy({ path in
            allowedRelativePaths.contains { allowed in
                path == allowed || (!deleted.contains(allowed) && path.hasPrefix(allowed + "/"))
            }
        }) else { throw CandidateBoundVerifierProductV1Error.mutationProjectionRejected }
        return CandidateVerifierMaterialInputV1(
            baselineCommit: baselineCommit, binaryPatch: patch,
            files: files.map { CandidateVerifierEntryV1(path: $0.path, bytes: $0.bytes, kind: deleted.contains($0.path) ? .deletedFile : .regularFile) },
            candidateContentDigest: candidateDigest,
        )
    }

    private static func paths(_ data: Data) throws -> Set<String> {
        var result = Set<String>()
        for value in data.split(separator: 0) {
            guard let path = String(data: value, encoding: .utf8), result.insert(path).inserted else { throw CandidateBoundVerifierProductV1Error.mutationProjectionRejected }
        }
        return result
    }

    private static func git(_ arguments: [String], under root: URL) throws -> Data {
        let output = root.appendingPathComponent("git-output-\(UUID().uuidString)")
        guard FileManager.default.createFile(atPath: output.path, contents: nil, attributes: [.posixPermissions: 0o600]) else { throw CandidateBoundVerifierProductV1Error.mutationProjectionRejected }
        guard let handle = FileHandle(forWritingAtPath: output.path) else { throw CandidateBoundVerifierProductV1Error.mutationProjectionRejected }
        defer { try? handle.close(); try? FileManager.default.removeItem(at: output) }
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/git")
        process.arguments = ["-c", "core.fsmonitor=false", "-c", "diff.external=", "-c", "core.hooksPath=/dev/null"] + arguments
        process.environment = ["LC_ALL": "C", "PATH": "/usr/bin:/bin", "GIT_TERMINAL_PROMPT": "0", "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null"]
        process.standardOutput = handle
        process.standardError = FileHandle.nullDevice
        try process.run(); process.waitUntilExit()
        guard process.terminationStatus == 0,
              let length = (try FileManager.default.attributesOfItem(atPath: output.path)[.size] as? NSNumber)?.intValue,
              length <= 4 * 1024 * 1024 else { throw CandidateBoundVerifierProductV1Error.mutationProjectionRejected }
        return try Data(contentsOf: output)
    }
}
