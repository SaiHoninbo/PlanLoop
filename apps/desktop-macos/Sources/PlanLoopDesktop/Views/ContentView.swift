import SwiftUI

struct ContentView: View {
    @ObservedObject var store: DesktopStore

    var body: some View {
        NavigationSplitView {
            SidebarView(store: store)
        } detail: {
            DetailView(store: store)
        }
        .toolbar {
            ToolbarItemGroup {
                Button {
                    store.addFolders()
                } label: {
                    Label("加入 repo", systemImage: "folder.badge.plus")
                }

                Button {
                    store.startEverything()
                } label: {
                    Label("建立 Repo authority", systemImage: "checkmark.shield")
                }
                .disabled(store.configuration.roots.isEmpty)

                Button {
                    store.stopEverything()
                } label: {
                    Label("停止", systemImage: "stop.fill")
                }
            }
        }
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
        .sheet(
            isPresented: Binding(
                get: { store.currentPendingRepositorySelection != nil },
                set: { presented in
                    if !presented { store.cancelCurrentRepositorySelection() }
                }
            )
        ) {
            if let selection = store.currentPendingRepositorySelection {
                RepositoryAliasConfirmationView(store: store, selection: selection)
                    .id(selection.id)
            }
        }
    }
}

private struct RepositoryAliasConfirmationView: View {
    @ObservedObject var store: DesktopStore
    let selection: DesktopStore.PendingRepositorySelection
    @State private var selectedAlias = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            Text("確認 Repo authority alias")
                .font(.title2.bold())
            Text(selection.displayName)
                .font(.headline)
            Text(selection.path)
                .font(.caption)
                .foregroundStyle(.secondary)
                .textSelection(.enabled)
            Text("資料夾名稱不會自動成為 authority。請明確選擇 Cloud 使用的 canonical alias。")
                .font(.callout)
                .foregroundStyle(.secondary)

            Picker("Canonical alias", selection: $selectedAlias) {
                Text("請選擇…").tag("")
                ForEach(store.availableRepositoryAliases, id: \.self) { alias in
                    Text(alias).tag(alias)
                }
            }

            HStack {
                Button("取消") { store.cancelCurrentRepositorySelection() }
                Spacer()
                Button("確認並加入") {
                    store.confirmCurrentRepositorySelection(alias: selectedAlias)
                }
                .buttonStyle(.borderedProminent)
                .disabled(selectedAlias.isEmpty)
            }
        }
        .padding(24)
        .frame(minWidth: 520)
    }
}

struct SidebarView: View {
    @ObservedObject var store: DesktopStore

    var body: some View {
        List(selection: $store.selectedRootID) {
            Section("本地 repos") {
                ForEach(store.configuration.roots) { root in
                    VStack(alignment: .leading, spacing: 3) {
                        Label(root.alias, systemImage: "folder")
                        Text(root.path)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                    .tag(root.id)
                    .contextMenu {
                        Button("僅移除本機設定") { store.selectedRootID = root.id; store.removeSelectedRoot() }
                    }
                }
            }

            Section("控制") {
                Button {
                    store.startEverything()
                } label: {
                    Label("建立 Repo authority", systemImage: "checkmark.shield")
                }
                .disabled(store.configuration.roots.isEmpty)

                Button {
                    store.stopEverything()
                } label: {
                    Label("停止 authority lifecycle", systemImage: "stop.circle")
                }
            }

            Section("設定") {
                NavigationLink {
                    SettingsView(store: store)
                } label: {
                    Label("連線與授權", systemImage: "gearshape")
                }
            }
        }
        .listStyle(.sidebar)
        .navigationTitle("PlanLoop")
        .frame(minWidth: 250)
    }
}

struct DetailView: View {
    @ObservedObject var store: DesktopStore

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                HStack(alignment: .firstTextBaseline) {
                    VStack(alignment: .leading, spacing: 5) {
                        Text("PlanLoop")
                            .font(.largeTitle.bold())
                        Text("你的本機開發入口")
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    Label(store.productReadiness.title, systemImage: store.productReadiness.systemImage)
                        .foregroundStyle(readinessTint)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .background(.regularMaterial, in: Capsule())
                }

                ProductReadinessCard(
                    snapshot: store.productReadiness,
                    primaryAction: store.performPrimaryReadinessAction,
                    openDetails: { store.notice = "進階狀態與診斷保留在下方，供需要時檢查。" },
                )

                HStack(alignment: .top, spacing: 16) {
                    RuntimeCard(snapshot: store.runtimeService.snapshot)
                    TunnelCard(snapshot: store.tunnelService.snapshot, tokenConfigured: store.tunnelService.tokenConfigured) {
                        store.tunnelService.openEndpoint()
                    }
                }

                AuthorizationCard(
                    accessState: store.tunnelService.snapshot.accessState,
                    gptState: store.gptWebAuthorizationState,
                    openGPTWebSettings: store.openGPTWebSettings,
                    markGPTWebConfigured: store.markGPTWebConfigured,
                )

                AuthorityBrokerCard(snapshot: store.authorityBrokerService.snapshot)

                if !store.configuration.roots.isEmpty {
                    RepoMetadataCard(roots: store.configuration.roots)
                } else {
                    ContentUnavailableView(
                        "尚未選擇本地 repo",
                        systemImage: "folder.badge.questionmark",
                        description: Text("使用工具列的「加入 repo」，再建立 Repo authority。")
                    )
                }

                if !store.runtimeService.logs.isEmpty {
                    LogCard(logs: store.runtimeService.logs)
                }
            }
            .padding(28)
        }
        .background(.windowBackground)
        .onAppear { store.refreshProductReadiness() }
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

private struct ProductReadinessCard: View {
    let snapshot: DesktopProductReadinessSnapshot
    let primaryAction: () -> Void
    let openDetails: () -> Void

