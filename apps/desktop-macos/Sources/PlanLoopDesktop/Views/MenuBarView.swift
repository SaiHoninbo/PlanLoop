import AppKit
@_spi(CodexUsageStatusPlanLoopIntegration) import CodexUsageStatusCore
import SwiftUI

/// The single Desktop product surface. Existing stores and service-backed
/// product views remain the source of truth; this view only composes navigation.
struct MenuBarView: View {
    @ObservedObject var store: DesktopStore
    @ObservedObject private var hudController: PlanLoopFloatingHUDController
    @ObservedObject private var usageProjection: CodexUsageProjectionProvider
    @ObservedObject private var identityLifecycleService: DesktopIdentityLifecycleService
    private let usageIntegrationHost: CodexUsageStatusPlanLoopIntegrationHost?
    @State private var navigation = MenuBarNavigationState()
    @State private var activeConfirmation: MenuBarConfirmationKind?

    init(
        store: DesktopStore,
        hudController: PlanLoopFloatingHUDController,
        usageProjection: CodexUsageProjectionProvider,
        usageIntegrationHost: CodexUsageStatusPlanLoopIntegrationHost? = nil
    ) {
        self.store = store
        _hudController = ObservedObject(wrappedValue: hudController)
        _usageProjection = ObservedObject(wrappedValue: usageProjection)
        _identityLifecycleService = ObservedObject(wrappedValue: store.identityLifecycleService)
        self.usageIntegrationHost = usageIntegrationHost
    }

