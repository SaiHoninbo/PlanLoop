import AppKit
import SwiftUI

/// Owns bounded utility-window presentation without owning product state.
@MainActor
final class DesktopUtilityWindowController: NSObject, ObservableObject {
    private var settingsWindowController: NSWindowController?
    private var diagnosticsWindowController: NSWindowController?

    func showSettings(store: DesktopStore) {
        if let settingsWindowController {
            present(settingsWindowController)
            return
        }

        let settingsView = SettingsView(store: store) { [weak self] in
            self?.showDiagnostics(store: store)
        }
        let controller = makeWindowController(
            title: "設定",
            size: NSSize(width: 560, height: 640),
            rootView: settingsView,
        )
        settingsWindowController = controller
        present(controller)
    }

    func showDiagnostics(store: DesktopStore) {
        if let diagnosticsWindowController {
            present(diagnosticsWindowController)
            return
        }

        let controller = makeWindowController(
            title: "進階診斷",
            size: NSSize(width: 760, height: 720),
            rootView: AdvancedDiagnosticsView(store: store),
        )
        diagnosticsWindowController = controller
        present(controller)
    }

    private func makeWindowController<Content: View>(
        title: String,
        size: NSSize,
        rootView: Content,
    ) -> NSWindowController {
        let window = NSWindow(
            contentRect: CGRect(origin: .zero, size: size),
            styleMask: [.titled, .closable, .miniaturizable],
            backing: .buffered,
            defer: false,
        )
        window.title = title
        window.contentViewController = NSHostingController(
            rootView: rootView.frame(width: size.width, height: size.height),
        )
        window.center()
        window.isReleasedWhenClosed = false
        return NSWindowController(window: window)
    }

    private func present(_ controller: NSWindowController) {
        NSApp.activate(ignoringOtherApps: true)
        controller.showWindow(nil)
        controller.window?.makeKeyAndOrderFront(nil)
    }
}
