import Foundation
import CryptoKit

/// Read-only stdio request shape for a Goal-level ACC-2 observation. The
/// request carries exact owner scope but no WriterLease or capability.
struct DesktopSemanticProgressAttemptV1: Codable, Equatable, Sendable {
    let goalId: String
    let repositoryId: String
    let executionRunId: String
    let authorityRevision: Int
    let laneId: String
    let strategyId: String
    let turn: Int
    let attemptOrdinal: Int
    let completionOrdinal: Int
    let startedAt: String
    let completedAt: String
}

struct DesktopSemanticProgressScopeV1: Codable, Equatable, Sendable {
    let organizationId: String
    let workspaceId: String
    let sessionId: String
    let deviceId: String
    let goalId: String
    let goalVersionId: String
    let goalVersionDigest: String
    let repositoryId: String
    let repositoryBindingId: String
    let jobId: String
    let executionRunId: String
    let authorityRevision: Int
}

struct DesktopAcc2ShadowAttemptReportFactsV1: Encodable, Equatable, Sendable {
    let requestId: String
    let nonce: String
    let issuedAt: String
    let organizationId: String
    let workspaceId: String
    let sessionId: String
    let deviceId: String
    let goalId: String
    let goalVersionId: String
    let goalVersionDigest: String
    let repositoryId: String
    let repositoryBindingId: String
    let authorityRevision: Int
    let jobId: String
    let executionRunId: String
    let baselineSemanticRevision: Int
    let attempt: DesktopSemanticProgressAttemptV1

    var isValid: Bool {
        let uuidValues = [requestId, organizationId, workspaceId, sessionId, deviceId, goalId, goalVersionId,
                          repositoryId, repositoryBindingId, jobId, executionRunId]
        return uuidValues.allSatisfy { UUID(uuidString: $0) != nil }
            && nonce.range(of: "^[A-Za-z0-9_-]{16,256}$", options: .regularExpression) != nil
            && DesktopSemanticProgressReadRequestV1.canonicalDate(issuedAt) != nil
            && goalVersionDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil
            && authorityRevision > 0
            && baselineSemanticRevision >= 0
            && attempt.goalId == goalId
            && attempt.repositoryId == repositoryId
            && attempt.executionRunId == executionRunId
            && attempt.authorityRevision == authorityRevision
            && attempt.turn > 0
            && attempt.attemptOrdinal > 0
            && attempt.completionOrdinal > attempt.attemptOrdinal
            && attempt.strategyId.range(of: "^acc2-v1-[a-f0-9]{64}$", options: .regularExpression) != nil
            && (DesktopSemanticProgressReadRequestV1.canonicalDate(attempt.startedAt).map { $0 <= (DesktopSemanticProgressReadRequestV1.canonicalDate(attempt.completedAt) ?? .distantPast) } ?? false)
    }

    func canonicalBytes() -> Data {
        ProviderContractV11.canonicalBytes(domain: "ACC2_SHADOW_ATTEMPT_REPORT", fields: [
            ("request_id", requestId), ("nonce", nonce), ("issued_at", issuedAt),
            ("organization_id", organizationId), ("workspace_id", workspaceId),
            ("session_id", sessionId), ("device_id", deviceId),
            ("goal_id", goalId), ("goal_version_id", goalVersionId),
            ("goal_version_digest", goalVersionDigest), ("repository_id", repositoryId),
            ("repository_binding_id", repositoryBindingId), ("authority_revision", String(authorityRevision)),
            ("job_id", jobId), ("execution_run_id", executionRunId),
            ("baseline_semantic_revision", String(baselineSemanticRevision)),
            ("attempt_goal_id", attempt.goalId), ("attempt_repository_id", attempt.repositoryId),
            ("attempt_execution_run_id", attempt.executionRunId), ("attempt_authority_revision", String(attempt.authorityRevision)),
            ("lane_id", attempt.laneId), ("strategy_id", attempt.strategyId), ("turn", String(attempt.turn)),
            ("attempt_ordinal", String(attempt.attemptOrdinal)), ("completion_ordinal", String(attempt.completionOrdinal)),
            ("attempt_started_at", attempt.startedAt), ("attempt_completed_at", attempt.completedAt),
        ])
    }
}

