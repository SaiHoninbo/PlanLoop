import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite
struct DesktopUsageObserverCursorLocationTests {
    @Test
    func productionCursorUsesStablePlanLoopSupportPathWithoutCreatingIt() {
        let supportDirectory = URL(
            fileURLWithPath: "/private/tmp/planloop-codex-usage-cursor-fixture",
            isDirectory: true,
        )
        let cursor = DesktopUsageObserverCursorLocation.production(
            applicationSupportDirectory: supportDirectory,
        )

        #expect(cursor.path == "/private/tmp/planloop-codex-usage-cursor-fixture/PlanLoop/CodexUsage/observer-cursor.json")
        #expect(!FileManager.default.fileExists(atPath: supportDirectory.path))
    }
}
