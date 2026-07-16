import SwiftUI

struct SettingsView: View {
    @ObservedObject var store: DesktopStore
    @State private var tunnelToken = ""

    var body: some View {
        Form {
            Section("Cloudflare Tunnel") {
                TextField("Hostname", text: $store.configuration.tunnelHostname)
                    .textFieldStyle(.roundedBorder)
                Text("Endpoint: https://\(store.configuration.tunnelHostname)/mcp")
                    .font(.caption)
                    .foregroundStyle(.secondary)

                SecureField("貼上 tunnel token（只保存於 Keychain）", text: $tunnelToken)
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
