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

    var revocationEndpoint: URL? {
        guard clientId == "planloop-desktop" else { return nil }
        return URL(string: "/v1/auth/human/revoke", relativeTo: authorizationEndpoint)?.absoluteURL
    }
}

struct ExecutionAdmissionObservationV1WorktreeIdentity: Codable, Equatable, Sendable {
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
    var unstartedRecovery: DesktopUnstartedWriterRecoveryProof? = nil
}

struct ExecutionAdmissionObservationV1Request: Encodable, Equatable, Sendable {
    let requestVersion: Int
    let purpose: String
    let facts: ExecutionAdmissionObservationV1Facts
    let signature: String
}

struct GoalGitCustodyObservationV1Observation: Codable, Equatable, Sendable {
    let branchRef: String?
    let worktreeStatusDigest: String?
    let worktreeState: String
    let indexState: String
    let currentHead: String?
    let canonicalHead: String?
    let remoteHead: String?
    let committedSha: String?
    let commitTree: String?
    let expectedParent: String?
    let canonicalAncestors: [String]
    let remoteAncestors: [String]
    let uniqueCommits: [String]
    let changedPaths: [String]
    let changedPathsDigest: String
    let currentCandidateBytesDigest: String
    let escrowBytesDigest: String
    let escrowStorageClass: String
    let escrowManifestDigest: String?
    let remoteObservedAt: String?
    let integrationContainment: String
    let remoteContainment: String
    let retirementObservedAt: String?
    let retirementReferenceDigest: String?

    private enum CodingKeys: String, CodingKey {
        case branchRef, worktreeStatusDigest, worktreeState, indexState, currentHead, canonicalHead, remoteHead,
             committedSha, commitTree, expectedParent, canonicalAncestors, remoteAncestors, uniqueCommits,
             changedPaths, changedPathsDigest, currentCandidateBytesDigest, escrowBytesDigest, escrowStorageClass,
             escrowManifestDigest, remoteObservedAt, integrationContainment, remoteContainment,
             retirementObservedAt, retirementReferenceDigest
    }

    func encode(to encoder: Encoder) throws {
        var value = encoder.container(keyedBy: CodingKeys.self)
        try value.encodeOptional(branchRef, forKey: .branchRef)
        try value.encodeOptional(worktreeStatusDigest, forKey: .worktreeStatusDigest)
        try value.encode(worktreeState, forKey: .worktreeState)
        try value.encode(indexState, forKey: .indexState)
        try value.encodeOptional(currentHead, forKey: .currentHead)
        try value.encodeOptional(canonicalHead, forKey: .canonicalHead)
        try value.encodeOptional(remoteHead, forKey: .remoteHead)
        try value.encodeOptional(committedSha, forKey: .committedSha)
        try value.encodeOptional(commitTree, forKey: .commitTree)
        try value.encodeOptional(expectedParent, forKey: .expectedParent)
        try value.encode(canonicalAncestors, forKey: .canonicalAncestors)
        try value.encode(remoteAncestors, forKey: .remoteAncestors)
        try value.encode(uniqueCommits, forKey: .uniqueCommits)
        try value.encode(changedPaths, forKey: .changedPaths)
        try value.encode(changedPathsDigest, forKey: .changedPathsDigest)
        try value.encode(currentCandidateBytesDigest, forKey: .currentCandidateBytesDigest)
        try value.encode(escrowBytesDigest, forKey: .escrowBytesDigest)
        try value.encode(escrowStorageClass, forKey: .escrowStorageClass)
        try value.encodeOptional(escrowManifestDigest, forKey: .escrowManifestDigest)
        try value.encodeOptional(remoteObservedAt, forKey: .remoteObservedAt)
        try value.encode(integrationContainment, forKey: .integrationContainment)
        try value.encode(remoteContainment, forKey: .remoteContainment)
        try value.encodeOptional(retirementObservedAt, forKey: .retirementObservedAt)
        try value.encodeOptional(retirementReferenceDigest, forKey: .retirementReferenceDigest)
    }
}

private extension KeyedEncodingContainer {
    mutating func encodeOptional<T: Encodable>(_ value: T?, forKey key: Key) throws {
        if let value { try encode(value, forKey: key) }
        else { try encodeNil(forKey: key) }
    }
}

struct GoalGitCustodyObservationV1Facts: Codable, Equatable, Sendable {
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
    let engineeringExecutionJobId: String
    let executionRunId: String
    let writerLeaseId: String
    let terminalProofDigest: String
    let custodyRevision: Int
    let baselineCommit: String
    let expectedCommitTreeOid: String
    let escrowDigest: String
    let diffSha256: String
    let changedPathsDigest: String
    let observation: GoalGitCustodyObservationV1Observation
}

struct GoalGitCustodyObservationV1Request: Codable, Equatable, Sendable {
    let requestVersion: Int
    let purpose: String
    let facts: GoalGitCustodyObservationV1Facts
    let signature: String

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case requestVersion, purpose, facts, signature
    }

    init(requestVersion: Int, purpose: String, facts: GoalGitCustodyObservationV1Facts, signature: String) {
        self.requestVersion = requestVersion
        self.purpose = purpose
        self.facts = facts
        self.signature = signature
    }

    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        requestVersion = try value.decode(Int.self, forKey: .requestVersion)
        purpose = try value.decode(String.self, forKey: .purpose)
        facts = try value.decode(GoalGitCustodyObservationV1Facts.self, forKey: .facts)
        signature = try value.decode(String.self, forKey: .signature)
    }
}

struct WriterLeaseNoChangeObservationRequestV1: Codable, Equatable, Sendable {
    let requestVersion: Int
    let purpose: String
    let facts: WriterLeaseNoChangeObservationFactsV1
    let signature: String
}

private indirect enum NoChangeHTTPJSONValue: Decodable {
    case object([String: NoChangeHTTPJSONValue])
    case array([NoChangeHTTPJSONValue])
    case string(String)
    case number(Double)
    case bool(Bool)
    case null

    init(from decoder: Decoder) throws {
        if let container = try? decoder.container(keyedBy: DynamicCodingKey.self) {
            var object: [String: NoChangeHTTPJSONValue] = [:]
            for key in container.allKeys { object[key.stringValue] = try container.decode(NoChangeHTTPJSONValue.self, forKey: key) }
            self = .object(object)
        } else if var container = try? decoder.unkeyedContainer() {
            var values: [NoChangeHTTPJSONValue] = []
            while !container.isAtEnd { values.append(try container.decode(NoChangeHTTPJSONValue.self)) }
            self = .array(values)
        } else {
            let container = try decoder.singleValueContainer()
            if container.decodeNil() { self = .null }
            else if let value = try? container.decode(Bool.self) { self = .bool(value) }
            else if let value = try? container.decode(Double.self) { self = .number(value) }
            else { self = .string(try container.decode(String.self)) }
        }
    }

    private struct DynamicCodingKey: CodingKey {
        let stringValue: String
        let intValue: Int?
        init?(stringValue: String) { self.stringValue = stringValue; self.intValue = nil }
        init?(intValue: Int) { self.stringValue = String(intValue); self.intValue = intValue }
    }
}

private struct WriterLeaseNoChangeClosureHTTPResponseV1: Decodable {
    let closure: DesktopWriterLeaseCustodyReadback
    let custody: NoChangeHTTPJSONValue
}

/// Keeps the exact device-signed bytes available for a safe retry after an
/// ambiguous response. No human bearer or credential is included.
struct PreparedGoalGitCustodyObservationRequest: Codable, Equatable, Sendable {
    let goalId: String
    let requestId: String
    let encodedBody: Data
    let externalDurableAdmissionDigest: String

    fileprivate init(goalId: String, requestId: String, encodedBody: Data, externalDurableAdmissionDigest: String) {
        self.goalId = goalId
        self.requestId = requestId
        self.encodedBody = encodedBody
        self.externalDurableAdmissionDigest = externalDurableAdmissionDigest
    }

    func matches(
        facts: GoalGitCustodyObservationV1Facts,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        externalDurableAdmission: CloudVerifiedExternalDurableEscrowAdmissionV1,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) -> Bool {
        guard goalId.caseInsensitiveCompare(facts.goalId) == .orderedSame,
              requestId == facts.requestId,
              encodedBody.count <= 512_000,
              externalDurableAdmissionDigest == externalDurableAdmission.durabilityProvenanceDigest,
              externalDurableAdmission.authorizes(
                facts: facts,
                acceptedAuthority: acceptedAuthority,
                terminalContext: terminalContext,
              ),
              let request = try? JSONDecoder().decode(GoalGitCustodyObservationV1Request.self, from: encodedBody),
              request.requestVersion == 1,
              request.purpose == "GOAL_GIT_CUSTODY_OBSERVATION",
              request.facts == facts,
              request.signature.range(of: "^[A-Za-z0-9_-]{86}$", options: .regularExpression) != nil,
              let encodedExpectedBody = try? JSONEncoder().encode(request),
              let canonicalRetainedBody = Self.canonicalJSONBody(encodedBody),
              let canonicalExpectedBody = Self.canonicalJSONBody(encodedExpectedBody) else {
            return false
        }
        // JSON object key order is unspecified, so a byte-for-byte re-encode
        // can differ even when the retained signed facts are identical. Compare
        // normalized JSON values to reject unknown or altered fields, while
        // retaining and resubmitting the original body bytes on every retry.
        return canonicalRetainedBody == canonicalExpectedBody
    }

    private static func canonicalJSONBody(_ body: Data) -> Data? {
        guard let object = try? JSONSerialization.jsonObject(with: body),
              let canonical = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]) else {
            return nil
        }
        return canonical
    }
}

/// An opaque Cloud transport result. Only this file may create the wrapper
/// after decoding and validating an authenticated Cloud readback; local
/// evidence alone cannot construct Cloud authority.
struct CloudVerifiedExternalDurableEscrowAdmissionV1: Sendable {
    fileprivate let projection: ExternalDurableEscrowAdmissionV1Readback

    fileprivate var durabilityProvenanceDigest: String { projection.durabilityProvenanceDigest }

    fileprivate init(projection: ExternalDurableEscrowAdmissionV1Readback) {
        self.projection = projection
    }

    func matches(
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) -> Bool {
        projection.matches(acceptedAuthority: acceptedAuthority, terminalContext: terminalContext)
    }

    func hasSameAuthenticatedReadback(as other: CloudVerifiedExternalDurableEscrowAdmissionV1) -> Bool {
        projection == other.projection
    }

    func authorizes(
        facts: GoalGitCustodyObservationV1Facts,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) -> Bool {
        ExternalDurableEscrowAdmissionV1.authorizes(
            projection,
            facts: facts,
            acceptedAuthority: acceptedAuthority,
            terminalContext: terminalContext,
        )
    }
}

struct GoalGitCustodyObservationCloudReadback: Codable, Equatable, Sendable {
    let custodyId: String
    let revisionId: String
    let revision: Int
    let state: String
    let decisionDigest: String

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case custodyId, revisionId, revision, state, decisionDigest
    }

    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        custodyId = try value.decode(String.self, forKey: .custodyId)
        revisionId = try value.decode(String.self, forKey: .revisionId)
        revision = try value.decode(Int.self, forKey: .revision)
        state = try value.decode(String.self, forKey: .state)
        decisionDigest = try value.decode(String.self, forKey: .decisionDigest)
    }
}

struct GoalGitCustodyObservationBindingWriterLeaseV1: Codable, Equatable, Sendable {
    let leaseId: String
    let epoch: Int
    let fencingToken: Int
}

struct GoalGitCustodyObservationBindingCustodyV1: Codable, Equatable, Sendable {
    let custodyId: String
    let revisionId: String
    let revision: Int
}

struct GoalGitCustodyObservationBindingIntegrityV1: Codable, Equatable, Sendable {
    let requestDigest: String
    let evaluationDigest: String
    let decisionDigest: String
    let auditEventId: String
    let writerLeaseAuditEventId: String?
}

/// Authenticated Cloud readback of the complete persisted device-signed
/// observation plus the exact custody/revision ledger references. The digest
/// is an integrity checksum over this projection, not a Cloud signature.
struct GoalGitCustodyObservationBindingV1: Codable, Equatable, Sendable {
    let schemaVersion: Int
    let purpose: String
    let signedObservation: GoalGitCustodyObservationV1Request
    let writerLease: GoalGitCustodyObservationBindingWriterLeaseV1
    let custody: GoalGitCustodyObservationBindingCustodyV1
    let integrity: GoalGitCustodyObservationBindingIntegrityV1
    let bindingDigest: String

    func hasValidBindingDigest() -> Bool {
        guard schemaVersion == 1,
              purpose == "GOAL_GIT_CUSTODY_OBSERVATION_BINDING",
              integrity.requestDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              integrity.evaluationDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              integrity.decisionDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              UUID(uuidString: integrity.auditEventId) != nil,
              integrity.writerLeaseAuditEventId.map({ UUID(uuidString: $0) != nil }) ?? true,
              UUID(uuidString: custody.custodyId) != nil,
              UUID(uuidString: custody.revisionId) != nil,
              custody.revision > 0,
              writerLease.epoch > 0,
              writerLease.fencingToken > 0,
              writerLease.leaseId.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$", options: .regularExpression) != nil,
              signedObservation.requestVersion == 1,
              signedObservation.purpose == "GOAL_GIT_CUSTODY_OBSERVATION",
              signedObservation.signature.range(of: "^[A-Za-z0-9_-]{86}$", options: .regularExpression) != nil else {
            return false
        }
        return Self.computedBindingDigest(
            schemaVersion: schemaVersion,
            purpose: purpose,
            signedObservation: signedObservation,
            writerLease: writerLease,
            custody: custody,
            integrity: integrity,
        ) == bindingDigest
    }

    static func computedBindingDigest(
        schemaVersion: Int,
        purpose: String,
        signedObservation: GoalGitCustodyObservationV1Request,
        writerLease: GoalGitCustodyObservationBindingWriterLeaseV1,
        custody: GoalGitCustodyObservationBindingCustodyV1,
        integrity: GoalGitCustodyObservationBindingIntegrityV1,
    ) -> String? {
        guard let signedBytes = try? JSONEncoder().encode(signedObservation),
              let signedObject = try? JSONSerialization.jsonObject(with: signedBytes) else { return nil }
        let object: [String: Any] = [
            "domain": "PLANLOOP_GOAL_GIT_CUSTODY_OBSERVATION_BINDING_V1",
            "schemaVersion": schemaVersion,
            "purpose": purpose,
            "signedObservation": signedObject,
            "writerLease": [
                "leaseId": writerLease.leaseId,
                "epoch": writerLease.epoch,
                "fencingToken": writerLease.fencingToken,
            ],
            "custody": [
                "custodyId": custody.custodyId,
                "revisionId": custody.revisionId,
                "revision": custody.revision,
            ],
            "integrity": [
                "requestDigest": integrity.requestDigest,
                "evaluationDigest": integrity.evaluationDigest,
                "decisionDigest": integrity.decisionDigest,
                "auditEventId": integrity.auditEventId,
                "writerLeaseAuditEventId": integrity.writerLeaseAuditEventId as Any? ?? NSNull(),
            ],
        ]
        guard let bytes = try? JSONSerialization.data(
            withJSONObject: object,
            options: [.sortedKeys, .withoutEscapingSlashes],
        ) else { return nil }
        return SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    }
}

/// V2 Cloud ledger binding. A V2 envelope is decoded and checked under its
/// own domain. It is never converted to a V1 signed observation.
struct GoalGitCustodyObservationBindingV2: Decodable, Sendable {
    let schemaVersion: Int
    let purpose: String
    let signedObservation: GoalGitCustodyObservationV2Request
    let writerLease: GoalGitCustodyObservationBindingWriterLeaseV1
    let custody: GoalGitCustodyObservationBindingCustodyV1
    let integrity: GoalGitCustodyObservationBindingIntegrityV1
    let bindingDigest: String

    func isValid(for prepared: PreparedGoalGitCustodyObservationV2Request, facts: GoalGitCustodyObservationV2Facts) -> Bool {
        guard schemaVersion == 2, purpose == "GOAL_GIT_CUSTODY_OBSERVATION_BINDING_V2",
              prepared.matches(facts),
              let original = try? JSONDecoder().decode(GoalGitCustodyObservationV2Request.self, from: prepared.encodedBody),
              signedObservation.requestVersion == 2, signedObservation.purpose == original.purpose,
              signedObservation.signature == original.signature,
              signedObservation.facts.canonicalBytes == facts.canonicalBytes,
              signedObservation.signature.range(of: "^[A-Za-z0-9_-]{86}$", options: .regularExpression) != nil,
              writerLease.leaseId == facts.v1.writerLeaseId,
              UUID(uuidString: custody.custodyId) != nil, UUID(uuidString: custody.revisionId) != nil,
              custody.revision > 0, writerLease.epoch > 0, writerLease.fencingToken > 0,
              // The ledger request digest covers its evaluation and audit
              // reference. The signed observation is checked independently.
              integrity.requestDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              integrity.evaluationDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              integrity.decisionDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              UUID(uuidString: integrity.auditEventId) != nil,
              integrity.writerLeaseAuditEventId.map({ UUID(uuidString: $0) != nil }) ?? true,
              let signedBytes = try? JSONEncoder().encode(signedObservation),
              let signedObject = try? JSONSerialization.jsonObject(with: signedBytes) else { return false }
        let object: [String: Any] = [
            "domain": "PLANLOOP_GOAL_GIT_CUSTODY_OBSERVATION_BINDING_V2",
            "schemaVersion": schemaVersion, "purpose": purpose, "signedObservation": signedObject,
            "writerLease": ["leaseId": writerLease.leaseId, "epoch": writerLease.epoch, "fencingToken": writerLease.fencingToken],
            "custody": ["custodyId": custody.custodyId, "revisionId": custody.revisionId, "revision": custody.revision],
            "integrity": ["requestDigest": integrity.requestDigest, "evaluationDigest": integrity.evaluationDigest,
                          "decisionDigest": integrity.decisionDigest, "auditEventId": integrity.auditEventId,
                          "writerLeaseAuditEventId": integrity.writerLeaseAuditEventId as Any? ?? NSNull()],
        ]
        guard let bytes = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys, .withoutEscapingSlashes]) else { return false }
        return SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined() == bindingDigest
    }
}

struct GoalGitCustodyCurrentCloudReadbackV2: Decodable, Sendable {
    let custodyId: String
    let organizationId: String
    let workspaceId: String
    let goalId: String
    let repositoryId: String
    let repositoryBindingId: String
    let goalVersionId: String
    let mode: String
    let custodyRevision: Int?
    let identityDigest: String
    let currentRevision: Int
    let currentState: String
    let currentDecisionDigest: String
    let revisionId: String
    let revision: Int
    let auditEventId: String
    let writerLeaseAuditEventId: String?
    let signedObservationBinding: GoalGitCustodyObservationBindingV2?
    let expectedCommitTreeOid: String?

    func matchesReceipt(_ receipt: GoalGitCustodyObservationCloudReadback,
                        prepared: PreparedGoalGitCustodyObservationV2Request,
                        facts: GoalGitCustodyObservationV2Facts,
                        context: DesktopVerifiedTerminalExecutionContext,
                        requiredState: String) -> Bool {
        guard let b = signedObservationBinding, b.isValid(for: prepared, facts: facts),
              context.isValid, context.v2ObservationBlocker() == nil,
              receipt.state == requiredState, currentState == receipt.state,
              custodyId == receipt.custodyId, revisionId == receipt.revisionId,
              currentRevision == receipt.revision, revision == receipt.revision,
              currentDecisionDigest == receipt.decisionDigest, b.integrity.decisionDigest == receipt.decisionDigest,
              b.custody.custodyId == custodyId, b.custody.revisionId == revisionId, b.custody.revision == revision,
              auditEventId == b.integrity.auditEventId, writerLeaseAuditEventId == b.integrity.writerLeaseAuditEventId,
              b.writerLease.leaseId == context.writerLeaseId, b.writerLease.epoch == context.writerEpoch,
              b.writerLease.fencingToken == context.writerFencingToken,
              mode == "SOURCE_CHANGE", custodyRevision == facts.v1.custodyRevision,
              organizationId == context.organizationId, workspaceId == context.workspaceId,
              goalId == context.goalId, goalVersionId == context.goalVersionId,
              repositoryId == context.repositoryId, repositoryBindingId == context.repositoryBindingId,
              identityDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              requiredState != "COMMIT_ELIGIBLE" || expectedCommitTreeOid == facts.v1.expectedCommitTreeOid,
              facts.v1.engineeringExecutionJobId == context.engineeringExecutionJobId,
              facts.v1.executionRunId == context.executionRunId, facts.v1.writerLeaseId == context.writerLeaseId,
              facts.v1.terminalProofDigest == context.terminalProofDigest,
              facts.v1.baselineCommit == context.expectedHead,
              facts.v1.observation.currentCandidateBytesDigest == context.candidateContentDigest,
              facts.v1.changedPathsDigest == context.changedPathsDigest else { return false }
        return true
    }
    func matchesCommitReceipt(_ receipt: GoalGitCustodyObservationCloudReadback,
                              prepared: PreparedGoalGitCustodyObservationV2Request,
                              facts: GoalGitCustodyObservationV2Facts,
                              context: DesktopVerifiedTerminalExecutionContext) -> Bool {
        matchesReceipt(receipt, prepared: prepared, facts: facts, context: context, requiredState: "COMMIT_ELIGIBLE")
    }

