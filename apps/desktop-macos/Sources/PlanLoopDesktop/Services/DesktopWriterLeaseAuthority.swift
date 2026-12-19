import Foundation

struct DesktopWriterLeaseRenewalProofFactsV1: Equatable, Sendable {
    let organizationId: String
    let workspaceId: String
    let sessionId: String
    let deviceId: String
    let goalId: String
    let goalVersionId: String
    let repositoryId: String
    let repositoryBindingId: String
    let jobId: String
    let executionRunId: String
    let leaseId: String
    let expectedEpoch: Int
    let expectedFencingToken: Int
    let expectedExpiresAt: String
    let expectedRenewBy: String
    let requestId: String
    let nonce: String
    let issuedAt: String
    let locationRevision: Int
    let locationPathDigest: String
}

struct DesktopWriterLeaseRenewalDeviceProofV1: Encodable, Equatable, Sendable {
    let requestId: String
    let nonce: String
    let issuedAt: String
    let locationRevision: Int
    let locationPathDigest: String
    let deviceKeySignature: String
}

/// Cloud's existing writer-lease authority endpoint is a custody readback,
/// not an execution admission. This mirror deliberately preserves that ceiling.
struct DesktopWriterLeaseRenewalRequest: Equatable, Sendable {
    let organizationId: String
    let workspaceId: String
    let sessionId: String
    let deviceId: String
    let goalId: String
    let goalVersionId: String
    let repositoryId: String
    let repositoryBindingId: String
    let jobId: String
    let executionRunId: String
    let leaseId: String
    let expectedEpoch: Int
    let expectedFencingToken: Int
    let expectedExpiresAt: String
    let expectedRenewBy: String
    let locationRevision: Int
    let locationPathDigest: String

    init(
        organizationId: String,
        workspaceId: String,
        sessionId: String,
        deviceId: String,
        goalId: String,
        goalVersionId: String,
        repositoryId: String,
        repositoryBindingId: String,
        jobId: String,
        executionRunId: String,
        leaseId: String,
        expectedEpoch: Int,
        expectedFencingToken: Int,
        expectedExpiresAt: String,
        expectedRenewBy: String,
        locationRevision: Int,
        locationPathDigest: String,
    ) {
        self.organizationId = organizationId
        self.workspaceId = workspaceId
        self.sessionId = sessionId
        self.deviceId = deviceId
        self.goalId = goalId
        self.goalVersionId = goalVersionId
        self.repositoryId = repositoryId
        self.repositoryBindingId = repositoryBindingId
        self.jobId = jobId
        self.executionRunId = executionRunId
        self.leaseId = leaseId
        self.expectedEpoch = expectedEpoch
        self.expectedFencingToken = expectedFencingToken
        self.expectedExpiresAt = expectedExpiresAt
        self.expectedRenewBy = expectedRenewBy
        self.locationRevision = locationRevision
        self.locationPathDigest = locationPathDigest
    }

    init?(
        admission: DesktopExecutionAdmissionBinding,
        organizationId: String,
        locationRevision: Int,
        locationPathDigest: String,
    ) {
        guard let jobId = admission.engineeringExecutionJobId else { return nil }
        self.organizationId = organizationId
        workspaceId = admission.workspaceId
        sessionId = admission.sessionId
        deviceId = admission.deviceId
        goalId = admission.goalId
        goalVersionId = admission.goalVersionId
        repositoryId = admission.repositoryId
        repositoryBindingId = admission.repositoryBindingId
        self.jobId = jobId
        executionRunId = admission.writerLease.executionRunId
        leaseId = admission.writerLease.leaseId
        expectedEpoch = admission.writerLease.epoch
        expectedFencingToken = admission.writerLease.fencingToken
        expectedExpiresAt = admission.writerLease.expiresAt
        expectedRenewBy = admission.writerLease.renewBy
        self.locationRevision = locationRevision
        self.locationPathDigest = locationPathDigest
    }
}

struct DesktopWriterLeaseRenewalWireRequestV1: Encodable, Equatable, Sendable {
    let workspaceId: String
    let sessionId: String
    let deviceId: String
    let goalId: String
    let goalVersionId: String
    let repositoryId: String
    let repositoryBindingId: String
    let jobId: String
    let executionRunId: String
    let leaseId: String
    let expectedEpoch: Int
    let expectedFencingToken: Int
    let expectedExpiresAt: String
    let expectedRenewBy: String
    let deviceProof: DesktopWriterLeaseRenewalDeviceProofV1

    init(
        request: DesktopWriterLeaseRenewalRequest,
        deviceProof: DesktopWriterLeaseRenewalDeviceProofV1,
    ) {
        workspaceId = request.workspaceId
        sessionId = request.sessionId
        deviceId = request.deviceId
        goalId = request.goalId
        goalVersionId = request.goalVersionId
        repositoryId = request.repositoryId
        repositoryBindingId = request.repositoryBindingId
        jobId = request.jobId
        executionRunId = request.executionRunId
        leaseId = request.leaseId
        expectedEpoch = request.expectedEpoch
        expectedFencingToken = request.expectedFencingToken
        expectedExpiresAt = request.expectedExpiresAt
        expectedRenewBy = request.expectedRenewBy
        self.deviceProof = deviceProof
    }
}

protocol DesktopWriterLeaseAuthorityCloudAPI: Sendable {
    func renewWriterLease(
        accessToken: String,
        request: DesktopWriterLeaseRenewalRequest,
    ) async throws -> DesktopWriterLeaseCustodyReadback

    func fetchWriterLeaseAuthority(
        accessToken: String,
        workspaceId: String,
        repositoryBindingId: String,
    ) async throws -> DesktopWriterLeaseCustodyReadback

    func recordWriterLeaseTerminal(
        accessToken: String,
        workspaceId: String,
        repositoryBindingId: String,
        leaseId: String,
        expectedEpoch: Int,
        expectedFencingToken: Int,
        expectedLeaseDigest: String,
        terminalProofDigest: String,
        candidateContentDigest: String?,
        canonicalHead: String,
        changedPathsDigest: String,
        executionStatus: String?,
        testSummary: String?,
        buildSummary: String?,
    ) async throws -> DesktopWriterLeaseCustodyReadback

