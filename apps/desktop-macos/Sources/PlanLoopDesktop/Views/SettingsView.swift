import AppKit
import SwiftUI

struct SettingsView: View {
    @ObservedObject var store: DesktopStore
    @Environment(\.openWindow) private var openWindow

    var body: some View {
        Form {
            Section("此 Mac") {
                SettingsStatusRow(
                    title: "連線狀態",
                    value: identitySummary,
                    tint: store.identityLifecycleService.snapshot.state == .active ? .green : .orange,
                )
                Button("登入 PlanLoop") { store.startIdentityLifecycle() }
                    .disabled(store.identityLifecycleService.hasPendingEnrollmentApproval || store.identityLifecycleService.isApprovingPendingEnrollment)
                if store.identityLifecycleService.hasPendingEnrollmentApproval {
                    Button("核准此 Mac") { store.approvePendingEnrollment() }
                        .disabled(store.identityLifecycleService.isApprovingPendingEnrollment)
                }
                Button("登出並停止", role: .destructive) { store.signOutIdentity() }
                    .buttonStyle(.bordered)
            }

            Section("ChatGPT") {
                Text("在 ChatGPT 的 Apps 設定中連接 PlanLoop，完成 connector 設定與驗證。")
                    .foregroundStyle(.secondary)
                SettingsStatusRow(
                    title: "狀態",
                    value: store.productReadiness.chatGPTSummary,
                    tint: .secondary,
                )
                Button("開啟 ChatGPT", action: store.openGPTWebSettings)
            }

            Section("Google 帳號") {
                SettingsStatusRow(
                    title: "planloop",
                    value: store.googleAccountAuthorizationService.snapshot.status.title,
                    tint: store.googleAccountAuthorizationService.snapshot.status == .authorized ? .green : .orange,
                )
                if !store.googleAccountAuthorizationService.snapshot.accountEmail.isEmpty {
                    Text(store.googleAccountAuthorizationService.snapshot.accountEmail)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .textSelection(.enabled)
                }
                Text("授權只在 Desktop 完成；Google token 會留在 Keychain，MCP 只收到 token-free capability readback。")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Button("授權 Google 帳號") { store.authorizeGoogleAccount() }
                    .disabled(store.identityLifecycleService.snapshot.state != .active || store.googleAccountAuthorizationService.snapshot.status == .authorizing)
            }

            Section("專案") {
                SettingsStatusRow(
                    title: "已加入",
                    value: store.productReadiness.repositorySummary,
                    tint: .secondary,
                )
                ForEach(store.configuration.roots) { root in
                    HStack(alignment: .top) {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(root.alias).font(.headline)
                            Text(root.path)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .lineLimit(2)
                                .textSelection(.enabled)
                        }
                        Spacer()
                        Button("移除", role: .destructive) {
                            store.selectedRootID = root.id
                            store.removeSelectedRoot()
                        }
                        .buttonStyle(.borderless)
                    }
                }
                Button {
                    store.addFolders()
                } label: {
                    Label("加入本機專案…", systemImage: "folder.badge.plus")
                }
            }

            Section("進階診斷") {
                Text("低階連線與安全資訊集中在這裡，不影響日常操作。")
                    .foregroundStyle(.secondary)
                Button("開啟進階診斷") {
                    NSApp.activate(ignoringOtherApps: true)
                    openWindow(id: "diagnostics")
                }
            }
        }
        .formStyle(.grouped)
        .padding(24)
        .navigationTitle("設定")
    }

    private var identitySummary: String {
        switch store.identityLifecycleService.snapshot.state {
        case .active: return "已連線"
        case .awaitingApproval: return "等待核准"
        case .authenticating, .enrolling: return "正在連線"
        case .failed, .revoked: return "需要重新連線"
        default: return "尚未連線"
        }
    }
}

private struct SettingsStatusRow: View {
    let title: String
    let value: String
    let tint: Color

    var body: some View {
        HStack {
            Text(title).foregroundStyle(.secondary)
            Spacer()
            Text(value).fontWeight(.semibold).foregroundStyle(tint)
        }
    }
}
