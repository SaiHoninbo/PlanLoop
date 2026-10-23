import AppKit
import CodexUsageStatusCore
import Combine
import Foundation
import SwiftUI

@MainActor
final class PlanLoopFloatingHUDController: NSObject, ObservableObject, NSWindowDelegate {
    private static let trackingPreferenceKey = "planloop.desktop.hud.tracking-enabled"
    private static let positionPreferenceKey = "planloop.desktop.hud.position-v1"
    private static let scalePreferenceKey = "planloop.desktop.hud.scale-v1"
    private static let focusLossGrace: TimeInterval = 1.5
    private static let windowFollowInterval: TimeInterval = 0.5
    private static let defaultAnchor = PlanLoopHUDAnchor(
        rightInset: 12,
        verticalInset: 12,
        placement: .bottomRight,
    )

    @Published private(set) var trackingEnabled: Bool
    @Published private(set) var isHUDVisible = false
    @Published private(set) var isCodexFocused = false
    @Published private(set) var trackingSummary = "等待 Codex 原生 App"
    @Published private(set) var hudScaleFactor: CGFloat

    private let store: DesktopStore
    private let usageProjection: CodexUsageProjectionProvider
    private var workspaceObserver: NSObjectProtocol?
    private var screenObserver: NSObjectProtocol?
    private var spaceObserver: NSObjectProtocol?
    private var terminationObserver: NSObjectProtocol?
    private var followTimer: Timer?
    private var currentFocus: PlanLoopHUDFocus = .unknown
    private var currentCodexWindow: PlanLoopFocusedWindowTarget?
    private var userSuppressedCurrentFocus = false
    private var manualShowRequested = false
    private var focusLossGeneration: UInt64 = 0
    private var lastPanelFrame: CGRect?
    private var isCorrectingGeometry = false
    private var isUserDraggingHUD = false
    private var panel: NSPanel?

    var focusedCodexProcessID: pid_t? {
        guard isCodexFocused,
              let application = currentFrontmostApplication,
              PlanLoopHUDVisibilityPolicy.focus(bundleIdentifier: application.bundleIdentifier) == .codex else {
            return nil
        }
        return application.processIdentifier
    }

    private var currentFrontmostApplication: NSRunningApplication? {
        guard let application = NSWorkspace.shared.frontmostApplication,
              !application.isTerminated else {
            return nil
        }
        return application
    }

