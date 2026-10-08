import CryptoKit
import Foundation

enum GoalGitCustodyPushMaterialAuthorizationError: Error, Equatable {
    case missingAuthorization
    case authorizationMismatch
    case authorizationExpired
    case authorizationUnavailable
    case authorizationConsumeRejected
}

/// Exact, provider-independent target and scope digests for one custody push.
/// The target covers the remote/ref/commit tuple. The scope additionally binds
/// the active Desktop, Goal, Job/Run, WriterLease and exact COMMITTED receipt.
struct GoalGitCustodyPushAuthorizationIdentityV1: Equatable, Sendable {
    let targetDigest: String
    let scopeDigest: String

    static func derive(
        context: GoalGitCustodyPushContextV1,
        grant: any GoalGitCustodyPushGrantV1,
        now: Date = Date(),
    ) throws -> Self {
        let facts = context.facts
        let terminal = context.terminalContext
        guard terminal.isValid,
              context.receipt.state == "COMMITTED",
              grant.matches(
                  receipt: context.receipt,
                  preparedRequest: context.preparedRequest,
                  facts: facts,
                  acceptedAuthority: context.acceptedAuthority,
                  terminalContext: terminal,
                  now: now,
              ),
              facts.organizationId == terminal.organizationId,
              facts.workspaceId == terminal.workspaceId,
              facts.sessionId == terminal.sessionId,
              facts.deviceId == terminal.deviceId,
              facts.repositoryId == terminal.repositoryId,
              facts.goalId == terminal.goalId,
              facts.goalVersionId == terminal.goalVersionId,
              facts.repositoryBindingId == terminal.repositoryBindingId,
              facts.engineeringExecutionJobId == terminal.engineeringExecutionJobId,
              facts.executionRunId == terminal.executionRunId,
              facts.writerLeaseId == terminal.writerLeaseId,
              facts.terminalProofDigest.caseInsensitiveCompare(terminal.terminalProofDigest) == .orderedSame,
              facts.observation.currentCandidateBytesDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
            throw GoalGitCustodyPushMaterialAuthorizationError.authorizationMismatch
        }

        let targetDigest = try digest([
            "schemaVersion": 1,
            "purpose": "GOAL_GIT_CUSTODY_PUSH_TARGET_V1",
            "remoteIdentity": grant.remoteIdentity,
            "ref": grant.ref,
            "expectedRemoteHead": grant.expectedRemoteHead.lowercased(),
            "commitSha": grant.commitSha.lowercased(),
            "commitTree": grant.commitTree.lowercased(),
        ])
        let scopeDigest = try digest([
            "schemaVersion": 1,
            "purpose": "GOAL_GIT_CUSTODY_PUSH_SCOPE_V1",
            "organizationId": terminal.organizationId,
            "workspaceId": terminal.workspaceId,
            "sessionId": terminal.sessionId,
            "membershipId": terminal.membershipId,
            "deviceId": terminal.deviceId,
            "repositoryId": terminal.repositoryId,
            "goalId": terminal.goalId,
            "goalVersionId": terminal.goalVersionId,
            "repositoryBindingId": terminal.repositoryBindingId,
            "authorityRevision": terminal.authorityRevision,
            "jobId": terminal.engineeringExecutionJobId,
            "executionRunId": terminal.executionRunId,
            "writerLeaseId": terminal.writerLeaseId,
            "writerEpoch": terminal.writerEpoch,
            "writerFencingToken": terminal.writerFencingToken,
            "terminalProofDigest": terminal.terminalProofDigest.lowercased(),
            "candidateContentDigest": facts.observation.currentCandidateBytesDigest.lowercased(),
            "custodyId": context.receipt.custodyId,
            "custodyRevision": context.receipt.revision,
            "custodyRevisionId": context.receipt.revisionId,
            "custodyDecisionDigest": context.receipt.decisionDigest.lowercased(),
            "targetDigest": targetDigest,
        ])
        return Self(targetDigest: targetDigest, scopeDigest: scopeDigest)
    }

    private static func digest(_ value: [String: Any]) throws -> String {
        let bytes = try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .withoutEscapingSlashes])
        return SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    }
}

struct GoalGitCustodyPushAuthorizationBindingV1: Equatable, Sendable {
    let identity: GoalGitCustodyPushAuthorizationIdentityV1
    let goalId: String
    let authorityRevision: Int
    let pushAuthorityId: String
    let owner: DesktopMaterialAuthorizationOwnerContext
    let pushGrantExpiresAt: String

    init(
        identity: GoalGitCustodyPushAuthorizationIdentityV1,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
        grant: any GoalGitCustodyPushGrantV1,
    ) {
        self.identity = identity
        goalId = terminalContext.goalId
        authorityRevision = terminalContext.authorityRevision
        pushAuthorityId = grant.authorityId
        pushGrantExpiresAt = grant.expiresAt
        owner = DesktopMaterialAuthorizationOwnerContext(
            organizationId: terminalContext.organizationId,
            workspaceId: terminalContext.workspaceId,
            sessionId: terminalContext.sessionId,
            deviceId: terminalContext.deviceId,
        )
    }
}

