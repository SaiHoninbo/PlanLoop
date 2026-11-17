import AppKit
import CodexUsageStatusCore
import Foundation
import SwiftUI

final class AppDelegate: NSObject, NSApplicationDelegate {
    var onDidFinishLaunching: (() -> Void)?
    var onWillTerminate: (() -> Void)?
    var onOpenURL: ((URL) -> Void)?

    func applicationDidFinishLaunching(_ notification: Notification) {
        // PlanLoop is a menu-bar application. The app delegate must not
        // foreground a legacy document window at launch.
        NSApp.setActivationPolicy(.accessory)
        onDidFinishLaunching?()
    }

    func applicationWillTerminate(_ notification: Notification) {
        onWillTerminate?()
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        urls.forEach { onOpenURL?($0) }
    }
}

struct PlanLoopDesktopApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @StateObject private var store: DesktopStore
    @StateObject private var hudController: PlanLoopFloatingHUDController
    @StateObject private var usageProjection: CodexUsageProjectionProvider

    init() {
        let runtimeLaunchMode = DesktopRuntimeLaunchMode.from(arguments: ProcessInfo.processInfo.arguments)
        let store = DesktopStore(runtimeLaunchMode: runtimeLaunchMode)
        _store = StateObject(wrappedValue: store)
        let quotaSource = CodexUsageAccountQuotaBridgeClient(
            socketURL: CodexUsageAccountQuotaBridgePaths.production(),
        )
        let usageProjection = CodexUsageProjectionProvider(
            rootURL: CodexUsageProjectionProvider.resolvedObservationRoot(),
            cursorURL: DesktopUsageObserverCursorLocation.production(),
            accountQuotaSource: quotaSource,
        )
        _usageProjection = StateObject(wrappedValue: usageProjection)
        let hudController = PlanLoopFloatingHUDController(
            store: store,
            usageProjection: usageProjection,
        )
        _hudController = StateObject(wrappedValue: hudController)

        appDelegate.onDidFinishLaunching = {
            hudController.start()
            store.autoStartIfConfigured()
        }
        appDelegate.onWillTerminate = {
            hudController.stop()
            usageProjection.stop()
            store.stopEverything()
        }
        appDelegate.onOpenURL = { url in store.receiveGenesisDeepLink(url) }
    }

    var body: some Scene {
        MenuBarExtra("PlanLoop", systemImage: "lock.shield") {
            MenuBarView(
                store: store,
                hudController: hudController,
                usageProjection: usageProjection,
            )
        }
        .menuBarExtraStyle(.window)
    }
}

@main
struct PlanLoopDesktopLauncher {
    static func main() {
        PlanLoopDesktopApp.main()
    }
}
