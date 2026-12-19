import Foundation

/// Sanitized projection of the exact repository facts covered by the
/// purpose-bound execution-admission signature. Request nonce, signature,
/// credentials, and encoded body are intentionally not retained here.
struct DesktopExecutionAdmissionRepositoryObservation: Codable, Equatable, Sendable {
    let branch: String
    let head: String
    let statusDigest: String
    let worktreeIdentity: ExecutionAdmissionObservationV1WorktreeIdentity

    init(
        branch: String,
        head: String,
        statusDigest: String,
        worktreeIdentity: ExecutionAdmissionObservationV1WorktreeIdentity,
    ) {
        self.branch = branch
        self.head = head
        self.statusDigest = statusDigest
        self.worktreeIdentity = worktreeIdentity
    }

    init?(facts: ExecutionAdmissionObservationV1Facts) {
        guard facts.branch.range(of: "^[A-Za-z0-9._/-]{1,255}$", options: .regularExpression) != nil,
              facts.head.range(of: "^(?:[a-f0-9]{40}|[a-f0-9]{64})$", options: .regularExpression) != nil,
              facts.statusDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              facts.worktreeIdentity.pathDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              facts.worktreeIdentity.device.range(of: "^[0-9]{1,32}$", options: .regularExpression) != nil,
              facts.worktreeIdentity.inode.range(of: "^[0-9]{1,32}$", options: .regularExpression) != nil,
              facts.worktreeIdentity.locationRevision > 0 else { return nil }
        self.branch = facts.branch
        self.head = facts.head.lowercased()
        self.statusDigest = facts.statusDigest.lowercased()
        self.worktreeIdentity = facts.worktreeIdentity
    }

    var isValid: Bool {
        branch.range(of: "^[A-Za-z0-9._/-]{1,255}$", options: .regularExpression) != nil
            && head.range(of: "^(?:[a-f0-9]{40}|[a-f0-9]{64})$", options: .regularExpression) != nil
            && statusDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil
            && worktreeIdentity.pathDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil
            && worktreeIdentity.device.range(of: "^[0-9]{1,32}$", options: .regularExpression) != nil
            && worktreeIdentity.inode.range(of: "^[0-9]{1,32}$", options: .regularExpression) != nil
            && worktreeIdentity.locationRevision > 0
    }
}

struct DesktopExecutionAdmissionReceipt: Equatable, Sendable {
    let cloudReadback: ExecutionAdmissionCloudReadback
    let repositoryObservation: DesktopExecutionAdmissionRepositoryObservation
}

struct DesktopExecutionRunRecoveryReadback: Decodable, Equatable, Sendable {
    struct Identity: Decodable, Equatable, Sendable {
        let organizationId: String
        let workspaceId: String
        let sessionId: String
        let deviceId: String
        let membershipId: String
        let authorityRevision: Int
        let sessionStatus: String
    }

    struct Binding: Decodable, Equatable, Sendable {
        let goalId: String
        let goalVersionId: String
        let repositoryId: String
        let repositoryBindingId: String
        let authorityRevision: Int
    }

    struct Job: Decodable, Equatable, Sendable {
        let jobId: String
        let intentId: String
        let intentRevisionId: String
        let executionRunId: String
        let repositoryId: String
        let repositoryBindingId: String
        let deviceId: String
        let status: String
        let repositoryObservationId: String
        let repositoryObservationDigest: String
        let repositoryObservationHead: String
        let repositoryObservationBranch: String
        let writerLeaseId: String
    }

    struct ScopeApproval: Decodable, Equatable, Sendable {
        let id: String
        let planVersionId: String
        let planDigest: String
        let scopeVersion: Int
        let scopeDigest: String
        let allowedRelativePaths: [String]
        let status: String
    }

