import AppKit
import CodexUsageStatusCore
import SwiftUI

/// The single Desktop product surface. Every displayed status and action uses
/// the app's existing store and services; this view owns navigation only.
struct MenuBarView: View {
    @ObservedObject var store: DesktopStore
    @ObservedObject private var hudController: PlanLoopFloatingHUDController
    @ObservedObject private var usageProjection: CodexUsageProjectionProvider
    @ObservedObject private var identityLifecycleService: DesktopIdentityLifecycleService
    @State private var path: [MenuBarDestination] = []
    @State private var activeConfirmation: MenuBarConfirmationKind?

    init(
        store: DesktopStore,
        hudController: PlanLoopFloatingHUDController,
        usageProjection: CodexUsageProjectionProvider
    ) {
        self.store = store
        _hudController = ObservedObject(wrappedValue: hudController)
        _usageProjection = ObservedObject(wrappedValue: usageProjection)
        _identityLifecycleService = ObservedObject(wrappedValue: store.identityLifecycleService)
    }

    var body: some View {
        NavigationStack(path: $path) {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    header
                    readinessAction
                    hudControls

                    VStack(alignment: .leading, spacing: 8) {
                        MenuBarSectionTitle(title: "連線與執行狀態")
                        MenuBarStatusRow(
                            title: "PlanLoop Identity",
                            value: identityLifecycleService.snapshot.state.title,
                            systemImage: "person.crop.circle.badge.checkmark",
                            tint: identityTint,
                        )
                        MenuBarStatusRow(
                            title: "Cloud",
                            value: cloudEndpoint,
                            systemImage: "cloud",
                            tint: identityLifecycleService.snapshot.state == .active ? .green : .secondary,
                        )
                        MenuBarStatusRow(
                            title: "Runtime",
                            value: runtimeSummary,
                            systemImage: "terminal",
                            tint: runtimeTint,
                        )
                        MenuBarStatusRow(
                            title: "Companion",
                            value: companionSummary,
                            systemImage: "point.3.connected.trianglepath.dotted",
                            tint: companionTint,
                        )
                        MenuBarStatusRow(
                            title: "MCP / Tunnel",
                            value: "\(store.mcpCompatibilityState.compatibilityStatus.rawValue) · \(store.tunnelService.snapshot.state.title)",
                            systemImage: "network",
                            tint: connectionTint,
                        )
                    }

                    VStack(alignment: .leading, spacing: 6) {
                        MenuBarSectionTitle(title: "Goal / Intent（唯讀）")
                        Text(store.engineeringWorkStatus.goalIntent.value)
                            .font(.caption)
                            .foregroundStyle(.primary)
                            .lineLimit(2)
                            .textSelection(.enabled)
                        Text("狀態：\(store.engineeringWorkStatus.goalIntent.status.title)")
                            .font(.caption2)
                            .foregroundStyle(readbackTint)
                    }

                    let pendingConfirmations = MenuBarConfirmationKind.allCases.filter { $0.isPending(in: store) }
                    if !pendingConfirmations.isEmpty {
                        VStack(alignment: .leading, spacing: 8) {
                            MenuBarSectionTitle(title: "等待你確認")
                            ForEach(pendingConfirmations) { confirmation in
                                Button {
                                    activeConfirmation = confirmation
                                } label: {
                                    Label(confirmation.title, systemImage: confirmation.systemImage)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                }
                                .buttonStyle(.bordered)
                                .accessibilityIdentifier("menubar.confirmation.\(confirmation.rawValue)")
                            }
                        }
                    }

                    if !store.notice.isEmpty {
                        Text(store.notice)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(3)
                            .fixedSize(horizontal: false, vertical: true)
                    }

                    Divider()
                    VStack(alignment: .leading, spacing: 8) {
                        MenuBarSectionTitle(title: "PlanLoop 工作區")
                        ForEach(MenuBarDestination.allCases) { destination in
                            NavigationLink(value: destination) {
                                Label(destination.title, systemImage: destination.systemImage)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                            }
                            .buttonStyle(.bordered)
                            .accessibilityIdentifier("menubar.destination.\(destination.rawValue)")
                        }
                    }

                    Divider()
                    HStack(spacing: 8) {
                        Button {
                            store.refreshProductReadiness()
                            store.refreshEngineeringWorkStatus()
                        } label: {
                            Label("重新整理", systemImage: "arrow.clockwise")
                        }
                        .buttonStyle(.bordered)

                        Button("開啟 ChatGPT", action: store.openGPTWebSettings)
                            .buttonStyle(.bordered)

                        Spacer(minLength: 0)
                        Button("離開") { NSApp.terminate(nil) }
                            .buttonStyle(.plain)
                    }
                    .controlSize(.small)
                }
                .padding(16)
            }
            .navigationTitle("PlanLoop")
            .navigationDestination(for: MenuBarDestination.self, destination: destinationView)
        }
        .frame(width: 520, height: 640)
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

    @ViewBuilder
    private func destinationView(_ destination: MenuBarDestination) -> some View {
        switch destination {
        case .executionAdmission:
            ScrollView {
                ExecutionAdmissionCard(store: store)
                    .padding(16)
            }
            .navigationTitle(destination.title)
        case .engineeringReadback:
            ScrollView {
                EngineeringWorkStatusCard(
                    readback: store.engineeringWorkStatus,
                    refresh: store.refreshEngineeringWorkStatus,
                )
                .padding(16)
            }
            .navigationTitle(destination.title)
        case .projects:
            ProjectsView(store: store)
        case .settings:
            SettingsView(
                store: store,
                openProjects: { path.append(.projects) },
                openAdvancedDiagnostics: { path.append(.advancedDiagnostics) },
            )
        case .advancedDiagnostics:
            AdvancedDiagnosticsView(store: store)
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

    private var header: some View {
        HStack(alignment: .center, spacing: 10) {
            Image(systemName: store.productReadiness.systemImage)
                .font(.title2)
                .foregroundStyle(readinessTint)
                .frame(width: 34, height: 34)
                .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 10))
            VStack(alignment: .leading, spacing: 2) {
                Text("PlanLoop")
                    .font(.headline)
                Text(DesktopProductReadinessPresentation.title(
                    for: store.productReadiness,
                    hasPendingEnrollmentApproval: identityLifecycleService.hasPendingEnrollmentApproval,
                ))
                .font(.caption)
                .foregroundStyle(readinessTint)
            }
            Spacer(minLength: 0)
        }
    }

    private var readinessAction: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(DesktopProductReadinessPresentation.detail(
                for: store.productReadiness,
                hasPendingEnrollmentApproval: identityLifecycleService.hasPendingEnrollmentApproval,
            ))
            .font(.caption)
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)

            Button(actionTitle) {
                if identityLifecycleService.hasPendingEnrollmentApproval {
                    store.approvePendingEnrollment()
                } else {
                    store.performPrimaryReadinessAction()
                }
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.regular)
            .disabled(DesktopProductReadinessPresentation.primaryActionDisabled(
                for: store.productReadiness,
                hasPendingEnrollmentApproval: identityLifecycleService.hasPendingEnrollmentApproval,
            ))
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
    }

    private var hudControls: some View {
        VStack(alignment: .leading, spacing: 8) {
            MenuBarSectionTitle(title: "Floating HUD")

            Toggle(
                "追蹤 Codex 焦點",
                isOn: Binding(
                    get: { hudController.trackingEnabled },
                    set: hudController.setTrackingEnabled,
                ),
            )
            .font(.caption)
            .accessibilityIdentifier("menubar.hud.tracking-enabled")

            MenuBarStatusRow(
                title: "HUD tracking",
                value: hudController.trackingSummary,
                systemImage: "waveform.path",
                tint: hudController.isHUDVisible ? .green : .secondary,
            )

            MenuBarStatusRow(
                title: "Codex Usage",
                value: usageAvailabilitySummary,
                systemImage: "chart.bar",
                tint: usageAvailabilityTint,
            )

            Button {
                hudController.toggleVisibility()
            } label: {
                Label(
                    hudController.isHUDVisible ? "隱藏 HUD" : "顯示 HUD",
                    systemImage: hudController.isHUDVisible ? "eye.slash" : "waveform.path",
                )
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .buttonStyle(.bordered)
            .accessibilityIdentifier("menubar.hud.toggle")
        }
        .padding(12)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
    }

    private var actionTitle: String {
        DesktopProductReadinessPresentation.primaryActionTitle(
            for: store.productReadiness,
            hasPendingEnrollmentApproval: identityLifecycleService.hasPendingEnrollmentApproval,
        )
    }

    private var usageAvailabilitySummary: String {
        let snapshot = usageProjection.snapshot
        switch snapshot.availability {
        case .checking:
            return "Checking local source"
        case .available:
            let count = snapshot.trackedSessions.count
            return count == 0 ? "Available · no tracked Chats" : "Available · \(count) tracked Chats"
        case .unavailable:
            guard let lastObservedAt = snapshot.lastObservedAt else { return "Unavailable" }
            return "Unavailable · last observed \(ISO8601DateFormatter().string(from: lastObservedAt))"
        }
    }

    private var usageAvailabilityTint: Color {
        switch usageProjection.snapshot.availability {
        case .checking: return .secondary
        case .available: return .green
        case .unavailable: return .orange
        }
    }

    private var cloudEndpoint: String {
        URL(string: store.configuration.cloudBaseURL)?.host ?? "尚未設定"
    }

    private var runtimeSummary: String {
        let snapshot = store.runtimeService.snapshot
        guard snapshot.state == .running else { return snapshot.state.title }
        if snapshot.controlledMode && snapshot.liveness && snapshot.protocolReady {
            return "受管連線就緒 · :\(snapshot.port)"
        }
        return snapshot.controlledMode ? "受管連線啟動中 · :\(snapshot.port)" : "診斷執行中 · :\(snapshot.port)"
    }

    private var companionSummary: String {
        guard store.runtimeService.isCompanionRunning else { return "未啟動" }
        return store.activeCompanionOwnerBinding == nil ? "程序執行中 · 等待 Cloud binding" : "已收到 Cloud owner binding"
    }

    private var identityTint: Color {
        switch identityLifecycleService.snapshot.state {
        case .active: return .green
        case .authenticating, .enrolling, .awaitingApproval: return .orange
        case .failed, .revoked: return .red
        case .notConfigured, .stopped: return .secondary
        }
    }

    private var runtimeTint: Color {
        switch store.runtimeService.snapshot.state {
        case .running where store.runtimeService.snapshot.controlledMode && store.runtimeService.snapshot.liveness && store.runtimeService.snapshot.protocolReady:
            return .green
        case .starting, .stopping: return .orange
        case .failed, .degraded, .incompatible: return .red
        default: return .secondary
        }
    }

    private var companionTint: Color {
        store.runtimeService.isCompanionRunning ? .green : .secondary
    }

    private var connectionTint: Color {
        store.mcpCompatibilityState.compatibilityStatus == .compatible && store.tunnelService.snapshot.state == .connected
            ? .green
            : .secondary
    }

    private var readbackTint: Color {
        switch store.engineeringWorkStatus.goalIntent.status {
        case .fresh: return .green
        case .partial, .stale, .ambiguous: return .orange
        case .unavailable, .notProven: return .secondary
        }
    }

    private var readinessTint: Color {
        switch store.productReadiness.state {
        case .ready: return .green
        case .starting: return .orange
        case .degraded: return .red
        default: return .secondary
        }
    }
}

private struct MenuBarSectionTitle: View {
    let title: String

    var body: some View {
        Text(title)
            .font(.caption.weight(.semibold))
            .foregroundStyle(.secondary)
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
