import AppKit
import SwiftUI

@MainActor
final class FloatingCodexHUDController: NSObject {
    private let panel: NSPanel

    init(store: DesktopStore) {
        let content = FloatingCodexHUDView(store: store)
        panel = NSPanel(
            contentRect: NSRect(x: 0, y: 0, width: 350, height: 244),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        panel.isFloatingPanel = true
        panel.level = .floating
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.hidesOnDeactivate = false
        panel.becomesKeyOnlyIfNeeded = true
        panel.contentView = NSHostingView(rootView: content)
        super.init()
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(showFromNotification),
            name: .showCodexExecutionHUD,
            object: nil
        )
    }

    func show() {
        positionAtBottomRight()
        panel.orderFrontRegardless()
    }

    @objc private func showFromNotification() {
        show()
    }

    private func positionAtBottomRight() {
        guard let screen = NSScreen.main ?? NSScreen.screens.first else { return }
        let visible = screen.visibleFrame
        let size = panel.frame.size
        panel.setFrameOrigin(NSPoint(
            x: visible.maxX - size.width - 18,
            y: visible.minY + 18
        ))
    }
}