struct DesktopAcc2ShadowAttemptReportEnvelopeV1: Encodable, Equatable, Sendable {
    let contractVersion: Int
    let messageType: String
    let facts: DesktopAcc2ShadowAttemptReportFactsV1
    let deviceKeySignature: String

    init(facts: DesktopAcc2ShadowAttemptReportFactsV1, deviceKeySignature: String) {
        self.contractVersion = 1
        self.messageType = "semantic.progress.attempt.report"
        self.facts = facts
        self.deviceKeySignature = deviceKeySignature
    }
}

struct DesktopAcc2ShadowAttemptReportReceiptV1: Decodable, Equatable, Sendable {
    struct Scope: Decodable, Equatable, Sendable {
        let organizationId: String
        let workspaceId: String
        let sessionId: String
        let membershipId: String
        let deviceId: String
        let goalId: String
        let goalVersionId: String
        let goalVersionDigest: String
        let repositoryId: String
        let repositoryBindingId: String
        let authorityRevision: Int
        let jobId: String
        let executionRunId: String
    }

    struct Gain: Decodable, Equatable, Sendable {
        let value: String
        let sourceRefs: [String]
        let observedAt: String
    }

    let state: String
    let reportId: String
    let sequence: Int
    let requestId: String
    let reportDigest: String
    let acceptedAt: String
    let scope: Scope
    let attempt: DesktopSemanticProgressAttemptV1
    let source: String
    let attemptAttribution: String
    let gains: [String: Gain]
    let executionControl: String
    let enforcement: String

    func matches(_ facts: DesktopAcc2ShadowAttemptReportFactsV1, deviceKeySignature: String, membershipId: String) -> Bool {
        let gainKeys: Set<String> = ["NEW_EVIDENCE", "NEW_STATE", "NEW_CLAIM", "NEW_ARTIFACT", "NEW_FAILURE_CLASS", "NEW_DEPENDENCY"]
        let requestDigest = SHA256.hash(data: facts.canonicalBytes()).map { String(format: "%02x", $0) }.joined()
        let expectedDigest = SHA256.hash(data: Data("\(requestDigest):\(deviceKeySignature)".utf8)).map { String(format: "%02x", $0) }.joined()
        let acceptedDate = DesktopSemanticProgressReadRequestV1.canonicalDate(acceptedAt)
        let attemptCompletedAt = DesktopSemanticProgressReadRequestV1.date(facts.attempt.completedAt)
        let acceptedAfterAttempt = acceptedDate.flatMap { accepted in attemptCompletedAt.map { accepted >= $0 } } ?? false
        return ["RECORDED", "REPLAY"].contains(state)
            && UUID(uuidString: reportId) != nil
            && sequence > 0
            && requestId == facts.requestId
            && reportDigest == expectedDigest
            && acceptedDate != nil
            && acceptedAfterAttempt
            && scope.organizationId == facts.organizationId
            && scope.workspaceId == facts.workspaceId
            && scope.sessionId == facts.sessionId
            && scope.membershipId == membershipId
            && scope.deviceId == facts.deviceId
            && scope.goalId == facts.goalId
            && scope.goalVersionId == facts.goalVersionId
            && scope.goalVersionDigest == facts.goalVersionDigest
            && scope.repositoryId == facts.repositoryId
            && scope.repositoryBindingId == facts.repositoryBindingId
            && scope.authorityRevision == facts.authorityRevision
            && scope.jobId == facts.jobId
            && scope.executionRunId == facts.executionRunId
            && attempt == facts.attempt
            && source == "DEVICE_SIGNED_REPORT"
            && attemptAttribution == "NOT_PROVEN"
            && Set(gains.keys) == gainKeys
            && gains.values.allSatisfy { $0.value == "NOT_PROVEN" && $0.sourceRefs.isEmpty && $0.observedAt == acceptedAt }
            && executionControl == "NONE"
            && enforcement == "DISABLED"
    }
}

struct DesktopAcc2ShadowAttemptReportReadbackV1: Decodable, Equatable, Sendable {
    struct Scope: Decodable, Equatable, Sendable {
        let organizationId: String
        let workspaceId: String
        let sessionId: String
        let membershipId: String
        let deviceId: String
        let goalId: String
        let goalVersionId: String
        let goalVersionDigest: String
        let repositoryId: String
        let repositoryBindingId: String
        let authorityRevision: Int
    }

