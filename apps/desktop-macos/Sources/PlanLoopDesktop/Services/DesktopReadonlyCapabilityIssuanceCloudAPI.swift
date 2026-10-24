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

protocol DesktopPlatformCapabilityUsageCloudAPI: Sendable {
    func recordCapabilityUsageEvent(
        capability: DesktopReadonlyCapabilityGrant,
        event: DesktopPlatformCapabilityUsageEventV1,
    ) async throws
}
