import Foundation
import CryptoKit

struct TrustedExecutionIntentRequestBody: Encodable, Equatable, Sendable {
    let requestedPaths: [String]
}

/// A per-run path request must be an explicit, canonical subset of the
/// Cloud-approved lease paths. This selects the minimum known path set for
/// the requested operation; it does not create or expand filesystem authority.
enum DesktopTrustedExecutionPathSelection {
    static let maximumRequestedPaths = 64

    private static func canonicalSelection(_ paths: [String]) -> [String]? {
        guard !paths.isEmpty, paths.count <= maximumRequestedPaths,
              Set(paths).count == paths.count, paths.allSatisfy(isCanonicalRelativePath) else { return nil }
        return paths.sorted()
    }

    /// Approval selects entries from the immutable revision without applying
    /// directory-prefix semantics to the source list.
    static func canonicalExactSubset(_ selectedPaths: [String], of requestedPaths: [String]) -> [String]? {
        guard let canonical = canonicalSelection(selectedPaths),
              Set(canonical).isSubset(of: Set(requestedPaths)) else { return nil }
        return canonical
    }

    static func canonicalSubset(_ selectedPaths: [String], of approvedPaths: [String]) -> [String]? {
        guard let canonical = canonicalSelection(selectedPaths) else { return nil }
        guard canonical.allSatisfy({ requested in
            approvedPaths.contains { allowed in
                isCanonicalRelativePath(allowed)
                    && isRelativePathWithinAllowedPath(requested, allowedPath: allowed)
            }
        }) else { return nil }
        return canonical
    }

    /// Add one explicit user-selected path. Selecting a descendant replaces a
    /// selected parent; selecting a parent of an existing selection is rejected
    /// as an implicit scope widening. Sibling paths require a separate add.
    static func adding(
        _ path: String,
        to selectedPaths: [String],
        within approvedPaths: [String],
    ) -> [String]? {
        let current: [String]
        if selectedPaths.isEmpty {
            current = []
        } else if let canonical = canonicalSubset(selectedPaths, of: approvedPaths) {
            current = canonical
        } else {
            return nil
        }
        guard canonicalSubset([path], of: approvedPaths) != nil else { return nil }
        if current.contains(path) { return current }
        guard !current.contains(where: { isRelativePathWithinAllowedPath($0, allowedPath: path) }) else {
            return nil
        }
        let narrowed = current.filter { !isRelativePathWithinAllowedPath(path, allowedPath: $0) }
        return canonicalSubset(narrowed + [path], of: approvedPaths)
    }

    private static func isRelativePathWithinAllowedPath(_ path: String, allowedPath: String) -> Bool {
        path == allowedPath || path.hasPrefix(allowedPath + "/")
    }

    static func isCanonicalRelativePath(_ path: String) -> Bool {
        guard !path.isEmpty,
              !path.hasPrefix("/"),
              !path.contains("\\"),
              path == path.trimmingCharacters(in: .whitespacesAndNewlines),
              !path.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) }) else { return false }
        let segments = path.split(separator: "/", omittingEmptySubsequences: false)
        return !segments.isEmpty && segments.allSatisfy { !$0.isEmpty && $0 != "." && $0 != ".." }
    }
}

/// A persistent Cloud ledger conflict must not be retried on every heartbeat.
/// Keep this hold in memory and scoped to the authenticated session; neither
/// an authority revision nor a different error is treated as proof of recovery.
struct DesktopAutomaticExecutionRetryHold {
    private struct Session: Hashable {
        let organizationId: String
        let workspaceId: String
        let deviceId: String
        let sessionId: String

        init(_ authority: DesktopIdentityAuthority) {
            organizationId = authority.organizationId
            workspaceId = authority.workspaceId
            deviceId = authority.deviceId
            sessionId = authority.sessionId
        }
    }

    private var blockedSessions = Set<Session>()

    @discardableResult
    mutating func record(_ error: Error, for authority: DesktopIdentityAuthority) -> Bool {
        guard let cloudError = error as? CloudDeviceClientError,
              cloudError.statusCode == 409,
              cloudError.cloudErrorCode == "WRITER_LEASE_LEDGER_ORDER_AMBIGUOUS" else { return false }
        blockedSessions.insert(Session(authority))
        return true
    }

