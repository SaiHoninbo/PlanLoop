import Testing
@testable import PlanLoopDesktop

@Suite
struct MenuBarProductNavigationTests {
    @Test
    func menuBarRoutesCoverTheReusedProductFunctions() {
        #expect(Set(MenuBarDestination.allCases) == Set([
            .executionAdmission,
            .engineeringReadback,
            .projects,
            .settings,
            .advancedDiagnostics,
        ]))
        #expect(MenuBarDestination.allCases.allSatisfy { !$0.title.isEmpty && !$0.systemImage.isEmpty })
    }

    @Test
    func menuBarExposesEveryExistingConfirmationSurface() {
        #expect(Set(MenuBarConfirmationKind.allCases) == Set([
            .repositoryAlias,
            .genesisAdmission,
            .materialApproval,
        ]))
        #expect(MenuBarConfirmationKind.allCases.allSatisfy { !$0.title.isEmpty && !$0.systemImage.isEmpty })
    }
}
