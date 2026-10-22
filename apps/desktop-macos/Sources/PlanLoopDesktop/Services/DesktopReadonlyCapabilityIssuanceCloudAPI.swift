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

/// A terminal Companion execution result projected by Desktop only after it
/// matches the exact directive and lease held by the active owner session.
/// This is usage telemetry, never execution evidence or PM acceptance.
struct DesktopPlatformCapabilityUsageEventV1: Encodable, Equatable, Sendable {
    let requestId: String
    let capabilityId: String
    let operationId: String
    let runtimeId: String
    let eventType: DesktopCapabilityUsageEventTypeV1
    let result: DesktopCapabilityUsageResultV1

    var isAllowlistedRuntimeProjection: Bool {
        guard runtimeId == "codex-companion" else { return false }
        switch (capabilityId, operationId, eventType, result) {
        case ("LOCAL_SOURCE_WRITE", "runtime.source_mutation", .used, .succeeded),
             ("LOCAL_SOURCE_WRITE", "runtime.source_mutation", .used, .failed),
             ("LOCAL_SOURCE_WRITE", "runtime.source_mutation", .unmetDemand, .denied),
             ("TEST_BUILD", "runtime.test_build", .used, .succeeded),
             ("TEST_BUILD", "runtime.test_build", .used, .failed):
            return true
        default:
            return false
        }
    }
}

protocol DesktopPlatformCapabilityUsageCloudAPI: Sendable {
    func recordCapabilityUsageEvent(
        capability: DesktopReadonlyCapabilityGrant,
        event: DesktopPlatformCapabilityUsageEventV1,
    ) async throws
}