    func closeNoChangeWriterLease(
        accessToken: String,
        facts: WriterLeaseNoChangeObservationFactsV1,
    ) async throws -> DesktopWriterLeaseCustodyReadback

    func releaseWriterLease(
        accessToken: String,
        workspaceId: String,
        goalId: String,
        jobId: String,
        executionRunId: String,
        repositoryBindingId: String,
        leaseId: String,
        expectedEpoch: Int,
        expectedFencingToken: Int,
        expectedLeaseDigest: String,
        terminalProofDigest: String,
        candidateContentDigest: String?,
        canonicalHead: String,
        changedPathsDigest: String,
        executionStatus: String?,
        testSummary: String?,
        buildSummary: String?,
        integrationCustodyRevision: Int,
    ) async throws -> DesktopWriterLeaseCustodyReadback
}

extension DesktopWriterLeaseAuthorityCloudAPI {
    func closeNoChangeWriterLease(
        accessToken: String,
        facts: WriterLeaseNoChangeObservationFactsV1,
    ) async throws -> DesktopWriterLeaseCustodyReadback {
        throw CloudDeviceClientError.invalidResponse
    }
}


extension DesktopWriterLeaseAuthorityCloudAPI {
    func renewWriterLease(
        accessToken: String,
        request: DesktopWriterLeaseRenewalRequest,
    ) async throws -> DesktopWriterLeaseCustodyReadback {
        throw CloudDeviceClientError.invalidResponse
    }
}

struct EngineeringExecutionJobClaim: Decodable, Equatable, Sendable {
    let jobId: String
    let intentId: String
    let intentRevisionId: String
    let goalId: String
    let goalVersionId: String
    let repositoryId: String
    let repositoryBindingId: String
    let deviceId: String
    let executionRunId: String?
    let requestedPaths: [String]
    let status: String
    let createdAt: String
    let claimedAt: String
    /// Present only when Cloud verified a successor's lineage against the
    /// session-bound root before it claimed the Job.
    let successorRootIntentId: String?
    var unstartedRecoveryLeaseId: String? = nil

    var isInitialClaim: Bool { status == "CLAIMED" && executionRunId == nil && unstartedRecoveryLeaseId == nil }

    var isUnstartedRecoveryCandidate: Bool {
        status == "RUNNING" && successorRootIntentId == nil
            && executionRunId.flatMap(UUID.init(uuidString:)) != nil
            && unstartedRecoveryLeaseId.flatMap(UUID.init(uuidString:)) != nil
    }

    func matchesBoundRootIntent(_ rootIntentId: String) -> Bool {
        guard !rootIntentId.isEmpty, !intentId.isEmpty else { return false }
        if intentId == rootIntentId { return successorRootIntentId == nil }
        return successorRootIntentId == rootIntentId
    }
}

struct DesktopUnstartedWriterRecoveryProof: Encodable, Equatable, Sendable {
    let jobId: String
    let executionRunId: String
    let predecessorLeaseId: String
    let companionObservationDigest: String
}

struct EngineeringExecutionJobResultReadback: Decodable, Equatable, Sendable {
    let jobId: String
    let executionRunId: String
    let status: String
    let terminalAt: String
}

struct DesktopExecutionScopeApprovalReadback: Decodable, Sendable {
    let id: String
    let organizationId: String
    let workspaceId: String
    let goalId: String
    let goalVersionId: String
    let repositoryBindingId: String
    let scopeDigest: String
    let status: String
    let allowedRelativePaths: [String]
}

protocol DesktopExecutionScopeApprovalCloudAPI: Sendable {
    func approveInitialExecutionScope(
        accessToken: String,
        workspaceId: String,
        job: EngineeringExecutionJobClaim,
        allowedRelativePaths: [String],
        action: String,
    ) async throws -> DesktopExecutionScopeApprovalReadback
}

struct EngineeringExecutionPmAcceptanceCandidateReadback: Decodable, Equatable, Sendable {
    let custodyRevision: Int
    let baselineCommit: String
    /// Exactly one is present: legacy V1 escrow identity or V2 candidate identity.
    let escrowDigest: String?
    let candidateContentDigest: String?
    let diffSha256: String
    let changedPathsDigest: String
}

/// Bounded projection of the existing owner/admin-only PM acceptance
/// readback. It contains no evidence payloads, bearer material, or free-form
/// decision detail.
struct EngineeringExecutionPmAcceptanceReadback: Decodable, Equatable, Sendable {
    let id: String
    let organizationId: String
    let workspaceId: String
    let goalId: String
    let jobId: String
    let goalVersionId: String
    let repositoryBindingId: String
    let repositoryId: String
    let deviceId: String
    let executionRunId: String
    let terminalProofDigest: String
    let reviewedCandidate: EngineeringExecutionPmAcceptanceCandidateReadback
    let decision: String
    let acceptedClaimCeiling: String?
    let decisionDigest: String
    let auditEventId: String
    let decidedAt: String
    let verifierId: String
    let verifierVersion: String
    let evidenceDigest: String
}

struct AcceptedCandidateEscrowFileIdentityV1: Codable, Equatable, Sendable {
    let path: String
    let byteLength: Int
    let sha256: String
}

struct AcceptedCandidateEscrowAuthorityManifestReadback: Decodable, Equatable, Sendable {
    let schemaVersion: Int
    let status: String
    let organizationId: String
    let workspaceId: String
    let goalId: String
    let goalVersionId: String
    let repositoryBindingId: String
    let repositoryId: String
    let deviceId: String
    let jobId: String
    let executionRunId: String
    let terminalProofDigest: String
    let candidateContentDigest: String
    let custodyRevision: Int
    let baselineCommit: String
    let acceptedDiffSha256: String
    let changedPathsDigest: String
    let changedPaths: [String]
    let files: [AcceptedCandidateEscrowFileIdentityV1]
    let reviewEvidenceSetDigest: String
    let verifierEvidenceDigest: String
    let pmAcceptanceDigest: String
    let candidateIdentityPreserved: Bool
    let exactBytesRecovered: Bool
    let durableEscrowProven: Bool
    let escrowDigest: String
}