    func matchesIntegrationReceipt(_ receipt: GoalGitCustodyObservationCloudReadback,
                                   prepared: PreparedGoalGitCustodyObservationV2Request,
                                   facts: GoalGitCustodyObservationV2Facts,
                                   context: DesktopVerifiedTerminalExecutionContext) -> Bool {
        let observation = facts.v1.observation
        return matchesReceipt(receipt, prepared: prepared, facts: facts, context: context, requiredState: "INTEGRATION_PROVEN")
            && observation.remoteContainment == "PROVEN" && observation.integrationContainment == "PROVEN"
            && observation.committedSha != nil && observation.remoteHead == observation.committedSha
            && observation.currentHead == observation.committedSha
            && observation.canonicalHead == observation.committedSha
            && observation.commitTree == facts.v1.expectedCommitTreeOid
            && observation.expectedParent == facts.v1.baselineCommit
    }

}

struct GoalGitCustodyCurrentCloudReadbackV1: Decodable, Sendable {
    let custodyId: String
    let organizationId: String
    let workspaceId: String
    let goalId: String
    let repositoryId: String
    let repositoryBindingId: String
    let goalVersionId: String
    let mode: String
    let custodyRevision: Int?
    let identityDigest: String
    let currentRevision: Int
    let currentState: String
    let currentDecisionDigest: String
    let revisionId: String
    let revision: Int
    let auditEventId: String
    let writerLeaseAuditEventId: String?
    let signedObservationBinding: GoalGitCustodyObservationBindingV1?
    let expectedCommitTreeOid: String?

    func exactlyMatchesCurrentReceipt(
        _ receipt: GoalGitCustodyObservationCloudReadback,
        preparedRequest: PreparedGoalGitCustodyObservationRequest,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) -> Bool {
        exactlyMatchesReceipt(
            receipt,
            preparedRequest: preparedRequest,
            terminalContext: terminalContext,
            requiredState: "COMMIT_ELIGIBLE",
        )
    }

    func exactlyMatchesIntegrationReceipt(
        _ receipt: GoalGitCustodyObservationCloudReadback,
        preparedRequest: PreparedGoalGitCustodyObservationRequest,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) -> Bool {
        guard exactlyMatchesReceipt(
            receipt,
            preparedRequest: preparedRequest,
            terminalContext: terminalContext,
            requiredState: "INTEGRATION_PROVEN",
        ),
        let prepared = try? JSONDecoder().decode(GoalGitCustodyObservationV1Request.self, from: preparedRequest.encodedBody),
        prepared.facts.observation.remoteContainment == "PROVEN",
        prepared.facts.observation.integrationContainment == "PROVEN",
        prepared.facts.observation.remoteHead?.caseInsensitiveCompare(prepared.facts.observation.committedSha ?? "") == .orderedSame else {
            return false
        }
        return true
    }

    private func exactlyMatchesReceipt(
        _ receipt: GoalGitCustodyObservationCloudReadback,
        preparedRequest: PreparedGoalGitCustodyObservationRequest,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
        requiredState: String,
    ) -> Bool {
        guard terminalContext.isValid,
              let binding = signedObservationBinding,
              let prepared = try? JSONDecoder().decode(GoalGitCustodyObservationV1Request.self, from: preparedRequest.encodedBody) else {
            return false
        }
        let facts = prepared.facts
        let expectedTreeMatches = requiredState != "COMMIT_ELIGIBLE"
            || (expectedCommitTreeOid?.caseInsensitiveCompare(facts.expectedCommitTreeOid) == .orderedSame
                && expectedCommitTreeOid?.range(of: "^(?:[a-f0-9]{40}|[a-f0-9]{64})$", options: .regularExpression) != nil)
        guard
              expectedTreeMatches,
              receipt.state == requiredState,
              organizationId == facts.organizationId,
              workspaceId == facts.workspaceId,
              goalId == facts.goalId,
              repositoryId == facts.repositoryId,
              repositoryBindingId == facts.repositoryBindingId,
              goalVersionId == facts.goalVersionId,
              currentState == receipt.state,
              currentRevision == receipt.revision,
              revision == receipt.revision,
              custodyId == receipt.custodyId,
              revisionId == receipt.revisionId,
              currentDecisionDigest == receipt.decisionDigest,
              custodyId == binding.custody.custodyId,
              revisionId == binding.custody.revisionId,
              revision == binding.custody.revision,
              auditEventId == binding.integrity.auditEventId,
              writerLeaseAuditEventId == binding.integrity.writerLeaseAuditEventId,
              currentDecisionDigest == binding.integrity.decisionDigest,
              mode == "SOURCE_CHANGE",
              custodyRevision == facts.custodyRevision,
              identityDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              binding.hasValidBindingDigest(),
              binding.signedObservation == prepared,
              facts.organizationId == terminalContext.organizationId,
              facts.workspaceId == terminalContext.workspaceId,
              facts.sessionId == terminalContext.sessionId,
              facts.deviceId == terminalContext.deviceId,
              facts.intentId == terminalContext.intentId,
              facts.repositoryId == terminalContext.repositoryId,
              facts.goalId == terminalContext.goalId,
              facts.goalVersionId == terminalContext.goalVersionId,
              facts.repositoryBindingId == terminalContext.repositoryBindingId,
              facts.engineeringExecutionJobId == terminalContext.engineeringExecutionJobId,
              facts.executionRunId == terminalContext.executionRunId,
              facts.writerLeaseId == terminalContext.writerLeaseId,
              facts.terminalProofDigest.caseInsensitiveCompare(terminalContext.terminalProofDigest) == .orderedSame,
              facts.baselineCommit.caseInsensitiveCompare(terminalContext.expectedHead) == .orderedSame,
              facts.observation.currentCandidateBytesDigest.caseInsensitiveCompare(terminalContext.candidateContentDigest ?? "") == .orderedSame,
              facts.observation.escrowBytesDigest.caseInsensitiveCompare(facts.observation.currentCandidateBytesDigest) == .orderedSame,
              facts.observation.changedPathsDigest.caseInsensitiveCompare(terminalContext.changedPathsDigest) == .orderedSame,
              binding.writerLease.leaseId == terminalContext.writerLeaseId,
              binding.writerLease.epoch == terminalContext.writerEpoch,
              binding.writerLease.fencingToken == terminalContext.writerFencingToken else {
            return false
        }
        return true
    }
}

/// Opaque authenticated current-state readback. Only CloudDeviceClient can
/// construct it, after validating the HTTP response and exact persisted signed
/// observation against the local retained request.
struct CloudVerifiedGoalGitCustodyCurrentReadbackV1: Sendable {
    fileprivate let projection: GoalGitCustodyCurrentCloudReadbackV1

    fileprivate init(projection: GoalGitCustodyCurrentCloudReadbackV1) {
        self.projection = projection
    }

    var state: String { projection.currentState }
    var custodyId: String { projection.custodyId }
    var revisionId: String { projection.revisionId }
    var revision: Int { projection.currentRevision }
    var decisionDigest: String { projection.currentDecisionDigest }
    var expectedCommitTreeOid: String? { projection.expectedCommitTreeOid }
    var requestDigest: String? { projection.signedObservationBinding?.integrity.requestDigest }
    var bindingDigest: String? { projection.signedObservationBinding?.bindingDigest }
}

/// Opaque authenticated Cloud proof that this exact persisted signed custody
/// revision is currently INTEGRATION_PROVEN. Only CloudDeviceClient creates it.
/// The caller cannot supply or promote the revision from local state.
struct CloudVerifiedGoalGitCustodyIntegrationReceiptV1: Sendable {
    private enum Projection: Sendable {
        case v1(GoalGitCustodyCurrentCloudReadbackV1)
        case v2(GoalGitCustodyCurrentCloudReadbackV2)
    }
    private let projection: Projection

    fileprivate init(projection: GoalGitCustodyCurrentCloudReadbackV1) { self.projection = .v1(projection) }
    fileprivate init(v2Projection: GoalGitCustodyCurrentCloudReadbackV2) { self.projection = .v2(v2Projection) }

    var custodyId: String {
        switch projection { case let .v1(p): return p.custodyId; case let .v2(p): return p.custodyId }
    }
    var revisionId: String {
        switch projection { case let .v1(p): return p.revisionId; case let .v2(p): return p.revisionId }
    }
    var revision: Int {
        switch projection { case let .v1(p): return p.currentRevision; case let .v2(p): return p.currentRevision }
    }
    var decisionDigest: String {
        switch projection { case let .v1(p): return p.currentDecisionDigest; case let .v2(p): return p.currentDecisionDigest }
    }

    func matches(receipt: GoalGitCustodyObservationCloudReadback,
                 request: GoalGitCustodyIntegrationPreparedRequest,
                 terminalContext: DesktopVerifiedTerminalExecutionContext) -> Bool {
        guard receipt.state == "INTEGRATION_PROVEN", custodyId == receipt.custodyId,
              revisionId == receipt.revisionId, revision == receipt.revision,
              decisionDigest == receipt.decisionDigest else { return false }
        switch (projection, request) {
        case let (.v1(p), .v1(prepared)):
            return p.exactlyMatchesIntegrationReceipt(receipt, preparedRequest: prepared, terminalContext: terminalContext)
        case let (.v2(p), .v2(prepared, facts)):
            return p.matchesIntegrationReceipt(receipt, prepared: prepared, facts: facts, context: terminalContext)
        default: return false
        }
    }

    func matches(receipt: GoalGitCustodyObservationCloudReadback,
                 preparedRequest: PreparedGoalGitCustodyObservationRequest,
                 terminalContext: DesktopVerifiedTerminalExecutionContext) -> Bool {
        matches(receipt: receipt, request: .v1(preparedRequest), terminalContext: terminalContext)
    }
}

/// Strict JSON projection of the ephemeral Cloud-issued push authority.
/// This value is decoded only after an authenticated no-store readback and is
/// never persisted by Desktop.
struct GoalGitCustodyPushAuthorityV1Readback: Decodable, Sendable {
    struct WriterLease: Decodable, Sendable { let leaseId: String; let epoch: Int; let fencingToken: Int; let leaseDigest: String }
    struct AcceptedCandidate: Decodable, Sendable { let baselineCommit: String; let escrowDigest: String; let diffSha256: String; let changedPathsDigest: String }
    struct CustodyIdentity: Decodable, Sendable {
        let repositoryBindingId: String
        let goalId: String
        let goalVersionId: String
        let custodyRevision: Int
        let writerLease: WriterLease
        let acceptedCandidate: AcceptedCandidate
    }
    struct CommittedReadback: Decodable, Sendable { let revisionId: String; let revision: Int; let decisionDigest: String }
    struct Commit: Decodable, Sendable { let sha: String; let tree: String; let expectedParent: String }
    struct RemoteObservation: Decodable, Sendable { let requestId: String; let observedAt: String; let bindingDigest: String }
    struct Target: Decodable, Sendable { let remoteIdentity: String; let ref: String; let expectedRemoteHead: String }
    struct PushPolicy: Decodable, Sendable { let updateMode: String; let forcePushAllowed: Bool }

    let schemaVersion: Int
    let purpose: String
    let authorityId: String
    let organizationId: String
    let workspaceId: String
    let repositoryId: String
    let goalGitCustodyId: String
    let deviceId: String
    let sessionId: String
    let custodyIdentity: CustodyIdentity
    let committedReadback: CommittedReadback
    let jobId: String
    let executionRunId: String
    let terminalProofDigest: String
    let candidateContentDigest: String
    let commit: Commit
    let remoteObservation: RemoteObservation
    let target: Target
    let pushPolicy: PushPolicy
    let requestId: String
    let idempotencyKey: String
    let issuedAt: String
    let expiresAt: String

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case schemaVersion, purpose, authorityId, organizationId, workspaceId, repositoryId, goalGitCustodyId,
             deviceId, sessionId, custodyIdentity, committedReadback, jobId, executionRunId, terminalProofDigest,
             candidateContentDigest, commit, remoteObservation, target, pushPolicy, requestId, idempotencyKey,
             issuedAt, expiresAt
    }

    func matches(
        receipt: GoalGitCustodyObservationCloudReadback,
        preparedRequest: PreparedGoalGitCustodyObservationRequest,
        facts: GoalGitCustodyObservationV1Facts,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
        now: Date = Date(),
    ) -> Bool {
        guard terminalContext.isValid,
              receipt.state == "COMMITTED",
              preparedRequest.goalId.caseInsensitiveCompare(terminalContext.goalId) == .orderedSame,
              preparedRequest.requestId == facts.requestId,
              let signed = try? JSONDecoder().decode(GoalGitCustodyObservationV1Request.self, from: preparedRequest.encodedBody),
              signed.requestVersion == 1,
              signed.purpose == "GOAL_GIT_CUSTODY_OBSERVATION",
              signed.facts == facts,
              signed.signature.range(of: "^[A-Za-z0-9_-]{86}$", options: .regularExpression) != nil,
              schemaVersion == 1,
              purpose == "GOAL_GIT_CUSTODY_PUSH_AUTHORITY",
              UUID(uuidString: authorityId) != nil,
              idempotencyKey == authorityId,
              organizationId.caseInsensitiveCompare(terminalContext.organizationId) == .orderedSame,
              workspaceId.caseInsensitiveCompare(terminalContext.workspaceId) == .orderedSame,
              repositoryId.caseInsensitiveCompare(terminalContext.repositoryId) == .orderedSame,
              goalGitCustodyId.caseInsensitiveCompare(receipt.custodyId) == .orderedSame,
              deviceId.caseInsensitiveCompare(terminalContext.deviceId) == .orderedSame,
              sessionId.caseInsensitiveCompare(terminalContext.sessionId) == .orderedSame,
              jobId.caseInsensitiveCompare(terminalContext.engineeringExecutionJobId) == .orderedSame,
              executionRunId.caseInsensitiveCompare(terminalContext.executionRunId) == .orderedSame,
              terminalProofDigest.caseInsensitiveCompare(terminalContext.terminalProofDigest) == .orderedSame,
              candidateContentDigest.caseInsensitiveCompare(terminalContext.candidateContentDigest ?? "") == .orderedSame,
              acceptedAuthority.durableEscrowProven == false,
              acceptedAuthority.manifest.durableEscrowProven == false,
              acceptedAuthority.organizationId.caseInsensitiveCompare(terminalContext.organizationId) == .orderedSame,
              acceptedAuthority.workspaceId.caseInsensitiveCompare(terminalContext.workspaceId) == .orderedSame,
              acceptedAuthority.goalId.caseInsensitiveCompare(terminalContext.goalId) == .orderedSame,
              acceptedAuthority.goalVersionId.caseInsensitiveCompare(terminalContext.goalVersionId) == .orderedSame,
              acceptedAuthority.repositoryBindingId.caseInsensitiveCompare(terminalContext.repositoryBindingId) == .orderedSame,
              acceptedAuthority.repositoryId.caseInsensitiveCompare(terminalContext.repositoryId) == .orderedSame,
              acceptedAuthority.deviceId.caseInsensitiveCompare(terminalContext.deviceId) == .orderedSame,
              acceptedAuthority.jobId.caseInsensitiveCompare(terminalContext.engineeringExecutionJobId) == .orderedSame,
              acceptedAuthority.executionRunId.caseInsensitiveCompare(terminalContext.executionRunId) == .orderedSame,
              acceptedAuthority.terminalProofDigest.caseInsensitiveCompare(terminalContext.terminalProofDigest) == .orderedSame,
              acceptedAuthority.candidateContentDigest.caseInsensitiveCompare(candidateContentDigest) == .orderedSame,
              custodyIdentity.repositoryBindingId.caseInsensitiveCompare(terminalContext.repositoryBindingId) == .orderedSame,
              custodyIdentity.goalId.caseInsensitiveCompare(terminalContext.goalId) == .orderedSame,
              custodyIdentity.goalVersionId.caseInsensitiveCompare(terminalContext.goalVersionId) == .orderedSame,
              custodyIdentity.custodyRevision == acceptedAuthority.custodyRevision,
              custodyIdentity.writerLease.leaseId == terminalContext.writerLeaseId,
              custodyIdentity.writerLease.epoch == terminalContext.writerEpoch,
              custodyIdentity.writerLease.fencingToken == terminalContext.writerFencingToken,
              custodyIdentity.writerLease.leaseDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              custodyIdentity.acceptedCandidate.baselineCommit.caseInsensitiveCompare(terminalContext.expectedHead) == .orderedSame,
              custodyIdentity.acceptedCandidate.escrowDigest.caseInsensitiveCompare(acceptedAuthority.acceptedEscrowDigest) == .orderedSame,
              custodyIdentity.acceptedCandidate.diffSha256.caseInsensitiveCompare(acceptedAuthority.acceptedDiffSha256) == .orderedSame,
              custodyIdentity.acceptedCandidate.changedPathsDigest.caseInsensitiveCompare(terminalContext.changedPathsDigest) == .orderedSame,
              committedReadback.revisionId.caseInsensitiveCompare(receipt.revisionId) == .orderedSame,
              committedReadback.revision == receipt.revision,
              committedReadback.decisionDigest.caseInsensitiveCompare(receipt.decisionDigest) == .orderedSame,
              UUID(uuidString: committedReadback.revisionId) != nil,
              commit.sha.caseInsensitiveCompare(facts.observation.committedSha ?? "") == .orderedSame,
              commit.sha.caseInsensitiveCompare(facts.observation.currentHead ?? "") == .orderedSame,
              commit.sha.caseInsensitiveCompare(facts.observation.canonicalHead ?? "") == .orderedSame,
              commit.tree.caseInsensitiveCompare(facts.observation.commitTree ?? "") == .orderedSame,
              commit.tree.caseInsensitiveCompare(facts.expectedCommitTreeOid) == .orderedSame,
              commit.expectedParent.caseInsensitiveCompare(facts.baselineCommit) == .orderedSame,
              commit.expectedParent.caseInsensitiveCompare(facts.observation.expectedParent ?? "") == .orderedSame,
              commit.expectedParent.caseInsensitiveCompare(terminalContext.expectedHead) == .orderedSame,
              commit.expectedParent.caseInsensitiveCompare(terminalContext.canonicalHead) == .orderedSame,
              let worktreeBranch = terminalContext.workspaceObservation?.branchRef,
              facts.observation.branchRef == worktreeBranch,
              target.ref == "refs/heads/\(facts.branch)",
              target.remoteIdentity == target.remoteIdentity.trimmingCharacters(in: .whitespacesAndNewlines),
              !target.remoteIdentity.isEmpty,
              target.expectedRemoteHead.caseInsensitiveCompare(facts.observation.remoteHead ?? "") == .orderedSame,
              remoteObservation.requestId.caseInsensitiveCompare(facts.requestId) == .orderedSame,
              remoteObservation.observedAt == facts.observation.remoteObservedAt,
              remoteObservation.bindingDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              pushPolicy.updateMode == "FAST_FORWARD_ONLY",
              pushPolicy.forcePushAllowed == false,
              !requestId.isEmpty,
              requestId == requestId.trimmingCharacters(in: .whitespacesAndNewlines),
              isFresh(issuedAt: issuedAt, expiresAt: expiresAt, now: now) else {
            return false
        }
        return true
    }

    /// The JSON shape is checked separately because Decodable otherwise ignores
    /// unknown object members. This mirrors the shared TypeScript exact-key parser.
    static func hasExactContractShape(_ data: Data) -> Bool {
        func hasKeys(_ value: Any?, _ expected: Set<String>) -> [String: Any]? {
            guard let object = value as? [String: Any], Set(object.keys) == expected else { return nil }
            return object
        }
        guard let json = try? JSONSerialization.jsonObject(with: data),
              let root = hasKeys(json, Set(CodingKeys.allCases.map(\.rawValue))),
              let identity = hasKeys(root["custodyIdentity"], ["repositoryBindingId", "goalId", "goalVersionId", "custodyRevision", "writerLease", "acceptedCandidate"]),
              hasKeys(identity["writerLease"], ["leaseId", "epoch", "fencingToken", "leaseDigest"]) != nil,
              hasKeys(identity["acceptedCandidate"], ["baselineCommit", "escrowDigest", "diffSha256", "changedPathsDigest"]) != nil,
              hasKeys(root["committedReadback"], ["revisionId", "revision", "decisionDigest"]) != nil,
              hasKeys(root["commit"], ["sha", "tree", "expectedParent"]) != nil,
              hasKeys(root["remoteObservation"], ["requestId", "observedAt", "bindingDigest"]) != nil,
              hasKeys(root["target"], ["remoteIdentity", "ref", "expectedRemoteHead"]) != nil,
              hasKeys(root["pushPolicy"], ["updateMode", "forcePushAllowed"]) != nil else { return false }
        return true
    }

    private func isFresh(issuedAt: String, expiresAt: String, now: Date) -> Bool {
        func parse(_ value: String) -> Date? {
            let fractional = ISO8601DateFormatter()
            fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            if let date = fractional.date(from: value) { return date }
            let wholeSeconds = ISO8601DateFormatter()
            wholeSeconds.formatOptions = [.withInternetDateTime]
            return wholeSeconds.date(from: value)
        }
        guard let issued = parse(issuedAt), let expires = parse(expiresAt) else { return false }
        let ttl = expires.timeIntervalSince(issued)
        return ttl > 0 && ttl <= 15 && issued <= now && expires > now
    }
}

