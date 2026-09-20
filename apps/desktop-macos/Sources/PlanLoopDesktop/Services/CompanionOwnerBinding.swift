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
        self.bindingId = "owner-binding-\(readback.identity.sessionId)-\(readback.identity.authorityRevision)"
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
