import AppKit
import Testing
@testable import PlanLoopDesktop

@MainActor
@Suite
struct PlanLoopFloatingHUDControllerTests {
    @Test
    func systemAppearanceCanBeDeferredUntilAppKitIsReady() {
        #expect(PlanLoopFloatingHUDController.resolveAppearance(explicit: nil, system: nil) == nil)
    }

    @Test
    func explicitAppearanceTakesPrecedenceOverSystemAppearance() {
        let explicit = NSAppearance(named: .darkAqua)
        let system = NSAppearance(named: .aqua)

        #expect(
            PlanLoopFloatingHUDController.resolveAppearance(explicit: explicit, system: system)?.name == .darkAqua,
        )
    }
}
