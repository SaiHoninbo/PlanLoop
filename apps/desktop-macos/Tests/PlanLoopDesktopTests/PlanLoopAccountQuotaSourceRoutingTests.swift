import CodexUsageStatusCore
import XCTest
@testable import PlanLoopDesktop

final class PlanLoopAccountQuotaSourceRoutingTests: XCTestCase {
    func testProductionUsesInProcessDonorSource() {
        XCTAssertEqual(
            PlanLoopAccountQuotaSourceRouting.route(for: .production),
            .inProcessDonor,
        )
    }

    func testStagingUsesOnlyItsProfileBoundSocket() throws {
        let profileID = UUID(uuidString: "084063f9-b863-4464-a484-252c9f4862f4")!
        let profile = try DisposableDesktopStagingProfile(
            profileID: profileID.uuidString,
            cloudBaseURL: "https://planloop-cloud-e2e-staging.up.railway.app",
        )

        XCTAssertEqual(
            PlanLoopAccountQuotaSourceRouting.route(for: .staging(profile)),
            .stagingBridge(socketURL: profile.accountQuotaBridgeSocketURL),
        )
        XCTAssertNotEqual(
            profile.accountQuotaBridgeSocketURL,
            CodexUsageAccountQuotaBridgePaths.production(),
        )
    }

    func testCleanupLaunchCreatesNoAccountQuotaSource() {
        XCTAssertNil(
            PlanLoopAccountQuotaSourceRouting.route(for: .cleanup(profileID: UUID())),
        )
    }
}
