import Foundation

struct RepoRoot: Codable, Hashable, Identifiable {
    let id: UUID
    var alias: String
    var path: String

    init(id: UUID = UUID(), alias: String, path: String) {
        self.id = id
        self.alias = alias
        self.path = path
    }
}

struct DesktopConfiguration: Codable {
    var roots: [RepoRoot] = []
    var tunnelHostname: String = "mcp.foodiebro.tech"
    var localPort: Int = 8787
    var cloudflareAccessExpected: Bool = true
}

enum RuntimeState: String {
    case notInstalled = "NOT_INSTALLED"
    case installed = "INSTALLED"
    case starting = "STARTING"
    case running = "RUNNING"
    case degraded = "DEGRADED"
    case stopping = "STOPPING"
    case stopped = "STOPPED"
    case failed = "FAILED"
    case incompatible = "INCOMPATIBLE"

    var title: String {
        switch self {
        case .notInstalled: return "未安裝"
        case .installed: return "已安裝"
        case .starting: return "啟動中"
        case .running: return "執行中"
        case .degraded: return "降級"
        case .stopping: return "停止中"
        case .stopped: return "已停止"
        case .failed: return "失敗"
        case .incompatible: return "版本不相容"
        }
    }
}

enum TunnelState: String {
    case notConfigured = "NOT_CONFIGURED"
    case starting = "STARTING"
    case connected = "CONNECTED"
    case degraded = "DEGRADED"
    case disconnected = "DISCONNECTED"
    case stopping = "STOPPING"
    case failed = "FAILED"

    var title: String {
        switch self {
        case .notConfigured: return "未設定"
        case .starting: return "連線中"
        case .connected: return "已連線"
        case .degraded: return "降級"
        case .disconnected: return "已中斷"
        case .stopping: return "停止中"
        case .failed: return "失敗"
        }
    }
}

enum AccessState: String {
    case notConfigured = "NOT_CONFIGURED"
    case checking = "CHECKING"
    case reachable = "REACHABLE_ACCESS_UNKNOWN"
    case authenticationRequired = "AUTHENTICATION_REQUIRED"
    case authorized = "AUTHORIZED_BY_EDGE"
    case failed = "FAILED"

    var title: String {
        switch self {
        case .notConfigured: return "未設定"
        case .checking: return "檢查中"
        case .reachable: return "已到達 Edge，授權未知"
        case .authenticationRequired: return "需要 Cloudflare Access 授權"
        case .authorized: return "Edge 已授權"
        case .failed: return "檢查失敗"
        }
    }
}

enum GPTWebAuthorizationState: String {
    case manualSetupRequired = "MANUAL_SETUP_REQUIRED"
    case configuredUnknown = "CONFIGURED_BUT_NOT_VERIFIED"

    var title: String {
        switch self {
        case .manualSetupRequired: return "需要在 GPT Web 設定"
        case .configuredUnknown: return "已標記設定，仍需 GPT Web 驗證"
        }
    }
}

struct RuntimeSnapshot {
    var state: RuntimeState = .notInstalled
    var liveness: Bool = false
    var protocolReady: Bool = false
    var message: String = "尚未檢查 bundled runtime"
}

struct TunnelSnapshot {
    var state: TunnelState = .notConfigured
    var accessState: AccessState = .notConfigured
    var endpoint: String = ""
    var message: String = "尚未設定 Cloudflare Tunnel"
}