    init(store: DesktopStore, usageProjection: CodexUsageProjectionProvider) {
        self.store = store
        self.usageProjection = usageProjection
        trackingEnabled = UserDefaults.standard.object(forKey: Self.trackingPreferenceKey) as? Bool ?? true
        let storedScale = UserDefaults.standard.double(forKey: Self.scalePreferenceKey)
        hudScaleFactor = storedScale > 0 ? min(max(CGFloat(storedScale), 0.85), 1.2) : 1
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
                self?.handleWorkspaceActivation()
            }
        }
        screenObserver = NotificationCenter.default.addObserver(
            forName: NSApplication.didChangeScreenParametersNotification,
            object: nil,
            queue: .main,
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.reconcileCurrentFocus()
            }
        }
        spaceObserver = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.activeSpaceDidChangeNotification,
            object: nil,
            queue: .main,
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.reconcileCurrentFocus()
            }
        }
        terminationObserver = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didTerminateApplicationNotification,
            object: nil,
            queue: .main,
        ) { [weak self] notification in
            guard let application = notification.object as? NSRunningApplication,
                  application.bundleIdentifier == PlanLoopHUDVisibilityPolicy.nativeCodexBundleIdentifier else {
                return
            }
            Task { @MainActor [weak self] in
                guard let self,
                      self.currentCodexWindow?.processIdentifier == application.processIdentifier else { return }
                self.currentCodexWindow = nil
                self.reconcileCurrentFocus()
            }
        }
        reconcileCurrentFocus()
    }

    func stop() {
        if let workspaceObserver { NSWorkspace.shared.notificationCenter.removeObserver(workspaceObserver) }
        if let spaceObserver { NSWorkspace.shared.notificationCenter.removeObserver(spaceObserver) }
        if let terminationObserver { NSWorkspace.shared.notificationCenter.removeObserver(terminationObserver) }
        if let screenObserver { NotificationCenter.default.removeObserver(screenObserver) }
        workspaceObserver = nil
        screenObserver = nil
        spaceObserver = nil
        terminationObserver = nil
        followTimer?.invalidate()
        followTimer = nil
        focusLossGeneration &+= 1
        panel?.orderOut(nil)
        isHUDVisible = false
        manualShowRequested = false
        refreshTrackingSummary()
    }

    func setTrackingEnabled(_ enabled: Bool) {
        guard trackingEnabled != enabled else { return }
        trackingEnabled = enabled
        UserDefaults.standard.set(enabled, forKey: Self.trackingPreferenceKey)
        userSuppressedCurrentFocus = false

        if enabled {
            reconcileCurrentFocus()
        } else {
            manualShowRequested = false
            focusLossGeneration &+= 1
            updateFollowTimer()
            hidePanel()
        }
    }

    func adjustHUDScale(by delta: CGFloat) {
        let next = min(max(hudScaleFactor + delta, 0.85), 1.2)
        guard abs(next - hudScaleFactor) > 0.001 else { return }
        hudScaleFactor = next
        UserDefaults.standard.set(Double(next), forKey: Self.scalePreferenceKey)
        DispatchQueue.main.async { [weak self] in
            self?.contentDidChange()
        }
    }

    func resetHUDScale() {
        guard abs(hudScaleFactor - 1) > 0.001 else { return }
        hudScaleFactor = 1
        UserDefaults.standard.removeObject(forKey: Self.scalePreferenceKey)
        DispatchQueue.main.async { [weak self] in
            self?.contentDidChange()
        }
    }

    func resetHUDPosition() {
        UserDefaults.standard.removeObject(forKey: Self.positionPreferenceKey)
        guard let panel else { return }
        if let currentCodexWindow {
            position(panel, relativeTo: currentCodexWindow, anchor: Self.defaultAnchor)
        } else if let screen = NSScreen.main ?? NSScreen.screens.first,
                  let origin = PlanLoopHUDGeometryPolicy.initialOrigin(
                    panelSize: panel.frame.size,
                    visibleFrame: screen.visibleFrame,
                  ) {
            panel.setFrameOrigin(origin)
            lastPanelFrame = panel.frame
        }
    }

    func beginHUDDrag() -> CGPoint? {
        guard let panel else { return nil }
        isUserDraggingHUD = true
        return panel.frame.origin
    }

    func updateHUDDrag(startOrigin: CGPoint, translation: CGSize) {
        guard let panel else { return }
        let proposedOrigin = CGPoint(
            x: startOrigin.x + translation.width,
            y: startOrigin.y - translation.height,
        )
        panel.setFrameOrigin(proposedOrigin)
        lastPanelFrame = panel.frame
    }

    func endHUDDrag() {
        guard isUserDraggingHUD, let panel else { return }
        isUserDraggingHUD = false
        let target = currentCodexWindow
        let previousAnchor = loadPositionPreference()?.anchor
        let anchor: PlanLoopHUDAnchor?
        if let target {
            let hudFrame = CGRect(origin: panel.frame.origin, size: panel.frame.size)
            let placement = PlanLoopHUDGeometryPolicy.placement(
                targetFrame: target.frame,
                hudFrame: hudFrame,
                previous: previousAnchor?.placement,
            )
            anchor = PlanLoopHUDGeometryPolicy.anchor(
                origin: panel.frame.origin,
                targetFrame: target.frame,
                panelSize: panel.frame.size,
                placement: placement,
            )
        } else {
            anchor = nil
        }

        savePositionPreference(origin: panel.frame.origin, anchor: anchor)
        lastPanelFrame = panel.frame
        if let target, trackingEnabled, currentFocus == .codex {
            position(panel, relativeTo: target, anchor: anchor ?? Self.defaultAnchor)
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
        manualShowRequested = true
        userSuppressedCurrentFocus = false
        let frontmostApplication = currentFrontmostApplication
        currentFocus = PlanLoopHUDVisibilityPolicy.focus(
            bundleIdentifier: frontmostApplication?.bundleIdentifier,
        )
        isCodexFocused = currentFocus == .codex
        currentCodexWindow = isCodexFocused
            ? frontmostApplication.flatMap(PlanLoopFocusedWindowReader.focusedWindow(for:))
            : nil
        updateFollowTimer()
        focusLossGeneration &+= 1
        presentPanel()
    }

    func hideHUD() {
        manualShowRequested = false
        userSuppressedCurrentFocus = true
        updateFollowTimer()
        focusLossGeneration &+= 1
        hidePanel()
    }

    func contentDidChange() {
        guard let panel,
              panel.isVisible,
              let hostingView = panel.contentView as? NSHostingView<PlanLoopFloatingHUDView> else {
            return
        }

        hostingView.layoutSubtreeIfNeeded()
        let fittedSize = hostingView.fittingSize
        guard fittedSize.width > 0, fittedSize.height > 0,
              let visibleFrame = (panel.screen ?? NSScreen.main)?.visibleFrame else {
            return
        }

        let maximumWidth = max(340, visibleFrame.width - 36)
        let maximumHeight = max(300, visibleFrame.height - 36)
        let contentSize = NSSize(
            width: min(max(fittedSize.width, 360 * hudScaleFactor), min(680, maximumWidth)),
            height: min(max(fittedSize.height, 340), maximumHeight),
        )
        let currentContentSize = panel.contentRect(forFrameRect: panel.frame).size
        guard abs(currentContentSize.width - contentSize.width) > 1
                || abs(currentContentSize.height - contentSize.height) > 1 else {
            return
        }

        let previousFrame = panel.frame
        isCorrectingGeometry = true
        panel.setContentSize(contentSize)
        if let currentCodexWindow,
           let anchor = resolvedAnchor(for: currentCodexWindow, panelFrame: previousFrame) {
            position(panel, relativeTo: currentCodexWindow, anchor: anchor)
        } else if let origin = PlanLoopHUDGeometryPolicy.resizedOrigin(
            previousFrame: previousFrame,
            newSize: panel.frame.size,
        ) {
            panel.setFrameOrigin(origin)
        }
        lastPanelFrame = panel.frame
        isCorrectingGeometry = false
    }

    func windowDidResize(_ notification: Notification) {
        guard let window = notification.object as? NSWindow else { return }
        let currentFrame = window.frame
        defer { lastPanelFrame = window.frame }
        guard !isCorrectingGeometry,
              let previousFrame = lastPanelFrame,
              previousFrame.size != currentFrame.size,
              let origin = resizedOrigin(previousFrame: previousFrame, newSize: currentFrame.size),
              origin != currentFrame.origin else {
            return
        }

        isCorrectingGeometry = true
        window.setFrameOrigin(origin)
        isCorrectingGeometry = false
    }

    func windowDidMove(_ notification: Notification) {
        guard let window = notification.object as? NSWindow else { return }
        lastPanelFrame = window.frame
    }

    func windowWillClose(_ notification: Notification) {
        isHUDVisible = false
        manualShowRequested = false
        userSuppressedCurrentFocus = true
        updateFollowTimer()
        refreshTrackingSummary()
    }

    private func makePanel() -> NSPanel {
        let panel = NSPanel(
            contentRect: NSRect(x: 0, y: 0, width: 390, height: 520),
            styleMask: [.titled, .closable, .resizable, .utilityWindow, .nonactivatingPanel],
            backing: .buffered,
            defer: false,
        )
        panel.title = "Chat 執行追蹤"
        panel.titleVisibility = .hidden
        panel.titlebarAppearsTransparent = true
        panel.isFloatingPanel = true
        panel.level = .floating
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        panel.hidesOnDeactivate = false
        panel.becomesKeyOnlyIfNeeded = true
        panel.isMovableByWindowBackground = false
        panel.isReleasedWhenClosed = false
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.minSize = NSSize(width: 340, height: 360)
        panel.delegate = self
        panel.contentView = NSHostingView(
            rootView: PlanLoopFloatingHUDView(
                controller: self,
                usageProjection: usageProjection,
            )
        )
        lastPanelFrame = panel.frame
        return panel
    }

    private func handleWorkspaceActivation() {
        userSuppressedCurrentFocus = false
        reconcileCurrentFocus()
    }

    private func reconcileCurrentFocus() {
        let frontmostApplication = currentFrontmostApplication
        currentFocus = PlanLoopHUDVisibilityPolicy.focus(
            bundleIdentifier: frontmostApplication?.bundleIdentifier,
        )
        isCodexFocused = currentFocus == .codex
        currentCodexWindow = isCodexFocused
            ? frontmostApplication.flatMap(PlanLoopFocusedWindowReader.focusedWindow(for:))
            : nil
        updateFollowTimer()
        refreshTrackingSummary()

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
        if currentCodexWindow != nil {
            return .positioned
        }
        if let panel,
           panel.isVisible,
           panel.frame.width > 0,
           panel.frame.height > 0,
           NSScreen.screens.contains(where: { $0.visibleFrame.intersects(panel.frame) }) {
            return .retainedExistingPosition
        }
        return .unavailable
    }

    private func scheduleFocusLossHide() {
        focusLossGeneration &+= 1
        let scheduledGeneration = focusLossGeneration
        refreshTrackingSummary()
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.focusLossGrace) { [weak self] in
            guard let self,
                  PlanLoopHUDVisibilityPolicy.shouldApplyScheduledHide(
                    scheduledGeneration: scheduledGeneration,
                    currentGeneration: self.focusLossGeneration,
                  ) else {
                return
            }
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
        if let currentCodexWindow {
            let anchor = resolvedAnchor(for: currentCodexWindow, panelFrame: panel.frame) ?? Self.defaultAnchor
            guard position(panel, relativeTo: currentCodexWindow, anchor: anchor) else {
                trackingSummary = "Codex 視窗所在螢幕空間不足，HUD 保持隱藏"
                return
            }
        } else if manualShowRequested {
            guard placeAtSavedOrInitialScreenPosition(panel) else {
                trackingSummary = "HUD 螢幕位置不可用，保持隱藏"
                return
            }
        } else if !panel.isVisible {
            trackingSummary = "Codex 視窗位置未能確認，HUD 保持隱藏"
            return
        }

        panel.orderFrontRegardless()
        lastPanelFrame = panel.frame
        isHUDVisible = panel.isVisible
        refreshTrackingSummary()
    }

    private func loadPositionPreference() -> PlanLoopHUDPositionPreference? {
        guard let data = UserDefaults.standard.data(forKey: Self.positionPreferenceKey),
              let preference = try? JSONDecoder().decode(PlanLoopHUDPositionPreference.self, from: data),
              preference.version == PlanLoopHUDPositionPreference.currentVersion else {
            return nil
        }
        return preference
    }

    private func savePositionPreference(origin: CGPoint, anchor: PlanLoopHUDAnchor?) {
        let preference = PlanLoopHUDPositionPreference(fallbackOrigin: origin, anchor: anchor)
        guard let data = try? JSONEncoder().encode(preference) else { return }
        UserDefaults.standard.set(data, forKey: Self.positionPreferenceKey)
    }

    private func resolvedAnchor(
        for target: PlanLoopFocusedWindowTarget,
        panelFrame: CGRect
    ) -> PlanLoopHUDAnchor? {
        let preference = loadPositionPreference()
        if let anchor = preference?.anchor { return anchor }
        guard let preference,
              panelFrame.width > 0,
              panelFrame.height > 0 else {
            return Self.defaultAnchor
        }
        let placement = PlanLoopHUDGeometryPolicy.placement(
            targetFrame: target.frame,
            hudFrame: CGRect(origin: preference.fallbackOrigin, size: panelFrame.size),
            previous: nil,
        )
        return PlanLoopHUDGeometryPolicy.anchor(
            origin: preference.fallbackOrigin,
            targetFrame: target.frame,
            panelSize: panelFrame.size,
            placement: placement,
        )
    }

    @discardableResult
    private func position(
        _ panel: NSPanel,
        relativeTo target: PlanLoopFocusedWindowTarget,
        anchor: PlanLoopHUDAnchor
    ) -> Bool {
        let proposedOrigin = PlanLoopHUDGeometryPolicy.origin(
            for: anchor,
            targetFrame: target.frame,
            panelSize: panel.frame.size,
        )
        guard let origin = PlanLoopHUDGeometryPolicy.clampedOrigin(
            proposedOrigin,
            panelSize: panel.frame.size,
            visibleFrame: (screen(containing: CGRect(origin: proposedOrigin, size: panel.frame.size)) ?? target.screen).visibleFrame,
        ) else {
            return false
        }

        isCorrectingGeometry = true
        panel.setFrameOrigin(origin)
        lastPanelFrame = panel.frame
        isCorrectingGeometry = false
        return true
    }

    private func placeAtSavedOrInitialScreenPosition(_ panel: NSPanel) -> Bool {
        let preference = loadPositionPreference()
        let fallbackOrigin = preference?.fallbackOrigin
        let targetScreen = fallbackOrigin.flatMap { screen(containing: CGRect(origin: $0, size: panel.frame.size)) }
            ?? NSScreen.main
            ?? NSScreen.screens.first
        guard let targetScreen else { return false }

        let proposedOrigin: CGPoint
        if let fallbackOrigin {
            proposedOrigin = fallbackOrigin
        } else if let initialOrigin = PlanLoopHUDGeometryPolicy.initialOrigin(
            panelSize: panel.frame.size,
            visibleFrame: targetScreen.visibleFrame,
        ) {
            proposedOrigin = initialOrigin
        } else {
            return false
        }

        guard let origin = PlanLoopHUDGeometryPolicy.clampedOrigin(
            proposedOrigin,
            panelSize: panel.frame.size,
            visibleFrame: targetScreen.visibleFrame,
        ) else {
            return false
        }
        panel.setFrameOrigin(origin)
        lastPanelFrame = panel.frame
        return true
    }

    private func screen(containing frame: CGRect) -> NSScreen? {
        let center = CGPoint(x: frame.midX, y: frame.midY)
        let centered = NSScreen.screens.filter { $0.frame.contains(center) }
        if centered.count == 1 { return centered[0] }
        guard centered.isEmpty else { return nil }

        let scored = NSScreen.screens.map { screen in
            (screen, max(0, screen.frame.intersection(frame).width) * max(0, screen.frame.intersection(frame).height))
        }.sorted { $0.1 > $1.1 }
        guard let best = scored.first,
              best.1 > 0,
              scored.dropFirst().allSatisfy({ $0.1 < best.1 }) else {
            return nil
        }
        return best.0
    }

    private func resizedOrigin(previousFrame: CGRect, newSize: CGSize) -> CGPoint? {
        if let target = currentCodexWindow,
           let anchor = resolvedAnchor(for: target, panelFrame: previousFrame) {
            let proposed = PlanLoopHUDGeometryPolicy.resizedOrigin(
                origin: previousFrame.origin,
                targetFrame: target.frame,
                oldPanelSize: previousFrame.size,
                newPanelSize: newSize,
                placement: anchor.placement,
            )
            return PlanLoopHUDGeometryPolicy.clampedOrigin(
                proposed,
                panelSize: newSize,
                visibleFrame: (screen(containing: CGRect(origin: proposed, size: newSize)) ?? target.screen).visibleFrame,
            )
        }
        return PlanLoopHUDGeometryPolicy.resizedOrigin(previousFrame: previousFrame, newSize: newSize)
    }

    private func updateFollowTimer() {
        guard trackingEnabled, currentFocus == .codex, !userSuppressedCurrentFocus else {
            followTimer?.invalidate()
            followTimer = nil
            return
        }
        guard followTimer == nil else { return }
        followTimer = Timer.scheduledTimer(withTimeInterval: Self.windowFollowInterval, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.followFocusedCodexWindow()
            }
        }
    }

    private func followFocusedCodexWindow() {
        guard trackingEnabled else {
            updateFollowTimer()
            return
        }

        guard let application = currentFrontmostApplication,
              PlanLoopHUDVisibilityPolicy.focus(bundleIdentifier: application.bundleIdentifier) == .codex else {
            // The activation notification can be delayed or unavailable while a
            // Space changes. Reconcile from the current OS state so the timer is
            // stopped and the existing focus-loss grace period still applies.
            reconcileCurrentFocus()
            return
        }

        guard !application.isTerminated else {
            currentCodexWindow = nil
            reconcileCurrentFocus()
            return
        }

        currentCodexWindow = PlanLoopFocusedWindowReader.focusedWindow(for: application)
        guard let currentCodexWindow else {
            refreshTrackingSummary()
            return
        }

        if let panel, panel.isVisible, !isUserDraggingHUD {
            let anchor = resolvedAnchor(for: currentCodexWindow, panelFrame: panel.frame) ?? Self.defaultAnchor
            _ = position(panel, relativeTo: currentCodexWindow, anchor: anchor)
        } else if !manualShowRequested, !userSuppressedCurrentFocus {
            presentPanel()
        }
        refreshTrackingSummary()
    }

    private func hidePanel() {
        panel?.orderOut(nil)
        isHUDVisible = false
        refreshTrackingSummary()
    }

    private func refreshTrackingSummary() {
        guard trackingEnabled else {
            trackingSummary = "Codex 追蹤已停用"
            return
        }

        if manualShowRequested, isHUDVisible {
            trackingSummary = "手動顯示中"
            return
        }

        switch currentFocus {
        case .codex:
            if currentCodexWindow == nil {
                trackingSummary = isHUDVisible
                    ? "Codex 正在使用 · 視窗位置未取得，保留 HUD 位置"
                    : "Codex 視窗位置未取得 · HUD 待命"
            } else {
                trackingSummary = isHUDVisible ? "Codex 正在使用 · HUD 跟隨中" : "Codex 已啟用 · HUD 隱藏"
            }
        case .otherApplication:
            trackingSummary = isHUDVisible ? "焦點切換中 · HUD 將暫時保留" : "等待 Codex 原生 App"
        case .unknown:
            trackingSummary = "無法判定目前 App · 自動追蹤待命"
        }
    }
}

