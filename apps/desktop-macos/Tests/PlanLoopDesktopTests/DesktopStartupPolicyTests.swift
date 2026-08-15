import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite
struct DesktopStartupPolicyTests {
    @Test
    func autoStartRequiresConfiguredRepoTokenAndBundledRuntime() {
        let configuration = DesktopConfiguration(
            roots: [RepoRoot(alias: "planloop", path: "/Users/test/PlanLoop")],
        )

        #expect(
            DesktopStartupPolicy.shouldAutoStart(
                configuration: configuration,
                tokenConfigured: true,
                runtimeAvailable: true,
            )
        )
        #expect(
            !DesktopStartupPolicy.shouldAutoStart(
                configuration: DesktopConfiguration(),
                tokenConfigured: true,
                runtimeAvailable: true,
            )
        )
        #expect(
            !DesktopStartupPolicy.shouldAutoStart(
                configuration: configuration,
                tokenConfigured: false,
                runtimeAvailable: true,
            )
        )
        #expect(
            !DesktopStartupPolicy.shouldAutoStart(
                configuration: configuration,
                tokenConfigured: true,
                runtimeAvailable: false,
            )
        )
    }
}
