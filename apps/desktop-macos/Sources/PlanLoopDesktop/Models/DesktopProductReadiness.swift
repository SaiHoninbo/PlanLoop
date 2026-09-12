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
        case .readyChatGPTUnverified: return "等待完成驗證"
        case .ready: return "已準備好"
        }
    }

    var detail: String {
        switch self {
        case .needsRepo: return "選擇一個本機專案，PlanLoop 會在本機保存必要的連線設定。"
        case .needsAuthority: return "登入 PlanLoop，讓此 Mac 建立安全連線。"
        case .starting: return "正在啟動安全的本機 readonly 連線。"
        case .degraded: return "連線目前不完整；可以重新連線，既有設定會保留。"
        case .needsChatGPTConnection: return "在 ChatGPT 的 Settings → Apps 連接 PlanLoop，完成 Scan Tools。"
        case .readyChatGPTUnverified: return "此 Mac 已連線；請在 ChatGPT 完成最後驗證後開始使用。"
        case .ready: return "PlanLoop 與 ChatGPT connector 已由權威 evidence 對齊。"
        }
    }

    var primaryActionTitle: String {
        switch self {
        case .needsRepo: return "加入專案"
        case .needsAuthority: return "登入 PlanLoop"
        case .starting: return "準備中…"
        case .degraded: return "重新連線"
        case .needsChatGPTConnection, .readyChatGPTUnverified: return "連接 ChatGPT"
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

/// Presentation-only overrides for an existing lifecycle snapshot.  Pending
/// enrollment remains owned by DesktopIdentityLifecycleService; this helper
/// only keeps the product flow actionable while approval is required.
enum DesktopProductReadinessPresentation {
    static func title(for snapshot: DesktopProductReadinessSnapshot, hasPendingEnrollmentApproval: Bool) -> String {
        if snapshot.state == .starting && hasPendingEnrollmentApproval { return "等待核准此 Mac" }
        return snapshot.title
    }

    static func detail(for snapshot: DesktopProductReadinessSnapshot, hasPendingEnrollmentApproval: Bool) -> String {
        if snapshot.state == .starting && hasPendingEnrollmentApproval {
            return "此 Mac 需要完成裝置核准後才能繼續。"
        }
        return snapshot.detail
    }

    static func primaryActionTitle(for snapshot: DesktopProductReadinessSnapshot, hasPendingEnrollmentApproval: Bool) -> String {
        if snapshot.state == .starting && hasPendingEnrollmentApproval { return "核准此 Mac" }
        return snapshot.primaryActionTitle
    }

    static func primaryActionDisabled(for snapshot: DesktopProductReadinessSnapshot, hasPendingEnrollmentApproval: Bool) -> Bool {
        snapshot.state == .starting && !hasPendingEnrollmentApproval
    }
}

/// The onboarding journey has four product steps.  These are a presentation
/// of the existing readiness snapshot, not a second lifecycle owner.
enum DesktopOnboardingStep: Int, CaseIterable, Sendable {
    case joinProject = 1
    case connectMac
    case connectChatGPT
    case verification

    var title: String {
        switch self {
        case .joinProject: return "加入專案"
        case .connectMac: return "連接此 Mac"
        case .connectChatGPT: return "連接 ChatGPT"
        case .verification: return "驗證完成"
        }
    }
}

enum DesktopOnboardingProgress {
    static func currentStep(
        for snapshot: DesktopProductReadinessSnapshot,
        hasPendingEnrollmentApproval _: Bool,
    ) -> DesktopOnboardingStep {
        switch snapshot.state {
        case .needsRepo:
            return .joinProject
        case .needsAuthority, .starting, .degraded:
            return .connectMac
        case .needsChatGPTConnection:
            return .connectChatGPT
        case .readyChatGPTUnverified, .ready:
            return .verification
        }
    }
}

struct DesktopProductReadinessSnapshot: Equatable, Sendable {
    let state: DesktopProductReadiness
    let repositorySummary: String
    let chatGPTSummary: String

    var title: String { state.title }
    var detail: String { state.detail }
    var primaryActionTitle: String { state.primaryActionTitle }
    var systemImage: String { state.systemImage }

    static let empty = DesktopProductReadinessSnapshot(
        state: .needsRepo,
        repositorySummary: "尚未加入專案",
        chatGPTSummary: "尚未連接",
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
        managedIngressProven: Bool = false,
    ) -> DesktopProductReadinessSnapshot {
        let state: DesktopProductReadiness
        let localManagedRuntimeReady = runtime.state == .running &&
            runtime.liveness &&
            runtime.protocolReady &&
            runtime.controlledMode &&
            runtime.port == DesktopConfiguration.managedMCPPort
        let tunnelStopped = tunnel.state == .notConfigured || tunnel.state == .disconnected
        if roots.isEmpty {
            state = .needsRepo
        } else if identity.state == .authenticating || identity.state == .enrolling || identity.state == .awaitingApproval ||
                    runtime.state == .starting || tunnel.state == .starting {
            state = .starting
        } else if identity.state != .active {
            state = .needsAuthority
        } else if localManagedRuntimeReady && !managedIngressProven && tunnelStopped {
            // Local 8888 readiness is deliberately not public ingress
            // readiness. Keep the user in the existing preparation state
            // until Cloud authority proves the binding; do not send them to
            // ChatGPT for an endpoint that cannot yet be reached.
            state = .starting
        } else if tunnel.accessState == .authenticationRequired {
            // The edge is reachable. Access is asking for the connector's
            // authorization, which is actionable product state rather than a
            // local runtime failure.
            state = .needsChatGPTConnection
        } else if runtime.state == .failed || runtime.state == .degraded || runtime.state == .incompatible ||
                    tunnel.state == .failed || tunnel.state == .degraded ||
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

        let chatGPTSummary: String
        if let onboardingReceipt, onboardingReceipt.source == ChatGPTOnboardingReceipt.authenticatedReadbackSource {
            chatGPTSummary = "已驗證 readonly 連線"
        } else if onboardingReceipt == nil {
            chatGPTSummary = "尚未連接"
        } else {
            chatGPTSummary = "已記錄連接（待驗證）"
        }
        return DesktopProductReadinessSnapshot(
            state: state,
            repositorySummary: repositorySummary,
            chatGPTSummary: chatGPTSummary,
        )
    }
}
