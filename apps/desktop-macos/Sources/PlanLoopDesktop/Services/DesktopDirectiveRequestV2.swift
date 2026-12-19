import Foundation

enum DesktopDirectiveRequestV2Error: Error, Equatable {
    case ownerAdmissionMismatch
    case trustedIntentInvalid
    case capabilityDenied
    case requestWindowInvalid
}

/// Strict Desktop projection for the shared Bridge V2 source-mutation shape.
/// The request is an execution projection only; authority remains in the
/// Cloud readback, accepted admission and owner-held callback context.
struct DesktopDirectiveRequestV2: Equatable, Sendable {
    enum Kind: String, Equatable, Sendable {
        case execute = "EXECUTE"
        case continueCloseout = "CONTINUE_CLOSEOUT"
    }

    let directive: Kind
    let messageId: String
    let correlationId: String
    let idempotencyKey: String
    let issuedAt: String
    let expiresAt: String
    let timeoutMs: Int
    let workspaceId: String
    let sessionId: String
    let executionRunId: String
    let goalVersionId: String
    let planVersionId: String
    let repositoryBindingId: String
    let authorityRevision: Int
    let requestedPaths: [String]
    let expectedHead: String
    let action: String

    static func compile(
        readback: DesktopTrustedExecutionIntentReadback,
        ownerBinding: DesktopCompanionOwnerBinding,
        admission: DesktopExecutionAdmissionBinding,
        requestedPaths: [String],
        directive: Kind? = nil,
        requiresSuccessorLineage: Bool = false,
        now: Date = Date(),
        requestId: UUID = UUID(),
        correlationId: UUID = UUID(),
    ) throws -> Self {
        guard admission.matches(ownerBinding: ownerBinding) else {
            throw DesktopDirectiveRequestV2Error.ownerAdmissionMismatch
        }
        guard readback.validates(
            ownerBinding: ownerBinding,
            admission: admission,
            requestedPaths: requestedPaths,
            now: now,
        ),
        readback.allowsSourceMutation(now: now) else {
            throw DesktopDirectiveRequestV2Error.trustedIntentInvalid
        }
        let continuation = readback.directiveIntent.continuationAuthority
        let hasSuccessorLineage = continuation?.successorLineageV1 != nil
        let resolvedDirective = directive ?? (hasSuccessorLineage ? .continueCloseout : .execute)
        if (requiresSuccessorLineage && !hasSuccessorLineage)
            || (hasSuccessorLineage && resolvedDirective != .continueCloseout)
            || (resolvedDirective == .continueCloseout && continuation?.goalDagCompilerInput == nil) {
            throw DesktopDirectiveRequestV2Error.trustedIntentInvalid
        }

        let intent = readback.directiveIntent
        let lease = admission.writerLease
        guard let leaseExpiry = Self.parse(lease.expiresAt),
              let policyExpiry = Self.parse(readback.capabilityPolicyV2.expiresAt) else {
            throw DesktopDirectiveRequestV2Error.requestWindowInvalid
        }
        let expires = min(
            min(now.addingTimeInterval(60), ownerBinding.expiresAt),
            min(leaseExpiry, policyExpiry),
        )
        guard expires > now,
              requestId != correlationId else {
            throw DesktopDirectiveRequestV2Error.requestWindowInvalid
        }

        let formatter = ISO8601DateFormatter()
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return Self(
            directive: resolvedDirective,
            messageId: requestId.uuidString.lowercased(),
            correlationId: correlationId.uuidString.lowercased(),
            idempotencyKey: "directive-\(correlationId.uuidString.lowercased())",
            issuedAt: formatter.string(from: now),
            expiresAt: formatter.string(from: expires),
            timeoutMs: 300_000,
            workspaceId: admission.workspaceId,
            sessionId: admission.sessionId,
            executionRunId: lease.executionRunId,
            goalVersionId: admission.goalVersionId,
            planVersionId: intent.planVersionId,
            repositoryBindingId: admission.repositoryBindingId,
            authorityRevision: admission.authorityRevision,
            requestedPaths: requestedPaths,
            expectedHead: lease.expectedHead,
            action: intent.action,
        )
    }

    /// The exact key set accepted by `parseDirectiveRequestV2` in shared
    /// contracts. No authority flag, bearer, or Cloud credential is emitted.
    var bridgeEnvelope: [String: Any] {
        [
            "contractVersion": 2,
            "messageType": "directive.request",
            "messageId": messageId,
            "correlationId": correlationId,
            "idempotencyKey": idempotencyKey,
            "issuedAt": issuedAt,
            "expiresAt": expiresAt,
            "timeoutMs": timeoutMs,
            "identity": [
                "workspaceId": workspaceId,
                "sessionId": sessionId,
                "executionRunId": executionRunId,
                "goalVersionId": goalVersionId,
                "planVersionId": planVersionId,
                "repositoryBindingId": repositoryBindingId,
                "authorityRevision": authorityRevision,
            ],
            "directive": directive.rawValue,
            "operationClass": "SOURCE_MUTATION",
            "allowedRelativePaths": requestedPaths,
            "expectedHead": expectedHead,
            "requiredCapabilities": ["directive.execute", "lease.fencing"],
            "parameters": ["action": action],
        ]
    }

    func matchesExecutionEvent(_ event: [String: Any], admission: DesktopExecutionAdmissionBinding) -> Bool {
        event["contractVersion"] as? Int == 1
            && event["parentRequestId"] as? String == messageId
            && event["correlationId"] as? String == correlationId
            && event["executionRunId"] as? String == executionRunId
            && event["leaseId"] as? String == admission.writerLease.leaseId
            && event["fencingToken"] as? Int == admission.writerLease.fencingToken
            && admission.writerLease.executionRunId == executionRunId
    }

    func canReevaluateCloseout(event: [String: Any], admission: DesktopExecutionAdmissionBinding, now: Date) -> Bool {
        let error = event["safeError"] as? [String: Any]
        return directive == .continueCloseout
            && Self.parse(expiresAt).map { $0 > now } == true
            && matchesExecutionEvent(event, admission: admission)
            && event["eventType"] as? String == "PROGRESS"
            && event["status"] as? String == "PAUSED"
            && (error?["code"] as? String == "EXTERNAL_DEPENDENCY" || preflightRetryDelay(event: event) != nil)
            && error?["retryable"] as? Bool == true
    }

    /// Only the scoped owner read can signal a delayed retry without new Goal evidence.
    /// The original dispatch deadline and fresh authority checks still apply.
    func preflightRetryDelay(event: [String: Any]) -> TimeInterval? {
        guard let error = event["safeError"] as? [String: Any],
              error["code"] as? String == "INTERNAL_RETRYABLE",
              error["retryable"] as? Bool == true,
              let milliseconds = error["retryAfterMs"] as? Int,
              (1_000...30_000).contains(milliseconds) else { return nil }
        return Double(milliseconds) / 1_000
    }

    private static func parse(_ value: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: value) ?? ISO8601DateFormatter().date(from: value)
    }
}
