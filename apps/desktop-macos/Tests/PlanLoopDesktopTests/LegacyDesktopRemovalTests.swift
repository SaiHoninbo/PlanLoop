import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite
struct LegacyDesktopRemovalTests {
    @Test
    func appEntryPointIsMenuBarOnlyAndNeverCreatesLegacyWindow() throws {
        let packageRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        let appSourceURL = packageRoot
            .appendingPathComponent("Sources/PlanLoopDesktop/App/PlanLoopDesktopApp.swift")
        let appSource = try String(contentsOf: appSourceURL, encoding: .utf8)
        let sourceRoot = packageRoot.appendingPathComponent("Sources/PlanLoopDesktop", isDirectory: true)
        let enumerator = try #require(FileManager.default.enumerator(at: sourceRoot, includingPropertiesForKeys: nil))
        var sourceTexts: [String] = [appSource]

        for case let url as URL in enumerator where url.pathExtension == "swift" && url != appSourceURL {
            sourceTexts.append(try String(contentsOf: url, encoding: .utf8))
        }

        let productSource = sourceTexts.joined(separator: "\n")
        #expect(appSource.contains("NSApp.setActivationPolicy(.accessory)"))
        #expect(appSource.contains("MenuBarExtra {"))
        #expect(appSource.contains(".menuBarExtraStyle(.window)"))
        #expect(appSource.contains("PlanLoopCodexUsageProjectionProvider"))
        #expect(!appSource.contains("WindowGroup"))
        #expect(!appSource.contains("ContentView("))
        #expect(!productSource.contains("WindowGroup"))
        #expect(!productSource.contains("NavigationSplitView"))
        #expect(!productSource.contains("Open PlanLoop Desktop"))
        #expect(!productSource.contains("開啟 PlanLoop Desktop"))
        #expect(!productSource.contains("setActivationPolicy(.regular)"))
    }

    @Test
    func codexQuotaUsesOnlyPlanLoopOwnedSourcesAndTheBundledAppServer() throws {
        let packageRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        let packageManifest = try String(contentsOf: packageRoot.appendingPathComponent("Package.swift"), encoding: .utf8)
        let buildScript = try String(contentsOf: packageRoot.appendingPathComponent("script/build_and_run.sh"), encoding: .utf8)
        let resolvedURL = packageRoot.appendingPathComponent("Package.resolved")
        let pins: [[String: Any]]
        if FileManager.default.fileExists(atPath: resolvedURL.path) {
            let resolvedData = try Data(contentsOf: resolvedURL)
            let resolved = try #require(JSONSerialization.jsonObject(with: resolvedData) as? [String: Any])
            pins = try #require(resolved["pins"] as? [[String: Any]])
        } else {
            pins = []
        }
        let quotaSource = try String(
            contentsOf: packageRoot.appendingPathComponent("Sources/PlanLoopDesktop/Services/DesktopCodexQuotaV2.swift"),
            encoding: .utf8,
        )

        #expect(pins.isEmpty)
        #expect(!packageManifest.contains("CodexUsageStatusCore"))
        #expect(!packageManifest.contains("CodexUsageStatus.git"))
        #expect(!buildScript.contains("CodexUsageStatus"))
        #expect(!buildScript.contains("SWIFTPM_HANDOFF_RECEIPT"))
        #expect(quotaSource.contains("account/rateLimits/read"))
        #expect(quotaSource.contains("account/usage/read"))
        #expect(quotaSource.contains("BundleRuntimeLocator(bundle: .main).codexBinaryURL"))
    }

    @Test
    func repositoryIsTheSecondProductTabAndHudRemainsAMenuBarSurface() throws {
        let packageRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        let controllerURL = packageRoot.appendingPathComponent("Sources/PlanLoopDesktop/Services/PlanLoopFloatingHUDController.swift")
        let controller = try String(contentsOf: controllerURL, encoding: .utf8)
        let viewURL = packageRoot.appendingPathComponent("Sources/PlanLoopDesktop/Views/PlanLoopFloatingHUDView.swift")
        let view = try String(contentsOf: viewURL, encoding: .utf8)

        #expect(DesktopMenuTab.allCases.map(\.title) == ["概覽", "儲存庫", "帳號", "設定"])
        #expect(controller.contains("isFloatingPanel = true"))
        #expect(view.contains("hud.execution"))
        #expect(view.contains(".contextMenu"))
        #expect(!controller.contains("chatGPTReadbackHistory"))
    }
}