/// Opaque proof produced only after authenticated Cloud read and consume.
/// It is process-memory-only and bound to one push authority and exact digests.
struct CloudConsumedGoalGitCustodyPushMaterialAuthorizationV1: Sendable {
    fileprivate let approvalRef: String
    fileprivate let goalId: String
    fileprivate let authorityRevision: Int
    fileprivate let targetDigest: String
    fileprivate let scopeDigest: String
    fileprivate let consumptionRef: String
    fileprivate let consumedBy: String
    fileprivate let expiresAt: Date?
    fileprivate let pushAuthorityId: String

    fileprivate init(
        approvalRef: String,
        binding: GoalGitCustodyPushAuthorizationBindingV1,
        consumptionRef: String,
        consumedBy: String,
        expiresAt: Date?,
    ) {
        self.approvalRef = approvalRef
        goalId = binding.goalId
        authorityRevision = binding.authorityRevision
        targetDigest = binding.identity.targetDigest
        scopeDigest = binding.identity.scopeDigest
        self.consumptionRef = consumptionRef
        self.consumedBy = consumedBy
        self.expiresAt = expiresAt
        pushAuthorityId = binding.pushAuthorityId
    }

    func authorizes(
        identity: GoalGitCustodyPushAuthorizationIdentityV1,
        goalId: String,
        authorityRevision: Int,
        grant: any GoalGitCustodyPushGrantV1,
        now: Date,
    ) -> Bool {
        self.goalId == goalId
            && self.authorityRevision == authorityRevision
            && targetDigest == identity.targetDigest
            && scopeDigest == identity.scopeDigest
            && pushAuthorityId == grant.authorityId
            && expiresAt.map { $0 > now } ?? true
    }
}

enum GoalGitCustodyPushMaterialAuthorizationV1 {
    static func validateCurrentReadback(
        _ readback: MaterialAuthorizationReadback?,
        goalId: String,
        authorityRevision: Int,
        targetDigest: String,
        scopeDigest: String,
        now: Date = Date(),
    ) throws -> MaterialAuthorizationReadback {
        guard let readback else {
            throw GoalGitCustodyPushMaterialAuthorizationError.missingAuthorization
        }
        guard readback.operation == .push,
              readback.goalId == goalId,
              readback.authorityRevision == authorityRevision,
              readback.targetDigest?.caseInsensitiveCompare(targetDigest) == .orderedSame,
              readback.scopeDigest.caseInsensitiveCompare(scopeDigest) == .orderedSame,
              readback.planDigest == nil else {
            throw GoalGitCustodyPushMaterialAuthorizationError.authorizationMismatch
        }
        guard readback.isReusable(at: now) else {
            throw GoalGitCustodyPushMaterialAuthorizationError.authorizationExpired
        }
        return readback
    }

