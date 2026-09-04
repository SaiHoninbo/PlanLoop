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
        #expect(snapshot.primaryActionTitle == "開啟 ChatGPT")
    }

    @Test
    func configuredRepositoryWithInstalledRuntimeStillNeedsAuthority() {
        let snapshot = resolve(
            identity: DesktopIdentityLifecycleSnapshot(state: .notConfigured),
            runtime: RuntimeSnapshot(state: .installed),
        )

        #expect(snapshot.state == .needsAuthority)
        #expect(snapshot.primaryActionTitle == "連接此 Mac")
    }

    @Test
    func receiptWithoutConnectorProofIsReadyButUnverified() throws {
        let receipt = try ChatGPTOnboardingReceipt(endpoint: "https://mcp.example.test/mcp")
        let snapshot = resolve(receipt: receipt)

        #expect(snapshot.state == .readyChatGPTUnverified)
        #expect(snapshot.chatGPTSummary == "已記錄連接（待驗證）")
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

    private func resolve(
        roots: [RepoRoot] = [RepoRoot(alias: "planloop", path: "/tmp/planloop")],
        identity: DesktopIdentityLifecycleSnapshot = DesktopIdentityLifecycleSnapshot(state: .active),
        runtime: RuntimeSnapshot = RuntimeSnapshot(state: .running, liveness: true, protocolReady: true),
        tunnel: TunnelSnapshot = TunnelSnapshot(state: .connected, accessState: .authorized, endpoint: "https://mcp.example.test/mcp"),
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
