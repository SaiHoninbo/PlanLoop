import Foundation

struct RepoRoot: Codable, Hashable, Identifiable, Sendable {
    let id: UUID
    var alias: String
    var path: String
    var normalizedRemoteIdentity: String?
    var defaultBranch: String?
    var observedHead: String?
    /// SHA-256 of the raw, NUL-delimited porcelain-v1 status output captured
    /// without optional index locks. Older configuration records may omit it;
    /// confirmation always rematerializes this value before admission.
    var observedStatusDigest: String?
    var filesystemDeviceId: String?
    var filesystemInode: String?

    init(
        id: UUID = UUID(),
        alias: String,
        path: String,
        normalizedRemoteIdentity: String? = nil,
        defaultBranch: String? = nil,
        observedHead: String? = nil,
        observedStatusDigest: String? = nil,
        filesystemDeviceId: String? = nil,
        filesystemInode: String? = nil,
    ) {
        self.id = id
        self.alias = alias
        self.path = path
        self.normalizedRemoteIdentity = normalizedRemoteIdentity
        self.defaultBranch = defaultBranch
        self.observedHead = observedHead
        self.observedStatusDigest = observedStatusDigest
        self.filesystemDeviceId = filesystemDeviceId
        self.filesystemInode = filesystemInode
    }
}

struct DesktopConfiguration: Codable {
    /// The public origin used by the formal Desktop-managed MCP runtime.
    ///
    /// This is deliberately owned by the Desktop configuration contract so
    /// launch, tunnel reachability, and persisted-config migration cannot
    /// drift to different hostnames.
    static let managedMCPHostname = "mcp.foodiebro.tech"
    static let managedMCPPort = 8888

    /// Values written by the retired temporary Desktop lane.  They are kept
    /// only as migration markers; new configuration must never emit them.
    static let legacyTemporaryMCPHostname = "planloop-tunnel.foodiebro.tech"
    static let legacyTemporaryMCPPort = 8788

    var roots: [RepoRoot] = []
    var tunnelHostname: String = DesktopConfiguration.managedMCPHostname
    var localPort: Int = DesktopConfiguration.managedMCPPort
    var cloudflareAccessExpected: Bool = true
    var cloudBaseURL: String = ""
    var organizationSlug: String = ""
    var organizationId: String = ""
    var workspaceId: String = ""
    var membershipId: String = ""
    var projectRef: String = ""
    var enrolledDeviceId: String = ""
    var activeSessionId: String = ""

    init(
        roots: [RepoRoot] = [],
        tunnelHostname: String = DesktopConfiguration.managedMCPHostname,
        localPort: Int = DesktopConfiguration.managedMCPPort,
        cloudflareAccessExpected: Bool = true,
        cloudBaseURL: String = "",
        organizationSlug: String = "",
        organizationId: String = "",
        workspaceId: String = "",
        membershipId: String = "",
        projectRef: String = "",
        enrolledDeviceId: String = "",
        activeSessionId: String = "",
    ) {
        self.roots = roots
        self.tunnelHostname = tunnelHostname
        self.localPort = localPort
        self.cloudflareAccessExpected = cloudflareAccessExpected
        self.cloudBaseURL = cloudBaseURL
        self.organizationSlug = organizationSlug
        self.organizationId = organizationId
        self.workspaceId = workspaceId
        self.membershipId = membershipId
        self.projectRef = projectRef
        self.enrolledDeviceId = enrolledDeviceId
        self.activeSessionId = activeSessionId
    }

    private enum CodingKeys: String, CodingKey {
        case roots
        case tunnelHostname
        case localPort
        case cloudflareAccessExpected
        case cloudBaseURL
        case organizationSlug
        case organizationId
        case workspaceId
        case membershipId
        case projectRef
        case enrolledDeviceId
        case activeSessionId
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        roots = try container.decodeIfPresent([RepoRoot].self, forKey: .roots) ?? []
        tunnelHostname = try container.decodeIfPresent(String.self, forKey: .tunnelHostname) ?? DesktopConfiguration.managedMCPHostname
        localPort = try container.decodeIfPresent(Int.self, forKey: .localPort) ?? DesktopConfiguration.managedMCPPort
        cloudflareAccessExpected = try container.decodeIfPresent(Bool.self, forKey: .cloudflareAccessExpected) ?? true
        cloudBaseURL = try container.decodeIfPresent(String.self, forKey: .cloudBaseURL) ?? ""
        organizationSlug = try container.decodeIfPresent(String.self, forKey: .organizationSlug) ?? ""
        organizationId = try container.decodeIfPresent(String.self, forKey: .organizationId) ?? ""
        workspaceId = try container.decodeIfPresent(String.self, forKey: .workspaceId) ?? ""
        membershipId = try container.decodeIfPresent(String.self, forKey: .membershipId) ?? ""
        projectRef = try container.decodeIfPresent(String.self, forKey: .projectRef) ?? ""
        enrolledDeviceId = try container.decodeIfPresent(String.self, forKey: .enrolledDeviceId) ?? ""
        activeSessionId = try container.decodeIfPresent(String.self, forKey: .activeSessionId) ?? ""
    }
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

struct RuntimeSnapshot {
    var state: RuntimeState = .notInstalled
    var liveness: Bool = false
    var protocolReady: Bool = false
    var message: String = "尚未檢查 bundled runtime"
    var controlledMode: Bool = false
    var port: Int = DesktopConfiguration.managedMCPPort
}

struct TunnelSnapshot {
    var state: TunnelState = .notConfigured
    var accessState: AccessState = .notConfigured
    var endpoint: String = ""
    var message: String = "尚未設定受管 Cloudflare Tunnel credential"
}

enum AuthorityBrokerState: String {
    case notReady = "NOT_READY"
    case starting = "STARTING"
    case ready = "READY"
    case stopped = "STOPPED"
    case failed = "FAILED"

    var title: String {
        switch self {
        case .notReady: return "未設定"
        case .starting: return "啟動中"
        case .ready: return "已 Ready"
        case .stopped: return "已停止"
        case .failed: return "失敗"
        }
    }
}

struct AuthorityBrokerSnapshot {
    var state: AuthorityBrokerState = .notReady
    var socketPath: String = ""
    var activeSessionId: String = ""
    var message: String = "尚未設定 authority broker"
}

enum DesktopIdentityLifecycleState: String {
    case notConfigured = "NOT_CONFIGURED"
    case authenticating = "AUTHENTICATING"
    case enrolling = "ENROLLING"
    case awaitingApproval = "AWAITING_APPROVAL"
    case active = "ACTIVE"
    case stopped = "STOPPED"
    case failed = "FAILED"
    case revoked = "REVOKED"

    var title: String {
        switch self {
        case .notConfigured: return "未設定"
        case .authenticating: return "登入中"
        case .enrolling: return "裝置註冊中"
        case .awaitingApproval: return "等待 Cloud 核准"
        case .active: return "Cloud authority active"
        case .stopped: return "已停止"
        case .failed: return "失敗"
        case .revoked: return "已撤銷"
        }
    }
}

struct DesktopIdentityLifecycleSnapshot {
    var state: DesktopIdentityLifecycleState = .notConfigured
    var deviceId: String = ""
    var sessionId: String = ""
    var lastHeartbeatAt: Date?
    var message: String = "尚未建立 Desktop identity lifecycle"
}