/// Only CloudDeviceClient can construct this non-Codable process-memory token.
struct CloudVerifiedGoalGitCustodyPushAuthorityV1: Sendable {
    fileprivate let projection: GoalGitCustodyPushAuthorityV1Readback

    fileprivate init(projection: GoalGitCustodyPushAuthorityV1Readback) { self.projection = projection }

    var authorityId: String { projection.authorityId }
    var remoteIdentity: String { projection.target.remoteIdentity }
    var ref: String { projection.target.ref }
    var expectedRemoteHead: String { projection.target.expectedRemoteHead }
    var commitSha: String { projection.commit.sha }
    var commitTree: String { projection.commit.tree }
    var expiresAt: String { projection.expiresAt }

    func matches(
        receipt: GoalGitCustodyObservationCloudReadback,
        preparedRequest: PreparedGoalGitCustodyObservationRequest,
        facts: GoalGitCustodyObservationV1Facts,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
        now: Date = Date(),
    ) -> Bool {
        projection.matches(
            receipt: receipt,
            preparedRequest: preparedRequest,
            facts: facts,
            acceptedAuthority: acceptedAuthority,
            terminalContext: terminalContext,
            now: now,
        )
    }
}

/// A process-memory-only admission for the exact local commit action. It is
/// deliberately not Codable: after restart Desktop must perform a new
/// authenticated current-revision readback before exposing this action.
struct GoalGitCustodyCommitActionAdmissionV1: Equatable, Sendable {
    let terminalContextKey: String
    let custodyId: String
    let revisionId: String
    let revision: Int
    let state: String
    let decisionDigest: String
    let requestDigest: String
    let observationBindingDigest: String
    let baselineCommit: String
    let expectedCommitTreeOid: String
    let candidateContentDigest: String
    let changedPathsDigest: String
    let jobId: String
    let executionRunId: String
    let writerLeaseId: String
    let writerEpoch: Int
    let writerFencingToken: Int
    let admittedAt: Date

    func isFresh(at now: Date = Date()) -> Bool {
        now >= admittedAt && now.timeIntervalSince(admittedAt) <= 15
    }

    var stateMatchesCommitEligible: Bool { state == "COMMIT_ELIGIBLE" }

    fileprivate init(
        terminalContext: DesktopVerifiedTerminalExecutionContext,
        readback: CloudVerifiedGoalGitCustodyCurrentReadbackV1,
        facts: GoalGitCustodyObservationV1Facts,
    ) {
        terminalContextKey = terminalContext.key
        custodyId = readback.custodyId
        revisionId = readback.revisionId
        revision = readback.revision
        state = readback.state
        decisionDigest = readback.decisionDigest
        requestDigest = readback.requestDigest ?? ""
        observationBindingDigest = readback.bindingDigest ?? ""
        baselineCommit = facts.baselineCommit
        expectedCommitTreeOid = readback.expectedCommitTreeOid ?? ""
        candidateContentDigest = facts.observation.currentCandidateBytesDigest
        changedPathsDigest = facts.changedPathsDigest
        jobId = facts.engineeringExecutionJobId
        executionRunId = facts.executionRunId
        writerLeaseId = facts.writerLeaseId
        writerEpoch = terminalContext.writerEpoch
        writerFencingToken = terminalContext.writerFencingToken
        admittedAt = Date()
    }

    /// The same narrow local Git permit projection, derived from an
    /// independently verified V2 ledger binding.
    fileprivate init(context: DesktopVerifiedTerminalExecutionContext,
                     readback: GoalGitCustodyCurrentCloudReadbackV2,
                     binding: GoalGitCustodyObservationBindingV2,
                     facts: GoalGitCustodyObservationV1Facts) {
        terminalContextKey = context.key
        custodyId = readback.custodyId
        revisionId = readback.revisionId
        revision = readback.currentRevision
        state = readback.currentState
        decisionDigest = readback.currentDecisionDigest
        requestDigest = binding.integrity.requestDigest
        observationBindingDigest = binding.bindingDigest
        baselineCommit = facts.baselineCommit
        expectedCommitTreeOid = readback.expectedCommitTreeOid ?? ""
        candidateContentDigest = facts.observation.currentCandidateBytesDigest
        changedPathsDigest = facts.changedPathsDigest
        jobId = facts.engineeringExecutionJobId
        executionRunId = facts.executionRunId
        writerLeaseId = facts.writerLeaseId
        writerEpoch = context.writerEpoch
        writerFencingToken = context.writerFencingToken
        admittedAt = Date()
    }

}

enum GoalGitCustodyCommitActionRouterV1 {
    static func admit(
        readback: CloudVerifiedGoalGitCustodyCurrentReadbackV1,
        receipt: GoalGitCustodyObservationCloudReadback,
        preparedRequest: PreparedGoalGitCustodyObservationRequest,
        facts: GoalGitCustodyObservationV1Facts,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        externalDurableAdmission: CloudVerifiedExternalDurableEscrowAdmissionV1,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) -> GoalGitCustodyCommitActionAdmissionV1? {
        guard readback.state == "COMMIT_ELIGIBLE",
              receipt.state == "COMMIT_ELIGIBLE",
              readback.custodyId == receipt.custodyId,
              readback.revisionId == receipt.revisionId,
              readback.revision == receipt.revision,
              readback.decisionDigest == receipt.decisionDigest,
              preparedRequest.matches(
                facts: facts,
                acceptedAuthority: acceptedAuthority,
                externalDurableAdmission: externalDurableAdmission,
                terminalContext: terminalContext,
              ),
              acceptedAuthority.organizationId == terminalContext.organizationId,
              acceptedAuthority.workspaceId == terminalContext.workspaceId,
              acceptedAuthority.goalId == terminalContext.goalId,
              acceptedAuthority.goalVersionId == terminalContext.goalVersionId,
              acceptedAuthority.repositoryBindingId == terminalContext.repositoryBindingId,
              acceptedAuthority.repositoryId == terminalContext.repositoryId,
              acceptedAuthority.deviceId == terminalContext.deviceId,
              acceptedAuthority.jobId == terminalContext.engineeringExecutionJobId,
              acceptedAuthority.executionRunId == terminalContext.executionRunId,
              acceptedAuthority.candidateContentDigest.caseInsensitiveCompare(facts.observation.currentCandidateBytesDigest) == .orderedSame,
              acceptedAuthority.acceptedEscrowDigest.caseInsensitiveCompare(facts.escrowDigest) == .orderedSame,
              externalDurableAdmission.authorizes(
                facts: facts,
                acceptedAuthority: acceptedAuthority,
                terminalContext: terminalContext,
              ),
              facts.engineeringExecutionJobId == terminalContext.engineeringExecutionJobId,
              facts.executionRunId == terminalContext.executionRunId,
              facts.writerLeaseId == terminalContext.writerLeaseId,
              facts.terminalProofDigest.caseInsensitiveCompare(terminalContext.terminalProofDigest) == .orderedSame,
              facts.custodyRevision == acceptedAuthority.custodyRevision,
              facts.baselineCommit.caseInsensitiveCompare(terminalContext.expectedHead) == .orderedSame,
              readback.expectedCommitTreeOid?.caseInsensitiveCompare(facts.expectedCommitTreeOid) == .orderedSame,
              facts.expectedCommitTreeOid.range(of: "^(?:[a-f0-9]{40}|[a-f0-9]{64})$", options: .regularExpression) != nil,
              facts.observation.currentCandidateBytesDigest.caseInsensitiveCompare(terminalContext.candidateContentDigest ?? "") == .orderedSame,
              let projectionFacts = try? JSONDecoder().decode(GoalGitCustodyObservationV1Request.self, from: preparedRequest.encodedBody).facts,
              projectionFacts == facts else {
            return nil
        }
        return GoalGitCustodyCommitActionAdmissionV1(
            terminalContext: terminalContext,
            readback: readback,
            facts: facts,
        )
    }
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
    let repositoryObservation: DesktopExecutionAdmissionRepositoryObservation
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

    init(custodyLease lease: DesktopWriterLeaseCustodyReadback.Lease) {
        contractVersion = 1
        messageType = "writer.lease"
        leaseId = lease.leaseId
        ownerId = lease.ownerId
        repositoryBindingId = lease.repositoryBindingId
        executionRunId = lease.executionRunId
        scopeDigest = lease.scopeDigest
        expectedHead = lease.expectedHead
        allowedRelativePaths = lease.allowedRelativePaths
        issuedAt = lease.issuedAt
        expiresAt = lease.expiresAt
        renewBy = lease.renewBy
        epoch = lease.epoch
        fencingToken = lease.fencingToken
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
    let pendingProviderGenesis: PendingProviderGenesisReadback?
    let adoptedGoalBinding: AdoptedGoalBindingReadback?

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
        pendingProviderGenesis: PendingProviderGenesisReadback? = nil,
        adoptedGoalBinding: AdoptedGoalBindingReadback? = nil,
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
        self.pendingProviderGenesis = pendingProviderGenesis
        self.adoptedGoalBinding = adoptedGoalBinding
    }

    private enum CodingKeys: String, CodingKey {
        case sessionId, workspaceId, deviceId, projectRef, repositoryId, activeGoalRef, authorityRevision, status, capabilityPolicyV2, pendingProviderGenesis, adoptedGoalBinding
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
        pendingProviderGenesis = try container.decodeIfPresent(PendingProviderGenesisReadback.self, forKey: .pendingProviderGenesis)
        adoptedGoalBinding = try container.decodeIfPresent(AdoptedGoalBindingReadback.self, forKey: .adoptedGoalBinding)
    }
}

struct PendingProviderGenesisReadback: Decodable, Equatable, Sendable {
    let receipt: GenesisAdmissionResponse
    let goalContractPayload: GenesisGoalContractPayload
    let canonicalRemoteIdentity: String
    let branch: String
    let inheritedHead: String
    let inheritedStatusDigest: String
}

struct AdoptedGoalBindingReadback: Decodable, Sendable {
    let organizationId: String
    let workspaceId: String
    let sessionId: String
    let repositoryId: String
    let authorityRevision: Int
    let codexGoalId: String
    let goalId: String
    let goalVersionId: String
    let goalRepoBindingId: String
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
    var includeCapabilityPolicyV2: Bool? = nil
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
    let capabilityPolicyV2: CapabilityPolicyV2Snapshot?

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case classification, goalId, goalVersionId, goalVersion, predecessorGoalRepoBindingId, goalRepoBindingId,
             providerThreadBindingId, sessionId, providerGoalId, providerThreadId,
             authorityRevision, attestation, capabilityPolicyV2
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
        capabilityPolicyV2 = try value.decodeIfPresent(CapabilityPolicyV2Snapshot.self, forKey: .capabilityPolicyV2)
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

struct CloudRuntimeDeploymentIdentity: Decodable, Equatable, Sendable {
    let projectId: String
    let environmentId: String
    let environmentName: String
    let serviceId: String

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case projectId
        case environmentId
        case environmentName
        case serviceId
    }

    static let expectedProduction = CloudRuntimeDeploymentIdentity(
        projectId: "629cd4fa-9a36-4979-b19b-fa90e9c1b488",
        environmentId: "5a6f30b7-0326-44f4-95e0-a4cc9602bc5b",
        environmentName: "production",
        serviceId: "beaa1268-13a6-429c-a988-b2e577ab7180",
    )

    init(projectId: String, environmentId: String, environmentName: String, serviceId: String) {
        self.projectId = projectId
        self.environmentId = environmentId
        self.environmentName = environmentName
        self.serviceId = serviceId
    }

    init(from decoder: Decoder) throws {
        try rejectUnknownCloudResponseKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        projectId = try value.decode(String.self, forKey: .projectId)
        environmentId = try value.decode(String.self, forKey: .environmentId)
        environmentName = try value.decode(String.self, forKey: .environmentName)
        serviceId = try value.decode(String.self, forKey: .serviceId)

        let identifiers = [projectId, environmentId, serviceId]
        guard identifiers.allSatisfy({
            guard let parsed = UUID(uuidString: $0) else { return false }
            return parsed.uuidString.lowercased() == $0
        }),
        !environmentName.isEmpty,
        environmentName.utf8.count <= 64,
        environmentName == environmentName.trimmingCharacters(in: .whitespacesAndNewlines),
        !environmentName.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) }) else {
            throw DecodingError.dataCorrupted(.init(
                codingPath: decoder.codingPath,
                debugDescription: "invalid Cloud runtime deployment identity",
            ))
        }
    }
}

struct CloudRuntimeBuildIdentityReadback: Decodable, Equatable, Sendable {
    let service: String
    let commitSha: String
    let branch: String
    let sourceRepository: String?
    let deployment: CloudRuntimeDeploymentIdentity?
    let rebindCompatibilityContract: String
    let buildIdentityStatus: String

    static let expectedRepository = "saihoninbo/planloop"
    static let supportedRebindCompatibilityContract = "planloop.repository-rebind/v1"

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case service
        case commitSha
        case branch
        case sourceRepository
        case deployment
        case rebindCompatibilityContract
        case buildIdentityStatus
    }

    init(
        service: String,
        commitSha: String,
        branch: String,
        sourceRepository: String?,
        deployment: CloudRuntimeDeploymentIdentity?,
        rebindCompatibilityContract: String,
        buildIdentityStatus: String,
    ) {
        self.service = service
        self.commitSha = commitSha
        self.branch = branch
        self.sourceRepository = sourceRepository
        self.deployment = deployment
        self.rebindCompatibilityContract = rebindCompatibilityContract
        self.buildIdentityStatus = buildIdentityStatus
    }

    init(from decoder: Decoder) throws {
        try rejectUnknownCloudResponseKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        service = try value.decode(String.self, forKey: .service)
        commitSha = try value.decode(String.self, forKey: .commitSha)
        branch = try value.decode(String.self, forKey: .branch)
        sourceRepository = try value.decodeIfPresent(String.self, forKey: .sourceRepository)
        deployment = try value.decodeIfPresent(CloudRuntimeDeploymentIdentity.self, forKey: .deployment)
        rebindCompatibilityContract = try value.decode(String.self, forKey: .rebindCompatibilityContract)
        buildIdentityStatus = try value.decode(String.self, forKey: .buildIdentityStatus)

        let shaBytes = Array(commitSha.utf8)
        let branchBytes = Array(branch.utf8)
        guard service == "planloop-cloud",
              shaBytes.count == 40,
              shaBytes.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
              !shaBytes.allSatisfy({ $0 == 48 }),
              !branchBytes.isEmpty,
              branchBytes.count <= 255,
              branch == branch.trimmingCharacters(in: .whitespacesAndNewlines),
              !branch.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) }),
              sourceRepository.map({
                  !$0.isEmpty
                      && $0.utf8.count <= 201
                      && $0 == $0.lowercased()
                      && $0.components(separatedBy: "/").count == 2
                      && !$0.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) })
              }) ?? true,
              !rebindCompatibilityContract.isEmpty,
              rebindCompatibilityContract.utf8.count <= 128,
              rebindCompatibilityContract == rebindCompatibilityContract.trimmingCharacters(in: .whitespacesAndNewlines),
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
    static let declaredAuthorityKind = "DEVICE_DECLARED_REPOSITORY"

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
    case goalRepoBindingReadbackProjectionRejected(String)

    var errorDescription: String? {
        switch self {
        case .invalidResponse: return "Cloud 回應格式無效"
        case .rejected(let status): return "Cloud request 被拒絕（HTTP \(status)）"
        case .rejectedWithCode(let status, let code): return "Cloud request 被拒絕（HTTP \(status)，\(code)）"
        case .goalRepoBindingReadbackProjectionRejected(let reason): return "Cloud Goal／Repo 位置歷史讀回不符合契約（\(reason)）"
        }
    }

    var statusCode: Int? {
        switch self {
        case .invalidResponse, .goalRepoBindingReadbackProjectionRejected(_): return nil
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
    case materialOperationEventList
    case materialOperationEventCreate
    case materialOperationEventApprove
    case materialOperationEventCancel
    case materialAuthorizationOwnerRead
    case materialAuthorizationOwnerRevoke
    case executionAdmission
    case executionScopeApproval
    case goalGitCustodyObservation
    case goalGitCustodyObservationV2
    case goalGitCustodyReadback
    case goalGitCustodyPushAuthorityReadback
    case trustedExecutionIntent
    case writerLeaseAuthority
    case writerLeaseRenewal
    case dispatchedRunReconciliation
    case executionRunRecovery
    case writerLeaseTerminal
    case writerLeaseNoChangeClosure
    case writerLeaseRelease
    case engineeringExecutionJobClaim
    case engineeringExecutionJobResult
    case engineeringExecutionPmAcceptanceReadback
    case acceptedCandidateEscrowAuthorityCompose
    case acceptedCandidateEscrowAuthorityReadback
    case externalDurableEscrowAdmissionReadback
    case endpointRegistration
    case managedTransportBootstrap
    case desktopLeaseAcquire
    case desktopLeaseRelease
    case runtimeBuildIdentityReadback
    case repositoryDeclaration
    case repositoryDiscovery
    case currentGoalRepoBinding
    case goalRepoBindingLocationHistory
    case goalRepoBindingSuccessor
    case candidateVerifierAuthority
    case candidateIntegrityEvidence
    case acc2ShadowAttemptReport
    case acc2ShadowAttemptReportReadback
    case repositoryBinding
    case providerGoalAdoption
    case providerGoalAttestation
    case genesisAdmission
    case engineeringWorkStatus
    case goalClaimGraph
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
        case .materialOperationEventList: return "materialOperationEventList"
        case .materialOperationEventCreate: return "materialOperationEventCreate"
        case .materialOperationEventApprove: return "materialOperationEventApprove"
        case .materialOperationEventCancel: return "materialOperationEventCancel"
        case .materialAuthorizationOwnerRead: return "materialAuthorizationOwnerRead"
        case .materialAuthorizationOwnerRevoke: return "materialAuthorizationOwnerRevoke"
        case .executionAdmission: return "executionAdmission"
        case .executionScopeApproval: return "executionScopeApproval"
        case .goalGitCustodyObservation: return "goalGitCustodyObservation"
        case .goalGitCustodyObservationV2: return "goalGitCustodyObservationV2"
        case .goalGitCustodyReadback: return "goalGitCustodyReadback"
        case .goalGitCustodyPushAuthorityReadback: return "goalGitCustodyPushAuthorityReadback"
        case .trustedExecutionIntent: return "trustedExecutionIntent"
        case .writerLeaseAuthority: return "writerLeaseAuthority"
        case .writerLeaseRenewal: return "writerLeaseRenewal"
        case .dispatchedRunReconciliation: return "dispatchedRunReconciliation"
        case .executionRunRecovery: return "executionRunRecovery"
        case .writerLeaseTerminal: return "writerLeaseTerminal"
        case .writerLeaseNoChangeClosure: return "writerLeaseNoChangeClosure"
        case .writerLeaseRelease: return "writerLeaseRelease"
        case .engineeringExecutionJobClaim: return "engineeringExecutionJobClaim"
        case .engineeringExecutionJobResult: return "engineeringExecutionJobResult"
        case .engineeringExecutionPmAcceptanceReadback: return "engineeringExecutionPmAcceptanceReadback"
        case .acceptedCandidateEscrowAuthorityCompose: return "acceptedCandidateEscrowAuthorityCompose"
        case .acceptedCandidateEscrowAuthorityReadback: return "acceptedCandidateEscrowAuthorityReadback"
        case .externalDurableEscrowAdmissionReadback: return "externalDurableEscrowAdmissionReadback"
        case .endpointRegistration: return "endpointRegistration"
        case .managedTransportBootstrap: return "managedTransportBootstrap"
        case .desktopLeaseAcquire: return "desktopLeaseAcquire"
        case .desktopLeaseRelease: return "desktopLeaseRelease"
        case .runtimeBuildIdentityReadback: return "runtimeBuildIdentityReadback"
        case .repositoryDeclaration: return "repositoryDeclaration"
        case .repositoryDiscovery: return "repositoryDiscovery"
        case .currentGoalRepoBinding: return "currentGoalRepoBinding"
        case .goalRepoBindingLocationHistory: return "goalRepoBindingLocationHistory"
        case .goalRepoBindingSuccessor: return "goalRepoBindingSuccessor"
        case .candidateVerifierAuthority: return "candidateVerifierAuthority"
        case .candidateIntegrityEvidence: return "candidateIntegrityEvidence"
        case .acc2ShadowAttemptReport: return "acc2ShadowAttemptReport"
        case .acc2ShadowAttemptReportReadback: return "acc2ShadowAttemptReportReadback"
        case .repositoryBinding: return "repositoryBinding"
        case .providerGoalAdoption: return "providerGoalAdoption"
        case .providerGoalAttestation: return "providerGoalAttestation"
        case .genesisAdmission: return "genesisAdmission"
        case .engineeringWorkStatus: return "engineeringWorkStatus"
        case .goalClaimGraph: return "goalClaimGraph"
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
        case .materialOperationEventList: return "/v1/admin/workspaces/:workspaceId/material-operation-events"
        case .materialOperationEventCreate: return "/v1/admin/workspaces/:workspaceId/material-operation-events"
        case .materialOperationEventApprove: return "/v1/admin/workspaces/:workspaceId/material-operation-events/:eventId/approve"
        case .materialOperationEventCancel: return "/v1/admin/workspaces/:workspaceId/material-operation-events/:eventId/cancel"
        case .materialAuthorizationOwnerRead: return "/v1/admin/workspaces/:workspaceId/material-operation-events/:eventId/authorization"
        case .materialAuthorizationOwnerRevoke: return "/v1/admin/workspaces/:workspaceId/material-operation-events/:eventId/revoke"
        case .executionAdmission: return "/v1/execution-admissions"
        case .executionScopeApproval: return "/v1/goals/:goalId/execution-scope-approvals"
        case .goalGitCustodyObservation: return "/v1/goals/:goalId/git-custody/observations"
        case .goalGitCustodyObservationV2: return "/v2/goals/:goalId/git-custody/observations"
        case .goalGitCustodyReadback: return "/v1/goals/:goalId/git-custody"
        case .goalGitCustodyPushAuthorityReadback: return "/v1/goals/:goalId/git-custody/push-authority"
        case .trustedExecutionIntent: return "/v1/execution-admissions/:requestId/trusted-intent"
        case .writerLeaseAuthority: return "/v1/writer-leases/authority"
        case .writerLeaseRenewal: return "/v1/writer-leases/renew"
        case .dispatchedRunReconciliation: return "/v1/engineering-execution-jobs/:jobId/recovery-readback"
        case .executionRunRecovery: return "/v1/engineering-execution-jobs/:jobId/recovery-readback"
        case .writerLeaseTerminal: return "/v1/writer-leases/terminal"
        case .writerLeaseNoChangeClosure: return "/v1/goals/:goalId/writer-lease/no-change-closures"
        case .writerLeaseRelease: return "/v1/writer-leases/release"
        case .engineeringExecutionJobClaim: return "/v1/engineering-execution-jobs/claim"
        case .engineeringExecutionJobResult: return "/v1/engineering-execution-jobs/:jobId/result"
        case .engineeringExecutionPmAcceptanceReadback: return "/v1/engineering-execution-jobs/:jobId/pm-acceptance"
        case .acceptedCandidateEscrowAuthorityCompose, .acceptedCandidateEscrowAuthorityReadback:
            return "/v1/engineering-execution-jobs/:jobId/accepted-candidate-escrow"
        case .externalDurableEscrowAdmissionReadback:
            return "/v1/engineering-execution-jobs/:jobId/external-durable-escrow-admission"
        case .endpointRegistration: return "/v1/devices/:deviceId/endpoint"
        case .managedTransportBootstrap: return "/v1/devices/:deviceId/managed-transport/bootstrap"
        case .desktopLeaseAcquire: return "/v1/devices/:deviceId/desktop-lease"
        case .desktopLeaseRelease: return "/v1/devices/:deviceId/desktop-lease"
        case .runtimeBuildIdentityReadback: return "/v1/admin/runtime/readback"
        case .repositoryDeclaration: return "/v1/repositories/declarations"
        case .repositoryDiscovery: return "/v1/repositories/discovery"
        case .currentGoalRepoBinding: return "/v1/goal-repo-bindings/current/:sessionId"
        case .goalRepoBindingLocationHistory: return "/v1/admin/sessions/:sessionId/goal-authority-readback"
        case .goalRepoBindingSuccessor: return "/v1/goal-repo-bindings"
        case .candidateVerifierAuthority: return "/v1/control-capabilities/goal-repo-bindings/current/:sessionId/candidate-verifier"
        case .candidateIntegrityEvidence: return "/v1/goals/:goalId/candidate-integrity-evidence"
        case .acc2ShadowAttemptReport: return "/v1/goals/:goalId/acc2-shadow-attempt-reports"
        case .acc2ShadowAttemptReportReadback: return "/v1/goals/:goalId/acc2-shadow-attempt-reports"
        case .repositoryBinding: return "/v1/repositories/bind"
        case .providerGoalAdoption: return "/v1/provider-goals/adoption"
        case .providerGoalAttestation: return "/v1/provider-goal-binding-attestations"
        case .genesisAdmission: return "/v1/genesis"
        case .engineeringWorkStatus: return "/v1/engineering-work-status"
        case .goalClaimGraph: return "/v1/goals/:goalId/claim-graph"
        case .freshSessionWorkContextDiscovery: return "/v1/fresh-session-work-context"
        }
    }
}

