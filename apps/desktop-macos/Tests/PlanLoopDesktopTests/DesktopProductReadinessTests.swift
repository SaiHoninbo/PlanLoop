import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite
struct DesktopProductReadinessTests {
    @Test
    func emptyRepositoryIsTheFirstActionableState() {
        let snapshot = resolve(roots: [])

        #expect(snapshot.state == .needsRepo)
        #expect(snapshot.primaryActionTitle == "加入專案")
        #expect(snapshot.repositorySummary == "尚未加入專案")
    }

    @Test
    func activeDesktopWithoutReceiptNeedsChatGPTConnection() {
        let snapshot = resolve(receipt: nil)

        #expect(snapshot.state == .needsChatGPTConnection)
        #expect(snapshot.chatGPTSummary == "尚未連接")
        #expect(snapshot.primaryActionTitle == "連接 ChatGPT")
    }

    @Test
    func configuredRepositoryWithInstalledRuntimeStillNeedsAuthority() {
        let snapshot = resolve(
            identity: DesktopIdentityLifecycleSnapshot(state: .notConfigured),
            runtime: RuntimeSnapshot(state: .installed),
        )

        #expect(snapshot.state == .needsAuthority)
        #expect(snapshot.title == "連接此 Mac")
        #expect(snapshot.primaryActionTitle == "登入 PlanLoop")
    }

    @Test
    func signedInEmptyWorkspaceOffersRefreshBeforeRepositorySetup() {
        let identity = DesktopIdentityLifecycleSnapshot(
            state: .awaitingFirstWork,
            hasRetainedPlanLoopCredential: true,
        )
        let snapshot = resolve(roots: [], identity: identity, tunnel: TunnelSnapshot(state: .notConfigured))

        #expect(identity.isAccountSignedIn)
        #expect(snapshot.state == .needsFirstWork)
        #expect(snapshot.title == "尚無工作")
        #expect(snapshot.primaryActionTitle == "更新工作狀態")
    }

    @Test
    func enrollmentDoesNotShowCloudConnectionReadyBeforeSessionBootstrapCompletes() {
        let enrollment = DesktopIdentityLifecycleSnapshot(
            state: .enrolling,
            hasRetainedPlanLoopCredential: true,
        )

        #expect(enrollment.isAccountSignedIn)
        #expect(!enrollment.isAccountConnectionReady)
        #expect(!enrollment.canManuallyRecheckConnection)
        #expect(enrollment.accountStatusLabel == "登入憑證已取得，正在建立 Cloud 連線")
        #expect(enrollment.state.cloudConnectionHealth == .unknown)

        let interrupted = DesktopIdentityLifecycleSnapshot(
            state: .connectionInterrupted,
            hasRetainedPlanLoopCredential: true,
        )
        #expect(interrupted.canManuallyRecheckConnection)
    }

    @Test
    func activeCloudWithUnusableCredentialOffersRefreshWithoutMarkingCloudDisconnected() {
        let credentialNeedsRefresh = DesktopIdentityLifecycleSnapshot(
            state: .active,
            hasRetainedPlanLoopCredential: true,
            credentialReusable: false,
        )
        #expect(credentialNeedsRefresh.isAccountSignedIn)
        #expect(!credentialNeedsRefresh.isAccountConnectionReady)
        #expect(credentialNeedsRefresh.canManuallyRecheckConnection)
        #expect(credentialNeedsRefresh.accountStatusLabel == "登入憑證需重新驗證")
        #expect(credentialNeedsRefresh.state.cloudConnectionHealth == .connected)
        #expect(credentialNeedsRefresh.state.overviewCloudStatus == "已連線")

        let reusableCredential = DesktopIdentityLifecycleSnapshot(
            state: .active,
            hasRetainedPlanLoopCredential: true,
            credentialReusable: true,
        )
        #expect(reusableCredential.isAccountConnectionReady)
        #expect(!reusableCredential.canManuallyRecheckConnection)
        #expect(reusableCredential.state.cloudConnectionHealth == .connected)
    }

    @Test
    func cloudConnectionHealthDoesNotTreatRetainedCredentialsAsConnected() {
        let interrupted = DesktopIdentityLifecycleSnapshot(
            state: .connectionInterrupted,
            hasRetainedPlanLoopCredential: true,
        )

        #expect(interrupted.isAccountSignedIn)
        #expect(interrupted.state.cloudConnectionHealth == .attention)
        #expect(interrupted.state.overviewCloudStatus == "連線中斷")
        #expect(DesktopIdentityLifecycleState.awaitingFirstWork.cloudConnectionHealth == .connected)
        #expect(DesktopIdentityLifecycleState.awaitingFirstWork.overviewCloudStatus == "已登入，尚無工作")
        #expect(DesktopIdentityLifecycleState.active.cloudConnectionHealth == .connected)
        #expect(DesktopIdentityLifecycleState.active.overviewCloudStatus == "已連線")
        #expect(DesktopIdentityLifecycleState.revoked.cloudConnectionHealth == .attention)
        #expect(DesktopIdentityLifecycleState.revoked.overviewCloudStatus == "授權已撤銷")
        #expect(DesktopIdentityLifecycleState.failed.cloudConnectionHealth == .attention)
        #expect(DesktopIdentityLifecycleState.failed.overviewCloudStatus == "Cloud 狀態需核對")
        #expect(DesktopIdentityLifecycleState.stopped.cloudConnectionHealth == .unknown)
        #expect(DesktopIdentityLifecycleState.stopped.overviewCloudStatus == "本機身分服務已停止")
    }

