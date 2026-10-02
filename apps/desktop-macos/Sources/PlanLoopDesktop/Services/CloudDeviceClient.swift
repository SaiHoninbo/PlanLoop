import Foundation
import CryptoKit
import os

struct CloudDeviceClientTraceEvent: Equatable, Sendable {
    let stage: String
    let detail: String
}

protocol CloudDeviceClientTraceConfigurable: AnyObject {
    func setTraceHandler(_ handler: (@Sendable (CloudDeviceClientTraceEvent) -> Void)?)
}

struct OAuthProviderMetadata: Equatable, Sendable {
    let providerBindingId: String
    let authorizationIssuer: String
    let canonicalAudience: String
    let authorizationEndpoint: URL
    let tokenEndpoint: URL
    let clientId: String
    let scopes: [String]
    let pkceMethod: String
    let redirectUri: String
}

struct OAuthProviderDiscoveryResponse {
    let organizationId: String
    let organizationSlug: String
    let providers: [OAuthProviderMetadata]
}

/// The existing operator-only platform bootstrap request contract.  The
/// operator secret is intentionally not part of this value; it is injected
/// only inside `CloudDeviceClient.admitPlatformBootstrap` from non-disclosing
/// custody immediately before the request is sent.
struct PlatformBootstrapRequest: Encodable, Equatable, Sendable {
    let operationId: String
    let organizationSlug: String
    let organizationDisplayName: String
    let workspaceSlug: String
    let workspaceDisplayName: String
}

struct PlatformBootstrapReadback: Decodable, Equatable, Sendable {
    let created: Bool
    let guardId: String
    let operationId: String
    let organizationId: String
    let workspaceId: String
    let providerId: String
    let userId: String
    let membershipId: String
    let requestDigest: String
    let resultDigest: String
    let auditDigest: String
    let status: String
    let createdAt: String
    let consumedAt: String

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case created, guardId, operationId, organizationId, workspaceId, providerId, userId,
             membershipId, requestDigest, resultDigest, auditDigest, status, createdAt, consumedAt
    }

    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        created = try value.decode(Bool.self, forKey: .created)
        guardId = try value.decode(String.self, forKey: .guardId)
        operationId = try value.decode(String.self, forKey: .operationId)
        organizationId = try value.decode(String.self, forKey: .organizationId)
        workspaceId = try value.decode(String.self, forKey: .workspaceId)
        providerId = try value.decode(String.self, forKey: .providerId)
        userId = try value.decode(String.self, forKey: .userId)
        membershipId = try value.decode(String.self, forKey: .membershipId)
        requestDigest = try value.decode(String.self, forKey: .requestDigest)
        resultDigest = try value.decode(String.self, forKey: .resultDigest)
        auditDigest = try value.decode(String.self, forKey: .auditDigest)
        status = try value.decode(String.self, forKey: .status)
        createdAt = try value.decode(String.self, forKey: .createdAt)
        consumedAt = try value.decode(String.self, forKey: .consumedAt)
        guard status == "CONSUMED",
              [guardId, operationId, organizationId, workspaceId, providerId, userId, membershipId].allSatisfy({ UUID(uuidString: $0) != nil }),
              [requestDigest, resultDigest, auditDigest].allSatisfy({ $0.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil }),
              !createdAt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !consumedAt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "invalid platform bootstrap readback"))
        }
    }
}

struct ExecutionAdmissionObservationV1WorktreeIdentity: Encodable, Equatable, Sendable {
    let pathDigest: String
    let device: String
    let inode: String
    let locationRevision: Int
}

struct ExecutionAdmissionObservationV1Facts: Encodable, Equatable, Sendable {
    let organizationId: String
    let workspaceId: String
    let sessionId: String
    let deviceId: String
    let intentId: String
    let repositoryId: String
    let goalId: String
    let goalVersionId: String
    let repositoryBindingId: String
    let branch: String
    let head: String
    let statusDigest: String
    let worktreeIdentity: ExecutionAdmissionObservationV1WorktreeIdentity
    let requestId: String
    let nonce: String
    let issuedAt: String
}

struct ExecutionAdmissionObservationV1Request: Encodable, Equatable, Sendable {
    let requestVersion: Int
    let purpose: String
    let facts: ExecutionAdmissionObservationV1Facts
    let signature: String
}

/// A signed, token-free admission request retained by Desktop for exact
/// recovery after an ambiguous HTTP outcome. Reusing it preserves requestId,
/// nonce, timestamp, facts, and signature; it contains no human bearer.
struct PreparedExecutionAdmissionRequest: Sendable {
    let requestId: String
    let encodedBody: Data
    let deviceId: String
    let repositoryBindingId: String
    let expectedHead: String
}

struct ExecutionAdmissionWriterLease: Decodable, Equatable, Sendable {
    let contractVersion: Int
    let messageType: String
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

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case contractVersion, messageType, leaseId, ownerId, repositoryBindingId, executionRunId,
             scopeDigest, expectedHead, allowedRelativePaths, issuedAt, expiresAt, renewBy, epoch, fencingToken
    }

    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        contractVersion = try value.decode(Int.self, forKey: .contractVersion)
        messageType = try value.decode(String.self, forKey: .messageType)
        leaseId = try value.decode(String.self, forKey: .leaseId)
        ownerId = try value.decode(String.self, forKey: .ownerId)
        repositoryBindingId = try value.decode(String.self, forKey: .repositoryBindingId)
        executionRunId = try value.decode(String.self, forKey: .executionRunId)
        scopeDigest = try value.decode(String.self, forKey: .scopeDigest)
        expectedHead = try value.decode(String.self, forKey: .expectedHead)
        allowedRelativePaths = try value.decode([String].self, forKey: .allowedRelativePaths)
        issuedAt = try value.decode(String.self, forKey: .issuedAt)
        expiresAt = try value.decode(String.self, forKey: .expiresAt)
        renewBy = try value.decode(String.self, forKey: .renewBy)
        epoch = try value.decode(Int.self, forKey: .epoch)
        fencingToken = try value.decode(Int.self, forKey: .fencingToken)
    }
}

struct ExecutionAdmissionCloudReadback: Decodable, Equatable, Sendable {
    let contractVersion: Int
    let messageType: String
    let requestId: String
    let executionRunId: String
    let engineeringExecutionJobId: String?
    let writerLease: ExecutionAdmissionWriterLease
    let scopeApprovalId: String
    let scopeDigest: String
    let reused: Bool

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case contractVersion, messageType, requestId, executionRunId, engineeringExecutionJobId, writerLease, scopeApprovalId, scopeDigest, reused
    }

    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        contractVersion = try value.decode(Int.self, forKey: .contractVersion)
        messageType = try value.decode(String.self, forKey: .messageType)
        requestId = try value.decode(String.self, forKey: .requestId)
        executionRunId = try value.decode(String.self, forKey: .executionRunId)
        engineeringExecutionJobId = try value.decodeIfPresent(String.self, forKey: .engineeringExecutionJobId)
        writerLease = try value.decode(ExecutionAdmissionWriterLease.self, forKey: .writerLease)
        scopeApprovalId = try value.decode(String.self, forKey: .scopeApprovalId)
        scopeDigest = try value.decode(String.self, forKey: .scopeDigest)
        reused = try value.decode(Bool.self, forKey: .reused)
    }
}

struct FirstUserEligibilityReadback: Decodable, Equatable, Sendable {
    struct Target: Decodable, Equatable, Sendable {
        let organizationId: String
        let organizationSlug: String
        let workspaceSlug: String

        private enum CodingKeys: String, CodingKey, CaseIterable { case organizationId, organizationSlug, workspaceSlug }

        init(from decoder: Decoder) throws {
            try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
            let value = try decoder.container(keyedBy: CodingKeys.self)
            organizationId = try value.decode(String.self, forKey: .organizationId)
            organizationSlug = try value.decode(String.self, forKey: .organizationSlug)
            workspaceSlug = try value.decode(String.self, forKey: .workspaceSlug)
            guard UUID(uuidString: organizationId) != nil,
                  !organizationSlug.isEmpty,
                  !workspaceSlug.isEmpty else {
                throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "invalid first-user eligibility target"))
            }
        }
    }

    struct Components: Decodable, Equatable, Sendable {
        let organization: String
        let workspace: String
        let providerBinding: String
        let platformGuard: String
        let bootstrapAudit: String
        let user: String
        let membership: String

        private enum CodingKeys: String, CodingKey, CaseIterable {
            case organization, workspace, providerBinding, platformGuard, bootstrapAudit, user, membership
        }

        init(from decoder: Decoder) throws {
            try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
            let value = try decoder.container(keyedBy: CodingKeys.self)
            organization = try value.decode(String.self, forKey: .organization)
            workspace = try value.decode(String.self, forKey: .workspace)
            providerBinding = try value.decode(String.self, forKey: .providerBinding)
            platformGuard = try value.decode(String.self, forKey: .platformGuard)
            bootstrapAudit = try value.decode(String.self, forKey: .bootstrapAudit)
            user = try value.decode(String.self, forKey: .user)
            membership = try value.decode(String.self, forKey: .membership)
            let allowed = Set(["PRESENT", "ABSENT", "INCONSISTENT", "NOT_PROVEN"])
            guard [organization, workspace, providerBinding, platformGuard, bootstrapAudit, user, membership].allSatisfy({ allowed.contains($0) }) else {
                throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "invalid first-user eligibility component state"))
            }
        }
    }

    struct GlobalRowCardinality: Decodable, Equatable, Sendable {
        let organizations: String
        let workspaces: String
        let providerBindings: String
        let users: String
        let memberships: String

        private enum CodingKeys: String, CodingKey, CaseIterable {
            case organizations, workspaces, providerBindings, users, memberships
        }

        init(from decoder: Decoder) throws {
            try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
            let value = try decoder.container(keyedBy: CodingKeys.self)
            organizations = try value.decode(String.self, forKey: .organizations)
            workspaces = try value.decode(String.self, forKey: .workspaces)
            providerBindings = try value.decode(String.self, forKey: .providerBindings)
            users = try value.decode(String.self, forKey: .users)
            memberships = try value.decode(String.self, forKey: .memberships)
            let allowed = Set(["NONE", "ONE", "MULTIPLE"])
            guard [organizations, workspaces, providerBindings, users, memberships].allSatisfy({ allowed.contains($0) }) else {
                throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "invalid first-user eligibility cardinality"))
            }
        }
    }

    let schemaVersion: Int
    let scope: String
    let classification: String
    let target: Target
    let components: Components
    let globalRowCardinality: GlobalRowCardinality
    let reasonCodes: [String]
    let writesPerformed: Int

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case schemaVersion, scope, classification, target, components, globalRowCardinality, reasonCodes, writesPerformed
    }

    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        schemaVersion = try value.decode(Int.self, forKey: .schemaVersion)
        scope = try value.decode(String.self, forKey: .scope)
        classification = try value.decode(String.self, forKey: .classification)
        target = try value.decode(Target.self, forKey: .target)
        components = try value.decode(Components.self, forKey: .components)
        globalRowCardinality = try value.decode(GlobalRowCardinality.self, forKey: .globalRowCardinality)
        reasonCodes = try value.decode([String].self, forKey: .reasonCodes)
        writesPerformed = try value.decode(Int.self, forKey: .writesPerformed)
        let allowedClassifications = Set(["EMPTY_ELIGIBLE_GRAPH", "EXISTING_CANONICAL_GRAPH", "PLATFORM_PARTIAL_STATE", "AUTH_PROVIDER_MISMATCH", "CONFIGURATION_INCONSISTENT", "NOT_PROVEN"])
        guard schemaVersion == 1,
              scope == "FIRST_USER_BOOTSTRAP_ELIGIBILITY",
              allowedClassifications.contains(classification),
              writesPerformed == 0,
              reasonCodes.allSatisfy({ !$0.isEmpty && $0.count <= 128 }) else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "invalid first-user eligibility readback"))
        }
    }
}

private struct OAuthProviderDiscoveryWireResponse: Decodable {
    let organizationId: String
    let organizationSlug: String
    let providers: [OAuthProviderWireMetadata]
}

private struct OAuthProviderWireMetadata: Decodable {
    let providerBindingId: String
    let authorizationIssuer: String
    let canonicalAudience: String
    let authorizationEndpoint: String
    let tokenEndpoint: String
    let clientId: String
    let scopes: [String]
    let pkceMethod: String
    let redirectUri: String
}

struct EnrollmentChallengeResponse: Decodable {
    let challengeId: String
    let deviceId: String
    let organizationId: String
    let workspaceId: String
    let nonce: String
    let expiresAt: String
}

struct EnrollmentResponse: Decodable {
    let requestId: String
    let deviceId: String
    let status: String
}

struct EnrollmentApprovalResponse: Decodable {
    let requestId: String
    let deviceId: String
    let status: String
}

struct EnrollmentStatusResponse: Decodable {
    let requestId: String
    let deviceId: String
    let requestStatus: String
    let deviceStatus: String
}

struct ControlSessionResponse: Decodable {
    let sessionId: String
    let workspaceId: String
    let deviceId: String
    let projectRef: String
    let repositoryId: String?
    let activeGoalRef: String?
    let authorityRevision: Int
    let status: String
    let capabilityPolicyV2: CapabilityPolicyV2Snapshot?

    init(
        sessionId: String,
        workspaceId: String,
        deviceId: String,
        projectRef: String,
        repositoryId: String?,
        activeGoalRef: String?,
        authorityRevision: Int,
        status: String,
        capabilityPolicyV2: CapabilityPolicyV2Snapshot? = nil,
    ) {
        self.sessionId = sessionId
        self.workspaceId = workspaceId
        self.deviceId = deviceId
        self.projectRef = projectRef
        self.repositoryId = repositoryId
        self.activeGoalRef = activeGoalRef
        self.authorityRevision = authorityRevision
        self.status = status
        self.capabilityPolicyV2 = capabilityPolicyV2
    }

    private enum CodingKeys: String, CodingKey {
        case sessionId, workspaceId, deviceId, projectRef, repositoryId, activeGoalRef, authorityRevision, status, capabilityPolicyV2
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        sessionId = try container.decode(String.self, forKey: .sessionId)
        workspaceId = try container.decode(String.self, forKey: .workspaceId)
        deviceId = try container.decode(String.self, forKey: .deviceId)
        projectRef = try container.decode(String.self, forKey: .projectRef)
        repositoryId = try container.decodeIfPresent(String.self, forKey: .repositoryId)
        activeGoalRef = try container.decodeIfPresent(String.self, forKey: .activeGoalRef)
        authorityRevision = try container.decode(Int.self, forKey: .authorityRevision)
        status = try container.decode(String.self, forKey: .status)
        capabilityPolicyV2 = try container.decodeIfPresent(CapabilityPolicyV2Snapshot.self, forKey: .capabilityPolicyV2)
    }
}

private struct ManagedTransportBootstrapRequestBody: Encodable {
    let sessionId: String
    let endpointIdentity: String
}

/// The exact, bounded input needed for the one-time Genesis-created placeholder
/// to provider Goal handoff. This is intentionally separate from the normal
/// Desktop identity bootstrap surface so a caller cannot accidentally adopt a
/// provider Goal during ordinary startup.
struct InitialProviderGoalAdoptionInput: Sendable {
    let organizationId: String
    let workspaceId: String
    let goalId: String
    let goalVersionId: String
    let goalVersion: Int
    let goalRepoBindingId: String
    let goalContractDigest: String
    let providerGoalId: String
    let providerThreadId: String
    let sessionId: String
    let deviceId: String
    let membershipId: String
    let repositoryId: String
    let expectedAuthorityRevision: Int
    let canonicalRemoteIdentity: String
    let branch: String
    let inheritedHead: String
    let inheritedStatusDigest: String
    let providerObjective: String
    let providerObservedAt: String
    let providerEvidenceDigest: String
    let attestationRequestId: String
    let attestationIssuedAt: String
    let attestationNonce: String
}