    struct Report: Decodable, Equatable, Sendable {
        let reportId: String
        let sequence: Int
        let requestId: String
        let reportDigest: String
        let acceptedAt: String
        let source: String
        let attemptAttribution: String
        let scope: DesktopAcc2ShadowAttemptReportReceiptV1.Scope
        let attempt: DesktopSemanticProgressAttemptV1
        let gains: [String: DesktopAcc2ShadowAttemptReportReceiptV1.Gain]
        let executionControl: String
        let enforcement: String

        var isValidShadowReport: Bool {
            let expectedGainKeys: Set<String> = ["NEW_EVIDENCE", "NEW_STATE", "NEW_CLAIM", "NEW_ARTIFACT", "NEW_FAILURE_CLASS", "NEW_DEPENDENCY"]
            return UUID(uuidString: reportId) != nil
                && UUID(uuidString: requestId) != nil
                && sequence > 0
                && reportDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil
                && DesktopSemanticProgressReadRequestV1.canonicalDate(acceptedAt) != nil
                && source == "DEVICE_SIGNED_REPORT"
                && attemptAttribution == "NOT_PROVEN"
                && attempt.goalId == scope.goalId
                && attempt.repositoryId == scope.repositoryId
                && attempt.executionRunId == scope.executionRunId
                && attempt.authorityRevision == scope.authorityRevision
                && attempt.strategyId.range(of: "^acc2-v1-[a-f0-9]{64}$", options: .regularExpression) != nil
                && Set(gains.keys) == expectedGainKeys
                && gains.values.allSatisfy { $0.value == "NOT_PROVEN" && $0.sourceRefs.isEmpty && $0.observedAt == acceptedAt }
                && executionControl == "NONE"
                && enforcement == "DISABLED"
        }
    }

    let schemaVersion: Int
    let state: String
    let scope: Scope
    let observedThrough: String
    let reports: [Report]
    let nextBeforeSequence: Int?
    let hasMore: Bool
    let executionControl: String
    let enforcement: String

    func isValid(expectedScope: Scope) -> Bool {
        guard schemaVersion == 1, state == "PROJECTED", scope == expectedScope,
              DesktopSemanticProgressReadRequestV1.canonicalDate(observedThrough) != nil,
              reports.count <= 64, executionControl == "NONE", enforcement == "DISABLED",
              reports.allSatisfy({ $0.isValidShadowReport && $0.scope.organizationId == scope.organizationId
                && $0.scope.workspaceId == scope.workspaceId && $0.scope.sessionId == scope.sessionId
                && $0.scope.membershipId == scope.membershipId && $0.scope.deviceId == scope.deviceId
                && $0.scope.goalId == scope.goalId && $0.scope.goalVersionId == scope.goalVersionId
                && $0.scope.goalVersionDigest == scope.goalVersionDigest && $0.scope.repositoryId == scope.repositoryId
                && $0.scope.repositoryBindingId == scope.repositoryBindingId && $0.scope.authorityRevision == scope.authorityRevision }),
              zip(reports, reports.dropFirst()).allSatisfy({ $0.sequence < $1.sequence }) else { return false }
        if let nextBeforeSequence {
            guard nextBeforeSequence > 0,
                  reports.first.map({ nextBeforeSequence == $0.sequence }) ?? false,
                  hasMore else { return false }
        } else if hasMore || reports.isEmpty && nextBeforeSequence != nil {
            return false
        }
        return true
    }
}

struct DesktopSemanticProgressReadRequestV1: Decodable, Equatable, Sendable {
    let requestId: String
    let scope: DesktopSemanticProgressScopeV1
    let attempt: DesktopSemanticProgressAttemptV1
    let baselineSemanticRevision: Int

