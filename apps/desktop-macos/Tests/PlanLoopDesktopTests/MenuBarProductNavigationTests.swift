import Testing
import CodexUsageStatusCore
@testable import PlanLoopDesktop

@Suite
struct MenuBarProductNavigationTests {
    @Test func everydayNavigationHasFourTaskOrientedDestinations() {
        #expect(MenuBarDestination.primaryDestinations == [.home, .projects, .usage, .settings])
        #expect(MenuBarDestination.primaryDestinations.map(\.tabTitle) == ["首頁", "專案", "用量", "設定"])
        #expect(MenuBarNavigationState().selectedDestination == .home)
    }
    @Test func engineeringFunctionsRemainReachableUnderTheirProductOwners() {
        #expect(MenuBarDestination.engineeringReadback.primaryDestination == .projects)
        #expect(MenuBarDestination.executionAdmission.primaryDestination == .projects)
        #expect(MenuBarDestination.advancedDiagnostics.primaryDestination == .settings)
        #expect(MenuBarDestination.codexAccounts.primaryDestination == .settings)
        #expect(MenuBarDestination.codexPreferences.primaryDestination == .settings)
        #expect(MenuBarDestination.allCases.allSatisfy {
            MenuBarDestination.primaryDestinations.contains($0.primaryDestination)
                && !$0.title.isEmpty && !$0.subtitle.isEmpty
        })
    }
    @Test func statusCardsOnlyNavigateWithoutImplicitSignIn() {
        #expect(MenuBarSummaryCard.connectionStatus.destination == .settings)
        #expect(MenuBarSummaryCard.usage.destination == .usage)
        #expect(MenuBarSummaryCard.workspace.destination == .projects)
    }
    @Test func visitedPagesAndTheirStateRemainMountedAcrossDetailsAndTabs() {
        var navigation = MenuBarNavigationState()
        navigation.select(.usage)
        navigation.select(.advancedDiagnostics)
        #expect(navigation.selectedPrimaryDestination == .settings)
        navigation.select(.usage)
        #expect(navigation.selectedDestination == .usage)
        #expect(navigation.visitedDestinations == [.home, .usage, .advancedDiagnostics])
    }
    @Test func everyExistingSafetyConfirmationRemainsAvailable() {
        #expect(Set(MenuBarConfirmationKind.allCases) == [.repositoryAlias, .genesisAdmission, .materialApproval])
        #expect(MenuBarConfirmationKind.allCases.allSatisfy { !$0.title.isEmpty && !$0.systemImage.isEmpty })
    }
    @Test func pendingDecisionTakesPrecedenceOverOnboardingWithoutApprovingIt() {
        let step = MenuBarHomeNextStep.resolve(pendingConfirmation: .materialApproval,
                    needsDeviceApproval: true, identityActive: false, projectCount: 0, readiness: .needsRepo)
        #expect(step == .review(.materialApproval))
        #expect(step.actionTitle == "審閱並決定")
    }
    @Test func homeGuidesIdentityBeforeProjectsAndStillExposesDeviceApproval() {
        #expect(MenuBarHomeNextStep.resolve(pendingConfirmation: nil, needsDeviceApproval: false,
                    identityActive: false, projectCount: 0, readiness: .needsRepo) == .signIn)
        #expect(MenuBarHomeNextStep.resolve(pendingConfirmation: nil, needsDeviceApproval: true,
                    identityActive: false, projectCount: 0, readiness: .starting) == .approveDevice)
        #expect(MenuBarHomeNextStep.resolve(pendingConfirmation: nil, needsDeviceApproval: false,
                    identityActive: true, projectCount: 0, readiness: .needsRepo) == .joinProject)
    }
    @Test func unverifiedConnectionDoesNotBecomeReadyThroughPresentation() {
        #expect(MenuBarHomeNextStep.resolve(pendingConfirmation: nil, needsDeviceApproval: false,
                    identityActive: true, projectCount: 1, readiness: .readyChatGPTUnverified) == .connectionSettings)
        #expect(MenuBarWorkPresentation.title(for: .init(value: "success", status: .notProven, reason: "unverified"))
                == "目前無法取得工作進度")
        #expect(MenuBarWorkPresentation.title(for: .init(value: "real goal", status: .fresh, reason: "Cloud readback")) == "real goal")
    }
    @Test func verificationBundleKeepsOAuthUnavailable() {
        #expect(!MenuBarIdentityPresentation.oauthAvailable(bundleIdentifier: "com.planloop.desktop.staging-verification"))
        #expect(MenuBarIdentityPresentation.oauthAvailable(bundleIdentifier: "com.planloop.desktop"))
        #expect(MenuBarIdentityPresentation.title(state: .awaitingApproval) == "等待裝置核准")
        #expect(MenuBarIdentityPresentation.title(state: .failed) == "需要重新連線")
    }
    @Test func unavailableQuotaNeverBecomesAPercentageFromPopulatedFields() {
        let unproven = CodexUsageAccountQuotaSnapshot(availability: .notProven, rollingQuotaPercent: 61)
        #expect(MenuBarUsagePresentation.quotaText(unproven) == nil)
        #expect(MenuBarUsagePresentation.statusTitle(unproven) == "尚無可用的用量資料")
        let available = CodexUsageAccountQuotaSnapshot(availability: .available, rollingQuotaPercent: 61)
        #expect(MenuBarUsagePresentation.quotaText(available) == "61%")
    }
}
