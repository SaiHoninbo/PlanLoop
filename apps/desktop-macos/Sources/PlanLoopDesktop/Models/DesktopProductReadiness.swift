import Foundation

/// The user-facing readiness state is deliberately derived from the existing
/// authority, runtime, tunnel, and MCP compatibility snapshots.  It is not a
/// second lifecycle or authority state machine.
enum DesktopProductReadiness: String, Codable, Equatable, Sendable {
    case needsRepo = "NEEDS_REPO"
    case needsAuthority = "NEEDS_AUTHORITY"
    case starting = "STARTING"
    case degraded = "DEGRADED"
    case needsChatGPTConnection = "NEEDS_CHATGPT_CONNECTION"
    case readyChatGPTUnverified = "READY_CHATGPT_UNVERIFIED"
    case ready = "READY"

    var title: String {
        switch self {
        case .needsRepo: return "加入你的專案"
        case .needsAuthority: return "連接此 Mac"
        case .starting: return "正在準備"
        case .degraded: return "需要重新連線"
        case .needsChatGPTConnection: return "連接 ChatGPT"
        case .readyChatGPTUnverified: return "可以開始使用"
        case .ready: return "已準備好"
        }
    }

    var detail: String {
        switch self {
        case .needsRepo: return "選擇一個本機專案，PlanLoop 會在本機保存必要的連線設定。"
        case .needsAuthority: return "先連接此 Mac，建立受 Cloud 驗證的專案 authority。"
        case .starting: return "正在啟動安全的本機 readonly 連線。"
        case .degraded: return "連線目前不完整；可以重新連線，既有設定會保留。"
        case .needsChatGPTConnection: return "在 ChatGPT 的 Settings → Apps 連接 PlanLoop，完成 Scan Tools。"
        case .readyChatGPTUnverified: return "PlanLoop 已就緒；ChatGPT 連線尚未由權威 evidence 驗證。"
        case .ready: return "PlanLoop 與 ChatGPT connector 已由權威 evidence 對齊。"
        }
    }

    var primaryActionTitle: String {
        switch self {
        case .needsRepo: return "加入專案"
        case .needsAuthority: return "連接此 Mac"
        case .starting: return "準備中…"
        case .degraded: return "重新連線"
        case .needsChatGPTConnection, .readyChatGPTUnverified: return "開啟 ChatGPT"
        case .ready: return "開始使用"
        }
    }

    var systemImage: String {
        switch self {
        case .needsRepo: return "folder.badge.plus"
        case .needsAuthority: return "link"
        case .starting: return "arrow.triangle.2.circlepath"
        case .degraded: return "arrow.clockwise"
        case .needsChatGPTConnection: return "bubble.left.and.bubble.right"
        case .readyChatGPTUnverified: return "checkmark.circle"
        case .ready: return "checkmark.seal.fill"
        }
    }
}

struct DesktopProductReadinessSnapshot: Equatable, Sendable {
    let state: DesktopProductReadiness
    let repositorySummary: String
    let chatGPTSummary: String
    let mcpSummary: String
    let compatibilitySummary: String
    let connectorSyncSummary: String

    var title: String { state.title }
    var detail: String { state.detail }
    var primaryActionTitle: String { state.primaryActionTitle }
    var systemImage: String { state.systemImage }

    static let empty = DesktopProductReadinessSnapshot(
        state: .needsRepo,
        repositorySummary: "尚未加入專案",
        chatGPTSummary: "尚未連接",
        mcpSummary: "17 個 readonly tools",
        compatibilitySummary: "尚未觀測",
        connectorSyncSummary: "尚未驗證",
    )
}

enum DesktopProductReadinessResolver {
    static func resolve(
        roots: [RepoRoot],
        identity: DesktopIdentityLifecycleSnapshot,
        runtime: RuntimeSnapshot,
        tunnel: TunnelSnapshot,
        compatibility: MCPCompatibilityState,
        onboardingReceipt: ChatGPTOnboardingReceipt?,
    ) -> DesktopProductReadinessSnapshot {
        let state: DesktopProductReadiness
        if roots.isEmpty {
            state = .needsRepo
        } else if identity.state == .authenticating || identity.state == .enrolling || identity.state == .awaitingApproval ||
                    runtime.state == .starting || tunnel.state == .starting {
            state = .starting
        } else if identity.state != .active {
            state = .needsAuthority
        } else if runtime.state == .failed || runtime.state == .degraded || runtime.state == .incompatible ||
                    tunnel.state == .failed || tunnel.state == .degraded || tunnel.accessState == .authenticationRequired ||
                    compatibility.compatibilityStatus == .incompatible || compatibility.compatibilityStatus == .unknown {
            state = .degraded
        } else if onboardingReceipt == nil {
            state = .needsChatGPTConnection
        } else if compatibility.connectorSync == .current {
            state = .ready
        } else {
            state = .readyChatGPTUnverified
        }

        let repositorySummary: String
        if roots.isEmpty {
            repositorySummary = "尚未加入專案"
        } else if roots.count == 1, let root = roots.first {
            repositorySummary = root.alias
        } else {
            repositorySummary = "\(roots.count) 個專案"
        }

        let chatGPTSummary = onboardingReceipt == nil ? "尚未連接" : "已記錄連接（待驗證）"
        let mcpSummary = compatibility.currentRuntime.map { "\($0.toolCount) 個 readonly tools" } ?? "17 個 readonly tools"

        return DesktopProductReadinessSnapshot(
            state: state,
            repositorySummary: repositorySummary,
            chatGPTSummary: chatGPTSummary,
            mcpSummary: mcpSummary,
            compatibilitySummary: compatibility.refreshTitle,
            connectorSyncSummary: compatibility.connectorSync.title,
        )
    }
}
