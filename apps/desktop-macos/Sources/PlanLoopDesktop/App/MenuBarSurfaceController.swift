import AppKit
import Combine
import SwiftUI

/// Owns only the native menu-bar item and its popover presentation.
/// Product state remains in the single DesktopStore supplied by the app.
@MainActor
final class MenuBarSurfaceController: NSObject, ObservableObject, NSPopoverDelegate {
    private var statusItem: NSStatusItem?
    private var popover: NSPopover?
    private weak var store: DesktopStore?
    private var storeObservation: AnyCancellable?

    func install(
        store: DesktopStore,
        openHUD: @escaping () -> Void,
        openSettings: @escaping () -> Void,
        openDiagnostics: @escaping () -> Void,
    ) {
        guard statusItem == nil else { return }
        self.store = store

        let statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        statusItem.autosaveName = NSStatusItem.AutosaveName("com.planloop.desktop.menu-bar")
        if let button = statusItem.button {
            button.target = self
            button.action = #selector(togglePopover(_:))
            button.toolTip = "PlanLoop"
            button.setAccessibilityLabel("PlanLoop")
        }

        let popover = NSPopover()
        popover.behavior = .transient
        popover.delegate = self
        popover.contentSize = NSSize(width: 360, height: 500)
        popover.contentViewController = NSHostingController(
            rootView: MenuBarView(
                store: store,
                openHUD: openHUD,
                openSettings: openSettings,
                openDiagnostics: openDiagnostics,
            )
            .frame(width: 360, height: 500),
        )

        self.statusItem = statusItem
        self.popover = popover
        updateStatusItem()
        storeObservation = store.objectWillChange.sink { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.updateStatusItem()
            }
        }
    }

    func uninstall() {
        storeObservation?.cancel()
        storeObservation = nil
        popover?.close()
        popover = nil
        if let statusItem {
            NSStatusBar.system.removeStatusItem(statusItem)
        }
        statusItem = nil
        store = nil
    }

    @objc private func togglePopover(_ sender: Any?) {
        guard let button = statusItem?.button, let popover else { return }
        if popover.isShown {
            popover.performClose(sender)
            return
        }

        NSApp.activate(ignoringOtherApps: true)
        popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
    }

    func popoverDidShow(_ notification: Notification) {
        updateStatusItem()
    }

    private func updateStatusItem() {
        guard let button = statusItem?.button else { return }
        let symbolName = store?.productReadiness.systemImage ?? "circle.grid.2x2.fill"
        button.image = NSImage(systemSymbolName: symbolName, accessibilityDescription: "PlanLoop")
    }
}
