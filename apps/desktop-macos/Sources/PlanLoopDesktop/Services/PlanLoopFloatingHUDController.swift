import AppKit
import ApplicationServices
import CodexUsageStatusCore
import Combine
import Foundation
import OSLog
import SwiftUI

private final class PlanLoopHUDPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

@MainActor
final class PlanLoopFloatingHUDController: NSObject, ObservableObject, NSWindowDelegate {
    private static let menuLifecycleLogger = Logger(
        subsystem: "com.planloop.desktop",
        category: "HUDMenuLifecycle",
    )
    private static let trackingPreferenceKey = "planloop.desktop.hud.tracking-enabled"
    private static let placementPreferenceKey = "planloop.desktop.hud.placement"
    private static let scalePreferenceKey = "planloop.desktop.hud.scale"
    private static let themePreferenceKey = "planloop.desktop.hud.theme"
    private static let followsDesktopThemePreferenceKey = "planloop.desktop.hud.follows-desktop-theme"
    private static let themeRotationEnabledPreferenceKey = "planloop.desktop.hud.theme-rotation-enabled"
    private static let themeRotationIntervalPreferenceKey = "planloop.desktop.hud.theme-rotation-interval"
    private static let lastThemeRotationPreferenceKey = "planloop.desktop.hud.last-theme-rotation"
    private static let offsetPreferenceKey = "planloop.desktop.hud.offset"
    private static let focusLossGrace: TimeInterval = 1.5

    @Published private(set) var trackingEnabled: Bool
    @Published private(set) var placement: DesktopHUDPosition
    @Published private(set) var scale: PlanLoopHUDScale
    @Published private(set) var theme: PlanLoopHUDTheme
    @Published private(set) var followsDesktopTheme: Bool
    @Published private(set) var themeRotationEnabled: Bool
    @Published private(set) var themeRotationInterval: PlanLoopHUDThemeRotationInterval
    @Published private(set) var layout = PlanLoopHUDLayout.initial
    @Published private(set) var isHUDVisible = false
    @Published private(set) var isCodexFocused = false
    @Published private(set) var isFollowingCodexWindow = false
    @Published private(set) var trackingSummary = "等待 Codex 原生 App"
    @Published private(set) var composerActionStatus: String?
    @Published private(set) var composerActionFailed = false
    @Published private(set) var ledgerTotal: PlanLoopHUDLedgerTotal?

    private let usageProjection: CodexUsageProjectionProvider
    private let quotaSource: DesktopCodexQuotaBridgeClient
    private let desktopPreferences: DesktopPreferences
    private let allowsComposerActions: Bool
    private let openDesktopDetails: (DesktopMenuTab) -> Void
    private let defaults: any DesktopPreferenceStorage
    private let localLedgerURL: URL
    private let composerRouter = PlanLoopHUDComposerRouter()
    private var workspaceObserver: NSObjectProtocol?
    private var menuTrackingObservers: [NSObjectProtocol] = []
    private var menuTrackingDepth = 0
    private var menuTrackingGeneration: UInt64 = 0
    private var workspaceActivationDeferredForMenu = false
    private var ledgerSubscription: AnyCancellable?
    private var ledgerRead: Task<Void, Never>?
    private var geometryTimer: Timer?
    private var currentFocus: PlanLoopHUDFocus = .unknown
    private var userSuppressedCurrentFocus = false
    private var manualShowRequested = false
    private var focusLossGeneration: UInt64 = 0
    @Published private var composerActionInProgress = false
    @Published private var accessibilityTrusted = false
    private var contentHeight: CGFloat?
    private var panelOffset: CGPoint
    private var dragStart: (mouse: CGPoint, origin: CGPoint)?
    private var baseOrigin: CGPoint?
    private var desktopAppearance: NSAppearance?
    private var panel: NSPanel?