    let contractVersion: Int
    let messageType: String
    let status: String
    let observedAt: String
    let identity: Identity
    let binding: Binding
    let rootIntentId: String
    let job: Job
    let scopeApproval: ScopeApproval
    let admission: ExecutionAdmissionCloudReadback
    let originalRepositoryObservation: DesktopExecutionAdmissionRepositoryObservation?
    let automaticDispatchPaths: [String]?
    let executionAuthority: Bool
    let automaticContinuation: Bool
    let noRunOrLeaseCreated: Bool

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case contractVersion, messageType, status, observedAt, identity, binding, rootIntentId
        case job, scopeApproval, admission, originalRepositoryObservation, automaticDispatchPaths
        case executionAuthority, automaticContinuation, noRunOrLeaseCreated
    }

    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        contractVersion = try value.decode(Int.self, forKey: .contractVersion)
        messageType = try value.decode(String.self, forKey: .messageType)
        status = try value.decode(String.self, forKey: .status)
        observedAt = try value.decode(String.self, forKey: .observedAt)
        identity = try value.decode(Identity.self, forKey: .identity)
        binding = try value.decode(Binding.self, forKey: .binding)
        rootIntentId = try value.decode(String.self, forKey: .rootIntentId)
        job = try value.decode(Job.self, forKey: .job)
        scopeApproval = try value.decode(ScopeApproval.self, forKey: .scopeApproval)
        admission = try value.decode(ExecutionAdmissionCloudReadback.self, forKey: .admission)
        originalRepositoryObservation = try value.decodeIfPresent(DesktopExecutionAdmissionRepositoryObservation.self, forKey: .originalRepositoryObservation)
        automaticDispatchPaths = try value.decodeIfPresent([String].self, forKey: .automaticDispatchPaths)
        executionAuthority = try value.decode(Bool.self, forKey: .executionAuthority)
        automaticContinuation = try value.decode(Bool.self, forKey: .automaticContinuation)
        noRunOrLeaseCreated = try value.decode(Bool.self, forKey: .noRunOrLeaseCreated)
    }

    func isExactForCurrentDesktop(
        authority: DesktopIdentityAuthority,
        localObservation: EngineeringRepositoryObservation,
        now: Date = Date(),
    ) -> Bool {
        guard let projectRef = authority.projectRef,
              let expectedRepositoryId = authority.repositoryId,
              let expectedGoalId = authority.goalId,
              let expectedGoalVersionId = authority.goalVersionId,
              let expectedRepositoryBindingId = authority.goalRepoBindingId else { return false }
        guard contractVersion == 1, messageType == "execution.run.recovery.readback", status == "RECOVERABLE",
              !executionAuthority, !automaticContinuation, noRunOrLeaseCreated,
              identity.organizationId == authority.organizationId, identity.workspaceId == authority.workspaceId,
              identity.sessionId == authority.sessionId, identity.deviceId == authority.deviceId,
              identity.membershipId == authority.membershipId, identity.authorityRevision == authority.authorityRevision,
              identity.sessionStatus == "ACTIVE", !rootIntentId.isEmpty, rootIntentId == projectRef,
              binding.goalId == expectedGoalId, binding.goalVersionId == expectedGoalVersionId,
              binding.repositoryId == expectedRepositoryId, binding.repositoryBindingId == expectedRepositoryBindingId,
              binding.authorityRevision == authority.authorityRevision,
              let repositoryBinding = authority.repositoryBindings.first(where: { $0.repositoryId == binding.repositoryId }),
              authority.repositoryBindings.filter({ $0.repositoryId == binding.repositoryId }).count == 1,
              job.jobId == admission.engineeringExecutionJobId, job.status == "RUNNING",
              UUID(uuidString: job.jobId) != nil, UUID(uuidString: job.executionRunId) != nil,
              job.executionRunId == admission.executionRunId, job.deviceId == identity.deviceId,
              job.repositoryId == binding.repositoryId, job.repositoryBindingId == binding.repositoryBindingId,
              job.writerLeaseId == admission.writerLease.leaseId,
              admission.contractVersion == 1, admission.messageType == "execution.admission.result",
              admission.reused, admission.scopeApprovalId == scopeApproval.id,
              admission.writerLease.contractVersion == 1, admission.writerLease.messageType == "writer.lease",
              admission.writerLease.executionRunId == job.executionRunId,
              admission.writerLease.ownerId == job.deviceId,
              admission.writerLease.repositoryBindingId == binding.repositoryBindingId,
              admission.writerLease.scopeDigest == scopeApproval.scopeDigest,
              admission.writerLease.expectedHead.caseInsensitiveCompare(job.repositoryObservationHead) == .orderedSame,
              admission.writerLease.epoch > 0, admission.writerLease.fencingToken > 0,
              let leaseExpiry = Self.parseTimestamp(admission.writerLease.expiresAt), leaseExpiry > now,
              job.repositoryObservationId == admission.requestId,
              job.repositoryObservationDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              scopeApproval.status == "ACTIVE", UUID(uuidString: scopeApproval.id) != nil,
              scopeApproval.scopeVersion > 0, scopeApproval.scopeDigest == admission.scopeDigest,
              scopeApproval.allowedRelativePaths == admission.writerLease.allowedRelativePaths,
              let observedAt = Self.parseTimestamp(observedAt), observedAt <= now,
              now.timeIntervalSince(observedAt) <= 30,
              let originalRepositoryObservation, originalRepositoryObservation.isValid,
              let localHead = localObservation.currentHead, let localBranch = localObservation.currentBranch,
              let localStatusDigest = localObservation.currentStatusDigest,
              localObservation.status == .fresh,
              localObservation.root.normalizedRemoteIdentity == repositoryBinding.root.normalizedRemoteIdentity,
              job.repositoryObservationBranch == repositoryBinding.root.defaultBranch,
              originalRepositoryObservation.branch == localBranch,
              originalRepositoryObservation.head.caseInsensitiveCompare(localHead) == .orderedSame,
              originalRepositoryObservation.head.caseInsensitiveCompare(job.repositoryObservationHead) == .orderedSame,
              originalRepositoryObservation.branch == job.repositoryObservationBranch,
              originalRepositoryObservation.statusDigest == localStatusDigest,
              localObservation.root.filesystemDeviceId == originalRepositoryObservation.worktreeIdentity.device,
              localObservation.root.filesystemInode == originalRepositoryObservation.worktreeIdentity.inode,
              localObservation.root.path == repositoryBinding.root.path,
              repositoryBinding.locationRevision == originalRepositoryObservation.worktreeIdentity.locationRevision,
              repositoryBinding.canonicalRepoPathHash == originalRepositoryObservation.worktreeIdentity.pathDigest,
              let paths = automaticDispatchPaths,
              !paths.isEmpty,
              DesktopTrustedExecutionPathSelection.canonicalSubset(paths, of: admission.writerLease.allowedRelativePaths) == paths else { return false }
        if job.intentId == rootIntentId {
            return paths == admission.writerLease.allowedRelativePaths
        }
        return true
    }

    private static func parseTimestamp(_ value: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: value) ?? ISO8601DateFormatter().date(from: value)
    }
}

