import Foundation

/// A token-free, Cloud-readback-derived owner envelope for the sibling
/// Companion process.  The Desktop keeps the authenticated Cloud session and
/// only serializes exact identity/fencing facts plus fixed capability names.
struct DesktopCompanionOwnerBinding: Equatable, Sendable {
    let bindingId: String
    let organizationId: String
    let workspaceId: String
    let sessionId: String
    let deviceId: String
    let repositoryId: String
    let goalId: String
    let goalVersionId: String
    let goalRepoBindingId: String
    let expectedHead: String
    let authorityRevision: Int
    let writerLeaseId: String
    let writerEpoch: Int
    let writerFencingToken: Int
    let issuedAt: Date
    let expiresAt: Date

    /// Stable Cloud owner/lease identity. Local envelope timestamps are
    /// refreshed with each readback and must not masquerade as an authority change.
    func hasSameAuthorityIdentity(as other: Self) -> Bool {
        bindingId == other.bindingId
            && organizationId == other.organizationId
            && workspaceId == other.workspaceId
            && sessionId == other.sessionId
            && deviceId == other.deviceId
            && repositoryId == other.repositoryId
            && goalId == other.goalId
            && goalVersionId == other.goalVersionId
            && goalRepoBindingId == other.goalRepoBindingId
            && expectedHead == other.expectedHead
            && authorityRevision == other.authorityRevision
            && writerLeaseId == other.writerLeaseId
            && writerEpoch == other.writerEpoch
            && writerFencingToken == other.writerFencingToken
    }

