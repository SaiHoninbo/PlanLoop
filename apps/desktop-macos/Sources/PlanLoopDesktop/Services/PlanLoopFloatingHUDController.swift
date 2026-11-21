import AppKit
import ApplicationServices
import CodexUsageStatusCore
import Combine
import Foundation
import SwiftUI

@MainActor
final class PlanLoopFloatingHUDController: NSObject, ObservableObject, NSWindowDelegate {
    private static let trackingPreferenceKey = "planloop.desktop.hud.tracking-enabled"
    private static let placementPreferenceKey = "planloop.desktop.hud.placement"
    private static let focusLossGrace: TimeInterval = 1.5

    @Published private(set) var trackingEnabled: Bool
    @Published private(set) var placement: DesktopHUDPosition
    @Published private(set) var isHUDVisible = false
    @Published private(set) var isCodexFocused = false
    @Published private(set) var isFollowingCodexWindow = false
    @Published private(set) var trackingSummary = "等待 Codex 原生 App"
    @Published private(set) var composerActionStatus: String?
    @Published private(set) var composerActionInProgress = false

    private let store: DesktopStore
    private let usageProjection: CodexUsageProjectionProvider
    private let quotaSource: DesktopCodexQuotaBridgeClient
    private let allowsComposerActions: Bool
    private let defaults: any DesktopPreferenceStorage
    private var workspaceObserver: NSObjectProtocol?
    private var geometryTimer: Timer?
    private var currentFocus: PlanLoopHUDFocus = .unknown
    private var userSuppressedCurrentFocus = false
    private var manualShowRequested = false
    private var focusLossGeneration: UInt64 = 0
    private var lastPanelFrame: CGRect?
    private var lastCodexWindowFrame: CGRect?
    private var isCorrectingGeometry = false
    private var requestedAppearance: NSAppearance?
    private var panel: NSPanel?