    static func consume(
        readback: MaterialAuthorizationReadback,
        binding: GoalGitCustodyPushAuthorizationBindingV1,
        capability: DesktopReadonlyCapabilityGrant,
        backend: any DesktopMaterialAuthorizationCloudAPI,
        now: Date = Date(),
    ) async throws -> CloudConsumedGoalGitCustodyPushMaterialAuthorizationV1 {
        let readback = try validateCurrentReadback(
            readback,
            goalId: binding.goalId,
            authorityRevision: binding.authorityRevision,
            targetDigest: binding.identity.targetDigest,
            scopeDigest: binding.identity.scopeDigest,
            now: now,
        )
        guard capability.sessionId == binding.owner.sessionId,
              capability.scope == .readonlyFilesystem,
              capability.expiresAt > now else {
            throw GoalGitCustodyPushMaterialAuthorizationError.authorizationUnavailable
        }
        guard let pushGrantExpiry = expiry(binding.pushGrantExpiresAt), pushGrantExpiry > now else {
            throw GoalGitCustodyPushMaterialAuthorizationError.authorizationExpired
        }

        let expectation = DesktopMaterialAuthorizationExpectation(
            approvalRef: readback.approvalRef,
            goalId: readback.goalId,
            operation: readback.operation.rawValue,
            scopeDigest: readback.scopeDigest,
            targetDigest: readback.targetDigest,
            planDigest: readback.planDigest,
            authorityRevision: readback.authorityRevision,
        )
        let cloudReadback: OwnerCapabilityProtocolV1.MaterialAuthorizationGrant
        do {
            guard let value = try await backend.read(
                capability: capability,
                owner: binding.owner,
                expectation: expectation,
            ) else {
                throw GoalGitCustodyPushMaterialAuthorizationError.authorizationUnavailable
            }
            cloudReadback = value
        } catch let error as GoalGitCustodyPushMaterialAuthorizationError {
            throw error
        } catch {
            throw GoalGitCustodyPushMaterialAuthorizationError.authorizationUnavailable
        }
        guard cloudReadback.status == .active,
              cloudReadback.operation == "PUSH",
              cloudReadback.approvalRef == readback.approvalRef,
              cloudReadback.goalId == binding.goalId,
              cloudReadback.scopeDigest == binding.identity.scopeDigest,
              cloudReadback.targetDigest == binding.identity.targetDigest,
              cloudReadback.planDigest == nil,
              cloudReadback.authorityRevision == binding.authorityRevision,
              isValidExpiry(cloudReadback.expiresAt, after: now) else {
            throw GoalGitCustodyPushMaterialAuthorizationError.authorizationMismatch
        }

        let consumptionRef = "git-custody-push:\(digestText(readback.approvalRef + ":" + binding.identity.scopeDigest))"
        let consumedBy = "desktop:\(binding.owner.deviceId)"
        let consumed: OwnerCapabilityProtocolV1.MaterialAuthorizationGrant
        do {
            consumed = try await backend.consume(
                capability: capability,
                owner: binding.owner,
                expectation: expectation,
                consumptionRef: consumptionRef,
                consumedBy: consumedBy,
            )
        } catch {
            throw GoalGitCustodyPushMaterialAuthorizationError.authorizationConsumeRejected
        }
        guard consumed.status == .consumed,
              consumed.operation == "PUSH",
              consumed.approvalRef == readback.approvalRef,
              consumed.goalId == binding.goalId,
              consumed.scopeDigest == binding.identity.scopeDigest,
              consumed.targetDigest == binding.identity.targetDigest,
              consumed.planDigest == nil,
              consumed.authorityRevision == binding.authorityRevision,
              consumed.consumptionRef == consumptionRef,
              consumed.consumedBy == consumedBy,
              let consumedAt = expiry(consumed.consumedAt),
              consumedAt >= now.addingTimeInterval(-5),
              consumedAt <= now.addingTimeInterval(30),
              isValidExpiry(consumed.expiresAt, after: consumedAt) else {
            throw GoalGitCustodyPushMaterialAuthorizationError.authorizationConsumeRejected
        }
        return CloudConsumedGoalGitCustodyPushMaterialAuthorizationV1(
            approvalRef: readback.approvalRef,
            binding: binding,
            consumptionRef: consumptionRef,
            consumedBy: consumedBy,
            expiresAt: minDate(expiry(consumed.expiresAt), pushGrantExpiry),
        )
    }

    /// The caller cannot reach its opaque-grant take or adapter closure until
    /// Cloud has returned an exact CONSUMED PUSH authorization.
    @MainActor
    static func run<Output>(
        readback: MaterialAuthorizationReadback?,
        binding: GoalGitCustodyPushAuthorizationBindingV1,
        previewGrant: any GoalGitCustodyPushGrantV1,
        capability: DesktopReadonlyCapabilityGrant,
        backend: any DesktopMaterialAuthorizationCloudAPI,
        now: Date = Date(),
        takeGrant: () throws -> any GoalGitCustodyPushGrantV1,
        invokeAdapter: (any GoalGitCustodyPushGrantV1, CloudConsumedGoalGitCustodyPushMaterialAuthorizationV1) throws -> Output,
    ) async throws -> Output {
        let validReadback = try validateCurrentReadback(
            readback,
            goalId: binding.goalId,
            authorityRevision: binding.authorityRevision,
            targetDigest: binding.identity.targetDigest,
            scopeDigest: binding.identity.scopeDigest,
            now: now,
        )
        guard previewGrant.authorityId == binding.pushAuthorityId,
              previewGrant.expiresAt == binding.pushGrantExpiresAt else {
            throw GoalGitCustodyPushMaterialAuthorizationError.authorizationMismatch
        }
        let consumed = try await consume(readback: validReadback, binding: binding, capability: capability, backend: backend, now: now)
        let grant = try takeGrant()
        guard grant.authorityId == previewGrant.authorityId,
              consumed.authorizes(
                  identity: binding.identity,
                  goalId: binding.goalId,
                  authorityRevision: binding.authorityRevision,
                  grant: grant,
                  now: now,
              ) else {
            throw GoalGitCustodyPushMaterialAuthorizationError.authorizationMismatch
        }
        return try invokeAdapter(grant, consumed)
    }

    private static func digestText(_ value: String) -> String {
        SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    private static func expiry(_ value: String?) -> Date? {
        guard let value else { return nil }
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = formatter.date(from: value) { return date }
        formatter.formatOptions = [.withInternetDateTime]
        return formatter.date(from: value)
    }

    private static func isValidExpiry(_ value: String?, after date: Date) -> Bool {
        guard let value else { return true }
        guard let expiresAt = expiry(value) else { return false }
        return expiresAt > date
    }

    private static func minDate(_ lhs: Date?, _ rhs: Date?) -> Date? {
        switch (lhs, rhs) {
        case let (lhs?, rhs?): return min(lhs, rhs)
        case let (lhs?, nil): return lhs
        case let (nil, rhs?): return rhs
        case (nil, nil): return nil
        }
    }
}
