import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite
struct CodexObservabilityBoundaryTests {
    private var packageRoot: URL {
        URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
    }

    private func source(_ relativePath: String) throws -> String {
        let path = relativePath.split(separator: "/").reduce(
            packageRoot.appendingPathComponent("Sources", isDirectory: true)
        ) { partial, component in
            partial.appendingPathComponent(String(component))
        }
        return try String(contentsOf: path, encoding: .utf8)
    }

    @Test
    func storageUsesPlanLoopNamespaceAndSeparateDirectories() {
        let support = URL(fileURLWithPath: "/tmp/PlanLoopSupport", isDirectory: true)
        let storage = CodexObservabilityStorage(applicationSupportDirectory: support)

        #expect(storage.root.path == "/tmp/PlanLoopSupport/PlanLoop/codex-observability")
        #expect(storage.cursors != storage.history)
        #expect(storage.tokenLedger != storage.recovery)
        #expect(!storage.root.path.contains("com.openai.codex-usage-status"))
    }

    @Test
    func personalAndManagedCodexRootsRetainDistinctIdentity() {
        let profileID = UUID()
        let personal = CodexObservationRoot(
            kind: .personal,
            profileID: nil,
            url: URL(fileURLWithPath: "/Users/test/.codex", isDirectory: true)
        )
        let managed = CodexObservationRoot(
            kind: .planLoopManaged,
            profileID: profileID,
            url: URL(fileURLWithPath: "/Users/test/Library/Application Support/PlanLoop/profiles/\(profileID.uuidString)/CODEX_HOME", isDirectory: true)
        )

        #expect(personal.id != managed.id)
        #expect(personal.kind != managed.kind)
    }

    @Test
    func menuBarOverviewExcludesChatExecutionComposition() throws {
        let overview = try source("CodexUsageStatusRuntime/Popover/OverviewTabView.swift")
        #expect(overview.contains("overviewActionableAlertSummary"))
        #expect(overview.contains("overviewUpdateCard"))
        #expect(overview.contains("quotaSummarySection"))
        #expect(overview.contains("planLoopDesktopStatus"))
        #expect(overview.contains("resetCreditSection"))
        #expect(!overview.contains("activeExecutionsSection"))
        #expect(!overview.contains("overviewTurnActivity"))
        #expect(!overview.contains("執行中的 Codex"))
        #expect(!overview.contains("目前 Turn"))
        #expect(!overview.contains("Chat 執行追蹤"))
    }

    @Test
    func popoverUsesPlanLoopBrandAndNativeStatusItemLifecycle() throws {
        let popoverView = try source("CodexUsageStatusRuntime/UsagePopoverView.swift")
        let runtime = try source("CodexUsageStatusRuntime/PlanLoopCodexUsageRuntimeController.swift")
        let app = try source("PlanLoopDesktop/App/PlanLoopDesktopApp.swift")

        #expect(popoverView.contains("Text(\"PlanLoop Desktop\")"))
        #expect(!popoverView.contains("Codex 用量"))
        #expect(runtime.contains("NSStatusBar.system.statusItem"))
        #expect(runtime.contains("NSPopover()"))
        #expect(runtime.contains("FirstClickHostingController"))
        #expect(runtime.contains("PopoverPresentationPolicy"))
        #expect(runtime.contains("floatingHUD.start()"))
        #expect(runtime.contains("model.start()"))
        #expect(runtime.contains("presentPopoverForVerification: Bool = false"))
        #expect(runtime.contains("self.showPopover(tab: .overview, toggle: false, sender: self.statusItem?.button)"))
        #expect(runtime.contains("window.frame.height > 0"))
        #expect(runtime.contains("POPOVER_BUTTON_ATTACHED="))
        #expect(runtime.contains("POPOVER_PREVIOUSLY_SHOWN="))
        #expect(runtime.contains("POPOVER_PRESENTED="))
        #expect(runtime.contains("POPOVER_SHOW_ENTERED=true"))
        #expect(runtime.contains("POPOVER_SHOW_RETURNED="))
        #expect(runtime.contains("POPOVER_DID_SHOW=true"))
        #expect(runtime.contains("PlanLoopDesktopPopoverVerification.log"))
        #expect(runtime.contains("NSLog"))
        #expect(app.contains("--planloop-verify-popover"))
        #expect(app.contains("FileManager.default.temporaryDirectory"))
        #expect(app.contains("PlanLoopDesktop-UI-Verification"))
        #expect(!app.contains("MenuBarExtra"))
        #expect(!app.contains("WindowGroup"))
        #expect(!app.contains("Settings {"))
        #expect(app.contains("application.run()"))
        #expect(!app.contains("PlanLoopDesktopApp.main()"))
        #expect(!app.contains("let workspaceWindowController = PlanLoopWorkspaceWindowController"))
        #expect(app.contains("if workspaceWindowController == nil"))
        #expect(app.contains("showWorkspace()"))
        #expect(app.contains("applicationShouldTerminateAfterLastWindowClosed"))
    }

    @Test
    func donorStorageAndUpdateIdentityAreNotUsed() throws {
        let history = try source("CodexUsageStatusRuntime/HistoryStore.swift")
        let tokenActivity = try source("CodexUsageStatusRuntime/TokenActivityStore.swift")
        let profiles = try source("CodexUsageStatusRuntime/ProfileStore.swift")
        let updater = try source("CodexUsageStatusRuntime/AppUpdateService.swift")

        #expect(!history.contains("com.openai.codex-usage-status"))
        #expect(!tokenActivity.contains("com.openai.codex-usage-status"))
        #expect(!profiles.contains("com.openai.codex-usage-status"))
        #expect(!updater.contains("com.openai.codex-usage-status"))
    }
}
