import Foundation

enum GoalGitCustodyPostPushObservationV1Error: Error, Equatable {
    case pushResultMismatch
    case observationNotFresh
    case containmentNotProven
    case remoteDoesNotContainPushedCommit
}

/// Rebuilds the signed observation from a fresh Git-derived post-push read.
/// Containment is accepted only from the remote observation producer, never
/// from booleans supplied by a caller.
enum GoalGitCustodyPostPushObservationV1 {
    static func compose(
        pushResult: GoalGitCustodyPushResultV1,
        remoteObservation: GoalGitCustodyRemoteObservationV1,
        currentFacts: GoalGitCustodyObservationV1Facts,
        now: Date = Date(),
    ) throws -> GoalGitCustodyObservationV1Facts {
        let observationTime = parseTimestamp(remoteObservation.remoteObservedAt)
        guard let observationTime,
              observationTime >= pushResult.completedAt,
              now.timeIntervalSince(observationTime) >= 0,
              now.timeIntervalSince(observationTime) <= 30 else {
            throw GoalGitCustodyPostPushObservationV1Error.observationNotFresh
        }

        guard remoteObservation.registeredRemoteIdentity == pushResult.remoteIdentity,
              remoteObservation.registeredRef == pushResult.ref,
              pushResult.expectedRemoteHead.caseInsensitiveCompare(pushResult.observedRemoteHeadBeforePush) == .orderedSame,
              remoteObservation.remoteHead.caseInsensitiveCompare(pushResult.pushedCommit) == .orderedSame
                  || remoteObservation.remoteAncestors.contains(where: {
                      $0.caseInsensitiveCompare(pushResult.pushedCommit) == .orderedSame
                  }),
              remoteObservation.canonicalHead.caseInsensitiveCompare(pushResult.pushedCommit) == .orderedSame,
              currentFacts.observation.committedSha?.caseInsensitiveCompare(pushResult.pushedCommit) == .orderedSame,
              currentFacts.observation.commitTree != nil else {
            throw GoalGitCustodyPostPushObservationV1Error.pushResultMismatch
        }

        guard remoteObservation.remoteContainment == .proven,
              remoteObservation.integrationContainment == .proven else {
            throw GoalGitCustodyPostPushObservationV1Error.containmentNotProven
        }

        let formatter = ISO8601DateFormatter()
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return try remoteObservation.applying(
            to: currentFacts,
            requestId: UUID().uuidString.lowercased(),
            nonce: UUID().uuidString.lowercased(),
            issuedAt: formatter.string(from: now),
        )
    }

    static func isPostPushReceipt(
        _ receipt: GoalGitCustodyObservationCloudReadback,
        priorReceipt: GoalGitCustodyObservationCloudReadback,
    ) -> Bool {
        receipt.custodyId == priorReceipt.custodyId
            && receipt.revision > priorReceipt.revision
            && receipt.revisionId != priorReceipt.revisionId
            && ["PUSH_OBSERVED", "INTEGRATION_PROVEN"].contains(receipt.state)
            && receipt.decisionDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil
    }

    private static func parseTimestamp(_ value: String) -> Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = formatter.date(from: value) { return date }
        formatter.formatOptions = [.withInternetDateTime]
        return formatter.date(from: value)
    }
}
