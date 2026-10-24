import SwiftUI

struct SettingsView: View {
    @ObservedObject var store: DesktopStore
    @ObservedObject private var identity: DesktopIdentityLifecycleService
    let openAdvancedDiagnostics: () -> Void
    let openCodexAccounts: () -> Void
    let openUsagePreferences: () -> Void
    let openExecutionPermissions: () -> Void

    init(store: DesktopStore,
         openAdvancedDiagnostics: @escaping () -> Void = {},
         openCodexAccounts: @escaping () -> Void = {},
         openUsagePreferences: @escaping () -> Void = {},
         openExecutionPermissions: @escaping () -> Void = {}) {
        self.store = store
        _identity = ObservedObject(wrappedValue: store.identityLifecycleService)
        self.openAdvancedDiagnostics = openAdvancedDiagnostics
        self.openCodexAccounts = openCodexAccounts
        self.openUsagePreferences = openUsagePreferences
        self.openExecutionPermissions = openExecutionPermissions
    }

    private var oauthAvailable: Bool {
        MenuBarIdentityPresentation.oauthAvailable(bundleIdentifier: Bundle.main.bundleIdentifier)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                PlanLoopPageHeading(title: "帳號與設定", subtitle: "連接需要的服務，依照你的工作方式調整偏好。")
                PlanLoopPanelCard {
                    Label("PlanLoop 帳號", systemImage: "person.crop.circle").font(.headline)
                    HStack {
                        VStack(alignment: .leading, spacing: 5) {
                            Text(MenuBarIdentityPresentation.title(state: identity.snapshot.state)).font(.callout.weight(.semibold))
                            Text(URL(string: store.configuration.cloudBaseURL)?.host ?? "尚未設定 Cloud")
                                .font(.caption).foregroundStyle(PlanLoopPanelStyle.secondary)
                        }
                        Spacer()
                        if identity.hasPendingEnrollmentApproval {
                            Button("核准此 Mac") { store.approvePendingEnrollment() }
                                .buttonStyle(.borderedProminent)
                                .disabled(identity.isApprovingPendingEnrollment)
                        } else if identity.snapshot.state != .active {
                            Button("登入 PlanLoop") { if oauthAvailable { store.startIdentityLifecycle() } }
                                .buttonStyle(.borderedProminent)
                                .disabled(!oauthAvailable || identity.snapshot.state == .authenticating || identity.snapshot.state == .enrolling)
                                .accessibilityIdentifier("menubar.settings.sign-in")
                        }
                        if identity.snapshot.state != .notConfigured && identity.snapshot.state != .stopped {
                            Button("登出並停止", role: .destructive) { store.signOutIdentity() }.buttonStyle(PlanLoopSecondaryButtonStyle())
                        }
                    }
                    if !oauthAvailable {
                        Text(MenuBarIdentityPresentation.verificationExplanation)
                            .font(.callout).foregroundStyle(PlanLoopPanelStyle.secondary)
                    }
                }
                PlanLoopPanelCard {
                    Text("帳號與整合").font(.headline)
                    settingsLink("Codex 帳號", subtitle: "管理用量帳號與資料來源", symbol: "person.crop.circle.badge.checkmark",
                                 identifier: "menubar.settings.codex-accounts", action: openCodexAccounts)
                    Divider()
                    HStack {
                        integrationLabel("ChatGPT Connector", value: store.productReadiness.chatGPTSummary, symbol: "bubble.left.and.bubble.right")
                        Spacer()
                        Button("開啟 ChatGPT", action: store.openGPTWebSettings).buttonStyle(PlanLoopSecondaryButtonStyle())
                    }
                    Divider()
                    HStack {
                        integrationLabel("Google 帳號", value: store.googleAccountAuthorizationService.snapshot.status.title, symbol: "envelope")
                        Spacer()
                        Button("授權") { store.authorizeGoogleAccount() }
                            .buttonStyle(PlanLoopSecondaryButtonStyle())
                            .disabled(identity.snapshot.state != .active || store.googleAccountAuthorizationService.snapshot.status == .authorizing)
                    }
                    if !store.googleAccountAuthorizationService.snapshot.accountEmail.isEmpty {
                        Text(store.googleAccountAuthorizationService.snapshot.accountEmail)
                            .font(.caption).foregroundStyle(PlanLoopPanelStyle.secondary).textSelection(.enabled)
                    }
                }
                PlanLoopPanelCard {
                    Text("偏好與進階功能").font(.headline)
                    settingsLink("通知、HUD 與用量偏好", subtitle: "通知、浮動面板、本機來源、同步與更新", symbol: "slider.horizontal.3",
                                 identifier: "menubar.settings.preferences", action: openUsagePreferences)
                    Divider()
                    settingsLink("本次執行權限", subtitle: "查看准入、授權範圍與安全確認", symbol: "lock.shield",
                                 identifier: "menubar.settings.permissions", action: openExecutionPermissions)
                    Divider()
                    settingsLink("進階診斷", subtitle: "完整連線、執行環境與工程證據", symbol: "stethoscope",
                                 identifier: "menubar.settings.diagnostics", action: openAdvancedDiagnostics)
                }
                HStack {
                    Text("來源版本").font(.caption).foregroundStyle(PlanLoopPanelStyle.secondary)
                    Spacer()
                    Text(store.desktopBuildIdentity.map { String($0.sourceCommit.prefix(8)) } ?? "來源身分尚未證明")
                        .font(.caption.monospaced()).textSelection(.enabled)
                }
            }
            .padding(30)
        }
    }

    private func integrationLabel(_ title: String, value: String, symbol: String) -> some View {
        HStack(spacing: 12) {
            Image(systemName: symbol).font(.system(size: 20)).frame(width: 28)
                .foregroundStyle(PlanLoopPanelStyle.blue)
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.callout.weight(.semibold))
                Text(value).font(.caption).foregroundStyle(PlanLoopPanelStyle.secondary)
            }
        }
    }
    private func settingsLink(_ title: String, subtitle: String, symbol: String,
                              identifier: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack {
                integrationLabel(title, value: subtitle, symbol: symbol)
                Spacer()
                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(PlanLoopPanelStyle.secondary)
            }
            .padding(.vertical, 4).contentShape(Rectangle())
        }
        .buttonStyle(.plain).accessibilityIdentifier(identifier)
    }
}
