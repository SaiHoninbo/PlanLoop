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
                    Label("啟動", systemImage: "play.fill")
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
                        Button("移除") { store.selectedRootID = root.id; store.removeSelectedRoot() }
                    }
                }
            }

            Section("控制") {
                Button {
                    store.startEverything()
                } label: {
                    Label("啟動 runtime + tunnel", systemImage: "play.circle")
                }
                .disabled(store.configuration.roots.isEmpty)

                Button {
                    store.stopEverything()
                } label: {
                    Label("停止 runtime + tunnel", systemImage: "stop.circle")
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
                        Text("本機 readonly workspace")
                            .font(.largeTitle.bold())
                        Text("Desktop 管理本機 process；Cloudflare 提供 edge reachability；授權狀態分開顯示。")
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    readinessBadge
                }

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
                        description: Text("使用工具列的「加入 repo」，再啟動 runtime。")
                    )
                }

                if !store.runtimeService.logs.isEmpty {
                    LogCard(logs: store.runtimeService.logs)
                }
            }
            .padding(28)
        }
        .background(.windowBackground)
    }

    private var readinessBadge: some View {
        let ready = store.runtimeService.snapshot.protocolReady && store.tunnelService.snapshot.state == .connected
        return Label(
            ready ? "MCP 可用" : "尚未 Ready",
            systemImage: ready ? "checkmark.seal.fill" : "exclamationmark.triangle",
        )
        .foregroundStyle(ready ? .green : .orange)
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(.regularMaterial, in: Capsule())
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
        Text(store.runtimeService.snapshot.protocolReady ? "MCP Ready" : "MCP Not Ready")
        Text(store.tunnelService.snapshot.state == .connected ? "Tunnel Connected" : "Tunnel Not Connected")
        Divider()
        Button("啟動 runtime + tunnel") { store.startEverything() }
            .disabled(store.configuration.roots.isEmpty)
        Button("停止 runtime + tunnel") { store.stopEverything() }
        Divider()
        Button("開啟 PlanLoop Desktop") {
            NSApp.activate(ignoringOtherApps: true)
        }
        Button("開啟 GPT Web App 設定") { store.openGPTWebSettings() }
        Button("離開") { NSApp.terminate(nil) }
    }
}
