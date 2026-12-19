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
    static let managedMCPPort = 8888
    /// Public, non-secret bootstrap values used only when a Desktop
    /// configuration has never been created. These values identify the Cloud
    /// surface; they do not identify an organization membership, workspace,
    /// project, device, or session.
    static let defaultCloudBaseURL = "https://planloop.foodiebro.tech"
    static let defaultOrganizationSlug = "foodiebro"

    static func cleanInstallBootstrap() -> Self {
        Self(
            cloudBaseURL: defaultCloudBaseURL,
            organizationSlug: defaultOrganizationSlug,
        )
    }

    var roots: [RepoRoot] = []
    var tunnelHostname: String = "mcp.foodiebro.tech"
    var localPort: Int = DesktopConfiguration.managedMCPPort
    var cloudBaseURL: String = ""
    var organizationSlug: String = ""
    var organizationId: String = ""
    var workspaceId: String = ""
    var membershipId: String = ""
    var projectRef: String = ""
    var enrolledDeviceId: String = ""
    var activeSessionId: String = ""
    /// Public Google OAuth client id used only to start Desktop-side account
    /// linking. Google access/refresh tokens never enter this configuration.
    var googleOAuthClientId: String = ""

    init(
        roots: [RepoRoot] = [],
        tunnelHostname: String = "mcp.foodiebro.tech",
        localPort: Int = DesktopConfiguration.managedMCPPort,
        cloudBaseURL: String = "",
        organizationSlug: String = "",
        organizationId: String = "",
        workspaceId: String = "",
        membershipId: String = "",
        projectRef: String = "",
        enrolledDeviceId: String = "",
        activeSessionId: String = "",
        googleOAuthClientId: String = "",
    ) {
        self.roots = roots
        self.tunnelHostname = tunnelHostname
        self.localPort = localPort
        self.cloudBaseURL = cloudBaseURL
        self.organizationSlug = organizationSlug
        self.organizationId = organizationId
        self.workspaceId = workspaceId
        self.membershipId = membershipId
        self.projectRef = projectRef
        self.enrolledDeviceId = enrolledDeviceId
        self.activeSessionId = activeSessionId
        self.googleOAuthClientId = googleOAuthClientId
    }

    private enum CodingKeys: String, CodingKey {
        case roots
        case tunnelHostname
        case localPort
        case cloudBaseURL
        case organizationSlug
        case organizationId
        case workspaceId
        case membershipId
        case projectRef
        case enrolledDeviceId
        case activeSessionId
        case googleOAuthClientId
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        roots = try container.decodeIfPresent([RepoRoot].self, forKey: .roots) ?? []
        tunnelHostname = try container.decodeIfPresent(String.self, forKey: .tunnelHostname) ?? "mcp.foodiebro.tech"
        localPort = try container.decodeIfPresent(Int.self, forKey: .localPort) ?? DesktopConfiguration.managedMCPPort
        cloudBaseURL = try container.decodeIfPresent(String.self, forKey: .cloudBaseURL) ?? ""
        organizationSlug = try container.decodeIfPresent(String.self, forKey: .organizationSlug) ?? ""
        organizationId = try container.decodeIfPresent(String.self, forKey: .organizationId) ?? ""
        workspaceId = try container.decodeIfPresent(String.self, forKey: .workspaceId) ?? ""
        membershipId = try container.decodeIfPresent(String.self, forKey: .membershipId) ?? ""
        projectRef = try container.decodeIfPresent(String.self, forKey: .projectRef) ?? ""
        enrolledDeviceId = try container.decodeIfPresent(String.self, forKey: .enrolledDeviceId) ?? ""
        activeSessionId = try container.decodeIfPresent(String.self, forKey: .activeSessionId) ?? ""
        googleOAuthClientId = try container.decodeIfPresent(String.self, forKey: .googleOAuthClientId) ?? ""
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
    var endpoint: String = ""
    var message: String = "尚未設定 managed transport"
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
    case awaitingFirstWork = "AWAITING_FIRST_WORK"
    case enrolling = "ENROLLING"
    case awaitingApproval = "AWAITING_APPROVAL"
    case active = "ACTIVE"
    case connectionInterrupted = "CONNECTION_INTERRUPTED"
    case stopped = "STOPPED"
    case failed = "FAILED"
    case revoked = "REVOKED"

    var cloudConnectionHealth: DesktopCloudConnectionHealth {
        switch self {
        case .active, .awaitingFirstWork:
            .connected
        case .connectionInterrupted, .failed, .revoked:
            .attention
        default:
            .unknown
        }
    }

    var overviewCloudStatus: String {
        switch self {
        case .active: "已連線"
        case .awaitingFirstWork: "已登入，尚無工作"
        case .authenticating, .enrolling, .awaitingApproval: title
        case .connectionInterrupted: "連線中斷"
        case .stopped: "本機身分服務已停止"
        case .failed: "Cloud 狀態需核對"
        case .revoked: "授權已撤銷"
        case .notConfigured: "尚未連線"
        }
    }

    var title: String {
        switch self {
        case .notConfigured: return "未設定"
        case .authenticating: return "登入中"
        case .awaitingFirstWork: return "尚無工作"
        case .enrolling: return "裝置註冊中"
        case .awaitingApproval: return "等待 Cloud 核准"
        case .active: return "Cloud authority active"
        case .connectionInterrupted: return "Cloud 連線中斷，登入憑證保留"
        case .stopped: return "已停止"
        case .failed: return "失敗"
        case .revoked: return "已撤銷"
        }
    }
}

enum DesktopCloudConnectionHealth: Equatable {
    case connected
    case attention
    case unknown
}

struct DesktopIdentityLifecycleSnapshot {
    var state: DesktopIdentityLifecycleState = .notConfigured
    var hasRetainedPlanLoopCredential = false
    var credentialReusable: Bool? = nil
    var deviceId: String = ""
    var sessionId: String = ""
    var lastHeartbeatAt: Date?
    var message: String = "尚未建立 Desktop identity lifecycle"

    var isAccountSignedIn: Bool {
        hasRetainedPlanLoopCredential
    }

    var isCloudAuthorityActive: Bool { state == .active }

    var isAccountConnectionReady: Bool {
        isAccountSignedIn && credentialReusable != false
            && [.awaitingFirstWork, .awaitingApproval, .active].contains(state)
    }

    var canManuallyRecheckConnection: Bool {
        isAccountSignedIn && !isAccountConnectionReady && ![.authenticating, .enrolling].contains(state)
    }

    var accountStatusLabel: String {
        if isAccountSignedIn, credentialReusable == false {
            return "登入憑證需重新驗證"
        }
        switch state {
        case .connectionInterrupted:
            return isAccountSignedIn ? "登入憑證保留，Cloud 連線中斷" : "Cloud 連線中斷，尚未登入"
        case .revoked:
            return "登入憑證保留，裝置授權已撤銷"
        case .authenticating:
            return isAccountSignedIn ? "登入憑證保留，正在重新驗證" : "登入中"
        case .enrolling:
            return isAccountSignedIn ? "登入憑證已取得，正在建立 Cloud 連線" : "正在建立 Cloud 連線"
        case .failed:
            return isAccountSignedIn ? "登入憑證保留，Cloud 狀態需核對" : "尚未登入"
        case .stopped:
            return isAccountSignedIn ? "登入憑證保留，Desktop 服務已停止" : "尚未登入"
        default:
            return isAccountSignedIn ? "已登入" : "尚未登入"
        }
    }
}
