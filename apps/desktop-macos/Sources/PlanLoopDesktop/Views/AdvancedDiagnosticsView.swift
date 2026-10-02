import AppKit
import SwiftUI

struct AdvancedDiagnosticsView: View {
    @ObservedObject var store: DesktopStore
    @ObservedObject private var identityLifecycleService: DesktopIdentityLifecycleService

    init(store: DesktopStore) {
        self.store = store
        _identityLifecycleService = ObservedObject(wrappedValue: store.identityLifecycleService)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                Text("進階診斷")
                    .font(.largeTitle.bold())
                Text("這裡保留低階連線、runtime 與安全狀態，供需要時檢查。")
                    .foregroundStyle(.secondary)

                HStack(alignment: .top, spacing: 16) {
                    RuntimeCard(snapshot: store.runtimeService.snapshot)
                    TunnelCard(
                        snapshot: store.tunnelService.snapshot,
                    ) {
                        store.tunnelService.openEndpoint()
                    }
                }

                IdentityDiagnosticsCard(
                    store: store,
                    identityLifecycleService: identityLifecycleService,
                )

                AuthorityBrokerCard(snapshot: store.authorityBrokerService.snapshot)

                if !store.configuration.roots.isEmpty {
                    RepoMetadataCard(roots: store.configuration.roots)
                }

                CompatibilityCard(state: store.mcpCompatibilityState)

                if !store.runtimeService.logs.isEmpty {
                    LogCard(logs: store.runtimeService.logs)
                }
            }
            .padding(28)
        }
        .background(.windowBackground)
        .safeAreaInset(edge: .bottom) {
            if !store.notice.isEmpty {
                Text(store.notice)
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal)
                    .padding(.vertical, 8)
                    .background(.regularMaterial)
            }
        }
        .navigationTitle("進階診斷")
    }
}

private struct IdentityDiagnosticsCard: View {
    @ObservedObject var store: DesktopStore
    @ObservedObject var identityLifecycleService: DesktopIdentityLifecycleService
    @State private var isConfirmingRepositoryRebind = false

