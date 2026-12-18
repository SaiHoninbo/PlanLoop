import AppKit
import CodexUsageStatusCore
import SwiftUI

struct PlanLoopFloatingHUDView: View {
    // Keep the context-menu anchor stable while the live projection child
    // receives frequent Chat, token-ledger, quota, and freshness updates.
    let controller: PlanLoopFloatingHUDController
    let usageProjection: CodexUsageProjectionProvider
    let quotaSource: DesktopCodexQuotaBridgeClient
    let preferences: DesktopPreferences

    var body: some View {
        PlanLoopHUDMenuAnchor(
            controller: controller,
            quotaSource: quotaSource,
            preferences: preferences,
        ) {
            PlanLoopHUDObservedContent(
                controller: controller,
                usageProjection: usageProjection,
                quotaSource: quotaSource,
                preferences: preferences,
            )
        }
    }
}

private struct PlanLoopHUDObservedContent: View {
    let controller: PlanLoopFloatingHUDController
    @ObservedObject var usageProjection: CodexUsageProjectionProvider
    @ObservedObject var quotaSource: DesktopCodexQuotaBridgeClient
    let preferences: DesktopPreferences

    var body: some View {
        PlanLoopHUDContent(
            controller: controller,
            preferences: preferences,
            snapshot: usageProjection.snapshot,
            quotaState: quotaSource.state,
        ) {
            usageProjection.dismissTrackedSession(id: $0)
        }
    }
}

private struct PlanLoopHUDMenuAnchor<Content: View>: View {
    let controller: PlanLoopFloatingHUDController
    let quotaSource: DesktopCodexQuotaBridgeClient
    let preferences: DesktopPreferences
    let content: Content

    init(
        controller: PlanLoopFloatingHUDController,
        quotaSource: DesktopCodexQuotaBridgeClient,
        preferences: DesktopPreferences,
        @ViewBuilder content: () -> Content,
    ) {
        self.controller = controller
        self.quotaSource = quotaSource
        self.preferences = preferences
        self.content = content()
    }

    var body: some View {
        ZStack { content }
            .contextMenu { hudMenu }
    }

    @ViewBuilder private var hudMenu: some View {
        let quota = PlanLoopHUDQuotaPresentation(quotaSource.state, now: Date())
        Section {
            Label(quota.account.value?.displayIdentity ?? "Codex 帳號未取得", systemImage: "person.crop.circle")
            Label(quota.account.value?.plan ?? "方案尚未取得", systemImage: "creditcard")
            Label("Quota 來源 · \(quota.account.status.title)", systemImage: "arrow.triangle.2.circlepath")
            Label("版本 \(Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "未提供")", systemImage: "number.circle")
            Button("重新整理額度", action: controller.refreshQuota)
            Button("開啟詳細面板", action: controller.openDesktopOverview)
        }
        Section {
            Button("開啟 Codex", action: controller.openCodex)
            Button("重設 HUD 位置", action: controller.resetPosition)
            Menu("HUD 尺寸") {
                ForEach(Array(PlanLoopHUDScale.allCases.enumerated()), id: \.offset) { index, scale in
                    menuChoice("\(index + 1) · \(scale.title)", selected: controller.scale == scale) {
                        controller.setScale(scale)
                    }
                }
            }
            Menu("HUD 色系") {
                menuChoice("跟隨 Desktop", selected: controller.followsDesktopTheme) {
                    controller.followDesktopTheme()
                }
                ForEach(PlanLoopHUDTheme.allCases) { theme in
                    menuChoice(theme.title, selected: controller.theme == theme) {
                        controller.setTheme(theme)
                    }
                }
            }
            Menu("自動換色") {
                Button {
                    controller.setThemeRotation(false)
                } label: {
                    Label(
                        "關閉自動換色",
                        systemImage: controller.themeRotationEnabled ? "circle" : "checkmark",
                    )
                }
                Divider()
                ForEach(PlanLoopHUDThemeRotationInterval.allCases) { interval in
                    menuChoice(
                        interval.title,
                        selected: controller.themeRotationEnabled && controller.themeRotationInterval == interval,
                    ) {
                        controller.setThemeRotation(true, interval: interval)
                    }
                }
            }
            Menu("視窗位置") {
                ForEach(DesktopHUDPosition.allCases, id: \.self) { position in
                    menuChoice(position.title, selected: position == controller.placement) {
                        controller.setPlacement(position)
                    }
                }
            }
        }
        Section {
            ForEach(PlanLoopHUDComposerAction.allCases, id: \.self) { action in
                Button(action.title) { controller.useComposerAction(action) }
                    .disabled(controller.composerAvailability != .ready)
                    .help(action.help)
            }
            if controller.composerAvailability == .needsAccessibility {
                Button("輔助使用設定", action: controller.openAccessibilitySettings)
            }
        }
        Section {
            Button("管理帳號與登入") { controller.openAccountManagement() }
            Text("額度來源目前提供單一登入帳號")
                .foregroundStyle(.secondary)
            Menu("通知與同步") {
                Button(preferences.notificationsEnabled ? "停用完成通知" : "啟用完成通知") {
                    controller.toggleNotifications()
                }
                .disabled(
                    preferences.isUpdatingNotifications
                        || preferences.notificationAuthorization == .unavailable
                )
                if let error = preferences.notificationError {
                    Text(error).foregroundStyle(.secondary)
                } else {
                    Text("Quota 每 3 秒由既有 V2 bridge 更新").foregroundStyle(.secondary)
                    Text("帳號與 Token 同步沿用 Desktop 設定").foregroundStyle(.secondary)
                }
                Button("通知與 Desktop 設定") { controller.openDesktopSettings() }
            }
            Menu("更新") {
                Text("更新由 PlanLoop Desktop 安裝流程管理").foregroundStyle(.secondary)
                Button("開啟 Desktop 詳細面板", action: controller.openDesktopOverview)
            }
        }
        Section {
            Button(role: .destructive) { NSApp.terminate(nil) } label: {
                Label("結束 PlanLoop Desktop", systemImage: "power")
            }
        }
        Divider()
        Button("隱藏 HUD", action: controller.hideHUD)
    }