    init(
        usageProjection: CodexUsageProjectionProvider,
        quotaSource: DesktopCodexQuotaBridgeClient,
        desktopPreferences: DesktopPreferences,
        allowsComposerActions: Bool = true,
        defaults: any DesktopPreferenceStorage = UserDefaults.standard,
        localLedgerURL: URL = PlanLoopHUDLedgerTotal.productionURL(),
        openDesktopDetails: @escaping (DesktopMenuTab) -> Void = { _ in }
    ) {
        self.usageProjection = usageProjection
        self.quotaSource = quotaSource
        self.desktopPreferences = desktopPreferences
        self.allowsComposerActions = allowsComposerActions
        self.defaults = defaults
        self.localLedgerURL = localLedgerURL
        self.openDesktopDetails = openDesktopDetails
        trackingEnabled = defaults.object(forKey: Self.trackingPreferenceKey) as? Bool ?? true
        placement = (defaults.object(forKey: Self.placementPreferenceKey) as? String)
            .flatMap(DesktopHUDPosition.init(rawValue:)) ?? .bottomRight
        scale = (defaults.object(forKey: Self.scalePreferenceKey) as? Int)
            .flatMap(PlanLoopHUDScale.init(rawValue:)) ?? .standard
        theme = (defaults.object(forKey: Self.themePreferenceKey) as? String)
            .flatMap(PlanLoopHUDTheme.init(rawValue:)) ?? .neonPurple
        followsDesktopTheme = defaults.object(forKey: Self.followsDesktopThemePreferenceKey) as? Bool ?? true
        themeRotationEnabled = defaults.object(forKey: Self.themeRotationEnabledPreferenceKey) as? Bool ?? false
        themeRotationInterval = (defaults.object(forKey: Self.themeRotationIntervalPreferenceKey) as? Int)
            .flatMap(PlanLoopHUDThemeRotationInterval.init(rawValue:)) ?? .oneHour
        if let offset = defaults.object(forKey: Self.offsetPreferenceKey) as? [Double],
           offset.count == 2, offset.allSatisfy(\.isFinite) {
            panelOffset = CGPoint(x: offset[0], y: offset[1])
        } else {
            panelOffset = .zero
        }
        super.init()
    }

