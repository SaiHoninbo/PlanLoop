import Foundation

enum PlanLoopAccountQuotaSourceRoute: Equatable {
    case inProcessDonor
    case stagingBridge(socketURL: URL)
}

enum PlanLoopAccountQuotaSourceRouting {
    static func route(for launchSelection: DesktopLaunchSelection) -> PlanLoopAccountQuotaSourceRoute? {
        switch launchSelection {
        case .production:
            .inProcessDonor
        case .staging(let profile):
            .stagingBridge(socketURL: profile.accountQuotaBridgeSocketURL)
        case .cleanup:
            nil
        }
    }
}