private struct CloudErrorResponse: Decodable {
    let error: String
}

private struct CloudGoalClaimGraphReadbackDTO: Decodable {
    let goalId: String
    let claims: [CloudJSONValue]
    let evidenceItems: [CloudJSONValue]
    let verifications: [CloudJSONValue]
    let edges: [CloudJSONValue]
    let goalClaimCoverage: CloudJSONValue
    let contradictionSearch: CloudJSONValue
    let goalGovernanceConvergence: CloudJSONValue
    let evidenceDependencyApplicability: [CloudJSONValue]
    let claimEvidenceApplicability: [CloudJSONValue]
}

private indirect enum CloudJSONValue: Decodable {
    case object([String: CloudJSONValue])
    case array([CloudJSONValue])
    case string(String)
    case integer(Int64)
    case number(Double)
    case bool(Bool)
    case null

    init(from decoder: Decoder) throws {
        let single = try decoder.singleValueContainer()
        if single.decodeNil() { self = .null; return }
        if let value = try? single.decode(Bool.self) { self = .bool(value); return }
        if let value = try? single.decode(Int64.self) { self = .integer(value); return }
        if let value = try? single.decode(Double.self) { self = .number(value); return }
        if let value = try? single.decode(String.self) { self = .string(value); return }
        if var values = try? decoder.unkeyedContainer() {
            var result: [CloudJSONValue] = []
            while !values.isAtEnd { result.append(try values.decode(CloudJSONValue.self)) }
            self = .array(result)
            return
        }
        if let values = try? decoder.container(keyedBy: CloudJSONDynamicCodingKey.self) {
            var result: [String: CloudJSONValue] = [:]
            for key in values.allKeys { result[key.stringValue] = try values.decode(CloudJSONValue.self, forKey: key) }
            self = .object(result)
            return
        }
        throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "unsupported Cloud JSON value"))
    }
}

private struct CloudJSONDynamicCodingKey: CodingKey {
    let stringValue: String
    let intValue: Int? = nil
    init?(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { return nil }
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
    let goalId: String?
    let jobId: String?
    let executionRunId: String?
    let repositoryBindingId: String
    let leaseId: String
    let expectedEpoch: Int
    let expectedFencingToken: Int
    let expectedLeaseDigest: String
    let terminalProofDigest: String
    let candidateContentDigest: String?
    let canonicalHead: String
    let changedPathsDigest: String
    let executionStatus: String?
    let testSummary: String?
    let buildSummary: String?
    let integrationCustodyRevision: Int?
}

private struct EngineeringExecutionJobClaimBody: Encodable {
    let workspaceId: String
    let sessionId: String
    let deviceId: String
    let includeUnstartedRecovery: Bool?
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
    let changedPaths: [String]?
    let changedPathsDigest: String
    let terminalProofDigest: String
    let candidateContentDigest: String?
    let testSummary: String?
    let buildSummary: String?
    let failureReason: String?
    let workspaceObservation: DesktopExecutionOwnerProtocolV2.WorkspaceObservation?
}

private struct AcceptedCandidateEscrowAuthorityComposeBody: Encodable {
    let workspaceId: String
    let executionRunId: String
    let terminalProofDigest: String
    let changedPaths: [String]
    let files: [AcceptedCandidateEscrowFileIdentityV1]
    let idempotencyKey: String
}

final class CloudDeviceClient: CloudDeviceClientTraceConfigurable, DesktopReadonlyCapabilityIssuanceCloudAPI, DesktopMaterialAuthorizationCloudAPI, DesktopMaterialApprovalCloudAPI, DesktopWriterLeaseAuthorityCloudAPI, DesktopDispatchedRunReconciliationCloudAPI, DesktopExecutionRunRecoveryCloudAPI, DesktopEngineeringExecutionJobCloudAPI, DesktopCandidateVerifierCloudAPI, DesktopCandidateIntegrityEvidenceCloudAPI, DesktopAcc2ShadowAttemptCloudAPI, DesktopWorkspaceAdminGoalAuthorityReadbackCloudAPI, @unchecked Sendable {
    private static let desktopOAuthRedirectURI = "com.planloop.desktop://oauth/callback"
    private static let maximumGoalClaimGraphReadbackBytes = 256 * 1024
    private let baseURL: URL
    private let session: URLSession
    private let noRedirectDelegate: CloudNoRedirectSessionDelegate?
    private let identity: any DeviceProofSigner
    private let logger = Logger(subsystem: "com.planloop.desktop", category: "cloud-device")
    private var traceHandler: (@Sendable (CloudDeviceClientTraceEvent) -> Void)?

    init(
        baseURL: URL,
        session: URLSession? = nil,
        identity: any DeviceProofSigner = DeviceIdentityStore(),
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
    }

    func setTraceHandler(_ handler: (@Sendable (CloudDeviceClientTraceEvent) -> Void)?) {
        traceHandler = handler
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
            scopes: ["openid", "offline_access"],
            pkceMethod: "S256",
            redirectUri: Self.desktopOAuthRedirectURI,
        )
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
        try await enroll(
            accessToken: accessToken,
            deviceId: deviceId,
            organizationId: organizationId,
            workspaceId: workspaceId,
            membershipId: membershipId,
            idempotencyKey: idempotencyKey,
            challengeId: challengeId,
            nonce: nonce,
            issuedAt: issuedAt,
            proofSigner: nil,
        )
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
        proofSigner: (any AsyncDeviceProofSigner)?,
    ) async throws -> EnrollmentResponse {
        let request: URLRequest
        if let proofSigner {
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
                identity: proofSigner,
            )
        } else if let asyncIdentity = identity as? any AsyncDeviceProofSigner {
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
        try await postControlSession(
            accessToken: accessToken,
            body: ControlSessionBody(
                deviceId: deviceId,
                workspaceId: workspaceId,
                projectRef: projectRef,
                expectedSessionId: nil,
            ),
        )
    }

    func resumeControlSession(
        accessToken: String,
        deviceId: String,
        workspaceId: String,
        projectRef: String,
        expectedSessionId: String,
    ) async throws -> ControlSessionResponse {
        guard UUID(uuidString: expectedSessionId) != nil else {
            throw CloudDeviceClientError.invalidResponse
        }
        let response = try await postControlSession(
            accessToken: accessToken,
            body: ControlSessionBody(
                deviceId: deviceId,
                workspaceId: workspaceId,
                projectRef: projectRef,
                expectedSessionId: expectedSessionId,
            ),
        )
        guard response.sessionId.caseInsensitiveCompare(expectedSessionId) == .orderedSame else {
            throw CloudDeviceClientError.invalidResponse
        }
        return response
    }

