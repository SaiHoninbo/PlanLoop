import Foundation

protocol DesktopDispatchedRunReconciliationCloudAPI: Sendable {
    func fetchDispatchedRunReconciliation(
        accessToken: String,
        workspaceId: String,
        sessionId: String,
        jobId: String,
        executionRunId: String,
    ) async throws -> DesktopDispatchedRunReconciliationReadback
}

struct DesktopDispatchedRunReconciliationReadback: Codable, Equatable, Sendable {
    struct Custody: Codable, Equatable, Sendable {
        enum Status: String, Codable, Sendable {
            case fenceRequired = "FENCE_REQUIRED"
            case fenced = "FENCED"
        }

        let status: Status
        let currentEpoch: Int
        let currentFencingToken: Int
        let recoveryId: String?

        private enum CodingKeys: String, CodingKey {
            case status, currentEpoch, currentFencingToken, recoveryId
        }

        func encode(to encoder: any Encoder) throws {
            var fields = encoder.container(keyedBy: CodingKeys.self)
            try fields.encode(status, forKey: .status)
            try fields.encode(currentEpoch, forKey: .currentEpoch)
            try fields.encode(currentFencingToken, forKey: .currentFencingToken)
            // The Companion contract requires an explicit null until Cloud records a fence.
            try fields.encode(recoveryId, forKey: .recoveryId)
        }
    }

    let contractVersion: Int
    let messageType: String
    let observedAt: String
    let jobId: String
    let executionRunId: String
    let goalId: String
    let goalVersionId: String
    let repositoryId: String
    let repositoryBindingId: String
    let deviceId: String
    let sessionId: String
    let authorityRevision: Int
    let leaseId: String
    let leaseEpoch: Int
    let leaseFencingToken: Int
    let approvedRelativePath: String
    let expectedHead: String
    let scopeDigest: String
    let custody: Custody
    let executionAuthority: Bool

    var isValid: Bool {
        guard contractVersion == 1, messageType == "execution.run.dispatched-reconciliation.readback",
              !executionAuthority, authorityRevision > 0, leaseEpoch > 0, leaseFencingToken > 0,
              !approvedRelativePath.isEmpty, approvedRelativePath.utf8.count <= 512,
              !approvedRelativePath.contains("\\"),
              !approvedRelativePath.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains),
              approvedRelativePath.split(separator: "/", omittingEmptySubsequences: false).allSatisfy({
                  !$0.isEmpty && $0 != "." && $0 != ".."
              }),
              expectedHead.range(of: "^(?:[a-f0-9]{40}|[a-f0-9]{64})$", options: .regularExpression) != nil,
              scopeDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else { return false }
        switch custody.status {
        case .fenceRequired:
            return custody.recoveryId == nil && custody.currentEpoch == leaseEpoch && custody.currentFencingToken == leaseFencingToken
        case .fenced:
            return custody.recoveryId.flatMap(UUID.init(uuidString:)) != nil
                && custody.currentEpoch > leaseEpoch && custody.currentFencingToken > leaseFencingToken
        }
    }
}

struct DesktopDispatchedRunObservation: Decodable, Equatable, Sendable {
    let contractVersion: Int
    let messageType: String
    let jobId: String
    let executionRunId: String
    let leaseId: String
    let approvedRelativePath: String
    let expectedHead: String
    let scopeDigest: String
    let checkpointDigest: String
    let rolloutDigest: String
    let toolAttempts: Int
    let localOutcome: String
    let custody: DesktopDispatchedRunReconciliationReadback.Custody
    let executionAuthority: Bool

    func matches(_ cloud: DesktopDispatchedRunReconciliationReadback) -> Bool {
        cloud.isValid && contractVersion == 1 && messageType == "execution.run.dispatched-reconciliation.observation"
            && !executionAuthority && localOutcome == "NO_SOURCE_CHANGES_OBSERVED" && toolAttempts > 0
            && jobId == cloud.jobId && executionRunId == cloud.executionRunId && leaseId == cloud.leaseId
            && approvedRelativePath == cloud.approvedRelativePath && expectedHead == cloud.expectedHead
            && scopeDigest == cloud.scopeDigest && custody == cloud.custody
            && checkpointDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil
            && rolloutDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil
    }
}