    func blocks(_ authority: DesktopIdentityAuthority?) -> Bool {
        guard let authority else { return !blockedSessions.isEmpty }
        return blockedSessions.contains(Session(authority))
    }
}

enum DesktopAutomaticExecutionDispatchPolicy {
    static func executionPaths(for job: EngineeringExecutionJobClaim, leasePaths: [String]) -> [String]? {
        if job.successorRootIntentId == nil {
            return DesktopTrustedExecutionPathSelection.canonicalExactSubset(leasePaths, of: job.requestedPaths) == leasePaths
                ? leasePaths : nil
        }
        return DesktopTrustedExecutionPathSelection.canonicalSubset(job.requestedPaths, of: leasePaths) == job.requestedPaths
            ? job.requestedPaths : nil
    }

    static func matchesAuthority(
        _ authority: DesktopIdentityAuthority,
        ownerBinding: DesktopCompanionOwnerBinding,
        intentId: String,
    ) -> Bool {
        authority.projectRef == intentId
            && authority.organizationId == ownerBinding.organizationId
            && authority.workspaceId == ownerBinding.workspaceId
            && authority.sessionId == ownerBinding.sessionId
            && authority.deviceId == ownerBinding.deviceId
            && authority.repositoryId == ownerBinding.repositoryId
            && authority.goalId == ownerBinding.goalId
            && authority.goalVersionId == ownerBinding.goalVersionId
            && authority.goalRepoBindingId == ownerBinding.goalRepoBindingId
    }

    /// A claimed job is eligible for automatic admission only while its first
    /// Run is still unbound, its request paths are canonical, and every locally
    /// held authority identity agrees.
    static func matches(
        job: EngineeringExecutionJobClaim,
        ownerBinding: DesktopCompanionOwnerBinding,
        authority: DesktopIdentityAuthority,
        intentId: String,
    ) -> Bool {
        matches(job: job, authority: authority, intentId: intentId)
            && matchesAuthority(authority, ownerBinding: ownerBinding, intentId: intentId)
    }

    static func matches(
        job: EngineeringExecutionJobClaim,
        authority: DesktopIdentityAuthority,
        intentId: String,
    ) -> Bool {
        UUID(uuidString: job.jobId) != nil
            && (job.isInitialClaim || job.isUnstartedRecoveryCandidate)
            && authority.deviceStatus == "ACTIVE"
            && authority.sessionStatus == "ACTIVE"
            && authority.projectRef == intentId
            && job.matchesBoundRootIntent(intentId)
            && DesktopTrustedExecutionPathSelection.canonicalSubset(
                job.requestedPaths,
                of: job.requestedPaths,
            ) == job.requestedPaths
            && job.deviceId == authority.deviceId
            && job.repositoryId == authority.repositoryId
            && job.repositoryBindingId == authority.goalRepoBindingId
            && job.goalId == authority.goalId
            && job.goalVersionId == authority.goalVersionId
    }
}