    private func postControlSession(
        accessToken: String,
        body: ControlSessionBody,
    ) async throws -> ControlSessionResponse {
        var request = bearerRequest(path: "v1/control-sessions", accessToken: accessToken)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(body)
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

    func listPendingMaterialOperations(
        accessToken: String,
        context: MaterialApprovalCloudContext,
    ) async throws -> [PendingMaterialOperationEvent] {
        try validateMaterialApprovalContext(context)
        var components = URLComponents(
            url: materialOperationEventsURL(context: context, eventId: nil, action: nil),
            resolvingAgainstBaseURL: false,
        )
        components?.queryItems = [
            URLQueryItem(name: "sessionId", value: context.sessionId),
            URLQueryItem(name: "deviceId", value: context.deviceId),
        ]
        guard let url = components?.url else { throw CloudDeviceClientError.invalidResponse }
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        let response: CloudMaterialOperationEventListDTO = try await execute(
            request,
            operation: .materialOperationEventList,
            redactingCredential: accessToken,
        )
        guard response.source == "CLOUD_AUTHORITATIVE",
              response.events.allSatisfy({ Self.event($0, matches: context) }) else {
            throw CloudDeviceClientError.invalidResponse
        }
        return response.events
    }

    func createPendingMaterialOperation(
        accessToken: String,
        context: MaterialApprovalCloudContext,
        proposal: MaterialOperationProposal,
    ) async throws -> PendingMaterialOperationEvent {
        try validateMaterialApprovalContext(context)
        guard !proposal.targetDescription.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !proposal.scopeDescription.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !proposal.planDescription.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              [proposal.targetDescription, proposal.scopeDescription, proposal.planDescription].allSatisfy({ $0.count <= 2_048 }) else {
            throw CloudDeviceClientError.invalidResponse
        }
        let url = materialOperationEventsURL(context: context, eventId: nil, action: nil)
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        request.httpBody = try JSONEncoder().encode(CloudMaterialOperationEventRequestBody(
            sessionId: context.sessionId,
            deviceId: context.deviceId,
            repositoryId: context.repositoryId,
            goalId: context.goalId,
            operation: proposal.operation.rawValue,
            authorityRevision: context.authorityRevision,
            targetDescription: proposal.targetDescription,
            scopeDescription: proposal.scopeDescription,
            planDescription: proposal.planDescription,
        ))
        let event: PendingMaterialOperationEvent = try await execute(
            request,
            operation: .materialOperationEventCreate,
            redactingCredential: accessToken,
        )
        guard Self.event(event, matches: context),
              event.operation == proposal.operation,
              event.targetDescription == proposal.targetDescription,
              event.scopeDescription == proposal.scopeDescription,
              event.planDescription == proposal.planDescription else {
            throw CloudDeviceClientError.invalidResponse
        }
        return event
    }

    func approveMaterialOperation(
        accessToken: String,
        context: MaterialApprovalCloudContext,
        event: PendingMaterialOperationEvent,
    ) async throws -> OwnerCapabilityProtocolV1.MaterialAuthorizationGrant {
        try validateMaterialApprovalContext(context)
        guard Self.event(event, matches: context) else { throw CloudDeviceClientError.invalidResponse }
        let url = materialOperationEventsURL(context: context, eventId: event.eventId, action: "approve")
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        request.httpBody = try JSONEncoder().encode(CloudMaterialOperationEventApprovalBody(event: event))
        let dto: CloudMaterialAuthorizationGrantDTO = try await execute(
            request,
            operation: .materialOperationEventApprove,
            redactingCredential: accessToken,
        )
        return try projectMaterialAuthorizationGrant(dto, owner: Self.ownerContext(context), expectation: Self.expectation(event))
    }

    func readMaterialAuthorization(
        accessToken: String,
        context: MaterialApprovalCloudContext,
        event: PendingMaterialOperationEvent,
    ) async throws -> OwnerCapabilityProtocolV1.MaterialAuthorizationGrant? {
        try validateMaterialApprovalContext(context)
        guard Self.event(event, matches: context) else { throw CloudDeviceClientError.invalidResponse }
        let url = materialOperationEventsURL(context: context, eventId: event.eventId, action: "authorization")
        var components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        components?.queryItems = [
            URLQueryItem(name: "sessionId", value: context.sessionId),
            URLQueryItem(name: "deviceId", value: context.deviceId),
        ]
        guard let resolvedURL = components?.url else { throw CloudDeviceClientError.invalidResponse }
        var request = URLRequest(url: resolvedURL)
        request.httpMethod = "GET"
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        let dto: CloudMaterialAuthorizationGrantDTO
        do {
            dto = try await execute(
                request,
                operation: .materialAuthorizationOwnerRead,
                redactingCredential: accessToken,
            )
        } catch CloudDeviceClientError.rejectedWithCode(404, "MATERIAL_AUTHORIZATION_NOT_FOUND") {
            return nil
        }
        return try projectMaterialAuthorizationGrant(dto, owner: Self.ownerContext(context), expectation: Self.expectation(event))
    }

    func cancelMaterialOperation(
        accessToken: String,
        context: MaterialApprovalCloudContext,
        event: PendingMaterialOperationEvent,
    ) async throws {
        try validateMaterialApprovalContext(context)
        guard Self.event(event, matches: context) else { throw CloudDeviceClientError.invalidResponse }
        let url = materialOperationEventsURL(context: context, eventId: event.eventId, action: "cancel")
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        request.httpBody = try JSONEncoder().encode(CloudMaterialOperationEventSessionBody(sessionId: context.sessionId, deviceId: context.deviceId))
        let _: CloudMaterialOperationEventCancelDTO = try await execute(
            request,
            operation: .materialOperationEventCancel,
            redactingCredential: accessToken,
        )
    }

    func revokeMaterialAuthorization(
        accessToken: String,
        context: MaterialApprovalCloudContext,
        event: PendingMaterialOperationEvent,
        reason: String,
    ) async throws -> OwnerCapabilityProtocolV1.MaterialAuthorizationGrant {
        try validateMaterialApprovalContext(context)
        guard Self.event(event, matches: context),
              !reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              reason.count <= 256 else {
            throw CloudDeviceClientError.invalidResponse
        }
        let url = materialOperationEventsURL(context: context, eventId: event.eventId, action: "revoke")
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        request.httpBody = try JSONEncoder().encode(CloudMaterialOperationEventRevokeBody(
            sessionId: context.sessionId,
            deviceId: context.deviceId,
            reason: reason,
        ))
        let dto: CloudMaterialAuthorizationGrantDTO = try await execute(
            request,
            operation: .materialAuthorizationOwnerRevoke,
            redactingCredential: accessToken,
        )
        return try projectMaterialAuthorizationGrant(dto, owner: Self.ownerContext(context), expectation: Self.expectation(event))
    }

    func fetchCandidateVerifierAuthority(
        capability: DesktopReadonlyCapabilityGrant,
        jobId: String,
        executionRunId: String,
    ) async throws -> CandidateVerifierCloudAuthorityV1 {
        guard capability.scope == .readonlyFilesystem, capability.expiresAt > Date(),
              [capability.sessionId, jobId, executionRunId].allSatisfy({ UUID(uuidString: $0) != nil }),
              isBoundedOpaqueValue(capability.token, maximumUTF8Length: 4_096),
              var components = URLComponents(url: baseURL.appendingPathComponent("v1/control-capabilities/goal-repo-bindings/current/\(capability.sessionId)/candidate-verifier"), resolvingAgainstBaseURL: false) else {
            throw CloudDeviceClientError.invalidResponse
        }
        components.queryItems = [URLQueryItem(name: "jobId", value: jobId), URLQueryItem(name: "executionRunId", value: executionRunId)]
        guard let url = components.url else { throw CloudDeviceClientError.invalidResponse }
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("Bearer \(capability.token)", forHTTPHeaderField: "Authorization")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        let response: CandidateVerifierCloudAuthorityV1 = try await execute(request, operation: .candidateVerifierAuthority, redactingCredential: capability.token)
        guard response.sessionId == capability.sessionId, response.jobId == jobId, response.executionRunId == executionRunId else {
            throw CloudDeviceClientError.invalidResponse
        }
        return response
    }

    func prepareCandidateIntegrityEvidence(facts: CandidateIntegrityEvidenceFactsV1) async throws -> PreparedCandidateIntegrityEvidenceRequestV1 {
        guard facts.isValid, facts.isFresh(now: Date()) else { throw CloudDeviceClientError.invalidResponse }
        let bytes = try facts.canonicalBytes()
        let signature: String
        if let signer = identity as? any AsyncDeviceProofSigner { signature = try await signer.signAsync(bytes) }
        else { signature = try identity.sign(bytes) }
        let envelope = CandidateIntegrityEvidenceEnvelopeV1(schemaVersion: 1, purpose: CandidateIntegrityEvidenceFactsV1.purpose, facts: facts, signature: signature)
        let prepared = PreparedCandidateIntegrityEvidenceRequestV1(envelope: envelope, encodedBody: try JSONEncoder().encode(envelope))
        guard prepared.isValid() else { throw CloudDeviceClientError.invalidResponse }
        return prepared
    }

    func submitCandidateIntegrityEvidence(request prepared: PreparedCandidateIntegrityEvidenceRequestV1) async throws -> CandidateIntegrityEvidenceCloudReceiptV1 {
        guard prepared.isValid() else { throw CloudDeviceClientError.invalidResponse }
        var request = URLRequest(url: baseURL.appendingPathComponent("v1/goals/\(prepared.envelope.facts.goalId)/candidate-integrity-evidence"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        if let approvalDigest = prepared.expectedApprovalDigest {
            request.setValue("\"\(approvalDigest)\"", forHTTPHeaderField: "If-Match")
        }
        request.httpBody = prepared.encodedBody
        let receipt: CandidateIntegrityEvidenceCloudReceiptV1 = try await execute(request, operation: .candidateIntegrityEvidence)
        guard receipt.matches(prepared.envelope.facts),
              prepared.expectedApprovalDigest.map({ $0 == receipt.approvalDigest }) ?? true else {
            throw CloudDeviceClientError.invalidResponse
        }
        return receipt
    }

    func renewWriterLease(
        accessToken: String,
        request requestBody: DesktopWriterLeaseRenewalRequest,
    ) async throws -> DesktopWriterLeaseCustodyReadback {
        guard UUID(uuidString: requestBody.organizationId) != nil,
              UUID(uuidString: requestBody.workspaceId) != nil,
              UUID(uuidString: requestBody.sessionId) != nil,
              UUID(uuidString: requestBody.deviceId) != nil,
              UUID(uuidString: requestBody.goalId) != nil,
              UUID(uuidString: requestBody.goalVersionId) != nil,
              UUID(uuidString: requestBody.repositoryId) != nil,
              UUID(uuidString: requestBody.repositoryBindingId) != nil,
              UUID(uuidString: requestBody.jobId) != nil,
              UUID(uuidString: requestBody.executionRunId) != nil,
              requestBody.leaseId.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$", options: .regularExpression) != nil,
              requestBody.expectedEpoch > 0, requestBody.expectedFencingToken > 0,
              requestBody.locationRevision > 0,
              requestBody.locationPathDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              isBoundedOpaqueValue(accessToken, maximumUTF8Length: 4_096) else {
            throw CloudDeviceClientError.invalidResponse
        }

        let requestId = UUID().uuidString.lowercased()
        let nonce = UUID().uuidString.lowercased()
        let issuedAtFormatter = ISO8601DateFormatter()
        issuedAtFormatter.timeZone = TimeZone(secondsFromGMT: 0)
        issuedAtFormatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let issuedAt = issuedAtFormatter.string(from: Date())
        let facts = DesktopWriterLeaseRenewalProofFactsV1(
            organizationId: requestBody.organizationId,
            workspaceId: requestBody.workspaceId,
            sessionId: requestBody.sessionId,
            deviceId: requestBody.deviceId,
            goalId: requestBody.goalId,
            goalVersionId: requestBody.goalVersionId,
            repositoryId: requestBody.repositoryId,
            repositoryBindingId: requestBody.repositoryBindingId,
            jobId: requestBody.jobId,
            executionRunId: requestBody.executionRunId,
            leaseId: requestBody.leaseId,
            expectedEpoch: requestBody.expectedEpoch,
            expectedFencingToken: requestBody.expectedFencingToken,
            expectedExpiresAt: requestBody.expectedExpiresAt,
            expectedRenewBy: requestBody.expectedRenewBy,
            requestId: requestId,
            nonce: nonce,
            issuedAt: issuedAt,
            locationRevision: requestBody.locationRevision,
            locationPathDigest: requestBody.locationPathDigest,
        )
        let proofBytes = ProviderContractV11.writerLeaseRenewalProofV1Bytes(facts: facts)
        let signature: String
        if let asyncIdentity = identity as? any AsyncDeviceProofSigner {
            signature = try await asyncIdentity.signAsync(proofBytes)
        } else {
            signature = try identity.sign(proofBytes)
        }
        guard signature.range(of: "^[A-Za-z0-9_-]{86}$", options: .regularExpression) != nil else {
            throw CloudDeviceClientError.invalidResponse
        }
        let deviceProof = DesktopWriterLeaseRenewalDeviceProofV1(
            requestId: requestId,
            nonce: nonce,
            issuedAt: issuedAt,
            locationRevision: requestBody.locationRevision,
            locationPathDigest: requestBody.locationPathDigest,
            deviceKeySignature: signature,
        )
        let wireBody = DesktopWriterLeaseRenewalWireRequestV1(request: requestBody, deviceProof: deviceProof)
        var urlRequest = URLRequest(url: baseURL.appendingPathComponent("v1/writer-leases/renew"))
        urlRequest.httpMethod = "POST"
        urlRequest.setValue("application/json", forHTTPHeaderField: "Content-Type")
        urlRequest.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        urlRequest.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        urlRequest.httpBody = try JSONEncoder().encode(wireBody)
        return try await execute(urlRequest, operation: .writerLeaseRenewal, redactingCredential: accessToken)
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

    func fetchDispatchedRunReconciliation(
        accessToken: String,
        workspaceId: String,
        sessionId: String,
        jobId: String,
        executionRunId: String,
    ) async throws -> DesktopDispatchedRunReconciliationReadback {
        guard [workspaceId, sessionId, jobId, executionRunId].allSatisfy({ UUID(uuidString: $0) != nil }),
              isBoundedOpaqueValue(accessToken, maximumUTF8Length: 4_096),
              var components = URLComponents(
                url: baseURL.appendingPathComponent("v1/engineering-execution-jobs/\(jobId)/recovery-readback"),
                resolvingAgainstBaseURL: false,
              ) else {
            throw CloudDeviceClientError.invalidResponse
        }
        components.queryItems = [
            URLQueryItem(name: "workspaceId", value: workspaceId),
            URLQueryItem(name: "sessionId", value: sessionId),
            URLQueryItem(name: "executionRunId", value: executionRunId),
            URLQueryItem(name: "mode", value: "dispatched-reconciliation"),
        ]
        guard let url = components.url else { throw CloudDeviceClientError.invalidResponse }
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        let readback: DesktopDispatchedRunReconciliationReadback = try await execute(
            request,
            operation: .dispatchedRunReconciliation,
            redactingCredential: accessToken,
        )
        guard readback.isValid, readback.sessionId == sessionId, readback.jobId == jobId,
              readback.executionRunId == executionRunId else {
            throw CloudDeviceClientError.invalidResponse
        }
        return readback
    }

    func fetchExecutionRunRecovery(
        accessToken: String,
        workspaceId: String,
        sessionId: String,
        jobId: String,
        executionRunId: String,
    ) async throws -> DesktopExecutionRunRecoveryReadback {
        guard [workspaceId, sessionId, jobId, executionRunId].allSatisfy({ UUID(uuidString: $0) != nil }),
              isBoundedOpaqueValue(accessToken, maximumUTF8Length: 4_096),
              var components = URLComponents(
                url: baseURL.appendingPathComponent("v1/engineering-execution-jobs/\(jobId)/recovery-readback"),
                resolvingAgainstBaseURL: false,
              ) else {
            throw CloudDeviceClientError.invalidResponse
        }
        components.queryItems = [
            URLQueryItem(name: "workspaceId", value: workspaceId),
            URLQueryItem(name: "sessionId", value: sessionId),
            URLQueryItem(name: "executionRunId", value: executionRunId),
        ]
        guard let url = components.url else { throw CloudDeviceClientError.invalidResponse }
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        let readback: DesktopExecutionRunRecoveryReadback = try await execute(
            request,
            operation: .executionRunRecovery,
            redactingCredential: accessToken,
        )
        guard readback.contractVersion == 1, readback.messageType == "execution.run.recovery.readback",
              readback.status == "RECOVERABLE", !readback.executionAuthority,
              !readback.automaticContinuation, readback.noRunOrLeaseCreated,
              readback.identity.workspaceId == workspaceId, readback.identity.sessionId == sessionId,
              readback.job.jobId == jobId, readback.job.executionRunId == executionRunId,
              readback.admission.executionRunId == executionRunId,
              readback.admission.engineeringExecutionJobId == jobId,
              let original = readback.originalRepositoryObservation,
              original.isValid, let dispatchPaths = readback.automaticDispatchPaths,
              !dispatchPaths.isEmpty,
              DesktopTrustedExecutionPathSelection.canonicalSubset(dispatchPaths, of: readback.admission.writerLease.allowedRelativePaths) == dispatchPaths else {
            throw CloudDeviceClientError.invalidResponse
        }
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let date = formatter.date(from: readback.observedAt)
        guard let date, date <= Date(), Date().timeIntervalSince(date) <= 30 else {
            throw CloudDeviceClientError.invalidResponse
        }
        return readback
    }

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
    ) async throws -> DesktopWriterLeaseCustodyReadback {
        let validExecutionStatus = executionStatus.map { ["completed", "interrupted", "failed", "cancelled"].contains($0) } ?? false
        guard UUID(uuidString: workspaceId) != nil,
              repositoryBindingId.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$", options: .regularExpression) != nil,
              leaseId.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$", options: .regularExpression) != nil,
              expectedEpoch > 0, expectedFencingToken > 0,
              expectedLeaseDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              terminalProofDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              (candidateContentDigest == nil || candidateContentDigest?.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil),
              canonicalHead.range(of: "^(?:[a-f0-9]{40}|[a-f0-9]{64})$", options: .regularExpression) != nil,
              changedPathsDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              validExecutionStatus,
              [testSummary, buildSummary].allSatisfy({ $0 == nil || (!$0!.isEmpty && $0!.utf8.count <= 512) }),
              isBoundedOpaqueValue(accessToken, maximumUTF8Length: 4_096) else {
            throw CloudDeviceClientError.invalidResponse
        }
        let body = WriterLeaseTerminalReleaseBody(
            workspaceId: workspaceId,
            goalId: nil,
            jobId: nil,
            executionRunId: nil,
            repositoryBindingId: repositoryBindingId,
            leaseId: leaseId,
            expectedEpoch: expectedEpoch,
            expectedFencingToken: expectedFencingToken,
            expectedLeaseDigest: expectedLeaseDigest,
            terminalProofDigest: terminalProofDigest,
            candidateContentDigest: candidateContentDigest,
            canonicalHead: canonicalHead,
            changedPathsDigest: changedPathsDigest,
            executionStatus: executionStatus,
            testSummary: testSummary,
            buildSummary: buildSummary,
            integrationCustodyRevision: nil,
        )
        var request = URLRequest(url: baseURL.appendingPathComponent("v1/writer-leases/terminal"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        request.httpBody = try JSONEncoder().encode(body)
        return try await execute(request, operation: .writerLeaseTerminal, redactingCredential: accessToken)
    }

    func closeNoChangeWriterLease(
        accessToken: String,
        facts: WriterLeaseNoChangeObservationFactsV1,
    ) async throws -> DesktopWriterLeaseCustodyReadback {
        let status = facts.sourceStatus
        let changedPathsDigest = try WriterLeaseNoChangeObservationV1Producer.pathDigest(field: "changedPaths", paths: status.changedPaths)
        let generatedMetadataPathsDigest = try WriterLeaseNoChangeObservationV1Producer.pathDigest(field: "generatedMetadataPaths", paths: status.generatedMetadataPaths)
        let untrackedPathsDigest = try WriterLeaseNoChangeObservationV1Producer.pathDigest(field: "untrackedPaths", paths: status.untrackedPaths)
        let ignoredPathsDigest = try WriterLeaseNoChangeObservationV1Producer.pathDigest(field: "ignoredPaths", paths: status.ignoredPaths)
        guard isBoundedOpaqueValue(accessToken, maximumUTF8Length: 4_096),
              [facts.organizationId, facts.workspaceId, facts.sessionId, facts.deviceId, facts.repositoryId, facts.goalId,
               facts.goalVersionId, facts.engineeringExecutionJobId, facts.executionRunId].allSatisfy({ UUID(uuidString: $0) != nil }),
              facts.intentId.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$", options: .regularExpression) != nil,
              facts.repositoryBindingId.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$", options: .regularExpression) != nil,
              facts.writerLeaseId.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$", options: .regularExpression) != nil,
              facts.requestId.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$", options: .regularExpression) != nil,
              facts.nonce.range(of: "^[A-Za-z0-9_-]{8,256}$", options: .regularExpression) != nil,
              facts.branch.range(of: "^[A-Za-z0-9._/-]{1,255}$", options: .regularExpression) != nil,
              facts.head.range(of: "^(?:[a-f0-9]{40}|[a-f0-9]{64})$", options: .regularExpression) != nil,
              facts.expectedHead.caseInsensitiveCompare(facts.head) == .orderedSame,
              facts.statusDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              facts.terminalStatus == "completed",
              facts.writerEpoch > 0, facts.writerFencingToken > 0,
              facts.worktreeIdentity.pathDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              facts.worktreeIdentity.device.range(of: "^[0-9]{1,32}$", options: .regularExpression) != nil,
              facts.worktreeIdentity.inode.range(of: "^[0-9]{1,32}$", options: .regularExpression) != nil,
              facts.worktreeIdentity.locationRevision > 0,
              facts.writerLeaseDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              facts.terminalProofDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              facts.terminalChangedPathsDigest == changedPathsDigest,
              status.gitStatusOutputDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              status.submoduleStatusDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              status.indexState == "EMPTY", status.worktreeState == "CLEAN", status.changedPaths.isEmpty,
              status.changedPathsDigest == changedPathsDigest,
              status.generatedMetadataPaths.count <= 4_096,
              status.generatedMetadataPathsDigest == generatedMetadataPathsDigest,
              status.untrackedState == "NONE", status.untrackedPaths.isEmpty,
              status.untrackedPathsDigest == untrackedPathsDigest,
              status.ignoredPaths.count <= 4_096,
              status.ignoredPathsDigest == ignoredPathsDigest,
              status.submoduleState == "CLEAN",
              (try? WriterLeaseNoChangeObservationV1Producer.statusDigest(status)) == facts.statusDigest else {
            throw CloudDeviceClientError.invalidResponse
        }
        let bytes = ProviderContractV11.writerLeaseNoChangeObservationV1Bytes(facts: facts)
        let signature: String
        if let asyncIdentity = identity as? any AsyncDeviceProofSigner {
            signature = try await asyncIdentity.signAsync(bytes)
        } else {
            signature = try identity.sign(bytes)
        }
        guard signature.range(of: "^[A-Za-z0-9_-]{86}$", options: .regularExpression) != nil else {
            throw CloudDeviceClientError.invalidResponse
        }
        let envelope = WriterLeaseNoChangeObservationRequestV1(
            requestVersion: 1,
            purpose: "WRITER_LEASE_NO_CHANGE_OBSERVATION",
            facts: facts,
            signature: signature,
        )
        let body = try JSONEncoder().encode(envelope)
        guard body.count <= 512_000,
              let goalId = UUID(uuidString: facts.goalId)?.uuidString.lowercased() else {
            throw CloudDeviceClientError.invalidResponse
        }
        var request = bearerRequest(
            path: "v1/goals/\(goalId)/writer-lease/no-change-closures",
            accessToken: accessToken,
        )
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        request.httpBody = body
        let response: WriterLeaseNoChangeClosureHTTPResponseV1
        do {
            response = try await execute(
                request,
                operation: .writerLeaseNoChangeClosure,
                requestID: facts.requestId,
                redactingCredential: accessToken,
            )
        } catch {
            let retryableCloudFailure = (error as? CloudDeviceClientError).map { ($0.statusCode ?? 0) >= 500 } ?? false
            guard retryableCloudFailure || error is URLError else { throw error }
            // The exact same signed body is replayed. Cloud atomically commits
            // nonce, closure, fencing, and Goal custody, so a rolled-back
            // failure or a lost success response converges on one receipt.
            response = try await execute(
                request,
                operation: .writerLeaseNoChangeClosure,
                requestID: facts.requestId,
                redactingCredential: accessToken,
            )
        }
        guard let closureProjection = response.closure.noChangeClosure,
              case let .object(custodyFields) = response.custody,
              case let .string(custodyMode)? = custodyFields["mode"], custodyMode == "NO_SOURCE_CHANGE",
              case let .string(custodyGoalId)? = custodyFields["goalId"], custodyGoalId.caseInsensitiveCompare(facts.goalId) == .orderedSame,
              case let .string(custodyBindingId)? = custodyFields["repositoryBindingId"], custodyBindingId.caseInsensitiveCompare(facts.repositoryBindingId) == .orderedSame,
              case let .string(custodyEventId)? = custodyFields["writerLeaseAuditEventId"],
              case let .object(evaluation)? = custodyFields["evaluation"],
              case let .string(evaluationEventId)? = evaluation["closureEventId"],
              case let .string(evaluationClosureDigest)? = evaluation["closureDigest"],
              case let .string(evaluationTerminalEventId)? = evaluation["terminalAuditEventId"],
              case let .string(evaluationTerminalEventDigest)? = evaluation["terminalEventDigest"],
              case let .string(evaluationTerminalProofDigest)? = evaluation["terminalProofDigest"],
              case let .string(evaluationObservationDigest)? = evaluation["observationDigest"],
              case let .string(evaluationRequestId)? = evaluation["requestId"],
              case let .string(evaluationRequestDigest)? = evaluation["requestDigest"],
              case let .string(evaluationWriterLeaseId)? = evaluation["writerLeaseId"],
              case let .string(evaluationWriterLeaseDigest)? = evaluation["writerLeaseDigest"],
              case let .string(evaluationJobId)? = evaluation["jobId"],
              case let .string(evaluationRunId)? = evaluation["executionRunId"],
              case let .string(evaluationRepositoryId)? = evaluation["repositoryId"],
              case let .string(evaluationGoalVersionId)? = evaluation["goalVersionId"],
              case let .string(evaluationBaselineHead)? = evaluation["baselineHead"],
              case let .number(evaluationSchemaVersion)? = evaluation["schemaVersion"],
              case let .number(evaluationEpoch)? = evaluation["writerEpoch"],
              case let .number(evaluationFencingToken)? = evaluation["writerFencingToken"] else {
            throw CloudDeviceClientError.invalidResponse
        }
        func custodyNumber(_ name: String) -> Int? {
            guard case let .number(number)? = custodyFields[name], number.rounded() == number else { return nil }
            return Int(number)
        }
        guard case let .object(custodyFields) = response.custody,
              response.closure.repositoryBindingId == facts.repositoryBindingId,
              response.closure.resolutionStatus == .fenced,
              response.closure.writerAuthority == .released,
              response.closure.reason == .noChangeClosed,
              response.closure.nextGoalAdmission == .allowedAfterFreshBaseline,
              let lease = response.closure.lease,
              lease.leaseId == facts.writerLeaseId,
              lease.executionRunId == facts.executionRunId,
              lease.epoch == facts.writerEpoch,
              lease.fencingToken == facts.writerFencingToken,
              response.closure.currentEpoch ?? 0 > facts.writerEpoch,
              response.closure.currentFencingToken ?? 0 > facts.writerFencingToken,
              closureProjection.requestId == facts.requestId,
              closureProjection.terminalProofDigest == facts.terminalProofDigest,
              custodyEventId == closureProjection.eventId,
              evaluationEventId == closureProjection.eventId,
              evaluationClosureDigest == closureProjection.closureDigest,
              evaluationTerminalEventId == closureProjection.terminalAuditEventId,
              evaluationTerminalEventDigest == closureProjection.terminalEventDigest,
              evaluationTerminalProofDigest == closureProjection.terminalProofDigest,
              evaluationObservationDigest == closureProjection.observationDigest,
              evaluationRequestId == closureProjection.requestId,
              evaluationRequestDigest == closureProjection.requestDigest,
              evaluationWriterLeaseId == facts.writerLeaseId,
              Int(evaluationEpoch) == facts.writerEpoch,
              Int(evaluationFencingToken) == facts.writerFencingToken,
              evaluationWriterLeaseDigest == facts.writerLeaseDigest,
              evaluationJobId == facts.engineeringExecutionJobId,
              evaluationRunId == facts.executionRunId,
              evaluationRepositoryId == facts.repositoryId,
              evaluationGoalVersionId == facts.goalVersionId,
              evaluationBaselineHead.caseInsensitiveCompare(facts.expectedHead) == .orderedSame,
              Int(evaluationSchemaVersion) == 2,
              let custodyRevision = custodyNumber("revision"), custodyRevision > 0,
              custodyNumber("currentRevision") == custodyRevision,
              case let .string(identityDigest)? = custodyFields["identityDigest"], identityDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
            throw CloudDeviceClientError.invalidResponse
        }
        return response.closure
    }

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
    ) async throws -> DesktopWriterLeaseCustodyReadback {
        let validExecutionStatus = executionStatus.map { ["completed", "interrupted", "failed", "cancelled"].contains($0) } ?? true
        guard UUID(uuidString: workspaceId) != nil,
              UUID(uuidString: goalId) != nil,
              UUID(uuidString: jobId) != nil,
              UUID(uuidString: executionRunId) != nil,
              repositoryBindingId.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$", options: .regularExpression) != nil,
              leaseId.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$", options: .regularExpression) != nil,
              expectedEpoch > 0, expectedFencingToken > 0,
              integrationCustodyRevision > 0,
              expectedLeaseDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              terminalProofDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              (candidateContentDigest == nil || candidateContentDigest?.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil),
              canonicalHead.range(of: "^(?:[a-f0-9]{40}|[a-f0-9]{64})$", options: .regularExpression) != nil,
              changedPathsDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              validExecutionStatus,
              [testSummary, buildSummary].allSatisfy({ $0 == nil || (!$0!.isEmpty && $0!.utf8.count <= 512) }),
              isBoundedOpaqueValue(accessToken, maximumUTF8Length: 4_096) else {
            throw CloudDeviceClientError.invalidResponse
        }
        let body = WriterLeaseTerminalReleaseBody(
            workspaceId: workspaceId,
            goalId: goalId,
            jobId: jobId,
            executionRunId: executionRunId,
            repositoryBindingId: repositoryBindingId,
            leaseId: leaseId,
            expectedEpoch: expectedEpoch,
            expectedFencingToken: expectedFencingToken,
            expectedLeaseDigest: expectedLeaseDigest,
            terminalProofDigest: terminalProofDigest,
            candidateContentDigest: candidateContentDigest,
            canonicalHead: canonicalHead,
            changedPathsDigest: changedPathsDigest,
            executionStatus: executionStatus,
            testSummary: testSummary,
            buildSummary: buildSummary,
            integrationCustodyRevision: integrationCustodyRevision,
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
        try await claimEngineeringExecutionJob(
            accessToken: accessToken, workspaceId: workspaceId, sessionId: sessionId, deviceId: deviceId,
            includeUnstartedRecovery: false,
        )
    }

    func claimEngineeringExecutionJob(
        accessToken: String,
        workspaceId: String,
        sessionId: String,
        deviceId: String,
        includeUnstartedRecovery: Bool,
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
            includeUnstartedRecovery: includeUnstartedRecovery ? true : nil,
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
              job.isInitialClaim || (includeUnstartedRecovery && job.isUnstartedRecoveryCandidate),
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
        candidateContentDigest: String?,
        testSummary: String?,
        buildSummary: String?,
        failureReason: String?,
        workspaceObservation: DesktopExecutionOwnerProtocolV2.WorkspaceObservation?,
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
              (candidateContentDigest == nil || candidateContentDigest?.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil),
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
            changedPaths: status == "COMPLETED"
                && candidateContentDigest == nil
                && changedPathsDigest.caseInsensitiveCompare(ProviderContractV11.payloadDigest(canonicalJSON: "{\"changedPaths\":[]}")) == .orderedSame
                ? []
                : nil,
            changedPathsDigest: changedPathsDigest,
            terminalProofDigest: terminalProofDigest,
            candidateContentDigest: candidateContentDigest,
            testSummary: testSummary,
            buildSummary: buildSummary,
            failureReason: failureReason,
            workspaceObservation: workspaceObservation,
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

    func fetchEngineeringExecutionPmAcceptance(
        accessToken: String,
        workspaceId: String,
        jobId: String,
        executionRunId: String,
    ) async throws -> EngineeringExecutionPmAcceptanceReadback? {
        guard UUID(uuidString: workspaceId) != nil,
              UUID(uuidString: jobId) != nil,
              UUID(uuidString: executionRunId) != nil,
              isBoundedOpaqueValue(accessToken, maximumUTF8Length: 4_096),
              var components = URLComponents(
                  url: baseURL.appendingPathComponent("v1/engineering-execution-jobs/\(jobId)/pm-acceptance"),
                  resolvingAgainstBaseURL: false,
              ) else {
            throw CloudDeviceClientError.invalidResponse
        }
        components.queryItems = [
            URLQueryItem(name: "workspaceId", value: workspaceId),
            URLQueryItem(name: "executionRunId", value: executionRunId),
        ]
        guard let url = components.url else { throw CloudDeviceClientError.invalidResponse }
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        let response: EngineeringExecutionPmAcceptanceReadback? = try await execute(
            request,
            operation: .engineeringExecutionPmAcceptanceReadback,
            redactingCredential: accessToken,
        )
        guard let response else { return nil }
        let candidateIdentityIsValid: Bool
        switch (response.reviewedCandidate.escrowDigest, response.reviewedCandidate.candidateContentDigest) {
        case let (.some(escrow), .none):
            candidateIdentityIsValid = escrow.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil
        case let (.none, .some(candidate)):
            candidateIdentityIsValid = candidate.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil
        default:
            candidateIdentityIsValid = false
        }
        let digests = [response.terminalProofDigest, response.decisionDigest,
                       response.reviewedCandidate.diffSha256, response.reviewedCandidate.changedPathsDigest]
        let commitPattern = "^(?:[a-f0-9]{40}|[a-f0-9]{64})$"
        let timestampFormatter = ISO8601DateFormatter()
        timestampFormatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let claimCeilings = [
            "NO_LOCAL_REPO_CLAIM", "IDENTIFIED_ONLY", "PARTIAL_REPO_EVIDENCE",
            "FRESH_REPO_EVIDENCE", "VERIFIED_EVIDENCE", "EXECUTION_EVIDENCE",
        ]
        let acceptanceCeilingIsValid = response.acceptedClaimCeiling.map(claimCeilings.contains) ?? false
        let decisionCeilingIsValid = response.decision == "NOT_ACCEPTED"
            ? response.acceptedClaimCeiling == nil
            : acceptanceCeilingIsValid
        guard UUID(uuidString: response.id) != nil,
              UUID(uuidString: response.organizationId) != nil,
              response.workspaceId == workspaceId,
              response.jobId == jobId,
              response.executionRunId == executionRunId,
              UUID(uuidString: response.goalId) != nil,
              UUID(uuidString: response.goalVersionId) != nil,
              UUID(uuidString: response.repositoryBindingId) != nil,
              UUID(uuidString: response.repositoryId) != nil,
              UUID(uuidString: response.deviceId) != nil,
              UUID(uuidString: response.auditEventId) != nil,
              ["ACCEPTED", "ACCEPTED_WITH_DECLARED_LIMITS", "NOT_ACCEPTED"].contains(response.decision),
              decisionCeilingIsValid,
              candidateIdentityIsValid,
              digests.allSatisfy({ $0.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil }),
              response.reviewedCandidate.custodyRevision > 0,
              response.reviewedCandidate.baselineCommit.range(of: commitPattern, options: .regularExpression) != nil,
              timestampFormatter.date(from: response.decidedAt) != nil else {
            throw CloudDeviceClientError.invalidResponse
        }
        return response
    }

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
        guard UUID(uuidString: workspaceId) != nil,
              UUID(uuidString: jobId) != nil,
              UUID(uuidString: executionRunId) != nil,
              terminalProofDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              !changedPaths.isEmpty,
              changedPaths.count <= 2_048,
              changedPaths.count == files.count,
              Set(changedPaths).count == changedPaths.count,
              !idempotencyKey.isEmpty,
              idempotencyKey.utf8.count <= 256,
              idempotencyKey == idempotencyKey.trimmingCharacters(in: .whitespacesAndNewlines),
              isBoundedOpaqueValue(accessToken, maximumUTF8Length: 4_096),
              changedPaths.enumerated().allSatisfy({ index, path in
                  path == files[index].path
                      && Self.isSafeEscrowRelativePath(path)
                      && files[index].byteLength >= 0
                      && files[index].sha256.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil
              }),
              var components = URLComponents(
                  url: baseURL.appendingPathComponent("v1/engineering-execution-jobs/\(jobId)/accepted-candidate-escrow"),
                  resolvingAgainstBaseURL: false,
              ) else {
            throw CloudDeviceClientError.invalidResponse
        }
        var totalFileBytes = 0
        for file in files {
            guard file.byteLength <= 32 * 1024 * 1024 - totalFileBytes else {
                throw CloudDeviceClientError.invalidResponse
            }
            totalFileBytes += file.byteLength
        }
        components.queryItems = nil
        guard let url = components.url else { throw CloudDeviceClientError.invalidResponse }
        let body = AcceptedCandidateEscrowAuthorityComposeBody(
            workspaceId: workspaceId,
            executionRunId: executionRunId,
            terminalProofDigest: terminalProofDigest.lowercased(),
            changedPaths: changedPaths,
            files: files,
            idempotencyKey: idempotencyKey,
        )
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.httpBody = try JSONEncoder().encode(body)
        let response: AcceptedCandidateEscrowAuthorityReadback = try await execute(
            request,
            operation: .acceptedCandidateEscrowAuthorityCompose,
            redactingCredential: accessToken,
        )
        guard Self.isValidAcceptedCandidateEscrowAuthorityReadback(
            response,
            workspaceId: workspaceId,
            jobId: jobId,
            executionRunId: executionRunId,
            terminalProofDigest: terminalProofDigest,
        ) else {
            throw CloudDeviceClientError.invalidResponse
        }
        return response
    }

    func fetchAcceptedCandidateEscrowAuthority(
        accessToken: String,
        workspaceId: String,
        jobId: String,
        executionRunId: String,
    ) async throws -> AcceptedCandidateEscrowAuthorityReadback? {
        guard UUID(uuidString: workspaceId) != nil,
              UUID(uuidString: jobId) != nil,
              UUID(uuidString: executionRunId) != nil,
              isBoundedOpaqueValue(accessToken, maximumUTF8Length: 4_096),
              var components = URLComponents(
                  url: baseURL.appendingPathComponent("v1/engineering-execution-jobs/\(jobId)/accepted-candidate-escrow"),
                  resolvingAgainstBaseURL: false,
              ) else {
            throw CloudDeviceClientError.invalidResponse
        }
        components.queryItems = [
            URLQueryItem(name: "workspaceId", value: workspaceId),
            URLQueryItem(name: "executionRunId", value: executionRunId),
        ]
        guard let url = components.url else { throw CloudDeviceClientError.invalidResponse }
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        let response: AcceptedCandidateEscrowAuthorityReadback = try await execute(
            request,
            operation: .acceptedCandidateEscrowAuthorityReadback,
            redactingCredential: accessToken,
        )
        guard Self.isValidAcceptedCandidateEscrowAuthorityReadback(
            response,
            workspaceId: workspaceId,
            jobId: jobId,
            executionRunId: executionRunId,
            terminalProofDigest: nil,
        ) else {
            throw CloudDeviceClientError.invalidResponse
        }
        return response
    }

    func fetchExternalDurableEscrowAdmission(
        accessToken: String,
        workspaceId: String,
        jobId: String,
        executionRunId: String,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) async throws -> CloudVerifiedExternalDurableEscrowAdmissionV1? {
        guard UUID(uuidString: workspaceId) != nil,
              UUID(uuidString: jobId) != nil,
              UUID(uuidString: executionRunId) != nil,
              isBoundedOpaqueValue(accessToken, maximumUTF8Length: 4_096),
              terminalContext.isValid,
              workspaceId == terminalContext.workspaceId,
              jobId == terminalContext.engineeringExecutionJobId,
              executionRunId == terminalContext.executionRunId,
              acceptedAuthority.durableEscrowProven == false,
              acceptedAuthority.manifest.durableEscrowProven == false,
              var components = URLComponents(
                  url: baseURL.appendingPathComponent("v1/engineering-execution-jobs/\(jobId)/external-durable-escrow-admission"),
                  resolvingAgainstBaseURL: false,
              ) else {
            throw CloudDeviceClientError.invalidResponse
        }
        components.queryItems = [
            URLQueryItem(name: "workspaceId", value: workspaceId),
            URLQueryItem(name: "executionRunId", value: executionRunId),
        ]
        guard let url = components.url else { throw CloudDeviceClientError.invalidResponse }
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")

        let response: ExternalDurableEscrowAdmissionV1Readback
        do {
            response = try await execute(
                request,
                operation: .externalDurableEscrowAdmissionReadback,
                redactingCredential: accessToken,
            )
        } catch CloudDeviceClientError.rejectedWithCode(404, "EXTERNAL_DURABLE_ESCROW_ADMISSION_NOT_FOUND") {
            return nil
        }
        guard response.matches(acceptedAuthority: acceptedAuthority, terminalContext: terminalContext) else {
            throw CloudDeviceClientError.invalidResponse
        }
        return CloudVerifiedExternalDurableEscrowAdmissionV1(projection: response)
    }

    private static func isValidAcceptedCandidateEscrowAuthorityReadback(
        _ response: AcceptedCandidateEscrowAuthorityReadback,
        workspaceId: String,
        jobId: String,
        executionRunId: String,
        terminalProofDigest: String?,
    ) -> Bool {
        let digestPattern = "^[a-f0-9]{64}$"
        let uuidFields = [response.id, response.organizationId, response.workspaceId, response.goalId,
                          response.goalVersionId, response.repositoryBindingId, response.repositoryId,
                          response.deviceId, response.jobId, response.executionRunId, response.pmAcceptanceId,
                          response.auditEventId]
        let digestFields = [response.terminalProofDigest, response.candidateContentDigest,
                            response.acceptedDiffSha256, response.changedPathsDigest,
                            response.reviewEvidenceSetDigest, response.verifierEvidenceDigest,
                            response.pmAcceptanceDigest, response.acceptedEscrowDigest,
                            response.requestDigest, response.manifest.escrowDigest,
                            response.manifest.terminalProofDigest, response.manifest.candidateContentDigest,
                            response.manifest.acceptedDiffSha256, response.manifest.changedPathsDigest,
                            response.manifest.reviewEvidenceSetDigest, response.manifest.verifierEvidenceDigest,
                            response.manifest.pmAcceptanceDigest]
        let commitPattern = "^(?:[a-f0-9]{40}|[a-f0-9]{64})$"
        guard uuidFields.allSatisfy({ UUID(uuidString: $0) != nil }),
              response.workspaceId == workspaceId,
              response.jobId == jobId,
              response.executionRunId == executionRunId,
              terminalProofDigest.map({ response.terminalProofDigest.caseInsensitiveCompare($0) == .orderedSame }) ?? true,
              digestFields.allSatisfy({ $0.range(of: digestPattern, options: .regularExpression) != nil }),
              response.custodyRevision > 0,
              response.baselineCommit.range(of: commitPattern, options: .regularExpression) != nil,
              response.manifest.schemaVersion == 2,
              response.manifest.status == "ACCEPTED",
              response.durableEscrowProven == false,
              response.manifest.durableEscrowProven == false,
              response.manifest.candidateIdentityPreserved,
              response.manifest.exactBytesRecovered,
              response.acceptedEscrowDigest == response.manifest.escrowDigest,
              response.organizationId == response.manifest.organizationId,
              response.workspaceId == response.manifest.workspaceId,
              response.goalId == response.manifest.goalId,
              response.goalVersionId == response.manifest.goalVersionId,
              response.repositoryBindingId == response.manifest.repositoryBindingId,
              response.repositoryId == response.manifest.repositoryId,
              response.deviceId == response.manifest.deviceId,
              response.jobId == response.manifest.jobId,
              response.executionRunId == response.manifest.executionRunId,
              response.terminalProofDigest == response.manifest.terminalProofDigest,
              response.candidateContentDigest == response.manifest.candidateContentDigest,
              response.custodyRevision == response.manifest.custodyRevision,
              response.baselineCommit == response.manifest.baselineCommit,
              response.acceptedDiffSha256 == response.manifest.acceptedDiffSha256,
              response.changedPathsDigest == response.manifest.changedPathsDigest,
              response.reviewEvidenceSetDigest == response.manifest.reviewEvidenceSetDigest,
              response.verifierEvidenceDigest == response.manifest.verifierEvidenceDigest,
              response.pmAcceptanceDigest == response.manifest.pmAcceptanceDigest,
              response.manifest.changedPaths.count == response.manifest.files.count,
              response.manifest.changedPaths.count <= 2_048,
              Set(response.manifest.changedPaths).count == response.manifest.changedPaths.count,
              response.manifest.files.enumerated().allSatisfy({ index, file in
                  index < response.manifest.changedPaths.count
                      && file.path == response.manifest.changedPaths[index]
                      && file.byteLength >= 0
                      && file.path == file.path.precomposedStringWithCanonicalMapping
                      && file.path == file.path.trimmingCharacters(in: .whitespacesAndNewlines)
                      && file.sha256.range(of: digestPattern, options: .regularExpression) != nil
              }) else {
            return false
        }
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.date(from: response.createdAt) != nil
    }

    private static func isSafeEscrowRelativePath(_ path: String) -> Bool {
        guard !path.isEmpty,
              path == path.precomposedStringWithCanonicalMapping,
              path == path.trimmingCharacters(in: .whitespacesAndNewlines),
              path.utf8.count <= 512,
              !path.hasPrefix("/"),
              !path.contains("\\"),
              !path.contains("\0"),
              path != ".git",
              !path.hasPrefix(".git/") else { return false }
        return path.split(separator: "/", omittingEmptySubsequences: false)
            .allSatisfy { !$0.isEmpty && $0 != "." && $0 != ".." }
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
            unstartedRecovery: v2Context.unstartedRecovery,
        )
        guard let repositoryObservation = DesktopExecutionAdmissionRepositoryObservation(facts: facts) else {
            throw CloudDeviceClientError.invalidResponse
        }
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
            unstartedRecovery: v2Context.unstartedRecovery,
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
            repositoryObservation: repositoryObservation,
        )
    }

    func approveInitialExecutionScope(
        accessToken: String,
        workspaceId: String,
        job: EngineeringExecutionJobClaim,
        allowedRelativePaths: [String],
        action: String,
    ) async throws -> DesktopExecutionScopeApprovalReadback {
        struct Plan: Encodable {
            let schema = "planloop.execution-plan"
            let version = 2
            let operationClass = "SOURCE_MUTATION"
            let action: String
        }
        struct Body: Encodable {
            let workspaceId: String
            let goalVersionId: String
            let repositoryBindingId: String
            let firstExecutionJobId: String
            let planPayload: Plan
            let allowedRelativePaths: [String]
        }
        guard UUID(uuidString: job.goalId) != nil,
              let paths = DesktopTrustedExecutionPathSelection.canonicalExactSubset(allowedRelativePaths, of: job.requestedPaths),
              !action.isEmpty, action.utf16.count <= 512, action.rangeOfCharacter(from: .controlCharacters) == nil,
              isBoundedOpaqueValue(accessToken, maximumUTF8Length: 4_096) else {
            throw CloudDeviceClientError.invalidResponse
        }
        var request = bearerRequest(path: "v1/goals/\(job.goalId)/execution-scope-approvals", accessToken: accessToken)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        request.httpBody = try JSONEncoder().encode(Body(
            workspaceId: workspaceId,
            goalVersionId: job.goalVersionId,
            repositoryBindingId: job.repositoryBindingId,
            firstExecutionJobId: job.jobId,
            planPayload: Plan(action: action),
            allowedRelativePaths: paths,
        ))
        return try await execute(request, operation: .executionScopeApproval, redactingCredential: accessToken)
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

    /// Signs raw local custody facts for the dedicated custody purpose. This
    /// proves only that the enrolled device signed these facts; Cloud remains
    /// responsible for joining them to Job, PM, Evidence and WriterLease state.
    func prepareGoalGitCustodyObservationV2(
        facts: GoalGitCustodyObservationV2Facts,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        activeLease: DesktopWriterLeaseCustodyReadback,
        externalDurableAdmission: CloudVerifiedExternalDurableEscrowAdmissionV1,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) async throws -> PreparedGoalGitCustodyObservationV2Request {
        guard terminalContext.v2ObservationBlocker() == nil, terminalContext.hasV2CompanionEvidence,
              facts.readObservationAnchors == terminalContext.readObservationAnchors,
              (try? GoalGitCustodyObservationV2FactsProducer.produce(
                v1: facts.v1, terminalContext: terminalContext, activeLease: activeLease,
                acceptedAuthority: acceptedAuthority,
              )) == facts,
              facts.writerWorktreeIdentity == terminalContext.workspaceObservation?.workspaceIdentity,
              Self.isValidGoalGitCustodyObservation(facts.v1),
              externalDurableAdmission.authorizes(facts: facts.v1, acceptedAuthority: acceptedAuthority, terminalContext: terminalContext) else {
            throw CloudDeviceClientError.invalidResponse
        }
        return try await signGoalGitCustodyObservationV2(facts)
    }

    func prepareGoalGitCustodyPostPushObservationV2(
        facts: GoalGitCustodyObservationV2Facts,
        original: GoalGitCustodyObservationV2Facts,
        readback: GoalGitCustodyPostCommitReadbackV1,
        anchors: DesktopMCPReadObservationAnchorsV2,
        activeLease: DesktopWriterLeaseCustodyReadback,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        externalDurableAdmission: CloudVerifiedExternalDurableEscrowAdmissionV1,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) async throws -> PreparedGoalGitCustodyObservationV2Request {
        guard let expected = try? GoalGitCustodyObservationV2FactsProducer.producePostPush(
            original: original, observed: facts.v1, readback: readback, anchors: anchors,
            activeLease: activeLease, acceptedAuthority: acceptedAuthority, terminalContext: terminalContext,
        ), expected == facts,
              externalDurableAdmission.authorizes(facts: facts.v1, acceptedAuthority: acceptedAuthority, terminalContext: terminalContext)
        else { throw CloudDeviceClientError.invalidResponse }
        return try await signGoalGitCustodyObservationV2(facts)
    }

    private func signGoalGitCustodyObservationV2(
        _ facts: GoalGitCustodyObservationV2Facts,
    ) async throws -> PreparedGoalGitCustodyObservationV2Request {
        let bytes = facts.canonicalBytes
        let signature: String
        if let asyncIdentity = identity as? any AsyncDeviceProofSigner {
            signature = try await asyncIdentity.signAsync(bytes)
        } else {
            signature = try identity.sign(bytes)
        }
        guard signature.range(of: "^[A-Za-z0-9_-]{86}$", options: .regularExpression) != nil else {
            throw CloudDeviceClientError.invalidResponse
        }
        let body = try JSONEncoder().encode(GoalGitCustodyObservationV2Request(facts: facts, signature: signature))
        guard body.count <= 2_000_000 else { throw CloudDeviceClientError.invalidResponse }
        return PreparedGoalGitCustodyObservationV2Request(
            goalId: facts.v1.goalId, requestId: facts.v1.requestId, encodedBody: body,
            canonicalDigest: SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined(),
        )
    }

    func submitGoalGitCustodyObservationV2(
        _ prepared: PreparedGoalGitCustodyObservationV2Request,
        facts: GoalGitCustodyObservationV2Facts,
    ) async throws -> GoalGitCustodyObservationCloudReadback {
        guard prepared.matches(facts), UUID(uuidString: prepared.goalId) != nil else {
            throw CloudDeviceClientError.invalidResponse
        }
        let url = baseURL.appendingPathComponent("v2").appendingPathComponent("goals")
            .appendingPathComponent(prepared.goalId.lowercased()).appendingPathComponent("git-custody")
            .appendingPathComponent("observations")
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        request.httpBody = prepared.encodedBody
        let receipt: GoalGitCustodyObservationCloudReadback = try await execute(
            request, operation: .goalGitCustodyObservationV2, requestID: prepared.requestId,
        )
        guard UUID(uuidString: receipt.custodyId) != nil, UUID(uuidString: receipt.revisionId) != nil,
              receipt.revision > 0, !receipt.state.isEmpty,
              receipt.decisionDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
            throw CloudDeviceClientError.invalidResponse
        }
        return receipt
    }

    func prepareGoalGitCustodyObservation(
        facts: GoalGitCustodyObservationV1Facts,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback?,
        externalDurableAdmission: CloudVerifiedExternalDurableEscrowAdmissionV1?,
        terminalContext: DesktopVerifiedTerminalExecutionContext?,
    ) async throws -> PreparedGoalGitCustodyObservationRequest {
        guard let acceptedAuthority, let externalDurableAdmission, let terminalContext else {
            throw CloudDeviceClientError.invalidResponse
        }
        // Check Cloud's external durability readback and its exact E2 authority
        // binding before touching the device signer. The 0031 readback currently
        // has no such admission and therefore fails closed here.
        guard Self.isValidGoalGitCustodyObservation(facts),
              externalDurableAdmission.authorizes(
                facts: facts,
                acceptedAuthority: acceptedAuthority,
                terminalContext: terminalContext,
              ) else {
            throw CloudDeviceClientError.invalidResponse
        }
        let bytes = ProviderContractV11.goalGitCustodyObservationV1Bytes(facts: facts)
        let signature: String
        if let asyncIdentity = identity as? any AsyncDeviceProofSigner {
            signature = try await asyncIdentity.signAsync(bytes)
        } else {
            signature = try identity.sign(bytes)
        }
        guard signature.range(of: "^[A-Za-z0-9_-]{86}$", options: .regularExpression) != nil else {
            throw CloudDeviceClientError.invalidResponse
        }
        let request = GoalGitCustodyObservationV1Request(
            requestVersion: 1,
            purpose: "GOAL_GIT_CUSTODY_OBSERVATION",
            facts: facts,
            signature: signature,
        )
        return PreparedGoalGitCustodyObservationRequest(
            goalId: facts.goalId.lowercased(),
            requestId: facts.requestId,
            encodedBody: try JSONEncoder().encode(request),
            externalDurableAdmissionDigest: externalDurableAdmission.durabilityProvenanceDigest,
        )
    }

    /// Submits the exact signed request without a human bearer. The route is
    /// authorized by the purpose-bound device signature, active session, and
    /// Desktop lease, so no credential is copied into the Companion channel.
    func submitGoalGitCustodyObservation(
        _ preparedRequest: PreparedGoalGitCustodyObservationRequest,
    ) async throws -> GoalGitCustodyObservationCloudReadback {
        guard UUID(uuidString: preparedRequest.goalId) != nil,
              !preparedRequest.requestId.isEmpty,
              preparedRequest.encodedBody.count <= 2_000_000,
              preparedRequest.externalDurableAdmissionDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
            throw CloudDeviceClientError.invalidResponse
        }
        let requestURL = baseURL
            .appendingPathComponent("v1")
            .appendingPathComponent("goals")
            .appendingPathComponent(preparedRequest.goalId.lowercased())
            .appendingPathComponent("git-custody")
            .appendingPathComponent("observations")
        var request = URLRequest(url: requestURL)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        request.httpBody = preparedRequest.encodedBody
        let result: GoalGitCustodyObservationCloudReadback = try await execute(
            request,
            operation: .goalGitCustodyObservation,
            requestID: preparedRequest.requestId,
        )
        guard UUID(uuidString: result.custodyId) != nil,
              UUID(uuidString: result.revisionId) != nil,
              result.revision > 0,
              !result.state.isEmpty,
              result.decisionDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
            throw CloudDeviceClientError.invalidResponse
        }
        return result
    }