struct AcceptedCandidateEscrowAuthorityReadback: Decodable, Equatable, Sendable {
    let id: String
    let organizationId: String
    let workspaceId: String
    let goalId: String
    let goalVersionId: String
    let repositoryBindingId: String
    let repositoryId: String
    let deviceId: String
    let jobId: String
    let executionRunId: String
    let pmAcceptanceId: String
    let terminalProofDigest: String
    let candidateContentDigest: String
    let custodyRevision: Int
    let baselineCommit: String
    let acceptedDiffSha256: String
    let changedPathsDigest: String
    let reviewEvidenceSetDigest: String
    let verifierEvidenceDigest: String
    let pmAcceptanceDigest: String
    let acceptedEscrowDigest: String
    let durableEscrowProven: Bool
    let manifest: AcceptedCandidateEscrowAuthorityManifestReadback
    let requestDigest: String
    let auditEventId: String
    let createdAt: String
}

/// Minimal immutable execution facts retained after the exact terminal proof,
/// WriterLease release, and Cloud Job result have all been accepted. This does
/// not contain candidate bytes, escrow facts, bearer material, or free-form
/// summaries.
struct DesktopVerifiedTerminalExecutionContext: Codable, Equatable, Sendable {
    let organizationId: String
    let workspaceId: String
    let sessionId: String
    let membershipId: String
    let deviceId: String
    let intentId: String
    let repositoryId: String
    let goalId: String
    let goalVersionId: String
    let repositoryBindingId: String
    let authorityRevision: Int
    let engineeringExecutionJobId: String
    let executionRunId: String
    let writerLeaseId: String
    let writerEpoch: Int
    let writerFencingToken: Int
    let expectedHead: String
    let terminalProofDigest: String
    let terminalStatus: String
    let canonicalHead: String
    let changedPathsDigest: String
    var candidateContentDigest: String? = nil
    var repositoryObservation: DesktopExecutionAdmissionRepositoryObservation? = nil
    var workspaceObservation: DesktopExecutionOwnerProtocolV2.WorkspaceObservation? = nil
    var companionInventory: DesktopGoalGitCustodyObservationV2CompanionInventory? = nil
    var companionInventoryStatus: DesktopCompanionInventoryStatusV2? = nil
    var readObservationAnchors: DesktopMCPReadObservationAnchorsV2? = nil
    let retainedAt: String
    // Optional for backward-compatible decoding of older retained terminal
    // records. New records carry these exact owner facts for read-only
    // Candidate Integrity readback after the Writer admission is released.
    var ownerBindingId: String? = nil
    var admissionRequestId: String? = nil
    var planVersionId: String? = nil
    var scopeDigest: String? = nil

    var key: String { "\(engineeringExecutionJobId.lowercased()):\(executionRunId.lowercased())" }

    var hasV2CompanionEvidence: Bool {
        companionInventoryStatus != nil || companionInventory != nil
            || readObservationAnchors != nil
    }