/// Cloud-authenticated readback for the one execution admission. This value
/// stays in Desktop memory and is never reconstructed from Companion wire
/// fields. The nested strict decoders intentionally reject schema drift.
struct DesktopTrustedExecutionIntentReadback: Decodable, Equatable, Sendable {
    let contractVersion: Int
    let messageType: String
    let requestId: String
    let directiveIntent: DesktopTrustedDirectiveIntentV2
    let capabilityPolicyV2: CapabilityPolicyV2Snapshot

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case contractVersion, messageType, requestId, directiveIntent, capabilityPolicyV2
    }

    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        contractVersion = try value.decode(Int.self, forKey: .contractVersion)
        messageType = try value.decode(String.self, forKey: .messageType)
        requestId = try value.decode(String.self, forKey: .requestId)
        directiveIntent = try value.decode(DesktopTrustedDirectiveIntentV2.self, forKey: .directiveIntent)
        capabilityPolicyV2 = try value.decode(CapabilityPolicyV2Snapshot.self, forKey: .capabilityPolicyV2)
        guard contractVersion == 1,
              messageType == "trusted.execution.intent",
              UUID(uuidString: requestId) != nil else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "invalid trusted execution intent envelope"))
        }
    }

    func validates(
        ownerBinding: DesktopCompanionOwnerBinding,
        admission: DesktopExecutionAdmissionBinding,
        requestedPaths: [String],
        now: Date = Date(),
    ) -> Bool {
        guard admission.matches(ownerBinding: ownerBinding),
              admission.requestId == requestId,
              (try? capabilityPolicyV2.validate(now: now)) != nil,
              capabilityPolicyV2.sessionId == ownerBinding.sessionId,
              capabilityPolicyV2.workspaceId == ownerBinding.workspaceId,
              capabilityPolicyV2.deviceId == ownerBinding.deviceId,
              capabilityPolicyV2.repositoryId == ownerBinding.repositoryId,
              capabilityPolicyV2.authorityRevision == ownerBinding.authorityRevision,
              let leaseExpiry = Self.parseTimestamp(admission.writerLease.expiresAt),
              leaseExpiry > now,
              DesktopTrustedExecutionPathSelection.canonicalSubset(
                requestedPaths,
                of: admission.writerLease.allowedRelativePaths,
              ) == requestedPaths,
              requestedPaths == directiveIntent.requestedPaths else { return false }

        let intent = directiveIntent
        let lease = admission.writerLease
        guard intent.organizationId == ownerBinding.organizationId,
              intent.workspaceId == ownerBinding.workspaceId,
              intent.goalId == ownerBinding.goalId,
              intent.goalVersionId == ownerBinding.goalVersionId,
              intent.repositoryBindingId == ownerBinding.goalRepoBindingId,
              intent.executionRunId == lease.executionRunId,
              intent.writerLeaseId == lease.leaseId,
              intent.scopeApprovalId == admission.scopeApprovalId,
              intent.scopeDigest == lease.scopeDigest,
              intent.expectedHead.caseInsensitiveCompare(lease.expectedHead) == .orderedSame,
              intent.approvedRelativePaths == lease.allowedRelativePaths,
              UUID(uuidString: intent.planVersionId) != nil,
              intent.operationClass == "SOURCE_MUTATION",
              intent.executionRequest.goal == intent.goalId,
              intent.executionRequest.action == intent.action,
              intent.executionRequest.scope == intent.requestedPaths,
              intent.executionRequest.source == "USER",
              intent.executionRequest.authority.kind == "USER_DELEGATION",
              intent.executionRequest.authority.authorityRef == intent.scopeApprovalId,
              intent.executionRequest.authority.verified else { return false }

        return DesktopTrustedExecutionPathSelection.canonicalSubset(
            requestedPaths,
            of: intent.approvedRelativePaths,
        ) == requestedPaths
    }

    func allowsSourceMutation(now: Date = Date()) -> Bool {
        capabilityPolicyV2.allows("LOCAL_SOURCE_WRITE", now: now)
    }

    private static func parseTimestamp(_ value: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: value) ?? ISO8601DateFormatter().date(from: value)
    }
}

struct DesktopContinuationPayloadEnvelopeV1: Codable, Equatable, Sendable {
    let contractVersion: Int
    let payloadDigest: String
    let payloadBase64: String

    private enum CodingKeys: String, CodingKey, CaseIterable { case contractVersion, payloadDigest, payloadBase64 }

    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        contractVersion = try value.decode(Int.self, forKey: .contractVersion)
        payloadDigest = try value.decode(String.self, forKey: .payloadDigest)
        payloadBase64 = try value.decode(String.self, forKey: .payloadBase64)
        guard contractVersion == 1,
              payloadDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              payloadBase64.utf8.count <= 1_398_104,
              let bytes = Data(base64Encoded: payloadBase64),
              bytes.count > 0, bytes.count <= 1_048_576,
              bytes.base64EncodedString() == payloadBase64,
              SHA256.hash(data: bytes).map({ String(format: "%02x", $0) }).joined() == payloadDigest else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "invalid continuation payload envelope"))
        }
    }

    func isValid(maximumPayloadBytes: Int) -> Bool {
        guard contractVersion == 1,
              payloadDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              let bytes = Data(base64Encoded: payloadBase64),
              bytes.count > 0, bytes.count <= maximumPayloadBytes,
              bytes.base64EncodedString() == payloadBase64 else { return false }
        return SHA256.hash(data: bytes).map({ String(format: "%02x", $0) }).joined() == payloadDigest
    }
}