struct ProviderGoalBindingAttestationWire: Decodable, Equatable, Sendable {
    let attestationId: String
    let organizationId: String
    let workspaceId: String
    let goalId: String
    let goalRepoBindingId: String
    let providerThreadBindingId: String
    let sessionId: String
    let deviceId: String
    let membershipId: String
    let repositoryId: String
    let goalVersionId: String
    let goalVersion: Int
    let goalContractDigest: String
    let providerGoalId: String
    let providerThreadId: String
    let objective: String
    let observedState: String
    let observedAt: String
    let expiresAt: String
    let providerEvidenceDigest: String
    let canonicalRemoteIdentity: String
    let branch: String
    let inheritedHead: String
    let inheritedStatusDigest: String
    let authorityRevision: Int
    let deviceRepositoryLocationId: String
    let deviceRepositoryLocationRevision: Int
    let deviceRepositoryPathDigest: String
    let deviceRepositoryObservedAt: String
    let provenanceKind: String
    let proofRequestId: String
    let proofIssuedAt: String
    let deviceProofDigest: String
    let attestedByUserId: String
    let createdAt: String

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case attestationId, organizationId, workspaceId, goalId, goalRepoBindingId,
             providerThreadBindingId, sessionId, deviceId, membershipId, repositoryId,
             goalVersionId, goalVersion, goalContractDigest, providerGoalId, providerThreadId,
             objective, observedState, observedAt, expiresAt, providerEvidenceDigest,
             canonicalRemoteIdentity, branch, inheritedHead, inheritedStatusDigest,
             authorityRevision, deviceRepositoryLocationId, deviceRepositoryLocationRevision,
             deviceRepositoryPathDigest, deviceRepositoryObservedAt, provenanceKind,
             proofRequestId, proofIssuedAt, deviceProofDigest, attestedByUserId, createdAt
    }

    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        attestationId = try value.decode(String.self, forKey: .attestationId)
        organizationId = try value.decode(String.self, forKey: .organizationId)
        workspaceId = try value.decode(String.self, forKey: .workspaceId)
        goalId = try value.decode(String.self, forKey: .goalId)
        goalRepoBindingId = try value.decode(String.self, forKey: .goalRepoBindingId)
        providerThreadBindingId = try value.decode(String.self, forKey: .providerThreadBindingId)
        sessionId = try value.decode(String.self, forKey: .sessionId)
        deviceId = try value.decode(String.self, forKey: .deviceId)
        membershipId = try value.decode(String.self, forKey: .membershipId)
        repositoryId = try value.decode(String.self, forKey: .repositoryId)
        goalVersionId = try value.decode(String.self, forKey: .goalVersionId)
        goalVersion = try value.decode(Int.self, forKey: .goalVersion)
        goalContractDigest = try value.decode(String.self, forKey: .goalContractDigest)
        providerGoalId = try value.decode(String.self, forKey: .providerGoalId)
        providerThreadId = try value.decode(String.self, forKey: .providerThreadId)
        objective = try value.decode(String.self, forKey: .objective)
        observedState = try value.decode(String.self, forKey: .observedState)
        observedAt = try value.decode(String.self, forKey: .observedAt)
        expiresAt = try value.decode(String.self, forKey: .expiresAt)
        providerEvidenceDigest = try value.decode(String.self, forKey: .providerEvidenceDigest)
        canonicalRemoteIdentity = try value.decode(String.self, forKey: .canonicalRemoteIdentity)
        branch = try value.decode(String.self, forKey: .branch)
        inheritedHead = try value.decode(String.self, forKey: .inheritedHead)
        inheritedStatusDigest = try value.decode(String.self, forKey: .inheritedStatusDigest)
        authorityRevision = try value.decode(Int.self, forKey: .authorityRevision)
        deviceRepositoryLocationId = try value.decode(String.self, forKey: .deviceRepositoryLocationId)
        deviceRepositoryLocationRevision = try value.decode(Int.self, forKey: .deviceRepositoryLocationRevision)
        deviceRepositoryPathDigest = try value.decode(String.self, forKey: .deviceRepositoryPathDigest)
        deviceRepositoryObservedAt = try value.decode(String.self, forKey: .deviceRepositoryObservedAt)
        provenanceKind = try value.decode(String.self, forKey: .provenanceKind)
        proofRequestId = try value.decode(String.self, forKey: .proofRequestId)
        proofIssuedAt = try value.decode(String.self, forKey: .proofIssuedAt)
        deviceProofDigest = try value.decode(String.self, forKey: .deviceProofDigest)
        attestedByUserId = try value.decode(String.self, forKey: .attestedByUserId)
        createdAt = try value.decode(String.self, forKey: .createdAt)
    }
}

struct ProviderGoalBindingAttestationReadbackWire: Decodable, Equatable, Sendable {
    let classification: String
    let continueSameGoal: Bool
    let attestation: ProviderGoalBindingAttestationWire

    private enum CodingKeys: String, CodingKey, CaseIterable { case classification, continueSameGoal, attestation }

    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        classification = try value.decode(String.self, forKey: .classification)
        continueSameGoal = try value.decode(Bool.self, forKey: .continueSameGoal)
        attestation = try value.decode(ProviderGoalBindingAttestationWire.self, forKey: .attestation)
    }
}

struct ProviderGoalAdoptionResponse: Decodable, Equatable, Sendable {
    let classification: String
    let goalId: String
    let goalVersionId: String
    let goalVersion: Int
    let predecessorGoalRepoBindingId: String
    let goalRepoBindingId: String
    let providerThreadBindingId: String
    let sessionId: String
    let providerGoalId: String
    let providerThreadId: String
    let authorityRevision: Int
    let attestation: ProviderGoalBindingAttestationReadbackWire

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case classification, goalId, goalVersionId, goalVersion, predecessorGoalRepoBindingId, goalRepoBindingId,
             providerThreadBindingId, sessionId, providerGoalId, providerThreadId,
             authorityRevision, attestation
    }

    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        classification = try value.decode(String.self, forKey: .classification)
        goalId = try value.decode(String.self, forKey: .goalId)
        goalVersionId = try value.decode(String.self, forKey: .goalVersionId)
        goalVersion = try value.decode(Int.self, forKey: .goalVersion)
        predecessorGoalRepoBindingId = try value.decode(String.self, forKey: .predecessorGoalRepoBindingId)
        goalRepoBindingId = try value.decode(String.self, forKey: .goalRepoBindingId)
        providerThreadBindingId = try value.decode(String.self, forKey: .providerThreadBindingId)
        sessionId = try value.decode(String.self, forKey: .sessionId)
        providerGoalId = try value.decode(String.self, forKey: .providerGoalId)
        providerThreadId = try value.decode(String.self, forKey: .providerThreadId)
        authorityRevision = try value.decode(Int.self, forKey: .authorityRevision)
        attestation = try value.decode(ProviderGoalBindingAttestationReadbackWire.self, forKey: .attestation)
    }
}

struct EndpointRegistrationResponse: Decodable {
    let deviceId: String
    let endpointIdentity: String
    let status: String
    let revokedAt: Double?
}

struct HeartbeatResponse: Decodable {
    let deviceId: String
    let receivedAt: Double
}

struct DesktopLeaseResponse: Decodable {
    let deviceId: String
    let membershipId: String
    let acquiredAt: String
    let expiresAt: String
}

struct DeviceRepositoryDeclarationResponse: Decodable {
    let workspaceId: String
    let membershipId: String
    let deviceId: String
    let logicalRepositoryId: String
    let canonicalAlias: String
    let synonyms: [String]
    let displayName: String
    let normalizedRemoteIdentity: String
    let defaultBranch: String
    let deviceRepositoryLocationId: String
    let deviceRepositoryObservedAt: String
    let canonicalRepoPathHash: String
    let locationRevision: Int
    let registryRevision: Int
}

struct CloudRuntimeBuildIdentityReadback: Decodable, Equatable, Sendable {
    let service: String
    let commitSha: String
    let branch: String
    let buildIdentityStatus: String

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case service
        case commitSha
        case branch
        case buildIdentityStatus
    }

    init(service: String, commitSha: String, branch: String, buildIdentityStatus: String) {
        self.service = service
        self.commitSha = commitSha
        self.branch = branch
        self.buildIdentityStatus = buildIdentityStatus
    }

    init(from decoder: Decoder) throws {
        try rejectUnknownCloudResponseKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        service = try value.decode(String.self, forKey: .service)
        commitSha = try value.decode(String.self, forKey: .commitSha)
        branch = try value.decode(String.self, forKey: .branch)
        buildIdentityStatus = try value.decode(String.self, forKey: .buildIdentityStatus)

        let shaBytes = Array(commitSha.utf8)
        let branchBytes = Array(branch.utf8)
        guard service == "planloop-cloud",
              shaBytes.count == 40,
              shaBytes.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
              !branchBytes.isEmpty,
              branchBytes.count <= 255,
              branch == branch.trimmingCharacters(in: .whitespacesAndNewlines),
              !branch.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) }),
              buildIdentityStatus == "PROVEN" else {
            throw DecodingError.dataCorrupted(.init(
                codingPath: decoder.codingPath,
                debugDescription: "invalid Cloud runtime build identity",
            ))
        }
    }
}

fileprivate struct DiscoveryDynamicCodingKey: CodingKey {
    let stringValue: String
    let intValue: Int? = nil
    init?(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { return nil }
}

func rejectUnknownDiscoveryKeys(_ decoder: Decoder, allowed: Set<String>) throws {
    let container = try decoder.container(keyedBy: DiscoveryDynamicCodingKey.self)
    guard container.allKeys.allSatisfy({ allowed.contains($0.stringValue) }) else {
        throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "unknown repository discovery field"))
    }
}

private struct CloudResponseDynamicCodingKey: CodingKey {
    let stringValue: String
    let intValue: Int? = nil
    init?(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { return nil }
}

private func rejectUnknownCloudResponseKeys(_ decoder: Decoder, allowed: Set<String>) throws {
    let container = try decoder.container(keyedBy: CloudResponseDynamicCodingKey.self)
    guard container.allKeys.allSatisfy({ allowed.contains($0.stringValue) }) else {
        throw DecodingError.dataCorrupted(.init(
            codingPath: decoder.codingPath,
            debugDescription: "unknown Cloud response field",
        ))
    }
}

struct DeviceRepositoryDiscoveryLocation: Decodable {
    let workspaceId: String
    let deviceId: String
    let deviceRepositoryLocationId: String
    let deviceRepositoryObservedAt: String
    let canonicalRepoPathHash: String
    let locationRevision: Int

    init(
        workspaceId: String,
        deviceId: String,
        deviceRepositoryLocationId: String,
        deviceRepositoryObservedAt: String,
        canonicalRepoPathHash: String,
        locationRevision: Int,
    ) {
        self.workspaceId = workspaceId
        self.deviceId = deviceId
        self.deviceRepositoryLocationId = deviceRepositoryLocationId
        self.deviceRepositoryObservedAt = deviceRepositoryObservedAt
        self.canonicalRepoPathHash = canonicalRepoPathHash
        self.locationRevision = locationRevision
    }

    private enum CodingKeys: String, CodingKey, CaseIterable { case workspaceId, deviceId, deviceRepositoryLocationId, deviceRepositoryObservedAt, canonicalRepoPathHash, locationRevision }
    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        workspaceId = try value.decode(String.self, forKey: .workspaceId)
        deviceId = try value.decode(String.self, forKey: .deviceId)
        deviceRepositoryLocationId = try value.decode(String.self, forKey: .deviceRepositoryLocationId)
        deviceRepositoryObservedAt = try value.decode(String.self, forKey: .deviceRepositoryObservedAt)
        canonicalRepoPathHash = try value.decode(String.self, forKey: .canonicalRepoPathHash)
        locationRevision = try value.decode(Int.self, forKey: .locationRevision)
    }
}

struct DeviceRepositoryDiscoveryEntry: Decodable {
    let logicalRepositoryId: String
    let canonicalAlias: String
    let synonyms: [String]
    let displayName: String
    let normalizedRemoteIdentity: String
    let defaultBranch: String
    let location: DeviceRepositoryDiscoveryLocation

    init(logicalRepositoryId: String, canonicalAlias: String, synonyms: [String], displayName: String, normalizedRemoteIdentity: String, defaultBranch: String, location: DeviceRepositoryDiscoveryLocation) {
        self.logicalRepositoryId = logicalRepositoryId
        self.canonicalAlias = canonicalAlias
        self.synonyms = synonyms
        self.displayName = displayName
        self.normalizedRemoteIdentity = normalizedRemoteIdentity
        self.defaultBranch = defaultBranch
        self.location = location
    }

    private enum CodingKeys: String, CodingKey, CaseIterable { case logicalRepositoryId, canonicalAlias, synonyms, displayName, normalizedRemoteIdentity, defaultBranch, location }
    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        logicalRepositoryId = try value.decode(String.self, forKey: .logicalRepositoryId)
        canonicalAlias = try value.decode(String.self, forKey: .canonicalAlias)
        synonyms = try value.decode([String].self, forKey: .synonyms)
        displayName = try value.decode(String.self, forKey: .displayName)
        normalizedRemoteIdentity = try value.decode(String.self, forKey: .normalizedRemoteIdentity)
        defaultBranch = try value.decode(String.self, forKey: .defaultBranch)
        location = try value.decode(DeviceRepositoryDiscoveryLocation.self, forKey: .location)
    }
}

struct DeviceRepositoryDiscoveryAuthority: Decodable {
    let authorityVersion: Int
    let authorityKind: String
    let authorityId: String
    let workspaceId: String
    let deviceId: String
    let membershipId: String
    let projectionDigest: String
    let scope: [String]
    let authorityRevision: Int
    let issuedAt: String
    let expiresAt: String

    init(authorityVersion: Int, authorityKind: String, authorityId: String, workspaceId: String, deviceId: String, membershipId: String, projectionDigest: String, scope: [String], authorityRevision: Int, issuedAt: String, expiresAt: String) {
        self.authorityVersion = authorityVersion
        self.authorityKind = authorityKind
        self.authorityId = authorityId
        self.workspaceId = workspaceId
        self.deviceId = deviceId
        self.membershipId = membershipId
        self.projectionDigest = projectionDigest
        self.scope = scope
        self.authorityRevision = authorityRevision
        self.issuedAt = issuedAt
        self.expiresAt = expiresAt
    }

    private enum CodingKeys: String, CodingKey, CaseIterable { case authorityVersion, authorityKind, authorityId, workspaceId, deviceId, membershipId, projectionDigest, scope, authorityRevision, issuedAt, expiresAt }
    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        authorityVersion = try value.decode(Int.self, forKey: .authorityVersion)
        authorityKind = try value.decode(String.self, forKey: .authorityKind)
        authorityId = try value.decode(String.self, forKey: .authorityId)
        workspaceId = try value.decode(String.self, forKey: .workspaceId)
        deviceId = try value.decode(String.self, forKey: .deviceId)
        membershipId = try value.decode(String.self, forKey: .membershipId)
        projectionDigest = try value.decode(String.self, forKey: .projectionDigest)
        scope = try value.decode([String].self, forKey: .scope)
        authorityRevision = try value.decode(Int.self, forKey: .authorityRevision)
        issuedAt = try value.decode(String.self, forKey: .issuedAt)
        expiresAt = try value.decode(String.self, forKey: .expiresAt)
    }
}

struct DeviceRepositoryDiscoveryProjection: Decodable {
    let projectionVersion: Int
    let workspaceId: String
    let deviceId: String
    let membershipId: String
    let registryRevision: Int
    let projectionDigest: String
    let issuedAt: String
    let expiresAt: String
    let repositories: [DeviceRepositoryDiscoveryEntry]

    init(projectionVersion: Int, workspaceId: String, deviceId: String, membershipId: String, registryRevision: Int, projectionDigest: String, issuedAt: String, expiresAt: String, repositories: [DeviceRepositoryDiscoveryEntry]) {
        self.projectionVersion = projectionVersion
        self.workspaceId = workspaceId
        self.deviceId = deviceId
        self.membershipId = membershipId
        self.registryRevision = registryRevision
        self.projectionDigest = projectionDigest
        self.issuedAt = issuedAt
        self.expiresAt = expiresAt
        self.repositories = repositories
    }

    private enum CodingKeys: String, CodingKey, CaseIterable { case projectionVersion, workspaceId, deviceId, membershipId, registryRevision, projectionDigest, issuedAt, expiresAt, repositories }
    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        projectionVersion = try value.decode(Int.self, forKey: .projectionVersion)
        workspaceId = try value.decode(String.self, forKey: .workspaceId)
        deviceId = try value.decode(String.self, forKey: .deviceId)
        membershipId = try value.decode(String.self, forKey: .membershipId)
        registryRevision = try value.decode(Int.self, forKey: .registryRevision)
        projectionDigest = try value.decode(String.self, forKey: .projectionDigest)
        issuedAt = try value.decode(String.self, forKey: .issuedAt)
        expiresAt = try value.decode(String.self, forKey: .expiresAt)
        repositories = try value.decode([DeviceRepositoryDiscoveryEntry].self, forKey: .repositories)
    }
}

struct DeviceRepositoryDiscoveryResponse: Decodable {
    let authority: DeviceRepositoryDiscoveryAuthority
    let projection: DeviceRepositoryDiscoveryProjection

    init(authority: DeviceRepositoryDiscoveryAuthority, projection: DeviceRepositoryDiscoveryProjection) {
        self.authority = authority
        self.projection = projection
    }

    private enum CodingKeys: String, CodingKey, CaseIterable { case authority, projection }
    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        authority = try value.decode(DeviceRepositoryDiscoveryAuthority.self, forKey: .authority)
        projection = try value.decode(DeviceRepositoryDiscoveryProjection.self, forKey: .projection)
    }
}

struct DeviceRepositoryBindingResponse: Decodable {
    let authorityVersion: Int
    let authorityKind: String
    let bindingId: String
    let workspaceId: String
    let membershipId: String
    let deviceId: String
    let repositoryId: String
    let canonicalAlias: String
    let locationRevision: Int
    let registryRevision: Int
    let authorityRevision: Int
    let issuedAt: String
    let expiresAt: String

    init(
        authorityVersion: Int,
        authorityKind: String,
        bindingId: String,
        workspaceId: String,
        membershipId: String,
        deviceId: String,
        repositoryId: String,
        canonicalAlias: String,
        locationRevision: Int,
        registryRevision: Int,
        authorityRevision: Int,
        issuedAt: String,
        expiresAt: String,
    ) {
        self.authorityVersion = authorityVersion
        self.authorityKind = authorityKind
        self.bindingId = bindingId
        self.workspaceId = workspaceId
        self.membershipId = membershipId
        self.deviceId = deviceId
        self.repositoryId = repositoryId
        self.canonicalAlias = canonicalAlias
        self.locationRevision = locationRevision
        self.registryRevision = registryRevision
        self.authorityRevision = authorityRevision
        self.issuedAt = issuedAt
        self.expiresAt = expiresAt
    }

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case authorityVersion, authorityKind, bindingId, workspaceId, membershipId, deviceId,
             repositoryId, canonicalAlias, locationRevision, registryRevision, authorityRevision,
             issuedAt, expiresAt
    }

    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        authorityVersion = try value.decode(Int.self, forKey: .authorityVersion)
        authorityKind = try value.decode(String.self, forKey: .authorityKind)
        bindingId = try value.decode(String.self, forKey: .bindingId)
        workspaceId = try value.decode(String.self, forKey: .workspaceId)
        membershipId = try value.decode(String.self, forKey: .membershipId)
        deviceId = try value.decode(String.self, forKey: .deviceId)
        repositoryId = try value.decode(String.self, forKey: .repositoryId)
        canonicalAlias = try value.decode(String.self, forKey: .canonicalAlias)
        locationRevision = try value.decode(Int.self, forKey: .locationRevision)
        registryRevision = try value.decode(Int.self, forKey: .registryRevision)
        authorityRevision = try value.decode(Int.self, forKey: .authorityRevision)
        issuedAt = try value.decode(String.self, forKey: .issuedAt)
        expiresAt = try value.decode(String.self, forKey: .expiresAt)
    }
}