    init(
        store: DesktopStore,
        usageProjection: CodexUsageProjectionProvider,
        quotaSource: DesktopCodexQuotaBridgeClient,
        allowsComposerActions: Bool = true,
        defaults: any DesktopPreferenceStorage = UserDefaults.standard
    ) {
        self.store = store
        self.usageProjection = usageProjection
        self.quotaSource = quotaSource
        self.allowsComposerActions = allowsComposerActions
        self.defaults = defaults
        trackingEnabled = defaults.object(forKey: Self.trackingPreferenceKey) as? Bool ?? true
        placement = (defaults.object(forKey: Self.placementPreferenceKey) as? String)
            .flatMap(DesktopHUDPosition.init(rawValue:)) ?? .bottomRight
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
        let timer = Timer(timeInterval: 1, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.refreshFocusedWindowPosition()
            }
        }
        RunLoop.main.add(timer, forMode: .common)
        geometryTimer = timer
        reconcileCurrentFocus()
    }

    func stop() {
        if let workspaceObserver {
            NSWorkspace.shared.notificationCenter.removeObserver(workspaceObserver)
            self.workspaceObserver = nil
        }
        geometryTimer?.invalidate()
        geometryTimer = nil
        focusLossGeneration &+= 1
        panel?.orderOut(nil)
        isHUDVisible = false
        isFollowingCodexWindow = false
        lastCodexWindowFrame = nil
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
        guard placement != position else { return }
        placement = position
        defaults.set(position.rawValue, forKey: Self.placementPreferenceKey)
        lastCodexWindowFrame = nil
        refreshFocusedWindowPosition(force: true)
    }

    /// A nil appearance follows macOS. The caller owns the persisted
    /// preference; changing it repaints an existing panel without recreating
    /// or disturbing its session state.
    func setAppearance(_ appearance: NSAppearance?) {
        requestedAppearance = appearance
        panel?.appearance = appearance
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

    var showsComposerActions: Bool { allowsComposerActions && isCodexFocused }

    var canUseComposerActions: Bool {
        showsComposerActions && !composerActionInProgress && AXIsProcessTrusted()
    }

    func useComposerAction(_ action: CodexUsageHUDAction) {
        guard canUseComposerActions, let application = NSWorkspace.shared.frontmostApplication,
              application.bundleIdentifier == PlanLoopHUDVisibilityPolicy.nativeCodexBundleIdentifier,
              !application.isTerminated else { return }
        composerActionInProgress = true
        composerActionStatus = nil
        CodexUsageHUDActionRouter.perform(action, processID: application.processIdentifier) { [weak self] succeeded in
            guard let self else { return }
            self.composerActionInProgress = false
            guard succeeded else {
                self.composerActionStatus = "無法對目前的 Codex 輸入框執行「\(action.title)」"
                return
            }
            switch action {
            case .pasteAndSubmit, .continueExecution:
                self.composerActionStatus = "已送出「\(action.title)」至 Codex。"
            case .paste, .fixUntilDone, .fullVerification:
                self.composerActionStatus = "已貼到 Codex 輸入框，可先檢查再送出。"
            }
        }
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
            width: min(max(fittedSize.width, 360), min(680, maximumWidth)),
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
        if let origin = PlanLoopHUDGeometryPolicy.resizedOrigin(
            previousFrame: previousFrame,
            newSize: panel.frame.size,
            placement: placement,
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
              let origin = PlanLoopHUDGeometryPolicy.resizedOrigin(
                previousFrame: previousFrame,
                newSize: currentFrame.size,
                placement: placement,
              ),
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
        refreshTrackingSummary()
    }

    private func makePanel() -> NSPanel {
        let panel = NSPanel(
            contentRect: NSRect(x: 0, y: 0, width: 430, height: 480),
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
        panel.isReleasedWhenClosed = false
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.appearance = requestedAppearance
        panel.minSize = NSSize(width: 340, height: 360)
        panel.delegate = self
        panel.contentView = NSHostingView(
            rootView: PlanLoopFloatingHUDView(
                controller: self,
                usageProjection: usageProjection,
                quotaSource: quotaSource,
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
        currentFocus = PlanLoopHUDVisibilityPolicy.focus(
            bundleIdentifier: NSWorkspace.shared.frontmostApplication?.bundleIdentifier,
        )
        isCodexFocused = currentFocus == .codex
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
        if let panel, panel.frame.width > 0, panel.frame.height > 0 {
            return .positioned
        }
        return NSScreen.screens.contains { !$0.visibleFrame.isEmpty } ? .positioned : .unavailable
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
        guard positionPanel(panel, force: !panel.isVisible) else {
            trackingSummary = "螢幕空間不足，HUD 保持隱藏"
            return
        }

        panel.orderFrontRegardless()
        lastPanelFrame = panel.frame
        isHUDVisible = panel.isVisible
        refreshTrackingSummary()
    }

    private func hidePanel() {
        panel?.orderOut(nil)
        isHUDVisible = false
        isFollowingCodexWindow = false
        lastCodexWindowFrame = nil
        refreshTrackingSummary()
    }

    /// Reposition when the focused Codex window moves or changes. Use the
    /// Accessibility API only when permission is already granted; otherwise
    /// use anonymous, on-screen window geometry. No input is sent to Codex.
    private func refreshFocusedWindowPosition(force: Bool = false) {
        guard let panel, panel.isVisible else { return }
        _ = positionPanel(panel, force: force)
        refreshTrackingSummary()
    }

    @discardableResult
    private func positionPanel(_ panel: NSPanel, force: Bool) -> Bool {
        let focusedFrame = currentFocus == .codex ? focusedCodexWindowFrame() : nil
        guard let screen = screenForWindow(focusedFrame) else { return false }
        let visibleFrame = screen.visibleFrame
        if !force, focusedFrame == lastCodexWindowFrame, visibleFrame.contains(panel.frame) {
            return true
        }
        guard let origin = PlanLoopHUDGeometryPolicy.initialOrigin(
            panelSize: panel.frame.size,
            visibleFrame: visibleFrame,
            placement: placement,
            codexWindowFrame: focusedFrame,
        ) else { return false }

        let visibleCodexFrame = focusedFrame?.intersection(visibleFrame)
        isFollowingCodexWindow = visibleCodexFrame.map {
            !$0.isNull && $0.width >= panel.frame.width + 36 && $0.height >= panel.frame.height + 36
        } ?? false
        isCorrectingGeometry = true
        panel.setFrameOrigin(origin)
        isCorrectingGeometry = false
        lastPanelFrame = panel.frame
        lastCodexWindowFrame = focusedFrame
        return true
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
            if isHUDVisible {
                trackingSummary = isFollowingCodexWindow
                    ? "跟隨 Codex 視窗" : "Codex 視窗定位不可用 · 依螢幕定位"
            } else {
                trackingSummary = "Codex 已啟用 · HUD 隱藏"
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
    @ObservedObject var quotaSource: DesktopCodexQuotaBridgeClient

    private var usage: PlanLoopHUDUsageProjection {
        PlanLoopHUDUsageProjection.project(usageProjection.snapshot)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                header
                accountSummary
                quotaSummary
                composerActions
                Divider().overlay(Color.white.opacity(colorScheme == .dark ? 0.14 : 0.10))
                executionSection
                localSummary
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .background(panelSurface)
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(panelBorder, lineWidth: 1.0)
                .allowsHitTesting(false)
        }
        .contextMenu {
            Button {
                controller.hideHUD()
            } label: {
                Label("隱藏 Floating HUD", systemImage: "eye.slash")
            }
        }
        .accessibilityIdentifier("hud.window")
        .onChange(of: usageProjection.snapshot) { _, _ in
            controller.contentDidChange()
        }
        .onChange(of: quotaSource.snapshotV2) { _, _ in controller.contentDidChange() }
    }

    private var executionSection: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 6) {
                Label("Chat 執行追蹤 · 本機", systemImage: "bubble.left.and.bubble.right.fill")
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
                Text("前景視窗與個別 Chat 的對應尚未確認。")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(.vertical, 1)
        .accessibilityIdentifier("hud.execution")
    }

    // Match the CodexUsageStatus HUD's graphite surface and purple accent,
    // while retaining a legible counterpart when macOS is in light mode.
    private var panelSurface: Color {
        colorScheme == .dark
            ? Color(red: 0.067, green: 0.075, blue: 0.090).opacity(0.96)
            : Color.white.opacity(0.96)
    }

    private var panelBorder: Color {
        colorScheme == .dark
            ? Color(red: 0.68, green: 0.38, blue: 1.0).opacity(0.62)
            : Color(red: 0.35, green: 0.65, blue: 0.95).opacity(0.58)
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
                    .foregroundStyle(sessionStateTint(session))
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
                metricCell("本機 Token 速率", session.tokenRate)
                metricCell("預估完成時間", session.eta)
                metricCell("估算信心", session.etaConfidence)
                metricCell("模型輸出速度", session.outputSpeed)
            }
        }
        .padding(8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            colorScheme == .dark ? Color.white.opacity(0.075) : Color(red: 0.92, green: 0.96, blue: 1),
            in: RoundedRectangle(cornerRadius: 8),
        )
        .overlay {
            RoundedRectangle(cornerRadius: 8)
                .stroke(panelBorder.opacity(0.8), lineWidth: 0.7)
                .allowsHitTesting(false)
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Chat 執行卡片")
        .contextMenu {
            if case let .available(title, _) = session.title {
                Button {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(title, forType: .string)
                } label: {
                    Label("複製 Chat 名稱", systemImage: "doc.on.doc")
                }
            }
            Button(role: .destructive) {
                usageProjection.dismissTrackedSession(id: session.id)
            } label: {
                Label("隱藏這個 Chat 卡片", systemImage: "xmark.circle")
            }
            Button {
                controller.hideHUD()
            } label: {
                Label("隱藏 Floating HUD", systemImage: "eye.slash")
            }
        }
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
            compactChip("帳號未核對", usage.account)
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
        let now = Date()
        let snapshot = quotaSource.snapshotV2
        let credits = DesktopQuotaV2Presentation.credits(snapshot, now: now)
        return VStack(alignment: .leading, spacing: 6) {
            Text("Codex 帳號額度 · CodexUsageStatus")
                .font(.caption.weight(.semibold))
            HStack(alignment: .top, spacing: 8) {
                quotaWindow("5 小時", DesktopQuotaV2Presentation.window(snapshot?.fiveHour, in: snapshot, now: now))
                quotaWindow("7 天", DesktopQuotaV2Presentation.window(snapshot?.sevenDay, in: snapshot, now: now))
            }
            HStack(spacing: 7) {
                Text(credits.map { "重置券 \($0.count) 張" } ?? "重置券尚未取得")
                if let expiry = credits?.earliestExpiry {
                    Text("最早到期 \(expiry.formatted(date: .abbreviated, time: .shortened))")
                }
                Spacer(minLength: 0)
            }
            .font(.caption2)
            .foregroundStyle(.secondary)
        }
        .padding(.vertical, 3)
        .accessibilityIdentifier("hud.usage.quota-summary")
    }

    private func quotaWindow(_ title: String, _ window: DesktopCodexQuotaV2.Window?) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(title).font(.caption.weight(.semibold))
            if let window {
                Text("剩餘 \(window.remainingPercent)%").font(.callout.monospacedDigit())
                Text("重置 \(window.resetsAt.formatted(date: .abbreviated, time: .shortened))")
                    .font(.caption2).foregroundStyle(.secondary)
                Text("更新 \(window.observedAt.formatted(date: .omitted, time: .shortened))")
                    .font(.caption2).foregroundStyle(.secondary)
            } else {
                Text("尚無有效額度").font(.caption).foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(7)
        .background(DesktopPalette.cardHighlight.opacity(0.65), in: RoundedRectangle(cornerRadius: 8))
        .accessibilityElement(children: .combine)
    }

    private var composerActions: some View {
        VStack(alignment: .leading, spacing: 5) {
            if controller.showsComposerActions {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 105), spacing: 6)], spacing: 6) {
                    ForEach(CodexUsageHUDAction.allCases, id: \.self) { action in
                        Button {
                            controller.useComposerAction(action)
                        } label: {
                            Label(action.title, systemImage: action.systemImage)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .disabled(!controller.canUseComposerActions)
                        .accessibilityIdentifier("hud.action.\(action.rawValue)")
                    }
                }
                .controlSize(.small)
                if !controller.composerActionInProgress && !controller.canUseComposerActions {
                    Text("macOS 輔助使用授權後可操作 Codex 輸入框。").font(.caption2).foregroundStyle(.secondary)
                }
            }
            if let status = controller.composerActionStatus {
                Text(status).font(.caption2).foregroundStyle(.secondary)
            }
        }
        .accessibilityIdentifier("hud.composer-actions")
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

    private func sessionStateTint(_ session: PlanLoopHUDSessionCardProjection) -> Color {
        guard usage.sourceAvailability == .available,
              case let .available(value, _) = session.state else { return .secondary }
        let state = value.lowercased()
        if state.contains("fail") || state.contains("error") || state.contains("失敗") { return .red }
        if state.contains("interrupt") || state.contains("cancel") || state.contains("中斷") { return .orange }
        if state.contains("running") || state.contains("執行") { return .blue }
        if state.contains("complete") || state.contains("完成") { return .green }
        return .secondary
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
