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

enum DesktopCapabilityUsageEventTypeV1: String, Encodable, Equatable, Sendable {
    case used = "USED"
    case unmetDemand = "UNMET_DEMAND"
}

enum DesktopCapabilityUsageResultV1: String, Encodable, Equatable, Sendable {
    case succeeded = "SUCCEEDED"
    case failed = "FAILED"
    case denied = "DENIED"
}

/// Companion telemetry remains distinct from execution evidence and PM acceptance.
struct DesktopPlatformCapabilityUsageEventV1: Encodable, Equatable, Sendable {
    let requestId: String
    let capabilityId: String
    let operationId: String
    let runtimeId: String
    let eventType: DesktopCapabilityUsageEventTypeV1
    let result: DesktopCapabilityUsageResultV1
}

/// Cloud's immutable acknowledgement for one usage event. The receipt is
/// correlation data for a later authorized readback; it is not execution
/// evidence or PM acceptance.
struct DesktopCapabilityUsageEventReceipt: Decodable, Equatable, Sendable {
    let eventId: String
    let eventDigest: String
    let occurredAt: String
    let idempotent: Bool

    var isValid: Bool {
        let fractionalISO8601 = ISO8601DateFormatter()
        fractionalISO8601.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard UUID(uuidString: eventId) != nil,
              eventDigest.count == 64,
              eventDigest.allSatisfy(\.isHexDigit),
              (fractionalISO8601.date(from: occurredAt) != nil || ISO8601DateFormatter().date(from: occurredAt) != nil) else {
            return false
        }
        return true
    }
}

protocol DesktopPlatformCapabilityUsageCloudAPI: Sendable {
    @discardableResult
    func recordCapabilityUsageEvent(
        capability: DesktopReadonlyCapabilityGrant,
        event: DesktopPlatformCapabilityUsageEventV1,
    ) async throws -> DesktopCapabilityUsageEventReceipt
}
