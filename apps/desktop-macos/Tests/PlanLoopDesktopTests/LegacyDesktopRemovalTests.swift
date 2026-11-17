import Foundation
import Testing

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
        let packageURL = packageRoot.appendingPathComponent("Package.swift")
        let appSource = try String(contentsOf: appSourceURL, encoding: .utf8)
        let packageManifest = try String(contentsOf: packageURL, encoding: .utf8)
        let sourceRoot = packageRoot.appendingPathComponent("Sources/PlanLoopDesktop", isDirectory: true)
        let enumerator = try #require(FileManager.default.enumerator(at: sourceRoot, includingPropertiesForKeys: nil))
        var sourceTexts: [String] = [appSource]

        for case let url as URL in enumerator where url.pathExtension == "swift" && url != appSourceURL {
            sourceTexts.append(try String(contentsOf: url, encoding: .utf8))
        }

        let productSource = sourceTexts.joined(separator: "\n")
        #expect(appSource.contains("NSApp.setActivationPolicy(.accessory)"))
        #expect(appSource.contains("MenuBarExtra("))
        #expect(appSource.contains(".menuBarExtraStyle(.window)"))
        #expect(appSource.contains("CodexUsageProjectionProvider"))
        #expect(packageManifest.contains("revision: \"da16867331636fb8c6b1e60620c55b3d951892eb\""))
        #expect(!packageManifest.contains(".package(path:"))
        #expect(!appSource.contains("WindowGroup"))
        #expect(!appSource.contains("ContentView("))
        #expect(!productSource.contains("WindowGroup"))
        #expect(!productSource.contains("NavigationSplitView"))
        #expect(!productSource.contains("Open PlanLoop Desktop"))
        #expect(!productSource.contains("開啟 PlanLoop Desktop"))
        #expect(!productSource.contains("setActivationPolicy(.regular)"))
    }

    @Test
    func fourProductTabsAndFloatingHudArePartOfTheMenuBarSurface() throws {
        let packageRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        let viewsURL = packageRoot
            .appendingPathComponent("Sources/PlanLoopDesktop/Views/DesktopMenuBarViews.swift")
        let auxiliaryURL = packageRoot
            .appendingPathComponent("Sources/PlanLoopDesktop/Views/MenuBarAuxiliaryViews.swift")
        let controllerURL = packageRoot
            .appendingPathComponent("Sources/PlanLoopDesktop/Services/PlanLoopFloatingHUDController.swift")
        let views = try String(contentsOf: viewsURL, encoding: .utf8)
        let auxiliary = try String(contentsOf: auxiliaryURL, encoding: .utf8)
        let controller = try String(contentsOf: controllerURL, encoding: .utf8)
        let product = views + auxiliary + controller

        #expect(product.contains("case overview"))
        #expect(product.contains("case history"))
        #expect(product.contains("case account"))
        #expect(product.contains("case settings"))
        #expect(product.contains("PlanLoopFloatingHUDController"))
        #expect(product.contains("CodexUsageProjectionProvider"))
        #expect(product.contains("CodexUsageSummaryCard"))
        #expect(product.contains("DesktopRuntimeSummaryCard"))
        #expect(product.contains(".frame(width: 430, height: 620)"))
        #expect(product.contains(".preferredColorScheme(.dark)"))
        #expect(product.contains("isFloatingPanel = true"))
        #expect(product.contains("hud.execution"))
        #expect(product.contains(".contextMenu"))
        #expect(product.contains("Codex 原生 Chat 工作階段"))
        #expect(!product.contains("chatGPTReadbackHistory"))
    }
}