protocol DesktopExecutionRunRecoveryCloudAPI: Sendable {
    func fetchExecutionRunRecovery(
        accessToken: String,
        workspaceId: String,
        sessionId: String,
        jobId: String,
        executionRunId: String,
    ) async throws -> DesktopExecutionRunRecoveryReadback
}

/// Separate per-run authority projection for the bundled Companion. The
/// authenticated owner binding remains a sibling identity/callback envelope;
/// execution scope and fencing are carried only by this Cloud admission result.
struct DesktopExecutionAdmissionBinding: Equatable, Sendable {
    let requestId: String
    let engineeringExecutionJobId: String?
    let intentId: String?
    let ownerBindingId: String
    let organizationId: String
    let workspaceId: String
    let sessionId: String
    let deviceId: String
    let repositoryId: String
    let goalId: String
    let goalVersionId: String
    let repositoryBindingId: String
    let authorityRevision: Int
    let scopeApprovalId: String
    private(set) var writerLease: ExecutionAdmissionWriterLease
    let repositoryObservation: DesktopExecutionAdmissionRepositoryObservation?
    let recoveryRequired: Bool
    let recoveryRequestedPaths: [String]?

    func replacingWriterLease(
        with renewedLease: ExecutionAdmissionWriterLease,
        now: Date = Date(),
    ) -> DesktopExecutionAdmissionBinding? {
        guard let oldExpiry = Self.parse(writerLease.expiresAt),
              let oldRenewBy = Self.parse(writerLease.renewBy),
              let newExpiry = Self.parse(renewedLease.expiresAt),
              let newRenewBy = Self.parse(renewedLease.renewBy),
              oldExpiry > now,
              newExpiry > oldExpiry,
              newRenewBy > oldRenewBy,
              newRenewBy > now,
              newRenewBy <= newExpiry,
              renewedLease.contractVersion == 1,
              renewedLease.messageType == "writer.lease",
              renewedLease.leaseId == writerLease.leaseId,
              renewedLease.ownerId == writerLease.ownerId,
              renewedLease.repositoryBindingId == writerLease.repositoryBindingId,
              renewedLease.executionRunId == writerLease.executionRunId,
              renewedLease.scopeDigest == writerLease.scopeDigest,
              renewedLease.expectedHead == writerLease.expectedHead,
              renewedLease.allowedRelativePaths == writerLease.allowedRelativePaths,
              renewedLease.issuedAt == writerLease.issuedAt,
              renewedLease.epoch == writerLease.epoch,
              renewedLease.fencingToken == writerLease.fencingToken else { return nil }
        var updated = self
        updated.writerLease = renewedLease
        return updated
    }

