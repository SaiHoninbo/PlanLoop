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
    func edgeAuthenticationRequirementIsNotInfrastructureDegraded() {
        let snapshot = resolve(
            tunnel: TunnelSnapshot(
                state: .connected,
                accessState: .authenticationRequired,
                endpoint: "https://mcp.example.test/mcp",
            ),
        )

        #expect(snapshot.state == .needsChatGPTConnection)
        #expect(snapshot.state != .degraded)
    }

    @Test
    func edgeAuthenticationRequirementWinsOverStaleOnboardingReceipt() throws {
        let receipt = try ChatGPTOnboardingReceipt(endpoint: "https://mcp.example.test/mcp")
        let snapshot = resolve(
            tunnel: TunnelSnapshot(
                state: .connected,
                accessState: .authenticationRequired,
                endpoint: "https://mcp.example.test/mcp",
            ),
            receipt: receipt,
        )

        #expect(snapshot.state == .needsChatGPTConnection)
    }

    @Test
    func localManagedRuntimeWithoutProvenIngressWaitsBeforeChatGPTConnection() {
        let snapshot = resolve(
            runtime: RuntimeSnapshot(
                state: .running,
                liveness: true,
                protocolReady: true,
                controlledMode: true,
                port: DesktopConfiguration.managedMCPPort,
            ),
            tunnel: TunnelSnapshot(state: .disconnected),
            managedIngressProven: false,
        )

        #expect(snapshot.state == .starting)
        #expect(snapshot.state != .degraded)
        #expect(snapshot.state != .needsChatGPTConnection)
        #expect(snapshot.primaryActionTitle == "準備中…")
        #expect(DesktopProductReadinessPresentation.primaryActionDisabled(
            for: snapshot,
            hasPendingEnrollmentApproval: false,
        ))
    }

    @Test
    func provenIngressWithEdgeAuthenticationRequirementNeedsChatGPTConnection() {
        let snapshot = resolve(
            tunnel: TunnelSnapshot(
                state: .connected,
                accessState: .authenticationRequired,
                endpoint: "https://mcp.example.test/mcp",
            ),
            managedIngressProven: true,
        )

        #expect(snapshot.state == .needsChatGPTConnection)
        #expect(snapshot.state != .degraded)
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
        tunnel: TunnelSnapshot = TunnelSnapshot(state: .connected, accessState: .authorized, endpoint: "https://mcp.example.test/mcp"),
        compatibilityStatus: MCPCompatibilityStatus = .compatible,
        connectorSync: MCPConnectorSyncStatus = .unknown,
        receipt: ChatGPTOnboardingReceipt? = nil,
        managedIngressProven: Bool = false,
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
            managedIngressProven: managedIngressProven,
        )
    }
}
