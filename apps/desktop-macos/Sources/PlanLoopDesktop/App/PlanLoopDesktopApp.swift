import AppKit
import Foundation
import SwiftUI

final class AppDelegate: NSObject, NSApplicationDelegate {
    var onDidFinishLaunching: (() -> Void)?
    var onWillTerminate: (() -> Void)?
    var onOpenURL: ((URL) -> Void)?

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        NSApp.activate(ignoringOtherApps: true)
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

    init() {
        let store = DesktopStore()
        _store = StateObject(wrappedValue: store)
        appDelegate.onDidFinishLaunching = { store.autoStartIfConfigured() }
        appDelegate.onWillTerminate = { store.stopEverything() }
        appDelegate.onOpenURL = { url in store.receiveGenesisDeepLink(url) }
    }

    var body: some Scene {
        WindowGroup("PlanLoop Desktop", id: "main") {
            ContentView(store: store)
                .frame(minWidth: 900, minHeight: 620)
        }
        .commands {
            CommandGroup(after: .newItem) {
                Button("加入專案") { store.addFolders() }
                    .keyboardShortcut("o", modifiers: [.command, .shift])
            }
            CommandGroup(replacing: .appInfo) {
                Button("開啟 ChatGPT") { store.openGPTWebSettings() }
            }
        }

        MenuBarExtra("PlanLoop", systemImage: "lock.shield") {
            MenuBarView(store: store)
        }

        Window("Codex 執行追蹤", id: "codex-hud") {
            FloatingCodexHUDView(store: store)
                .padding(8)
                .background(.regularMaterial)
        }
        .windowResizability(.contentSize)
    }
}

@main
struct PlanLoopDesktopLauncher {
    static func main() {
        PlanLoopDesktopApp.main()
    }
}
