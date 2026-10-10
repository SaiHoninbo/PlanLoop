import AppKit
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
    @StateObject private var hudController: HUDWindowController
    @StateObject private var hudAttentionCoordinator: HUDAttentionCoordinator
    @StateObject private var menuBarSurfaceController: MenuBarSurfaceController
    @StateObject private var utilityWindowController: DesktopUtilityWindowController

    init() {
        let store = DesktopStore()
        let hudController = HUDWindowController()
        let menuBarSurfaceController = MenuBarSurfaceController()
        let utilityWindowController = DesktopUtilityWindowController()
        _store = StateObject(wrappedValue: store)
        _hudController = StateObject(wrappedValue: hudController)
        _menuBarSurfaceController = StateObject(wrappedValue: menuBarSurfaceController)
        _utilityWindowController = StateObject(wrappedValue: utilityWindowController)
        _hudAttentionCoordinator = StateObject(wrappedValue: HUDAttentionCoordinator(
            store: store,
            hudController: hudController,
        ))
        appDelegate.onDidFinishLaunching = {
            menuBarSurfaceController.install(
                store: store,
                openHUD: { hudController.present(store: store) },
                openSettings: { utilityWindowController.showSettings(store: store) },
                openDiagnostics: { utilityWindowController.showDiagnostics(store: store) },
            )
            store.autoStartIfConfigured()
        }
        appDelegate.onWillTerminate = {
            menuBarSurfaceController.uninstall()
            store.stopEverything()
        }
        appDelegate.onOpenURL = { url in store.receiveGenesisDeepLink(url) }
    }

    var body: some Scene {
        // Keep SwiftUI's app lifecycle alive without introducing an auto-open
        // Settings window or a second visible menu-bar item. The app-owned
        // AppKit status item supplies the only primary surface.
        MenuBarExtra(isInserted: .constant(false)) {
            EmptyView()
        } label: {
            EmptyView()
        }
    }
}

@main
struct PlanLoopDesktopLauncher {
    static func main() {
        PlanLoopDesktopApp.main()
    }
}