    func fetchGoalGitCustodyV2IntegrationReceipt(
        accessToken: String,
        receipt: GoalGitCustodyObservationCloudReadback,
        prepared: PreparedGoalGitCustodyObservationV2Request,
        facts: GoalGitCustodyObservationV2Facts,
        context: DesktopVerifiedTerminalExecutionContext,
    ) async throws -> CloudVerifiedGoalGitCustodyIntegrationReceiptV1 {
        guard isBoundedOpaqueValue(accessToken, maximumUTF8Length: 4_096),
              UUID(uuidString: context.goalId) != nil, receipt.state == "INTEGRATION_PROVEN",
              prepared.matches(facts), context.v2ObservationBlocker() == nil,
              var components = URLComponents(url: baseURL.appendingPathComponent("v1/goals/\(context.goalId.lowercased())/git-custody"), resolvingAgainstBaseURL: false)
        else { throw CloudDeviceClientError.invalidResponse }
        components.queryItems = [URLQueryItem(name: "workspaceId", value: context.workspaceId.lowercased()),
                                 URLQueryItem(name: "custodyId", value: receipt.custodyId.lowercased()),
                                 URLQueryItem(name: "revision", value: String(receipt.revision))]
        guard let url = components.url else { throw CloudDeviceClientError.invalidResponse }
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        let readback: GoalGitCustodyCurrentCloudReadbackV2 = try await execute(
            request, operation: .goalGitCustodyReadback, redactingCredential: accessToken,
        )
        guard readback.matchesIntegrationReceipt(receipt, prepared: prepared, facts: facts, context: context) else {
            throw CloudDeviceClientError.invalidResponse
        }
        return CloudVerifiedGoalGitCustodyIntegrationReceiptV1(v2Projection: readback)
    }

