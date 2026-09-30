import Foundation

/// Separate per-run authority projection for the bundled Companion. The
/// authenticated owner binding remains a sibling identity/callback envelope;
/// execution scope and fencing are carried only by this Cloud admission result.
struct DesktopExecutionAdmissionBinding: Equatable, Sendable {
    let requestId: String
    let engineeringExecutionJobId: String?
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
    let writerLease: ExecutionAdmissionWriterLease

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
              let expiry = Self.parse(lease.expiresAt),
              expiry > now else {
            return nil
        }

        self.requestId = readback.requestId
        self.engineeringExecutionJobId = engineeringExecutionJobId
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
    }

    /// Strict bridge payload. It deliberately omits OAuth and capability credentials.
    var bridgeEnvelope: [String: Any] {
        [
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
    }

    private static func parse(_ value: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: value) ?? ISO8601DateFormatter().date(from: value)
    }
}
