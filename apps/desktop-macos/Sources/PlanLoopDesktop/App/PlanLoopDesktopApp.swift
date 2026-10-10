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

    init() {
        let store = DesktopStore()
        let hudController = HUDWindowController()
        _store = StateObject(wrappedValue: store)
        _hudController = StateObject(wrappedValue: hudController)
        _hudAttentionCoordinator = StateObject(wrappedValue: HUDAttentionCoordinator(
            store: store,
            hudController: hudController,
        ))
        appDelegate.onDidFinishLaunching = { store.autoStartIfConfigured() }
        appDelegate.onWillTerminate = { store.stopEverything() }
        appDelegate.onOpenURL = { url in store.receiveGenesisDeepLink(url) }
    }

    var body: some Scene {
        MenuBarExtra("PlanLoop", systemImage: store.productReadiness.systemImage) {
            MenuBarView(store: store) {
                hudController.present(store: store)
            }
        }
        .menuBarExtraStyle(.window)

        Window("設定", id: "settings") {
            SettingsView(store: store)
                .frame(width: 560, height: 640)
        }
        .defaultSize(width: 560, height: 640)
        .windowResizability(.contentSize)

        Window("進階診斷", id: "diagnostics") {
            AdvancedDiagnosticsView(store: store)
                .frame(width: 760, height: 720)
        }
        .defaultSize(width: 760, height: 720)
        .windowResizability(.contentSize)
    }
}

@main
struct PlanLoopDesktopLauncher {
    static func main() {
        PlanLoopDesktopApp.main()
    }
}
