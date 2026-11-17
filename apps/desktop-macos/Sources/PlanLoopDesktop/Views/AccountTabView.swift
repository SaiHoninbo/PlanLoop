import SwiftUI

struct AccountTabView: View {
    @ObservedObject var store: DesktopStore
    @ObservedObject private var identityLifecycleService: DesktopIdentityLifecycleService

    init(store: DesktopStore) {
        self.store = store
        _identityLifecycleService = ObservedObject(wrappedValue: store.identityLifecycleService)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                StatusCard(title: "PlanLoop 帳號", systemImage: "person.crop.circle") {
                    HStack {
                        Text("Cloud 身分")
                            .foregroundStyle(.secondary)
                        Spacer()
                        Text(identitySummary)
                            .fontWeight(.semibold)
                            .foregroundStyle(identityLifecycleService.snapshot.state == .active ? .green : .orange)
                    }
                    Text(identityLifecycleService.snapshot.message)
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        if !store.configuration.organizationSlug.isEmpty {
                            AccountValueRow(label: "Organization", value: store.configuration.organizationSlug)
                        }
                        if !store.configuration.workspaceId.isEmpty {
                            AccountValueRow(label: "Workspace", value: store.configuration.workspaceId)
                        }
                        if !store.configuration.membershipId.isEmpty {
                            AccountValueRow(label: "Membership", value: store.configuration.membershipId)
                        }
                        Button("登入 PlanLoop") { store.startIdentityLifecycle() }
                            .disabled(identityLifecycleService.hasPendingEnrollmentApproval || identityLifecycleService.isApprovingPendingEnrollment)
                        if identityLifecycleService.hasPendingEnrollmentApproval {
                            Button("核准此 Mac") { store.approvePendingEnrollment() }
                                .disabled(identityLifecycleService.isApprovingPendingEnrollment)
                        }
                        Button("登出並停止", role: .destructive) { store.signOutIdentity() }
                            .buttonStyle(.bordered)
                }

                StatusCard(title: "ChatGPT 連線", systemImage: "bubble.left.and.bubble.right") {
                    Text("在 ChatGPT 的 Apps 設定中連接 PlanLoop，完成 connector 設定與驗證。")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                    AccountValueRow(label: "狀態", value: store.productReadiness.chatGPTSummary)
                    Button("開啟 ChatGPT", action: store.openGPTWebSettings)
                }

                StatusCard(title: "Google 帳號", systemImage: "person.crop.circle.badge.checkmark") {
                    AccountValueRow(
                        label: "planloop",
                        value: store.googleAccountAuthorizationService.snapshot.status.title,
                    )
                    if !store.googleAccountAuthorizationService.snapshot.accountEmail.isEmpty {
                        Text(store.googleAccountAuthorizationService.snapshot.accountEmail)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .textSelection(.enabled)
                    }
                    Text("Google token 只保存在 Keychain；MCP 只取得不含 token 的能力讀回。")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    Button("授權 Google 帳號") { store.authorizeGoogleAccount() }
                        .disabled(
                            identityLifecycleService.snapshot.state != .active ||
                            store.googleAccountAuthorizationService.snapshot.status == .authorizing
                        )
                }
                .padding(14)
            }
        }
        .accessibilityIdentifier("planloop.account-tab")
    }

    private var identitySummary: String {
        switch identityLifecycleService.snapshot.state {
        case .active: return "已連線"
        case .awaitingApproval: return "等待核准"
        case .authenticating, .enrolling: return "正在連線"
        case .failed, .revoked: return "需要重新連線"
        default: return "尚未連線"
        }
    }
}

private struct AccountValueRow: View {
    let label: String
    let value: String

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(label).foregroundStyle(.secondary)
            Spacer()
            Text(value)
                .fontWeight(.semibold)
                .multilineTextAlignment(.trailing)
                .textSelection(.enabled)
        }
    }
}