    var writerLeaseRenewalEnvelope: [String: Any] {
        [
            "contractVersion": 1,
            "messageType": "writer.lease",
            "leaseId": writerLease.leaseId,
            "ownerId": writerLease.ownerId,
            "repositoryBindingId": writerLease.repositoryBindingId,
            "executionRunId": writerLease.executionRunId,
            "scopeDigest": writerLease.scopeDigest,
            "expectedHead": writerLease.expectedHead,
            "allowedRelativePaths": writerLease.allowedRelativePaths,
            "issuedAt": writerLease.issuedAt,
            "expiresAt": writerLease.expiresAt,
            "renewBy": writerLease.renewBy,
            "epoch": writerLease.epoch,
            "fencingToken": writerLease.fencingToken,
        ]
    }

    func matches(ownerBinding: DesktopCompanionOwnerBinding) -> Bool {
        ownerBindingId == ownerBinding.bindingId
            && organizationId == ownerBinding.organizationId
            && workspaceId == ownerBinding.workspaceId
            && sessionId == ownerBinding.sessionId
            && deviceId == ownerBinding.deviceId
            && repositoryId == ownerBinding.repositoryId
            && goalId == ownerBinding.goalId
            && goalVersionId == ownerBinding.goalVersionId
            && repositoryBindingId == ownerBinding.goalRepoBindingId
            && authorityRevision == ownerBinding.authorityRevision
    }