    /// Returns the first fail-closed reason for the V2 lane. This deliberately
    /// does not compare the legacy status digest; only the same raw porcelain
    /// digest from MCP and Companion is comparable.
    func v2ObservationBlocker(now: Date = Date()) -> String? {
        guard hasV2CompanionEvidence else { return nil }
        guard companionInventoryStatus == .pass,
              let inventory = companionInventory,
              inventory.status == "PASS",
              inventory.completeness == "COMPLETE" else { return "COMPANION_INVENTORY_NOT_COMPLETE" }
        guard let repository = repositoryObservation,
              let workspace = workspaceObservation,
              let writerIdentity = workspace.workspaceIdentity else { return "TERMINAL_WORKTREE_IDENTITY_NOT_PROVEN" }
        guard writerIdentity.pathDigest.caseInsensitiveCompare(repository.worktreeIdentity.pathDigest) != .orderedSame else {
            return "WRITER_IDENTITY_NOT_DISTINCT_FROM_REPOSITORY"
        }
        guard inventory.repositoryPathDigest.caseInsensitiveCompare(repository.worktreeIdentity.pathDigest) == .orderedSame else {
            return "COMPANION_REPOSITORY_IDENTITY_MISMATCH"
        }
        guard let anchors = readObservationAnchors, anchors.isValid else { return "MCP_READ_OBSERVATION_NOT_PROVEN" }
        guard anchors.worktreeIdentity.status == "PROVEN" else { return "MCP_WRITER_IDENTITY_NOT_PROVEN" }
        guard anchors.gitProbeStatus == "COMPLETE",
              anchors.observationCoherence == "COHERENT",
              anchors.observationId != nil else { return "MCP_READ_OBSERVATION_NOT_COMPLETE" }
        guard anchors.worktreeIdentity.pathDigest?.caseInsensitiveCompare(writerIdentity.pathDigest) == .orderedSame,
              anchors.worktreeIdentity.device == writerIdentity.device,
              anchors.worktreeIdentity.inode == writerIdentity.inode else { return "MCP_WRITER_IDENTITY_NOT_PROVEN" }
        let writerMatches = inventory.worktrees.filter {
            $0.canonicalPathDigest.caseInsensitiveCompare(writerIdentity.pathDigest) == .orderedSame
                && $0.device == writerIdentity.device
                && $0.inode == writerIdentity.inode
        }
        guard writerMatches.count == 1, let writer = writerMatches.first else { return "COMPANION_WRITER_IDENTITY_NOT_UNIQUE" }
        guard writer.identityStatus == "PROVEN", writer.statusCompleteness == "COMPLETE",
              writer.rawStatusDigest != nil, writer.changedPathDigest != nil,
              writer.head?.caseInsensitiveCompare(workspace.currentHead) == .orderedSame,
              writer.head?.caseInsensitiveCompare(canonicalHead) == .orderedSame,
              anchors.headAnchor?.caseInsensitiveCompare(writer.head ?? "") == .orderedSame else {
            return "COMPANION_WRITER_TERMINAL_HEAD_OR_STATUS_NOT_PROVEN"
        }
        guard anchors.statusDigest == writer.rawStatusDigest else { return "MCP_COMPANION_RAW_STATUS_MISMATCH" }
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        func isFresh(_ value: String) -> Bool {
            guard let date = formatter.date(from: value), date <= now else { return false }
            return now.timeIntervalSince(date) <= 5 * 60
        }
        guard isFresh(inventory.observedAt), isFresh(anchors.observedAt) else { return "V2_OBSERVATION_STALE_OR_FUTURE" }
        guard writer.bindingStatus == "MATCHED", writer.owner == "CURRENT_GOAL",
              writer.goalId == goalId, writer.goalState == "ACTIVE", writer.writerCustody == "ACTIVE" else {
            return "COMPANION_WRITER_AUTHORITY_NOT_BOUND"
        }
        // The terminal inventory predates PM acceptance. If it contains an
        // authority binding, it must agree; otherwise the producer joins the
        // independently verified Cloud authorities before signing.
        if let binding = writer.binding {
            guard binding.repositoryBindingId == repositoryBindingId, binding.goalId == goalId,
                  binding.goalVersionId == goalVersionId, binding.writerLeaseId == writerLeaseId,
                  binding.writerEpoch == writerEpoch, binding.writerFencingToken == writerFencingToken,
                  binding.custodyRevision > 0,
                  binding.authorityDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
                return "COMPANION_WRITER_AUTHORITY_NOT_BOUND"
            }
        }
        return nil
    }

    var isValid: Bool {
        let uuids = [organizationId, workspaceId, sessionId, membershipId, deviceId, repositoryId, goalId,
                     goalVersionId, repositoryBindingId, engineeringExecutionJobId, executionRunId]
        let digest = "^[a-f0-9]{64}$"
        let commit = "^(?:[a-f0-9]{40}|[a-f0-9]{64})$"
        let repositoryObservationValid = repositoryObservation.map { observation in
            observation.isValid && observation.head.caseInsensitiveCompare(expectedHead) == .orderedSame
        } ?? true
        let workspaceObservationValid = workspaceObservation.map { observation in
            let branchValid = observation.branchRef.map {
                $0.range(of: "^[A-Za-z0-9._/-]{1,255}$", options: .regularExpression) != nil && !$0.contains("..")
            } ?? true
            let statusDigestValid = observation.worktreeStatusDigest.map {
                $0.range(of: digest, options: .regularExpression) != nil
            } ?? true
            let identityValid = observation.workspaceIdentity.map { identity in
                identity.pathDigest.range(of: digest, options: .regularExpression) != nil
                    && identity.device.range(of: "^[0-9]{1,32}$", options: .regularExpression) != nil
                    && identity.inode.range(of: "^[0-9]{1,32}$", options: .regularExpression) != nil
                    && (UInt64(identity.inode) ?? 0) > 0
            } ?? true
            return branchValid && statusDigestValid && identityValid
                && ["CLEAN", "DIRTY"].contains(observation.worktreeState)
                && ["EMPTY", "CONTAMINATED", "UNKNOWN"].contains(observation.indexState)
                && observation.currentHead.range(of: commit, options: .regularExpression) != nil
                && observation.currentHead.caseInsensitiveCompare(canonicalHead) == .orderedSame
        } ?? true
        let readbackIdentityValid = (ownerBindingId.map { $0.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$", options: .regularExpression) != nil } ?? true)
            && (admissionRequestId.map { UUID(uuidString: $0) != nil } ?? true)
            && (planVersionId.map { UUID(uuidString: $0) != nil } ?? true)
            && (scopeDigest.map { $0.range(of: digest, options: .regularExpression) != nil } ?? true)
        let timestampFormatter = ISO8601DateFormatter()
        timestampFormatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return uuids.allSatisfy { UUID(uuidString: $0) != nil }
            && intentId.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$", options: .regularExpression) != nil
            && writerLeaseId.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$", options: .regularExpression) != nil
            && authorityRevision > 0 && writerEpoch > 0 && writerFencingToken > 0
            && expectedHead.range(of: commit, options: .regularExpression) != nil
            && canonicalHead.range(of: commit, options: .regularExpression) != nil
            && terminalProofDigest.range(of: digest, options: .regularExpression) != nil
            && changedPathsDigest.range(of: digest, options: .regularExpression) != nil
            && (candidateContentDigest == nil || candidateContentDigest?.range(of: digest, options: .regularExpression) != nil)
            && repositoryObservationValid
            && workspaceObservationValid
            && readbackIdentityValid
            && terminalStatus == "COMPLETED"
            && timestampFormatter.date(from: retainedAt) != nil
    }
}

struct DesktopCloseoutReadbackCheckpointV1: Codable, Equatable, Sendable {
    let evidenceDigest: String
    let readbackFingerprint: String?

    var isValid: Bool {
        evidenceDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil
            && readbackFingerprint.map { $0.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil } != false
    }
}

/// The release endpoint compares these facts with the immutable Cloud terminal
/// event. Provider thread/turn IDs and raw output are unnecessary for release.
struct DesktopWriterLeaseReleaseFacts: Codable, Equatable, Sendable {
    let expectedLeaseDigest: String
    let terminalProofDigest: String
    let testSummary: String?
    let buildSummary: String?

    init?(
        proof: DesktopExecutionOwnerProtocolV2.TerminalProof,
        context: DesktopVerifiedTerminalExecutionContext,
    ) {
        guard proof.status == "completed",
              proof.canonicalHead.caseInsensitiveCompare(context.canonicalHead) == .orderedSame,
              proof.changedPathsDigest.caseInsensitiveCompare(context.changedPathsDigest) == .orderedSame,
              let candidateDigest = proof.candidateContentDigest,
              candidateDigest.caseInsensitiveCompare(context.candidateContentDigest ?? "") == .orderedSame else { return nil }
        expectedLeaseDigest = proof.expectedLeaseDigest
        terminalProofDigest = proof.terminalProofDigest
        testSummary = proof.testSummary
        buildSummary = proof.buildSummary
        guard matches(context) else { return nil }
    }

    func matches(_ context: DesktopVerifiedTerminalExecutionContext) -> Bool {
        context.isValid
            && context.candidateContentDigest != nil
            && CandidateIntegrityEvidenceFactsV1.isDigest(expectedLeaseDigest)
            && terminalProofDigest == context.terminalProofDigest
            && [testSummary, buildSummary].compactMap { $0 }.allSatisfy {
                !$0.isEmpty && $0.utf16.count <= 512
            }
    }
}

struct DesktopPendingGoalGitCustodyReadback: Codable, Equatable, Sendable {
    let terminalContext: DesktopVerifiedTerminalExecutionContext
    /// Evidence signal for the completed Run and the last Cloud snapshot read.
    /// A missing fingerprint keeps the pending read recoverable after restart.
    var closeoutReadbackCheckpoint: DesktopCloseoutReadbackCheckpointV1? = nil
    var writerLeaseReleaseFacts: DesktopWriterLeaseReleaseFacts? = nil
    var preparedCustodyObservationRequest: PreparedGoalGitCustodyObservationRequest? = nil
    var custodyObservationReceipt: GoalGitCustodyObservationCloudReadback? = nil
    /// V2 retains its own exact request and receipt. A separately verified
    /// Cloud V2 permit can authorize the shared local commit adapter.
    var custodyObservationV2Facts: GoalGitCustodyObservationV2Facts? = nil
    var preparedCustodyObservationV2Request: PreparedGoalGitCustodyObservationV2Request? = nil
    var custodyObservationV2Receipt: GoalGitCustodyObservationCloudReadback? = nil

    /// Selects one original receipt without changing its signed contract.
    /// Conflicting or incomplete initial records cannot authorize an action.
    var initialCustodyObservationReceipt: GoalGitCustodyObservationCloudReadback? {
        if let receipt = custodyObservationV2Receipt {
            guard custodyObservationReceipt == nil,
                  custodyObservationV2Facts != nil,
                  preparedCustodyObservationV2Request != nil else { return nil }
            return receipt
        }
        guard custodyObservationV2Facts == nil, preparedCustodyObservationV2Request == nil else { return nil }
        return custodyObservationReceipt
    }
    /// Exact Git readback persisted immediately after the one local commit.
    /// This is a local execution result only; it carries no push authority.
    var postCommitReadback: GoalGitCustodyPostCommitReadbackV1? = nil
    /// Separate idempotency slot for the COMMITTED revision. The initial
    /// COMMIT_ELIGIBLE request and receipt remain immutable for audit/retry.
    var postCommitPreparedCustodyObservationRequest: PreparedGoalGitCustodyObservationRequest? = nil
    var postCommitCustodyObservationReceipt: GoalGitCustodyObservationCloudReadback? = nil
    /// Exact post-push facts and signed request are retained before HTTP submit
    /// so recovery can retry the identical bytes and request identity.
    var postPushCustodyFacts: GoalGitCustodyObservationV1Facts? = nil
    var postPushPreparedCustodyObservationRequest: PreparedGoalGitCustodyObservationRequest? = nil
    var postPushCustodyObservationReceipt: GoalGitCustodyObservationCloudReadback? = nil
    /// V2 integration evidence is a distinct signed request and receipt.
    var postPushCustodyV2Facts: GoalGitCustodyObservationV2Facts? = nil
    var postPushPreparedCustodyV2Request: PreparedGoalGitCustodyObservationV2Request? = nil
    var postPushCustodyV2Receipt: GoalGitCustodyObservationCloudReadback? = nil
}

protocol DesktopEngineeringExecutionJobCloudAPI: Sendable {
    func claimPendingEngineeringExecutionJob(
        accessToken: String,
        workspaceId: String,
        sessionId: String,
        deviceId: String,
    ) async throws -> EngineeringExecutionJobClaim?

    func persistEngineeringExecutionJobResult(
        accessToken: String,
        jobId: String,
        workspaceId: String,
        deviceId: String,
        repositoryBindingId: String,
        executionRunId: String,
        writerLeaseId: String,
        status: String,
        finalHead: String,
        changedPathsDigest: String,
        terminalProofDigest: String,
        candidateContentDigest: String?,
        testSummary: String?,
        buildSummary: String?,
        failureReason: String?,
        workspaceObservation: DesktopExecutionOwnerProtocolV2.WorkspaceObservation?,
    ) async throws -> EngineeringExecutionJobResultReadback

    func fetchEngineeringExecutionPmAcceptance(
        accessToken: String,
        workspaceId: String,
        jobId: String,
        executionRunId: String,
    ) async throws -> EngineeringExecutionPmAcceptanceReadback?

    func composeAcceptedCandidateEscrowAuthority(
        accessToken: String,
        workspaceId: String,
        jobId: String,
        executionRunId: String,
        terminalProofDigest: String,
        changedPaths: [String],
        files: [AcceptedCandidateEscrowFileIdentityV1],
        idempotencyKey: String,
    ) async throws -> AcceptedCandidateEscrowAuthorityReadback

    func fetchAcceptedCandidateEscrowAuthority(
        accessToken: String,
        workspaceId: String,
        jobId: String,
        executionRunId: String,
    ) async throws -> AcceptedCandidateEscrowAuthorityReadback?

    func fetchExternalDurableEscrowAdmission(
        accessToken: String,
        workspaceId: String,
        jobId: String,
        executionRunId: String,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) async throws -> CloudVerifiedExternalDurableEscrowAdmissionV1?

    func prepareGoalGitCustodyObservation(
        facts: GoalGitCustodyObservationV1Facts,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback?,
        externalDurableAdmission: CloudVerifiedExternalDurableEscrowAdmissionV1?,
        terminalContext: DesktopVerifiedTerminalExecutionContext?,
    ) async throws -> PreparedGoalGitCustodyObservationRequest

    func submitGoalGitCustodyObservation(
        _ preparedRequest: PreparedGoalGitCustodyObservationRequest,
    ) async throws -> GoalGitCustodyObservationCloudReadback

    func fetchGoalGitCustodyCurrentReadback(
        accessToken: String,
        workspaceId: String,
        goalId: String,
        receipt: GoalGitCustodyObservationCloudReadback,
        preparedRequest: PreparedGoalGitCustodyObservationRequest,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) async throws -> CloudVerifiedGoalGitCustodyCurrentReadbackV1

    func fetchGoalGitCustodyIntegrationReceipt(
        accessToken: String,
        workspaceId: String,
        goalId: String,
        receipt: GoalGitCustodyObservationCloudReadback,
        preparedRequest: PreparedGoalGitCustodyObservationRequest,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) async throws -> CloudVerifiedGoalGitCustodyIntegrationReceiptV1

    func fetchGoalGitCustodyPushAuthority(
        accessToken: String,
        workspaceId: String,
        goalId: String,
        receipt: GoalGitCustodyObservationCloudReadback,
        preparedRequest: PreparedGoalGitCustodyObservationRequest,
        facts: GoalGitCustodyObservationV1Facts,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) async throws -> CloudVerifiedGoalGitCustodyPushAuthorityV1
}

extension DesktopEngineeringExecutionJobCloudAPI {
    func composeAcceptedCandidateEscrowAuthority(
        accessToken: String,
        workspaceId: String,
        jobId: String,
        executionRunId: String,
        terminalProofDigest: String,
        changedPaths: [String],
        files: [AcceptedCandidateEscrowFileIdentityV1],
        idempotencyKey: String,
    ) async throws -> AcceptedCandidateEscrowAuthorityReadback {
        throw CloudDeviceClientError.invalidResponse
    }

    func fetchAcceptedCandidateEscrowAuthority(
        accessToken: String,
        workspaceId: String,
        jobId: String,
        executionRunId: String,
    ) async throws -> AcceptedCandidateEscrowAuthorityReadback? {
        throw CloudDeviceClientError.invalidResponse
    }

    func fetchExternalDurableEscrowAdmission(
        accessToken: String,
        workspaceId: String,
        jobId: String,
        executionRunId: String,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) async throws -> CloudVerifiedExternalDurableEscrowAdmissionV1? {
        throw CloudDeviceClientError.invalidResponse
    }

    func prepareGoalGitCustodyObservation(
        facts: GoalGitCustodyObservationV1Facts,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback?,
        externalDurableAdmission: CloudVerifiedExternalDurableEscrowAdmissionV1?,
        terminalContext: DesktopVerifiedTerminalExecutionContext?,
    ) async throws -> PreparedGoalGitCustodyObservationRequest {
        throw CloudDeviceClientError.invalidResponse
    }

    func submitGoalGitCustodyObservation(
        _ preparedRequest: PreparedGoalGitCustodyObservationRequest,
    ) async throws -> GoalGitCustodyObservationCloudReadback {
        throw CloudDeviceClientError.invalidResponse
    }

    func fetchGoalGitCustodyCurrentReadback(
        accessToken: String,
        workspaceId: String,
        goalId: String,
        receipt: GoalGitCustodyObservationCloudReadback,
        preparedRequest: PreparedGoalGitCustodyObservationRequest,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) async throws -> CloudVerifiedGoalGitCustodyCurrentReadbackV1 {
        throw CloudDeviceClientError.invalidResponse
    }

    func fetchGoalGitCustodyIntegrationReceipt(
        accessToken: String,
        workspaceId: String,
        goalId: String,
        receipt: GoalGitCustodyObservationCloudReadback,
        preparedRequest: PreparedGoalGitCustodyObservationRequest,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) async throws -> CloudVerifiedGoalGitCustodyIntegrationReceiptV1 {
        throw CloudDeviceClientError.invalidResponse
    }

    func fetchGoalGitCustodyPushAuthority(
        accessToken: String,
        workspaceId: String,
        goalId: String,
        receipt: GoalGitCustodyObservationCloudReadback,
        preparedRequest: PreparedGoalGitCustodyObservationRequest,
        facts: GoalGitCustodyObservationV1Facts,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) async throws -> CloudVerifiedGoalGitCustodyPushAuthorityV1 {
        throw CloudDeviceClientError.invalidResponse
    }
}

struct DesktopWriterLeaseCustodyReadback: Decodable, Equatable, Sendable {
    enum ResolutionStatus: String, Sendable {
        case active = "ACTIVE"
        case expired = "EXPIRED"
        case superseded = "SUPERSEDED"
        case fenced = "FENCED"
        case notFound = "NOT_FOUND"
    }

    enum WriterAuthority: String, Sendable {
        case active = "ACTIVE"
        case released = "RELEASED"
        case unproven = "UNPROVEN"
    }

    enum Reason: String, Sendable {
        case leaseActive = "LEASE_ACTIVE"
        case leaseExpiredRequiresFencing = "LEASE_EXPIRED_REQUIRES_FENCING"
        case leaseExpiredAndFenced = "LEASE_EXPIRED_AND_FENCED"
        case leaseSupersededAndFenced = "LEASE_SUPERSEDED_AND_FENCED"
        case leaseReleased = "LEASE_RELEASED"
        case noChangeClosed = "NO_CHANGE_CLOSED"
        case leaseNotFound = "LEASE_NOT_FOUND"
        case leaseAlreadyFenced = "LEASE_ALREADY_FENCED"
    }

    enum NextGoalAdmission: String, Sendable {
        case allowedAfterFreshBaseline = "ALLOWED_AFTER_FRESH_BASELINE"
        case hold = "HOLD"
    }

    struct Lease: Decodable, Equatable, Sendable {
        let leaseId: String
        let ownerId: String
        let repositoryBindingId: String
        let executionRunId: String
        let scopeDigest: String
        let expectedHead: String
        let allowedRelativePaths: [String]
        let issuedAt: String
        let expiresAt: String
        let renewBy: String
        let epoch: Int
        let fencingToken: Int

        var issuedAtDate: Date { Self.timestamp(issuedAt)! }
        var expiresAtDate: Date { Self.timestamp(expiresAt)! }

        init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: StrictLeaseCodingKey.self)
            try requireExactKeys(container, [
                "contractVersion", "messageType", "leaseId", "ownerId", "repositoryBindingId",
                "executionRunId", "scopeDigest", "expectedHead", "allowedRelativePaths", "issuedAt",
                "expiresAt", "renewBy", "epoch", "fencingToken",
            ], decoder: decoder)
            guard try container.decode(Int.self, forKey: leaseKey("contractVersion")) == 1,
                  try container.decode(String.self, forKey: leaseKey("messageType")) == "writer.lease" else {
                throw invalidLease(decoder)
            }
            leaseId = try container.decode(String.self, forKey: leaseKey("leaseId"))
            ownerId = try container.decode(String.self, forKey: leaseKey("ownerId"))
            repositoryBindingId = try container.decode(String.self, forKey: leaseKey("repositoryBindingId"))
            executionRunId = try container.decode(String.self, forKey: leaseKey("executionRunId"))
            scopeDigest = try container.decode(String.self, forKey: leaseKey("scopeDigest"))
            expectedHead = try container.decode(String.self, forKey: leaseKey("expectedHead"))
            allowedRelativePaths = try container.decode([String].self, forKey: leaseKey("allowedRelativePaths"))
            issuedAt = try container.decode(String.self, forKey: leaseKey("issuedAt"))
            expiresAt = try container.decode(String.self, forKey: leaseKey("expiresAt"))
            renewBy = try container.decode(String.self, forKey: leaseKey("renewBy"))
            epoch = try container.decode(Int.self, forKey: leaseKey("epoch"))
            fencingToken = try container.decode(Int.self, forKey: leaseKey("fencingToken"))

            guard isIdentifier(leaseId), isIdentifier(ownerId), isIdentifier(repositoryBindingId),
                  isIdentifier(executionRunId), isDigest(scopeDigest), isHead(expectedHead),
                  epoch > 0, fencingToken > 0,
                  allowedRelativePaths.count <= 256,
                  Set(allowedRelativePaths).count == allowedRelativePaths.count,
                  allowedRelativePaths.allSatisfy(isRelativePath),
                  let issued = Self.timestamp(issuedAt),
                  let expires = Self.timestamp(expiresAt),
                  let renew = Self.timestamp(renewBy),
                  expires > issued, renew >= issued, renew <= expires else {
                throw invalidLease(decoder)
            }
        }

        static func timestamp(_ value: String) -> Date? {
            let formatter = ISO8601DateFormatter()
            formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            guard let date = formatter.date(from: value), formatter.string(from: date) == value else { return nil }
            return date
        }
    }

    struct Recovery: Decodable, Equatable, Sendable {
        let recoveryId: String
        let idempotencyKey: String
        let requestDigest: String
        let occurredAt: String

        init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: StrictLeaseCodingKey.self)
            try requireExactKeys(container, ["recoveryId", "idempotencyKey", "requestDigest", "occurredAt"], decoder: decoder)
            recoveryId = try container.decode(String.self, forKey: leaseKey("recoveryId"))
            idempotencyKey = try container.decode(String.self, forKey: leaseKey("idempotencyKey"))
            requestDigest = try container.decode(String.self, forKey: leaseKey("requestDigest"))
            occurredAt = try container.decode(String.self, forKey: leaseKey("occurredAt"))
            guard isIdentifier(recoveryId), isIdentifier(idempotencyKey), isDigest(requestDigest), Lease.timestamp(occurredAt) != nil else {
                throw invalidLease(decoder)
            }
        }
    }

    struct Predecessor: Decodable, Equatable, Sendable {
        let completion: String
        let pmPass: String
        let disposition: String

        init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: StrictLeaseCodingKey.self)
            try requireExactKeys(container, ["completion", "pmPass", "disposition"], decoder: decoder)
            completion = try container.decode(String.self, forKey: leaseKey("completion"))
            pmPass = try container.decode(String.self, forKey: leaseKey("pmPass"))
            disposition = try container.decode(String.self, forKey: leaseKey("disposition"))
            guard completion == "NOT_CLAIMED", pmPass == "NOT_CLAIMED", disposition == "INTERRUPTED_ORPHANED" else {
                throw invalidLease(decoder)
            }
        }
    }

    struct NoChangeClosure: Decodable, Equatable, Sendable {
        let eventId: String
        let closureDigest: String
        let requestId: String
        let requestDigest: String
        let terminalAuditEventId: String
        let terminalEventDigest: String
        let terminalProofDigest: String
        let observationDigest: String
        let occurredAt: String

        init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: StrictLeaseCodingKey.self)
            try requireExactKeys(container, ["eventId", "closureDigest", "requestId", "requestDigest", "terminalAuditEventId", "terminalEventDigest", "terminalProofDigest", "observationDigest", "occurredAt"], decoder: decoder)
            eventId = try container.decode(String.self, forKey: leaseKey("eventId"))
            closureDigest = try container.decode(String.self, forKey: leaseKey("closureDigest"))
            requestId = try container.decode(String.self, forKey: leaseKey("requestId"))
            requestDigest = try container.decode(String.self, forKey: leaseKey("requestDigest"))
            terminalAuditEventId = try container.decode(String.self, forKey: leaseKey("terminalAuditEventId"))
            terminalEventDigest = try container.decode(String.self, forKey: leaseKey("terminalEventDigest"))
            terminalProofDigest = try container.decode(String.self, forKey: leaseKey("terminalProofDigest"))
            observationDigest = try container.decode(String.self, forKey: leaseKey("observationDigest"))
            occurredAt = try container.decode(String.self, forKey: leaseKey("occurredAt"))
            guard UUID(uuidString: eventId) != nil,
                  UUID(uuidString: terminalAuditEventId) != nil,
                  isDigest(closureDigest), isIdentifier(requestId), isDigest(requestDigest),
                  isDigest(terminalEventDigest), isDigest(terminalProofDigest), isDigest(observationDigest),
                  Lease.timestamp(occurredAt) != nil else { throw invalidLease(decoder) }
        }
    }

    let repositoryBindingId: String
    let resolutionStatus: ResolutionStatus
    let lease: Lease?
    let writerAuthority: WriterAuthority
    let reason: Reason
    let currentEpoch: Int?
    let currentFencingToken: Int?
    let renewalAfterRenewByObserved: Bool
    let predecessor: Predecessor
    let nextGoalAdmission: NextGoalAdmission
    let recovery: Recovery?
    let noChangeClosure: NoChangeClosure?

    /// The Cloud contract names this scope explicitly. It must never be
    /// interpreted as proof that a run was admitted or authorized to execute.
    let authorityScope: String

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: StrictLeaseCodingKey.self)
        let baseKeys = [
            "contractVersion", "messageType", "repositoryBindingId", "resolutionStatus", "lease",
            "writerAuthority", "authorityScope", "reason", "currentEpoch", "currentFencingToken",
            "renewalAfterRenewByObserved", "predecessor", "nextGoalAdmission", "recovery",
        ]
        let actualKeys = Set(container.allKeys.map(\.stringValue))
        let baseSet = Set(baseKeys)
        guard actualKeys == baseSet || actualKeys == baseSet.union(["noChangeClosure"]) else { throw invalidLease(decoder) }
        guard try container.decode(Int.self, forKey: leaseKey("contractVersion")) == 1,
              try container.decode(String.self, forKey: leaseKey("messageType")) == "writer.lease.custody.readback" else {
            throw invalidLease(decoder)
        }
        repositoryBindingId = try container.decode(String.self, forKey: leaseKey("repositoryBindingId"))
        guard isIdentifier(repositoryBindingId),
              let resolution = ResolutionStatus(rawValue: try container.decode(String.self, forKey: leaseKey("resolutionStatus"))),
              let authority = WriterAuthority(rawValue: try container.decode(String.self, forKey: leaseKey("writerAuthority"))),
              let parsedReason = Reason(rawValue: try container.decode(String.self, forKey: leaseKey("reason"))),
              let admission = NextGoalAdmission(rawValue: try container.decode(String.self, forKey: leaseKey("nextGoalAdmission"))) else {
            throw invalidLease(decoder)
        }
        resolutionStatus = resolution
        writerAuthority = authority
        reason = parsedReason
        nextGoalAdmission = admission
        authorityScope = try container.decode(String.self, forKey: leaseKey("authorityScope"))
        guard authorityScope == "CUSTODY_LEDGER_ONLY" else { throw invalidLease(decoder) }
        currentEpoch = try container.decodeIfPresent(Int.self, forKey: leaseKey("currentEpoch"))
        currentFencingToken = try container.decodeIfPresent(Int.self, forKey: leaseKey("currentFencingToken"))
        guard (currentEpoch == nil || currentEpoch! > 0), (currentFencingToken == nil || currentFencingToken! > 0) else {
            throw invalidLease(decoder)
        }
        renewalAfterRenewByObserved = try container.decode(Bool.self, forKey: leaseKey("renewalAfterRenewByObserved"))
        predecessor = try container.decode(Predecessor.self, forKey: leaseKey("predecessor"))
        lease = try container.decodeIfPresent(Lease.self, forKey: leaseKey("lease"))
        recovery = try container.decodeIfPresent(Recovery.self, forKey: leaseKey("recovery"))
        noChangeClosure = try container.decodeIfPresent(NoChangeClosure.self, forKey: leaseKey("noChangeClosure"))

        switch resolutionStatus {
        case .notFound:
            guard lease == nil, writerAuthority == .unproven, reason == .leaseNotFound,
                  currentEpoch == nil, currentFencingToken == nil, recovery == nil, noChangeClosure == nil, nextGoalAdmission == .hold else {
                throw invalidLease(decoder)
            }
        case .active:
            guard let lease, lease.repositoryBindingId == repositoryBindingId,
                  writerAuthority == .active, reason == .leaseActive,
                  currentEpoch == lease.epoch, currentFencingToken == lease.fencingToken,
                  recovery == nil, noChangeClosure == nil, nextGoalAdmission == .hold else { throw invalidLease(decoder) }
        case .expired:
            guard let lease, lease.repositoryBindingId == repositoryBindingId,
                  writerAuthority == .unproven, reason == .leaseExpiredRequiresFencing,
                  currentEpoch != nil, currentFencingToken != nil, recovery == nil, noChangeClosure == nil, nextGoalAdmission == .hold else {
                throw invalidLease(decoder)
            }
        case .fenced:
            guard let lease, lease.repositoryBindingId == repositoryBindingId,
                  writerAuthority == .released, currentEpoch != nil, currentFencingToken != nil,
                  nextGoalAdmission == .allowedAfterFreshBaseline,
                  [.leaseExpiredAndFenced, .leaseSupersededAndFenced, .leaseReleased, .noChangeClosed, .leaseAlreadyFenced].contains(reason),
                  (reason == .leaseReleased ? recovery == nil && noChangeClosure == nil
                    : reason == .noChangeClosed ? recovery == nil && noChangeClosure != nil
                    : recovery != nil && noChangeClosure == nil),
                  !renewalAfterRenewByObserved,
                  currentEpoch! > lease.epoch, currentFencingToken! > lease.fencingToken else {
                throw invalidLease(decoder)
            }
        case .superseded:
            throw invalidLease(decoder)
        }
    }
}

