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
    }
}

/// Keeps the bounded operator command outside the normal SwiftUI lifecycle.
/// The operator action therefore does not create a window, start the normal
/// Desktop auth flow, or run any runtime side effects before status/create/eligibility.
@main
struct PlanLoopDesktopLauncher {
    static func main() async {
        do {
            if let action = try PlatformBootstrapOperatorInvocation.action(arguments: CommandLine.arguments) {
                let operation = try PlatformBootstrapOperatorOperation()
                let custody = KeychainPlatformBootstrapOperatorSecretCustody(scope: operation.scope)
                let evidence = try await PlatformBootstrapOperatorInvocation.execute(action, custody: custody)
                FileHandle.standardOutput.write(evidence)
                FileHandle.standardOutput.write(Data([0x0A]))
                return
            }
            PlanLoopDesktopApp.main()
        } catch {
            let message = "PlanLoop operator invocation rejected: \(error.localizedDescription)\n"
            FileHandle.standardError.write(Data(message.utf8))
            exit(1)
        }
    }
}