struct DesktopContinuationAcceptanceCriterionV1: Codable, Equatable, Sendable {
    let criterionId: String
    let required: Bool

    private enum CodingKeys: String, CodingKey, CaseIterable { case criterionId, required }

    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        criterionId = try value.decode(String.self, forKey: .criterionId)
        required = try value.decode(Bool.self, forKey: .required)
        guard criterionId.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$", options: .regularExpression) != nil else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "invalid continuation criterion"))
        }
    }
}

struct DesktopTrustedExecutionContinuationAuthorityV1: Codable, Equatable, Sendable {
    let contractVersion: Int
    let approvedByUserId: String
    let approvedAt: String
    let goalVersionId: String
    let goalVersionDigest: String
    let acceptanceCriteria: [DesktopContinuationAcceptanceCriterionV1]
    let goalDagCompilerInput: DesktopContinuationPayloadEnvelopeV1?
    let successorLineageV1: DesktopContinuationPayloadEnvelopeV1?

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case contractVersion, approvedByUserId, approvedAt, goalVersionId, goalVersionDigest
        case acceptanceCriteria, goalDagCompilerInput, successorLineageV1
    }

    var goalDagSemanticRevision: Int? {
        guard let input = goalDagCompilerInput,
              let bytes = Data(base64Encoded: input.payloadBase64),
              let body = try? JSONDecoder().decode(GoalDagCoverageReadback.self, from: bytes),
              body.coverageIdentity.goalVersionId == goalVersionId,
              body.coverageIdentity.goalVersionDigest == goalVersionDigest,
              body.coverageIdentity.semanticRevision >= 0 else { return nil }
        return body.coverageIdentity.semanticRevision
    }

    private struct GoalDagCoverageReadback: Decodable {
        struct CoverageIdentity: Decodable {
            let goalVersionId: String
            let goalVersionDigest: String
            let semanticRevision: Int
        }
        let coverageIdentity: CoverageIdentity
    }

    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        contractVersion = try value.decode(Int.self, forKey: .contractVersion)
        approvedByUserId = try value.decode(String.self, forKey: .approvedByUserId)
        approvedAt = try value.decode(String.self, forKey: .approvedAt)
        goalVersionId = try value.decode(String.self, forKey: .goalVersionId)
        goalVersionDigest = try value.decode(String.self, forKey: .goalVersionDigest)
        acceptanceCriteria = try value.decode([DesktopContinuationAcceptanceCriterionV1].self, forKey: .acceptanceCriteria)
        goalDagCompilerInput = try value.decodeIfPresent(DesktopContinuationPayloadEnvelopeV1.self, forKey: .goalDagCompilerInput)
        successorLineageV1 = try value.decodeIfPresent(DesktopContinuationPayloadEnvelopeV1.self, forKey: .successorLineageV1)
        guard contractVersion == 1,
              UUID(uuidString: approvedByUserId) != nil,
              UUID(uuidString: goalVersionId) != nil,
              goalVersionDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              let approved = Self.parseTimestamp(approvedAt),
              Self.timestamp(approved) == approvedAt,
              acceptanceCriteria.count <= 256,
              Set(acceptanceCriteria.map(\.criterionId)).count == acceptanceCriteria.count,
              goalDagCompilerInput?.isValid(maximumPayloadBytes: 1_048_576) ?? true,
              successorLineageV1?.isValid(maximumPayloadBytes: 65_536) ?? true,
              successorLineageV1 == nil || goalDagCompilerInput != nil else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "invalid continuation authority"))
        }
    }

    private static func parseTimestamp(_ value: String) -> Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.date(from: value)
    }

    private static func timestamp(_ value: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.string(from: value)
    }
}

