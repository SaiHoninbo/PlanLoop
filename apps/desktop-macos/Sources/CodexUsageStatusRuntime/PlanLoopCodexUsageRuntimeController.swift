import AppKit
import Combine
import SwiftUI

/// Owns one PlanLoop-local usage model and its two native surfaces. This is a
/// controller inside PlanLoop Desktop, not a second app lifecycle or bundle.
@MainActor
public final class PlanLoopCodexUsageRuntimeController: NSObject, NSPopoverDelegate {
    private let applicationSupportRoot: URL
    private let planLoopDesktopStatus: AnyView
    private let openWorkspace: () -> Void
    private let selectionController = PopoverSelectionController()

    private var statusItem: NSStatusItem?
    private var popover: NSPopover?
    private var model: UsageViewModel?
    private var floatingHUD: FloatingHUDPanelController?
    private var hudRuntimeVerificationBridge: HUDRuntimeVerificationBridge?
    private var statusItemObservation: AnyCancellable?
    private var outsideClickMonitor: Any?
    private var localClickMonitor: Any?
    private var didStart = false
    private var isVerificationLaunch = false
    private var isHUDVerificationLaunch = false
    private var verificationEvents: [String] = []

    public init(
        applicationSupportRoot: URL,
        planLoopDesktopStatus: AnyView,
        openWorkspace: @escaping () -> Void
    ) {
        self.applicationSupportRoot = applicationSupportRoot
        self.planLoopDesktopStatus = planLoopDesktopStatus
        self.openWorkspace = openWorkspace
        super.init()
    }

    public func start(
        presentPopoverForVerification: Bool = false,
        presentHUDForVerification: Bool = false
    ) {
        guard !didStart else { return }
        didStart = true
        isVerificationLaunch = presentPopoverForVerification
        isHUDVerificationLaunch = presentHUDForVerification
        verificationEvents.removeAll(keepingCapacity: true)

        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        statusItem = item
        if let button = item.button {
            item.length = 40
            button.target = self
            button.action = #selector(togglePopover(_:))
            button.cell?.wraps = true
            button.cell?.isScrollable = false
            button.cell?.truncatesLastVisibleLine = false
            button.alignment = .center
            button.toolTip = "PlanLoop Desktop"
            button.attributedTitle = NSAttributedString(
                string: "PlanLoop\n—",
                attributes: [
                    .foregroundColor: NSColor.secondaryLabelColor,
                    .font: NSFont.monospacedDigitSystemFont(ofSize: 8.5, weight: .medium)
                ]
            )
        }

        // Keep the status item immediately clickable while staging the model
        // and App Server setup for the next event-loop turn.
        Task { @MainActor [weak self] in
            await Task.yield()
            guard let self, !Task.isCancelled else { return }
            self.bootstrapModel()
            guard presentPopoverForVerification else { return }

            await Task.yield()
            guard !Task.isCancelled else { return }
            for _ in 0..<40 {
                if let window = self.statusItem?.button?.window,
                   window.isVisible,
                   window.frame.width > 0,
                   window.frame.height > 0 {
                    break
                }
                try? await Task.sleep(for: .milliseconds(50))
            }

            let buttonWindow = self.statusItem?.button?.window
            let buttonAttached = buttonWindow?.isVisible == true
                && (buttonWindow?.frame.width ?? 0) > 0
                && (buttonWindow?.frame.height ?? 0) > 0
            let wasShown = self.popover?.isShown == true
            if buttonAttached {
                self.showPopover(tab: .overview, toggle: false, sender: self.statusItem?.button)
                try? await Task.sleep(for: .milliseconds(200))
            } else {
                self.recordVerificationEvent("POPOVER_SHOW_SKIPPED=button-not-attached")
            }
            let presented = self.popover?.isShown == true
            let value = presented ? "true" : "false"
            let buttonValue = buttonAttached ? "true" : "false"
            let wasShownValue = wasShown ? "true" : "false"
            let summary = "POPOVER_BUTTON_ATTACHED=\(buttonValue) POPOVER_PREVIOUSLY_SHOWN=\(wasShownValue) POPOVER_PRESENTED=\(value)"
            let diagnostic = (self.verificationEvents + [summary]).joined(separator: "\n") + "\n"
            NSLog("%@", diagnostic)
            FileHandle.standardError.write(Data(diagnostic.utf8))
            let reportURL = FileManager.default.temporaryDirectory
                .appendingPathComponent("PlanLoopDesktopPopoverVerification.log")
            try? diagnostic.write(to: reportURL, atomically: true, encoding: .utf8)
        }
    }

