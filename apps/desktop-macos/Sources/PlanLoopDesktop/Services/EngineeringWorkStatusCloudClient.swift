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

struct EngineeringWorkStatusCloudProviderThread: Decodable, Equatable, Sendable {
    let providerGoalId: String
    let providerThreadId: String
    let reusable: Bool
    let executionState: String
    let objective: String?
    let observedAt: String?
    let expiresAt: String?
    let terminalDisposition: String?
    let terminalAt: String?
}

struct EngineeringWorkStatusCloudRepositoryExecution: Decodable, Equatable, Sendable {
    let goalId: String
    let goalRef: String
    let goalRepoBindingId: String
    let providerGoalId: String
    let providerThreadBindingId: String
    let providerThreadId: String
    let reusable: Bool
    let objective: String?
    let executionState: String
    let observedAt: String?
    let expiresAt: String?
    let terminalDisposition: String?
    let terminalAt: String?
}

struct EngineeringWorkStatusCloudRepositoryExecutionCoverage: Decodable, Equatable, Sendable {
    let completeness: String
    let returnedCount: Int
    let truncated: Bool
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

/// Projection-level repository reality facts. These are deliberately separate
/// from the Cloud-authoritative binding and remain NOT_PROVEN until the local
/// observation carries worktree identity and coherence evidence.
struct EngineeringWorkStatusCloudLocalObservation: Decodable, Equatable, Sendable {
    let observationId: String?
    let observedAt: String?
    let source: String
    let coherence: String
    let worktreeIdentity: String
    let goalWorktreeBinding: String
    let statusDigest: String?
    let filesystemDeviceId: String?
    let filesystemInode: String?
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

struct EngineeringWorkStatusCloudReadback: Decodable, Equatable, Sendable {
    let contractVersion: Int
    let authority: String
    let source: String
    let observedAt: String
    let freshness: String
    let identity: EngineeringWorkStatusCloudIdentity
    let goal: EngineeringWorkStatusCloudGoal
    let providerThread: EngineeringWorkStatusCloudProviderThread?
    let repositoryExecutions: [EngineeringWorkStatusCloudRepositoryExecution]
    let repositoryExecutionCoverage: EngineeringWorkStatusCloudRepositoryExecutionCoverage?
    let repository: EngineeringWorkStatusCloudRepository
    let writer: EngineeringWorkStatusCloudWriter
    let authorityRevision: EngineeringWorkStatusCloudAuthorityRevision
    let runtime: EngineeringWorkStatusCloudRuntime
    let localObservationAttestation: EngineeringWorkStatusCloudObservationAttestation
    let localObservation: EngineeringWorkStatusCloudLocalObservation?
    let evidence: EngineeringWorkStatusCloudEvidence
    let evidenceCeiling: EngineeringWorkStatusCloudEvidenceCeiling
    let reconciliation: EngineeringWorkStatusCloudReconciliation
    let provenance: [EngineeringWorkStatusCloudProvenance]
    let executionAuthority: Bool
    let automaticContinuation: Bool
    let contentDigest: String
}

// Backward-compatible fixture/adapter initializer for callers compiled
// against the pre-V1 projection (where localObservation did not exist).
extension EngineeringWorkStatusCloudReadback {
    init(
        contractVersion: Int,
        authority: String,
        source: String,
        observedAt: String,
        freshness: String,
        identity: EngineeringWorkStatusCloudIdentity,
        goal: EngineeringWorkStatusCloudGoal,
        providerThread: EngineeringWorkStatusCloudProviderThread?,
        repositoryExecutions: [EngineeringWorkStatusCloudRepositoryExecution],
        repositoryExecutionCoverage: EngineeringWorkStatusCloudRepositoryExecutionCoverage?,
        repository: EngineeringWorkStatusCloudRepository,
        writer: EngineeringWorkStatusCloudWriter,
        authorityRevision: EngineeringWorkStatusCloudAuthorityRevision,
        runtime: EngineeringWorkStatusCloudRuntime,
        localObservationAttestation: EngineeringWorkStatusCloudObservationAttestation,
        evidence: EngineeringWorkStatusCloudEvidence,
        evidenceCeiling: EngineeringWorkStatusCloudEvidenceCeiling,
        reconciliation: EngineeringWorkStatusCloudReconciliation,
        provenance: [EngineeringWorkStatusCloudProvenance],
        executionAuthority: Bool,
        automaticContinuation: Bool,
        contentDigest: String,
    ) {
        self.init(contractVersion: contractVersion, authority: authority, source: source, observedAt: observedAt, freshness: freshness, identity: identity, goal: goal, providerThread: providerThread, repositoryExecutions: repositoryExecutions, repositoryExecutionCoverage: repositoryExecutionCoverage, repository: repository, writer: writer, authorityRevision: authorityRevision, runtime: runtime, localObservationAttestation: localObservationAttestation, localObservation: nil, evidence: evidence, evidenceCeiling: evidenceCeiling, reconciliation: reconciliation, provenance: provenance, executionAuthority: executionAuthority, automaticContinuation: automaticContinuation, contentDigest: contentDigest)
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
        filesystemDeviceId: String?,
        filesystemInode: String?,
        worktreeIdentityDigest: String?,
    ) async throws -> EngineeringWorkStatusCloudReadback
}