enum CloudDeviceClientError: LocalizedError {
    case invalidResponse
    case rejected(Int)
    case rejectedWithCode(Int, String)

    var errorDescription: String? {
        switch self {
        case .invalidResponse: return "Cloud 回應格式無效"
        case .rejected(let status): return "Cloud request 被拒絕（HTTP \(status)）"
        case .rejectedWithCode(let status, let code): return "Cloud request 被拒絕（HTTP \(status)，\(code)）"
        }
    }

    var statusCode: Int? {
        switch self {
        case .invalidResponse: return nil
        case .rejected(let status), .rejectedWithCode(let status, _): return status
        }
    }

    var cloudErrorCode: String? {
        guard case .rejectedWithCode(_, let code) = self else { return nil }
        return code
    }

    var isActiveDeviceReenrollmentForbidden: Bool {
        statusCode == 409 && cloudErrorCode == "ACTIVE_DEVICE_REENROLLMENT_FORBIDDEN"
    }

    var isDesktopConcurrencyLimitReached: Bool {
        statusCode == 409 && cloudErrorCode == "DESKTOP_CONCURRENCY_LIMIT_REACHED"
    }
}

private enum CloudRequestOperation {
    case enrollmentChallenge
    case enrollmentSubmission
    case enrollmentStatus
    case enrollmentApproval
    case controlSession
    case capabilityIssuance
    case materialAuthorizationRead
    case materialAuthorizationConsume
    case executionAdmission
    case trustedExecutionIntent
    case writerLeaseAuthority
    case writerLeaseRelease
    case engineeringExecutionJobClaim
    case engineeringExecutionJobResult
    case endpointRegistration
    case managedTransportBootstrap
    case desktopLeaseAcquire
    case desktopLeaseRelease
    case runtimeBuildIdentityReadback
    case repositoryDeclaration
    case repositoryDiscovery
    case repositoryBinding
    case providerGoalAdoption
    case genesisAdmission
    case platformBootstrap
    case firstUserEligibility
    case engineeringWorkStatus
    case freshSessionWorkContextDiscovery

    var name: String {
        switch self {
        case .enrollmentChallenge: return "enrollmentChallenge"
        case .enrollmentSubmission: return "enrollmentSubmission"
        case .enrollmentStatus: return "enrollmentStatus"
        case .enrollmentApproval: return "enrollmentApproval"
        case .controlSession: return "controlSession"
        case .capabilityIssuance: return "capabilityIssuance"
        case .materialAuthorizationRead: return "materialAuthorizationRead"
        case .materialAuthorizationConsume: return "materialAuthorizationConsume"
        case .executionAdmission: return "executionAdmission"
        case .trustedExecutionIntent: return "trustedExecutionIntent"
        case .writerLeaseAuthority: return "writerLeaseAuthority"
        case .writerLeaseRelease: return "writerLeaseRelease"
        case .engineeringExecutionJobClaim: return "engineeringExecutionJobClaim"
        case .engineeringExecutionJobResult: return "engineeringExecutionJobResult"
        case .endpointRegistration: return "endpointRegistration"
        case .managedTransportBootstrap: return "managedTransportBootstrap"
        case .desktopLeaseAcquire: return "desktopLeaseAcquire"
        case .desktopLeaseRelease: return "desktopLeaseRelease"
        case .runtimeBuildIdentityReadback: return "runtimeBuildIdentityReadback"
        case .repositoryDeclaration: return "repositoryDeclaration"
        case .repositoryDiscovery: return "repositoryDiscovery"
        case .repositoryBinding: return "repositoryBinding"
        case .providerGoalAdoption: return "providerGoalAdoption"
        case .genesisAdmission: return "genesisAdmission"
        case .platformBootstrap: return "platformBootstrap"
        case .firstUserEligibility: return "firstUserEligibility"
        case .engineeringWorkStatus: return "engineeringWorkStatus"
        case .freshSessionWorkContextDiscovery: return "freshSessionWorkContextDiscovery"
        }
    }

    var routeTemplate: String {
        switch self {
        case .enrollmentChallenge: return "/v1/devices/enrollment-challenges"
        case .enrollmentSubmission: return "/v1/devices/enrollment"
        case .enrollmentStatus, .enrollmentApproval: return "/v1/devices/enrollment-requests/:requestId"
        case .controlSession: return "/v1/control-sessions"
        case .capabilityIssuance: return "/v1/control-sessions/:sessionId/capabilities"
        case .materialAuthorizationRead: return "/v1/control-capabilities/material-authorizations/:approvalRef"
        case .materialAuthorizationConsume: return "/v1/control-capabilities/material-authorizations/:approvalRef/consume"
        case .executionAdmission: return "/v1/execution-admissions"
        case .trustedExecutionIntent: return "/v1/execution-admissions/:requestId/trusted-intent"
        case .writerLeaseAuthority: return "/v1/writer-leases/authority"
        case .writerLeaseRelease: return "/v1/writer-leases/release"
        case .engineeringExecutionJobClaim: return "/v1/engineering-execution-jobs/claim"
        case .engineeringExecutionJobResult: return "/v1/engineering-execution-jobs/:jobId/result"
        case .endpointRegistration: return "/v1/devices/:deviceId/endpoint"
        case .managedTransportBootstrap: return "/v1/devices/:deviceId/managed-transport/bootstrap"
        case .desktopLeaseAcquire: return "/v1/devices/:deviceId/desktop-lease"
        case .desktopLeaseRelease: return "/v1/devices/:deviceId/desktop-lease"
        case .runtimeBuildIdentityReadback: return "/v1/admin/runtime/readback"
        case .repositoryDeclaration: return "/v1/repositories/declarations"
        case .repositoryDiscovery: return "/v1/repositories/discovery"
        case .repositoryBinding: return "/v1/repositories/bind"
        case .providerGoalAdoption: return "/v1/provider-goals/adoption"
        case .genesisAdmission: return "/v1/genesis"
        case .platformBootstrap: return "/v1/operator/platform-authority-bootstrap"
        case .firstUserEligibility: return "/v1/operator/first-user/eligibility"
        case .engineeringWorkStatus: return "/v1/engineering-work-status"
        case .freshSessionWorkContextDiscovery: return "/v1/fresh-session-work-context"
        }
    }
}

private struct CloudErrorResponse: Decodable {
    let error: String
}

private final class CloudNoRedirectSessionDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void,
    ) {
        completionHandler(nil)
    }
}

private struct WriterLeaseTerminalReleaseBody: Encodable {
    let workspaceId: String
    let repositoryBindingId: String
    let leaseId: String
    let expectedEpoch: Int
    let expectedFencingToken: Int
    let expectedLeaseDigest: String
    let terminalProofDigest: String
    let canonicalHead: String
    let changedPathsDigest: String
    let executionStatus: String?
    let testSummary: String?
    let buildSummary: String?
}

private struct EngineeringExecutionJobClaimBody: Encodable {
    let workspaceId: String
    let sessionId: String
    let deviceId: String
}

private struct EngineeringExecutionJobClaimEnvelope: Decodable {
    let job: EngineeringExecutionJobClaim?
}

private struct EngineeringExecutionJobTerminalResultBody: Encodable {
    let workspaceId: String
    let deviceId: String
    let repositoryBindingId: String
    let executionRunId: String
    let writerLeaseId: String
    let status: String
    let finalHead: String
    let changedPathsDigest: String
    let terminalProofDigest: String
    let testSummary: String?
    let buildSummary: String?
    let failureReason: String?
}

final class CloudDeviceClient: CloudDeviceClientTraceConfigurable, DesktopReadonlyCapabilityIssuanceCloudAPI, DesktopMaterialAuthorizationCloudAPI, DesktopWriterLeaseAuthorityCloudAPI, DesktopEngineeringExecutionJobCloudAPI, @unchecked Sendable {
    private static let internalBetaRecoveryHeaderPath = "/private/tmp/planloop-g1-internal-beta-recovery/desktop-header"
    private static let desktopOAuthRedirectURI = "com.planloop.desktop://oauth/callback"
    private let baseURL: URL
    private let session: URLSession
    private let noRedirectDelegate: CloudNoRedirectSessionDelegate?
    private let identity: any DeviceProofSigner
    private let recoveryHeader: String?
    private let logger = Logger(subsystem: "com.planloop.desktop", category: "cloud-device")
    private var traceHandler: (@Sendable (CloudDeviceClientTraceEvent) -> Void)?

    init(
        baseURL: URL,
        session: URLSession? = nil,
        identity: any DeviceProofSigner = DeviceIdentityStore(),
        recoveryHeader: String? = nil,
    ) {
        self.baseURL = baseURL
        if let session {
            self.session = session
            self.noRedirectDelegate = nil
        } else {
            let delegate = CloudNoRedirectSessionDelegate()
            self.noRedirectDelegate = delegate
            self.session = URLSession(configuration: .ephemeral, delegate: delegate, delegateQueue: nil)
        }
        self.identity = identity
        self.recoveryHeader = recoveryHeader ?? Self.readInternalBetaRecoveryHeader()
    }

    func setTraceHandler(_ handler: (@Sendable (CloudDeviceClientTraceEvent) -> Void)?) {
        traceHandler = handler
    }