    var body: some View {
        StatusCard(title: snapshot.title, systemImage: snapshot.systemImage) {
            Text(snapshot.detail)
                .font(.title3)
                .foregroundStyle(.primary)
                .fixedSize(horizontal: false, vertical: true)

            HStack(spacing: 12) {
                Button(snapshot.primaryActionTitle, action: primaryAction)
                    .buttonStyle(.borderedProminent)
                    .disabled(snapshot.state == .starting)
                Button("詳細狀態", action: openDetails)
                    .buttonStyle(.bordered)
            }

            Divider()
            ReadinessSummaryRow(label: "專案", value: snapshot.repositorySummary)
            ReadinessSummaryRow(label: "ChatGPT", value: snapshot.chatGPTSummary)
            ReadinessSummaryRow(label: "MCP", value: snapshot.mcpSummary)
            ReadinessSummaryRow(label: "相容性", value: snapshot.compatibilitySummary)
            ReadinessSummaryRow(label: "Connector", value: snapshot.connectorSyncSummary)
        }
    }
}

private struct ReadinessSummaryRow: View {
    let label: String
    let value: String

    var body: some View {
        HStack {
            Text(label)
                .foregroundStyle(.secondary)
            Spacer()
            Text(value)
                .fontWeight(.semibold)
                .multilineTextAlignment(.trailing)
        }
    }
}

struct AuthorityBrokerCard: View {
    let snapshot: AuthorityBrokerSnapshot

    var body: some View {
        StatusCard(title: "Desktop Authority Broker", systemImage: "lock.rotation") {
            StatusLine(label: "state", value: snapshot.state.title, tint: tint)
            StatusLine(label: "active session", value: snapshot.activeSessionId.isEmpty ? "未設定" : snapshot.activeSessionId, tint: snapshot.activeSessionId.isEmpty ? .secondary : .primary)
            if !snapshot.socketPath.isEmpty {
                StatusLine(label: "private IPC", value: "Desktop-owned Unix socket", tint: .secondary)
            }
            Text(snapshot.message)
                .font(.callout)
                .foregroundStyle(.secondary)
                .padding(.top, 4)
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
                .padding(.top, 4)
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
    let tokenConfigured: Bool
    let openEndpoint: () -> Void

    var body: some View {
        StatusCard(title: "Cloudflare Tunnel", systemImage: "network") {
            StatusLine(label: "process", value: snapshot.state.title, tint: tint(snapshot.state))
            StatusLine(label: "edge", value: snapshot.accessState.title, tint: tint(snapshot.accessState))
            StatusLine(label: "token", value: tokenConfigured ? "Keychain 已設定" : "未設定", tint: tokenConfigured ? .green : .orange)
            if !snapshot.endpoint.isEmpty {
                Button(snapshot.endpoint) { openEndpoint() }
                    .buttonStyle(.link)
                    .lineLimit(1)
            }
            Text(snapshot.message)
                .font(.callout)
                .foregroundStyle(.secondary)
                .padding(.top, 4)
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

    private func tint(_ state: AccessState) -> Color {
        switch state {
        case .authorized: return .green
        case .authenticationRequired: return .orange
        case .failed: return .red
        default: return .secondary
        }
    }
}

struct AuthorizationCard: View {
    let accessState: AccessState
    let gptState: GPTWebAuthorizationState
    let openGPTWebSettings: () -> Void
    let markGPTWebConfigured: () -> Void

    var body: some View {
        StatusCard(title: "授權分層", systemImage: "lock.shield") {
            Text("Cloudflare Tunnel 只提供 reachability；GPT Web app 還需要在 ChatGPT Settings → Apps 中另外連接、授權與 Scan Tools。")
                .font(.callout)
                .foregroundStyle(.secondary)
            Divider()
            StatusLine(label: "Cloudflare Access", value: accessState.title, tint: accessTint)
            StatusLine(label: "GPT Web PlanLoop app", value: gptState.title, tint: gptState == .configuredUnknown ? .orange : .secondary)
            HStack {
                Button("開啟 GPT Web") { openGPTWebSettings() }
                Button("記錄已完成人工設定") { markGPTWebConfigured() }
                    .buttonStyle(.bordered)
            }
            Text("人工標記不是授權證據；仍須在 GPT Web 實際通過 OAuth／Access、Scan Tools 與 readonly tool 呼叫。")
                .font(.caption)
                .foregroundStyle(.secondary)
        }
    }

    private var accessTint: Color {
        switch accessState {
        case .authorized: return .green
        case .authenticationRequired: return .orange
        case .failed: return .red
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
            Text(label)
                .foregroundStyle(.secondary)
            Spacer()
            Text(value)
                .foregroundStyle(tint)
                .fontWeight(.semibold)
        }
    }
}

struct MenuBarView: View {
    @ObservedObject var store: DesktopStore

    var body: some View {
        Text("PlanLoop：\(store.productReadiness.title)")
        Text(store.productReadiness.detail)
            .lineLimit(2)
        Divider()
        Button(store.productReadiness.primaryActionTitle) { store.performPrimaryReadinessAction() }
            .disabled(store.productReadiness.state == .starting)
        Button("停止 authority lifecycle") { store.stopEverything() }
        Divider()
        Button("開啟 PlanLoop Desktop") {
            NSApp.activate(ignoringOtherApps: true)
        }
        Button("開啟 GPT Web App 設定") { store.openGPTWebSettings() }
        Button("離開") { NSApp.terminate(nil) }
    }
}
