import Foundation

enum MenuBarDestination: String, CaseIterable, Hashable, Identifiable {
    case executionAdmission
    case engineeringReadback
    case projects
    case settings
    case advancedDiagnostics

    var id: String { rawValue }

    var title: String {
        switch self {
        case .executionAdmission: "本次執行權限"
        case .engineeringReadback: "Goal／Intent 與工作讀回"
        case .projects: "專案與 Repository"
        case .settings: "設定"
        case .advancedDiagnostics: "進階診斷"
        }
    }

    var systemImage: String {
        switch self {
        case .executionAdmission: "lock.shield"
        case .engineeringReadback: "scope"
        case .projects: "folder"
        case .settings: "gearshape"
        case .advancedDiagnostics: "stethoscope"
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