    public func stop() {
        removeOutsideClickMonitor()
        removeLocalClickMonitor()
        statusItemObservation?.cancel()
        statusItemObservation = nil
        hudRuntimeVerificationBridge?.stop()
        hudRuntimeVerificationBridge = nil
        popover?.performClose(nil)
        floatingHUD?.stop()
        floatingHUD = nil
        model?.stop()
        model = nil
        popover = nil
        if let statusItem {
            NSStatusBar.system.removeStatusItem(statusItem)
            self.statusItem = nil
        }
        didStart = false
    }

    private func bootstrapModel() {
        guard model == nil else { return }
        let model = UsageViewModel(storageRoot: applicationSupportRoot)
        self.model = model

        let popover = NSPopover()
        popover.behavior = .transient
        popover.animates = false
        popover.delegate = self
        popover.contentSize = NSSize(width: 430, height: 700)
        popover.contentViewController = FirstClickHostingController(
            rootView: UsagePopoverView(
                model: model,
                selectionController: selectionController,
                openCodex: { [weak self] in self?.openWorkspace() },
                resetHUDPosition: { [weak self] in self?.floatingHUD?.resetPosition() },
                planLoopDesktopStatus: planLoopDesktopStatus,
                quit: { NSApp.terminate(nil) },
                onContentHeightChange: { [weak self] height in
                    self?.resizePopover(toFitContentHeight: height)
                }
            )
        )
        self.popover = popover

        let floatingHUD = FloatingHUDPanelController(model: model)
        floatingHUD.setHUDVerificationPresentationEnabled(isHUDVerificationLaunch)
        floatingHUD.onShowDetails = { [weak self] in self?.showPopover(tab: .overview) }
        floatingHUD.onOpenSettingsForAlert = { [weak self] _ in self?.showPopover(tab: .settings) }
        floatingHUD.onOpenCodex = { [weak self] in self?.openWorkspace() }
        floatingHUD.onQuit = { NSApp.terminate(nil) }
        self.floatingHUD = floatingHUD
        floatingHUD.start()

        if isHUDVerificationLaunch {
            let bridge = HUDRuntimeVerificationBridge()
            hudRuntimeVerificationBridge = bridge
            bridge.start(model: model)
        }

        statusItemObservation = model.$statusItemPresentation
            .removeDuplicates()
            .sink { [weak self] _ in
                self?.updateStatusItem()
            }
        model.start()
        updateStatusItem()
    }

    @objc private func togglePopover(_ sender: Any?) {
        // A click during the deferred cold start is never dropped.
        if model == nil || popover == nil {
            bootstrapModel()
        }
        showPopover(toggle: true, sender: sender)
    }

    private func showPopover(
        tab: UsagePopoverTab = .overview,
        toggle: Bool = false,
        sender: Any? = nil
    ) {
        guard let button = statusItem?.button else {
            recordVerificationEvent("POPOVER_SHOW_SKIPPED=missing-status-button")
            return
        }
        guard let popover else {
            recordVerificationEvent("POPOVER_SHOW_SKIPPED=missing-popover")
            return
        }
        guard let model else {
            recordVerificationEvent("POPOVER_SHOW_SKIPPED=missing-model")
            return
        }
        recordVerificationEvent("POPOVER_SHOW_ENTERED=true APP_ACTIVE=\(NSApp.isActive) STATUS_ITEM_VISIBLE=\(statusItem?.isVisible == true) BUTTON_WINDOW_VISIBLE=\(button.window?.isVisible == true) BUTTON_BOUNDS=\(NSStringFromRect(button.bounds)) BUTTON_WINDOW_FRAME=\(NSStringFromRect(button.window?.frame ?? .zero))")
        selectionController.select(tab)
        if toggle && popover.isShown {
            popover.performClose(sender)
            return
        }
        if popover.isShown { popover.performClose(sender) }

        PopoverPresentationPolicy.prepareForPresentation(application: NSApp, popover: popover)
        popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
        recordVerificationEvent("POPOVER_SHOW_RETURNED=\(popover.isShown)")
        PopoverPresentationPolicy.apply(to: popover)
        installOutsideClickMonitor()
        if PopoverRefreshPolicy.shouldRefreshOnPresentation(
            tab: tab,
            hasAuthoritativeSnapshot: model.snapshot != nil,
            isStale: model.isStale
        ) {
            Task { @MainActor [weak model] in
                await Task.yield()
                guard !Task.isCancelled else { return }
                model?.refresh()
            }
        }
    }