    func start() {
        guard workspaceObserver == nil else { return }
        workspaceObserver = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didActivateApplicationNotification,
            object: nil,
            queue: .main,
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                Self.menuLifecycleLogger.debug("workspace.activation observed")
                self?.handleWorkspaceActivation()
            }
        }
        let menuCenter = NotificationCenter.default
        menuTrackingObservers = [
            menuCenter.addObserver(
                forName: Notification.Name("NSMenuDidBeginTrackingNotification"),
                object: nil,
                queue: .main,
            ) { [weak self] _ in
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    self.beginMenuTracking()
                }
            },
            menuCenter.addObserver(
                forName: Notification.Name("NSMenuDidEndTrackingNotification"),
                object: nil,
                queue: .main,
            ) { [weak self] _ in
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    self.endMenuTracking()
                }
            },
        ]
        let timer = Timer(timeInterval: 1, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.rotateThemeIfDue()
                self?.refreshAccessibility()
                self?.refreshFocusedWindowPosition()
            }
        }
        RunLoop.main.add(timer, forMode: .common)
        geometryTimer = timer
        ledgerSubscription = usageProjection.$snapshot
            .map(\.localTokenMetricsLastObservedAt)
            .removeDuplicates()
            .sink { [weak self] observedAt in self?.refreshLedgerTotal(observedAt) }
        refreshAccessibility()
        reconcileCurrentFocus()
    }

    func stop() {
        if let workspaceObserver {
            NSWorkspace.shared.notificationCenter.removeObserver(workspaceObserver)
            self.workspaceObserver = nil
        }
        for observer in menuTrackingObservers {
            NotificationCenter.default.removeObserver(observer)
        }
        menuTrackingObservers.removeAll()
        menuTrackingDepth = 0
        geometryTimer?.invalidate()
        geometryTimer = nil
        ledgerSubscription?.cancel()
        ledgerSubscription = nil
        ledgerRead?.cancel()
        ledgerRead = nil
        focusLossGeneration &+= 1
        panel?.orderOut(nil)
        panel = nil
        isHUDVisible = false
        isFollowingCodexWindow = false
        manualShowRequested = false
        refreshTrackingSummary()
    }

    func setTrackingEnabled(_ enabled: Bool) {
        guard trackingEnabled != enabled else { return }
        trackingEnabled = enabled
        defaults.set(enabled, forKey: Self.trackingPreferenceKey)
        userSuppressedCurrentFocus = false

        if enabled {
            reconcileCurrentFocus()
        } else {
            manualShowRequested = false
            focusLossGeneration &+= 1
            hidePanel()
        }
    }

    func setPlacement(_ position: DesktopHUDPosition) {
        placement = position
        defaults.set(position.rawValue, forKey: Self.placementPreferenceKey)
        resetPosition()
    }

    func resetPosition() {
        panelOffset = .zero
        defaults.set(nil, forKey: Self.offsetPreferenceKey)
        refreshFocusedWindowPosition()
    }

    func setScale(_ scale: PlanLoopHUDScale) {
        guard self.scale != scale else { return }
        self.scale = scale
        defaults.set(scale.rawValue, forKey: Self.scalePreferenceKey)
        refreshFocusedWindowPosition()
    }

    func setAppearance(_ appearance: NSAppearance?) {
        desktopAppearance = Self.resolveAppearance(
            explicit: appearance,
            system: NSApp?.effectiveAppearance,
        )
        guard followsDesktopTheme else { return }
        guard let desktopAppearance else { return }
        let dark = desktopAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        updateTheme(dark ? .neonPurple : .lightSky)
    }

    static func resolveAppearance(explicit: NSAppearance?, system: NSAppearance?) -> NSAppearance? {
        explicit ?? system
    }

    func setTheme(_ theme: PlanLoopHUDTheme) {
        followsDesktopTheme = false
        defaults.set(false, forKey: Self.followsDesktopThemePreferenceKey)
        themeRotationEnabled = false
        defaults.set(false, forKey: Self.themeRotationEnabledPreferenceKey)
        updateTheme(theme)
    }

    func followDesktopTheme() {
        followsDesktopTheme = true
        defaults.set(true, forKey: Self.followsDesktopThemePreferenceKey)
        themeRotationEnabled = false
        defaults.set(false, forKey: Self.themeRotationEnabledPreferenceKey)
        setAppearance(desktopAppearance)
    }

    func setThemeRotation(_ enabled: Bool, interval: PlanLoopHUDThemeRotationInterval? = nil) {
        if let interval {
            themeRotationInterval = interval
            defaults.set(interval.rawValue, forKey: Self.themeRotationIntervalPreferenceKey)
        }
        themeRotationEnabled = enabled
        followsDesktopTheme = false
        defaults.set(enabled, forKey: Self.themeRotationEnabledPreferenceKey)
        defaults.set(false, forKey: Self.followsDesktopThemePreferenceKey)
        defaults.set(Date().timeIntervalSince1970, forKey: Self.lastThemeRotationPreferenceKey)
    }

    private var panelAppearance: NSAppearance? {
        NSAppearance(named: theme.appearance)
    }

    private func updateTheme(_ theme: PlanLoopHUDTheme) {
        guard self.theme != theme else {
            panel?.appearance = panelAppearance
            return
        }
        self.theme = theme
        defaults.set(theme.rawValue, forKey: Self.themePreferenceKey)
        panel?.appearance = panelAppearance
    }

    private func rotateThemeIfDue(now: Date = Date()) {
        guard themeRotationEnabled else { return }
        let lastRotation = defaults.object(forKey: Self.lastThemeRotationPreferenceKey) as? Double ?? 0
        guard lastRotation > 0 else {
            defaults.set(now.timeIntervalSince1970, forKey: Self.lastThemeRotationPreferenceKey)
            return
        }
        let elapsed = max(0, now.timeIntervalSince1970 - lastRotation)
        let interval = Double(themeRotationInterval.rawValue)
        guard elapsed >= interval else { return }
        let steps = max(1, Int(elapsed / interval))
        var next = theme
        for _ in 0..<steps { next = next.next }
        updateTheme(next)
        defaults.set(now.timeIntervalSince1970, forKey: Self.lastThemeRotationPreferenceKey)
    }

    func openDesktopOverview() {
        openDesktopDetails(.overview)
    }

    func openAccountManagement() {
        openDesktopDetails(.account)
    }

    func openDesktopSettings() {
        openDesktopDetails(.settings)
    }

    func recordHUDMenuChoice(_ choice: String) {
        Self.menuLifecycleLogger.info("menu.choice selected=\(choice, privacy: .public)")
    }

    func openCodex() {
        guard let url = NSWorkspace.shared.urlForApplication(
            withBundleIdentifier: PlanLoopHUDVisibilityPolicy.nativeCodexBundleIdentifier
        ) else {
            composerActionFailed = true
            composerActionStatus = "找不到原生 Codex App。"
            return
        }
        NSWorkspace.shared.openApplication(at: url, configuration: .init()) { _, error in
            guard let error else { return }
            Task { @MainActor [weak self] in
                self?.composerActionFailed = true
                self?.composerActionStatus = "無法開啟 Codex：\\(error.localizedDescription)"
            }
        }
    }

    func toggleNotifications() {
        Task {
            await desktopPreferences.setNotificationsEnabled(!desktopPreferences.notificationsEnabled)
        }
    }

    func toggleVisibility() {
        if isHUDVisible {
            hideHUD()
        } else {
            showHUDManually()
        }
    }

    func showHUDManually() {
        guard trackingEnabled else {
            trackingSummary = "HUD 已停用"
            return
        }
        manualShowRequested = true
        userSuppressedCurrentFocus = false
        focusLossGeneration &+= 1
        presentPanel()
    }

    func hideHUD() {
        manualShowRequested = false
        userSuppressedCurrentFocus = true
        focusLossGeneration &+= 1
        hidePanel()
    }

    var composerAvailability: PlanLoopHUDComposerAvailability {
        .resolve(
            enabled: allowsComposerActions,
            codexFocused: isCodexFocused,
            trusted: accessibilityTrusted,
            busy: composerActionInProgress,
        )
    }

    func openAccessibilitySettings() {
        guard composerAvailability == .needsAccessibility,
              let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") else {
            return
        }
        let options = ["AXTrustedCheckOptionPrompt": true] as CFDictionary
        _ = AXIsProcessTrustedWithOptions(options)
        _ = CGRequestPostEventAccess()
        showHUDManually()
        NSWorkspace.shared.open(url)
    }

    func useComposerAction(_ action: PlanLoopHUDComposerAction) {
        refreshAccessibility()
        guard composerAvailability == .ready,
              let application = NSWorkspace.shared.frontmostApplication,
              PlanLoopHUDVisibilityPolicy.focus(bundleIdentifier: application.bundleIdentifier) == .codex,
              !application.isTerminated else {
            composerActionFailed = true
            composerActionStatus = "前景 Codex 或輔助使用權限已變更。"
            return
        }
        composerActionInProgress = true
        composerActionStatus = nil
        composerActionFailed = false
        composerRouter.perform(action, processID: application.processIdentifier) { [weak self] succeeded in
            guard let self else { return }
            self.composerActionInProgress = false
            self.composerActionFailed = !succeeded
            if succeeded {
                self.composerActionStatus = action.submits
                    ? "已發送送出按鍵，請在 Codex 確認結果。"
                    : "已發送貼上操作，可在 Codex 輸入框檢查。"
            } else {
                self.composerActionStatus = "「\(action.title)」未完成，請檢查目前的 Codex 輸入框。"
            }
        }
    }

    func refreshQuota() {
        Task { await quotaSource.refreshNow() }
    }

    func contentDidChange(height: CGFloat) {
        guard height.isFinite, height > 0, abs((contentHeight ?? 0) - height) > 1 else { return }
        contentHeight = height
        refreshFocusedWindowPosition()
    }

    func dragPanel() {
        guard let panel, let visibleFrame = (panel.screen ?? NSScreen.main)?.visibleFrame else { return }
        let mouse = NSEvent.mouseLocation
        let start = dragStart ?? (mouse, panel.frame.origin)
        dragStart = start
        let nextOrigin = CGPoint(x: start.origin.x + mouse.x - start.mouse.x, y: start.origin.y + mouse.y - start.mouse.y)
        panel.setFrameOrigin(
            PlanLoopHUDGeometryPolicy.clampedOrigin(nextOrigin, panelSize: panel.frame.size, visibleFrame: visibleFrame)
        )
    }

    func finishDraggingPanel() {
        guard dragStart != nil else { return }
        dragStart = nil
        guard let origin = panel?.frame.origin, let baseOrigin else { return }
        panelOffset = CGPoint(x: origin.x - baseOrigin.x, y: origin.y - baseOrigin.y)
        defaults.set([Double(panelOffset.x), Double(panelOffset.y)], forKey: Self.offsetPreferenceKey)
    }

    func windowWillClose(_ notification: Notification) {
        isHUDVisible = false
        manualShowRequested = false
        userSuppressedCurrentFocus = true
        refreshTrackingSummary()
    }

    private func makePanel() -> NSPanel {
        let panel = PlanLoopHUDPanel(
            contentRect: NSRect(x: 0, y: 0, width: PlanLoopHUDLayout.standardWidth, height: 340),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false,
        )
        panel.title = "Chat 執行追蹤"
        panel.titleVisibility = .hidden
        panel.isFloatingPanel = true
        panel.level = .floating
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        panel.hidesOnDeactivate = false
        panel.becomesKeyOnlyIfNeeded = true
        panel.isReleasedWhenClosed = false
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.appearance = panelAppearance
        panel.hasShadow = true
        panel.delegate = self
        let hosting = NSHostingView(
            rootView: PlanLoopFloatingHUDView(
                controller: self,
                usageProjection: usageProjection,
                quotaSource: quotaSource,
                preferences: desktopPreferences,
            )
        )
        hosting.sizingOptions = []
        panel.contentView = hosting
        return panel
    }

    private func handleWorkspaceActivation() {
        guard menuTrackingDepth == 0 else {
            workspaceActivationDeferredForMenu = true
            Self.menuLifecycleLogger.info(
                "workspace.activation deferred menuDepth=\(self.menuTrackingDepth, privacy: .public) focus=\(String(describing: self.currentFocus), privacy: .public)"
            )
            return
        }
        Self.menuLifecycleLogger.debug(
            "workspace.activation focusBefore=\(String(describing: self.currentFocus), privacy: .public) menuDepth=\(self.menuTrackingDepth, privacy: .public)"
        )
        userSuppressedCurrentFocus = false
        refreshAccessibility()
        reconcileCurrentFocus()
    }

    private func reconcileCurrentFocus() {
        let nextFocus = PlanLoopHUDVisibilityPolicy.focus(
            bundleIdentifier: NSWorkspace.shared.frontmostApplication?.bundleIdentifier,
        )
        guard menuTrackingDepth == 0 else {
            if nextFocus != currentFocus {
                workspaceActivationDeferredForMenu = true
                Self.menuLifecycleLogger.info(
                    "focus.changed deferred from=\(String(describing: self.currentFocus), privacy: .public) to=\(String(describing: nextFocus), privacy: .public) menuDepth=\(self.menuTrackingDepth, privacy: .public)"
                )
            }
            return
        }
        let previousFocus = currentFocus
        currentFocus = nextFocus
        if previousFocus != currentFocus {
            Self.menuLifecycleLogger.info(
                "focus.changed from=\(String(describing: previousFocus), privacy: .public) to=\(String(describing: self.currentFocus), privacy: .public) menuDepth=\(self.menuTrackingDepth, privacy: .public) hudVisible=\(self.isHUDVisible, privacy: .public)"
            )
        }
        isCodexFocused = currentFocus == .codex
        refreshTrackingSummary()
        guard menuTrackingDepth == 0 else { return }

        let decision = PlanLoopHUDVisibilityPolicy.visibilityDecision(
            enabled: trackingEnabled,
            focus: currentFocus,
            panelIsVisible: isHUDVisible,
            position: positionResult,
        )

        guard !manualShowRequested else { return }
        if userSuppressedCurrentFocus, currentFocus == .codex { return }

        switch decision {
        case .hideImmediately:
            focusLossGeneration &+= 1
            hidePanel()
        case .show:
            focusLossGeneration &+= 1
            presentPanel()
        case .retainPanel, .keepHidden:
            focusLossGeneration &+= 1
            refreshTrackingSummary()
        case .pendingHide:
            scheduleFocusLossHide()
        }
    }

    private var positionResult: PlanLoopHUDPosition {
        if let panel, panel.frame.width > 0, panel.frame.height > 0 {
            return .positioned
        }
        return NSScreen.screens.contains { !$0.visibleFrame.isEmpty } ? .positioned : .unavailable
    }

    private func scheduleFocusLossHide() {
        focusLossGeneration &+= 1
        let scheduledGeneration = focusLossGeneration
        Self.menuLifecycleLogger.info(
            "focusLossHide.scheduled generation=\(scheduledGeneration, privacy: .public) focus=\(String(describing: self.currentFocus), privacy: .public) menuDepth=\(self.menuTrackingDepth, privacy: .public)"
        )
        refreshTrackingSummary()
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.focusLossGrace) { [weak self] in
            guard let self,
                  PlanLoopHUDVisibilityPolicy.shouldApplyScheduledHide(
                    scheduledGeneration: scheduledGeneration,
                    currentGeneration: self.focusLossGeneration,
                  ) else {
                Self.menuLifecycleLogger.debug(
                    "focusLossHide.cancelled generation=\(scheduledGeneration, privacy: .public) currentGeneration=\(self?.focusLossGeneration ?? 0, privacy: .public) reason=superseded"
                )
                return
            }
            guard self.menuTrackingDepth == 0 else {
                Self.menuLifecycleLogger.info(
                    "focusLossHide.cancelled generation=\(scheduledGeneration, privacy: .public) menuDepth=\(self.menuTrackingDepth, privacy: .public) reason=menuTracking"
                )
                return
            }
            Self.menuLifecycleLogger.info(
                "focusLossHide.fired generation=\(scheduledGeneration, privacy: .public) hudVisible=\(self.isHUDVisible, privacy: .public)"
            )
            let decision = PlanLoopHUDVisibilityPolicy.focusLossDecision(
                focus: PlanLoopHUDVisibilityPolicy.focus(
                    bundleIdentifier: NSWorkspace.shared.frontmostApplication?.bundleIdentifier,
                ),
                panelIsVisible: self.isHUDVisible,
                elapsedFocusLoss: Self.focusLossGrace,
                grace: Self.focusLossGrace,
            )
            if decision == .hideImmediately {
                self.currentFocus = .otherApplication
                self.hidePanel()
            } else {
                self.reconcileCurrentFocus()
            }
        }
    }

    private func presentPanel() {
        let panel: NSPanel
        if let existingPanel = self.panel {
            panel = existingPanel
        } else {
            let createdPanel = makePanel()
            self.panel = createdPanel
            panel = createdPanel
        }
        guard positionPanel(panel) else {
            trackingSummary = "螢幕空間不足，HUD 保持隱藏"
            return
        }

        panel.orderFrontRegardless()
        isHUDVisible = panel.isVisible
        refreshTrackingSummary()
    }

    private func hidePanel() {
        Self.menuLifecycleLogger.info(
            "hud.hide focus=\(String(describing: self.currentFocus), privacy: .public) menuDepth=\(self.menuTrackingDepth, privacy: .public) hudVisible=\(self.isHUDVisible, privacy: .public)"
        )
        panel?.orderOut(nil)
        isHUDVisible = false
        isFollowingCodexWindow = false
        dragStart = nil
        refreshTrackingSummary()
    }

    /// Reposition when the focused Codex window moves or changes. Use the
    /// Accessibility API only when permission is already granted; otherwise
    /// use anonymous, on-screen window geometry. No input is sent to Codex.
    private func refreshFocusedWindowPosition() {
        guard let panel, panel.isVisible else { return }
        guard positionPanel(panel) else {
            hidePanel()
            trackingSummary = "螢幕空間不足，HUD 保持隱藏"
            return
        }
        refreshTrackingSummary()
    }

    @discardableResult
    private func positionPanel(_ panel: NSPanel) -> Bool {
        guard dragStart == nil, menuTrackingDepth == 0 else { return true }
        let focusedFrame = currentFocus == .codex ? focusedCodexWindowFrame() : nil
        guard let screen = screenForWindow(focusedFrame) else { return false }
        let visibleFrame = screen.visibleFrame
        guard let nextLayout = PlanLoopHUDLayout.resolve(scale: scale, screen: visibleFrame, window: focusedFrame) else {
            return false
        }
        let size = CGSize(
            width: nextLayout.width,
            height: min(contentHeight ?? 340 * nextLayout.factor, nextLayout.maximumHeight),
        )
        guard let anchor = PlanLoopHUDGeometryPolicy.initialOrigin(
            panelSize: size,
            visibleFrame: visibleFrame,
            placement: placement,
            codexWindowFrame: nextLayout.followsWindow ? focusedFrame : nil,
        ) else { return false }

        baseOrigin = anchor
        let requestedOrigin = CGPoint(x: anchor.x + panelOffset.x, y: anchor.y + panelOffset.y)
        let origin = PlanLoopHUDGeometryPolicy.clampedOrigin(requestedOrigin, panelSize: size, visibleFrame: visibleFrame)
        let frame = CGRect(origin: origin, size: size)
        if nextLayout != layout { layout = nextLayout }
        if nextLayout.followsWindow != isFollowingCodexWindow {
            isFollowingCodexWindow = nextLayout.followsWindow
        }
        if frame != panel.frame { panel.setFrame(frame, display: true) }
        return true
    }

    private func beginMenuTracking() {
        menuTrackingDepth += 1
        menuTrackingGeneration &+= 1
        focusLossGeneration &+= 1
        Self.menuLifecycleLogger.info(
            "menu.begin depth=\(self.menuTrackingDepth, privacy: .public) focus=\(String(describing: self.currentFocus), privacy: .public) hudVisible=\(self.isHUDVisible, privacy: .public) followsCodex=\(self.isFollowingCodexWindow, privacy: .public) panelSize=\(Int(self.panel?.frame.width ?? 0), privacy: .public)x\(Int(self.panel?.frame.height ?? 0), privacy: .public)"
        )
    }

    private func endMenuTracking() {
        menuTrackingDepth = max(0, menuTrackingDepth - 1)
        Self.menuLifecycleLogger.info(
            "menu.end depth=\(self.menuTrackingDepth, privacy: .public) focus=\(String(describing: self.currentFocus), privacy: .public) hudVisible=\(self.isHUDVisible, privacy: .public) followsCodex=\(self.isFollowingCodexWindow, privacy: .public) panelSize=\(Int(self.panel?.frame.width ?? 0), privacy: .public)x\(Int(self.panel?.frame.height ?? 0), privacy: .public)"
        )
        guard menuTrackingDepth == 0 else { return }
        menuTrackingGeneration &+= 1
        let scheduledGeneration = menuTrackingGeneration
        Self.menuLifecycleLogger.debug(
            "menu.reconcile scheduled generation=\(scheduledGeneration, privacy: .public) deferredActivation=\(self.workspaceActivationDeferredForMenu, privacy: .public)"
        )
        // Let AppKit finish dispatching the selected menu item's action before
        // changing the observed focus state or moving the non-key HUD panel.
        DispatchQueue.main.async { [weak self] in
            guard let self,
                  self.menuTrackingDepth == 0,
                  self.menuTrackingGeneration == scheduledGeneration else { return }
            if self.workspaceActivationDeferredForMenu {
                self.workspaceActivationDeferredForMenu = false
                self.userSuppressedCurrentFocus = false
                self.refreshAccessibility()
            }
            Self.menuLifecycleLogger.info(
                "menu.reconcile generation=\(scheduledGeneration, privacy: .public) focus=\(String(describing: self.currentFocus), privacy: .public)"
            )
            self.reconcileCurrentFocus()
            self.refreshFocusedWindowPosition()
        }
    }

    private func refreshAccessibility() {
        let trusted = allowsComposerActions && AXIsProcessTrusted() && CGPreflightPostEventAccess()
        if trusted != accessibilityTrusted { accessibilityTrusted = trusted }
    }

    private func refreshLedgerTotal(_ observedAt: Date?) {
        ledgerRead?.cancel()
        guard let observedAt else {
            ledgerTotal = nil
            return
        }
        let url = localLedgerURL
        ledgerRead = Task { [weak self] in
            let total = await Task.detached(priority: .utility) {
                PlanLoopHUDLedgerTotal.read(url, matching: observedAt)
            }.value
            guard !Task.isCancelled else { return }
            self?.ledgerTotal = total
        }
    }

    private func screenForWindow(_ window: CGRect?) -> NSScreen? {
        guard let window else { return NSScreen.main ?? NSScreen.screens.first }
        let screen = NSScreen.screens.max { left, right in
            let leftIntersection = left.frame.intersection(window)
            let rightIntersection = right.frame.intersection(window)
            let leftArea = leftIntersection.isNull ? 0 : leftIntersection.width * leftIntersection.height
            let rightArea = rightIntersection.isNull ? 0 : rightIntersection.width * rightIntersection.height
            return leftArea < rightArea
        }
        guard let screen, screen.frame.intersects(window) else {
            return NSScreen.main ?? NSScreen.screens.first
        }
        return screen
    }

    private func focusedCodexWindowFrame() -> CGRect? {
        guard let application = NSWorkspace.shared.frontmostApplication,
              PlanLoopHUDVisibilityPolicy.focus(bundleIdentifier: application.bundleIdentifier) == .codex,
              let primaryFrame = NSScreen.screens.first?.frame else { return nil }

        if AXIsProcessTrusted(),
           let frame = accessibilityWindowFrame(application: application, primaryFrame: primaryFrame) {
            return frame
        }

        guard let windows = CGWindowListCopyWindowInfo(
            [.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID
        ) as? [[String: Any]] else { return nil }
        let candidates: [PlanLoopHUDWindowCandidate] = windows.compactMap { window in
            guard let owner = window[kCGWindowOwnerPID as String] as? NSNumber,
                  owner.int32Value == application.processIdentifier,
                  let layer = window[kCGWindowLayer as String] as? NSNumber,
                  let bounds = window[kCGWindowBounds as String] as? NSDictionary,
                  let frame = CGRect(dictionaryRepresentation: bounds) else { return nil }
            return PlanLoopHUDWindowCandidate(
                ownerPID: owner.int32Value,
                layer: layer.intValue,
                alpha: (window[kCGWindowAlpha as String] as? NSNumber)?.doubleValue ?? 1,
                frame: frame,
            )
        }
        guard let frame = PlanLoopHUDWindowSelection.frontmostCodexWindow(
            in: candidates, ownerPID: application.processIdentifier
        ) else { return nil }
        return PlanLoopHUDGeometryPolicy.appKitFrame(quartzFrame: frame, primaryScreenFrame: primaryFrame)
    }

    private func accessibilityWindowFrame(application: NSRunningApplication, primaryFrame: CGRect) -> CGRect? {
        let appElement = AXUIElementCreateApplication(application.processIdentifier)
        var rawWindow: CFTypeRef?
        guard AXUIElementCopyAttributeValue(appElement, kAXFocusedWindowAttribute as CFString, &rawWindow) == .success,
              let rawWindow, CFGetTypeID(rawWindow) == AXUIElementGetTypeID() else { return nil }
        let windowElement = unsafeBitCast(rawWindow, to: AXUIElement.self)
        var rawPosition: CFTypeRef?
        var rawSize: CFTypeRef?
        guard AXUIElementCopyAttributeValue(windowElement, kAXPositionAttribute as CFString, &rawPosition) == .success,
              AXUIElementCopyAttributeValue(windowElement, kAXSizeAttribute as CFString, &rawSize) == .success,
              let rawPosition, let rawSize,
              CFGetTypeID(rawPosition) == AXValueGetTypeID(),
              CFGetTypeID(rawSize) == AXValueGetTypeID() else { return nil }
        let positionValue = unsafeBitCast(rawPosition, to: AXValue.self)
        let sizeValue = unsafeBitCast(rawSize, to: AXValue.self)
        var position = CGPoint.zero
        var size = CGSize.zero
        guard AXValueGetType(positionValue) == .cgPoint,
              AXValueGetType(sizeValue) == .cgSize,
              AXValueGetValue(positionValue, .cgPoint, &position),
              AXValueGetValue(sizeValue, .cgSize, &size) else { return nil }
        return PlanLoopHUDGeometryPolicy.appKitFrame(
            quartzFrame: CGRect(origin: position, size: size),
            primaryScreenFrame: primaryFrame,
        )
    }

    private func refreshTrackingSummary() {
        let summary: String
        guard trackingEnabled else {
            trackingSummary = "Codex 追蹤已停用"
            return
        }

        if manualShowRequested, isHUDVisible {
            let summary = isCodexFocused && isFollowingCodexWindow
                ? "手動顯示中 · 跟隨 Codex 視窗"
                : "手動顯示中"
            if summary != trackingSummary { trackingSummary = summary }
            return
        }

        switch currentFocus {
        case .codex:
            if isHUDVisible {
                summary = isFollowingCodexWindow
                    ? "跟隨 Codex 視窗" : "Codex 視窗定位不可用 · 依螢幕定位"
            } else {
                summary = "Codex 已啟用 · HUD 隱藏"
            }
        case .otherApplication:
            summary = isHUDVisible ? "焦點切換中 · HUD 將暫時保留" : "等待 Codex 原生 App"
        case .unknown:
            summary = "無法判定目前 App · 自動追蹤待命"
        }
        if summary != trackingSummary { trackingSummary = summary }
    }
}