    static func parse(_ data: Data) throws -> Self {
        guard data.count <= 16 * 1024,
              let object = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              Set(object.keys) == ["contractVersion", "messageType", "requestId", "scope", "attempt", "baselineSemanticRevision"],
              object["contractVersion"] as? Int == 1,
              object["messageType"] as? String == "semantic.progress.read.request",
              let requestId = object["requestId"] as? String,
              UUID(uuidString: requestId) != nil,
              let attemptObject = object["attempt"] as? [String: Any],
              Set(attemptObject.keys) == ["goalId", "repositoryId", "executionRunId", "authorityRevision", "laneId", "strategyId", "turn", "attemptOrdinal", "completionOrdinal", "startedAt", "completedAt"],
              let scopeObject = object["scope"] as? [String: Any],
              Set(scopeObject.keys) == ["organizationId", "workspaceId", "sessionId", "deviceId", "goalId", "goalVersionId", "goalVersionDigest", "repositoryId", "repositoryBindingId", "jobId", "executionRunId", "authorityRevision"],
              let baseline = object["baselineSemanticRevision"] as? Int,
              baseline >= 0 else { throw ParseError.invalidRequest }

        let attempt = try JSONDecoder().decode(DesktopSemanticProgressAttemptV1.self, from: JSONSerialization.data(withJSONObject: attemptObject))
        let scope = try JSONDecoder().decode(DesktopSemanticProgressScopeV1.self, from: JSONSerialization.data(withJSONObject: scopeObject))
        guard [scope.organizationId, scope.workspaceId, scope.sessionId, scope.deviceId, scope.goalId, scope.goalVersionId, scope.repositoryId, scope.repositoryBindingId, scope.jobId, scope.executionRunId].allSatisfy({ UUID(uuidString: $0) != nil }),
              scope.authorityRevision > 0,
              scope.goalVersionDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              attempt.goalId == scope.goalId,
              attempt.repositoryId == scope.repositoryId,
              attempt.executionRunId == scope.executionRunId,
              attempt.authorityRevision == scope.authorityRevision,
              attempt.authorityRevision > 0,
              attempt.turn > 0,
              attempt.attemptOrdinal > 0,
              attempt.completionOrdinal > attempt.attemptOrdinal,
              attempt.laneId.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$", options: .regularExpression) != nil,
              attempt.strategyId.range(of: "^acc2-v1-[a-f0-9]{64}$", options: .regularExpression) != nil,
              let started = canonicalDate(attempt.startedAt),
              let completed = canonicalDate(attempt.completedAt),
              started <= completed else { throw ParseError.invalidRequest }
        return Self(requestId: requestId.lowercased(), scope: scope, attempt: attempt, baselineSemanticRevision: baseline)
    }

    static func date(_ value: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: value) ?? ISO8601DateFormatter().date(from: value)
    }

    static func canonicalDate(_ value: String) -> Date? {
        guard let parsed = date(value) else { return nil }
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.string(from: parsed) == value ? parsed : nil
    }

    enum ParseError: Error { case invalidRequest }
}

struct DesktopSemanticProgressAttemptReportRequestV1: Decodable, Equatable, Sendable {
    let requestId: String
    let nonce: String
    let issuedAt: String
    let scope: DesktopSemanticProgressScopeV1
    let attempt: DesktopSemanticProgressAttemptV1
    let baselineSemanticRevision: Int

    static func parse(_ data: Data) throws -> Self {
        guard data.count <= 16 * 1024,
              let object = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              Set(object.keys) == ["contractVersion", "messageType", "requestId", "nonce", "issuedAt", "scope", "attempt", "baselineSemanticRevision"],
              object["contractVersion"] as? Int == 1,
              object["messageType"] as? String == "semantic.progress.attempt.report.request",
              let requestId = object["requestId"] as? String, UUID(uuidString: requestId) != nil,
              let nonce = object["nonce"] as? String, nonce.range(of: "^[A-Za-z0-9_-]{16,256}$", options: .regularExpression) != nil,
              let issuedAt = object["issuedAt"] as? String, DesktopSemanticProgressReadRequestV1.canonicalDate(issuedAt) != nil,
              let baseline = object["baselineSemanticRevision"] as? Int, baseline >= 0,
              let parsedReadRequest = try? DesktopSemanticProgressReadRequestV1.parse(JSONSerialization.data(withJSONObject: [
                "contractVersion": 1,
                "messageType": "semantic.progress.read.request",
                "requestId": requestId,
                "scope": object["scope"] as Any,
                "attempt": object["attempt"] as Any,
                "baselineSemanticRevision": baseline,
              ])) else { throw DesktopSemanticProgressReadRequestV1.ParseError.invalidRequest }
        return Self(requestId: requestId.lowercased(), nonce: nonce, issuedAt: issuedAt,
                    scope: parsedReadRequest.scope, attempt: parsedReadRequest.attempt,
                    baselineSemanticRevision: baseline)
    }
}

