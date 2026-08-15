import AppKit
import SwiftUI

final class AppDelegate: NSObject, NSApplicationDelegate {
    var onDidFinishLaunching: (() -> Void)?
    var onWillTerminate: (() -> Void)?

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        NSApp.activate(ignoringOtherApps: true)
        onDidFinishLaunching?()
    }

    func applicationWillTerminate(_ notification: Notification) {
        onWillTerminate?()
    }
}

@main
struct PlanLoopDesktopApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @StateObject private var store: DesktopStore

    init() {
        let store = DesktopStore()
        _store = StateObject(wrappedValue: store)
        appDelegate.onDidFinishLaunching = { store.autoStartIfConfigured() }
        appDelegate.onWillTerminate = { store.stopEverything() }
    }

    var body: some Scene {
        WindowGroup("PlanLoop Desktop", id: "main") {
            ContentView(store: store)
                .frame(minWidth: 900, minHeight: 620)
        }
        .commands {
            CommandGroup(after: .newItem) {
                Button("加入本地 repo") { store.addFolders() }
                    .keyboardShortcut("o", modifiers: [.command, .shift])
            }
            CommandGroup(replacing: .appInfo) {
                Button("開啟 GPT Web App 設定") { store.openGPTWebSettings() }
            }
        }

        MenuBarExtra("PlanLoop", systemImage: "lock.shield") {
            MenuBarView(store: store)
        }
    }
}
