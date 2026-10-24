import Foundation

/// Four everyday destinations, with existing engineering surfaces nested under
/// their owning product page. These routes confer no execution authority.
enum MenuBarDestination: String, CaseIterable, Hashable, Identifiable {
    case home, projects, usage, settings
    case executionAdmission, engineeringReadback, advancedDiagnostics
    case codexAccounts, codexPreferences

    static let primaryDestinations: [Self] = [.home, .projects, .usage, .settings]
    var id: String { rawValue }

    var primaryDestination: Self {
        switch self {
        case .executionAdmission, .engineeringReadback: .projects
        case .advancedDiagnostics, .codexAccounts, .codexPreferences: .settings
        default: self
        }
    }

    var title: String {
        switch self {
        case .home: "首頁"
        case .projects: "專案"
        case .usage: "Codex 用量"
        case .settings: "設定"
        case .executionAdmission: "本次執行權限"
        case .engineeringReadback: "Goal／Intent 與工程證據"
        case .advancedDiagnostics: "進階診斷"
        case .codexAccounts: "Codex 帳號"
        case .codexPreferences: "通知、HUD 與用量偏好"
        }
    }

    var tabTitle: String { self == .usage ? "用量" : title }
    var subtitle: String {
        switch self {
        case .home: "目前狀態、工作與需要你處理的事項。"
        case .projects: "管理專案，查看 Goal 與工作進度。"
        case .usage: "查看真實用量、歷史與資料來源。"
        case .settings: "帳號連線、整合、偏好與進階功能。"
        case .executionAdmission: "檢視完整授權與安全邊界；操作仍需明確確認。"
        case .engineeringReadback: "唯讀工作資訊，不代表已獲執行授權。"
        case .advancedDiagnostics: "完整執行環境、連線與安全診斷。"
        case .codexAccounts: "沿用既有 Codex 帳號與隔離機制。"
        case .codexPreferences: "沿用既有通知、HUD、同步與更新設定。"
        }
    }
    var systemImage: String {
        switch self {
        case .home: "house"
        case .projects: "folder"
        case .usage: "chart.bar.xaxis"
        case .settings: "gearshape"
        case .executionAdmission: "lock.shield"
        case .engineeringReadback: "scope"
        case .advancedDiagnostics: "stethoscope"
        case .codexAccounts: "person.crop.circle"
        case .codexPreferences: "slider.horizontal.3"
        }
    }
}

struct MenuBarNavigationState: Equatable {
    private(set) var selectedDestination: MenuBarDestination = .home
    private(set) var visitedDestinations: Set<MenuBarDestination> = [.home]
    var selectedPrimaryDestination: MenuBarDestination { selectedDestination.primaryDestination }

    mutating func select(_ destination: MenuBarDestination) {
        selectedDestination = destination
        visitedDestinations.insert(destination)
    }
}

enum MenuBarSummaryCard: String, CaseIterable {
    case connectionStatus, usage, workspace
    var destination: MenuBarDestination {
        switch self {
        case .connectionStatus: .settings
        case .usage: .usage
        case .workspace: .projects
        }
    }
}

/// A presentation of the first task the user can take, not another lifecycle.
enum MenuBarHomeNextStep: Equatable {
    case review(MenuBarConfirmationKind)
    case approveDevice, signIn, joinProject, inspectWork, connectionSettings

    static func resolve(
        pendingConfirmation: MenuBarConfirmationKind?,
        needsDeviceApproval: Bool,
        identityActive: Bool,
        projectCount: Int,
        readiness: DesktopProductReadiness
    ) -> Self {
        if let pendingConfirmation { return .review(pendingConfirmation) }
        if needsDeviceApproval { return .approveDevice }
        if !identityActive { return .signIn }
        if projectCount == 0 { return .joinProject }
        switch readiness {
        case .starting, .degraded, .needsAuthority, .needsChatGPTConnection, .readyChatGPTUnverified:
            return .connectionSettings
        case .ready, .needsRepo: return .inspectWork
        }
    }

    var title: String {
        switch self {
        case .review: "有一項操作需要你的確認"
        case .approveDevice: "完成這台 Mac 的裝置核准"
        case .signIn: "連接你的 PlanLoop 帳號"
        case .joinProject: "加入你的第一個專案"
        case .inspectWork: "查看目前的工作"
        case .connectionSettings: "完成工作環境準備"
        }
    }
    var actionTitle: String {
        switch self {
        case .review: "審閱並決定"
        case .approveDevice: "核准此 Mac"
        case .signIn: "登入 PlanLoop"
        case .joinProject: "加入專案"
        case .inspectWork: "查看工作"
        case .connectionSettings: "查看連線設定"
        }
    }
}

/// Keep unavailable and unproven work honest without exposing the raw ledger
/// as the first thing a new user sees. Full evidence remains one click away.
enum MenuBarWorkPresentation {
    static func title(for field: EngineeringReadbackField) -> String {
        switch field.status {
        case .fresh: field.value
        case .partial: "目前只有部分工作資訊"
        case .stale: "工作資訊需要更新"
        case .unavailable, .ambiguous, .notProven: "目前無法取得工作進度"
        }
    }
}

enum MenuBarConfirmationKind: String, CaseIterable, Hashable, Identifiable {
    case repositoryAlias
    case genesisAdmission
    case materialApproval

    var id: String { rawValue }

    var title: String {
        switch self {
        case .repositoryAlias: "確認專案名稱"
        case .genesisAdmission: "確認建立第一個 Goal"
        case .materialApproval: "審閱並批准操作"
        }
    }

    var systemImage: String {
        switch self {
        case .repositoryAlias: "folder.badge.plus"
        case .genesisAdmission: "checkmark.shield"
        case .materialApproval: "exclamationmark.shield"
        }
    }

    @MainActor
    func isPending(in store: DesktopStore) -> Bool {
        switch self {
        case .repositoryAlias: store.currentPendingRepositorySelection != nil
        case .genesisAdmission: store.pendingGenesisAdmission != nil
        case .materialApproval: store.pendingMaterialOperation != nil
        }
    }

    @MainActor
    func cancelIfPending(in store: DesktopStore) {
        guard isPending(in: store) else { return }
        switch self {
        case .repositoryAlias: store.cancelCurrentRepositorySelection()
        case .genesisAdmission: store.cancelPendingGenesisAdmission()
        case .materialApproval: store.cancelPendingMaterialOperation()
        }
    }
}

/// OAuth remains unavailable only for the existing verification-only bundle.
enum MenuBarIdentityPresentation {
    static let verificationExplanation = "此隔離驗證版本不提供登入回呼。請使用具備合法回呼的版本完成登入；這裡仍可驗證介面。"
    static func oauthAvailable(bundleIdentifier: String?) -> Bool {
        bundleIdentifier != DisposableDesktopStagingProfile.stagingVerificationBundleIdentifier
    }
    static func title(state: DesktopIdentityLifecycleState) -> String {
        switch state {
        case .active: "已連線"
        case .awaitingApproval: "等待裝置核准"
        case .authenticating, .enrolling: "正在連線"
        case .failed, .revoked: "需要重新連線"
        case .notConfigured, .stopped: "尚未連接 PlanLoop"
        }
    }
}
