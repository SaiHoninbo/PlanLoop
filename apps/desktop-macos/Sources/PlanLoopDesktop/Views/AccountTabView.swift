import CodexUsageStatusCore
import SwiftUI

struct AccountTabView: View {
    @ObservedObject var store: DesktopStore
    @ObservedObject var usageProjection: CodexUsageProjectionProvider
    @ObservedObject private var identityService: DesktopIdentityLifecycleService
    let onOpenCloud: () -> Void
    let isIsolatedUIValidation: Bool

    init(store: DesktopStore, usageProjection: CodexUsageProjectionProvider, onOpenCloud: @escaping () -> Void,
         isIsolatedUIValidation: Bool = false) {
        self.store = store
        self.usageProjection = usageProjection
        self.onOpenCloud = onOpenCloud
        self.isIsolatedUIValidation = isIsolatedUIValidation
        _identityService = ObservedObject(wrappedValue: store.identityLifecycleService)
    }

    private var usage: DesktopUsagePresentation {
        DesktopUsagePresentation(snapshot: usageProjection.snapshot.accountQuotaSnapshot)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                HStack(alignment: .top) {
                    DesktopPageHeading(
                        title: "帳號",
                        english: "Account",
                        subtitle: "查看身分、方案與連線狀態",
                        symbol: "person.crop.circle",
                    )
                    Spacer()
                    Button(action: onOpenCloud) {
                        Label("前往 PlanLoop Cloud", systemImage: "arrow.up.right.square")
                    }
                    .disabled(isIsolatedUIValidation)
                    .accessibilityIdentifier("planloop.account.open-cloud")
                }

                DesktopCard {
                    VStack(alignment: .leading, spacing: 16) {
                        HStack(spacing: 12) {
                            Image(systemName: "person.crop.circle.fill")
                                .font(.system(size: 24))
                                .foregroundStyle(.white)
                                .frame(width: 46, height: 46)
                                .background(Color.green.opacity(0.65), in: RoundedRectangle(cornerRadius: 11))
                            VStack(alignment: .leading, spacing: 2) {
                                Text("Codex 帳號（目前使用中）").font(.headline)
                                Text("Codex Account · Active").font(.caption).foregroundStyle(DesktopPalette.muted)
                            }
                            Spacer()
                            DesktopStatusPill(title: usage.health, color: usage.isCurrent ? DesktopPalette.success : DesktopPalette.warning)
                            Button("切換帳號") {}
                                .disabled(true)
                                .help("目前 Codex Usage 連線未提供帳號切換介面。")
                            Button("管理帳號") {}
                                .disabled(true)
                                .help("目前 Codex Usage 連線未提供帳號管理介面。")
                        }
                        Divider()
                        HStack(alignment: .top, spacing: 16) {
                            AccountDetail(title: "帳號名稱", value: usage.account)
                            Divider().frame(height: 42)
                            AccountDetail(title: "方案", value: usage.plan)
                            Divider().frame(height: 42)
                            AccountDetail(title: "用量週期", value: usage.window)
                            Divider().frame(height: 42)
                            AccountDetail(title: "重置時間", value: usage.reset)
                            Divider().frame(height: 42)
                            AccountDetail(title: "重置額度", value: usage.resetCredits)
                        }
                    }
                    .padding(17)
                }
                .accessibilityIdentifier("planloop.account.codex")

                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("其他帳號").font(.headline)
                        Text("Other Accounts").font(.caption).foregroundStyle(DesktopPalette.muted)
                    }
                    Spacer()
                    Button("新增帳號") {}.disabled(true)
                    Button("重新整理") {}.disabled(true)
                }

                DesktopCard {
                    HStack(spacing: 12) {
                        Image(systemName: "person.2")
                            .font(.title3)
                            .foregroundStyle(DesktopPalette.muted)
                        VStack(alignment: .leading, spacing: 4) {
                            Text("尚未取得其他帳號清單").font(.callout.weight(.medium))
                            Text("目前連線只提供目前帳號的唯讀狀態。")
                                .font(.caption).foregroundStyle(DesktopPalette.muted)
                        }
                        Spacer()
                    }
                    .padding(16)
                }

                VStack(alignment: .leading, spacing: 3) {
                    Text("連線與身分").font(.headline)
                    Text("Connections & Identity").font(.caption).foregroundStyle(DesktopPalette.muted)
                }
                HStack(alignment: .top, spacing: 10) {
                    AccountConnectionCard(
                        icon: "p.square.fill", title: "PlanLoop 帳號", subtitle: "PlanLoop Account",
                        status: identityService.snapshot.state == .active ? "已連線" : "尚未連線",
                        isReady: identityService.snapshot.state == .active,
                    ) {
                        if identityService.snapshot.state == .active {
                            Button("登出並停止", role: .destructive) { store.signOutIdentity() }
                                .disabled(isIsolatedUIValidation)
                        } else {
                            Button("登入") { store.startIdentityLifecycle() }
                                .disabled(isIsolatedUIValidation)
                        }
                    }
                    AccountConnectionCard(
                        icon: "bubble.left.and.bubble.right", title: "ChatGPT Web Plugin", subtitle: "ChatGPT Web Plugin",
                        status: store.mcpCompatibilityState.connectorSync == .current ? "已驗證" : "尚未驗證",
                        isReady: store.mcpCompatibilityState.connectorSync == .current,
                    ) {
                        Button("開啟 ChatGPT", action: store.openGPTWebSettings)
                            .disabled(isIsolatedUIValidation)
                    }
                    AccountConnectionCard(
                        icon: "laptopcomputer", title: "此 Mac", subtitle: "This Mac",
                        status: identityService.snapshot.state == .active && !identityService.snapshot.deviceId.isEmpty ? "已綁定" : "尚未確認",
                        isReady: identityService.snapshot.state == .active && !identityService.snapshot.deviceId.isEmpty,
                    ) {
                        if identityService.hasPendingEnrollmentApproval {
                            Button("核准此 Mac") { store.approvePendingEnrollment() }
                                .disabled(identityService.isApprovingPendingEnrollment || isIsolatedUIValidation)
                        }
                    }
                }
            }
            .padding(20)
        }
        .accessibilityIdentifier("planloop.account")
    }
}

private struct AccountDetail: View {
    let title: String
    let value: String
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.caption).foregroundStyle(DesktopPalette.muted)
            Text(value).font(.callout.weight(.semibold)).lineLimit(2).textSelection(.enabled)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct AccountConnectionCard<Action: View>: View {
    let icon: String
    let title: String
    let subtitle: String
    let status: String
    let isReady: Bool
    let action: Action

    init(
        icon: String, title: String, subtitle: String, status: String, isReady: Bool,
        @ViewBuilder action: () -> Action,
    ) {
        self.icon = icon
        self.title = title
        self.subtitle = subtitle
        self.status = status
        self.isReady = isReady
        self.action = action()
    }

    var body: some View {
        DesktopCard {
            VStack(alignment: .leading, spacing: 10) {
                HStack(alignment: .top, spacing: 10) {
                    Image(systemName: icon).font(.title2).frame(width: 28)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(title).font(.callout.weight(.semibold)).lineLimit(1)
                        Text(subtitle).font(.caption2).foregroundStyle(DesktopPalette.muted).lineLimit(1)
                    }
                }
                HStack {
                    Label(status, systemImage: isReady ? "checkmark.circle.fill" : "circle.dotted")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(isReady ? DesktopPalette.success : DesktopPalette.muted)
                    Spacer(minLength: 0)
                    action.controlSize(.small)
                }
            }
            .padding(14)
        }
    }
}
