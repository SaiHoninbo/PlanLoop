import SwiftUI
@_spi(CodexUsageStatusPlanLoopIntegration) import CodexUsageStatusCore

struct MenuBarHomeView: View {
    @ObservedObject var store: DesktopStore
    @ObservedObject var usageProjection: CodexUsageProjectionProvider
    @ObservedObject private var identity: DesktopIdentityLifecycleService
    let navigate: (MenuBarDestination) -> Void
    let review: (MenuBarConfirmationKind) -> Void

    init(store: DesktopStore, usageProjection: CodexUsageProjectionProvider,
         navigate: @escaping (MenuBarDestination) -> Void,
         review: @escaping (MenuBarConfirmationKind) -> Void) {
        self.store = store
        self.usageProjection = usageProjection
        _identity = ObservedObject(wrappedValue: store.identityLifecycleService)
        self.navigate = navigate
        self.review = review
    }

    private var nextStep: MenuBarHomeNextStep {
        .resolve(pendingConfirmation: MenuBarConfirmationKind.allCases.first { $0.isPending(in: store) },
                 needsDeviceApproval: identity.hasPendingEnrollmentApproval,
                 identityActive: identity.snapshot.state == .active,
                 projectCount: store.configuration.roots.count, readiness: store.productReadiness.state)
    }
    private var oauthAvailable: Bool {
        MenuBarIdentityPresentation.oauthAvailable(bundleIdentifier: Bundle.main.bundleIdentifier)
    }
    private var identityBusy: Bool {
        identity.snapshot.state == .authenticating || identity.snapshot.state == .enrolling
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                PlanLoopPageHeading(title: "你的工作，從這裡開始", subtitle: "查看目前狀態，處理下一步。")
                nextStepCard
                HStack(alignment: .top, spacing: 16) {
                    summaryCard("連線狀態", value: MenuBarIdentityPresentation.title(state: identity.snapshot.state),
                                detail: URL(string: store.configuration.cloudBaseURL)?.host ?? "尚未設定 Cloud",
                                symbol: "cloud", route: .connectionStatus)
                    summaryCard("專案", value: projectSummary,
                                detail: store.configuration.roots.isEmpty ? "選擇本機專案後即可查看工作" : "已加入這台 Mac",
                                symbol: "folder", route: .workspace)
                    summaryCard("Codex 用量", value: usageSummary,
                                detail: usageProjection.snapshot.lastObservedAt.map { "最近觀測 \($0.formatted(date: .omitted, time: .shortened))" } ?? "尚無成功觀測",
                                symbol: "chart.bar.xaxis", route: .usage)
                }
                MenuBarWorkSummaryCard(readback: store.engineeringWorkStatus,
                                       showDetails: { navigate(.engineeringReadback) },
                                       showPermissions: { navigate(.executionAdmission) })
            }
            .padding(30)
        }
    }

    private var nextStepCard: some View {
        PlanLoopPanelCard {
            HStack(alignment: .top, spacing: 16) {
                Image(systemName: nextStepSymbol)
                    .font(.system(size: 24, weight: .semibold))
                    .foregroundStyle(PlanLoopPanelStyle.blue)
                    .frame(width: 52, height: 52)
                    .background(PlanLoopPanelStyle.paleBlue, in: RoundedRectangle(cornerRadius: 15))
                VStack(alignment: .leading, spacing: 8) {
                    Text("下一步").font(.caption.weight(.semibold)).foregroundStyle(PlanLoopPanelStyle.secondary)
                    Text(nextStep.title).font(.system(size: 20, weight: .semibold))
                    Text(nextStepDetail).font(.callout).foregroundStyle(PlanLoopPanelStyle.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    HStack(spacing: 12) {
                        Button(nextStep.actionTitle, action: performNextStep)
                            .buttonStyle(.borderedProminent).controlSize(.large)
                            .disabled(nextStep == .signIn && (!oauthAvailable || identityBusy)
                                      || nextStep == .approveDevice && identity.isApprovingPendingEnrollment)
                            .accessibilityIdentifier("menubar.home.next-action")
                        if nextStep == .signIn {
                            Button("帳號與連線設定") { navigate(.settings) }.buttonStyle(.plain)
                        }
                    }
                    .padding(.top, 5)
                }
                Spacer(minLength: 0)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("menubar.home.next-step")
    }

    private var nextStepSymbol: String {
        switch nextStep {
        case .review, .approveDevice: "checkmark.shield"
        case .signIn: "person.crop.circle.badge.checkmark"
        case .joinProject: "folder.badge.plus"
        case .inspectWork: "scope"
        case .connectionSettings: "link"
        }
    }
    private var nextStepDetail: String {
        switch nextStep {
        case .review(let kind): "\(kind.title)。先查看操作目的與範圍，再決定是否批准。"
        case .approveDevice: "此 Mac 仍在等待裝置核准；核准後才會建立有效權限。"
        case .signIn:
            oauthAvailable ? "登入後，將這台 Mac 安全連接到你的工作區。" : MenuBarIdentityPresentation.verificationExplanation
        case .joinProject: "選取要工作的本機 Git 專案，並確認它在 PlanLoop 中的名稱。"
        case .inspectWork: "查看專案與最新工作讀回。執行與重大操作仍依既有授權處理。"
        case .connectionSettings:
            DesktopProductReadinessPresentation.detail(for: store.productReadiness,
                                                       hasPendingEnrollmentApproval: identity.hasPendingEnrollmentApproval)
        }
    }
    private func performNextStep() {
        switch nextStep {
        case .review(let kind): review(kind)
        case .approveDevice: store.approvePendingEnrollment()
        case .signIn: if oauthAvailable { store.startIdentityLifecycle() }
        case .joinProject: navigate(.projects)
        case .inspectWork: navigate(.projects)
        case .connectionSettings: navigate(.settings)
        }
    }

    private func summaryCard(_ title: String, value: String, detail: String,
                             symbol: String, route: MenuBarSummaryCard) -> some View {
        Button { navigate(route.destination) } label: {
            PlanLoopPanelCard {
                Label(title, systemImage: symbol).font(.callout.weight(.semibold))
                    .foregroundStyle(PlanLoopPanelStyle.secondary)
                Text(value).font(.system(size: 17, weight: .semibold))
                    .fixedSize(horizontal: false, vertical: true)
                Text(detail).font(.caption).foregroundStyle(PlanLoopPanelStyle.secondary)
                    .lineLimit(2).truncationMode(.middle)
            }
            .frame(maxHeight: .infinity, alignment: .top)
        }
        .buttonStyle(.plain)
        .help(route == .connectionStatus ? "查看帳號與連線設定；不會自動登入或連線" : "查看詳細資訊")
        .accessibilityIdentifier("menubar.summary.\(route.rawValue == "connectionStatus" ? "connection" : route.rawValue)")
    }
    private var projectSummary: String {
        let roots = store.configuration.roots
        if roots.isEmpty { return "尚未加入專案" }
        return roots.count == 1 ? roots[0].alias : "\(roots.count) 個專案"
    }
    private var usageSummary: String {
        let quota = usageProjection.snapshot.accountQuotaSnapshot
        if quota.availability == .available, let percent = quota.rollingQuotaPercent {
            return "剩餘 \(min(100, max(0, percent)))%"
        }
        return quota.availability == .checking ? "正在讀取" : "尚無可用資料"
    }
}

struct MenuBarWorkSummaryCard: View {
    let readback: EngineeringWorkStatusReadback
    let showDetails: () -> Void
    let showPermissions: () -> Void
    var body: some View {
        PlanLoopPanelCard {
            HStack {
                Label("目前工作", systemImage: "scope").font(.headline)
                Spacer()
                Button("查看完整工作資訊", action: showDetails).buttonStyle(.plain)
                    .foregroundStyle(PlanLoopPanelStyle.blue)
                    .accessibilityIdentifier("menubar.work.details")
            }
            Text(MenuBarWorkPresentation.title(for: readback.goalIntent))
                .font(.system(size: 17, weight: .semibold))
                .textSelection(.enabled)
            Text(readback.goalIntent.status == .fresh
                 ? "顯示最近取得的工作資訊；執行仍需有效授權。"
                 : "工作資訊尚未完整取得。可重新整理，或查看完整資訊了解原因。")
                .font(.callout).foregroundStyle(PlanLoopPanelStyle.secondary)
                .fixedSize(horizontal: false, vertical: true)
            HStack {
                Label("工作資訊不等於執行授權", systemImage: "lock.shield")
                    .font(.caption).foregroundStyle(PlanLoopPanelStyle.secondary)
                Spacer()
                Button("檢視本次執行權限", action: showPermissions)
                    .buttonStyle(PlanLoopSecondaryButtonStyle())
                    .accessibilityIdentifier("menubar.work.permissions")
            }
        }
    }
}

struct MenuBarProjectsView: View {
    @ObservedObject var store: DesktopStore
    let navigate: (MenuBarDestination) -> Void
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                PlanLoopPageHeading(title: "專案與工作", subtitle: "管理 Repository，查看 Goal 與目前進度。")
                PlanLoopPanelCard { ProjectsView(store: store, includesHeading: false) }
                MenuBarWorkSummaryCard(readback: store.engineeringWorkStatus,
                                       showDetails: { navigate(.engineeringReadback) },
                                       showPermissions: { navigate(.executionAdmission) })
            }
            .padding(30)
        }
    }
}
