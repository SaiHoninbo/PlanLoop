import AppKit
import CodexUsageStatusCore
import Darwin
import Foundation
import SwiftUI

final class AppDelegate: NSObject, NSApplicationDelegate {
    var onDidFinishLaunching: (() -> Void)?
    var onWillTerminate: (() -> Void)?
    var onOpenURL: ((URL) -> Void)?

    func applicationDidFinishLaunching(_ notification: Notification) {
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
        let store: DesktopStore
        let usageCursorURL: URL
        let accountQuotaBridgeSocketURL: URL
        do {
            switch try DisposableDesktopStagingProfile.resolveLaunchSelection(arguments: CommandLine.arguments) {
            case .production:
                store = DesktopStore()
                usageCursorURL = DesktopUsageObserverCursorLocation.production()
                accountQuotaBridgeSocketURL = CodexUsageAccountQuotaBridgePaths.production()
            case .staging(let profile):
                store = try profile.makeStore()
                usageCursorURL = profile.usageObserverCursorURL
                accountQuotaBridgeSocketURL = profile.accountQuotaBridgeSocketURL
            case .cleanup(let profileID):
                try DisposableDesktopStagingProfile.cleanup(profileID: profileID)
                Darwin.exit(EXIT_SUCCESS)
            }
        } catch {
            fatalError("PlanLoop Desktop refused the requested launch profile: \(error.localizedDescription)")
        }
        _store = StateObject(wrappedValue: store)
        let usageProjection = CodexUsageProjectionProvider(
            rootURL: CodexUsageProjectionProvider.resolvedObservationRoot(),
            cursorURL: usageCursorURL,
            accountQuotaSource: CodexUsageAccountQuotaBridgeClient(socketURL: accountQuotaBridgeSocketURL),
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
        MenuBarExtra("PlanLoop", systemImage: store.productReadiness.systemImage) {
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
