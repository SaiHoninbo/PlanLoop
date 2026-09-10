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
    ) async throws -> EngineeringWorkStatusCloudReadback
}
