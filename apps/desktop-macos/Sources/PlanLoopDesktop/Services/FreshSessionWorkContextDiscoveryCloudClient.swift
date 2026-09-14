import Foundation

/// Optional, explicitly invoked transport for a fresh-session candidate
/// readback. Keeping this outside DesktopIdentityCloudAPI makes the baseline
/// lifecycle incapable of acquiring a new automatic discovery side effect.
protocol DesktopFreshSessionWorkContextDiscoveryCloudAPI: Sendable {
    func fetchFreshSessionWorkContext(
        accessToken: String,
        workspaceId: String?,
        repositoryId: String?,
        projectRef: String?,
    ) async throws -> FreshSessionWorkContextDiscoveryCloudReadback
}

extension CloudDeviceClient: DesktopFreshSessionWorkContextDiscoveryCloudAPI {}
