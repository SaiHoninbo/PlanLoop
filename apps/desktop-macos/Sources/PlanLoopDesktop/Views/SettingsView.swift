import SwiftUI

struct SettingsView: View {
    @ObservedObject var store: DesktopStore
    @ObservedObject private var identityLifecycleService: DesktopIdentityLifecycleService
    @State private var tunnelToken = ""

    init(store: DesktopStore) {
        self.store = store
        _identityLifecycleService = ObservedObject(wrappedValue: store.identityLifecycleService)
    }

    var body: some View {
        Form {
            Section("Cloudflare Tunnel") {
                Text("正式 Desktop lane：planloop-tunnel → local 127.0.0.1:8788")
                    .font(.headline)
                Text("請貼上 planloop-tunnel 的 connector token；暫時的 mcp-local .command 使用另一條 127.0.0.1:8787 lane。")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                TextField("Hostname", text: $store.configuration.tunnelHostname)
                    .textFieldStyle(.roundedBorder)
                Text("Endpoint: https://\(store.configuration.tunnelHostname)/mcp")
                    .font(.caption)
                    .foregroundStyle(.secondary)

                SecureField("貼上 planloop-tunnel token（只保存於 Keychain）", text: $tunnelToken)
                    .textFieldStyle(.roundedBorder)
                HStack {
                    Button("保存 token") {
                        store.saveCloudflareToken(tunnelToken)
                        tunnelToken = ""
                    }
                    Button("移除 token", role: .destructive) {
                        store.removeCloudflareToken()
                    }
                }
                Text("token 只由 Desktop 用來啟動 bundled cloudflared，不會寫入 Repo、Cloud 或 GPT Web。")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            Section("GPT Web PlanLoop app") {
                Text("GPT Web 需要另外在 Settings → Apps 連接 MCP app、完成 Cloudflare Access／OAuth，並執行 Scan Tools。Tunnel 成功不等於 GPT Web 已授權。")
                    .foregroundStyle(.secondary)
                Button("開啟 GPT Web") { store.openGPTWebSettings() }
            }

            Section("Desktop Identity Lifecycle") {
                Text("OAuth、device enrollment、Cloud session 與 heartbeat 由 Desktop lifecycle 串接；device ID 與 session ID 只接受 Cloud 回應，不由人工作業輸入。")
                    .foregroundStyle(.secondary)
                TextField("Cloud base URL（HTTPS）", text: $store.configuration.cloudBaseURL)
                    .textFieldStyle(.roundedBorder)
                TextField("Organization slug", text: $store.configuration.organizationSlug)
                    .textFieldStyle(.roundedBorder)
                TextField("Organization ID", text: $store.configuration.organizationId)
                    .textFieldStyle(.roundedBorder)
                TextField("Workspace ID", text: $store.configuration.workspaceId)
                    .textFieldStyle(.roundedBorder)
                TextField("Membership ID", text: $store.configuration.membershipId)
                    .textFieldStyle(.roundedBorder)
                TextField("Project ref", text: $store.configuration.projectRef)
                    .textFieldStyle(.roundedBorder)
                StatusLine(
                    label: "identity",
                    value: store.identityLifecycleService.snapshot.state.title,
                    tint: store.identityLifecycleService.snapshot.state == .active ? .green : .orange,
                )
                HStack {
                    Button("登入並建立 authority") { store.startIdentityLifecycle() }
                        .disabled(identityLifecycleService.hasPendingEnrollmentApproval || identityLifecycleService.isApprovingPendingEnrollment)
                    Button("登出並停止 authority", role: .destructive) { store.signOutIdentity() }
                        .buttonStyle(.bordered)
                }
                if identityLifecycleService.hasPendingEnrollmentApproval {
                    Button("核准此裝置 enrollment") {
                        store.approvePendingEnrollment()
                    }
                    .disabled(identityLifecycleService.isApprovingPendingEnrollment)
                    Text("需 workspace owner／admin；只透過既有 Cloud approval route，不會重新登入或讀取 Keychain。")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Text(store.identityLifecycleService.snapshot.message)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Text("Cloud response 未確認 ACTIVE 前，heartbeat 與 broker 都保持停止；IPC caller 不能切換 Desktop 綁定的 session。")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            Section("Desktop Authority Broker") {
                StatusLine(
                    label: "broker",
                    value: store.authorityBrokerService.snapshot.state.title,
                    tint: store.authorityBrokerService.snapshot.state == .ready ? .green : .orange,
                )
                Text(store.authorityBrokerService.snapshot.message)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            Section("安全邊界") {
                Label("Local MCP runtime 只提供 readonly filesystem tools", systemImage: "checkmark.shield")
                Label("Cloudflare Tunnel 是 reachability layer，不是 authorization proof", systemImage: "checkmark.shield")
                Label("absolute local path 與 file content 僅留在本機", systemImage: "checkmark.shield")
                Label("PlanLoop Desktop 不提供 remote runtime control", systemImage: "checkmark.shield")
            }
        }
        .formStyle(.grouped)
        .padding(24)
        .navigationTitle("連線與授權")
    }
}
