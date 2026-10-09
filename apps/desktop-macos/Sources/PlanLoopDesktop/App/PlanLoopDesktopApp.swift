import AppKit
import CodexUsageStatusRuntime
import Foundation
import SwiftUI

extension Notification.Name {
    static let showCodexExecutionHUD = Notification.Name("PlanLoop.showCodexExecutionHUD")
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    var onDidFinishLaunching: (() -> Void)?
    var onWillTerminate: (() -> Void)?
    var onOpenURL: ((URL) -> Void)?
    var onOpenWorkspace: (() -> Void)?
    var presentPopoverForVerification = false
    var presentHUDForVerification = false
    var codexUsageRuntimeController: PlanLoopCodexUsageRuntimeController?

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        NSApp.activate(ignoringOtherApps: true)
        onDidFinishLaunching?()
        codexUsageRuntimeController?.start(
            presentPopoverForVerification: presentPopoverForVerification,
            presentHUDForVerification: presentHUDForVerification
        )
    }

    func applicationWillTerminate(_ notification: Notification) {
        onWillTerminate?()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        false
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        urls.forEach { onOpenURL?($0) }
    }

    @objc func openWorkspaceFromMenu(_ sender: Any?) {
        onOpenWorkspace?()
    }
}

@MainActor
private final class PlanLoopWorkspaceWindowController: NSWindowController {
    private let store: DesktopStore

    init(store: DesktopStore) {
        self.store = store

        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1100, height: 760),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = "PlanLoop Desktop"
        window.contentMinSize = NSSize(width: 900, height: 620)
        window.center()
        window.contentView = NSHostingView(
            rootView: ContentView(store: store)
                .frame(minWidth: 900, minHeight: 620)
        )

        super.init(window: window)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is unavailable")
    }

    func showWorkspace() {
        showWindow(nil)
        window?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }
}

@main
@MainActor
enum PlanLoopDesktopLauncher {
    private static var delegate: AppDelegate?
    private static var store: DesktopStore?
    private static var workspaceWindowController: PlanLoopWorkspaceWindowController?
    private static var usageRuntime: PlanLoopCodexUsageRuntimeController?

    static func main() {
        let application = NSApplication.shared
        let delegate = AppDelegate()
        let launchArguments = ProcessInfo.processInfo.arguments
        let verifyPopover = launchArguments.contains("--planloop-verify-popover")
        let verifyHUD = launchArguments.contains("--planloop-verify-hud")
        delegate.presentPopoverForVerification = verifyPopover
        delegate.presentHUDForVerification = verifyHUD
        let store = DesktopStore()
        let applicationSupportDirectory: URL
        if verifyPopover || verifyHUD {
            applicationSupportDirectory = FileManager.default.temporaryDirectory
                .appendingPathComponent("PlanLoopDesktop-UI-Verification", isDirectory: true)
        } else {
            applicationSupportDirectory = FileManager.default.urls(
                for: .applicationSupportDirectory,
                in: .userDomainMask
            ).first ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support")
        }
        let storageRoot = CodexObservabilityStorage(applicationSupportDirectory: applicationSupportDirectory).root
        let usageRuntime = PlanLoopCodexUsageRuntimeController(
            applicationSupportRoot: storageRoot,
            planLoopDesktopStatus: AnyView(PlanLoopDesktopStatusSection(store: store)),
            openWorkspace: { Self.showWorkspace(store: store) }
        )

        delegate.codexUsageRuntimeController = usageRuntime
        delegate.onOpenWorkspace = { Self.showWorkspace(store: store) }
        delegate.onDidFinishLaunching = { store.autoStartIfConfigured() }
        delegate.onWillTerminate = {
            usageRuntime.stop()
            store.stopEverything()
        }
        delegate.onOpenURL = { url in store.receiveGenesisDeepLink(url) }

        let mainMenu = NSMenu()
        let applicationMenuItem = NSMenuItem()
        let applicationMenu = NSMenu()
        applicationMenuItem.submenu = applicationMenu
        mainMenu.addItem(applicationMenuItem)

        let openWorkspaceItem = NSMenuItem(
            title: "Open PlanLoop",
            action: #selector(AppDelegate.openWorkspaceFromMenu(_:)),
            keyEquivalent: "0"
        )
        openWorkspaceItem.keyEquivalentModifierMask = [.command, .option]
        openWorkspaceItem.target = delegate
        applicationMenu.addItem(openWorkspaceItem)
        applicationMenu.addItem(.separator())

        let quitItem = NSMenuItem(
            title: "Quit PlanLoop Desktop",
            action: #selector(NSApplication.terminate(_:)),
            keyEquivalent: "q"
        )
        quitItem.target = application
        applicationMenu.addItem(quitItem)

        self.delegate = delegate
        self.store = store
        self.usageRuntime = usageRuntime
        application.delegate = delegate
        application.mainMenu = mainMenu
        application.run()
    }

    private static func showWorkspace(store: DesktopStore) {
        if workspaceWindowController == nil {
            workspaceWindowController = PlanLoopWorkspaceWindowController(store: store)
        }
        workspaceWindowController?.showWorkspace()
    }
}