    func discoverProvider(organizationSlug: String) async throws -> OAuthProviderMetadata {
        var request = URLRequest(url: baseURL.appendingPathComponent("v1/identity/providers/discovery"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(ProviderDiscoveryBody(organizationSlug: organizationSlug))
        let requestID = UUID().uuidString
        let startedAt = DispatchTime.now().uptimeNanoseconds
        trace(
            "providerDiscovery.request.created",
            detail: traceDetail(requestLocation(request), requestID: requestID, startedAt: startedAt),
        )
        let response: OAuthProviderDiscoveryWireResponse = try await execute(
            request,
            tracePrefix: "providerDiscovery",
            requestID: requestID,
            startedAt: startedAt,
        )
        let matchingProviders = response.providers
            .compactMap(validatedProvider)
            .filter {
                $0.pkceMethod == "S256" &&
                $0.redirectUri == Self.desktopOAuthRedirectURI
            }
        guard matchingProviders.count == 1,
              let provider = matchingProviders.first else {
            trace(
                "providerDiscovery.response.contract.failed",
                detail: traceDetail("providers=\(response.providers.count)", requestID: requestID, startedAt: startedAt),
            )
            throw CloudDeviceClientError.invalidResponse
        }
        trace(
            "providerDiscovery.response.contract.validated",
            detail: traceDetail("providers=\(response.providers.count)", requestID: requestID, startedAt: startedAt),
        )
        trace(
            "providerDiscovery.decoded",
            detail: traceDetail(
                "providers=\(response.providers.count) pkceS256=\(provider.pkceMethod == "S256")",
                requestID: requestID,
                startedAt: startedAt,
            ),
        )
        return provider
    }

    /// Returns the Cloud-owned human-auth contract. This is deliberately a
    /// local projection of fixed PlanLoop endpoints, not an upstream provider
    /// discovery response; Desktop never receives issuer/client/JWKS metadata.
    func discoverPlanLoopHumanAuth() async throws -> OAuthProviderMetadata {
        guard let authorizationEndpoint = URL(string: "/v1/auth/human/authorize", relativeTo: baseURL)?.absoluteURL,
              let tokenEndpoint = URL(string: "/v1/auth/human/token", relativeTo: baseURL)?.absoluteURL else {
            throw CloudDeviceClientError.invalidResponse
        }
        return OAuthProviderMetadata(
            providerBindingId: "planloop-first-party-human-auth",
            authorizationIssuer: baseURL.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/")),
            canonicalAudience: "planloop-desktop",
            authorizationEndpoint: authorizationEndpoint,
            tokenEndpoint: tokenEndpoint,
            clientId: "planloop-desktop",
            scopes: ["openid"],
            pkceMethod: "S256",
            redirectUri: Self.desktopOAuthRedirectURI,
        )
    }

    /// Sends the existing operator-only bootstrap request while keeping the
    /// operator key inside its custody closure.  The key is never persisted by
    /// this client, included in a trace event, or returned to the caller.
    func admitPlatformBootstrap<Custody: PlatformBootstrapOperatorSecretCustody>(
        accessToken: String,
        request input: PlatformBootstrapRequest,
        custody: Custody,
    ) async throws -> PlatformBootstrapReadback {
        guard !accessToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw CloudDeviceClientError.invalidResponse
        }
        guard input.operationId == custody.scope.operationId else {
            throw PlatformBootstrapOperatorSecretError.invalidScope
        }
        guard Self.isApprovedPlatformBootstrapOrigin(baseURL) else {
            throw CloudDeviceClientError.invalidResponse
        }
        let body = try JSONEncoder().encode(input)
        return try await custody.withSecret { [self] operatorKey in
            var request = URLRequest(url: baseURL.appendingPathComponent("v1/operator/platform-authority-bootstrap"))
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
            request.setValue(operatorKey, forHTTPHeaderField: "x-planloop-operator-key")
            request.httpBody = body
            let readback: PlatformBootstrapReadback = try await execute(request, operation: .platformBootstrap)
            guard readback.operationId == input.operationId else {
                throw CloudDeviceClientError.invalidResponse
            }
            return readback
        }
    }

    /// Uses only the purpose-bound operator secret custody to request the
    /// redacted, non-mutating first-user eligibility projection. No human
    /// bearer, provider OAuth completion, or graph writer is involved.
    func readFirstUserEligibility<Custody: PlatformBootstrapOperatorSecretCustody>(
        custody: Custody,
    ) async throws -> FirstUserEligibilityReadback {
        guard Self.isApprovedPlatformBootstrapOrigin(baseURL) else {
            throw CloudDeviceClientError.invalidResponse
        }
        return try await custody.withSecretForEligibility { [self] operatorKey in
            var request = URLRequest(url: baseURL.appendingPathComponent("v1/operator/first-user/eligibility"))
            request.httpMethod = "GET"
            request.setValue(operatorKey, forHTTPHeaderField: "x-planloop-operator-key")
            request.setValue(custody.scope.operationId, forHTTPHeaderField: "x-planloop-operator-operation-id")
            let readback: FirstUserEligibilityReadback = try await execute(request, operation: .firstUserEligibility)
            guard readback.writesPerformed == 0 else {
                throw CloudDeviceClientError.invalidResponse
            }
            return readback
        }
    }

    private static func isApprovedPlatformBootstrapOrigin(_ url: URL) -> Bool {
        guard url.scheme?.lowercased() == "https",
              url.host?.lowercased() == PlatformBootstrapOperatorSecretScope.productionCloudHost,
              url.user == nil,
              url.password == nil,
              url.port == nil || url.port == 443 else {
            return false
        }
        return true
    }

    func requestEnrollmentChallenge(
        accessToken: String,
        deviceId: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
    ) async throws -> EnrollmentChallengeResponse {
        let request = try makeEnrollmentChallengeRequest(
            accessToken: accessToken,
            deviceId: deviceId,
            organizationId: organizationId,
            workspaceId: workspaceId,
            membershipId: membershipId,
        )
        return try await execute(request, operation: .enrollmentChallenge)
    }

    func enroll(
        accessToken: String,
        deviceId: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
        idempotencyKey: String,
        challengeId: String,
        nonce: String,
        issuedAt: String,
    ) async throws -> EnrollmentResponse {
        let request: URLRequest
        if let asyncIdentity = identity as? any AsyncDeviceProofSigner {
            request = try await makeEnrollmentRequestAsync(
                accessToken: accessToken,
                deviceId: deviceId,
                organizationId: organizationId,
                workspaceId: workspaceId,
                membershipId: membershipId,
                idempotencyKey: idempotencyKey,
                challengeId: challengeId,
                nonce: nonce,
                issuedAt: issuedAt,
                identity: asyncIdentity,
            )
        } else {
            request = try makeEnrollmentRequest(
                accessToken: accessToken,
                deviceId: deviceId,
                organizationId: organizationId,
                workspaceId: workspaceId,
                membershipId: membershipId,
                idempotencyKey: idempotencyKey,
                challengeId: challengeId,
                nonce: nonce,
                issuedAt: issuedAt,
            )
        }
        return try await execute(request, operation: .enrollmentSubmission)
    }

    func enrollmentStatus(accessToken: String, requestId: String) async throws -> EnrollmentStatusResponse {
        let request = enrollmentStatusRequest(accessToken: accessToken, requestId: requestId)
        return try await execute(request, operation: .enrollmentStatus)
    }

    func enrollmentStatusRequest(accessToken: String, requestId: String) -> URLRequest {
        bearerRequest(path: "v1/devices/enrollment-requests/\(requestId)", accessToken: accessToken)
    }

    func approveEnrollment(accessToken: String, requestId: String) async throws -> EnrollmentApprovalResponse {
        var request = bearerRequest(
            path: "v1/devices/enrollment-requests/\(requestId)/approve",
            accessToken: accessToken,
        )
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = Data("{}".utf8)
        return try await execute(request, operation: .enrollmentApproval)
    }

    func createControlSession(
        accessToken: String,
        deviceId: String,
        workspaceId: String,
        projectRef: String,
    ) async throws -> ControlSessionResponse {
        var request = bearerRequest(path: "v1/control-sessions", accessToken: accessToken)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(ControlSessionBody(
            deviceId: deviceId,
            workspaceId: workspaceId,
            projectRef: projectRef,
        ))
        return try await execute(request, operation: .controlSession)
    }

    /// Issues the existing Cloud-owned readonly capability for one validated
    /// control-session ID. The returned token remains an in-memory Desktop
    /// value and is never included in trace metadata.
    func issueReadonlyCapability(
        accessToken: String,
        sessionId: String,
        ttlSeconds: Int? = nil,
    ) async throws -> DesktopReadonlyCapabilityGrant {
        guard !accessToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              UUID(uuidString: sessionId) != nil,
              ttlSeconds.map({ (1...900).contains($0) }) ?? true else {
            throw CloudDeviceClientError.invalidResponse
        }

        var request = bearerRequest(
            path: "v1/control-sessions/\(sessionId)/capabilities",
            accessToken: accessToken,
        )
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        var body: [String: Int] = [:]
        if let ttlSeconds {
            body["ttlSeconds"] = ttlSeconds
        }
        request.httpBody = try JSONEncoder().encode(body)

        let response: ReadonlyCapabilityIssueResponse = try await execute(
            request,
            operation: .capabilityIssuance,
        )
        let now = Date()
        let expectedLifetime = Double(ttlSeconds ?? 300)
        guard let expiresAt = parseISO8601(response.expiresAt),
              expiresAt > now,
              expiresAt.timeIntervalSince(now) <= expectedLifetime + 60,
              isBoundedOpaqueValue(response.capabilityId, maximumUTF8Length: 256),
              isBoundedOpaqueValue(response.token, maximumUTF8Length: 4_096),
              response.scope == [DesktopCapabilityScope.readonlyFilesystem.rawValue] else {
            throw CloudDeviceClientError.invalidResponse
        }

        return DesktopReadonlyCapabilityGrant(
            capabilityId: response.capabilityId,
            sessionId: sessionId,
            token: response.token,
            scope: .readonlyFilesystem,
            expiresAt: expiresAt,
        )
    }

    func read(
        capability: DesktopReadonlyCapabilityGrant,
        owner: DesktopMaterialAuthorizationOwnerContext,
        expectation: DesktopMaterialAuthorizationExpectation,
    ) async throws -> OwnerCapabilityProtocolV1.MaterialAuthorizationGrant? {
        try validateMaterialAuthorizationRequest(capability: capability, owner: owner, expectation: expectation)
        let request = try materialAuthorizationReadRequest(
            capability: capability,
            owner: owner,
            expectation: expectation,
        )

        let response: CloudMaterialAuthorizationGrantDTO
        do {
            response = try await execute(
                request,
                operation: .materialAuthorizationRead,
                redactingCredential: capability.token,
            )
        } catch CloudDeviceClientError.rejectedWithCode(404, "MATERIAL_AUTHORIZATION_NOT_FOUND") {
            return nil
        }
        return try projectMaterialAuthorizationGrant(response, owner: owner, expectation: expectation)
    }

    func consume(
        capability: DesktopReadonlyCapabilityGrant,
        owner: DesktopMaterialAuthorizationOwnerContext,
        expectation: DesktopMaterialAuthorizationExpectation,
        consumptionRef: String,
        consumedBy: String,
    ) async throws -> OwnerCapabilityProtocolV1.MaterialAuthorizationGrant {
        try validateMaterialAuthorizationRequest(capability: capability, owner: owner, expectation: expectation)
        guard Self.isMaterialAuthorizationIdentifier(consumptionRef),
              Self.isMaterialAuthorizationIdentifier(consumedBy) else {
            throw CloudDeviceClientError.invalidResponse
        }
        let request = try materialAuthorizationConsumeRequest(
            capability: capability,
            owner: owner,
            expectation: expectation,
            consumptionRef: consumptionRef,
            consumedBy: consumedBy,
        )
        let response: CloudMaterialAuthorizationGrantDTO = try await execute(
            request,
            operation: .materialAuthorizationConsume,
            redactingCredential: capability.token,
        )
        return try projectMaterialAuthorizationGrant(response, owner: owner, expectation: expectation)
    }

    func fetchWriterLeaseAuthority(
        accessToken: String,
        workspaceId: String,
        repositoryBindingId: String,
    ) async throws -> DesktopWriterLeaseCustodyReadback {
        guard UUID(uuidString: workspaceId) != nil,
              repositoryBindingId.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$", options: .regularExpression) != nil,
              isBoundedOpaqueValue(accessToken, maximumUTF8Length: 4_096) else {
            throw CloudDeviceClientError.invalidResponse
        }
        guard var components = URLComponents(
            url: baseURL.appendingPathComponent("v1/writer-leases/authority"),
            resolvingAgainstBaseURL: false,
        ) else {
            throw CloudDeviceClientError.invalidResponse
        }
        components.queryItems = [
            URLQueryItem(name: "workspaceId", value: workspaceId),
            URLQueryItem(name: "repositoryBindingId", value: repositoryBindingId),
        ]
        guard let url = components.url else { throw CloudDeviceClientError.invalidResponse }
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        return try await execute(
            request,
            operation: .writerLeaseAuthority,
            redactingCredential: accessToken,
        )
    }

    func releaseWriterLease(
        accessToken: String,
        workspaceId: String,
        repositoryBindingId: String,
        leaseId: String,
        expectedEpoch: Int,
        expectedFencingToken: Int,
        expectedLeaseDigest: String,
        terminalProofDigest: String,
        canonicalHead: String,
        changedPathsDigest: String,
        executionStatus: String?,
        testSummary: String?,
        buildSummary: String?,
    ) async throws -> DesktopWriterLeaseCustodyReadback {
        let validExecutionStatus = executionStatus.map { ["completed", "interrupted", "failed", "cancelled"].contains($0) } ?? true
        guard UUID(uuidString: workspaceId) != nil,
              repositoryBindingId.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$", options: .regularExpression) != nil,
              leaseId.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$", options: .regularExpression) != nil,
              expectedEpoch > 0, expectedFencingToken > 0,
              expectedLeaseDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              terminalProofDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              canonicalHead.range(of: "^(?:[a-f0-9]{40}|[a-f0-9]{64})$", options: .regularExpression) != nil,
              changedPathsDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              validExecutionStatus,
              [testSummary, buildSummary].allSatisfy({ $0 == nil || (!$0!.isEmpty && $0!.utf8.count <= 512) }),
              isBoundedOpaqueValue(accessToken, maximumUTF8Length: 4_096) else {
            throw CloudDeviceClientError.invalidResponse
        }
        let body = WriterLeaseTerminalReleaseBody(
            workspaceId: workspaceId,
            repositoryBindingId: repositoryBindingId,
            leaseId: leaseId,
            expectedEpoch: expectedEpoch,
            expectedFencingToken: expectedFencingToken,
            expectedLeaseDigest: expectedLeaseDigest,
            terminalProofDigest: terminalProofDigest,
            canonicalHead: canonicalHead,
            changedPathsDigest: changedPathsDigest,
            executionStatus: executionStatus,
            testSummary: testSummary,
            buildSummary: buildSummary,
        )
        var request = URLRequest(url: baseURL.appendingPathComponent("v1/writer-leases/release"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        request.httpBody = try JSONEncoder().encode(body)
        return try await execute(
            request,
            operation: .writerLeaseRelease,
            redactingCredential: accessToken,
        )
    }

    func claimPendingEngineeringExecutionJob(
        accessToken: String,
        workspaceId: String,
        sessionId: String,
        deviceId: String,
    ) async throws -> EngineeringExecutionJobClaim? {
        guard UUID(uuidString: workspaceId) != nil,
              UUID(uuidString: sessionId) != nil,
              UUID(uuidString: deviceId) != nil,
              isBoundedOpaqueValue(accessToken, maximumUTF8Length: 4_096) else {
            throw CloudDeviceClientError.invalidResponse
        }
        var request = URLRequest(url: baseURL.appendingPathComponent("v1/engineering-execution-jobs/claim"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        request.httpBody = try JSONEncoder().encode(EngineeringExecutionJobClaimBody(
            workspaceId: workspaceId,
            sessionId: sessionId,
            deviceId: deviceId,
        ))
        let response: EngineeringExecutionJobClaimEnvelope = try await execute(
            request,
            operation: .engineeringExecutionJobClaim,
            redactingCredential: accessToken,
        )
        guard let job = response.job else { return nil }
        let canonicalRequestedPaths = DesktopTrustedExecutionPathSelection.canonicalSubset(
            job.requestedPaths,
            of: job.requestedPaths,
        )
        guard UUID(uuidString: job.jobId) != nil,
              UUID(uuidString: job.goalId) != nil,
              UUID(uuidString: job.goalVersionId) != nil,
              UUID(uuidString: job.repositoryId) != nil,
              UUID(uuidString: job.repositoryBindingId) != nil,
              job.deviceId == deviceId,
              job.status == "CLAIMED",
              job.executionRunId == nil,
              canonicalRequestedPaths == job.requestedPaths,
              !job.intentId.isEmpty,
              !job.intentRevisionId.isEmpty,
              !job.createdAt.isEmpty,
              !job.claimedAt.isEmpty else {
            throw CloudDeviceClientError.invalidResponse
        }
        return job
    }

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
        testSummary: String?,
        buildSummary: String?,
        failureReason: String?,
    ) async throws -> EngineeringExecutionJobResultReadback {
        guard UUID(uuidString: jobId) != nil,
              UUID(uuidString: workspaceId) != nil,
              UUID(uuidString: deviceId) != nil,
              UUID(uuidString: repositoryBindingId) != nil,
              UUID(uuidString: executionRunId) != nil,
              writerLeaseId.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$", options: .regularExpression) != nil,
              ["COMPLETED", "FAILED", "INTERRUPTED", "CANCELLED"].contains(status),
              finalHead.range(of: "^(?:[a-f0-9]{40}|[a-f0-9]{64})$", options: .regularExpression) != nil,
              changedPathsDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              terminalProofDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              [testSummary, buildSummary].allSatisfy({ $0 == nil || (!$0!.isEmpty && $0!.utf8.count <= 512) }),
              isBoundedOpaqueValue(accessToken, maximumUTF8Length: 4_096) else {
            throw CloudDeviceClientError.invalidResponse
        }
        let body = EngineeringExecutionJobTerminalResultBody(
            workspaceId: workspaceId,
            deviceId: deviceId,
            repositoryBindingId: repositoryBindingId,
            executionRunId: executionRunId,
            writerLeaseId: writerLeaseId,
            status: status,
            finalHead: finalHead,
            changedPathsDigest: changedPathsDigest,
            terminalProofDigest: terminalProofDigest,
            testSummary: testSummary,
            buildSummary: buildSummary,
            failureReason: failureReason,
        )
        var request = URLRequest(url: baseURL.appendingPathComponent("v1/engineering-execution-jobs/\(jobId)/result"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        request.httpBody = try JSONEncoder().encode(body)
        let response: EngineeringExecutionJobResultReadback = try await execute(
            request,
            operation: .engineeringExecutionJobResult,
            redactingCredential: accessToken,
        )
        guard response.jobId == jobId,
              response.executionRunId == executionRunId,
              response.status == status,
              !response.terminalAt.isEmpty else {
            throw CloudDeviceClientError.invalidResponse
        }
        return response
    }

    func admitExecution(
        accessToken: String,
        organizationId: String,
        workspaceId: String,
        sessionId: String,
        intentId: String,
        deviceId: String,
        currentBranch: String,
        currentHead: String,
        currentStatusDigest: String,
        v2Context: EngineeringWorkStatusV2Context,
    ) async throws -> ExecutionAdmissionCloudReadback {
        let prepared = try await prepareExecutionAdmission(
            organizationId: organizationId,
            workspaceId: workspaceId,
            sessionId: sessionId,
            intentId: intentId,
            deviceId: deviceId,
            currentBranch: currentBranch,
            currentHead: currentHead,
            currentStatusDigest: currentStatusDigest,
            v2Context: v2Context,
        )
        return try await submitExecutionAdmission(accessToken: accessToken, preparedRequest: prepared)
    }

    func prepareExecutionAdmission(
        organizationId: String,
        workspaceId: String,
        sessionId: String,
        intentId: String,
        deviceId: String,
        currentBranch: String,
        currentHead: String,
        currentStatusDigest: String,
        v2Context: EngineeringWorkStatusV2Context,
    ) async throws -> PreparedExecutionAdmissionRequest {
        let uuidIdentities = [organizationId, workspaceId, sessionId, deviceId, v2Context.repositoryId, v2Context.goalId, v2Context.goalVersionId, v2Context.goalRepoBindingId]
        let worktree = v2Context.worktreeIdentity
        guard uuidIdentities.allSatisfy({ UUID(uuidString: $0) != nil }),
              !intentId.isEmpty, intentId.count <= 256,
              currentBranch.range(of: "^[A-Za-z0-9._/-]{1,255}$", options: .regularExpression) != nil,
              currentHead.range(of: "^(?:[a-f0-9]{40}|[a-f0-9]{64})$", options: .regularExpression) != nil,
              currentStatusDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              worktree.pathDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              worktree.device.range(of: "^[0-9]{1,32}$", options: .regularExpression) != nil,
              worktree.inode.range(of: "^[0-9]{1,32}$", options: .regularExpression) != nil,
              worktree.locationRevision > 0 else {
            throw CloudDeviceClientError.invalidResponse
        }

        let requestId = UUID().uuidString.lowercased()
        let nonce = UUID().uuidString.lowercased()
        let issuedAtFormatter = ISO8601DateFormatter()
        issuedAtFormatter.timeZone = TimeZone(secondsFromGMT: 0)
        issuedAtFormatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let issuedAt = issuedAtFormatter.string(from: Date())
        let facts = ExecutionAdmissionObservationV1Facts(
            organizationId: organizationId,
            workspaceId: workspaceId,
            sessionId: sessionId,
            deviceId: deviceId,
            intentId: intentId,
            repositoryId: v2Context.repositoryId,
            goalId: v2Context.goalId,
            goalVersionId: v2Context.goalVersionId,
            repositoryBindingId: v2Context.goalRepoBindingId,
            branch: currentBranch,
            head: currentHead,
            statusDigest: currentStatusDigest,
            worktreeIdentity: ExecutionAdmissionObservationV1WorktreeIdentity(
                pathDigest: worktree.pathDigest,
                device: worktree.device,
                inode: worktree.inode,
                locationRevision: worktree.locationRevision,
            ),
            requestId: requestId,
            nonce: nonce,
            issuedAt: issuedAt,
        )
        let proofBytes = ProviderContractV11.executionAdmissionObservationV1Bytes(
            organizationId: organizationId,
            workspaceId: workspaceId,
            sessionId: sessionId,
            deviceId: deviceId,
            intentId: intentId,
            repositoryId: v2Context.repositoryId,
            goalId: v2Context.goalId,
            goalVersionId: v2Context.goalVersionId,
            repositoryBindingId: v2Context.goalRepoBindingId,
            branch: currentBranch,
            head: currentHead,
            statusDigest: currentStatusDigest,
            worktreePathDigest: worktree.pathDigest,
            worktreeDevice: worktree.device,
            worktreeInode: worktree.inode,
            worktreeLocationRevision: worktree.locationRevision,
            requestId: requestId,
            nonce: nonce,
            issuedAt: issuedAt,
        )
        let signature: String
        if let asyncIdentity = identity as? any AsyncDeviceProofSigner {
            signature = try await asyncIdentity.signAsync(proofBytes)
        } else {
            signature = try identity.sign(proofBytes)
        }
        let body = ExecutionAdmissionObservationV1Request(
            requestVersion: 1,
            purpose: "EXECUTION_ADMISSION",
            facts: facts,
            signature: signature,
        )
        return PreparedExecutionAdmissionRequest(
            requestId: requestId,
            encodedBody: try JSONEncoder().encode(body),
            deviceId: deviceId,
            repositoryBindingId: v2Context.goalRepoBindingId,
            expectedHead: currentHead,
        )
    }

    func submitExecutionAdmission(
        accessToken: String,
        preparedRequest: PreparedExecutionAdmissionRequest,
    ) async throws -> ExecutionAdmissionCloudReadback {
        guard isBoundedOpaqueValue(accessToken, maximumUTF8Length: 4_096) else {
            throw CloudDeviceClientError.invalidResponse
        }
        var request = bearerRequest(path: "v1/execution-admissions", accessToken: accessToken)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        request.httpBody = preparedRequest.encodedBody
        let result: ExecutionAdmissionCloudReadback = try await execute(
            request,
            operation: .executionAdmission,
            redactingCredential: accessToken,
        )
        let lease = result.writerLease
        func parseAdmissionTimestamp(_ value: String) -> Date? {
            let fractional = ISO8601DateFormatter()
            fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            if let parsed = fractional.date(from: value) { return parsed }
            return ISO8601DateFormatter().date(from: value)
        }
        guard result.contractVersion == 1,
              result.messageType == "execution.admission.result",
              result.requestId == preparedRequest.requestId,
              UUID(uuidString: result.executionRunId) != nil,
              UUID(uuidString: result.scopeApprovalId) != nil,
              result.scopeDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              lease.contractVersion == 1,
              lease.messageType == "writer.lease",
              lease.executionRunId == result.executionRunId,
              lease.ownerId == preparedRequest.deviceId,
              lease.repositoryBindingId == preparedRequest.repositoryBindingId,
              lease.scopeDigest == result.scopeDigest,
              lease.expectedHead == preparedRequest.expectedHead,
              !lease.allowedRelativePaths.isEmpty,
              lease.epoch > 0,
              lease.fencingToken > 0,
              let leaseExpiry = parseAdmissionTimestamp(lease.expiresAt),
              leaseExpiry > Date(),
              let renewBy = parseAdmissionTimestamp(lease.renewBy),
              renewBy >= Date(), renewBy <= leaseExpiry else {
            throw CloudDeviceClientError.invalidResponse
        }
        return result
    }

    func fetchTrustedExecutionIntent(
        accessToken: String,
        requestId: String,
        requestedPaths: [String],
    ) async throws -> DesktopTrustedExecutionIntentReadback {
        guard isBoundedOpaqueValue(accessToken, maximumUTF8Length: 4_096),
              let requestUUID = UUID(uuidString: requestId),
              !requestedPaths.isEmpty,
              requestedPaths.count <= 64 else {
            throw CloudDeviceClientError.invalidResponse
        }
        let canonicalRequestId = requestUUID.uuidString.lowercased()
        var request = bearerRequest(
            path: "v1/execution-admissions/\(canonicalRequestId)/trusted-intent",
            accessToken: accessToken,
        )
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        request.httpBody = try JSONEncoder().encode(TrustedExecutionIntentRequestBody(requestedPaths: requestedPaths))
        let result: DesktopTrustedExecutionIntentReadback = try await execute(
            request,
            operation: .trustedExecutionIntent,
            redactingCredential: accessToken,
        )
        guard result.requestId == canonicalRequestId else {
            throw CloudDeviceClientError.invalidResponse
        }
        return result
    }

    private func validateMaterialAuthorizationRequest(
        capability: DesktopReadonlyCapabilityGrant,
        owner: DesktopMaterialAuthorizationOwnerContext,
        expectation: DesktopMaterialAuthorizationExpectation,
    ) throws {
        let ownerUUIDs = [owner.organizationId, owner.workspaceId, owner.sessionId, owner.deviceId, expectation.goalId]
        guard ownerUUIDs.allSatisfy({ UUID(uuidString: $0) != nil }),
              Self.isMaterialAuthorizationIdentifier(expectation.approvalRef),
              MaterialApprovalOperation(rawValue: expectation.operation) != nil,
              Self.isMaterialAuthorizationDigest(expectation.scopeDigest),
              expectation.targetDigest.map(Self.isMaterialAuthorizationDigest) ?? true,
              expectation.planDigest.map(Self.isMaterialAuthorizationDigest) ?? true,
              expectation.authorityRevision > 0,
              expectation.authorityRevision <= Self.maximumSafeMaterialAuthorizationRevision,
              capability.sessionId == owner.sessionId,
              capability.scope == .readonlyFilesystem,
              capability.expiresAt > Date(),
              isBoundedOpaqueValue(capability.capabilityId, maximumUTF8Length: 256),
              isBoundedOpaqueValue(capability.token, maximumUTF8Length: 4_096) else {
            throw CloudDeviceClientError.invalidResponse
        }
    }

    private func materialAuthorizationReadRequest(
        capability: DesktopReadonlyCapabilityGrant,
        owner: DesktopMaterialAuthorizationOwnerContext,
        expectation: DesktopMaterialAuthorizationExpectation,
    ) throws -> URLRequest {
        guard var components = URLComponents(
            url: materialAuthorizationURL(approvalRef: expectation.approvalRef, consume: false),
            resolvingAgainstBaseURL: false,
        ) else {
            throw CloudDeviceClientError.invalidResponse
        }
        var queryItems = [
            URLQueryItem(name: "workspaceId", value: owner.workspaceId),
            URLQueryItem(name: "sessionId", value: owner.sessionId),
            URLQueryItem(name: "deviceId", value: owner.deviceId),
            URLQueryItem(name: "goalId", value: expectation.goalId),
            URLQueryItem(name: "operation", value: expectation.operation),
            URLQueryItem(name: "scopeDigest", value: expectation.scopeDigest),
        ]
        if let targetDigest = expectation.targetDigest {
            queryItems.append(URLQueryItem(name: "targetDigest", value: targetDigest))
        }
        if let planDigest = expectation.planDigest {
            queryItems.append(URLQueryItem(name: "planDigest", value: planDigest))
        }
        queryItems.append(URLQueryItem(name: "authorityRevision", value: String(expectation.authorityRevision)))
        components.queryItems = queryItems
        guard let url = components.url,
              !url.absoluteString.contains(capability.token) else {
            throw CloudDeviceClientError.invalidResponse
        }

        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("Bearer \(capability.token)", forHTTPHeaderField: "Authorization")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        return request
    }

    private func materialAuthorizationConsumeRequest(
        capability: DesktopReadonlyCapabilityGrant,
        owner: DesktopMaterialAuthorizationOwnerContext,
        expectation: DesktopMaterialAuthorizationExpectation,
        consumptionRef: String,
        consumedBy: String,
    ) throws -> URLRequest {
        let url = materialAuthorizationURL(approvalRef: expectation.approvalRef, consume: true)
        guard !url.absoluteString.contains(capability.token) else { throw CloudDeviceClientError.invalidResponse }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("Bearer \(capability.token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        request.httpBody = try JSONEncoder().encode(CloudMaterialAuthorizationConsumeBody(
            workspaceId: owner.workspaceId,
            sessionId: owner.sessionId,
            deviceId: owner.deviceId,
            goalId: expectation.goalId,
            operation: expectation.operation,
            scopeDigest: expectation.scopeDigest,
            targetDigest: expectation.targetDigest,
            planDigest: expectation.planDigest,
            authorityRevision: expectation.authorityRevision,
            consumedBy: consumedBy,
            consumptionRef: consumptionRef,
        ))
        return request
    }

    private func materialAuthorizationURL(approvalRef: String, consume: Bool) -> URL {
        var url = baseURL
            .appendingPathComponent("v1/control-capabilities/material-authorizations")
            .appendingPathComponent(approvalRef)
        if consume { url.appendPathComponent("consume") }
        return url
    }

    private func projectMaterialAuthorizationGrant(
        _ dto: CloudMaterialAuthorizationGrantDTO,
        owner: DesktopMaterialAuthorizationOwnerContext,
        expectation: DesktopMaterialAuthorizationExpectation,
    ) throws -> OwnerCapabilityProtocolV1.MaterialAuthorizationGrant {
        guard dto.contractVersion == 1,
              UUID(uuidString: dto.organizationId) != nil,
              dto.organizationId == owner.organizationId,
              Self.isMaterialAuthorizationIdentifier(dto.approvalRef),
              UUID(uuidString: dto.goalId) != nil,
              dto.approvalRef == expectation.approvalRef,
              dto.goalId == expectation.goalId,
              dto.operation == expectation.operation,
              MaterialApprovalOperation(rawValue: dto.operation) != nil,
              Self.isMaterialAuthorizationDigest(dto.scopeDigest),
              dto.scopeDigest == expectation.scopeDigest,
              dto.targetDigest.map(Self.isMaterialAuthorizationDigest) ?? true,
              dto.planDigest.map(Self.isMaterialAuthorizationDigest) ?? true,
              dto.targetDigest == expectation.targetDigest,
              dto.planDigest == expectation.planDigest,
              dto.authorityRevision > 0,
              dto.authorityRevision <= Self.maximumSafeMaterialAuthorizationRevision,
              dto.authorityRevision == expectation.authorityRevision,
              let status = OwnerCapabilityProtocolV1.MaterialAuthorizationGrant.Status(rawValue: dto.status),
              let replayPolicy = OwnerCapabilityProtocolV1.MaterialAuthorizationGrant.ReplayPolicy(rawValue: dto.replayPolicy),
              dto.replayCount >= 0,
              dto.replayCount <= Self.maximumSafeMaterialAuthorizationRevision,
              let approvedAt = Self.canonicalMaterialAuthorizationTimestamp(dto.approvedAt) else {
            throw CloudDeviceClientError.invalidResponse
        }

        let expiresAt = try Self.validateOptionalMaterialAuthorizationTimestamp(dto.expiresAt)
        let lastReplayedAt = try Self.validateOptionalMaterialAuthorizationTimestamp(dto.lastReplayedAt)
        let consumedAt = try Self.validateOptionalMaterialAuthorizationTimestamp(dto.consumedAt)
        let revokedAt = try Self.validateOptionalMaterialAuthorizationTimestamp(dto.revokedAt)
        if let expiresAt, expiresAt < approvedAt { throw CloudDeviceClientError.invalidResponse }
        if let lastReplayedAt, lastReplayedAt < approvedAt { throw CloudDeviceClientError.invalidResponse }
        if let consumedAt, consumedAt < approvedAt { throw CloudDeviceClientError.invalidResponse }
        if let revokedAt, revokedAt < approvedAt { throw CloudDeviceClientError.invalidResponse }
        let now = Date()
        switch status {
        case .active:
            if let expiresAt, expiresAt <= now { throw CloudDeviceClientError.invalidResponse }
        case .expired:
            guard let expiresAt, expiresAt <= now else { throw CloudDeviceClientError.invalidResponse }
        case .consumed:
            guard let consumedAt,
                  expiresAt.map({ consumedAt < $0 }) ?? true else {
                throw CloudDeviceClientError.invalidResponse
            }
        case .revoked:
            guard let revokedAt,
                  expiresAt.map({ revokedAt < $0 }) ?? true else {
                throw CloudDeviceClientError.invalidResponse
            }
        }

        let consumedFields = [dto.consumedAt, dto.consumedBy, dto.consumptionRef]
        let revokedFields = [dto.revokedAt, dto.revokedBy, dto.revocationReason]
        guard (dto.status == "CONSUMED" ? consumedFields.allSatisfy({ $0 != nil }) : consumedFields.allSatisfy({ $0 == nil })),
              (dto.status == "REVOKED" ? revokedFields.allSatisfy({ $0 != nil }) : revokedFields.allSatisfy({ $0 == nil })),
              dto.consumedBy.map(Self.isMaterialAuthorizationIdentifier) ?? true,
              dto.consumptionRef.map(Self.isMaterialAuthorizationIdentifier) ?? true,
              dto.revokedBy.map(Self.isMaterialAuthorizationIdentifier) ?? true,
              dto.revocationReason.map(Self.isBoundedMaterialAuthorizationText) ?? true else {
            throw CloudDeviceClientError.invalidResponse
        }

        return OwnerCapabilityProtocolV1.MaterialAuthorizationGrant(
            contractVersion: dto.contractVersion,
            approvalRef: dto.approvalRef,
            goalId: dto.goalId,
            operation: dto.operation,
            scopeDigest: dto.scopeDigest,
            targetDigest: dto.targetDigest,
            planDigest: dto.planDigest,
            authorityRevision: dto.authorityRevision,
            approvedAt: dto.approvedAt,
            expiresAt: dto.expiresAt,
            status: status,
            replayPolicy: replayPolicy,
            replayCount: dto.replayCount,
            lastReplayedAt: dto.lastReplayedAt,
            consumedAt: dto.consumedAt,
            consumedBy: dto.consumedBy,
            consumptionRef: dto.consumptionRef,
        )
    }

    private static func isMaterialAuthorizationIdentifier(_ value: String) -> Bool {
        value.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$", options: .regularExpression) != nil
    }

    private static let maximumSafeMaterialAuthorizationRevision = 9_007_199_254_740_991

    private static func isMaterialAuthorizationDigest(_ value: String) -> Bool {
        value.range(of: "^[A-Fa-f0-9]{64}$", options: .regularExpression) != nil
    }

    private static func isBoundedMaterialAuthorizationText(_ value: String) -> Bool {
        !value.isEmpty && value.utf8.count <= 256 && value.unicodeScalars.allSatisfy {
            !CharacterSet.controlCharacters.contains($0)
        }
    }

    private static func canonicalMaterialAuthorizationTimestamp(_ value: String) -> Date? {
        guard value.range(
            of: "^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z$",
            options: .regularExpression,
        ) != nil,
              let date = OwnerCapabilityProtocolV1DateFormatter.parse(value),
              OwnerCapabilityProtocolV1DateFormatter.make().string(from: date) == value else {
            return nil
        }
        return date
    }

    private static func validateOptionalMaterialAuthorizationTimestamp(_ value: String?) throws -> Date? {
        guard let value else { return nil }
        guard let date = canonicalMaterialAuthorizationTimestamp(value) else {
            throw CloudDeviceClientError.invalidResponse
        }
        return date
    }

    func registerEndpoint(
        accessToken: String,
        deviceId: String,
        endpointIdentity: String,
    ) async throws -> EndpointRegistrationResponse {
        var request = bearerRequest(path: "v1/devices/\(deviceId)/endpoint", accessToken: accessToken)
        request.httpMethod = "PUT"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(EndpointRegistrationBody(endpointIdentity: endpointIdentity))
        return try await execute(request, operation: .endpointRegistration)
    }

    func requestManagedTransportBootstrap(
        accessToken: String,
        deviceId: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
        sessionId: String,
        endpointIdentity: String,
    ) async throws -> ManagedTransportBootstrapResponse {
        let request = try makeManagedTransportBootstrapRequest(
            accessToken: accessToken,
            deviceId: deviceId,
            sessionId: sessionId,
            endpointIdentity: endpointIdentity,
        )
        let response: ManagedTransportBootstrapResponse = try await execute(request, operation: .managedTransportBootstrap)
        do {
            try response.validate(for: ManagedTransportBootstrapBinding(
                organizationId: organizationId,
                deviceId: deviceId,
                workspaceId: workspaceId,
                membershipId: membershipId,
                sessionId: sessionId,
                endpointIdentity: endpointIdentity,
            ))
        } catch {
            throw CloudDeviceClientError.invalidResponse
        }
        return response
    }

    func makeManagedTransportBootstrapRequest(
        accessToken: String,
        deviceId: String,
        sessionId: String,
        endpointIdentity: String,
    ) throws -> URLRequest {
        var request = bearerRequest(
            path: "v1/devices/\(deviceId)/managed-transport/bootstrap",
            accessToken: accessToken,
        )
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        request.httpBody = try JSONEncoder().encode(ManagedTransportBootstrapRequestBody(
            sessionId: sessionId,
            endpointIdentity: endpointIdentity,
        ))
        return request
    }

    func acquireDesktopLease(
        accessToken: String,
        deviceId: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
    ) async throws -> DesktopLeaseResponse {
        var request = bearerRequest(path: "v1/devices/\(deviceId)/desktop-lease", accessToken: accessToken)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(DesktopLeaseBody(
            organizationId: organizationId,
            workspaceId: workspaceId,
            membershipId: membershipId,
        ))
        return try await execute(request, operation: .desktopLeaseAcquire)
    }

    func releaseDesktopLease(
        accessToken: String,
        deviceId: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
    ) async throws {
        var request = bearerRequest(path: "v1/devices/\(deviceId)/desktop-lease", accessToken: accessToken)
        request.httpMethod = "DELETE"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(DesktopLeaseBody(
            organizationId: organizationId,
            workspaceId: workspaceId,
            membershipId: membershipId,
        ))
        let _: DesktopLeaseReleaseResponse = try await execute(request, operation: .desktopLeaseRelease)
    }

    func fetchProductionRuntimeBuildIdentity(accessToken: String) async throws -> CloudRuntimeBuildIdentityReadback {
        var request = bearerRequest(path: "v1/admin/runtime/readback", accessToken: accessToken)
        request.httpMethod = "GET"
        return try await execute(request, operation: .runtimeBuildIdentityReadback)
    }

    func declareRepository(
        accessToken: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
        deviceId: String,
        logicalKey: String,
        displayName: String,
        canonicalAlias: String,
        synonyms: [String] = [],
        normalizedRemoteIdentity: String,
        defaultBranch: String,
        canonicalRepoPathHash: String,
        repositoryId: String? = nil,
        expectedRegistryRevision: Int? = nil,
        expectedLocationRevision: Int? = nil,
    ) async throws -> DeviceRepositoryDeclarationResponse {
        var request = bearerRequest(path: "v1/repositories/declarations", accessToken: accessToken)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(RepositoryDeclarationBody(
            organizationId: organizationId,
            workspaceId: workspaceId,
            membershipId: membershipId,
            deviceId: deviceId,
            logicalKey: logicalKey,
            displayName: displayName,
            canonicalAlias: canonicalAlias,
            synonyms: synonyms,
            normalizedRemoteIdentity: normalizedRemoteIdentity,
            defaultBranch: defaultBranch,
            canonicalRepoPathHash: canonicalRepoPathHash,
            repositoryId: repositoryId,
            expectedRegistryRevision: expectedRegistryRevision,
            expectedLocationRevision: expectedLocationRevision,
        ))
        return try await execute(request, operation: .repositoryDeclaration)
    }

    func discoverDeclaredRepositories(accessToken: String, workspaceId: String, deviceId: String) async throws -> DeviceRepositoryDiscoveryResponse {
        guard var components = URLComponents(url: baseURL.appendingPathComponent("v1/repositories/discovery"), resolvingAgainstBaseURL: false) else { throw CloudDeviceClientError.invalidResponse }
        components.queryItems = [URLQueryItem(name: "workspaceId", value: workspaceId), URLQueryItem(name: "deviceId", value: deviceId)]
        guard let url = components.url else { throw CloudDeviceClientError.invalidResponse }
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        return try await execute(request, operation: .repositoryDiscovery)
    }

    func bindDeclaredRepository(accessToken: String, input: RepositoryBindingBody) async throws -> DeviceRepositoryBindingResponse {
        var request = bearerRequest(path: "v1/repositories/bind", accessToken: accessToken)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(input)
        let response: DeviceRepositoryBindingResponse = try await execute(request, operation: .repositoryBinding)
        guard validateRepositoryBindingResponse(response, input: input) else {
            throw CloudDeviceClientError.invalidResponse
        }
        return response
    }

    private func validateRepositoryBindingResponse(
        _ response: DeviceRepositoryBindingResponse,
        input: RepositoryBindingBody,
    ) -> Bool {
        guard response.authorityVersion == 1,
              response.authorityKind == "REPOSITORY_BINDING",
              UUID(uuidString: response.bindingId) != nil,
              response.workspaceId == input.workspaceId,
              response.membershipId == input.membershipId,
              response.deviceId == input.deviceId,
              response.repositoryId == input.repositoryId,
              !response.canonicalAlias.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              response.locationRevision == input.expectedLocationRevision,
              response.registryRevision == input.expectedRegistryRevision,
              response.authorityRevision == input.expectedAuthorityRevision + 1,
              let issuedAt = parseGenesisTimestamp(response.issuedAt),
              let expiresAt = parseGenesisTimestamp(response.expiresAt),
              expiresAt > issuedAt else {
            return false
        }
        return true
    }

    /// Explicitly performs the bounded Genesis placeholder -> provider Goal
    /// adoption. This is never called by the normal identity lifecycle.
    func adoptInitialProviderGoal(
        accessToken: String,
        input: InitialProviderGoalAdoptionInput,
    ) async throws -> ProviderGoalAdoptionResponse {
        guard !accessToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              input.expectedAuthorityRevision > 0,
              [
                  input.organizationId, input.workspaceId, input.goalId,
                  input.goalVersionId, input.goalRepoBindingId, input.goalContractDigest,
                  input.providerGoalId, input.providerThreadId, input.sessionId,
                  input.deviceId, input.membershipId, input.repositoryId,
                  input.canonicalRemoteIdentity, input.branch, input.inheritedHead,
                  input.inheritedStatusDigest, input.providerObjective,
                  input.providerObservedAt, input.providerEvidenceDigest,
                  input.attestationRequestId, input.attestationIssuedAt,
                  input.attestationNonce,
              ].allSatisfy({ !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }),
              input.attestationNonce.count >= 8 else {
            throw CloudDeviceClientError.invalidResponse
        }

        let providerReadback = ProviderGoalReadbackBody(
            providerGoalId: input.providerGoalId,
            providerThreadId: input.providerThreadId,
            objective: input.providerObjective,
            observedState: "ACTIVE",
            observedAt: input.providerObservedAt,
            providerEvidenceDigest: input.providerEvidenceDigest,
        )
        let unsignedAttestation = ProviderGoalBindingAttestationRequestBody(
            attestationRequestVersion: 1,
            workspaceId: input.workspaceId,
            sessionId: input.sessionId,
            deviceId: input.deviceId,
            requestId: input.attestationRequestId,
            issuedAt: input.attestationIssuedAt,
            nonce: input.attestationNonce,
            httpMethod: "POST",
            requestPath: "/v1/provider-goal-binding-attestations",
            providerReadback: providerReadback,
            deviceKeySignature: nil,
        )
        let signature = try identity.sign(providerGoalBindingAttestationCanonicalBytes(unsignedAttestation))
        let attestation = ProviderGoalBindingAttestationRequestBody(
            attestationRequestVersion: unsignedAttestation.attestationRequestVersion,
            workspaceId: unsignedAttestation.workspaceId,
            sessionId: unsignedAttestation.sessionId,
            deviceId: unsignedAttestation.deviceId,
            requestId: unsignedAttestation.requestId,
            issuedAt: unsignedAttestation.issuedAt,
            nonce: unsignedAttestation.nonce,
            httpMethod: unsignedAttestation.httpMethod,
            requestPath: unsignedAttestation.requestPath,
            providerReadback: unsignedAttestation.providerReadback,
            deviceKeySignature: signature,
        )
        let body = GenericProviderGoalAdoptionBody(
            organizationId: input.organizationId,
            workspaceId: input.workspaceId,
            goalId: input.goalId,
            goalVersionId: input.goalVersionId,
            goalVersion: input.goalVersion,
            goalRepoBindingId: input.goalRepoBindingId,
            providerGoalId: input.providerGoalId,
            providerThreadId: input.providerThreadId,
            sessionId: input.sessionId,
            deviceId: input.deviceId,
            membershipId: input.membershipId,
            repositoryId: input.repositoryId,
            expectedAuthorityRevision: input.expectedAuthorityRevision,
            canonicalRemoteIdentity: input.canonicalRemoteIdentity,
            branch: input.branch,
            inheritedHead: input.inheritedHead,
            inheritedStatusDigest: input.inheritedStatusDigest,
            goalContractDigest: input.goalContractDigest,
            providerAttestationRequest: attestation,
        )
        var request = bearerRequest(path: "v1/provider-goals/adoption", accessToken: accessToken)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(body)
        let response: ProviderGoalAdoptionResponse = try await execute(request, operation: .providerGoalAdoption)
        guard validateInitialProviderGoalAdoptionResponse(response, input: input) else {
            throw CloudDeviceClientError.invalidResponse
        }
        return response
    }

    /// Explicit zero-to-one Genesis admission. This operation is intentionally
    /// separate from `start`, login, heartbeat, and provider adoption: a caller
    /// must supply the Goal contract and the already-established authority
    /// evidence before a first Cloud Goal can be created.
    func admitInitialGenesis(
        accessToken: String,
        input: InitialGenesisAdmissionInput,
    ) async throws -> GenesisAdmissionResponse {
        let request: URLRequest
        let expectedRequestDigest: String
        if let asyncIdentity = identity as? any AsyncDeviceProofSigner {
            (request, expectedRequestDigest) = try await makeInitialGenesisRequestPartsAsync(
                accessToken: accessToken,
                input: input,
                identity: asyncIdentity,
            )
        } else {
            (request, expectedRequestDigest) = try makeInitialGenesisRequestParts(
                accessToken: accessToken,
                input: input,
            )
        }
        return try await executeGenesis(
            request,
            input: input,
            expectedRequestDigest: expectedRequestDigest,
        )
    }

    /// Request-construction hook used by Desktop contract tests and by callers
    /// that need to inspect the exact signed wire body before sending it.
    func makeInitialGenesisRequest(
        accessToken: String,
        input: InitialGenesisAdmissionInput,
    ) throws -> URLRequest {
        try makeInitialGenesisRequestParts(accessToken: accessToken, input: input).request
    }

    private func makeInitialGenesisRequestParts(
        accessToken: String,
        input: InitialGenesisAdmissionInput,
    ) throws -> (request: URLRequest, requestDigest: String) {
        guard validInitialGenesisInput(input),
              !accessToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw CloudDeviceClientError.invalidResponse
        }
        let proofBytes = try GenesisProofCanonicalizer.proofBytes(for: input)
        let signature = try identity.sign(proofBytes)
        return try makeSignedGenesisRequest(
            accessToken: accessToken,
            input: input,
            proofBytes: proofBytes,
            signature: signature,
        )
    }

    private func makeInitialGenesisRequestPartsAsync(
        accessToken: String,
        input: InitialGenesisAdmissionInput,
        identity: any AsyncDeviceProofSigner,
    ) async throws -> (request: URLRequest, requestDigest: String) {
        guard validInitialGenesisInput(input),
              !accessToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw CloudDeviceClientError.invalidResponse
        }
        let proofBytes = try GenesisProofCanonicalizer.proofBytes(for: input)
        let signature = try await identity.signAsync(proofBytes)
        return try makeSignedGenesisRequest(
            accessToken: accessToken,
            input: input,
            proofBytes: proofBytes,
            signature: signature,
        )
    }

    private func makeSignedGenesisRequest(
        accessToken: String,
        input: InitialGenesisAdmissionInput,
        proofBytes: Data,
        signature: String,
    ) throws -> (request: URLRequest, requestDigest: String) {
        guard signature.range(of: "^[A-Za-z0-9_-]{80,128}$", options: .regularExpression) != nil else {
            throw CloudDeviceClientError.invalidResponse
        }
        let proofDigest = SHA256.hash(data: proofBytes).map { String(format: "%02x", $0) }.joined()
        let signedBody = GenesisAdmissionRequestBody(
            input: input,
            deviceProofDigest: proofDigest,
            deviceKeySignature: signature,
        )
        let requestDigest = SHA256.hash(data: try GenesisProofCanonicalizer.requestBytes(for: signedBody))
            .map { String(format: "%02x", $0) }
            .joined()
        let body = GenesisAdmissionRequestBody(
            input: input,
            deviceProofDigest: proofDigest,
            deviceKeySignature: signature,
            requestDigest: requestDigest,
        )
        var request = bearerRequest(path: "v1/genesis", accessToken: accessToken)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(body)
        return (request, requestDigest)
    }

    private func validInitialGenesisInput(_ input: InitialGenesisAdmissionInput) -> Bool {
        let identifiers = [
            input.operationId, input.organizationId, input.workspaceId, input.repositoryId,
            input.sessionId, input.deviceId, input.membershipId, input.deviceRepositoryLocationId,
            input.proofRequestId,
        ]
        let digests = [input.inheritedStatusDigest, input.deviceRepositoryPathDigest]
        let texts = [input.goalRef, input.canonicalRemoteIdentity, input.branch, input.inheritedHead]
        let timestamp = parseGenesisTimestamp(input.deviceRepositoryObservedAt) != nil &&
            parseGenesisTimestamp(input.proofIssuedAt) != nil
        let uuidPattern = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$"
        let validUUID = { (value: String) in value.range(of: uuidPattern, options: .regularExpression) != nil }
        return identifiers.allSatisfy(validUUID) &&
            digests.allSatisfy { $0.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil } &&
            texts.allSatisfy { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty } &&
            input.goalRef.count <= 256 && input.canonicalRemoteIdentity.count <= 2048 &&
            input.branch.count <= 255 && input.inheritedHead.count <= 256 &&
            input.expectedAuthorityRevision > 0 &&
            input.deviceRepositoryLocationRevision > 0 &&
            input.goalContractSchemaVersion > 0 &&
            input.goalContractPayload.acceptanceCriteria.allSatisfy {
                !$0.criterionId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
                !$0.description.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
                !$0.verification.verifierId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
                !$0.verification.verifierVersion.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
                !$0.verification.verifierPolicyVersion.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
                !$0.verification.freeFormCommand
            } &&
            !input.goalContractPayload.objective.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
            input.proofNonce.range(of: "^[A-Za-z0-9_-]{8,256}$", options: .regularExpression) != nil &&
            timestamp
    }

    private func executeGenesis(
        _ request: URLRequest,
        input: InitialGenesisAdmissionInput,
        expectedRequestDigest: String,
    ) async throws -> GenesisAdmissionResponse {
        let requestID = input.operationId
        let startedAt = DispatchTime.now().uptimeNanoseconds
        trace("genesisAdmission.request.started", detail: traceDetail(requestLocation(request), requestID: requestID, startedAt: startedAt))
        do {
            let (data, response) = try await session.data(for: request)
            guard let http = response as? HTTPURLResponse,
                  response.url?.scheme?.lowercased() == request.url?.scheme?.lowercased(),
                  response.url?.host?.lowercased() == request.url?.host?.lowercased(),
                  response.url?.port == request.url?.port,
                  response.url?.path == request.url?.path else {
                throw CloudDeviceClientError.invalidResponse
            }
            trace("genesisAdmission.response.received", detail: traceDetail("status=\(http.statusCode)", requestID: requestID, startedAt: startedAt))
            try validate(response, data: data)
            guard http.statusCode == 200 || http.statusCode == 201 else {
                throw CloudDeviceClientError.invalidResponse
            }
            let decoded: GenesisAdmissionResponse
            do {
                decoded = try JSONDecoder().decode(GenesisAdmissionResponse.self, from: data)
            } catch {
                throw CloudDeviceClientError.invalidResponse
            }
            guard decoded.created == (http.statusCode == 201),
                  validateGenesisAdmissionResponse(decoded, input: input, expectedRequestDigest: expectedRequestDigest) else {
                throw CloudDeviceClientError.invalidResponse
            }
            trace("genesisAdmission.response.validated", detail: traceDetail("created=\(decoded.created)", requestID: requestID, startedAt: startedAt))
            return decoded
        } catch {
            if !(error is CloudDeviceClientError) {
                trace("genesisAdmission.request.failed", detail: traceDetail("errorType=\(String(reflecting: type(of: error)))", requestID: requestID, startedAt: startedAt))
            }
            throw error
        }
    }

    private func validateGenesisAdmissionResponse(
        _ response: GenesisAdmissionResponse,
        input: InitialGenesisAdmissionInput,
        expectedRequestDigest: String,
    ) -> Bool {
        let identifiers = [
            response.genesisId, response.guardId, response.operationId, response.organizationId,
            response.workspaceId, response.repositoryId, response.actorUserId,
            response.goalId, response.goalVersionId, response.goalRepoBindingId,
        ]
        let digests = [response.requestDigest, response.resultDigest, response.auditDigest]
        return response.status == "ACTIVE" &&
            response.operationId == input.operationId &&
            response.organizationId == input.organizationId &&
            response.workspaceId == input.workspaceId &&
            response.repositoryId == input.repositoryId &&
            response.goalVersion == 1 &&
            response.authorityRevision == input.expectedAuthorityRevision + 1 &&
            response.requestDigest == expectedRequestDigest &&
            identifiers.allSatisfy { UUID(uuidString: $0) != nil } &&
            digests.allSatisfy { $0.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil } &&
            parseGenesisTimestamp(response.createdAt) != nil
    }

    private func parseGenesisTimestamp(_ value: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = fractional.date(from: value) { return date }
        return ISO8601DateFormatter().date(from: value)
    }

    func closeControlSession(accessToken: String, sessionId: String) async throws {
        var request = bearerRequest(path: "v1/control-sessions/\(sessionId)/close", accessToken: accessToken)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = Data("{}".utf8)
        let _: ControlSessionCloseResponse = try await execute(request)
    }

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
        v2Context: EngineeringWorkStatusV2Context? = nil,
    ) async throws -> EngineeringWorkStatusCloudReadback {
        try await fetchEngineeringWorkStatusWithRawBody(
            accessToken: accessToken,
            organizationId: organizationId,
            workspaceId: workspaceId,
            sessionId: sessionId,
            intentId: intentId,
            deviceId: deviceId,
            currentBranch: currentBranch,
            currentHead: currentHead,
            currentStatusDigest: currentStatusDigest,
            v2Context: v2Context,
        ).readback
    }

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
        v2Context: EngineeringWorkStatusV2Context? = nil,
    ) async throws -> DesktopRawEngineeringWorkStatusCloudReadback {
        guard var components = URLComponents(url: baseURL.appendingPathComponent("v1/engineering-work-status"), resolvingAgainstBaseURL: false) else {
            throw CloudDeviceClientError.invalidResponse
        }
        var queryItems = [
            URLQueryItem(name: "workspaceId", value: workspaceId),
            URLQueryItem(name: "sessionId", value: sessionId),
            URLQueryItem(name: "intentId", value: intentId),
            URLQueryItem(name: "deviceId", value: deviceId),
        ]
        if let currentBranch { queryItems.append(URLQueryItem(name: "currentBranch", value: currentBranch)) }
        if let currentHead { queryItems.append(URLQueryItem(name: "currentHead", value: currentHead)) }
        if let currentStatusDigest { queryItems.append(URLQueryItem(name: "currentStatusDigest", value: currentStatusDigest)) }
        let observationRequestId = UUID().uuidString.lowercased()
        let observationNonce = UUID().uuidString.lowercased()
        let observationIssuedAt = ISO8601DateFormatter().string(from: Date())
        if let currentBranch, let currentHead, let currentStatusDigest {
            let bytes: Data
            if let v2Context {
                // V2 is emitted only with the complete authoritative binding
                // and filesystem projection.  The context type is failable,
                // so callers cannot accidentally downgrade a partial tuple
                // into a claimed CURRENT worktree proof.
                queryItems.append(URLQueryItem(name: "proofVersion", value: "V2"))
                queryItems.append(URLQueryItem(name: "repositoryId", value: v2Context.repositoryId))
                queryItems.append(URLQueryItem(name: "goalId", value: v2Context.goalId))
                queryItems.append(URLQueryItem(name: "goalVersionId", value: v2Context.goalVersionId))
                queryItems.append(URLQueryItem(name: "goalRepoBindingId", value: v2Context.goalRepoBindingId))
                queryItems.append(URLQueryItem(name: "worktreePathDigest", value: v2Context.worktreeIdentity.pathDigest))
                queryItems.append(URLQueryItem(name: "worktreeDevice", value: v2Context.worktreeIdentity.device))
                queryItems.append(URLQueryItem(name: "worktreeInode", value: v2Context.worktreeIdentity.inode))
                queryItems.append(URLQueryItem(name: "worktreeLocationRevision", value: String(v2Context.worktreeIdentity.locationRevision)))
                bytes = ProviderContractV11.engineeringWorkStatusObservationV2Bytes(
                    organizationId: organizationId,
                    workspaceId: workspaceId,
                    sessionId: sessionId,
                    deviceId: deviceId,
                    intentId: intentId,
                    repositoryId: v2Context.repositoryId,
                    goalId: v2Context.goalId,
                    goalVersionId: v2Context.goalVersionId,
                    goalRepoBindingId: v2Context.goalRepoBindingId,
                    currentBranch: currentBranch,
                    currentHead: currentHead,
                    currentStatusDigest: currentStatusDigest,
                    worktreePathDigest: v2Context.worktreeIdentity.pathDigest,
                    worktreeDevice: v2Context.worktreeIdentity.device,
                    worktreeInode: v2Context.worktreeIdentity.inode,
                    worktreeLocationRevision: v2Context.worktreeIdentity.locationRevision,
                    requestId: observationRequestId,
                    nonce: observationNonce,
                    issuedAt: observationIssuedAt,
                )
            } else {
                // Preserve the existing V1 bytes and repository-only query
                // shape whenever no complete V2 context is available.
                bytes = ProviderContractV11.engineeringWorkStatusObservationBytes(
                    organizationId: organizationId,
                    workspaceId: workspaceId,
                    sessionId: sessionId,
                    deviceId: deviceId,
                    intentId: intentId,
                    currentBranch: currentBranch,
                    currentHead: currentHead,
                    currentStatusDigest: currentStatusDigest,
                    requestId: observationRequestId,
                    nonce: observationNonce,
                    issuedAt: observationIssuedAt,
                )
            }
            let signature: String
            if let asyncIdentity = identity as? any AsyncDeviceProofSigner {
                signature = try await asyncIdentity.signAsync(bytes)
            } else {
                signature = try identity.sign(bytes)
            }
            queryItems.append(URLQueryItem(name: "observationRequestId", value: observationRequestId))
            queryItems.append(URLQueryItem(name: "observationNonce", value: observationNonce))
            queryItems.append(URLQueryItem(name: "observationIssuedAt", value: observationIssuedAt))
            queryItems.append(URLQueryItem(name: "observationDeviceKeySignature", value: signature))
        }
        components.queryItems = queryItems
        guard let url = components.url else { throw CloudDeviceClientError.invalidResponse }
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        let (response, rawBody): (EngineeringWorkStatusCloudReadback, Data) = try await executeWithBody(request, operation: .engineeringWorkStatus)
        guard response.contractVersion == 1,
              response.authority == "CLOUD_AUTHORITATIVE",
              response.source == "CLOUD_CONTROL_PLANE",
              response.executionAuthority == false,
              response.automaticContinuation == false,
              response.identity.organizationId == organizationId,
              response.identity.workspaceId == workspaceId,
              response.identity.sessionId == sessionId,
              response.identity.deviceId == deviceId,
              response.goal.intentId == intentId,
              response.localObservationAttestation.status == (currentBranch != nil && currentHead != nil && currentStatusDigest != nil ? "ATTESTED" : "NOT_PROVEN"),
              response.localObservationAttestation.requestId == (currentBranch != nil && currentHead != nil && currentStatusDigest != nil ? observationRequestId : nil),
              (response.localObservationAttestation.issuedAt != nil) == (currentBranch != nil && currentHead != nil && currentStatusDigest != nil),
              response.contentDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
            throw CloudDeviceClientError.invalidResponse
        }
        return DesktopRawEngineeringWorkStatusCloudReadback(readback: response, rawBody: rawBody)
    }