    /// Read-only Cloud current-revision verification for the exact V2 signed
    /// request. The permit is process-local and expires after 15 seconds.
    func fetchGoalGitCustodyV2CommitAdmission(
        accessToken: String,
        receipt: GoalGitCustodyObservationCloudReadback,
        prepared: PreparedGoalGitCustodyObservationV2Request,
        facts: GoalGitCustodyObservationV2Facts,
        context: DesktopVerifiedTerminalExecutionContext,
    ) async throws -> GoalGitCustodyCommitActionAdmissionV1 {
        guard isBoundedOpaqueValue(accessToken, maximumUTF8Length: 4_096),
              UUID(uuidString: context.goalId) != nil, receipt.state == "COMMIT_ELIGIBLE",
              prepared.matches(facts), context.v2ObservationBlocker() == nil,
              var components = URLComponents(url: baseURL.appendingPathComponent("v1/goals/\(context.goalId.lowercased())/git-custody"), resolvingAgainstBaseURL: false) else {
            throw CloudDeviceClientError.invalidResponse
        }
        components.queryItems = [URLQueryItem(name: "workspaceId", value: context.workspaceId.lowercased()),
                                 URLQueryItem(name: "custodyId", value: receipt.custodyId.lowercased()),
                                 URLQueryItem(name: "revision", value: String(receipt.revision))]
        guard let url = components.url else { throw CloudDeviceClientError.invalidResponse }
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        let readback: GoalGitCustodyCurrentCloudReadbackV2 = try await execute(
            request, operation: .goalGitCustodyReadback, redactingCredential: accessToken,
        )
        guard readback.matchesCommitReceipt(receipt, prepared: prepared, facts: facts, context: context),
              let binding = readback.signedObservationBinding else { throw CloudDeviceClientError.invalidResponse }
        return GoalGitCustodyCommitActionAdmissionV1(context: context, readback: readback, binding: binding, facts: facts.v1)
    }

    /// Reads the current Cloud custody revision for the exact persisted receipt.
    /// The returned opaque value exists only after Cloud confirms the same
    /// current revision, the exact device-signed request, and COMMIT_ELIGIBLE.
    /// It is never persisted and does not execute a Git operation.
    func fetchGoalGitCustodyCurrentReadback(
        accessToken: String,
        workspaceId: String,
        goalId: String,
        receipt: GoalGitCustodyObservationCloudReadback,
        preparedRequest: PreparedGoalGitCustodyObservationRequest,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) async throws -> CloudVerifiedGoalGitCustodyCurrentReadbackV1 {
        guard isBoundedOpaqueValue(accessToken, maximumUTF8Length: 4_096),
              UUID(uuidString: workspaceId) != nil,
              UUID(uuidString: goalId) != nil,
              terminalContext.isValid,
              receipt.state == "COMMIT_ELIGIBLE",
              UUID(uuidString: receipt.custodyId) != nil,
              UUID(uuidString: receipt.revisionId) != nil,
              receipt.revision > 0,
              receipt.decisionDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              preparedRequest.goalId.caseInsensitiveCompare(goalId) == .orderedSame,
              !preparedRequest.requestId.isEmpty,
              var components = URLComponents(
                  url: baseURL.appendingPathComponent("v1/goals/\(goalId.lowercased())/git-custody"),
                  resolvingAgainstBaseURL: false,
              ) else {
            throw CloudDeviceClientError.invalidResponse
        }
        components.queryItems = [
            URLQueryItem(name: "workspaceId", value: workspaceId.lowercased()),
            URLQueryItem(name: "custodyId", value: receipt.custodyId.lowercased()),
            URLQueryItem(name: "revision", value: String(receipt.revision)),
        ]
        guard let url = components.url else { throw CloudDeviceClientError.invalidResponse }
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        let readback: GoalGitCustodyCurrentCloudReadbackV1 = try await execute(
            request,
            operation: .goalGitCustodyReadback,
            redactingCredential: accessToken,
        )
        guard readback.exactlyMatchesCurrentReceipt(
            receipt,
            preparedRequest: preparedRequest,
            terminalContext: terminalContext,
        ) else {
            throw CloudDeviceClientError.invalidResponse
        }
        return CloudVerifiedGoalGitCustodyCurrentReadbackV1(projection: readback)
    }

    /// Re-reads the exact latest post-push custody revision from authenticated
    /// Cloud and returns a non-forgeable integration-receipt wrapper only when
    /// the persisted signed observation and Cloud evaluation both prove
    /// INTEGRATION_PROVEN. No revision from Companion is accepted here.
    func fetchGoalGitCustodyIntegrationReceipt(
        accessToken: String,
        workspaceId: String,
        goalId: String,
        receipt: GoalGitCustodyObservationCloudReadback,
        preparedRequest: PreparedGoalGitCustodyObservationRequest,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) async throws -> CloudVerifiedGoalGitCustodyIntegrationReceiptV1 {
        guard isBoundedOpaqueValue(accessToken, maximumUTF8Length: 4_096),
              UUID(uuidString: workspaceId) != nil,
              UUID(uuidString: goalId) != nil,
              terminalContext.isValid,
              receipt.state == "INTEGRATION_PROVEN",
              UUID(uuidString: receipt.custodyId) != nil,
              UUID(uuidString: receipt.revisionId) != nil,
              receipt.revision > 0,
              receipt.decisionDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              preparedRequest.goalId.caseInsensitiveCompare(goalId) == .orderedSame,
              !preparedRequest.requestId.isEmpty,
              var components = URLComponents(
                  url: baseURL.appendingPathComponent("v1/goals/\(goalId.lowercased())/git-custody"),
                  resolvingAgainstBaseURL: false,
              ) else {
            throw CloudDeviceClientError.invalidResponse
        }
        components.queryItems = [
            URLQueryItem(name: "workspaceId", value: workspaceId.lowercased()),
            URLQueryItem(name: "custodyId", value: receipt.custodyId.lowercased()),
            URLQueryItem(name: "revision", value: String(receipt.revision)),
        ]
        guard let url = components.url else { throw CloudDeviceClientError.invalidResponse }
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        let readback: GoalGitCustodyCurrentCloudReadbackV1 = try await execute(
            request,
            operation: .goalGitCustodyReadback,
            redactingCredential: accessToken,
        )
        guard readback.exactlyMatchesIntegrationReceipt(
            receipt,
            preparedRequest: preparedRequest,
            terminalContext: terminalContext,
        ) else {
            throw CloudDeviceClientError.invalidResponse
        }
        return CloudVerifiedGoalGitCustodyIntegrationReceiptV1(projection: readback)
    }

