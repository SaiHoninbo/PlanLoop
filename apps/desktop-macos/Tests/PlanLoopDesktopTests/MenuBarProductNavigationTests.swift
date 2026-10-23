import Testing
@testable import PlanLoopDesktop

@Suite
struct MenuBarProductNavigationTests {
    @Test
    func menuBarRoutesCoverTheReusedProductFunctions() {
        #expect(Set(MenuBarDestination.allCases) == Set([
            .usage,
            .executionAdmission,
            .engineeringReadback,
            .projects,
            .settings,
            .advancedDiagnostics,
        ]))
        #expect(MenuBarDestination.allCases.allSatisfy { !$0.title.isEmpty && !$0.systemImage.isEmpty })
    }

    @Test
    func menuBarHasSixStableProductTabs() {
        #expect(MenuBarDestination.allCases.map(\.tabTitle) == [
            "用量", "權限", "Goal", "專案", "設定", "診斷",
        ])
        #expect(MenuBarDestination.allCases.allSatisfy { !$0.subtitle.isEmpty })
    }

    @Test
    func summaryCardsOnlyNavigateToTheirProductDestinations() {
        #expect(MenuBarSummaryCard.connectionStatus.destination == .settings)
        #expect(MenuBarSummaryCard.usage.destination == .usage)
        #expect(MenuBarSummaryCard.workspace.destination == .projects)
    }

    @Test
    func visitedPagesRemainMountedWhenNavigatingInPlace() {
        var navigation = MenuBarNavigationState()
        #expect(navigation.selectedDestination == .engineeringReadback)

        navigation.select(.settings)
        navigation.select(.projects)
        navigation.select(.settings)

        #expect(navigation.selectedDestination == .settings)
        #expect(navigation.visitedDestinations == [.engineeringReadback, .settings, .projects])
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