    private func menuChoice(_ title: String, selected: Bool, action: @escaping () -> Void) -> some View {
        Button {
            controller.recordHUDMenuChoice(title)
            action()
        } label: {
            if selected { Label(title, systemImage: "checkmark") } else { Text(title) }
        }
    }

}

enum PlanLoopHUDMotionPolicy {
    static func shouldReduceMotion(systemPreference: Bool, appPreference: Bool) -> Bool {
        systemPreference || appPreference
    }
}

struct PlanLoopHUDContent: View {
    @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
    @ObservedObject var controller: PlanLoopFloatingHUDController
    @ObservedObject var preferences: DesktopPreferences
    let snapshot: CodexUsageProjectionSnapshot
    let quotaState: DesktopCodexQuotaBridgeClient.State
    let dismissChat: (String) -> Void

    @State private var isExpanded = false

    private var reduceMotion: Bool {
        PlanLoopHUDMotionPolicy.shouldReduceMotion(
            systemPreference: systemReduceMotion,
            appPreference: preferences.reduceMotion,
        )
    }
    private var theme: PlanLoopHUDTheme { controller.theme }
    private var palette: PlanLoopHUDPalette { theme.palette }
    private var purple: Color { palette.border }
    private var hourly: Color { palette.fiveHour }
    private var weekly: Color { palette.sevenDay }
    private var tokenTint: Color { palette.token }
    private var tileColor: Color { palette.surface }
    private var factor: CGFloat { controller.layout.factor }
    private var corner: CGFloat { 15 * factor }

