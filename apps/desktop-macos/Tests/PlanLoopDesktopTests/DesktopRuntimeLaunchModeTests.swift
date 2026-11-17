import Testing
@testable import PlanLoopDesktop

@Suite
struct DesktopRuntimeLaunchModeTests {
    @Test
    func standardModeRemainsTheDefaultWithoutTheExplicitLocalArgument() {
        let mode = DesktopRuntimeLaunchMode.from(arguments: ["PlanLoop Desktop"])

        #expect(mode == .standard)
        #expect(!mode.allowsUnavailableManagedTransportBootstrapForExistingTunnel)
        #expect(!mode.suppressesCompanion)
        #expect(mode.allowsWriterPolling)
        #expect(mode.allowsRepositoryRebind)
    }

    @Test
    func m2cIdentityValidationModeIsExplicitAndSuppressesWriterSideEffects() {
        let mode = DesktopRuntimeLaunchMode.from(arguments: [
            "PlanLoop Desktop",
            DesktopRuntimeLaunchMode.m2cIdentityValidationArgument,
        ])

        #expect(mode == .m2cIdentityValidationNoWriter)
        #expect(mode.allowsUnavailableManagedTransportBootstrapForExistingTunnel)
        #expect(mode.suppressesCompanion)
        #expect(!mode.allowsWriterPolling)
        #expect(!mode.allowsRepositoryRebind)
    }
}
