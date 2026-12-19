import Foundation

struct EngineeringWorkStatusCloudIdentity: Decodable, Equatable, Sendable {
    let organizationId: String
    let workspaceId: String
    let sessionId: String
    let deviceId: String
    let membershipId: String?
    let authorityRevision: Int
    let sessionStatus: String
}

struct EngineeringWorkStatusCloudGoal: Decodable, Equatable, Sendable {
    let goalId: String?
    let goalRef: String?
    let goalVersionId: String?
    let goalVersion: Int?
    let intentId: String
    let intentRevision: Int
    let intentRevisionId: String
    let intentState: String
    let frozenScopeDigest: String?
    let terminal: Bool?
}

struct EngineeringWorkStatusCloudRepository: Decodable, Equatable, Sendable {
    let repositoryId: String?
    let repositoryBindingId: String?
    let canonicalRemoteIdentity: String?
    let branch: String?
    let inheritedHead: String?
    let inheritedStatusDigest: String?
    let currentBranch: String?
    let currentHead: String?
    let currentStatusDigest: String?
}

struct EngineeringWorkStatusCloudWriter: Decodable, Equatable, Sendable {
    let status: String
    let writerAuthority: String
    let leaseId: String?
    let epoch: Int?
    let fencingToken: Int?
    let expiresAt: String?
    let reason: String
}

struct EngineeringWorkStatusCloudAuthorityRevision: Decodable, Equatable, Sendable {
    let value: Int
    let status: String
    let reason: String
}

struct EngineeringWorkStatusCloudRuntime: Decodable, Equatable, Sendable {
    let status: String
    let reason: String
}

struct EngineeringWorkStatusCloudObservationAttestation: Decodable, Equatable, Sendable {
    let status: String
    let requestId: String?
    let issuedAt: String?
    let reason: String
}

struct EngineeringWorkStatusCloudEvidence: Decodable, Equatable, Sendable {
    let applicability: String
    let reasons: [String]
    let contentDigest: String
}

struct EngineeringWorkStatusCloudEvidenceCeiling: Decodable, Equatable, Sendable {
    let level: String
    let reason: String
}

struct EngineeringWorkStatusCloudReconciliation: Decodable, Equatable, Sendable {
    let decision: String
    let reasons: [String]
    let contentDigest: String
}

struct EngineeringWorkStatusCloudProvenance: Decodable, Equatable, Sendable {
    let field: String
    let source: String
    let observedAt: String
}

struct EngineeringWorkStatusCloudExecutionJob: Decodable, Equatable, Sendable {
    struct RepositoryObservation: Decodable, Equatable, Sendable {
        let head: String?
        let branch: String?
    }

    let jobId: String
    let status: String
    let executionRunId: String?
    let deviceId: String
    let repositoryId: String
    let repositoryBindingId: String
    let repositoryObservation: RepositoryObservation?
    let writerLeaseId: String?
    let terminalAt: String?
}

struct EngineeringWorkStatusCloudReadback: Decodable, Equatable, Sendable {
    let contractVersion: Int
    let authority: String
    let source: String
    let observedAt: String
    let freshness: String
    let identity: EngineeringWorkStatusCloudIdentity
    let goal: EngineeringWorkStatusCloudGoal
    let repository: EngineeringWorkStatusCloudRepository
    let writer: EngineeringWorkStatusCloudWriter
    let authorityRevision: EngineeringWorkStatusCloudAuthorityRevision
    let runtime: EngineeringWorkStatusCloudRuntime
    let localObservationAttestation: EngineeringWorkStatusCloudObservationAttestation
    let evidence: EngineeringWorkStatusCloudEvidence
    let evidenceCeiling: EngineeringWorkStatusCloudEvidenceCeiling
    let reconciliation: EngineeringWorkStatusCloudReconciliation
    let provenance: [EngineeringWorkStatusCloudProvenance]
    let executionAuthority: Bool
    let automaticContinuation: Bool
    let contentDigest: String
    var executionJob: EngineeringWorkStatusCloudExecutionJob? = nil
}

/// Exact Cloud response bytes are retained only for the Companion owner
/// callback so its existing contentDigest verifier sees the original
/// JSON.stringify body. The DTO remains the Desktop validation surface.
struct DesktopRawEngineeringWorkStatusCloudReadback: Sendable {
    let readback: EngineeringWorkStatusCloudReadback
    let rawBody: Data
}