    @Test
    func receiptWithoutConnectorProofIsReadyButUnverified() throws {
        let receipt = try ChatGPTOnboardingReceipt(endpoint: "https://mcp.example.test/mcp")
        let snapshot = resolve(receipt: receipt)

        #expect(snapshot.state == .readyChatGPTUnverified)
        #expect(snapshot.chatGPTSummary == "已記錄連接（待驗證）")
        #expect(snapshot.title != "可以開始使用")
        #expect(snapshot.title != "已準備好")
        #expect(snapshot.title == "等待完成驗證")
    }

    @Test
    func currentConnectorProofProducesReadyState() throws {
        let receipt = try ChatGPTOnboardingReceipt(endpoint: "https://mcp.example.test/mcp")
        let snapshot = resolve(connectorSync: .current, receipt: receipt)

        #expect(snapshot.state == .ready)
        #expect(snapshot.primaryActionTitle == "開始使用")
    }

    @Test
    func transientInfrastructureStateTakesPrecedenceOverConnectionPrompts() throws {
        let receipt = try ChatGPTOnboardingReceipt(endpoint: "https://mcp.example.test/mcp")
        let snapshot = resolve(runtime: RuntimeSnapshot(state: .starting), receipt: receipt)

        #expect(snapshot.state == .starting)
        #expect(snapshot.primaryActionTitle == "準備中…")
        #expect(DesktopProductReadinessPresentation.primaryActionDisabled(for: snapshot, hasPendingEnrollmentApproval: false))
        #expect(DesktopProductReadinessPresentation.primaryActionTitle(for: snapshot, hasPendingEnrollmentApproval: false) == "準備中…")
    }

    @Test
    func pendingEnrollmentKeepsStartingStateActionable() throws {
        let receipt = try ChatGPTOnboardingReceipt(endpoint: "https://mcp.example.test/mcp")
        let snapshot = resolve(
            identity: DesktopIdentityLifecycleSnapshot(state: .awaitingApproval),
            receipt: receipt,
        )

        #expect(snapshot.state == .starting)
        #expect(DesktopProductReadinessPresentation.title(for: snapshot, hasPendingEnrollmentApproval: true) == "等待核准此 Mac")
        #expect(DesktopProductReadinessPresentation.detail(for: snapshot, hasPendingEnrollmentApproval: true) == "此 Mac 需要完成裝置核准後才能繼續。")
        #expect(DesktopProductReadinessPresentation.primaryActionTitle(for: snapshot, hasPendingEnrollmentApproval: true) == "核准此 Mac")
        #expect(!DesktopProductReadinessPresentation.primaryActionDisabled(for: snapshot, hasPendingEnrollmentApproval: true))
    }

    @Test
    func failedInfrastructureIsDegraded() throws {
        let receipt = try ChatGPTOnboardingReceipt(endpoint: "https://mcp.example.test/mcp")
        let snapshot = resolve(runtime: RuntimeSnapshot(state: .failed), receipt: receipt)

        #expect(snapshot.state == .degraded)
        #expect(snapshot.primaryActionTitle == "重新連線")
    }

    @Test
    func multipleRepositoriesHaveAUserFacingSummary() {
        let roots = [
            RepoRoot(alias: "planloop", path: "/tmp/planloop"),
            RepoRoot(alias: "desktop_control", path: "/tmp/desktop-control"),
        ]

        let snapshot = resolve(roots: roots)

        #expect(snapshot.repositorySummary == "2 個專案")
    }

    @Test
    func onboardingUsesExactlyFourProductSteps() throws {
        #expect(DesktopOnboardingStep.allCases.map(\.title) == [
            "加入專案",
            "連接此 Mac",
            "連接 ChatGPT",
            "驗證完成",
        ])

        #expect(DesktopOnboardingProgress.currentStep(
            for: resolve(roots: []),
            hasPendingEnrollmentApproval: false,
        ) == .joinProject)
        #expect(DesktopOnboardingProgress.currentStep(
            for: resolve(identity: DesktopIdentityLifecycleSnapshot(state: .notConfigured)),
            hasPendingEnrollmentApproval: false,
        ) == .connectMac)
        #expect(DesktopOnboardingProgress.currentStep(
            for: resolve(),
            hasPendingEnrollmentApproval: false,
        ) == .connectChatGPT)

        let receipt = try ChatGPTOnboardingReceipt(endpoint: "https://mcp.example.test/mcp")
        #expect(DesktopOnboardingProgress.currentStep(
            for: resolve(receipt: receipt),
            hasPendingEnrollmentApproval: false,
        ) == .verification)
    }

    private func resolve(
        roots: [RepoRoot] = [RepoRoot(alias: "planloop", path: "/tmp/planloop")],
        identity: DesktopIdentityLifecycleSnapshot = DesktopIdentityLifecycleSnapshot(state: .active),
        runtime: RuntimeSnapshot = RuntimeSnapshot(state: .running, liveness: true, protocolReady: true),
        tunnel: TunnelSnapshot = TunnelSnapshot(state: .connected, endpoint: "https://mcp.example.test/mcp"),
        compatibilityStatus: MCPCompatibilityStatus = .compatible,
        connectorSync: MCPConnectorSyncStatus = .unknown,
        receipt: ChatGPTOnboardingReceipt? = nil,
    ) -> DesktopProductReadinessSnapshot {
        let compatibility = MCPCompatibilityState(
            currentRuntime: nil,
            previousRelease: nil,
            releaseChange: .firstObserved,
            refreshAdvice: .none,
            compatibilityStatus: compatibilityStatus,
            connectorSync: connectorSync,
            lastVerifiedChatGPT: nil,
        )
        return DesktopProductReadinessResolver.resolve(
            roots: roots,
            identity: identity,
            runtime: runtime,
            tunnel: tunnel,
            compatibility: compatibility,
            onboardingReceipt: receipt,
        )
    }
}