    /// Reads a short-lived push grant only from the authenticated Cloud route.
    /// This creates an in-memory opaque value; it performs no Git operation and
    /// does not push or persist the grant.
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
        guard isBoundedOpaqueValue(accessToken, maximumUTF8Length: 4_096),
              UUID(uuidString: workspaceId) != nil,
              UUID(uuidString: goalId) != nil,
              terminalContext.isValid,
              receipt.state == "COMMITTED",
              UUID(uuidString: receipt.custodyId) != nil,
              UUID(uuidString: receipt.revisionId) != nil,
              receipt.revision > 0,
              receipt.decisionDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              preparedRequest.goalId.caseInsensitiveCompare(goalId) == .orderedSame,
              preparedRequest.requestId == facts.requestId,
              var components = URLComponents(
                  url: baseURL.appendingPathComponent("v1/goals/\(goalId.lowercased())/git-custody/push-authority"),
                  resolvingAgainstBaseURL: false,
              ) else {
            throw CloudDeviceClientError.invalidResponse
        }
        components.queryItems = [
            URLQueryItem(name: "workspaceId", value: workspaceId.lowercased()),
            URLQueryItem(name: "custodyId", value: receipt.custodyId.lowercased()),
            URLQueryItem(name: "revision", value: String(receipt.revision)),
        ]
        guard let url = components.url else { throw CloudDeviceClientError.invalidResponse }
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        let (readback, payload): (GoalGitCustodyPushAuthorityV1Readback, Data) = try await executeWithBody(
            request,
            operation: .goalGitCustodyPushAuthorityReadback,
            redactingCredential: accessToken,
        )
        guard GoalGitCustodyPushAuthorityV1Readback.hasExactContractShape(payload),
              readback.matches(
                receipt: receipt,
                preparedRequest: preparedRequest,
                facts: facts,
                acceptedAuthority: acceptedAuthority,
                terminalContext: terminalContext,
              ) else {
            throw CloudDeviceClientError.invalidResponse
        }
        return CloudVerifiedGoalGitCustodyPushAuthorityV1(projection: readback)
    }

    static func isValidGoalGitCustodyObservation(_ facts: GoalGitCustodyObservationV1Facts) -> Bool {
        let uuidFields = [facts.organizationId, facts.workspaceId, facts.sessionId, facts.deviceId, facts.repositoryId,
                          facts.goalId, facts.goalVersionId, facts.repositoryBindingId, facts.engineeringExecutionJobId, facts.executionRunId]
        let digestPattern = "^[a-f0-9]{64}$"
        let commitPattern = "^(?:[a-f0-9]{40}|[a-f0-9]{64})$"
        let observation = facts.observation
        let requiredDigests = [facts.statusDigest, facts.worktreeIdentity.pathDigest, facts.terminalProofDigest,
                               facts.escrowDigest, facts.diffSha256, facts.changedPathsDigest,
                               observation.changedPathsDigest, observation.currentCandidateBytesDigest, observation.escrowBytesDigest]
        let optionalDigests = [observation.worktreeStatusDigest, observation.escrowManifestDigest, observation.retirementReferenceDigest]
        let commits = [facts.head, facts.baselineCommit, facts.expectedCommitTreeOid, observation.currentHead, observation.canonicalHead, observation.remoteHead,
                       observation.committedSha, observation.commitTree, observation.expectedParent]
        let arrays = [observation.canonicalAncestors, observation.remoteAncestors, observation.uniqueCommits]
        let pathsValid = observation.changedPaths.count <= 2_048
            && Set(observation.changedPaths).count == observation.changedPaths.count
            && observation.changedPaths.allSatisfy { path in
                !path.isEmpty && path.utf8.count <= 512 && !path.hasPrefix("/") && !path.contains("//")
                    && !path.contains("\\") && path == path.precomposedStringWithCanonicalMapping
                    && path.split(separator: "/", omittingEmptySubsequences: false).allSatisfy { $0 != "." && $0 != ".." }
                    && path.unicodeScalars.allSatisfy { !CharacterSet.controlCharacters.contains($0) }
            }
        let iso8601 = ISO8601DateFormatter()
        let iso8601WithFractionalSeconds = ISO8601DateFormatter()
        iso8601WithFractionalSeconds.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let isISO8601Timestamp: (String) -> Bool = { value in
            iso8601.date(from: value) != nil || iso8601WithFractionalSeconds.date(from: value) != nil
        }
        let timestamp = isISO8601Timestamp(facts.issuedAt)
        return uuidFields.allSatisfy { UUID(uuidString: $0) != nil }
            && facts.intentId.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$", options: .regularExpression) != nil
            && facts.writerLeaseId.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$", options: .regularExpression) != nil
            && facts.requestId.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$", options: .regularExpression) != nil
            && facts.nonce.range(of: "^[A-Za-z0-9_-]{8,256}$", options: .regularExpression) != nil
            && timestamp
            && facts.branch.range(of: "^[A-Za-z0-9._/-]{1,255}$", options: .regularExpression) != nil
            && facts.custodyRevision > 0
            && facts.worktreeIdentity.locationRevision > 0
            && facts.worktreeIdentity.device.range(of: "^[0-9]{1,32}$", options: .regularExpression) != nil
            && facts.worktreeIdentity.inode.range(of: "^[0-9]{1,32}$", options: .regularExpression) != nil
            && requiredDigests.allSatisfy { $0.range(of: digestPattern, options: .regularExpression) != nil }
            && optionalDigests.allSatisfy { $0.map { $0.range(of: digestPattern, options: .regularExpression) != nil } ?? true }
            && commits.allSatisfy { $0.map { $0.range(of: commitPattern, options: .regularExpression) != nil } ?? true }
            && arrays.allSatisfy { values in values.count <= 256 && Set(values).count == values.count && values.allSatisfy { $0.range(of: commitPattern, options: .regularExpression) != nil } }
            && pathsValid
            && observation.changedPathsDigest.lowercased() == facts.changedPathsDigest.lowercased()
            && ["CLEAN", "DIRTY", "UNKNOWN"].contains(observation.worktreeState)
            && ["EMPTY", "CONTAMINATED", "UNKNOWN"].contains(observation.indexState)
            && ["EXTERNAL_DURABLE", "DISPOSABLE_WORKSPACE", "UNKNOWN"].contains(observation.escrowStorageClass)
            && ["PROVEN", "NOT_PROVEN", "UNKNOWN"].contains(observation.integrationContainment)
            && ["PROVEN", "NOT_PROVEN", "UNKNOWN"].contains(observation.remoteContainment)
            && [observation.remoteObservedAt, observation.retirementObservedAt].allSatisfy {
                $0.map(isISO8601Timestamp) ?? true
            }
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

    private func validateMaterialApprovalContext(_ context: MaterialApprovalCloudContext) throws {
        guard [
            context.organizationId, context.workspaceId, context.sessionId, context.deviceId,
            context.repositoryId, context.goalId,
        ].allSatisfy({ UUID(uuidString: $0) != nil }),
              context.authorityRevision > 0,
              context.authorityRevision <= Self.maximumSafeMaterialAuthorizationRevision else {
            throw CloudDeviceClientError.invalidResponse
        }
    }

    private static func event(_ event: PendingMaterialOperationEvent, matches context: MaterialApprovalCloudContext) -> Bool {
        event.source == .cloudAuthoritative
            && event.organizationId == context.organizationId.lowercased()
            && event.workspaceId == context.workspaceId.lowercased()
            && event.sessionId == context.sessionId.lowercased()
            && event.deviceId == context.deviceId.lowercased()
            && event.repositoryId == context.repositoryId.lowercased()
            && event.goalId == context.goalId.lowercased()
            && event.authorityRevision == context.authorityRevision
    }

    private static func ownerContext(_ context: MaterialApprovalCloudContext) -> DesktopMaterialAuthorizationOwnerContext {
        DesktopMaterialAuthorizationOwnerContext(
            organizationId: context.organizationId,
            workspaceId: context.workspaceId,
            sessionId: context.sessionId,
            deviceId: context.deviceId,
        )
    }

    private static func expectation(_ event: PendingMaterialOperationEvent) -> DesktopMaterialAuthorizationExpectation {
        DesktopMaterialAuthorizationExpectation(
            approvalRef: event.eventId,
            goalId: event.goalId,
            operation: event.operation.rawValue,
            scopeDigest: event.scopeDigest,
            targetDigest: event.targetDigest,
            planDigest: event.planDigest,
            authorityRevision: event.authorityRevision,
        )
    }

    private func materialOperationEventsURL(
        context: MaterialApprovalCloudContext,
        eventId: String?,
        action: String?,
    ) -> URL {
        var url = baseURL
            .appendingPathComponent("v1/admin/workspaces")
            .appendingPathComponent(context.workspaceId)
            .appendingPathComponent("material-operation-events")
        if let eventId { url.appendPathComponent(eventId) }
        if let action { url.appendPathComponent(action) }
        return url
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

    func isRegisteredDeviceActive(
        accessToken: String,
        deviceId: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
    ) async throws -> Bool {
        guard [deviceId, organizationId, workspaceId, membershipId].allSatisfy({ UUID(uuidString: $0) != nil }) else {
            throw CloudDeviceClientError.invalidResponse
        }
        let path = "v1/workspaces/\(workspaceId)/memberships/\(membershipId)/devices"
        guard var components = URLComponents(url: baseURL.appendingPathComponent(path), resolvingAgainstBaseURL: false) else {
            throw CloudDeviceClientError.invalidResponse
        }
        components.queryItems = [URLQueryItem(name: "organizationId", value: organizationId)]
        guard let url = components.url else { throw CloudDeviceClientError.invalidResponse }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
        request.httpMethod = "GET"
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        let response: DesktopDeviceListResponse = try await execute(request, redactingCredential: accessToken)
        let matches = response.devices.filter { $0.deviceId == deviceId }
        guard matches.count == 1, let device = matches.first else { return false }
        return device.organizationId == organizationId && device.workspaceId == workspaceId
            && device.membershipId == membershipId && device.status == "ACTIVE"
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
        try await submitRepositoryDeclaration(accessToken: accessToken, input: RepositoryDeclarationBody(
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
    }

    func attachInitialRepositoryLocation(accessToken: String, input: RepositoryDeclarationBody) async throws -> DeviceRepositoryDeclarationResponse {
        guard input.initialLocationOnly == true else { throw CloudDeviceClientError.invalidResponse }
        return try await submitRepositoryDeclaration(accessToken: accessToken, input: input)
    }

    private func submitRepositoryDeclaration(accessToken: String, input: RepositoryDeclarationBody) async throws -> DeviceRepositoryDeclarationResponse {
        var request = bearerRequest(path: "v1/repositories/declarations", accessToken: accessToken)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(input)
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

    func fetchGoalRepoBindingLocationHistory(
        accessToken: String,
        expectation: GoalRepoSessionBindingLocationHistoryExpectation,
    ) async throws -> GoalRepoSessionBindingLocationHistoryReadback {
        guard expectation.isValid,
              !accessToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw CloudDeviceClientError.invalidResponse
        }
        let envelope = try await fetchWorkspaceAdminGoalAuthorityReadback(
            accessToken: accessToken,
            sessionId: expectation.sessionId,
            workspaceId: expectation.workspaceId,
        )
        switch GoalRepoSessionBindingLocationHistoryReadback.projectCloudReadback(
            envelope,
            expected: expectation,
        ) {
        case .success(let projection):
            return projection
        case .failure(let reason):
            throw CloudDeviceClientError.goalRepoBindingReadbackProjectionRejected(reason.rawValue)
        }
    }

    func fetchWorkspaceAdminGoalAuthorityReadback(
        accessToken: String,
        sessionId: String,
        workspaceId: String,
    ) async throws -> GoalAuthorityLocationHistoryEnvelope {
        guard UUID(uuidString: sessionId) != nil,
              UUID(uuidString: workspaceId) != nil,
              !accessToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw CloudDeviceClientError.invalidResponse
        }
        var request = bearerRequest(
            path: "v1/admin/sessions/\(sessionId)/goal-authority-readback",
            accessToken: accessToken,
        )
        guard let requestURL = request.url,
              var components = URLComponents(url: requestURL, resolvingAgainstBaseURL: false) else {
            throw CloudDeviceClientError.invalidResponse
        }
        components.queryItems = [
            URLQueryItem(name: "workspaceId", value: workspaceId),
            URLQueryItem(name: "diagnostics", value: "1"),
        ]
        guard let url = components.url else { throw CloudDeviceClientError.invalidResponse }
        request.url = url
        request.httpMethod = "GET"
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        return try await execute(
            request,
            operation: .goalRepoBindingLocationHistory,
            redactingCredential: accessToken,
        )
    }

    func fetchCurrentGoalRepoBinding(
        accessToken: String,
        sessionId: String,
    ) async throws -> CurrentGoalRepoBindingReadback {
        guard UUID(uuidString: sessionId) != nil else { throw CloudDeviceClientError.invalidResponse }
        var request = bearerRequest(
            path: "v1/goal-repo-bindings/current/\(sessionId)",
            accessToken: accessToken,
        )
        request.httpMethod = "GET"
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        let response: CurrentGoalRepoBindingReadback = try await execute(
            request,
            operation: .currentGoalRepoBinding,
            redactingCredential: accessToken,
        )
        guard response.isValid(), response.sessionId == sessionId else {
            throw CloudDeviceClientError.invalidResponse
        }
        return response
    }

    func createGoalRepoBindingSuccessor(
        accessToken: String,
        input: GoalRepoBindingSuccessorRequest,
    ) async throws -> CurrentGoalRepoBindingReadback {
        let identifiers = [input.predecessorBindingId, input.workspaceId, input.sessionId, input.goalId, input.goalVersionId, input.repositoryId]
        guard identifiers.allSatisfy({ UUID(uuidString: $0) != nil }),
              input.expectedAuthorityRevision > 0,
              input.inheritedHead.range(of: "^[a-f0-9]{40}$", options: .regularExpression) != nil,
              input.inheritedStatusDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              !input.canonicalRemoteIdentity.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !input.branch.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw CloudDeviceClientError.invalidResponse
        }
        var request = bearerRequest(path: "v1/goal-repo-bindings", accessToken: accessToken)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        request.httpBody = try JSONEncoder().encode(input)
        let response: CurrentGoalRepoBindingReadback = try await execute(
            request,
            operation: .goalRepoBindingSuccessor,
            redactingCredential: accessToken,
        )
        guard response.isValid(),
              response.bindingId != input.predecessorBindingId,
              response.workspaceId == input.workspaceId,
              response.sessionId == input.sessionId,
              response.goalId == input.goalId,
              response.goalVersionId == input.goalVersionId,
              response.repositoryId == input.repositoryId,
              response.canonicalRemoteIdentity == input.canonicalRemoteIdentity,
              response.branch == input.branch,
              response.inheritedHead == input.inheritedHead,
              response.inheritedStatusDigest == input.inheritedStatusDigest,
              response.authorityRevision == input.expectedAuthorityRevision + 1 else {
            throw CloudDeviceClientError.invalidResponse
        }
        return response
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
              response.authorityKind == DeviceRepositoryBindingResponse.declaredAuthorityKind,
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
        let attestation = try signedProviderGoalAttestation(
            workspaceId: input.workspaceId,
            sessionId: input.sessionId,
            deviceId: input.deviceId,
            requestId: input.attestationRequestId,
            issuedAt: input.attestationIssuedAt,
            nonce: input.attestationNonce,
            providerReadback: providerReadback,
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
            includeCapabilityPolicyV2: input.includeCapabilityPolicyV2,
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

    func attestBoundProviderGoal(
        accessToken: String,
        workspaceId: String,
        sessionId: String,
        deviceId: String,
        readback: DesktopCodexGoalReadback,
    ) async throws -> ProviderGoalBindingAttestationWire {
        guard !accessToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              [workspaceId, sessionId, deviceId].allSatisfy({ UUID(uuidString: $0) != nil }),
              readback.matchesActiveProviderGoal(readback.providerGoalId),
              parseGenesisTimestamp(readback.observedAt) != nil else {
            throw CloudDeviceClientError.invalidResponse
        }
        let timestamp = ISO8601DateFormatter()
        timestamp.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let body = try signedProviderGoalAttestation(
            workspaceId: workspaceId, sessionId: sessionId, deviceId: deviceId,
            requestId: UUID().uuidString.lowercased(), issuedAt: timestamp.string(from: Date()),
            nonce: UUID().uuidString.lowercased(),
            providerReadback: ProviderGoalReadbackBody(
                providerGoalId: readback.providerGoalId, providerThreadId: readback.providerThreadId,
                objective: readback.objective, observedState: readback.observedState, observedAt: readback.observedAt,
                providerEvidenceDigest: readback.providerEvidenceDigest,
            ),
        )
        var request = bearerRequest(path: "v1/provider-goal-binding-attestations", accessToken: accessToken)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(body)
        let response: ProviderGoalBindingAttestationReadbackWire = try await execute(request, operation: .providerGoalAttestation)
        let attestation = response.attestation
        guard response.classification == "VALID", response.continueSameGoal,
              attestation.workspaceId == workspaceId, attestation.sessionId == sessionId, attestation.deviceId == deviceId,
              attestation.proofRequestId == body.requestId, attestation.proofIssuedAt == body.issuedAt,
              attestation.providerGoalId == readback.providerGoalId, attestation.providerThreadId == readback.providerThreadId,
              attestation.objective == readback.objective, attestation.observedState == readback.observedState,
              attestation.observedAt == readback.observedAt, attestation.providerEvidenceDigest == readback.providerEvidenceDigest,
              let expiresAt = parseGenesisTimestamp(attestation.expiresAt), expiresAt > Date() else {
            throw CloudDeviceClientError.invalidResponse
        }
        return attestation
    }

    private func signedProviderGoalAttestation(
        workspaceId: String,
        sessionId: String,
        deviceId: String,
        requestId: String,
        issuedAt: String,
        nonce: String,
        providerReadback: ProviderGoalReadbackBody,
    ) throws -> ProviderGoalBindingAttestationRequestBody {
        let unsigned = ProviderGoalBindingAttestationRequestBody(
            attestationRequestVersion: 1, workspaceId: workspaceId, sessionId: sessionId, deviceId: deviceId,
            requestId: requestId, issuedAt: issuedAt, nonce: nonce, httpMethod: "POST",
            requestPath: "/v1/provider-goal-binding-attestations", providerReadback: providerReadback, deviceKeySignature: nil,
        )
        let signature = try identity.sign(providerGoalBindingAttestationCanonicalBytes(unsigned))
        return ProviderGoalBindingAttestationRequestBody(
            attestationRequestVersion: unsigned.attestationRequestVersion,
            workspaceId: unsigned.workspaceId, sessionId: unsigned.sessionId, deviceId: unsigned.deviceId,
            requestId: unsigned.requestId, issuedAt: unsigned.issuedAt, nonce: unsigned.nonce,
            httpMethod: unsigned.httpMethod, requestPath: unsigned.requestPath,
            providerReadback: unsigned.providerReadback, deviceKeySignature: signature,
        )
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
            input.goalContractSchemaVersion == input.goalContractPayload.schemaVersion &&
            input.goalContractPayload.isValidForSubmission &&
            (input.linkReadyIntent == nil || (input.linkReadyIntent == true &&
                input.goalContractPayload.engineeringIntentRef == input.goalRef)) &&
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
        let digests = [response.requestDigest, response.resultDigest, response.auditDigest] + [response.goalContractDigest].compactMap { $0 }
        return response.status == "ACTIVE" &&
            response.operationId == input.operationId &&
            response.organizationId == input.organizationId &&
            response.workspaceId == input.workspaceId &&
            response.repositoryId == input.repositoryId &&
            response.goalVersion == 1 &&
            response.authorityRevision == input.expectedAuthorityRevision + 1 &&
            response.requestDigest == expectedRequestDigest &&
            (input.linkReadyIntent != true || response.goalContractDigest != nil) &&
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

    func fetchGoalClaimGraphWithRawBody(
        accessToken: String,
        workspaceId: String,
        sessionId: String,
        goalId: String,
        jobId: String,
        executionRunId: String,
    ) async throws -> DesktopRawGoalClaimGraphCloudReadback {
        guard [workspaceId, sessionId, goalId, jobId, executionRunId].allSatisfy({ UUID(uuidString: $0) != nil }),
              var components = URLComponents(
                url: baseURL.appendingPathComponent("v1/goals/\(goalId)/claim-graph"),
                resolvingAgainstBaseURL: false,
              ) else {
            throw CloudDeviceClientError.invalidResponse
        }
        components.queryItems = [
            URLQueryItem(name: "workspaceId", value: workspaceId),
            URLQueryItem(name: "sessionId", value: sessionId),
            URLQueryItem(name: "jobId", value: jobId),
            URLQueryItem(name: "executionRunId", value: executionRunId),
        ]
        guard let url = components.url else { throw CloudDeviceClientError.invalidResponse }
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        let (readback, rawBody): (CloudGoalClaimGraphReadbackDTO, Data) = try await executeWithBody(
            request,
            operation: .goalClaimGraph,
            redactingCredential: accessToken,
        )
        guard rawBody.count <= Self.maximumGoalClaimGraphReadbackBytes,
              readback.goalId == goalId,
              readback.claims.count <= 2_048,
              readback.evidenceItems.count <= 2_048,
              readback.verifications.count <= 2_048,
              readback.edges.count <= 4_096,
              readback.evidenceDependencyApplicability.count <= 2_048,
              readback.claimEvidenceApplicability.count <= 2_048 else {
            throw CloudDeviceClientError.invalidResponse
        }
        return DesktopRawGoalClaimGraphCloudReadback(goalId: readback.goalId, rawBody: rawBody)
    }

    func submitAcc2ShadowAttemptReport(
        accessToken: String,
        membershipId: String,
        envelope: DesktopAcc2ShadowAttemptReportEnvelopeV1,
    ) async throws -> DesktopAcc2ShadowAttemptReportReceiptV1 {
        let facts = envelope.facts
        guard !accessToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              UUID(uuidString: membershipId) != nil,
              facts.isValid else {
            throw CloudDeviceClientError.invalidResponse
        }
        let request = URLRequest(url: baseURL.appendingPathComponent("v1/goals/\(facts.goalId)/acc2-shadow-attempt-reports"))
        var signedRequest = request
        signedRequest.httpMethod = "POST"
        signedRequest.setValue("application/json", forHTTPHeaderField: "Content-Type")
        signedRequest.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        signedRequest.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        signedRequest.httpBody = try JSONEncoder().encode(envelope)
        let receipt: DesktopAcc2ShadowAttemptReportReceiptV1 = try await execute(
            signedRequest,
            operation: .acc2ShadowAttemptReport,
            redactingCredential: accessToken,
        )
        guard receipt.matches(facts, deviceKeySignature: envelope.deviceKeySignature, membershipId: membershipId) else { throw CloudDeviceClientError.invalidResponse }
        return receipt
    }

    func readAcc2ShadowAttemptReports(
        accessToken: String,
        workspaceId: String,
        sessionId: String,
        goalId: String,
        beforeSequence: Int?,
    ) async throws -> DesktopAcc2ShadowAttemptReportReadbackV1 {
        guard !accessToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              [workspaceId, sessionId, goalId].allSatisfy({ UUID(uuidString: $0) != nil }),
              beforeSequence.map({ $0 > 0 }) ?? true,
              var components = URLComponents(url: baseURL.appendingPathComponent("v1/goals/\(goalId)/acc2-shadow-attempt-reports"), resolvingAgainstBaseURL: false) else {
            throw CloudDeviceClientError.invalidResponse
        }
        components.queryItems = [
            URLQueryItem(name: "workspaceId", value: workspaceId),
            URLQueryItem(name: "sessionId", value: sessionId),
            URLQueryItem(name: "limit", value: "64"),
        ]
        if let beforeSequence { components.queryItems?.append(URLQueryItem(name: "beforeSequence", value: String(beforeSequence))) }
        guard let url = components.url else { throw CloudDeviceClientError.invalidResponse }
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        let response: DesktopAcc2ShadowAttemptReportReadbackV1 = try await execute(request, operation: .acc2ShadowAttemptReportReadback, redactingCredential: accessToken)
        guard response.scope.workspaceId == workspaceId,
              response.scope.sessionId == sessionId,
              response.scope.goalId == goalId,
              response.isValid(expectedScope: response.scope) else {
            throw CloudDeviceClientError.invalidResponse
        }
        return response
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
        let response: FreshSessionWorkContextDiscoveryCloudReadback = try await execute(
            request,
            operation: .freshSessionWorkContextDiscovery,
            tracePrefix: "freshSessionWorkContext",
        )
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
            throw freshSessionWorkContextContractFailure()
        }
        if let selectedWorkspaceId = response.selectedWorkspaceId,
           !response.workspaceCandidates.contains(where: { $0.workspaceId == selectedWorkspaceId }) {
            throw freshSessionWorkContextContractFailure()
        }
        if let selectedRepositoryId = response.selectedRepositoryId,
           !response.repositoryCandidates.contains(where: { $0.repositoryId == selectedRepositoryId }) {
            throw freshSessionWorkContextContractFailure()
        }
        if let repositoryId = response.repositoryId, response.selectedRepositoryId != repositoryId {
            throw freshSessionWorkContextContractFailure()
        }
        if response.repositoryId != nil && response.selectedRepositoryId == nil {
            throw freshSessionWorkContextContractFailure()
        }
        return response
    }

    private func freshSessionWorkContextContractFailure() -> CloudDeviceClientError {
        trace("freshSessionWorkContext.decode.failed", detail: "responseContract=invalid")
        return .invalidResponse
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
            guard response.url?.scheme?.lowercased() == request.url?.scheme?.lowercased(),
                  response.url?.host?.lowercased() == request.url?.host?.lowercased(),
                  response.url?.port == request.url?.port,
                  response.url?.path == request.url?.path else {
                throw CloudDeviceClientError.invalidResponse
            }
            try validate(response, data: data, redactingCredential: redactingCredential)
            do {
                let decoded = try JSONDecoder().decode(Response.self, from: data)
                return (decoded, data)
            } catch {
                if let tracePrefix {
                    trace(
                        "\(tracePrefix).decode.failed",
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
        if let policy = response.capabilityPolicyV2 {
            guard policy.workspaceId == input.workspaceId, policy.sessionId == input.sessionId,
                  policy.deviceId == input.deviceId, policy.repositoryId == input.repositoryId,
                  policy.activeGoalRef == response.providerGoalId, policy.authorityRevision == response.authorityRevision,
                  (try? policy.validate(now: now)) != nil else { return false }
        }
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

}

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

struct RepositoryDeclarationBody: Encodable {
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
    var initialLocationOnly: Bool? = nil
    var expectedCanonicalRepoPathHash: String? = nil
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

private struct DesktopDeviceListResponse: Decodable {
    struct Device: Decodable {
        let deviceId: String
        let organizationId: String
        let workspaceId: String
        let membershipId: String?
        let status: String
    }

    let devices: [Device]
}

private struct DesktopLeaseReleaseResponse: Decodable {
    let deviceId: String
    let released: Bool
}

private struct ControlSessionBody: Encodable {
    let deviceId: String
    let workspaceId: String
    let projectRef: String
    let expectedSessionId: String?
}

private struct ReadonlyCapabilityIssueResponse: Decodable {
    let capabilityId: String
    let token: String
    let scope: [String]
    let expiresAt: String
}

private struct CloudMaterialOperationEventListDTO: Decodable {
    let source: String
    let events: [PendingMaterialOperationEvent]

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case source
        case events
    }

    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let container = try decoder.container(keyedBy: CodingKeys.self)
        source = try container.decode(String.self, forKey: .source)
        events = try container.decode([PendingMaterialOperationEvent].self, forKey: .events)
    }
}

private struct CloudMaterialOperationEventRequestBody: Encodable {
    let sessionId: String
    let deviceId: String
    let repositoryId: String
    let goalId: String
    let operation: String
    let authorityRevision: Int
    let targetDescription: String
    let scopeDescription: String
    let planDescription: String
}

private struct CloudMaterialOperationEventApprovalBody: Encodable {
    let sessionId: String
    let deviceId: String
    let repositoryId: String
    let goalId: String
    let operation: String
    let scopeDigest: String
    let targetDigest: String
    let planDigest: String
    let authorityRevision: Int
    let targetDescription: String
    let scopeDescription: String
    let planDescription: String
    let confirmed: Bool

    init(event: PendingMaterialOperationEvent) {
        sessionId = event.sessionId
        deviceId = event.deviceId
        repositoryId = event.repositoryId
        goalId = event.goalId
        operation = event.operation.rawValue
        scopeDigest = event.scopeDigest
        targetDigest = event.targetDigest
        planDigest = event.planDigest
        authorityRevision = event.authorityRevision
        targetDescription = event.targetDescription
        scopeDescription = event.scopeDescription
        planDescription = event.planDescription
        confirmed = true
    }
}

private struct CloudMaterialOperationEventSessionBody: Encodable {
    let sessionId: String
    let deviceId: String
}

private struct CloudMaterialOperationEventRevokeBody: Encodable {
    let sessionId: String
    let deviceId: String
    let reason: String
}

private struct CloudMaterialOperationEventCancelDTO: Decodable {
    let eventId: String
    let status: String

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case eventId
        case status
    }

    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let container = try decoder.container(keyedBy: CodingKeys.self)
        eventId = try container.decode(String.self, forKey: .eventId)
        status = try container.decode(String.self, forKey: .status)
    }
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
    let includeCapabilityPolicyV2: Bool?
}