/// Read-only Goal claim-graph response returned by the existing Cloud route.
/// The authenticated Desktop owner validates the exact scope and forwards a
/// bounded semantic projection to Companion; raw provenance never crosses
/// the stdio bridge.
struct DesktopRawGoalClaimGraphCloudReadback: Sendable {
    let goalId: String
    let rawBody: Data
}

protocol DesktopGoalClaimGraphCloudAPI: Sendable {
    func fetchGoalClaimGraphWithRawBody(
        accessToken: String,
        workspaceId: String,
        sessionId: String,
        goalId: String,
        jobId: String,
        executionRunId: String,
    ) async throws -> DesktopRawGoalClaimGraphCloudReadback
}

protocol DesktopAcc2ShadowAttemptCloudAPI: Sendable {
    func submitAcc2ShadowAttemptReport(
        accessToken: String,
        membershipId: String,
        envelope: DesktopAcc2ShadowAttemptReportEnvelopeV1,
    ) async throws -> DesktopAcc2ShadowAttemptReportReceiptV1

    func readAcc2ShadowAttemptReports(
        accessToken: String,
        workspaceId: String,
        sessionId: String,
        goalId: String,
        beforeSequence: Int?,
    ) async throws -> DesktopAcc2ShadowAttemptReportReadbackV1
}

/// The complete, already-authorized context needed to emit a CURRENT
/// worktree observation.  This is intentionally optional at the caller
/// boundary: a missing or incomplete projection must keep the request on the
/// byte-compatible V1 repository-only path rather than inventing Goal or
/// filesystem identity.
struct EngineeringWorkStatusV2Context: Equatable, Sendable {
    struct WorktreeIdentityProjection: Equatable, Sendable {
        let pathDigest: String
        let device: String
        let inode: String
        let locationRevision: Int

        init?(pathDigest: String?, device: String?, inode: String?, locationRevision: Int?) {
            guard let pathDigest, pathDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
                  let device, !device.isEmpty,
                  let inode, !inode.isEmpty,
                  let locationRevision, locationRevision > 0 else {
                return nil
            }
            self.pathDigest = pathDigest
            self.device = device
            self.inode = inode
            self.locationRevision = locationRevision
        }
    }

    let repositoryId: String
    let goalId: String
    let goalVersionId: String
    let goalRepoBindingId: String
    let worktreeIdentity: WorktreeIdentityProjection
    var unstartedRecovery: DesktopUnstartedWriterRecoveryProof? = nil

    init?(
        repositoryId: String?,
        goalId: String?,
        goalVersionId: String?,
        goalRepoBindingId: String?,
        worktreeIdentity: WorktreeIdentityProjection?,
    ) {
        guard let repositoryId, !repositoryId.isEmpty,
              let goalId, !goalId.isEmpty,
              let goalVersionId, !goalVersionId.isEmpty,
              let goalRepoBindingId, !goalRepoBindingId.isEmpty,
              let worktreeIdentity else {
            return nil
        }
        self.repositoryId = repositoryId
        self.goalId = goalId
        self.goalVersionId = goalVersionId
        self.goalRepoBindingId = goalRepoBindingId
        self.worktreeIdentity = worktreeIdentity
    }
}

protocol DesktopAuthoritativeEngineeringWorkStatusCloudAPI: Sendable {
    func fetchEngineeringWorkStatus(
        accessToken: String,
        organizationId: String,
        workspaceId: String,
        sessionId: String,
        intentId: String,
        deviceId: String,
        currentBranch: String?,
        currentHead: String?,
        currentStatusDigest: String?,
        v2Context: EngineeringWorkStatusV2Context?,
    ) async throws -> EngineeringWorkStatusCloudReadback
}

/// Optional byte-preserving view for the Companion owner callback. This is
/// the same Work Status request and authority semantics; it does not turn
/// Work Status into execution authority.
protocol DesktopRawAuthoritativeEngineeringWorkStatusCloudAPI: DesktopAuthoritativeEngineeringWorkStatusCloudAPI {
    func fetchEngineeringWorkStatusWithRawBody(
        accessToken: String,
        organizationId: String,
        workspaceId: String,
        sessionId: String,
        intentId: String,
        deviceId: String,
        currentBranch: String?,
        currentHead: String?,
        currentStatusDigest: String?,
        v2Context: EngineeringWorkStatusV2Context?,
    ) async throws -> DesktopRawEngineeringWorkStatusCloudReadback
}