    init?(
        ownerBinding: DesktopCompanionOwnerBinding,
        readback: ExecutionAdmissionCloudReadback,
        repositoryObservation: DesktopExecutionAdmissionRepositoryObservation? = nil,
        intentId: String? = nil,
        recoveryRequired: Bool = false,
        recoveryRequestedPaths: [String]? = nil,
        now: Date = Date(),
    ) {
        let lease = readback.writerLease
        let engineeringExecutionJobId = readback.engineeringExecutionJobId
        guard readback.contractVersion == 1,
              readback.messageType == "execution.admission.result",
              ownerBinding.expiresAt > now,
              UUID(uuidString: readback.requestId) != nil,
              UUID(uuidString: readback.executionRunId) != nil,
              engineeringExecutionJobId == nil || engineeringExecutionJobId.flatMap({ UUID(uuidString: $0) }) != nil,
              intentId == nil || intentId?.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$", options: .regularExpression) != nil,
              UUID(uuidString: readback.scopeApprovalId) != nil,
              readback.scopeDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              lease.contractVersion == 1,
              lease.messageType == "writer.lease",
              lease.executionRunId == readback.executionRunId,
              lease.ownerId == ownerBinding.deviceId,
              lease.repositoryBindingId == ownerBinding.goalRepoBindingId,
              lease.scopeDigest == readback.scopeDigest,
              !lease.allowedRelativePaths.isEmpty,
              lease.epoch > 0,
              lease.fencingToken > 0,
              repositoryObservation.map({ $0.isValid && $0.head.caseInsensitiveCompare(lease.expectedHead) == .orderedSame }) ?? true,
              recoveryRequired
                ? recoveryRequestedPaths.map({ !$0.isEmpty && DesktopTrustedExecutionPathSelection.canonicalSubset($0, of: lease.allowedRelativePaths) == $0 }) == true
                : recoveryRequestedPaths == nil,
              let expiry = Self.parse(lease.expiresAt),
              expiry > now else {
            return nil
        }

        self.requestId = readback.requestId
        self.engineeringExecutionJobId = engineeringExecutionJobId
        self.intentId = intentId
        self.ownerBindingId = ownerBinding.bindingId
        self.organizationId = ownerBinding.organizationId
        self.workspaceId = ownerBinding.workspaceId
        self.sessionId = ownerBinding.sessionId
        self.deviceId = ownerBinding.deviceId
        self.repositoryId = ownerBinding.repositoryId
        self.goalId = ownerBinding.goalId
        self.goalVersionId = ownerBinding.goalVersionId
        self.repositoryBindingId = ownerBinding.goalRepoBindingId
        self.authorityRevision = ownerBinding.authorityRevision
        self.scopeApprovalId = readback.scopeApprovalId
        self.writerLease = lease
        self.repositoryObservation = repositoryObservation
        self.recoveryRequired = recoveryRequired
        self.recoveryRequestedPaths = recoveryRequestedPaths
    }

    /// Strict bridge payload. It deliberately omits OAuth and capability credentials.
    var bridgeEnvelope: [String: Any] {
        var envelope: [String: Any] = [
            "contractVersion": 1,
            "messageType": "execution.admission.binding",
            "requestId": requestId,
            "ownerBindingId": ownerBindingId,
            "organizationId": organizationId,
            "workspaceId": workspaceId,
            "sessionId": sessionId,
            "deviceId": deviceId,
            "repositoryId": repositoryId,
            "goalId": goalId,
            "goalVersionId": goalVersionId,
            "repositoryBindingId": repositoryBindingId,
            "authorityRevision": authorityRevision,
            "scopeApprovalId": scopeApprovalId,
            "writerLease": [
                "contractVersion": writerLease.contractVersion,
                "messageType": writerLease.messageType,
                "leaseId": writerLease.leaseId,
                "ownerId": writerLease.ownerId,
                "repositoryBindingId": writerLease.repositoryBindingId,
                "executionRunId": writerLease.executionRunId,
                "scopeDigest": writerLease.scopeDigest,
                "expectedHead": writerLease.expectedHead,
                "allowedRelativePaths": writerLease.allowedRelativePaths,
                "issuedAt": writerLease.issuedAt,
                "expiresAt": writerLease.expiresAt,
                "renewBy": writerLease.renewBy,
                "epoch": writerLease.epoch,
                "fencingToken": writerLease.fencingToken,
            ],
        ]
        if let engineeringExecutionJobId {
            envelope["engineeringExecutionJobId"] = engineeringExecutionJobId
        }
        if recoveryRequired, let recoveryRequestedPaths {
            envelope["recoveryRequired"] = true
            envelope["recoveryRequestedPaths"] = recoveryRequestedPaths
        }
        return envelope
    }

    private static func parse(_ value: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: value) ?? ISO8601DateFormatter().date(from: value)
    }
}
