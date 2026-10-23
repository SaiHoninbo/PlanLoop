import Foundation

enum MenuBarDestination: String, CaseIterable, Hashable, Identifiable {
    case usage
    case executionAdmission
    case engineeringReadback
    case projects
    case settings
    case advancedDiagnostics

    var id: String { rawValue }

    var title: String {
        switch self {
        case .usage: "Codex 用量"
        case .executionAdmission: "本次執行權限"
        case .engineeringReadback: "Goal／Intent 與工作讀回"
        case .projects: "專案與 Repository"
        case .settings: "設定"
        case .advancedDiagnostics: "進階診斷"
        }
    }

    var tabTitle: String {
        switch self {
        case .usage: "用量"
        case .executionAdmission: "權限"
        case .engineeringReadback: "Goal"
        case .projects: "專案"
        case .settings: "設定"
        case .advancedDiagnostics: "診斷"
        }
    }

    var subtitle: String {
        switch self {
        case .usage: "查看 Codex 用量與追蹤狀態。"
        case .executionAdmission: "檢視本次執行的授權與安全邊界。"
        case .engineeringReadback: "查看目前 Goal、Intent 與工作讀回。"
        case .projects: "管理已連結的工作區與 Repository。"
        case .settings: "設定 PlanLoop Cloud 與桌面偏好。"
        case .advancedDiagnostics: "檢視執行環境、連線與診斷資訊。"
        }
    }

    var systemImage: String {
        switch self {
        case .usage: "chart.xyaxis.line"
        case .executionAdmission: "lock.shield"
        case .engineeringReadback: "scope"
        case .projects: "folder"
        case .settings: "gearshape"
        case .advancedDiagnostics: "stethoscope"
        }
    }
}

struct MenuBarNavigationState: Equatable {
    private(set) var selectedDestination: MenuBarDestination = .engineeringReadback
    private(set) var visitedDestinations: Set<MenuBarDestination> = [.engineeringReadback]

    mutating func select(_ destination: MenuBarDestination) {
        selectedDestination = destination
        visitedDestinations.insert(destination)
    }
}

enum MenuBarSummaryCard: String, CaseIterable {
    case connectionStatus
    case usage
    case workspace

    var destination: MenuBarDestination {
        switch self {
        case .connectionStatus: .settings
        case .usage: .usage
        case .workspace: .projects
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