struct DesktopTrustedDirectiveIntentV2: Decodable, Equatable, Sendable {
    let organizationId: String
    let workspaceId: String
    let goalId: String
    let goalVersionId: String
    let planVersionId: String
    let repositoryBindingId: String
    let executionRunId: String
    let writerLeaseId: String
    let scopeApprovalId: String
    let scopeDigest: String
    let expectedHead: String
    let approvedRelativePaths: [String]
    let requestedPaths: [String]
    let action: String
    let operationClass: String
    let executionRequest: DesktopExecutionRequestProjection
    let continuationAuthority: DesktopTrustedExecutionContinuationAuthorityV1?

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case organizationId, workspaceId, goalId, goalVersionId, planVersionId,
             repositoryBindingId, executionRunId, writerLeaseId, scopeApprovalId,
             scopeDigest, expectedHead, approvedRelativePaths, requestedPaths,
             action, operationClass, executionRequest, continuationAuthority
    }

    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        organizationId = try value.decode(String.self, forKey: .organizationId)
        workspaceId = try value.decode(String.self, forKey: .workspaceId)
        goalId = try value.decode(String.self, forKey: .goalId)
        goalVersionId = try value.decode(String.self, forKey: .goalVersionId)
        planVersionId = try value.decode(String.self, forKey: .planVersionId)
        repositoryBindingId = try value.decode(String.self, forKey: .repositoryBindingId)
        executionRunId = try value.decode(String.self, forKey: .executionRunId)
        writerLeaseId = try value.decode(String.self, forKey: .writerLeaseId)
        scopeApprovalId = try value.decode(String.self, forKey: .scopeApprovalId)
        scopeDigest = try value.decode(String.self, forKey: .scopeDigest)
        expectedHead = try value.decode(String.self, forKey: .expectedHead)
        approvedRelativePaths = try value.decode([String].self, forKey: .approvedRelativePaths)
        requestedPaths = try value.decode([String].self, forKey: .requestedPaths)
        action = try value.decode(String.self, forKey: .action)
        operationClass = try value.decode(String.self, forKey: .operationClass)
        executionRequest = try value.decode(DesktopExecutionRequestProjection.self, forKey: .executionRequest)
        continuationAuthority = try value.decodeIfPresent(DesktopTrustedExecutionContinuationAuthorityV1.self, forKey: .continuationAuthority)

        let identifiers = [organizationId, workspaceId, goalId, goalVersionId, planVersionId,
                           repositoryBindingId, executionRunId, writerLeaseId, scopeApprovalId]
        guard identifiers.allSatisfy({ UUID(uuidString: $0) != nil }),
              scopeDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              expectedHead.range(of: "^(?:[a-f0-9]{40}|[a-f0-9]{64})$", options: .regularExpression) != nil,
              !approvedRelativePaths.isEmpty,
              approvedRelativePaths.count <= 2_048,
              !requestedPaths.isEmpty,
              requestedPaths.count <= 64,
              approvedRelativePaths.allSatisfy(DesktopTrustedExecutionPathSelection.isCanonicalRelativePath),
              requestedPaths.allSatisfy(DesktopTrustedExecutionPathSelection.isCanonicalRelativePath),
              action == action.trimmingCharacters(in: .whitespacesAndNewlines),
              !action.isEmpty,
              action.utf8.count <= 512,
              operationClass == "SOURCE_MUTATION",
              continuationAuthority == nil || continuationAuthority?.goalVersionId == goalVersionId else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "invalid trusted directive intent"))
        }
    }

}

struct DesktopExecutionRequestProjection: Decodable, Equatable, Sendable {
    let goal: String
    let action: String
    let scope: [String]
    let source: String
    let authority: DesktopExecutionRequestAuthorityProjection

    private enum CodingKeys: String, CodingKey, CaseIterable { case goal, action, scope, source, authority }

    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        goal = try value.decode(String.self, forKey: .goal)
        action = try value.decode(String.self, forKey: .action)
        scope = try value.decode([String].self, forKey: .scope)
        source = try value.decode(String.self, forKey: .source)
        authority = try value.decode(DesktopExecutionRequestAuthorityProjection.self, forKey: .authority)
    }
}

struct DesktopExecutionRequestAuthorityProjection: Decodable, Equatable, Sendable {
    let kind: String
    let authorityRef: String
    let verified: Bool

    private enum CodingKeys: String, CodingKey, CaseIterable { case kind, authorityRef, verified }

    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        kind = try value.decode(String.self, forKey: .kind)
        authorityRef = try value.decode(String.self, forKey: .authorityRef)
        verified = try value.decode(Bool.self, forKey: .verified)
    }
}
