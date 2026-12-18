import CodexUsageStatusCore
import SwiftUI

struct AccountTabView: View {
    @ObservedObject var store: DesktopStore
    @ObservedObject var usageProjection: CodexUsageProjectionProvider
    @ObservedObject private var identityService: DesktopIdentityLifecycleService
    @ObservedObject private var tunnelService: CloudflareTunnelService
    let onOpenCloud: () -> Void
    let onOpenRepository: () -> Void
    let isIsolatedUIValidation: Bool

    init(store: DesktopStore, usageProjection: CodexUsageProjectionProvider, onOpenCloud: @escaping () -> Void,
         onOpenRepository: @escaping () -> Void,
         isIsolatedUIValidation: Bool = false) {
        self.store = store
        self.usageProjection = usageProjection
        self.onOpenCloud = onOpenCloud
        self.onOpenRepository = onOpenRepository
        self.isIsolatedUIValidation = isIsolatedUIValidation
        _identityService = ObservedObject(wrappedValue: store.identityLifecycleService)
        _tunnelService = ObservedObject(wrappedValue: store.tunnelService)
    }

    private var usage: DesktopUsagePresentation {
        DesktopUsagePresentation(snapshot: usageProjection.snapshot.accountQuotaSnapshot)
    }

    var body: some View {
        let identity = identityService.snapshot
        let deviceIsBound = identity.state == .active && !identity.deviceId.isEmpty
        let isAwaitingFirstWork = identity.state == .awaitingFirstWork
        let deviceIsRegistered = isAwaitingFirstWork && !identity.deviceId.isEmpty
        let hasPendingEnrollment = identityService.hasPendingEnrollmentApproval
        let deviceStatus = switch identity.state {
        case .active where deviceIsBound: "已綁定"
        case .awaitingFirstWork where deviceIsRegistered: "已註冊"
        case .awaitingFirstWork where identityService.isRegisteringFirstWorkDevice: "註冊中"
        case .awaitingFirstWork where hasPendingEnrollment: "等待核准"
        case .awaitingFirstWork, .enrolling: "尚未完成註冊"
        case .awaitingApproval: "等待核准"
        default: "尚未確認"
        }
        let tunnelIsConnected = tunnelService.snapshot.state == .connected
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
                                Text(usage.accountHeading).font(.headline)
                                Text("Codex Account").font(.caption).foregroundStyle(DesktopPalette.muted)
                            }
                            Spacer()
                            DesktopStatusPill(title: usage.health, color: usage.isCurrent ? DesktopPalette.success : DesktopPalette.warning)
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

                VStack(alignment: .leading, spacing: 3) {
                    Text("連線與身分").font(.headline)
                    Text("Connections & Identity").font(.caption).foregroundStyle(DesktopPalette.muted)
                }
                HStack(alignment: .top, spacing: 10) {
                    AccountConnectionCard(
                        icon: "p.square.fill", title: "PlanLoop 帳號", subtitle: "PlanLoop Account",
                        status: identity.accountStatusLabel,
                        isReady: identity.isAccountConnectionReady,
                    ) {
                        if identity.isAccountSignedIn {
                            if identity.canManuallyRecheckConnection {
                                let credentialNeedsRefresh = identity.credentialReusable == false
                                let canRefreshWithoutRestart = credentialNeedsRefresh
                                    && identity.isCloudAuthorityActive
                                    && identityService.canManuallyRefreshBoundCredential
                                let actionTitle = canRefreshWithoutRestart
                                    ? "重新驗證登入憑證"
                                    : (credentialNeedsRefresh ? "重新登入並恢復連線" : "重新核對連線")
                                Button(actionTitle) {
                                    if canRefreshWithoutRestart {
                                        Task { _ = await identityService.refreshBoundCredentialInPlace(force: true) }
                                    } else {
                                        store.startIdentityLifecycle()
                                    }
                                }
                                .disabled(isIsolatedUIValidation || identityService.isRefreshingBoundCredential)
                                .accessibilityIdentifier("planloop.account.recheck-connection")
                            }
                            Button("登出並停止", role: .destructive) { store.signOutIdentity() }
                                .disabled(isIsolatedUIValidation || identityService.isRefreshingBoundCredential)
                        } else {
                            Button("登入") { store.startIdentityLifecycle() }
                                .disabled(identity.state == .authenticating || isIsolatedUIValidation)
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
                        status: deviceStatus,
                        isReady: deviceIsBound || deviceIsRegistered,
                    ) {
                        if hasPendingEnrollment {
                            Button("核准此 Mac") { store.approvePendingEnrollment() }
                                .disabled(identityService.isApprovingPendingEnrollment || isIsolatedUIValidation)
                        } else if isAwaitingFirstWork && !deviceIsRegistered && !identityService.isRegisteringFirstWorkDevice {
                            Button("註冊此 Mac") { identityService.registerFirstWorkDevice() }
                                .disabled(isIsolatedUIValidation)
                                .accessibilityIdentifier("planloop.account.register-device")
                        }
                    }
                }
                if identity.credentialReusable == false {
                    Label(identity.message, systemImage: "exclamationmark.circle")
                        .font(.callout)
                        .foregroundStyle(DesktopPalette.warning)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("planloop.account.credential-refresh-state")
                }
                if isAwaitingFirstWork {
                    HStack {
                        Label(identity.message, systemImage: "tray")
                            .accessibilityIdentifier("planloop.account.empty-workspace")
                        Spacer()
                        if identityService.canAttachInitialRepository {
                            Button("前往儲存庫", action: onOpenRepository)
                                .accessibilityIdentifier("planloop.account.open-repository")
                        } else {
                            Button("更新工作狀態") {
                                identityService.refreshFirstWork(configuration: store.configuration)
                            }
                            .disabled(identityService.isRegisteringFirstWorkDevice || identityService.isApprovingPendingEnrollment || isIsolatedUIValidation)
                        }
                    }
                    .font(.callout)
                    .foregroundStyle(DesktopPalette.muted)
                }
                Label(tunnelIsConnected ? "通道已連線" : "通道尚未連線", systemImage: "network")
                    .font(.callout)
                    .foregroundStyle(tunnelIsConnected ? DesktopPalette.success : DesktopPalette.muted)
                    .accessibilityIdentifier("planloop.account.tunnel-status")
                if !tunnelIsConnected, !tunnelService.snapshot.message.isEmpty {
                    Text(tunnelService.snapshot.message)
                        .font(.caption)
                        .foregroundStyle(DesktopPalette.muted)
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("planloop.account.tunnel-status.detail")
                }
                if identity.state == .failed || identity.state == .connectionInterrupted || identity.state == .revoked {
                    Label(identity.message, systemImage: "exclamationmark.circle")
                        .font(.callout)
                        .foregroundStyle(DesktopPalette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("planloop.account.connection-error")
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