    var body: some View {
        ZStack {
            MenuBarBackdrop()

            VStack(spacing: 13) {
                brandHeader

                HStack(spacing: 11) {
                    connectionSummaryCard
                    usageSummaryCard
                    workspaceSummaryCard
                }

                HStack(alignment: .top, spacing: 11) {
                    sidebar

                    VStack(alignment: .leading, spacing: 12) {
                        pageHeader

                        if !store.notice.isEmpty {
                            noticeBanner
                        }

                        destinationDeck
                            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    }
                    .padding(15)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 19, style: .continuous))
                    .overlay {
                        RoundedRectangle(cornerRadius: 19, style: .continuous)
                            .stroke(Color.white.opacity(0.10), lineWidth: 1)
                    }
                }
                .frame(maxHeight: .infinity)

                footer
            }
            .padding(16)
        }
        .frame(width: 1_040, height: 730)
        .background(.ultraThinMaterial)
        .clipShape(RoundedRectangle(cornerRadius: 23, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 23, style: .continuous)
                .stroke(Color.white.opacity(0.18), lineWidth: 1)
        }
        .shadow(color: .black.opacity(0.34), radius: 30, y: 16)
        .preferredColorScheme(.dark)
        .sheet(isPresented: confirmationSheetPresentation) {
            activeConfirmationView
        }
        .onAppear {
            store.refreshProductReadiness()
            store.refreshEngineeringWorkStatus()
            presentPendingConfirmationIfNeeded()
        }
        .onChange(of: store.currentPendingRepositorySelection?.id) { _, id in
            handlePendingChange(id, kind: .repositoryAlias)
        }
        .onChange(of: store.pendingGenesisAdmission?.intentDigest) { _, digest in
            handlePendingChange(digest, kind: .genesisAdmission)
        }
        .onChange(of: store.pendingMaterialOperation?.eventId) { _, eventID in
            handlePendingChange(eventID, kind: .materialApproval)
        }
    }

    private var brandHeader: some View {
        HStack(spacing: 10) {
            Text("P")
                .font(.system(size: 25, weight: .heavy, design: .rounded))
                .foregroundStyle(LinearGradient(
                    colors: [MenuBarPalette.cyan, MenuBarPalette.blue],
                    startPoint: .topLeading,
                    endPoint: .bottomTrailing,
                ))
                .frame(width: 38, height: 38)
                .background(MenuBarPalette.cyan.opacity(0.13), in: RoundedRectangle(cornerRadius: 12))
                .overlay {
                    RoundedRectangle(cornerRadius: 12)
                        .stroke(MenuBarPalette.cyan.opacity(0.24), lineWidth: 1)
                }

            Text("PlanLoop")
                .font(.system(size: 25, weight: .bold, design: .rounded))
                .foregroundStyle(.white)

            Text("DESKTOP")
                .font(.system(size: 9, weight: .bold, design: .rounded))
                .tracking(1.3)
                .foregroundStyle(.white.opacity(0.55))
                .padding(.horizontal, 8)
                .padding(.vertical, 5)
                .background(Color.white.opacity(0.07), in: Capsule())

            Spacer()

            Text(DesktopProductReadinessPresentation.title(
                for: store.productReadiness,
                hasPendingEnrollmentApproval: identityLifecycleService.hasPendingEnrollmentApproval,
            ))
            .font(.caption.weight(.medium))
            .foregroundStyle(readinessTint)
            .lineLimit(1)
        }
        .frame(height: 40)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("menubar.brand")
    }

    private var connectionSummaryCard: some View {
        Button {
            selectDestination(MenuBarSummaryCard.connectionStatus.destination)
        } label: {
            summaryCard(title: "連線狀態", systemImage: "cloud", tint: .green) {
                HStack(alignment: .firstTextBaseline, spacing: 7) {
                    Circle()
                        .fill(identityTint)
                        .frame(width: 8, height: 8)
                    Text(identityLifecycleService.snapshot.state.title)
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundStyle(.white)
                        .lineLimit(1)
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.right")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.white.opacity(0.6))
                }

                Text(cloudEndpoint)
                    .font(.caption)
                    .foregroundStyle(.white.opacity(0.68))
                    .lineLimit(1)
                    .truncationMode(.middle)

                HStack(spacing: 6) {
                    Image(systemName: store.runtimeService.snapshot.state == .running ? "checkmark.circle.fill" : "circle")
                    Text("Cloud · \(runtimeSummary)")
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
                .font(.caption2.weight(.medium))
                .foregroundStyle(readinessTint)
            }
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("menubar.summary.connection")
        .help("前往設定查看連線狀態並使用明確的連線操作。")
    }

    private var usageSummaryCard: some View {
        Button {
            selectDestination(MenuBarSummaryCard.usage.destination)
        } label: {
            summaryCard(title: "Codex 用量", systemImage: "chart.bar.fill", tint: MenuBarPalette.blue) {
                let snapshot = usageProjection.snapshot
                let quota = snapshot.accountQuotaSnapshot
                if quota.availability == .available, let percent = quota.rollingQuotaPercent {
                    HStack(alignment: .firstTextBaseline, spacing: 5) {
                        Text("\(percent)%")
                            .font(.system(size: 25, weight: .bold, design: .rounded))
                            .foregroundStyle(.white)
                        if let window = quota.quotaWindowLabel {
                            Text(window)
                                .font(.caption2)
                                .foregroundStyle(.white.opacity(0.62))
                                .lineLimit(1)
                        }
                    }
                    ProgressView(value: min(max(Double(percent), 0), 100), total: 100)
                        .tint(MenuBarPalette.cyan)
                    Text(usageSessionSummary)
                        .font(.caption2)
                        .foregroundStyle(.white.opacity(0.67))
                        .lineLimit(1)
                } else {
                    Text(usageHeadline)
                        .font(.system(size: 17, weight: .semibold))
                        .foregroundStyle(.white)
                        .lineLimit(1)
                    Text(usageSessionSummary)
                        .font(.caption)
                        .foregroundStyle(.white.opacity(0.67))
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Text(quotaAvailabilitySummary)
                        .font(.caption2)
                        .foregroundStyle(usageAvailabilityTint)
                        .lineLimit(1)
                }
            }
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("menubar.summary.usage")
    }

    private var workspaceSummaryCard: some View {
        Button {
            selectDestination(MenuBarSummaryCard.workspace.destination)
        } label: {
            summaryCard(title: "工作區", systemImage: "folder.fill", tint: MenuBarPalette.orange) {
                Text(workspaceHeadline)
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(.white)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Text(workspaceDetail)
                    .font(.caption)
                    .foregroundStyle(.white.opacity(0.68))
                    .lineLimit(1)
                    .truncationMode(.middle)
                Text(workspaceCountSummary)
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(MenuBarPalette.orange.opacity(0.92))
                    .lineLimit(1)
            }
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("menubar.summary.workspace")
    }

    private func summaryCard<Content: View>(
        title: String,
        systemImage: String,
        tint: Color,
        @ViewBuilder content: () -> Content,
    ) -> some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack(spacing: 8) {
                Image(systemName: systemImage)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(tint)
                    .frame(width: 25, height: 25)
                    .background(tint.opacity(0.16), in: RoundedRectangle(cornerRadius: 8))
                Text(title)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.white.opacity(0.78))
                Spacer(minLength: 0)
            }
            content()
        }
        .padding(12)
        .frame(maxWidth: .infinity, minHeight: 118, maxHeight: 126, alignment: .topLeading)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .stroke(Color.white.opacity(0.12), lineWidth: 1)
        }
        .contentShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
    }

    private var sidebar: some View {
        VStack(alignment: .leading, spacing: 7) {
            Text("工作區")
                .font(.caption2.weight(.bold))
                .tracking(1)
                .foregroundStyle(.white.opacity(0.48))
                .padding(.horizontal, 10)
                .padding(.top, 6)
                .padding(.bottom, 3)

            ForEach(MenuBarDestination.allCases) { destination in
                let isSelected = navigation.selectedDestination == destination
                Button {
                    selectDestination(destination)
                } label: {
                    HStack(spacing: 11) {
                        Image(systemName: destination.systemImage)
                            .font(.system(size: 16, weight: .medium))
                            .foregroundStyle(isSelected ? MenuBarPalette.violet : .white.opacity(0.78))
                            .frame(width: 21)
                        Text(destination.tabTitle)
                            .font(.system(size: 14, weight: isSelected ? .semibold : .medium))
                            .foregroundStyle(isSelected ? .white : .white.opacity(0.78))
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 10)
                    .frame(height: 47)
                    .background {
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .fill(isSelected ? MenuBarPalette.violet.opacity(0.20) : Color.white.opacity(0.025))
                    }
                    .overlay(alignment: .leading) {
                        if isSelected {
                            Capsule()
                                .fill(MenuBarPalette.violet)
                                .frame(width: 3, height: 28)
                                .padding(.leading, 1)
                        }
                    }
                    .overlay {
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .stroke(isSelected ? MenuBarPalette.violet.opacity(0.32) : Color.clear, lineWidth: 1)
                    }
                    .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
                .buttonStyle(.plain)
                .accessibilityLabel(destination.tabTitle)
                .accessibilityValue(isSelected ? "已選取" : "")
                .accessibilityIdentifier("menubar.tab.\(destination.rawValue)")
            }

            Spacer(minLength: 0)
        }
        .padding(10)
        .frame(maxHeight: .infinity, alignment: .topLeading)
        .frame(width: 166)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .stroke(Color.white.opacity(0.09), lineWidth: 1)
        }
    }

    private var pageHeader: some View {
        HStack(alignment: .center, spacing: 11) {
            Image(systemName: navigation.selectedDestination.systemImage)
                .font(.system(size: 20, weight: .semibold))
                .foregroundStyle(MenuBarPalette.violet)
                .frame(width: 42, height: 42)
                .background(MenuBarPalette.violet.opacity(0.15), in: RoundedRectangle(cornerRadius: 13))
                .overlay {
                    RoundedRectangle(cornerRadius: 13)
                        .stroke(MenuBarPalette.violet.opacity(0.22), lineWidth: 1)
                }

            VStack(alignment: .leading, spacing: 3) {
                Text(navigation.selectedDestination.title)
                    .font(.system(size: 21, weight: .bold, design: .rounded))
                    .foregroundStyle(.white)
                    .lineLimit(1)
                Text(navigation.selectedDestination.subtitle)
                    .font(.caption)
                    .foregroundStyle(.white.opacity(0.62))
                    .lineLimit(2)
            }
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("menubar.page-header")
    }

    private var noticeBanner: some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "info.circle.fill")
                .foregroundStyle(MenuBarPalette.cyan)
            Text(store.notice)
                .font(.caption)
                .foregroundStyle(.white.opacity(0.85))
                .lineLimit(3)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(MenuBarPalette.cyan.opacity(0.10), in: RoundedRectangle(cornerRadius: 11))
        .overlay {
            RoundedRectangle(cornerRadius: 11)
                .stroke(MenuBarPalette.cyan.opacity(0.18), lineWidth: 1)
        }
        .accessibilityIdentifier("menubar.notice")
    }

    @ViewBuilder
    private var destinationDeck: some View {
        ZStack(alignment: .topLeading) {
            ForEach(MenuBarDestination.allCases) { destination in
                if navigation.visitedDestinations.contains(destination) {
                    destinationView(destination)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                        .opacity(navigation.selectedDestination == destination ? 1 : 0)
                        .allowsHitTesting(navigation.selectedDestination == destination)
                        .accessibilityHidden(navigation.selectedDestination != destination)
                        .zIndex(navigation.selectedDestination == destination ? 1 : 0)
                        .accessibilityIdentifier("menubar.page.\(destination.rawValue)")
                }
            }
        }
    }

    private func selectDestination(_ destination: MenuBarDestination) {
        navigation.select(destination)
    }

    @ViewBuilder
    private func destinationView(_ destination: MenuBarDestination) -> some View {
        switch destination {
        case .usage:
            VStack(alignment: .leading, spacing: 12) {
                CodexUsageCenterView(
                    projection: usageProjection,
                    integrationHost: usageIntegrationHost,
                    hudController: hudController,
                )
                if usageIntegrationHost == nil {
                    fallbackHUDControls
                }
            }
        case .executionAdmission:
            ScrollView {
                ExecutionAdmissionCard(store: store)
                    .padding(.vertical, 3)
                    .padding(.horizontal, 2)
            }
            .scrollIndicators(.hidden)
        case .engineeringReadback:
            ScrollView {
                EngineeringWorkStatusCard(
                    readback: store.engineeringWorkStatus,
                    refresh: store.refreshEngineeringWorkStatus,
                )
                .padding(.vertical, 3)
                .padding(.horizontal, 2)
            }
            .scrollIndicators(.hidden)
        case .projects:
            ProjectsView(store: store)
        case .settings:
            SettingsView(
                store: store,
                openProjects: { selectDestination(.projects) },
                openAdvancedDiagnostics: { selectDestination(.advancedDiagnostics) },
            )
        case .advancedDiagnostics:
            AdvancedDiagnosticsView(store: store)
        }
    }

    private var fallbackHUDControls: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Floating HUD")
                .font(.headline)
            Toggle(
                "追蹤 Codex 焦點",
                isOn: Binding(
                    get: { hudController.trackingEnabled },
                    set: hudController.setTrackingEnabled,
                ),
            )
            .accessibilityIdentifier("menubar.hud.tracking-enabled")

            MenuBarStatusRow(
                title: "HUD tracking",
                value: hudController.trackingSummary,
                systemImage: "waveform.path",
                tint: hudController.isHUDVisible ? .green : .secondary,
            )

            Button {
                hudController.toggleVisibility()
            } label: {
                Label(
                    hudController.isHUDVisible ? "隱藏 HUD" : "顯示 HUD",
                    systemImage: hudController.isHUDVisible ? "eye.slash" : "waveform.path",
                )
            }
            .buttonStyle(.bordered)
            .accessibilityIdentifier("menubar.hud.toggle")
        }
        .padding(13)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 13))
    }

    private var footer: some View {
        HStack(spacing: 9) {
            Button {
                store.refreshProductReadiness()
                store.refreshEngineeringWorkStatus()
            } label: {
                Label("重新整理", systemImage: "arrow.clockwise")
            }
            .buttonStyle(.bordered)
            .controlSize(.small)
            .accessibilityIdentifier("menubar.refresh")

            Button("開啟 ChatGPT", action: store.openGPTWebSettings)
                .buttonStyle(.bordered)
                .controlSize(.small)

            Spacer(minLength: 0)

            Button("離開") { NSApp.terminate(nil) }
                .buttonStyle(.plain)
                .font(.caption)
                .foregroundStyle(.white.opacity(0.56))
        }
    }

    private var confirmationSheetPresentation: Binding<Bool> {
        Binding(
            get: { activeConfirmation != nil },
            set: { isPresented in
                guard !isPresented, let confirmation = activeConfirmation else { return }
                confirmation.cancelIfPending(in: store)
                activeConfirmation = nil
            },
        )
    }

    @ViewBuilder
    private var activeConfirmationView: some View {
        switch activeConfirmation {
        case .repositoryAlias:
            if let selection = store.currentPendingRepositorySelection {
                RepositoryAliasConfirmationView(store: store, selection: selection)
                    .id(selection.id)
            } else {
                EmptyView()
            }
        case .genesisAdmission:
            if let pending = store.pendingGenesisAdmission {
                GenesisAdmissionConfirmationView(store: store, pending: pending)
                    .id(pending.intentDigest)
            } else {
                EmptyView()
            }
        case .materialApproval:
            if let pending = store.pendingMaterialOperation {
                MaterialApprovalCardView(store: store, event: pending)
                    .id(pending.eventId)
            } else {
                EmptyView()
            }
        case nil:
            EmptyView()
        }
    }

    private func handlePendingChange<Identifier: Equatable>(
        _ identifier: Identifier?,
        kind: MenuBarConfirmationKind,
    ) {
        if identifier != nil {
            if activeConfirmation == nil { activeConfirmation = kind }
        } else if activeConfirmation == kind {
            activeConfirmation = nil
        }
    }

    private func presentPendingConfirmationIfNeeded() {
        guard activeConfirmation == nil else { return }
        activeConfirmation = MenuBarConfirmationKind.allCases.first { $0.isPending(in: store) }
    }

    private var readinessTint: Color {
        switch store.productReadiness.state {
        case .ready: .green
        case .starting: .orange
        case .degraded: .red
        default: .secondary
        }
    }

    private var identityTint: Color {
        switch identityLifecycleService.snapshot.state {
        case .active: .green
        case .authenticating, .enrolling, .awaitingApproval: .orange
        case .failed, .revoked: .red
        case .notConfigured, .stopped: .secondary
        }
    }

    private var cloudEndpoint: String {
        URL(string: store.configuration.cloudBaseURL)?.host ?? "尚未設定 Cloud"
    }

    private var runtimeSummary: String {
        let snapshot = store.runtimeService.snapshot
        guard snapshot.state == .running else { return snapshot.state.title }
        if snapshot.controlledMode && snapshot.liveness && snapshot.protocolReady {
            return "受管 Runtime 就緒 · :\(snapshot.port)"
        }
        return snapshot.controlledMode ? "受管 Runtime 啟動中 · :\(snapshot.port)" : "診斷 Runtime · :\(snapshot.port)"
    }

    private var usageHeadline: String {
        switch usageProjection.snapshot.availability {
        case .checking: return "讀取中"
        case .available:
            return usageProjection.snapshot.accountQuotaSnapshot.availability == .available
                ? "配額資料未提供"
                : "配額尚未確認"
        case .unavailable: return "用量來源不可用"
        }
    }

    private var usageSessionSummary: String {
        let snapshot = usageProjection.snapshot
        switch snapshot.availability {
        case .checking: return "正在讀取本機 Codex 工作階段"
        case .available: return "\(snapshot.trackedSessions.count) 個追蹤中的工作階段"
        case .unavailable:
            if let lastObservedAt = snapshot.lastObservedAt {
                return "最近觀測：\(lastObservedAt.formatted(date: .abbreviated, time: .shortened))"
            } else {
                return "尚無成功觀測"
            }
        }
    }

    private var quotaAvailabilitySummary: String {
        switch usageProjection.snapshot.accountQuotaSnapshot.availability {
        case .checking: return "正在讀取配額"
        case .available: return "配額來源已連線"
        case .unavailable: return "配額來源不可用"
        case .notProven: return "配額狀態未證明"
        }
    }

    private var usageAvailabilityTint: Color {
        switch usageProjection.snapshot.accountQuotaSnapshot.availability {
        case .available: .green
        case .checking, .notProven: .secondary
        case .unavailable: .orange
        }
    }

    private var workspaceHeadline: String {
        let roots = store.configuration.roots
        guard let firstRoot = roots.first else { return "尚未設定工作區" }
        return roots.count == 1 ? firstRoot.alias : "\(roots.count) 個已連結 Repository"
    }

    private var workspaceDetail: String {
        guard let firstRoot = store.configuration.roots.first else { return "選取此處設定專案" }
        if store.configuration.roots.count == 1 {
            return firstRoot.defaultBranch.map { "預設分支 · \($0)" } ?? "Repository 已設定"
        }
        return firstRoot.defaultBranch.map { "\(firstRoot.alias) · \($0)" } ?? firstRoot.alias
    }

    private var workspaceCountSummary: String {
        let count = store.configuration.roots.count
        return count == 1 ? "1 個已設定 Repository" : "\(count) 個已設定 Repository"
    }
}