    /// Reads bounded Workspace/Repo/Intent candidates for a newly opened
    /// session. This is an explicit, read-only discovery operation; it never
    /// creates a Goal, binds a session, or grants execution authority.
    func fetchFreshSessionWorkContext(
        accessToken: String,
        workspaceId: String?,
        repositoryId: String?,
        projectRef: String?,
    ) async throws -> FreshSessionWorkContextDiscoveryCloudReadback {
        guard var components = URLComponents(url: baseURL.appendingPathComponent("v1/fresh-session-work-context"), resolvingAgainstBaseURL: false) else {
            throw CloudDeviceClientError.invalidResponse
        }
        components.queryItems = [
            workspaceId.map { URLQueryItem(name: "workspaceId", value: $0) },
            repositoryId.map { URLQueryItem(name: "repositoryId", value: $0) },
            projectRef.map { URLQueryItem(name: "projectRef", value: $0) },
        ].compactMap { $0 }
        var request = URLRequest(url: components.url!)
        request.httpMethod = "GET"
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        let response: FreshSessionWorkContextDiscoveryCloudReadback = try await execute(request, operation: .freshSessionWorkContextDiscovery)
        let validUUID = { (value: String) in UUID(uuidString: value) != nil }
        let noControls = { (value: String) in value.rangeOfCharacter(from: .controlCharacters) == nil }
        let validIntentId = { (value: String) in value.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$", options: .regularExpression) != nil && noControls(value) }
        let validAlias = { (value: String) in value.range(of: "^[a-z0-9][a-z0-9._-]{0,63}$", options: .regularExpression) != nil }
        let validState = Set(["INTENT_DRAFT", "NEEDS_ENGINEERING_READBACK", "NEEDS_HUMAN_DECISION", "INTENT_READY"])
        guard response.kind == "planloop.fresh-session-work-context-discovery",
              response.version == 1,
              response.authority == "CLOUD_AUTHORITATIVE",
              response.source == "CLOUD_CONTROL_PLANE",
              response.executionAuthorized == false,
              response.workspaceCandidates.count <= 32,
              response.repositoryCandidates.count <= 32,
              response.candidates.count <= 32,
              response.contentDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              parseGenesisTimestamp(response.observedAt) != nil,
              response.workspaceCandidates.allSatisfy({ candidate in
                  validUUID(candidate.organizationId) && validUUID(candidate.workspaceId) &&
                  (candidate.membershipId.map(validUUID) ?? true) && candidate.status == "ACTIVE" &&
                  !candidate.role.isEmpty && candidate.role.count <= 64 && noControls(candidate.role)
              }),
              response.repositoryCandidates.allSatisfy({ candidate in
                  validUUID(candidate.organizationId) && validUUID(candidate.workspaceId) && validUUID(candidate.repositoryId) &&
                  candidate.status == "ACTIVE" && validAlias(candidate.canonicalAlias) && !candidate.displayName.isEmpty &&
                  candidate.displayName.count <= 256 && noControls(candidate.displayName)
              }),
              response.candidates.allSatisfy({ candidate in
                  validIntentId(candidate.intentId) && candidate.revision >= 1 && validState.contains(candidate.state) &&
                  candidate.goalLinked == (candidate.goalId != nil) && (candidate.goalId.map(validUUID) ?? true) &&
                  parseGenesisTimestamp(candidate.updatedAt) != nil
              }),
              Set(response.workspaceCandidates.map(\.workspaceId)).count == response.workspaceCandidates.count,
              Set(response.repositoryCandidates.map(\.repositoryId)).count == response.repositoryCandidates.count,
              Set(response.candidates.map(\.intentId)).count == response.candidates.count else {
            throw CloudDeviceClientError.invalidResponse
        }
        if let selectedWorkspaceId = response.selectedWorkspaceId,
           !response.workspaceCandidates.contains(where: { $0.workspaceId == selectedWorkspaceId }) { throw CloudDeviceClientError.invalidResponse }
        if let selectedRepositoryId = response.selectedRepositoryId,
           !response.repositoryCandidates.contains(where: { $0.repositoryId == selectedRepositoryId }) { throw CloudDeviceClientError.invalidResponse }
        if let repositoryId = response.repositoryId, response.selectedRepositoryId != repositoryId { throw CloudDeviceClientError.invalidResponse }
        if response.repositoryId != nil && response.selectedRepositoryId == nil { throw CloudDeviceClientError.invalidResponse }
        return response
    }

    func makeHeartbeatRequest(
        deviceId: String,
        organizationId: String,
        issuedAt: String,
        nonce: String,
        status: String,
        runtimeVersion: String,
    ) throws -> URLRequest {
        let bytes = ProviderContractV11.heartbeatBytes(
            organizationId: organizationId,
            deviceId: deviceId,
            issuedAt: issuedAt,
            nonce: nonce,
            status: status,
            runtimeVersion: runtimeVersion,
        )
        let body = HeartbeatBody(
            organizationId: organizationId,
            issuedAt: issuedAt,
            nonce: nonce,
            status: status,
            runtimeVersion: runtimeVersion,
            deviceKeySignature: try identity.sign(bytes),
        )
        var request = URLRequest(url: baseURL.appendingPathComponent("v1/devices/\(deviceId)/heartbeat"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(body)
        return request
    }

    func sendHeartbeat(
        deviceId: String,
        organizationId: String,
        issuedAt: String,
        nonce: String,
        status: String,
        runtimeVersion: String,
    ) async throws -> HeartbeatResponse {
        let request: URLRequest
        if let asyncIdentity = identity as? any AsyncDeviceProofSigner {
            request = try await makeHeartbeatRequestAsync(
                deviceId: deviceId,
                organizationId: organizationId,
                issuedAt: issuedAt,
                nonce: nonce,
                status: status,
                runtimeVersion: runtimeVersion,
                identity: asyncIdentity,
            )
        } else {
            request = try makeHeartbeatRequest(
                deviceId: deviceId,
                organizationId: organizationId,
                issuedAt: issuedAt,
                nonce: nonce,
                status: status,
                runtimeVersion: runtimeVersion,
            )
        }
        return try await sendHeartbeat(request: request)
    }

    func makeHeartbeatRequestAsync(
        deviceId: String,
        organizationId: String,
        issuedAt: String,
        nonce: String,
        status: String,
        runtimeVersion: String,
        identity: any AsyncDeviceProofSigner,
    ) async throws -> URLRequest {
        let bytes = ProviderContractV11.heartbeatBytes(
            organizationId: organizationId,
            deviceId: deviceId,
            issuedAt: issuedAt,
            nonce: nonce,
            status: status,
            runtimeVersion: runtimeVersion,
        )
        let body = HeartbeatBody(
            organizationId: organizationId,
            issuedAt: issuedAt,
            nonce: nonce,
            status: status,
            runtimeVersion: runtimeVersion,
            deviceKeySignature: try await identity.signAsync(bytes),
        )
        var request = URLRequest(url: baseURL.appendingPathComponent("v1/devices/\(deviceId)/heartbeat"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(body)
        return request
    }

    func makeEnrollmentChallengeRequest(
        accessToken: String,
        deviceId: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
    ) throws -> URLRequest {
        var request = bearerRequest(path: "v1/devices/enrollment-challenges", accessToken: accessToken)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let recoveryHeader {
            request.setValue(recoveryHeader, forHTTPHeaderField: "X-PlanLoop-Internal-Beta-Recovery")
        }
        request.httpBody = try JSONEncoder().encode(EnrollmentChallengeBody(
            deviceId: deviceId,
            organizationId: organizationId,
            workspaceId: workspaceId,
            membershipId: membershipId,
        ))
        return request
    }

    func makeEnrollmentRequest(
        accessToken: String,
        deviceId: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
        idempotencyKey: String,
        challengeId: String,
        nonce: String,
        issuedAt: String,
    ) throws -> URLRequest {
        let bytes = ProviderContractV11.deviceProofBytes(
            organizationId: organizationId,
            workspaceId: workspaceId,
            deviceId: deviceId,
            challengeId: challengeId,
            nonce: nonce,
            issuedAt: issuedAt,
        )
        let body = EnrollmentBody(
            deviceId: deviceId,
            organizationId: organizationId,
            workspaceId: workspaceId,
            membershipId: membershipId,
            idempotencyKey: idempotencyKey,
            challengeId: challengeId,
            nonce: nonce,
            issuedAt: issuedAt,
            publicKeyPem: try identity.publicKeyPEM(),
            deviceKeySignature: try identity.sign(bytes),
        )
        var request = URLRequest(url: baseURL.appendingPathComponent("v1/devices/enrollment"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.httpBody = try JSONEncoder().encode(body)
        return request
    }

    func makeEnrollmentRequestAsync(
        accessToken: String,
        deviceId: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
        idempotencyKey: String,
        challengeId: String,
        nonce: String,
        issuedAt: String,
        identity: any AsyncDeviceProofSigner,
    ) async throws -> URLRequest {
        let bytes = ProviderContractV11.deviceProofBytes(
            organizationId: organizationId,
            workspaceId: workspaceId,
            deviceId: deviceId,
            challengeId: challengeId,
            nonce: nonce,
            issuedAt: issuedAt,
        )
        let body = EnrollmentBody(
            deviceId: deviceId,
            organizationId: organizationId,
            workspaceId: workspaceId,
            membershipId: membershipId,
            idempotencyKey: idempotencyKey,
            challengeId: challengeId,
            nonce: nonce,
            issuedAt: issuedAt,
            publicKeyPem: try await identity.publicKeyPEMAsync(),
            deviceKeySignature: try await identity.signAsync(bytes),
        )
        var request = URLRequest(url: baseURL.appendingPathComponent("v1/devices/enrollment"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.httpBody = try JSONEncoder().encode(body)
        return request
    }

    func sendHeartbeat(request: URLRequest) async throws -> HeartbeatResponse {
        let (data, response) = try await session.data(for: request)
        try validate(response, data: data)
        return try JSONDecoder().decode(HeartbeatResponse.self, from: data)
    }

    func enroll(request: URLRequest) async throws -> EnrollmentResponse {
        let (data, response) = try await session.data(for: request)
        try validate(response, data: data)
        return try JSONDecoder().decode(EnrollmentResponse.self, from: data)
    }

    private func validate(
        _ response: URLResponse,
        data: Data = Data(),
        redactingCredential: String? = nil,
    ) throws {
        guard let http = response as? HTTPURLResponse else { throw CloudDeviceClientError.invalidResponse }
        guard (200..<300).contains(http.statusCode) else {
            throw CloudDeviceClientError.rejectedWithCode(
                http.statusCode,
                cloudErrorCode(from: data, redactingCredential: redactingCredential),
            )
        }
    }

    private func execute<Response: Decodable>(
        _ request: URLRequest,
        operation: CloudRequestOperation? = nil,
        tracePrefix: String? = nil,
        requestID: String? = nil,
        startedAt: UInt64? = nil,
        redactingCredential: String? = nil,
    ) async throws -> Response {
        let (decoded, _): (Response, Data) = try await executeWithBody(
            request,
            operation: operation,
            tracePrefix: tracePrefix,
            requestID: requestID,
            startedAt: startedAt,
            redactingCredential: redactingCredential,
        )
        return decoded
    }

    /// Returns the exact response bytes alongside the strict DTO when a
    /// downstream owner callback must preserve Cloud's contentDigest input.
    /// Ordinary callers continue to use `execute` and never retain raw bodies.
    private func executeWithBody<Response: Decodable>(
        _ request: URLRequest,
        operation: CloudRequestOperation? = nil,
        tracePrefix: String? = nil,
        requestID: String? = nil,
        startedAt: UInt64? = nil,
        redactingCredential: String? = nil,
    ) async throws -> (Response, Data) {
        if let tracePrefix {
            trace(
                "\(tracePrefix).request.started",
                detail: traceDetail(requestLocation(request), requestID: requestID, startedAt: startedAt),
            )
        }
        do {
            let (data, response) = try await session.data(for: request)
            let status = (response as? HTTPURLResponse)?.statusCode ?? -1
            if let tracePrefix {
                trace(
                    "\(tracePrefix).response.received",
                    detail: traceDetail("status=\(status)", requestID: requestID, startedAt: startedAt),
                )
            }
            if tracePrefix == "providerDiscovery",
               let httpResponse = response as? HTTPURLResponse,
               !(200..<300).contains(httpResponse.statusCode) {
                trace(
                    "providerDiscovery.response.status.rejected",
                    detail: traceDetail("status=\(httpResponse.statusCode)", requestID: requestID, startedAt: startedAt),
                )
            }
            if let operation, let httpResponse = response as? HTTPURLResponse, !(200..<300).contains(httpResponse.statusCode) {
                let route = operation.routeTemplate
                let method = request.httpMethod ?? "GET"
                let errorCode = cloudErrorCode(from: data, redactingCredential: redactingCredential)
                let rejectionDetail: String
                if operation == .materialAuthorizationRead || operation == .materialAuthorizationConsume {
                    rejectionDetail = "method=\(method) route=\(route) status=\(httpResponse.statusCode) error=\(errorCode)"
                } else {
                    rejectionDetail = "operation=\(operation.name) method=\(method) route=\(route) status=\(httpResponse.statusCode) error=\(errorCode)"
                }
                trace(
                    "cloud.request.rejected",
                    detail: rejectionDetail,
                )
            }
            if tracePrefix == "providerDiscovery",
               let httpResponse = response as? HTTPURLResponse,
               (200..<300).contains(httpResponse.statusCode) {
                trace(
                    "providerDiscovery.response.status.accepted",
                    detail: traceDetail("status=\(httpResponse.statusCode)", requestID: requestID, startedAt: startedAt),
                )
            }
            guard response.url?.scheme?.lowercased() == request.url?.scheme?.lowercased(),
                  response.url?.host?.lowercased() == request.url?.host?.lowercased(),
                  response.url?.port == request.url?.port,
                  response.url?.path == request.url?.path else {
                throw CloudDeviceClientError.invalidResponse
            }
            try validate(response, data: data, redactingCredential: redactingCredential)
            do {
                let decoded = try JSONDecoder().decode(Response.self, from: data)
                if tracePrefix == "providerDiscovery" {
                    trace(
                        "providerDiscovery.response.body.decoded",
                        detail: traceDetail("bytes=\(data.count)", requestID: requestID, startedAt: startedAt),
                    )
                }
                return (decoded, data)
            } catch {
                if let tracePrefix {
                    trace(
                        "\(tracePrefix == "providerDiscovery" ? "providerDiscovery.response.decode.failed" : "\(tracePrefix).decode.failed")",
                        detail: traceDetail(
                            "errorType=\(String(reflecting: type(of: error)))",
                            requestID: requestID,
                            startedAt: startedAt,
                        ),
                    )
                }
                throw CloudDeviceClientError.invalidResponse
            }
        } catch {
            if let tracePrefix, !(error is CloudDeviceClientError) {
                trace(
                    "\(tracePrefix).request.failed",
                    detail: traceDetail(
                        "errorType=\(String(reflecting: type(of: error)))",
                        requestID: requestID,
                        startedAt: startedAt,
                    ),
                )
            }
            throw error
        }
    }

    private func trace(_ stage: String, detail: String) {
        let event = CloudDeviceClientTraceEvent(stage: stage, detail: detail)
        traceHandler?(event)
        logger.info("stage=\(stage, privacy: .public) detail=\(detail, privacy: .public)")
    }

    private func validateInitialProviderGoalAdoptionResponse(
        _ response: ProviderGoalAdoptionResponse,
        input: InitialProviderGoalAdoptionInput,
        now: Date = Date(),
    ) -> Bool {
        let attestation = response.attestation.attestation
        guard response.classification == "PROVIDER_GOAL_GENERIC_ADOPTED",
              response.goalVersion > 0,
              response.goalId == input.goalId,
              response.goalVersionId == input.goalVersionId,
              response.goalVersion == input.goalVersion,
              response.predecessorGoalRepoBindingId == input.goalRepoBindingId,
              response.goalRepoBindingId != input.goalRepoBindingId,
              response.sessionId == input.sessionId,
              response.providerGoalId == input.providerGoalId,
              response.providerThreadId == input.providerThreadId,
              response.authorityRevision == input.expectedAuthorityRevision + 1,
              response.attestation.classification == "VALID",
              response.attestation.continueSameGoal,
              response.goalId == attestation.goalId,
              response.goalVersionId == attestation.goalVersionId,
              response.goalVersion == attestation.goalVersion,
              response.goalRepoBindingId == attestation.goalRepoBindingId,
              response.providerThreadBindingId == attestation.providerThreadBindingId,
              response.sessionId == attestation.sessionId,
              response.providerGoalId == attestation.providerGoalId,
              response.providerThreadId == attestation.providerThreadId,
              attestation.organizationId == input.organizationId,
              attestation.workspaceId == input.workspaceId,
              attestation.sessionId == input.sessionId,
              attestation.deviceId == input.deviceId,
              attestation.membershipId == input.membershipId,
              attestation.repositoryId == input.repositoryId,
              attestation.providerGoalId == input.providerGoalId,
              attestation.providerThreadId == input.providerThreadId,
              attestation.objective == input.providerObjective,
              attestation.goalContractDigest == input.goalContractDigest,
              attestation.observedState == "ACTIVE",
              attestation.providerEvidenceDigest == input.providerEvidenceDigest,
              attestation.canonicalRemoteIdentity == input.canonicalRemoteIdentity,
              attestation.branch == input.branch,
              attestation.inheritedHead == input.inheritedHead,
              attestation.inheritedStatusDigest == input.inheritedStatusDigest,
              attestation.authorityRevision == response.authorityRevision,
              attestation.provenanceKind == "DEVICE_ATTESTED_PROVIDER_OBSERVATION",
              attestation.proofRequestId == input.attestationRequestId,
              let observedAt = parseISO8601(attestation.observedAt),
              let expiresAt = parseISO8601(attestation.expiresAt),
              let inputObservedAt = parseISO8601(input.providerObservedAt),
              observedAt <= now,
              abs(observedAt.timeIntervalSince(inputObservedAt)) < 0.001,
              expiresAt > now,
              abs(expiresAt.timeIntervalSince(observedAt) - 600) < 0.001 else {
            return false
        }
        let uuidFields = [
            response.goalId, response.goalVersionId, response.predecessorGoalRepoBindingId,
            response.goalRepoBindingId,
            response.providerThreadBindingId, attestation.organizationId,
            attestation.workspaceId, attestation.attestationId, attestation.goalId,
            attestation.goalRepoBindingId,
            attestation.providerThreadBindingId, attestation.sessionId,
            attestation.deviceId, attestation.membershipId, attestation.repositoryId,
            attestation.goalVersionId, attestation.deviceRepositoryLocationId,
            attestation.proofRequestId, attestation.attestedByUserId,
        ]
        guard uuidFields.allSatisfy({ UUID(uuidString: $0) != nil }) else { return false }
        let digestFields = [
            attestation.goalContractDigest, attestation.providerEvidenceDigest,
            attestation.inheritedStatusDigest, attestation.deviceRepositoryPathDigest,
            attestation.deviceProofDigest,
        ]
        guard digestFields.allSatisfy({ $0.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil }) else { return false }
        return true
    }

    private func parseISO8601(_ value: String) -> Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = formatter.date(from: value) { return date }
        formatter.formatOptions = [.withInternetDateTime]
        return formatter.date(from: value)
    }

    private func isBoundedOpaqueValue(_ value: String, maximumUTF8Length: Int) -> Bool {
        guard !value.isEmpty, value.utf8.count <= maximumUTF8Length else { return false }
        return value.unicodeScalars.allSatisfy { scalar in
            !CharacterSet.whitespacesAndNewlines.contains(scalar) &&
                !CharacterSet.controlCharacters.contains(scalar)
        }
    }

    private func providerGoalBindingAttestationCanonicalBytes(
        _ request: ProviderGoalBindingAttestationRequestBody,
    ) -> Data {
        var fields: [(String, String)] = [
            ("attestation_request_version", String(request.attestationRequestVersion)),
            ("workspace_id", request.workspaceId),
            ("session_id", request.sessionId),
            ("device_id", request.deviceId),
            ("request_id", request.requestId),
            ("issued_at", request.issuedAt),
            ("nonce", request.nonce),
            ("http_method", request.httpMethod),
            ("request_path", request.requestPath),
        ]
        if let readback = request.providerReadback {
            fields.append(contentsOf: [
                ("provider_goal_id", readback.providerGoalId),
                ("provider_thread_id", readback.providerThreadId),
                ("objective", readback.objective),
                ("observed_state", readback.observedState),
                ("observed_at", readback.observedAt),
                ("provider_evidence_digest", readback.providerEvidenceDigest),
            ])
        } else {
            fields.append(("provider_readback", "null"))
        }
        return ProviderContractV11.canonicalBytes(domain: "PROVIDER_GOAL_BINDING_ATTESTATION_REQUEST", fields: fields)
    }

    private func validatedProvider(_ wire: OAuthProviderWireMetadata) -> OAuthProviderMetadata? {
        let providerBindingId = wire.providerBindingId.trimmingCharacters(in: .whitespacesAndNewlines)
        let authorizationIssuer = wire.authorizationIssuer.trimmingCharacters(in: .whitespacesAndNewlines)
        let canonicalAudience = wire.canonicalAudience.trimmingCharacters(in: .whitespacesAndNewlines)
        let clientId = wire.clientId.trimmingCharacters(in: .whitespacesAndNewlines)
        let scopes = wire.scopes.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }

        guard !providerBindingId.isEmpty,
              !authorizationIssuer.isEmpty,
              !canonicalAudience.isEmpty,
              !clientId.isEmpty,
              !scopes.isEmpty,
              scopes.allSatisfy({ !$0.isEmpty }),
              wire.pkceMethod == "S256",
              let authorizationEndpoint = validatedHTTPSURL(wire.authorizationEndpoint),
              let tokenEndpoint = validatedHTTPSURL(wire.tokenEndpoint),
              validCallbackURI(wire.redirectUri) else {
            return nil
        }

        return OAuthProviderMetadata(
            providerBindingId: providerBindingId,
            authorizationIssuer: authorizationIssuer,
            canonicalAudience: canonicalAudience,
            authorizationEndpoint: authorizationEndpoint,
            tokenEndpoint: tokenEndpoint,
            clientId: clientId,
            scopes: scopes,
            pkceMethod: wire.pkceMethod,
            redirectUri: wire.redirectUri,
        )
    }

    private func validatedHTTPSURL(_ value: String) -> URL? {
        guard let url = URL(string: value.trimmingCharacters(in: .whitespacesAndNewlines)),
              url.scheme?.lowercased() == "https",
              url.host != nil,
              url.user == nil,
              url.password == nil else {
            return nil
        }
        return url
    }

    private func validCallbackURI(_ value: String) -> Bool {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              !trimmed.contains(where: { $0.isWhitespace }),
              let url = URL(string: trimmed),
              let scheme = url.scheme,
              !scheme.isEmpty else {
            return false
        }
        return true
    }

    private func cloudErrorCode(from data: Data, redactingCredential: String? = nil) -> String {
        guard let response = try? JSONDecoder().decode(CloudErrorResponse.self, from: data),
              response.error.range(of: "^[A-Z0-9_]+$", options: .regularExpression) != nil else {
            return "UNPARSEABLE"
        }
        if let redactingCredential {
            guard response.error.utf8.count <= 64 else { return "CLOUD_REJECTED" }
            if !redactingCredential.isEmpty,
               response.error.localizedCaseInsensitiveContains(redactingCredential) {
                return "CLOUD_REJECTED"
            }
        }
        return response.error
    }

    private func requestLocation(_ request: URLRequest) -> String {
        let method = request.httpMethod ?? "GET"
        let host = request.url?.host ?? "-"
        let path = request.url?.path.isEmpty == false ? request.url?.path ?? "/" : "/"
        return "\(method) \(host)\(path)"
    }

    private func traceDetail(_ detail: String, requestID: String? = nil, startedAt: UInt64? = nil) -> String {
        guard let requestID, let startedAt else { return detail }
        let elapsedMilliseconds = (DispatchTime.now().uptimeNanoseconds - startedAt) / 1_000_000
        return "\(detail) requestId=\(requestID) elapsedMs=\(elapsedMilliseconds)"
    }

    private func bearerRequest(path: String, accessToken: String) -> URLRequest {
        var request = URLRequest(url: baseURL.appendingPathComponent(path))
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        return request
    }

    private static func readInternalBetaRecoveryHeader() -> String? {
        guard let data = try? Data(contentsOf: URL(fileURLWithPath: internalBetaRecoveryHeaderPath)),
              let value = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !value.isEmpty else {
            return nil
        }
        return value
    }
}

private struct ProviderDiscoveryBody: Encodable { let organizationSlug: String }

private struct EnrollmentChallengeBody: Encodable {
    let deviceId: String
    let organizationId: String
    let workspaceId: String
    let membershipId: String
}

private struct EnrollmentBody: Encodable {
    let deviceId: String
    let organizationId: String
    let workspaceId: String
    let membershipId: String
    let idempotencyKey: String
    let challengeId: String
    let nonce: String
    let issuedAt: String
    let publicKeyPem: String
    let deviceKeySignature: String
}

private struct DesktopLeaseBody: Encodable {
    let organizationId: String
    let workspaceId: String
    let membershipId: String
}

private struct RepositoryDeclarationBody: Encodable {
    let organizationId: String
    let workspaceId: String
    let membershipId: String
    let deviceId: String
    let logicalKey: String
    let displayName: String
    let canonicalAlias: String
    let synonyms: [String]
    let normalizedRemoteIdentity: String
    let defaultBranch: String
    let canonicalRepoPathHash: String
    let repositoryId: String?
    let expectedRegistryRevision: Int?
    let expectedLocationRevision: Int?
}

struct RepositoryBindingBody: Encodable {
    let organizationId: String
    let workspaceId: String
    let membershipId: String
    let deviceId: String
    let sessionId: String
    let repositoryId: String
    let expectedLocationRevision: Int
    let expectedRegistryRevision: Int
    let expectedAuthorityRevision: Int
}

private struct DesktopLeaseReleaseResponse: Decodable {
    let deviceId: String
    let released: Bool
}

private struct ControlSessionBody: Encodable {
    let deviceId: String
    let workspaceId: String
    let projectRef: String
}

private struct ReadonlyCapabilityIssueResponse: Decodable {
    let capabilityId: String
    let token: String
    let scope: [String]
    let expiresAt: String
}

private struct CloudMaterialAuthorizationGrantDTO: Decodable {
    let contractVersion: Int
    let organizationId: String
    let approvalRef: String
    let goalId: String
    let operation: String
    let scopeDigest: String
    let targetDigest: String?
    let planDigest: String?
    let authorityRevision: Int
    let status: String
    let approvedAt: String
    let expiresAt: String?
    let replayPolicy: String
    let replayCount: Int
    let lastReplayedAt: String?
    let consumedAt: String?
    let consumedBy: String?
    let consumptionRef: String?
    let revokedAt: String?
    let revokedBy: String?
    let revocationReason: String?

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case contractVersion
        case organizationId
        case approvalRef
        case goalId
        case operation
        case scopeDigest
        case targetDigest
        case planDigest
        case authorityRevision
        case status
        case approvedAt
        case expiresAt
        case replayPolicy
        case replayCount
        case lastReplayedAt
        case consumedAt
        case consumedBy
        case consumptionRef
        case revokedAt
        case revokedBy
        case revocationReason
    }

    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let container = try decoder.container(keyedBy: CodingKeys.self)
        guard CodingKeys.allCases.allSatisfy(container.contains) else {
            throw DecodingError.dataCorrupted(.init(
                codingPath: decoder.codingPath,
                debugDescription: "Cloud material authorization grant is missing a contract field",
            ))
        }
        contractVersion = try container.decode(Int.self, forKey: .contractVersion)
        organizationId = try container.decode(String.self, forKey: .organizationId)
        approvalRef = try container.decode(String.self, forKey: .approvalRef)
        goalId = try container.decode(String.self, forKey: .goalId)
        operation = try container.decode(String.self, forKey: .operation)
        scopeDigest = try container.decode(String.self, forKey: .scopeDigest)
        targetDigest = try container.decodeIfPresent(String.self, forKey: .targetDigest)
        planDigest = try container.decodeIfPresent(String.self, forKey: .planDigest)
        authorityRevision = try container.decode(Int.self, forKey: .authorityRevision)
        status = try container.decode(String.self, forKey: .status)
        approvedAt = try container.decode(String.self, forKey: .approvedAt)
        expiresAt = try container.decodeIfPresent(String.self, forKey: .expiresAt)
        replayPolicy = try container.decode(String.self, forKey: .replayPolicy)
        replayCount = try container.decode(Int.self, forKey: .replayCount)
        lastReplayedAt = try container.decodeIfPresent(String.self, forKey: .lastReplayedAt)
        consumedAt = try container.decodeIfPresent(String.self, forKey: .consumedAt)
        consumedBy = try container.decodeIfPresent(String.self, forKey: .consumedBy)
        consumptionRef = try container.decodeIfPresent(String.self, forKey: .consumptionRef)
        revokedAt = try container.decodeIfPresent(String.self, forKey: .revokedAt)
        revokedBy = try container.decodeIfPresent(String.self, forKey: .revokedBy)
        revocationReason = try container.decodeIfPresent(String.self, forKey: .revocationReason)
    }
}

private struct CloudMaterialAuthorizationConsumeBody: Encodable {
    let workspaceId: String
    let sessionId: String
    let deviceId: String
    let goalId: String
    let operation: String
    let scopeDigest: String
    let targetDigest: String?
    let planDigest: String?
    let authorityRevision: Int
    let consumedBy: String
    let consumptionRef: String

    private enum CodingKeys: String, CodingKey {
        case workspaceId
        case sessionId
        case deviceId
        case goalId
        case operation
        case scopeDigest
        case targetDigest
        case planDigest
        case authorityRevision
        case consumedBy
        case consumptionRef
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(workspaceId, forKey: .workspaceId)
        try container.encode(sessionId, forKey: .sessionId)
        try container.encode(deviceId, forKey: .deviceId)
        try container.encode(goalId, forKey: .goalId)
        try container.encode(operation, forKey: .operation)
        try container.encode(scopeDigest, forKey: .scopeDigest)
        if let targetDigest {
            try container.encode(targetDigest, forKey: .targetDigest)
        } else {
            try container.encodeNil(forKey: .targetDigest)
        }
        if let planDigest {
            try container.encode(planDigest, forKey: .planDigest)
        } else {
            try container.encodeNil(forKey: .planDigest)
        }
        try container.encode(authorityRevision, forKey: .authorityRevision)
        try container.encode(consumedBy, forKey: .consumedBy)
        try container.encode(consumptionRef, forKey: .consumptionRef)
    }
}

private struct EndpointRegistrationBody: Encodable {
    let endpointIdentity: String
}

private struct ControlSessionCloseResponse: Decodable {
    let sessionId: String
    let status: String
}

private struct HeartbeatBody: Encodable {
    let organizationId: String
    let issuedAt: String
    let nonce: String
    let status: String
    let runtimeVersion: String
    let deviceKeySignature: String
}

private struct ProviderGoalReadbackBody: Encodable {
    let providerGoalId: String
    let providerThreadId: String
    let objective: String
    let observedState: String
    let observedAt: String
    let providerEvidenceDigest: String
}

private struct ProviderGoalBindingAttestationRequestBody: Encodable {
    let attestationRequestVersion: Int
    let workspaceId: String
    let sessionId: String
    let deviceId: String
    let requestId: String
    let issuedAt: String
    let nonce: String
    let httpMethod: String
    let requestPath: String
    let providerReadback: ProviderGoalReadbackBody?
    let deviceKeySignature: String?
}

private struct GenericProviderGoalAdoptionBody: Encodable {
    let organizationId: String
    let workspaceId: String
    let goalId: String
    let goalVersionId: String
    let goalVersion: Int
    let goalRepoBindingId: String
    let providerGoalId: String
    let providerThreadId: String
    let sessionId: String
    let deviceId: String
    let membershipId: String
    let repositoryId: String
    let expectedAuthorityRevision: Int
    let canonicalRemoteIdentity: String
    let branch: String
    let inheritedHead: String
    let inheritedStatusDigest: String
    let goalContractDigest: String
    let providerAttestationRequest: ProviderGoalBindingAttestationRequestBody
}
