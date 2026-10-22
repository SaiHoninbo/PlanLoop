import Foundation

enum DesktopCapabilityScope: String, Sendable {
    case readonlyFilesystem = "readonly_filesystem"
}

/// A short-lived Cloud-issued bearer capability held only in Desktop memory.
/// Keep this value non-Codable: do not persist, log, or forward its token to a
/// Companion child process.
struct DesktopReadonlyCapabilityGrant: Sendable {
    let capabilityId: String
    let sessionId: String
    let token: String
    let scope: DesktopCapabilityScope
    let expiresAt: Date
}

protocol DesktopReadonlyCapabilityIssuanceCloudAPI: Sendable {
    func issueReadonlyCapability(
        accessToken: String,
        sessionId: String,
        ttlSeconds: Int?,
    ) async throws -> DesktopReadonlyCapabilityGrant
}

enum DesktopCompanionSourceMutationUsageResult: String, Encodable, Sendable {
    case succeeded = "SUCCEEDED"
    case failed = "FAILED"
}

/// Client-reported usage for one source-mutation request. This remains
/// unverified analytics and does not carry Companion credentials or evidence.
struct DesktopCompanionSourceMutationUsageEvent: Encodable, Equatable, Sendable {
    let requestId: String
    let capabilityId = "LOCAL_SOURCE_WRITE"
    let operationId = "runtime.source_mutation"
    let runtimeId = "codex-companion"
    let eventType = "USED"
    let result: DesktopCompanionSourceMutationUsageResult

    init?(requestId: String, result: DesktopCompanionSourceMutationUsageResult) {
        guard let requestUUID = UUID(uuidString: requestId) else { return nil }
        self.requestId = requestUUID.uuidString.lowercased()
        self.result = result
    }
}

protocol DesktopCapabilityUsageEventReportingCloudAPI: Sendable {
    func recordCapabilityUsageEvent(
        capabilityToken: String,
        event: DesktopCompanionSourceMutationUsageEvent,
    ) async throws
}

struct DesktopCompanionUsageEventContext: Equatable, Sendable {
    let requestId: String
    let correlationId: String
    let executionRunId: String
    let sessionId: String
    let expiresAt: Date
}

struct DesktopCompanionTerminalUsageEvent: Equatable, Sendable {
    let requestId: String
    let sessionId: String
    let result: DesktopCompanionSourceMutationUsageResult
}

enum DesktopCompanionUsageEventProjection: Equatable, Sendable {
    case unrelated
    case nonterminal
    case terminal(DesktopCompanionTerminalUsageEvent?)

    static func project(
        _ object: [String: Any],
        matching context: DesktopCompanionUsageEventContext,
    ) -> Self {
        guard object["contractVersion"] as? Int == 1,
              object["messageType"] as? String == "execution.event",
              object["parentRequestId"] as? String == context.requestId,
              object["correlationId"] as? String == context.correlationId,
              object["executionRunId"] as? String == context.executionRunId else {
            return .unrelated
        }

        switch (object["status"] as? String, object["eventType"] as? String) {
        case ("SUCCEEDED", "COMPLETED"):
            return .terminal(DesktopCompanionTerminalUsageEvent(
                requestId: context.requestId,
                sessionId: context.sessionId,
                result: .succeeded,
            ))
        case ("FAILED", "FAILED"), ("PAUSED", "FAILED"):
            return .terminal(DesktopCompanionTerminalUsageEvent(
                requestId: context.requestId,
                sessionId: context.sessionId,
                result: .failed,
            ))
        case ("CANCELLED", "CANCELLED"):
            return .terminal(nil)
        default:
            return .nonterminal
        }
    }
}