private struct MenuBarStatusRow: View {
    let title: String
    let value: String
    let systemImage: String
    let tint: Color

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: systemImage)
                .foregroundStyle(tint)
                .frame(width: 16)
            Text(title)
                .foregroundStyle(.secondary)
            Spacer(minLength: 8)
            Text(value)
                .foregroundStyle(tint)
                .lineLimit(1)
                .truncationMode(.middle)
        }
        .font(.caption)
        .accessibilityElement(children: .combine)
    }
}

private struct MenuBarBackdrop: View {
    var body: some View {
        ZStack(alignment: .topLeading) {
            LinearGradient(
                colors: [MenuBarPalette.navy, MenuBarPalette.ink, MenuBarPalette.deepBlue],
                startPoint: .topLeading,
                endPoint: .bottomTrailing,
            )
            RadialGradient(
                colors: [MenuBarPalette.cyan.opacity(0.24), .clear],
                center: .center,
                startRadius: 4,
                endRadius: 270,
            )
            .frame(width: 540, height: 440)
            .offset(x: -230, y: -220)
            RadialGradient(
                colors: [MenuBarPalette.violet.opacity(0.17), .clear],
                center: .center,
                startRadius: 3,
                endRadius: 250,
            )
            .frame(width: 500, height: 420)
            .offset(x: 650, y: 300)
        }
        .ignoresSafeArea()
    }
}

private enum MenuBarPalette {
    static let navy = Color(red: 0.035, green: 0.065, blue: 0.11)
    static let ink = Color(red: 0.055, green: 0.085, blue: 0.14)
    static let deepBlue = Color(red: 0.07, green: 0.11, blue: 0.19)
    static let cyan = Color(red: 0.20, green: 0.78, blue: 0.98)
    static let blue = Color(red: 0.18, green: 0.48, blue: 0.98)
    static let violet = Color(red: 0.75, green: 0.34, blue: 0.98)
    static let orange = Color(red: 1.0, green: 0.59, blue: 0.18)
}
