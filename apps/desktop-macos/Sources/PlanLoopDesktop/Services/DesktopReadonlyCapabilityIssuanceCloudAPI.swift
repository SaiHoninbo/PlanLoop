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
