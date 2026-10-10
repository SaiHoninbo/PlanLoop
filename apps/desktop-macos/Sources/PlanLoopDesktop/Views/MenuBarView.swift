import AppKit
import SwiftUI

/// The primary control surface. It projects the single DesktopStore and keeps
/// the everyday actions compact; detailed attention and execution flows live
/// in the floating HUD.
struct MenuBarView: View {
    @ObservedObject var store: DesktopStore
    @ObservedObject private var identityLifecycleService: DesktopIdentityLifecycleService
    let openHUD: () -> Void
    let openSettings: () -> Void
    let openDiagnostics: () -> Void

    init(
        store: DesktopStore,
        openHUD: @escaping () -> Void,
        openSettings: @escaping () -> Void,
        openDiagnostics: @escaping () -> Void,
    ) {
        self.store = store
        self.openHUD = openHUD
        self.openSettings = openSettings
        self.openDiagnostics = openDiagnostics
        _identityLifecycleService = ObservedObject(wrappedValue: store.identityLifecycleService)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                header
                readinessAction

                VStack(alignment: .leading, spacing: 7) {
                    MenuBarSectionTitle(title: "狀態")
                    MenuBarStatusRow(
                        title: "Identity",
                        value: identityLifecycleService.snapshot.state.title,
                        systemImage: "person.crop.circle.badge.checkmark",
                        tint: identityTint,
                    )
                    MenuBarStatusRow(
                        title: "Cloud",
                        value: URL(string: store.configuration.cloudBaseURL)?.host ?? "尚未設定",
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
                        tint: store.runtimeService.isCompanionRunning ? .green : .secondary,
                    )
                    MenuBarStatusRow(
                        title: "MCP / Tunnel",
                        value: "\(store.mcpCompatibilityState.compatibilityStatus.rawValue) · \(store.tunnelService.snapshot.state.title)",
                        systemImage: "network",
                        tint: connectionTint,
                    )
                }

                VStack(alignment: .leading, spacing: 4) {
                    MenuBarSectionTitle(title: "Goal / Intent · 唯讀")
                    Text(store.engineeringWorkStatus.goalIntent.value)
                        .font(.caption)
                        .lineLimit(2)
                        .textSelection(.enabled)
                    Text("\(store.engineeringWorkStatus.goalIntent.status.title) · \(store.engineeringWorkStatus.continuation.title)")
                        .font(.caption2)
                        .foregroundStyle(readbackTint)
                }

                if !store.configuration.roots.isEmpty {
                    MenuBarStatusRow(
                        title: "本機專案",
                        value: store.productReadiness.repositorySummary,
                        systemImage: "folder",
                        tint: .secondary,
                    )
                }

                if !store.notice.isEmpty {
                    Text(store.notice)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                        .fixedSize(horizontal: false, vertical: true)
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

                    Button(action: openHUD) {
                        Label("開啟 HUD", systemImage: "rectangle.topthird.inset.filled")
                    }
                    .buttonStyle(.borderedProminent)
                }
                .controlSize(.small)

                HStack(spacing: 12) {
                    Button("加入專案") { store.addFolders() }
                    Button("設定", action: openSettings)
                    Button("進階診斷", action: openDiagnostics)
                }
                .buttonStyle(.plain)
                .font(.caption)

                HStack {
                    Button("開啟 ChatGPT", action: store.openGPTWebSettings)
                    Spacer()
                    Button("離開") { NSApp.terminate(nil) }
                }
                .buttonStyle(.plain)
                .font(.caption)
            }
            .padding(14)
        }
        .frame(width: 360, height: 500)
        .onAppear {
            store.refreshProductReadiness()
            store.refreshEngineeringWorkStatus()
        }
    }

    private var header: some View {
        HStack(spacing: 9) {
            Image(systemName: store.productReadiness.systemImage)
                .font(.title3)
                .foregroundStyle(readinessTint)
                .frame(width: 30, height: 30)
                .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 9))
            VStack(alignment: .leading, spacing: 1) {
                Text("PlanLoop").font(.headline)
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
        VStack(alignment: .leading, spacing: 7) {
            Text(DesktopProductReadinessPresentation.detail(
                for: store.productReadiness,
                hasPendingEnrollmentApproval: identityLifecycleService.hasPendingEnrollmentApproval,
            ))
            .font(.caption)
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)

            Button(DesktopProductReadinessPresentation.primaryActionTitle(
                for: store.productReadiness,
                hasPendingEnrollmentApproval: identityLifecycleService.hasPendingEnrollmentApproval,
            )) {
                if identityLifecycleService.hasPendingEnrollmentApproval {
                    store.approvePendingEnrollment()
                } else {
                    store.performPrimaryReadinessAction()
                }
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.small)
            .disabled(DesktopProductReadinessPresentation.primaryActionDisabled(
                for: store.productReadiness,
                hasPendingEnrollmentApproval: identityLifecycleService.hasPendingEnrollmentApproval,
            ))
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(10)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 11))
    }

    private var runtimeSummary: String {
        let snapshot = store.runtimeService.snapshot
        guard snapshot.state == .running else { return snapshot.state.title }
        if snapshot.controlledMode && snapshot.liveness && snapshot.protocolReady {
            return "受管就緒 · :\(snapshot.port)"
        }
        return snapshot.controlledMode ? "受管啟動中 · :\(snapshot.port)" : "診斷執行 · :\(snapshot.port)"
    }

    private var companionSummary: String {
        guard store.runtimeService.isCompanionRunning else { return "未啟動" }
        return store.activeCompanionOwnerBinding == nil ? "程序執行中 · 等待 owner binding" : "Cloud owner binding 已讀取"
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
        HStack(spacing: 7) {
            Image(systemName: systemImage).foregroundStyle(tint).frame(width: 15)
            Text(title).foregroundStyle(.secondary)
            Spacer(minLength: 6)
            Text(value).foregroundStyle(tint).lineLimit(1).truncationMode(.middle)
        }
        .font(.caption)
    }
}