    /// Exact owner envelope identity for expiry timers.
    func hasSameLocalEnvelope(as other: Self) -> Bool {
        hasSameAuthorityIdentity(as: other) && issuedAt == other.issuedAt && expiresAt == other.expiresAt
    }

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.hasSameAuthorityIdentity(as: rhs)
    }

    init?(
        authority: DesktopIdentityAuthority,
        readback: EngineeringWorkStatusCloudReadback,
        now: Date = Date(),
    ) {
        guard authority.organizationId == readback.identity.organizationId,
              authority.workspaceId == readback.identity.workspaceId,
              authority.sessionId == readback.identity.sessionId,
              authority.deviceId == readback.identity.deviceId,
              authority.authorityRevision == readback.identity.authorityRevision,
              (authority.repositoryId == nil || authority.repositoryId == readback.repository.repositoryId),
              (authority.goalId == nil || authority.goalId == readback.goal.goalId),
              (authority.goalVersionId == nil || authority.goalVersionId == readback.goal.goalVersionId),
              (authority.goalRepoBindingId == nil || authority.goalRepoBindingId == readback.repository.repositoryBindingId),
              let repositoryId = authority.repositoryId ?? readback.repository.repositoryId,
              let goalId = authority.goalId ?? readback.goal.goalId,
              let goalVersionId = authority.goalVersionId ?? readback.goal.goalVersionId,
              let goalRepoBindingId = authority.goalRepoBindingId ?? readback.repository.repositoryBindingId,
              let expectedHead = readback.repository.currentHead,
              Self.isHeadDigest(expectedHead),
              let leaseId = readback.writer.leaseId,
              let epoch = readback.writer.epoch,
              let fencingToken = readback.writer.fencingToken,
              epoch > 0,
              fencingToken > 0,
              readback.writer.status == "ACTIVE",
              readback.writer.writerAuthority == "ACTIVE",
              let cloudExpiry = Self.parse(readback.writer.expiresAt),
              cloudExpiry > now else {
            return nil
        }
        let expiry = min(cloudExpiry, now.addingTimeInterval(300))
        guard expiry > now else { return nil }
        self.bindingId = Self.identifier(sessionId: authority.sessionId, authorityRevision: authority.authorityRevision)
        self.organizationId = readback.identity.organizationId
        self.workspaceId = readback.identity.workspaceId
        self.sessionId = readback.identity.sessionId
        self.deviceId = readback.identity.deviceId
        self.repositoryId = repositoryId
        self.goalId = goalId
        self.goalVersionId = goalVersionId
        self.goalRepoBindingId = goalRepoBindingId
        self.expectedHead = expectedHead
        self.authorityRevision = readback.identity.authorityRevision
        self.writerLeaseId = leaseId
        self.writerEpoch = epoch
        self.writerFencingToken = fencingToken
        self.issuedAt = now
        self.expiresAt = expiry
    }

    /// The first Job creates its WriterLease before a Companion owner can
    /// exist. Build the owner from that authenticated Cloud response.
    init?(
        authority: DesktopIdentityAuthority,
        admitted: ExecutionAdmissionCloudReadback,
        job: EngineeringExecutionJobClaim,
        now: Date = Date(),
    ) {
        let lease = admitted.writerLease
        guard let intentId = authority.projectRef,
              DesktopAutomaticExecutionDispatchPolicy.matches(job: job, authority: authority, intentId: intentId),
              admitted.engineeringExecutionJobId == job.jobId,
              admitted.contractVersion == 1, admitted.messageType == "execution.admission.result",
              lease.contractVersion == 1, lease.messageType == "writer.lease",
              lease.ownerId == authority.deviceId, lease.repositoryBindingId == job.repositoryBindingId,
              lease.executionRunId == admitted.executionRunId, lease.scopeDigest == admitted.scopeDigest,
              DesktopAutomaticExecutionDispatchPolicy.executionPaths(for: job, leasePaths: lease.allowedRelativePaths) != nil,
              Self.isHeadDigest(lease.expectedHead), lease.epoch > 0, lease.fencingToken > 0,
              let leaseExpiry = Self.parse(lease.expiresAt), leaseExpiry > now else { return nil }
        self.bindingId = Self.identifier(sessionId: authority.sessionId, authorityRevision: authority.authorityRevision)
        self.organizationId = authority.organizationId
        self.workspaceId = authority.workspaceId
        self.sessionId = authority.sessionId
        self.deviceId = authority.deviceId
        self.repositoryId = job.repositoryId
        self.goalId = job.goalId
        self.goalVersionId = job.goalVersionId
        self.goalRepoBindingId = job.repositoryBindingId
        self.expectedHead = lease.expectedHead
        self.authorityRevision = authority.authorityRevision
        self.writerLeaseId = lease.leaseId
        self.writerEpoch = lease.epoch
        self.writerFencingToken = lease.fencingToken
        self.issuedAt = now
        self.expiresAt = min(leaseExpiry, now.addingTimeInterval(300))
    }

    static func identifier(sessionId: String, authorityRevision: Int) -> String {
        "owner-binding-\(sessionId)-\(authorityRevision)"
    }

    /// JSON-safe bridge representation. No access token, cookie, secret,
    /// command, or callback implementation is included.
    var bridgeEnvelope: [String: Any] {
        let formatter = ISO8601DateFormatter()
        return [
            "contractVersion": 1,
            "messageType": "owner.binding",
            "bindingId": bindingId,
            "ownerRole": "DESKTOP_AUTHENTICATED_CLOUD_OWNER",
            "organizationId": organizationId,
            "workspaceId": workspaceId,
            "sessionId": sessionId,
            "deviceId": deviceId,
            "repositoryId": repositoryId,
            "goalId": goalId,
            "goalVersionId": goalVersionId,
            "goalRepoBindingId": goalRepoBindingId,
            "expectedHead": expectedHead,
            "authorityRevision": authorityRevision,
            "writerLeaseId": writerLeaseId,
            "writerEpoch": writerEpoch,
            "writerFencingToken": writerFencingToken,
            "capabilityReferences": [
                "workContextReader": "cloud.work-context.reader",
                "writerAdmission": "cloud.writer.admission",
                "runtimeChannels": "cloud.trusted-runtime.channels",
                "materialAuthorization": "cloud.material-authorization",
            ],
            "issuedAt": formatter.string(from: issuedAt),
            "expiresAt": formatter.string(from: expiresAt),
        ]
    }

    private static func isHeadDigest(_ value: String) -> Bool {
        let pattern = "^[a-fA-F0-9]{40}([a-fA-F0-9]{24})?$"
        return value.range(of: pattern, options: .regularExpression) != nil
    }

    private static func parse(_ value: String?) -> Date? {
        guard let value else { return nil }
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: value) ?? ISO8601DateFormatter().date(from: value)
    }
}