private struct StrictLeaseCodingKey: CodingKey, Hashable {
    let stringValue: String
    let intValue: Int?

    init?(stringValue: String) { self.stringValue = stringValue; self.intValue = nil }
    init?(intValue: Int) { self.stringValue = String(intValue); self.intValue = intValue }
}

private func leaseKey(_ value: String) -> StrictLeaseCodingKey { StrictLeaseCodingKey(stringValue: value)! }

private func requireExactKeys(
    _ container: KeyedDecodingContainer<StrictLeaseCodingKey>,
    _ expected: Set<String>,
    decoder: Decoder,
) throws {
    guard Set(container.allKeys.map(\.stringValue)) == expected else { throw invalidLease(decoder) }
}

private func requireExactKeys(
    _ container: KeyedDecodingContainer<StrictLeaseCodingKey>,
    _ expected: [String],
    decoder: Decoder,
) throws {
    try requireExactKeys(container, Set(expected), decoder: decoder)
}

private func invalidLease(_ decoder: Decoder) -> DecodingError {
    .dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "Invalid writer lease custody readback"))
}

private func isIdentifier(_ value: String) -> Bool {
    value.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$", options: .regularExpression) != nil
}

private func isDigest(_ value: String) -> Bool {
    value.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil
}

private func isHead(_ value: String) -> Bool {
    value.range(of: "^(?:[a-f0-9]{40}|[a-f0-9]{64})$", options: .regularExpression) != nil
}

private func isRelativePath(_ value: String) -> Bool {
    guard !value.isEmpty, value.utf8.count <= 512,
          value == value.precomposedStringWithCanonicalMapping,
          !value.hasPrefix("/"), !value.contains("\\"), !value.contains("//"),
          value.rangeOfCharacter(from: .controlCharacters) == nil else { return false }
    return !value.split(separator: "/", omittingEmptySubsequences: false).contains { $0 == "." || $0 == ".." }
}