/// The current Cloud claim-graph readback is Goal-scoped and does not bind an
/// individual event to this Job/Run/attempt. Timestamp overlap cannot establish
/// causality, so all per-attempt information-gain dimensions stay NOT_PROVEN.
enum DesktopSemanticProgressProjectionV1 {
    static let maximumGraphBytes = 256 * 1024

    static func attachingReportedAttemptHistoryV1(
        _ history: DesktopAcc2ShadowAttemptReportReadbackV1,
        expectedScope: DesktopSemanticProgressScopeV1,
        expectedMembershipId: String,
        to response: [String: Any],
    ) -> [String: Any]? {
        let historyScope = history.scope
        guard var sharedGoalProgress = response["sharedGoalProgressV1"] as? [String: Any],
              history.isValid(expectedScope: history.scope),
              historyScope.organizationId == expectedScope.organizationId,
              historyScope.workspaceId == expectedScope.workspaceId,
              historyScope.sessionId == expectedScope.sessionId,
              historyScope.membershipId == expectedMembershipId,
              historyScope.deviceId == expectedScope.deviceId,
              historyScope.goalId == expectedScope.goalId,
              historyScope.goalVersionId == expectedScope.goalVersionId,
              historyScope.goalVersionDigest == expectedScope.goalVersionDigest,
              historyScope.repositoryId == expectedScope.repositoryId,
              historyScope.repositoryBindingId == expectedScope.repositoryBindingId,
              historyScope.authorityRevision == expectedScope.authorityRevision,
              sharedGoalProgress["attemptAttribution"] as? String == "NOT_PROVEN",
              sharedGoalProgress["scope"] as? String == "GOAL_SHARED" else { return nil }
        let reports: [[String: Any]] = history.reports.map { report in
            let attempt = report.attempt
            return [
                "reportId": report.reportId,
                "sequence": report.sequence,
                "reportDigest": report.reportDigest,
                "acceptedAt": report.acceptedAt,
                "jobId": report.scope.jobId,
                "attempt": [
                    "goalId": attempt.goalId,
                    "repositoryId": attempt.repositoryId,
                    "executionRunId": attempt.executionRunId,
                    "authorityRevision": attempt.authorityRevision,
                    "laneId": attempt.laneId,
                    "strategyId": attempt.strategyId,
                    "turn": attempt.turn,
                    "attemptOrdinal": attempt.attemptOrdinal,
                    "completionOrdinal": attempt.completionOrdinal,
                    "startedAt": attempt.startedAt,
                    "completedAt": attempt.completedAt,
                ] as [String: Any],
            ]
        }
        sharedGoalProgress["reportedAttemptHistoryV1"] = [
            "contractVersion": 1,
            "source": "CLOUD_DEVICE_SIGNED_SHADOW_REPORTS",
            "attemptAttribution": "NOT_PROVEN",
            "observedThrough": history.observedThrough,
            "reports": reports,
            "hasMore": history.hasMore,
            "nextBeforeSequence": history.nextBeforeSequence.map { $0 as Any } ?? NSNull(),
        ] as [String: Any]
        var result = response
        result["sharedGoalProgressV1"] = sharedGoalProgress
        return result
    }

    static func notProvenResponse(
        request: DesktopSemanticProgressReadRequestV1,
        observedThrough: Date = Date(),
    ) throws -> [String: Any] {
        let timestamp = canonicalTimestamp(observedThrough)
        let gains = Dictionary(uniqueKeysWithValues: ["NEW_EVIDENCE", "NEW_STATE", "NEW_CLAIM", "NEW_ARTIFACT", "NEW_FAILURE_CLASS", "NEW_DEPENDENCY"].map { key in
            (key, ["value": "NOT_PROVEN", "sourceRefs": [String](), "observedAt": timestamp] as [String: Any])
        })
        return ["contractVersion": 1, "messageType": "semantic.progress.read.response", "requestId": request.requestId,
                "scope": try JSONSerialization.jsonObject(with: JSONEncoder().encode(request.scope)),
                "attempt": try JSONSerialization.jsonObject(with: JSONEncoder().encode(request.attempt)),
                "observedThrough": timestamp, "gains": gains]
    }