    @State private var lastDailyTokenObservation: PlanLoopHUDDailyTokenObservation?
    @State private var dailyTokenFeedback: PlanLoopHUDDailyTokenFeedback?
    @State private var dailyTokenFeedbackGeneration: UInt64 = 0
    @State private var hoveredComposerAction: PlanLoopHUDComposerAction?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 6 * factor) {
                header
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    let usage = PlanLoopHUDUsageProjection.project(snapshot, now: context.date)
                    let quota = PlanLoopHUDQuotaPresentation(quotaState, now: context.date)
                    chatSection(usage, now: context.date)
                    tokenSummary(usage)
                    quotaSection(quota, now: context.date)
                }
                composerSection
            }
            .padding(10 * factor)
            .frame(width: controller.layout.width, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
            .onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { height in
                Task { @MainActor in controller.contentDidChange(height: height) }
            }
        }
        .defaultScrollAnchor(.top)
        .background {
            RoundedRectangle(cornerRadius: corner, style: .continuous)
                .fill(.regularMaterial)
                .overlay {
                    RoundedRectangle(cornerRadius: corner, style: .continuous)
                        .fill(palette.panelSurface)
                }
                .overlay {
                    RoundedRectangle(cornerRadius: corner, style: .continuous)
                        .fill(palette.panelTint)
                }
        }
        .clipShape(.rect(cornerRadius: corner))
        .overlay { panelOutline }
        .accessibilityIdentifier("hud.window")
        .onAppear {
            lastDailyTokenObservation = currentDailyTokenObservation
        }
        .onChange(of: currentDailyTokenObservation) { oldValue, newValue in
            let previous = lastDailyTokenObservation ?? oldValue
            lastDailyTokenObservation = newValue
            guard let next = PlanLoopHUDTokenOdometerPolicy.feedback(
                from: previous,
                to: newValue,
                generation: dailyTokenFeedbackGeneration &+ 1
            ) else {
                dailyTokenFeedback = nil
                return
            }
            dailyTokenFeedbackGeneration = next.generation
            dailyTokenFeedback = next
        }
    }

    private var panelOutline: some View {
        let hasRunningChat = snapshot.availability == .available && snapshot.trackedSessions.contains {
            $0.completedAt == nil
        }
        return TimelineView(.animation(minimumInterval: 1.0 / 24, paused: reduceMotion || !hasRunningChat)) { time in
            let phase = (1 + cos(time.date.timeIntervalSinceReferenceDate * 2)) / 2
            let opacity = reduceMotion || !hasRunningChat ? 0.74 : 0.60 + phase * 0.28
            RoundedRectangle(cornerRadius: corner)
                .strokeBorder(palette.panelBorder.opacity(opacity), lineWidth: max(1, 1.35 * factor))
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private var header: some View {
        HStack(spacing: 6 * factor) {
            Image(systemName: "waveform.path")
                .foregroundStyle(purple)
            Text("PlanLoop HUD")
                .font(font(12, .semibold))
                .fixedSize()
            Spacer(minLength: 0)
            Text(controller.trackingSummary)
                .font(font(9, .medium))
                .foregroundStyle(palette.secondaryText)
                .lineLimit(1)
                .help(controller.trackingSummary)
                .accessibilityIdentifier("hud.tracking-summary")
            Button(action: controller.hideHUD) {
                Image(systemName: "xmark")
                    .frame(width: 20 * factor, height: 19 * factor)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("隱藏 HUD")
            .accessibilityIdentifier("hud.hide")
        }
        .font(font(10, .semibold))
        .contentShape(Rectangle())
        .gesture(
            DragGesture(minimumDistance: 4)
                .onChanged { _ in controller.dragPanel() }
                .onEnded { _ in controller.finishDraggingPanel() }
        )
    }

    private func chatSection(_ usage: PlanLoopHUDUsageProjection, now: Date) -> some View {
        VStack(alignment: .leading, spacing: 5 * factor) {
            HStack(spacing: 5 * factor) {
                Label("Chat 追蹤", systemImage: "bubble.left.and.bubble.right")
                    .font(font(11, .semibold))
                Spacer(minLength: 4)
                Text(localSource(usage))
                    .font(font(9, .medium))
                    .foregroundStyle(usage.sourceAvailability == .unavailable ? hourly : .secondary)
                    .accessibilityIdentifier("hud.usage.source-status")
            }
            if usage.sessions.isEmpty {
                Text(usage.sourceAvailability == .available ? "目前沒有執行中的 Chat" : localSource(usage))
                    .font(font(10))
                    .foregroundStyle(palette.secondaryText)
            } else {
                if isExpanded, usage.sessions.count > 2 {
                    ScrollView {
                        LazyVStack(spacing: 5 * factor) {
                            ForEach(usage.sessions) { session in chatCard(session, usage: usage, now: now) }
                        }
                    }
                    .frame(height: min(215 * factor, controller.layout.maximumHeight * 0.5))
                    .accessibilityIdentifier("hud.chat.scroll")
                } else {
                    ForEach(usage.sessions.prefix(isExpanded ? usage.sessions.count : 1)) { session in
                        chatCard(session, usage: usage, now: now)
                    }
                }
                if usage.sessions.count > 1 {
                    Button {
                        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.18)) { isExpanded.toggle() }
                    } label: {
                        Label(
                            isExpanded ? "收合 Chat" : "展開其餘 \(usage.sessions.count - 1) 個 Chat",
                            systemImage: isExpanded ? "chevron.up" : "chevron.down"
                        )
                        .font(font(10, .semibold))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 5 * factor)
                        .background(tileColor, in: .rect(cornerRadius: 6 * factor))
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("hud.chat.expand")
                }
            }
        }
        .accessibilityIdentifier("hud.execution")
    }

    private func chatCard(
        _ session: PlanLoopHUDSessionCardProjection, usage: PlanLoopHUDUsageProjection, now: Date
    ) -> some View {
        let title = text(session.title, fallback: "Chat")
        let tint = stateTint(session, source: usage.sourceAvailability)
        let diagnostics = PlanLoopHUDSessionDiagnosticsPresentation.resolve(
            session: session,
            source: usage.sourceAvailability,
            retention: usage.tokenRateRetentionSeconds,
            now: now,
        )
        return VStack(alignment: .leading, spacing: 4 * factor) {
            HStack(spacing: 5 * factor) {
                Label(text(session.workspace, fallback: "本機工作區"), systemImage: "folder")
                    .font(font(9, .medium))
                    .foregroundStyle(palette.secondaryText)
                    .lineLimit(1)
                Spacer(minLength: 3)
                Text(usage.sourceAvailability == .available ? text(session.state) : "最近觀測 · \(text(session.state))")
                    .font(font(9, .semibold))
                    .foregroundStyle(tint)
                    .lineLimit(1)
                Button {
                    dismissChat(session.id)
                } label: {
                    Image(systemName: "xmark.circle")
                        .font(font(12))
                        .foregroundStyle(palette.secondaryText)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("移除 \(title)")
            }
            Text(title)
                .font(font(13, .semibold))
                .lineLimit(2)
                .help(title)
            HStack(alignment: .bottom, spacing: 8 * factor) {
                VStack(alignment: .leading, spacing: 3 * factor) {
                    Text(text(session.model, fallback: "模型待觀測"))
                    Text(text(session.elapsed))
                }
                .font(font(10, .medium))
                .foregroundStyle(palette.secondaryText)
                .lineLimit(1)
                .monospacedDigit()
                Spacer(minLength: 2)
                Text("本輪 \(sessionTokenText(session)) Token")
                    .font(font(10, .semibold))
                    .monospacedDigit()
                    .lineLimit(1)
                    .minimumScaleFactor(0.62)
                    .foregroundStyle(palette.tertiaryText)
                    .help("本輪本機 Token")
            }
            HStack(alignment: .firstTextBaseline, spacing: 6 * factor) {
                Text("近窗 Token 消耗率：\(diagnostics.tokenRateText)")
                Text(diagnostics.etaText)
            }
            .font(font(9))
            .foregroundStyle(palette.tertiaryText)
            .lineLimit(1)
            .minimumScaleFactor(0.68)
            .monospacedDigit()
            Text("模型輸出速度：\(diagnostics.outputSpeedText)")
                .font(font(9))
                .foregroundStyle(palette.tertiaryText)
                .lineLimit(1)
                .minimumScaleFactor(0.68)
                .monospacedDigit()
                .accessibilityLabel("模型輸出速度")
                .accessibilityValue(diagnostics.outputSpeedText)
        }
        .padding(8 * factor)
        .background(palette.surface, in: .rect(cornerRadius: 8 * factor))
        .overlay(alignment: .leading) {
            Capsule().fill(tint).frame(width: 2 * factor).padding(.vertical, 7 * factor).allowsHitTesting(false)
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Chat 執行卡片")
        .contextMenu {
            if case .available(let title, _) = session.title {
                Button("複製 Chat 名稱") {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(title, forType: .string)
                }
            }
            Button("隱藏這個 Chat 卡片") { dismissChat(session.id) }
            Divider()
            Button("隱藏 HUD", action: controller.hideHUD)
        }
    }

    private var currentDailyTokenObservation: PlanLoopHUDDailyTokenObservation {
        PlanLoopHUDDailyTokenObservation.make(from: snapshot)
    }

    private func tokenSummary(_ usage: PlanLoopHUDUsageProjection) -> some View {
        let lifetime = controller.ledgerTotal.flatMap { total in
            total.lastObservedAt == snapshot.localTokenMetricsLastObservedAt
                ? total.totalObservedTokens.formatted()
                : nil
        }
        let dailyText = text(usage.dailyObservedTokens)
        return VStack(alignment: .leading, spacing: max(4, 6 * factor)) {
            HStack(spacing: max(5, 8 * factor)) {
                VStack(spacing: max(2, 3 * factor)) {
                    HStack(spacing: 0) {
                        Spacer(minLength: 0)
                        PlanLoopHUDTokenOdometer(
                            displayText: dailyText,
                            feedback: dailyTokenFeedback,
                            scaleFactor: factor,
                            palette: palette,
                            reduceMotion: reduceMotion,
                        )
                        Spacer(minLength: 0)
                    }
                    .frame(maxWidth: .infinity)
                }
                .frame(maxWidth: .infinity)

                Rectangle()
                    .fill(palette.divider)
                    .frame(width: max(0.6, 0.8 * factor))
                    .padding(.vertical, max(5, 7 * factor))

                VStack(spacing: max(2, 3 * factor)) {
                    HStack(spacing: max(3, 5 * factor)) {
                        summaryMetric("單日峰值", value: text(usage.dailyPeakTokens))
                        summaryMetric("最長 Turn", value: text(usage.longestTurn))
                    }
                    HStack(spacing: max(3, 5 * factor)) {
                        summaryMetric("目前連續", value: text(usage.currentStreak))
                        summaryMetric("最長連續", value: text(usage.longestStreak))
                    }
                }
                .frame(maxWidth: .infinity)
            }

            HStack(spacing: 4 * factor) {
                Text("今日累積 Token")
                    .font(font(8, .medium))
                    .foregroundStyle(palette.tokenHeroSecondaryText)
                Spacer(minLength: 5)
                Text("本機累計")
                    .font(font(8, .medium))
                    .foregroundStyle(palette.tokenHeroSecondaryText)
                Text(lifetime ?? "—")
                    .font(font(9, .semibold))
                    .foregroundStyle(palette.tokenHeroSecondaryValue)
                    .monospacedDigit()
                    .lineLimit(1)
                    .minimumScaleFactor(0.55)
                    .allowsTightening(true)
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("hud.usage.lifetime-total")
        }
        .monospacedDigit()
        .padding(8 * factor)
        .frame(maxWidth: .infinity)
        .background(palette.tokenHeroSurface, in: .rect(cornerRadius: 8 * factor))
        .overlay {
            RoundedRectangle(cornerRadius: 8 * factor)
                .stroke(palette.tokenHeroBorder, lineWidth: max(0.8, factor))
                .allowsHitTesting(false)
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("本機今日 Token 與累計統計")
        .accessibilityIdentifier("hud.usage.local-summary")
        .help(snapshot.localTokenMetricsLastObservedAt.map { "Ledger 最後觀測 \($0.formatted())" } ?? "本機 Ledger 尚無觀測")
    }

    private func summaryMetric(_ title: String, value: String) -> some View {
        VStack(alignment: .leading, spacing: 1 * factor) {
            Text(title)
                .font(font(8, .medium))
                .foregroundStyle(palette.tokenHeroSecondaryText)
                .lineLimit(1)
                .minimumScaleFactor(0.62)
            Text(value)
                .font(font(10, .semibold))
                .foregroundStyle(palette.tokenHeroSecondaryValue)
                .monospacedDigit()
                .lineLimit(1)
                .minimumScaleFactor(0.42)
                .allowsTightening(true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    private func quotaSection(_ quota: PlanLoopHUDQuotaPresentation, now: Date) -> some View {
        VStack(alignment: .leading, spacing: 5 * factor) {
            HStack(alignment: .top, spacing: 6 * factor) {
                VStack(alignment: .leading, spacing: 2 * factor) {
                    Text(quota.account.value?.displayIdentity ?? "Codex 帳號")
                        .font(font(11, .semibold))
                        .lineLimit(1)
                        .truncationMode(.middle)
                        .help(quota.account.value?.displayIdentity ?? quota.account.status.title)
                    Text(quota.account.value == nil ? "CodexUsageStatus" : "CodexUsageStatus · 帳號未核對")
                        .font(font(9))
                        .foregroundStyle(palette.secondaryText)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
                VStack(alignment: .trailing, spacing: 2 * factor) {
                    Text(quota.account.value?.plan ?? "—")
                        .font(font(11, .semibold))
                        .lineLimit(1)
                    sourceText(quota.account, now: now)
                }
            }
            .accessibilityIdentifier("hud.usage.account-summary")
            quotaRow(
                "5 小時",
                field: quota.fiveHour,
                tint: hourly,
                surface: palette.fiveHourSurface,
                now: now,
            )
            quotaRow(
                "7 天",
                field: quota.sevenDay,
                tint: weekly,
                surface: palette.sevenDaySurface,
                now: now,
            )
            HStack(alignment: .top, spacing: 6 * factor) {
                Label("重置券", systemImage: "ticket")
                    .font(font(11, .semibold))
                if let count = quota.credits.value?.count {
                    Text("\(count) 張").font(font(12, .bold)).foregroundStyle(tokenTint)
                }
                Spacer(minLength: 0)
                VStack(alignment: .trailing, spacing: 2 * factor) {
                    if let expiry = quota.credits.deadline {
                        Text("最早到期 \(expiry.formatted(date: .abbreviated, time: .shortened))")
                            .font(font(9)).lineLimit(1)
                        if quota.credits.value != nil, let countdown = PlanLoopHUDQuotaPresentation.countdown(to: expiry, now: now) {
                            Text(countdown).font(font(10, .semibold)).foregroundStyle(tokenTint)
                        } else if quota.credits.status == .expired {
                            Text("券已到期 · 等待重讀").font(font(9)).foregroundStyle(palette.secondaryText)
                        }
                    }
                    sourceText(quota.credits, now: now)
                }
            }
            .padding(6 * factor)
            .background(palette.accountInfoSurface, in: .rect(cornerRadius: 6 * factor))
            .accessibilityElement(children: .combine)
        }
        .accessibilityIdentifier("hud.usage.quota-summary")
    }

    private func quotaRow(
        _ title: String,
        field: PlanLoopHUDQuotaField<DesktopCodexQuotaV2.Window>,
        tint: Color,
        surface: Color,
        now: Date,
    ) -> some View {
        VStack(alignment: .leading, spacing: 3 * factor) {
            HStack(spacing: 5 * factor) {
                Text(title).font(font(11, .semibold))
                if let window = field.value {
                    Text("\(window.remainingPercent)%").font(font(13, .bold)).monospacedDigit()
                }
                Spacer(minLength: 2)
                if let deadline = field.deadline {
                    Text("重置 \(deadline.formatted(date: .abbreviated, time: .shortened))")
                        .font(font(9)).foregroundStyle(palette.secondaryText).lineLimit(1)
                }
                sourceText(field, now: now)
            }
            if let window = field.value {
                GeometryReader { geometry in
                    Capsule()
                        .fill(palette.controlSurface)
                        .overlay(alignment: .leading) {
                            Capsule().fill(tint)
                                .frame(width: geometry.size.width * Double(window.remainingPercent) / 100)
                                .animation(reduceMotion ? nil : .easeOut(duration: 0.22), value: window.remainingPercent)
                        }
                }
                    .frame(height: 4 * factor)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("\(title)剩餘額度")
                    .accessibilityValue("\(window.remainingPercent)%")
            } else {
                Capsule().fill(palette.controlSurface).frame(height: 4 * factor)
            }
        }
        .padding(6 * factor)
        .background(surface, in: .rect(cornerRadius: 6 * factor))
    }

    private func sourceText<Value>(_ field: PlanLoopHUDQuotaField<Value>, now: Date) -> some View {
        let statusText = if field.status == .fresh, let stamp = field.observedAt {
            "\(Int(max(0, now.timeIntervalSince(stamp)))) 秒前"
        } else {
            field.status.title
        }
        return Text(statusText)
            .font(font(9, .medium))
            .foregroundStyle(field.status == .fresh ? palette.tertiaryText : palette.warning)
            .lineLimit(1)
            .fixedSize()
            .monospacedDigit()
            .help(field.observedAt.map { "來源觀測 \($0.formatted())" } ?? field.status.title)
    }

    private var composerSection: some View {
        VStack(alignment: .leading, spacing: 5 * factor) {
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 5 * factor), count: 3), spacing: 5 * factor) {
                ForEach(PlanLoopHUDComposerAction.allCases, id: \.self) { action in
                    let isEnabled = controller.composerAvailability == .ready
                    let isPaste = action == .paste
                    let fill = actionColor(action)
                    Button {
                        controller.useComposerAction(action)
                    } label: {
                        Label(action.title, systemImage: action.systemImage)
                            .font(font(11, .semibold))
                            .lineLimit(1)
                            .minimumScaleFactor(0.75)
                            .frame(maxWidth: .infinity, minHeight: 25 * factor)
                            .padding(.horizontal, 2 * factor)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(
                        PlanLoopHUDComposerButtonStyle(
                            palette: palette,
                            fill: fill,
                            foreground: action == .commitAndPush
                                ? palette.commitPushForeground
                                : palette.filledActionForeground,
                            isEnabled: isEnabled,
                            isOutlined: isPaste,
                            isHovered: hoveredComposerAction == action,
                            reduceMotion: reduceMotion,
                        )
                    )
                    .disabled(!isEnabled)
                    .onHover { isHovering in
                        hoveredComposerAction = isHovering ? action : nil
                    }
                    .help(action.help)
                    .accessibilityIdentifier("hud.action.\(action.rawValue)")
                }
            }
            switch controller.composerAvailability {
            case .needsAccessibility:
                Button(action: controller.openAccessibilitySettings) {
                    Label("開啟輔助使用設定以操作 Codex", systemImage: "accessibility")
                }
                .buttonStyle(.link)
                .accessibilityIdentifier("hud.accessibility-settings")
            case .needsCodex: Text("切換至 Codex 視窗以操作輸入框")
            case .busy: Text("正在操作 Codex 輸入框…")
            case .isolated: Text("隔離驗證模式 · 輸入操作停用")
            case .ready: EmptyView()
            }
            if let status = controller.composerActionStatus {
                Text(status).foregroundStyle(controller.composerActionFailed ? palette.error : palette.secondaryText)
            }
        }
        .font(font(10))
        .foregroundStyle(palette.secondaryText)
        .accessibilityIdentifier("hud.composer-actions")
    }

    private func actionColor(_ action: PlanLoopHUDComposerAction) -> Color {
        let index = PlanLoopHUDComposerAction.allCases.firstIndex(of: action) ?? 0
        return palette.actionColors[index]
    }

    private func font(_ size: CGFloat, _ weight: Font.Weight = .regular) -> Font {
        .system(size: max(7, size * factor), weight: weight, design: .rounded)
    }

    private func localSource(_ usage: PlanLoopHUDUsageProjection) -> String {
        switch usage.sourceAvailability {
        case .checking: "本機讀取中"
        case .available: "本機觀測"
        case .unavailable: "本機來源離線"
        @unknown default: "本機來源待確認"
        }
    }

    private func stateTint(_ session: PlanLoopHUDSessionCardProjection, source: CodexUsageProjectionAvailability) -> Color {
        guard source == .available else { return palette.secondaryText }
        let state = text(session.state).lowercased()
        if state.contains("失敗") || state.contains("error") || state.contains("fail") { return palette.error }
        if state.contains("中斷") || state.contains("cancel") || state.contains("interrupt") { return palette.warning }
        return session.completedAt == nil ? weekly : palette.credits
    }

    private func text(_ evidence: PlanLoopHUDEvidence<String>, fallback: String = "—") -> String {
        if case .available(let value, _) = evidence { return value }
        return fallback
    }

    private func sessionTokenText(_ session: PlanLoopHUDSessionCardProjection) -> String {
        if case .available(let value, _) = session.currentTurnTokens, let number = Int64(value), number >= 0 {
            return number.formatted()
        }
        return "—"
    }
}