    var body: some View {
        StatusCard(title: "Desktop Identity Lifecycle", systemImage: "person.badge.key") {
            Text("OAuth、device enrollment、Cloud session 與 heartbeat 的詳細狀態。")
                .font(.callout)
                .foregroundStyle(.secondary)
            StatusLine(label: "Cloud base URL", value: store.configuration.cloudBaseURL.isEmpty ? "未設定" : store.configuration.cloudBaseURL, tint: .secondary)
            StatusLine(label: "Organization", value: store.configuration.organizationSlug.isEmpty ? "未設定" : store.configuration.organizationSlug, tint: .secondary)
            StatusLine(label: "Organization ID", value: store.configuration.organizationId.isEmpty ? "未設定" : store.configuration.organizationId, tint: .secondary)
            StatusLine(label: "Workspace ID", value: store.configuration.workspaceId.isEmpty ? "未設定" : store.configuration.workspaceId, tint: .secondary)
            StatusLine(label: "Membership ID", value: store.configuration.membershipId.isEmpty ? "未設定" : store.configuration.membershipId, tint: .secondary)
            StatusLine(label: "Project ref", value: store.configuration.projectRef.isEmpty ? "未設定" : store.configuration.projectRef, tint: .secondary)
            StatusLine(
                label: "Desktop source commit",
                value: store.desktopBuildIdentity?.sourceCommit ?? "NOT_PROVEN",
                tint: store.desktopBuildIdentity == nil ? .orange : .green,
            )
            StatusLine(
                label: "Desktop source tree",
                value: store.desktopBuildIdentity?.sourceTree ?? "NOT_PROVEN",
                tint: store.desktopBuildIdentity == nil ? .orange : .green,
            )
            StatusLine(
                label: "identity",
                value: identityLifecycleService.snapshot.state.title,
                tint: identityLifecycleService.snapshot.state == .active ? .green : .orange,
            )
            Text(identityLifecycleService.snapshot.message)
                .font(.caption)
                .foregroundStyle(.secondary)
            if store.configuration.roots.contains(where: { $0.alias == "planloop" }) {
                Divider()
                Button("重新綁定本機 planloop Repository…") {
                    isConfirmingRepositoryRebind = true
                }
                .disabled(isIdentityLifecycleBusy)
                .confirmationDialog(
                    "更新 Cloud 上此 Mac 的 planloop Repository 位置？",
                    isPresented: $isConfirmingRepositoryRebind,
                    titleVisibility: .visible,
                ) {
                    Button("確認重新綁定") {
                        store.explicitlyRebindConfiguredRepositories()
                    }
                    Button("取消", role: .cancel) {}
                } message: {
                    Text("這是明確的 Cloud declaration 操作。只有 fresh discovery 找到唯一既有 planloop、Desktop lease 與 revisions 有效、remote 和 default branch 完全相符時，才會更新本機路徑位置。一般登入不會執行，也不會建立新 Repository。")
                }
                Text("只更新既有 Repository 在此 Mac 的位置；remote、default branch 與 Repository identity 必須保持一致。")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
    }

    private var isIdentityLifecycleBusy: Bool {
        switch identityLifecycleService.snapshot.state {
        case .authenticating, .enrolling, .awaitingApproval:
            return true
        case .notConfigured, .active, .stopped, .failed, .revoked:
            return false
        }
    }
}

struct AuthorityBrokerCard: View {
    let snapshot: AuthorityBrokerSnapshot

    var body: some View {
        StatusCard(title: "Desktop Authority Broker", systemImage: "lock.rotation") {
            StatusLine(label: "state", value: snapshot.state.title, tint: tint)
            StatusLine(
                label: "active session",
                value: snapshot.activeSessionId.isEmpty ? "未設定" : snapshot.activeSessionId,
                tint: snapshot.activeSessionId.isEmpty ? .secondary : .primary,
            )
            if !snapshot.socketPath.isEmpty {
                StatusLine(label: "private IPC", value: "Desktop-owned Unix socket", tint: .secondary)
            }
            Text(snapshot.message)
                .font(.callout)
                .foregroundStyle(.secondary)
        }
    }

    private var tint: Color {
        switch snapshot.state {
        case .ready: return .green
        case .failed: return .red
        case .starting: return .orange
        default: return .secondary
        }
    }
}

struct RuntimeCard: View {
    let snapshot: RuntimeSnapshot

    var body: some View {
        StatusCard(title: "Local MCP Runtime", systemImage: "shippingbox") {
            StatusLine(label: "process", value: snapshot.state.title, tint: tint(snapshot.state))
            StatusLine(label: "liveness", value: snapshot.liveness ? "PASS" : "NOT_VERIFIED", tint: snapshot.liveness ? .green : .secondary)
            StatusLine(label: "protocol readiness", value: snapshot.protocolReady ? "PASS" : "NOT_VERIFIED", tint: snapshot.protocolReady ? .green : .secondary)
            Text(snapshot.message)
                .font(.callout)
                .foregroundStyle(.secondary)
        }
    }

    private func tint(_ state: RuntimeState) -> Color {
        switch state {
        case .running: return .green
        case .failed, .incompatible: return .red
        case .degraded: return .orange
        default: return .secondary
        }
    }
}

struct TunnelCard: View {
    let snapshot: TunnelSnapshot
    let openEndpoint: () -> Void

    var body: some View {
        StatusCard(title: "Managed transport", systemImage: "network") {
            StatusLine(label: "process", value: snapshot.state.title, tint: tint(snapshot.state))
            StatusLine(label: "reachability", value: snapshot.state.title, tint: tint(snapshot.state))
            if !snapshot.endpoint.isEmpty {
                Button(snapshot.endpoint, action: openEndpoint)
                    .buttonStyle(.link)
                    .lineLimit(1)
            }
            Text(snapshot.message)
                .font(.callout)
                .foregroundStyle(.secondary)
        }
    }

    private func tint(_ state: TunnelState) -> Color {
        switch state {
        case .connected: return .green
        case .failed: return .red
        case .degraded: return .orange
        default: return .secondary
        }
    }

}

struct RepoMetadataCard: View {
    let roots: [RepoRoot]

    var body: some View {
        StatusCard(title: "本機 root mapping", systemImage: "folder.badge.gearshape") {
            ForEach(roots) { root in
                VStack(alignment: .leading, spacing: 3) {
                    Text(root.alias).font(.headline)
                    Text(root.path).font(.caption).foregroundStyle(.secondary)
                }
                if root.id != roots.last?.id { Divider() }
            }
            Text("absolute path 僅留在本機，Desktop 不會上傳 path 或 file content。")
                .font(.caption)
                .foregroundStyle(.secondary)
        }
    }
}

private struct CompatibilityCard: View {
    let state: MCPCompatibilityState

    var body: some View {
        StatusCard(title: "MCP compatibility", systemImage: "checkmark.shield") {
            StatusLine(label: "tool surface", value: state.currentRuntime.map { "\($0.toolCount) readonly tools" } ?? "尚未觀測", tint: .secondary)
            StatusLine(label: "compatibility", value: state.compatibilityStatus.rawValue, tint: state.compatibilityStatus == .compatible ? .green : .orange)
            StatusLine(label: "connector", value: state.connectorSync.title, tint: state.connectorSync == .current ? .green : .orange)
            if let verification = state.lastVerifiedChatGPT {
                StatusLine(label: "readback authority", value: verification.authority, tint: .green)
                StatusLine(label: "readback evidence", value: verification.evidenceId, tint: .green)
                StatusLine(label: "endpoint binding", value: verification.endpointIdentity, tint: .secondary)
            }
            Text(state.recommendation)
                .font(.caption)
                .foregroundStyle(.secondary)
        }
    }
}

struct LogCard: View {
    let logs: String

    var body: some View {
        StatusCard(title: "Runtime diagnostics", systemImage: "text.alignleft") {
            Text(logs)
                .font(.system(.caption, design: .monospaced))
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

struct StatusCard<Content: View>: View {
    let title: String
    let systemImage: String
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label(title, systemImage: systemImage)
                .font(.headline)
            content
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14))
    }
}

struct StatusLine: View {
    let label: String
    let value: String
    let tint: Color

    var body: some View {
        HStack {
            Text(label).foregroundStyle(.secondary)
            Spacer()
            Text(value)
                .foregroundStyle(tint)
                .fontWeight(.semibold)
        }
    }
}

struct MenuBarView: View {
    @ObservedObject var store: DesktopStore
    @ObservedObject private var identityLifecycleService: DesktopIdentityLifecycleService

    init(store: DesktopStore) {
        self.store = store
        _identityLifecycleService = ObservedObject(wrappedValue: store.identityLifecycleService)
    }

    var body: some View {
        Text("PlanLoop：\(menuTitle)")
        Text(store.productReadiness.detail)
            .lineLimit(2)
        Divider()
        Button(menuActionTitle) {
            if identityLifecycleService.hasPendingEnrollmentApproval {
                store.approvePendingEnrollment()
            } else {
                store.performPrimaryReadinessAction()
            }
        }
        .disabled(DesktopProductReadinessPresentation.primaryActionDisabled(
            for: store.productReadiness,
            hasPendingEnrollmentApproval: identityLifecycleService.hasPendingEnrollmentApproval,
        ))
        Divider()
        Button("開啟 PlanLoop Desktop") {
            NSApp.activate(ignoringOtherApps: true)
        }
        Button("開啟 ChatGPT", action: store.openGPTWebSettings)
        Button("離開") { NSApp.terminate(nil) }
    }

    private var menuTitle: String {
        DesktopProductReadinessPresentation.title(
            for: store.productReadiness,
            hasPendingEnrollmentApproval: identityLifecycleService.hasPendingEnrollmentApproval,
        )
    }

    private var menuActionTitle: String {
        DesktopProductReadinessPresentation.primaryActionTitle(
            for: store.productReadiness,
            hasPendingEnrollmentApproval: identityLifecycleService.hasPendingEnrollmentApproval,
        )
    }
}