struct PlanLoopFloatingHUDView: View {
    @Environment(\.colorScheme) private var colorScheme
    @ObservedObject var controller: PlanLoopFloatingHUDController
    @ObservedObject var usageProjection: CodexUsageProjectionProvider
    @State private var activeAction: CodexUsageHUDAction?
    @State private var actionMessage: String?
    @State private var hudDragStartOrigin: CGPoint?

    private var usage: PlanLoopHUDUsageProjection {
        PlanLoopHUDUsageProjection.project(usageProjection.snapshot)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 5) {
                header
                executionSection
                localSummary
                accountSummary
                quotaSummary
                actionGrid
            }
            .padding(8)
            .frame(width: 480 * controller.hudScaleFactor, alignment: .leading)
        }
        .background(colorScheme == .light ? Color.white : Color(nsColor: .windowBackgroundColor))
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(Color.green.opacity(0.58), lineWidth: 1.2)
                .allowsHitTesting(false)
        }
        .onChange(of: usageProjection.snapshot) { _, _ in
            controller.contentDidChange()
        }
        .contextMenu {
            Button(controller.isHUDVisible ? "隱藏 HUD" : "顯示 HUD", systemImage: "rectangle.on.rectangle") {
                controller.toggleVisibility()
            }
            Toggle(
                "跟隨 Codex 視窗",
                isOn: Binding(
                    get: { controller.trackingEnabled },
                    set: { controller.setTrackingEnabled($0) },
                ),
            )
            Divider()
            Button("重設 HUD 位置", systemImage: "arrow.counterclockwise") {
                controller.resetHUDPosition()
            }
            Menu("HUD 尺寸") {
                Button("縮小") { controller.adjustHUDScale(by: -0.1) }
                Button("放大") { controller.adjustHUDScale(by: 0.1) }
                Button("恢復預設尺寸") { controller.resetHUDScale() }
            }
        }
    }

    private var executionSection: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 6) {
                Label("Chat 執行追蹤（\(usage.sessions.count)）", systemImage: "bubble.left.and.bubble.right.fill")
                    .font(.system(size: 13, weight: .semibold, design: .rounded))
                    .lineLimit(1)
                Spacer(minLength: 4)
                sourceBadge
            }

            if usage.sessions.isEmpty {
                Text(emptySessionMessage)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.vertical, 4)
            } else {
                VStack(spacing: 5) {
                    ForEach(usage.sessions) { session in
                        sessionCard(session)
                    }
                }
            }
        }
        .padding(.vertical, 1)
        .accessibilityIdentifier("hud.execution")
    }

    private var sourceBadge: some View {
        HStack(spacing: 5) {
            Circle()
                .fill(sourceTint)
                .frame(width: 6, height: 6)
            Text(sourceStatusTitle)
                .font(.caption2.weight(.medium))
                .lineLimit(1)
        }
        .foregroundStyle(.secondary)
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(.thinMaterial, in: Capsule())
        .accessibilityIdentifier("hud.usage.source-status")
    }

    private func sessionCard(_ session: PlanLoopHUDSessionCardProjection) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Label(evidenceText(session.workspace), systemImage: "folder.fill")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                Spacer(minLength: 4)
                Text(sessionStateText(session))
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(sessionStateTint)
                    .lineLimit(1)
                Button {
                    usageProjection.dismissTrackedSession(id: session.id)
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 9, weight: .bold))
                        .frame(width: 17, height: 17)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .foregroundStyle(.secondary)
                .accessibilityLabel("移除 \(session.title.displayText)")
            }

            Text(evidenceText(session.title))
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.primary)
                .lineLimit(2)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .help(evidenceText(session.title))

            LazyVGrid(columns: metricColumns, alignment: .leading, spacing: 4) {
                metricCell("模型", session.model)
                metricCell("已執行", session.elapsed)
                metricCell("本輪 Tokens", session.currentTurnTokens)
                metricCell("Token 速率", session.tokenRate)
                metricCell("ETA", session.eta)
                metricCell("信心", session.etaConfidence)
                metricCell("輸出速度", session.outputSpeed)
            }
        }
        .padding(5)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(nsColor: .textBackgroundColor), in: RoundedRectangle(cornerRadius: 7))
        .overlay {
            RoundedRectangle(cornerRadius: 7)
                .stroke(Color.blue.opacity(colorScheme == .light ? 0.24 : 0.34), lineWidth: 0.7)
                .allowsHitTesting(false)
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Chat 執行卡片")
    }

    private var localSummary: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 5) {
                Text("本機觀測")
                    .font(.caption.weight(.semibold))
                Spacer(minLength: 4)
                Text(lastObservationText)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 5), count: 5), alignment: .leading, spacing: 5) {
                summaryMetric("今日", usage.dailyObservedTokens)
                summaryMetric("單日峰值", usage.dailyPeakTokens)
                summaryMetric("最長 Turn", usage.longestTurn)
                summaryMetric("目前連續", usage.currentStreak)
                summaryMetric("最長連續", usage.longestStreak)
            }
        }
        .padding(.vertical, 3)
        .accessibilityIdentifier("hud.usage.local-summary")
    }

    private var accountSummary: some View {
        HStack(spacing: 7) {
            compactChip("帳號", usage.account)
            compactChip("方案", usage.plan)
            Spacer(minLength: 2)
            Text("v\(appVersion)")
                .font(.caption2.weight(.medium).monospacedDigit())
                .padding(.horizontal, 6)
                .padding(.vertical, 3)
                .background(Color.blue.opacity(0.1), in: Capsule())
        }
        .accessibilityIdentifier("hud.usage.account-summary")
    }

    private var quotaSummary: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 5) {
                Text("7 天額度")
                    .font(.caption.weight(.semibold))
                Text(evidenceText(usage.rollingQuota))
                    .font(.caption.weight(.medium))
                    .foregroundStyle(evidenceColor(usage.rollingQuota))
                Spacer(minLength: 2)
                Text("剩餘 \(evidenceText(usage.quotaRemaining))")
                    .font(.caption2)
                    .foregroundStyle(evidenceColor(usage.quotaRemaining))
            }
            HStack(spacing: 7) {
                Text("重置 \(evidenceText(usage.quotaReset))")
                Text("重置券／到期 \(evidenceText(usage.resetTickets))")
                Spacer(minLength: 0)
                Text("Token 速率保留 \(evidenceText(usage.tokenRateRetention))")
            }
            .font(.caption2)
            .foregroundStyle(.secondary)
            .lineLimit(1)
            .minimumScaleFactor(0.75)
        }
        .padding(.vertical, 3)
        .accessibilityIdentifier("hud.usage.quota-summary")
    }

    private var actionGrid: some View {
        VStack(alignment: .leading, spacing: 4) {
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 6), count: 3), spacing: 5) {
                ForEach(PlanLoopHUDActionGridPolicy.reusableActions, id: \.self) { action in
                    actionButton(action)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Label("提交並推送", systemImage: "arrow.up.right.circle")
                        .font(.caption.weight(.semibold))
                        .lineLimit(1)
                    Text("等待 PlanLoop Cloud approval")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .minimumScaleFactor(0.72)
                }
                .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
                .padding(.horizontal, 7)
                .background(Color.gray.opacity(0.1), in: RoundedRectangle(cornerRadius: 6))
                .accessibilityIdentifier("hud.action.commit-push-gated")
            }
            if let actionMessage {
                Text(actionMessage)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                    .accessibilityIdentifier("hud.action.feedback")
            }
        }
        .accessibilityIdentifier("hud.action.grid")
    }

    private func actionButton(_ action: CodexUsageHUDAction) -> some View {
        Button {
            guard let processID = controller.focusedCodexProcessID else { return }
            activeAction = action
            actionMessage = nil
            CodexUsageHUDActionRouter.perform(action, processID: processID) { succeeded in
                Task { @MainActor in
                    activeAction = nil
                    if !succeeded {
                        actionMessage = "\(action.title)未執行；請確認 Codex 焦點與輔助使用權限"
                    } else {
                        switch action {
                        case .paste:
                            actionMessage = "剪貼簿內容已貼入 Codex"
                        case .pasteAndSubmit, .continueExecution:
                            actionMessage = "已送出給 Codex"
                        case .fixUntilDone, .fullVerification:
                            actionMessage = "指令已貼入 Codex；請確認後送出"
                        }
                    }
                }
            }
        } label: {
            Label(activeAction == action ? "處理中" : action.title, systemImage: action.systemImage)
                .font(.caption.weight(.semibold))
                .lineLimit(1)
                .minimumScaleFactor(0.78)
                .frame(maxWidth: .infinity, minHeight: 36)
        }
        .buttonStyle(.borderedProminent)
        .tint(action == .pasteAndSubmit ? .blue : .green)
        .disabled(!PlanLoopHUDActionGridPolicy.isEnabled(
            codexFocused: controller.isCodexFocused,
            actionInFlight: activeAction != nil,
        ))
        .help(action == .fixUntilDone || action == .fullVerification
            ? "只貼上指令；確認內容後由你送出。"
            : "只對目前前景的 Codex App 執行。")
        .accessibilityIdentifier("hud.action.\(action.rawValue)")
    }

    private var header: some View {
        HStack(spacing: 7) {
            Image(systemName: "waveform.path")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
            Text(controller.trackingSummary)
                .font(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .truncationMode(.tail)
                .accessibilityIdentifier("hud.tracking-summary")

            Spacer(minLength: 0)

            Button(action: controller.hideHUD) {
                Image(systemName: "xmark")
            }
            .buttonStyle(.plain)
            .accessibilityLabel("隱藏 Floating HUD")
            .accessibilityIdentifier("hud.hide")
        }
        .contentShape(Rectangle())
        .simultaneousGesture(
            DragGesture(minimumDistance: 4)
                .onChanged { value in
                    if hudDragStartOrigin == nil {
                        hudDragStartOrigin = controller.beginHUDDrag()
                    }
                    guard let hudDragStartOrigin else { return }
                    controller.updateHUDDrag(startOrigin: hudDragStartOrigin, translation: value.translation)
                }
                .onEnded { _ in
                    guard hudDragStartOrigin != nil else { return }
                    controller.endHUDDrag()
                    hudDragStartOrigin = nil
                },
        )
        .help("拖曳標題區移動 HUD；右鍵開啟位置與尺寸選單")
    }

    private var metricColumns: [GridItem] {
        [GridItem(.flexible(), alignment: .leading), GridItem(.flexible(), alignment: .leading)]
    }

    private var appVersion: String {
        Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "Not proven"
    }

    private var sourceStatusTitle: String {
        switch usage.sourceAvailability {
        case .checking: "讀取中"
        case .available: "來源可用"
        case .unavailable: "來源離線"
        @unknown default: "讀取中"
        }
    }

    private var sourceTint: Color {
        switch usage.sourceAvailability {
        case .checking: .secondary
        case .available: .green
        case .unavailable: .orange
        @unknown default: .secondary
        }
    }

    private var sessionStateTint: Color {
        usage.sourceAvailability == .available ? .green : .secondary
    }

    private var emptySessionMessage: String {
        switch usage.sourceAvailability {
        case .checking: "正在讀取執行工作階段"
        case .available: "目前沒有執行中的 Chat"
        case .unavailable: "來源離線，暫無可顯示的 Chat"
        @unknown default: "正在讀取執行工作階段"
        }
    }

    private var lastObservationText: String {
        guard let lastObservedAt = usage.lastObservedAt else { return "尚無觀測" }
        let time = lastObservedAt.formatted(date: .omitted, time: .shortened)
        return usage.sourceAvailability == .unavailable
            ? "最後觀測 \(time)"
            : "更新於 \(time)"
    }

    private func sessionStateText(_ session: PlanLoopHUDSessionCardProjection) -> String {
        let state = evidenceText(session.state)
        return usage.sourceAvailability == .available ? state : "最近觀測 · \(state)"
    }

    private func metricCell(_ title: String, _ evidence: PlanLoopHUDEvidence<String>) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
                .font(.caption2)
                .foregroundStyle(.secondary)
            Text(evidenceText(evidence))
                .font(.caption.weight(.medium))
                .foregroundStyle(evidenceColor(evidence))
                .lineLimit(1)
                .minimumScaleFactor(0.72)
                .monospacedDigit()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    private func summaryMetric(_ title: String, _ evidence: PlanLoopHUDEvidence<String>) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(title).font(.system(size: 9, weight: .medium)).foregroundStyle(.secondary).lineLimit(1)
            Text(evidenceText(evidence))
                .font(.system(size: 10, weight: .semibold, design: .rounded).monospacedDigit())
                .foregroundStyle(evidenceColor(evidence))
                .lineLimit(1)
                .minimumScaleFactor(0.65)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    private func compactChip(_ title: String, _ evidence: PlanLoopHUDEvidence<String>) -> some View {
        HStack(spacing: 3) {
            Text(title).foregroundStyle(.secondary)
            Text(evidenceText(evidence)).foregroundStyle(evidenceColor(evidence))
        }
        .font(.caption2.weight(.medium))
        .padding(.horizontal, 6)
        .padding(.vertical, 3)
        .background(Color.gray.opacity(0.09), in: Capsule())
        .accessibilityElement(children: .combine)
    }

    private func evidenceText(_ evidence: PlanLoopHUDEvidence<String>) -> String {
        switch evidence {
        case .available(let value, _): value
        case .sourceUnavailable: "來源離線"
        case .notProven: "尚未證明"
        }
    }

    private func evidenceColor(_ evidence: PlanLoopHUDEvidence<String>) -> Color {
        if case .available = evidence { return .primary }
        return .secondary
    }

}
