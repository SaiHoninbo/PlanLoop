import XCTest
@testable import PlanLoopDesktop

final class DesktopStartupPolicyTests: XCTestCase {
    func testRepoRootCarriesOptionalRemoteAndBranchMetadata() {
        let root = RepoRoot(alias: "planloop", path: "/tmp/planloop", normalizedRemoteIdentity: "https://github.com/example/planloop", defaultBranch: "main")
        XCTAssertEqual(root.alias, "planloop")
        XCTAssertEqual(root.normalizedRemoteIdentity, "https://github.com/example/planloop")
        XCTAssertEqual(root.defaultBranch, "main")
    }

    func testAutoStartUsesRepositoryAndRuntimeAvailabilityNotTransportCredential() {
        let configuration = DesktopConfiguration(
            roots: [RepoRoot(alias: "planloop", path: "/tmp/planloop")],
            cloudBaseURL: "https://cloud.example",
            organizationSlug: "foodiebro",
        )

        XCTAssertTrue(DesktopStartupPolicy.shouldAutoStart(configuration: configuration, runtimeAvailable: true))
        XCTAssertFalse(DesktopStartupPolicy.shouldAutoStart(configuration: configuration, runtimeAvailable: false))
    }
}
