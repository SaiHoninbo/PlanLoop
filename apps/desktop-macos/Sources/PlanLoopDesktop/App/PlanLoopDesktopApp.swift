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
    static func main() {
        do {
            if let action = try PlatformBootstrapOperatorInvocation.action(arguments: CommandLine.arguments) {
                let operation = try PlatformBootstrapOperatorOperation()
                let custody = KeychainPlatformBootstrapOperatorSecretCustody(
                    scope: operation.scope,
                    executor: ForegroundKeychainExecutor(),
                )
                let evidence = try PlatformBootstrapOperatorCommandApplication.run(
                    action: action,
                    custody: custody,
                )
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

/// Gives command-mode LocalAuthentication a real foreground AppKit lifecycle.
/// `open ... --args` starts a GUI process, but returning from the Swift entry
/// point before `NSApplication.run()` leaves no event loop for the system
/// Keychain prompt to present.  This runner intentionally has no window and
/// stops as soon as the bounded command completes.
private final class PlatformBootstrapOperatorCommandApplication: NSObject, NSApplicationDelegate, @unchecked Sendable {
    private let action: PlatformBootstrapOperatorInvocation.Action
    private let custody: KeychainPlatformBootstrapOperatorSecretCustody
    private var result: Result<Data, Error>?

    private init(
        action: PlatformBootstrapOperatorInvocation.Action,
        custody: KeychainPlatformBootstrapOperatorSecretCustody,
    ) {
        self.action = action
        self.custody = custody
    }

    static func run(
        action: PlatformBootstrapOperatorInvocation.Action,
        custody: KeychainPlatformBootstrapOperatorSecretCustody,
    ) throws -> Data {
        let runner = PlatformBootstrapOperatorCommandApplication(action: action, custody: custody)
        let application = NSApplication.shared
        application.delegate = runner
        application.setActivationPolicy(.regular)
        application.activate(ignoringOtherApps: true)

        // Keep command mode in a synchronous AppKit entry point.  Calling
        // NSApplication.run() from an async Swift entry point can block the
        // main actor before the command task gets a chance to run.  AppKit's
        // own launch callback starts the bounded async work instead.
        application.run()
        if let result = runner.result {
            return try result.get()
        }
        throw PlatformBootstrapOperatorCommandApplicationError.didNotComplete
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        start()
    }

    private func start() {
        Task.detached { [action, custody, self] in
            do {
                let evidence = try await PlatformBootstrapOperatorInvocation.execute(action, custody: custody)
                DispatchQueue.main.async {
                    self.finish(.success(evidence))
                }
            } catch {
                DispatchQueue.main.async {
                    self.finish(.failure(error))
                }
            }
        }
    }

    private func finish(_ result: Result<Data, Error>) {
        self.result = result
        let application = NSApplication.shared
        application.stop(nil)
        // `stop(_:)` changes the run-loop stop flag, but an AppKit command
        // process may be sleeping in nextEventMatchingMask and never observe
        // that flag until another event wakes it.  Post a private application
        // event so the bounded command can return its redacted result and exit
        // instead of leaving a headless process behind.
        if let event = NSEvent.otherEvent(
            with: .applicationDefined,
            location: .zero,
            modifierFlags: [],
            timestamp: 0,
            windowNumber: 0,
            context: nil,
            subtype: 0,
            data1: 0,
            data2: 0,
        ) {
            application.postEvent(event, atStart: true)
        }
    }
}

private enum PlatformBootstrapOperatorCommandApplicationError: LocalizedError {
    case didNotComplete

    var errorDescription: String? {
        "Platform bootstrap operator command did not complete"
    }
}
