import AppKit
import SwiftUI

@MainActor
final class PlanLoopHUDDesktopDetailsWindow: NSObject, NSWindowDelegate {
    private let makeRootView: (DesktopMenuTab) -> AnyView
    private var window: NSWindow?

    init(makeRootView: @escaping (DesktopMenuTab) -> AnyView) {
        self.makeRootView = makeRootView
    }

    func show(tab: DesktopMenuTab) {
        let window: NSWindow
        if let existing = self.window {
            window = existing
            window.contentView = NSHostingView(rootView: makeRootView(tab))
        } else {
            let created = NSWindow(
                contentRect: NSRect(x: 0, y: 0, width: 1_020, height: 700),
                styleMask: [.titled, .closable, .miniaturizable, .resizable],
                backing: .buffered,
                defer: false,
            )
            created.title = "PlanLoop Desktop"
            created.minSize = NSSize(width: 820, height: 580)
            created.isReleasedWhenClosed = false
            created.contentView = NSHostingView(rootView: makeRootView(tab))
            created.delegate = self
            created.center()
            self.window = created
            window = created
        }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func windowWillClose(_ notification: Notification) {
        guard notification.object as? NSWindow === window else { return }
        window = nil
    }
}
