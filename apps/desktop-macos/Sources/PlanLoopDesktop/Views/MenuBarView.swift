import AppKit
import SwiftUI

/// The menu bar is the primary quick surface. All status is projected from the
/// app's existing DesktopStore and service snapshots; this view owns no
/// lifecycle, authority, Goal, or runtime state.
struct MenuBarView: View {
    @ObservedObject var store: DesktopStore
    @ObservedObject private var identityLifecycleService: DesktopIdentityLifecycleService
    @Environment(\.openWindow) private var openWindow

    init(store: DesktopStore) {
        self.store = store
        _identityLifecycleService = ObservedObject(wrappedValue: store.identityLifecycleService)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                header
                readinessAction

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

                if !store.notice.isEmpty {
                    Text(store.notice)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(3)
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

                    Button {
                        openWindow(id: "main")
                    } label: {
                        Label("完整工作區", systemImage: "macwindow")
                    }
                    .buttonStyle(.borderedProminent)
                }
                .controlSize(.small)

                HStack {
                    Button("開啟 ChatGPT", action: store.openGPTWebSettings)
                    Spacer()
                    Button("離開") { NSApp.terminate(nil) }
                }
                .buttonStyle(.plain)
                .font(.caption)
            }
            .padding(16)
        }
        .frame(width: 360, height: 500)
        .onAppear {
            store.refreshProductReadiness()
            store.refreshEngineeringWorkStatus()
        }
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

    private var actionTitle: String {
        DesktopProductReadinessPresentation.primaryActionTitle(
            for: store.productReadiness,
            hasPendingEnrollmentApproval: identityLifecycleService.hasPendingEnrollmentApproval,
        )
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
