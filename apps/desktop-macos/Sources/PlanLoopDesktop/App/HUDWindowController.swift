import AppKit
import Combine
import SwiftUI

/// Owns only the transient NSPanel lifecycle. All product and authorization
/// state remains in the single DesktopStore supplied to HUDView.
@MainActor
final class HUDWindowController: NSObject, ObservableObject, NSWindowDelegate {
    @Published private(set) var isPresented = false
    private var panel: HUDPanel?

    func present(store: DesktopStore) {
        let hudPanel: HUDPanel
        if let panel {
            hudPanel = panel
            hudPanel.contentView = NSHostingView(rootView: HUDView(store: store) { [weak self] in
                self?.close()
            })
        } else {
            hudPanel = HUDPanel(
                contentRect: CGRect(x: 0, y: 0, width: 440, height: 620),
                styleMask: [.titled, .closable, .utilityWindow],
                backing: .buffered,
                defer: false,
            )
            hudPanel.title = "PlanLoop HUD"
            hudPanel.titleVisibility = .hidden
            hudPanel.titlebarAppearsTransparent = true
            hudPanel.isFloatingPanel = true
            hudPanel.level = .floating
            hudPanel.hidesOnDeactivate = false
            hudPanel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
            hudPanel.isReleasedWhenClosed = false
            hudPanel.delegate = self
            hudPanel.contentView = NSHostingView(rootView: HUDView(store: store) { [weak self] in
                self?.close()
            })
            panel = hudPanel
        }

        NSApp.activate(ignoringOtherApps: true)
        if !hudPanel.isVisible {
            position(hudPanel)
        }
        hudPanel.makeKeyAndOrderFront(nil)
        isPresented = true
    }

    func close() {
        panel?.orderOut(nil)
        isPresented = false
    }

    func windowWillClose(_ notification: Notification) {
        guard let closingPanel = notification.object as? NSWindow, closingPanel === panel else { return }
        panel = nil
        isPresented = false
    }

    private func position(_ panel: NSWindow) {
        let visibleFrame = (NSScreen.main ?? NSScreen.screens.first)?.visibleFrame
            ?? CGRect(x: 0, y: 0, width: 1280, height: 800)
        let size = panel.frame.size
        panel.setFrameOrigin(CGPoint(
            x: visibleFrame.maxX - size.width - 24,
            y: visibleFrame.maxY - size.height - 36,
        ))
    }
}

private final class HUDPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
}

/// Opens the HUD only when an existing pending human decision appears. This
/// observes DesktopStore readbacks; it creates no approval or domain state.
@MainActor
final class HUDAttentionCoordinator: ObservableObject {
    private var cancellables = Set<AnyCancellable>()

    init(store: DesktopStore, hudController: HUDWindowController) {
        store.$pendingRepositorySelections
            .map { $0.first?.id }
            .combineLatest(
                store.$pendingGenesisAdmission.map { $0?.intentDigest },
                store.$pendingMaterialOperation.map { $0?.eventId },
            )
            .map { repositoryID, genesisDigest, materialEventID in
                HUDAttentionProjection.project(
                    repositorySelectionID: repositoryID,
                    genesisIntentDigest: genesisDigest,
                    materialEventID: materialEventID,
                )
            }
            .removeDuplicates()
            .sink { attention in
                guard !attention.isEmpty else { return }
                hudController.present(store: store)
            }
            .store(in: &cancellables)
    }
}

enum HUDAttentionItem: Equatable {
    case repositoryAlias(UUID)
    case genesisAdmission(String)
    case materialApproval(String)
}

/// A pure view projection of existing pending store values; it holds no state
/// and grants no authority.
enum HUDAttentionProjection {
    static func project(
        repositorySelectionID: UUID?,
        genesisIntentDigest: String?,
        materialEventID: String?,
    ) -> [HUDAttentionItem] {
        var items: [HUDAttentionItem] = []
        if let repositorySelectionID { items.append(.repositoryAlias(repositorySelectionID)) }
        if let genesisIntentDigest { items.append(.genesisAdmission(genesisIntentDigest)) }
        if let materialEventID { items.append(.materialApproval(materialEventID)) }
        return items
    }
}