    static func response(
        request: DesktopSemanticProgressReadRequestV1,
        currentScope: DesktopSemanticProgressScopeV1,
        rawCloudBody: Data,
        observedThrough: Date = Date(),
    ) throws -> [String: Any] {
        guard request.scope == currentScope,
              rawCloudBody.count <= maximumGraphBytes,
              let graph = try JSONSerialization.jsonObject(with: rawCloudBody) as? [String: Any],
              graph["goalId"] as? String == request.scope.goalId,
              let claims = graph["claims"] as? [[String: Any]],
              let evidence = graph["evidenceItems"] as? [[String: Any]],
              let verifications = graph["verifications"] as? [[String: Any]],
              let edges = graph["edges"] as? [[String: Any]],
              let dependencies = graph["evidenceDependencyApplicability"] as? [[String: Any]],
              let coverage = graph["goalClaimCoverage"] as? [String: Any],
              coverage["state"] as? String == "PROJECTED",
              coverage["goalVersionId"] as? String == request.scope.goalVersionId,
              (coverage["goalVersionDigest"] as? String)?.lowercased() == request.scope.goalVersionDigest.lowercased(),
              let semanticRevision = coverage["semanticRevision"] as? Int,
              semanticRevision >= request.baselineSemanticRevision,
              claims.count <= 2_048, evidence.count <= 2_048, verifications.count <= 2_048,
              edges.count <= 4_096, dependencies.count == evidence.count,
              let contradictionSearch = graph["contradictionSearch"] as? [String: Any],
              let sourceSnapshot = contradictionSearch["sourceSnapshot"] as? [String: Any],
              let sourceDigest = sourceSnapshot["digest"] as? String,
              sourceDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
            throw ProjectionError.readbackNotProven
        }

        guard DesktopSemanticProgressReadRequestV1.date(request.attempt.startedAt) != nil,
              let end = DesktopSemanticProgressReadRequestV1.date(request.attempt.completedAt) else {
            throw ProjectionError.readbackNotProven
        }
        guard observedThrough >= end else { throw ProjectionError.readbackNotProven }
        let observedAt = canonicalTimestamp(observedThrough)
        // This Goal-level readback has no authoritative Job/Run/attempt
        // causality, so timestamp overlap cannot be used to claim progress.
        let sourceRef = "claim-graph:\(sourceDigest)"
        let gains = Dictionary(uniqueKeysWithValues: ["NEW_EVIDENCE", "NEW_STATE", "NEW_CLAIM", "NEW_ARTIFACT", "NEW_FAILURE_CLASS", "NEW_DEPENDENCY"].map { key in
            (key, ["value": "NOT_PROVEN", "sourceRefs": [sourceRef], "observedAt": observedAt] as [String: Any])
        })
        let sharedGoalProgressV1: [String: Any] = [
            "contractVersion": 1,
            "scope": "GOAL_SHARED",
            "attemptAttribution": "NOT_PROVEN",
            "baselineSemanticRevision": request.baselineSemanticRevision,
            "observedSemanticRevision": semanticRevision,
            "revisionAdvanced": semanticRevision > request.baselineSemanticRevision,
            "sourceSnapshotDigest": sourceDigest,
            "observedAt": observedAt,
        ]
        return ["contractVersion": 1, "messageType": "semantic.progress.read.response", "requestId": request.requestId,
                "scope": try JSONSerialization.jsonObject(with: JSONEncoder().encode(request.scope)),
                "attempt": try JSONSerialization.jsonObject(with: JSONEncoder().encode(request.attempt)),
                "observedThrough": observedAt, "gains": gains, "sharedGoalProgressV1": sharedGoalProgressV1]
    }

    private static func canonicalTimestamp(_ value: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.string(from: value)
    }

    enum ProjectionError: Error { case readbackNotProven }
}