    private func resizePopover(toFitContentHeight measuredHeight: CGFloat) {
        guard let popover, measuredHeight.isFinite, measuredHeight > 0 else { return }
        let minimumHeight: CGFloat = 280
        let visibleFrame = popover.contentViewController?.view.window?.screen?.visibleFrame
            ?? NSScreen.main?.visibleFrame
        let maximumHeight = max(minimumHeight, (visibleFrame?.height ?? 900) - 64)
        let targetHeight = min(max(measuredHeight, minimumHeight), maximumHeight)
        guard abs(popover.contentSize.height - targetHeight) > 1 else { return }
        popover.contentSize = NSSize(width: 430, height: ceil(targetHeight))
    }

    private func installOutsideClickMonitor() {
        removeOutsideClickMonitor()
        removeLocalClickMonitor()
        outsideClickMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in
            Task { @MainActor [weak self] in self?.closePopoverForOutsideClick() }
        }
        localClickMonitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] event in
            Task { @MainActor [weak self] in self?.closePopoverForOutsideClick() }
            return event
        }
    }

    private func closePopoverForOutsideClick() {
        guard popover?.isShown == true else { return }
        let location = NSEvent.mouseLocation
        let popoverFrame = popover?.contentViewController?.view.window?.frame ?? .zero
        let statusFrame: NSRect
        if let button = statusItem?.button, let window = button.window {
            statusFrame = window.convertToScreen(button.convert(button.bounds, to: nil))
        } else {
            statusFrame = .zero
        }
        guard !popoverFrame.contains(location), !statusFrame.contains(location) else { return }
        popover?.performClose(nil)
        removeOutsideClickMonitor()
        removeLocalClickMonitor()
    }

    private func removeOutsideClickMonitor() {
        if let outsideClickMonitor {
            NSEvent.removeMonitor(outsideClickMonitor)
            self.outsideClickMonitor = nil
        }
    }

    private func removeLocalClickMonitor() {
        if let localClickMonitor {
            NSEvent.removeMonitor(localClickMonitor)
            self.localClickMonitor = nil
        }
    }

    private func updateStatusItem() {
        guard let button = statusItem?.button, let model else { return }
        let paragraphStyle = NSMutableParagraphStyle()
        paragraphStyle.alignment = .center
        paragraphStyle.lineSpacing = -3
        paragraphStyle.minimumLineHeight = 7
        paragraphStyle.maximumLineHeight = 9

        let presentation = model.statusItemPresentation
        button.attributedTitle = NSAttributedString(
            string: presentation.stackedTitle,
            attributes: [
                .foregroundColor: statusItemColor(presentation.color),
                .font: NSFont.monospacedDigitSystemFont(ofSize: 8.5, weight: .medium),
                .paragraphStyle: paragraphStyle,
                .baselineOffset: -2
            ]
        )
        button.toolTip = presentation.tooltip
    }

    private func recordVerificationEvent(_ event: String) {
        guard isVerificationLaunch else { return }
        verificationEvents.append(event)
    }

    private func statusItemColor(_ color: StatusItemColor) -> NSColor {
        switch color {
        case .secondary: .secondaryLabelColor
        case .red: .systemRed
        case .orange: .systemOrange
        case .green: .systemGreen
        }
    }

    public func popoverDidShow(_ notification: Notification) {
        recordVerificationEvent("POPOVER_DID_SHOW=true")
    }

    public func popoverDidClose(_ notification: Notification) {
        recordVerificationEvent("POPOVER_DID_CLOSE=true")
        removeOutsideClickMonitor()
        removeLocalClickMonitor()
    }
}
