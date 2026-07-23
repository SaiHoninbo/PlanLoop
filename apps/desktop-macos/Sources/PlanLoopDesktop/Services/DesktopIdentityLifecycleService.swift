import Foundation

protocol DesktopIdentityCloudAPI: Sendable {
    func discoverProvider(organizationSlug: String) async throws -> OAuthProviderMetadata
    func requestEnrollmentChallenge(
        accessToken: String,
        deviceId: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
    ) async throws -> EnrollmentChallengeResponse
    func enroll(
        accessToken: String,
        deviceId: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
        idempotencyKey: String,
        challengeId: String,
        nonce: String,
        issuedAt: String,
    ) async throws -> EnrollmentResponse
    func enrollmentStatus(accessToken: String, requestId: String) async throws -> EnrollmentStatusResponse
    func createControlSession(
        accessToken: String,
        deviceId: String,
        workspaceId: String,
        projectRef: String,
    ) async throws -> ControlSessionResponse
    func sendHeartbeat(
        deviceId: String,
        organizationId: String,
        issuedAt: String,
        nonce: String,
        status: String,
        runtimeVersion: String,
    ) async throws -> HeartbeatResponse
    func closeControlSession(accessToken: String, sessionId: String) async throws
}

protocol DesktopOAuthAPI: Sendable {
    func authorize(state: String) async throws -> (code: String, verifier: String)
    func exchangeCode(_ code: String, verifier: String) async throws -> OAuthTokens
    func refreshAccessToken(_ refreshToken: String) async throws -> OAuthTokens
}

protocol DesktopDeviceIdentity: DeviceProofSigner, Sendable {
    func deviceId() throws -> String
    func enrollmentIdempotencyKey(membershipId: String) throws -> String
}

protocol DesktopOAuthTokenPersistence: Sendable {
    func save(_ tokens: OAuthTokens, savedAt: Date) throws
    func read() throws -> StoredOAuthTokens?
    func delete() throws
}

extension CloudDeviceClient: DesktopIdentityCloudAPI {}
extension OAuthPKCEClient: DesktopOAuthAPI {}
extension DeviceIdentityStore: DesktopDeviceIdentity {}
extension OAuthTokenStore: DesktopOAuthTokenPersistence {}

struct DesktopIdentityLifecycleConfiguration {
    let cloudBaseURL: URL
    let organizationSlug: String
    let organizationId: String
    let workspaceId: String
    let membershipId: String
    let projectRef: String

    init(configuration: DesktopConfiguration) throws {
        guard let cloudBaseURL = URL(string: configuration.cloudBaseURL.trimmingCharacters(in: .whitespacesAndNewlines)),
              cloudBaseURL.scheme?.lowercased() == "https",
              cloudBaseURL.host != nil,
              !configuration.organizationSlug.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              UUID(uuidString: configuration.organizationId) != nil,
              UUID(uuidString: configuration.workspaceId) != nil,
              UUID(uuidString: configuration.membershipId) != nil,
              !configuration.projectRef.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw DesktopIdentityLifecycleError.invalidConfiguration
        }
        self.cloudBaseURL = cloudBaseURL
        self.organizationSlug = configuration.organizationSlug.trimmingCharacters(in: .whitespacesAndNewlines)
        self.organizationId = configuration.organizationId.lowercased()
        self.workspaceId = configuration.workspaceId.lowercased()
        self.membershipId = configuration.membershipId.lowercased()
        self.projectRef = configuration.projectRef.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

enum DesktopIdentityLifecycleError: LocalizedError, Equatable {
    case invalidConfiguration
    case providerDiscoveryFailed
    case providerContractInvalid
    case responseBindingMismatch
    case deviceNotActive

    var errorDescription: String? {
        switch self {
        case .invalidConfiguration: return "Desktop identity 設定不完整或不是合法 Cloud binding"
        case .providerDiscoveryFailed: return "Cloud OAuth provider discovery 失敗"
        case .providerContractInvalid: return "Cloud OAuth provider 未提供 PKCE S256 contract"
        case .responseBindingMismatch: return "Cloud 回應與 Desktop identity binding 不一致"
        case .deviceNotActive: return "Cloud 尚未將 Desktop device 狀態設為 ACTIVE"
        }
    }
}

@MainActor
final class DesktopIdentityLifecycleService: ObservableObject {
    @Published private(set) var snapshot = DesktopIdentityLifecycleSnapshot()

    var onAuthorityChanged: ((DesktopIdentityAuthority?) -> Void)?

    private let identity: any DesktopDeviceIdentity
    private let tokenStore: any DesktopOAuthTokenPersistence
    private let cloudFactory: (URL, any DeviceProofSigner) -> any DesktopIdentityCloudAPI
    private let oauthFactory: (OAuthConfiguration) -> any DesktopOAuthAPI
    private let heartbeatIntervalNanoseconds: UInt64
    private var lifecycleTask: Task<Void, Never>?
    private var heartbeatTask: Task<Void, Never>?
    private var activeAuthority: DesktopIdentityAuthority?

    init(
        identity: any DesktopDeviceIdentity = DeviceIdentityStore(),
        tokenStore: any DesktopOAuthTokenPersistence = OAuthTokenStore(),
        cloudFactory: @escaping (URL, any DeviceProofSigner) -> any DesktopIdentityCloudAPI = { url, identity in
            CloudDeviceClient(baseURL: url, identity: identity)
        },
        oauthFactory: @escaping (OAuthConfiguration) -> any DesktopOAuthAPI = { configuration in
            OAuthPKCEClient(configuration: configuration)
        },
        heartbeatIntervalNanoseconds: UInt64 = 30_000_000_000,
    ) {
        self.identity = identity
        self.tokenStore = tokenStore
        self.cloudFactory = cloudFactory
        self.oauthFactory = oauthFactory
        self.heartbeatIntervalNanoseconds = heartbeatIntervalNanoseconds
    }

    func start(configuration: DesktopConfiguration) {
        stop()
        do {
            let lifecycleConfiguration = try DesktopIdentityLifecycleConfiguration(configuration: configuration)
            snapshot = DesktopIdentityLifecycleSnapshot(state: .authenticating, message: "正在向 Cloud 取得 OAuth provider metadata…")
            lifecycleTask = Task { [weak self] in
                guard let self else { return }
                do {
                    try await self.run(configuration: lifecycleConfiguration)
                } catch is CancellationError {
                    return
                } catch {
                    self.failClosed(error.localizedDescription)
                }
            }
        } catch {
            failClosed(error.localizedDescription)
        }
    }

    func stop() {
        lifecycleTask?.cancel()
        lifecycleTask = nil
        heartbeatTask?.cancel()
        heartbeatTask = nil
        activeAuthority = nil
        onAuthorityChanged?(nil)
        snapshot.state = .stopped
        snapshot.deviceId = ""
        snapshot.sessionId = ""
        snapshot.message = "Desktop identity lifecycle 已停止"
    }

    func signOut() {
        stop()
        do {
            try tokenStore.delete()
        } catch {
            snapshot.state = .failed
            snapshot.message = "OAuth credentials 清除失敗：\(error.localizedDescription)"
        }
    }

    private func run(configuration: DesktopIdentityLifecycleConfiguration) async throws {
        let cloud = cloudFactory(configuration.cloudBaseURL, identity)
        let provider: OAuthProviderMetadata
        do {
            provider = try await cloud.discoverProvider(organizationSlug: configuration.organizationSlug)
        } catch {
            throw DesktopIdentityLifecycleError.providerDiscoveryFailed
        }
        guard provider.pkceMethod == "S256" else { throw DesktopIdentityLifecycleError.providerContractInvalid }

        let oauth = oauthFactory(OAuthConfiguration(
            authorizationEndpoint: provider.authorizationEndpoint,
            tokenEndpoint: provider.tokenEndpoint,
            clientId: provider.clientId,
            redirectURI: provider.redirectUri,
            scopes: provider.scopes,
        ))
        let tokens = try await loadOrAuthorize(oauth: oauth)
        let accessToken = tokens.accessToken
        let deviceId = try identity.deviceId()
        let idempotencyKey = try identity.enrollmentIdempotencyKey(membershipId: configuration.membershipId)

        snapshot.state = .enrolling
        snapshot.deviceId = deviceId
        snapshot.message = "正在建立 Cloud enrollment challenge…"
        let challenge = try await cloud.requestEnrollmentChallenge(
            accessToken: accessToken,
            deviceId: deviceId,
            organizationId: configuration.organizationId,
            workspaceId: configuration.workspaceId,
            membershipId: configuration.membershipId,
        )
        guard challenge.deviceId == deviceId,
              challenge.organizationId == configuration.organizationId,
              challenge.workspaceId == configuration.workspaceId else {
            throw DesktopIdentityLifecycleError.responseBindingMismatch
        }

        let issuedAt = ISO8601DateFormatter().string(from: Date())
        let enrollment = try await cloud.enroll(
            accessToken: accessToken,
            deviceId: deviceId,
            organizationId: configuration.organizationId,
            workspaceId: configuration.workspaceId,
            membershipId: configuration.membershipId,
            idempotencyKey: idempotencyKey,
            challengeId: challenge.challengeId,
            nonce: challenge.nonce,
            issuedAt: issuedAt,
        )
        guard enrollment.deviceId == deviceId else { throw DesktopIdentityLifecycleError.responseBindingMismatch }

        snapshot.state = .awaitingApproval
        snapshot.message = "等待 workspace owner／admin 核准 Cloud enrollment；Desktop 不會自行核准"
        let status = try await cloud.enrollmentStatus(accessToken: accessToken, requestId: enrollment.requestId)
        guard status.requestId == enrollment.requestId,
              status.deviceId == deviceId else {
            throw DesktopIdentityLifecycleError.responseBindingMismatch
        }
        switch status.requestStatus {
        case "PENDING":
            snapshot.state = .awaitingApproval
            snapshot.message = "等待 workspace owner／admin 核准；heartbeat 與 session 均保持停止"
            return
        case "REJECTED", "EXPIRED", "CANCELLED":
            throw DesktopIdentityLifecycleError.deviceNotActive
        case "APPROVED":
            guard status.deviceStatus == "ACTIVE" else {
                throw DesktopIdentityLifecycleError.deviceNotActive
            }
        default:
            throw DesktopIdentityLifecycleError.responseBindingMismatch
        }

        let session = try await cloud.createControlSession(
            accessToken: accessToken,
            deviceId: deviceId,
            workspaceId: configuration.workspaceId,
            projectRef: configuration.projectRef,
        )
        guard session.deviceId == deviceId,
              session.workspaceId == configuration.workspaceId,
              session.status == "ACTIVE" else {
            throw DesktopIdentityLifecycleError.responseBindingMismatch
        }

        let authority = DesktopIdentityAuthority(
            deviceId: deviceId,
            sessionId: session.sessionId,
            organizationId: configuration.organizationId,
            workspaceId: configuration.workspaceId,
            membershipId: configuration.membershipId,
            deviceStatus: status.deviceStatus,
            sessionStatus: session.status,
        )
        activeAuthority = authority
        snapshot = DesktopIdentityLifecycleSnapshot(
            state: .active,
            deviceId: authority.deviceId,
            sessionId: authority.sessionId,
            message: "Cloud 已建立 ACTIVE device／session；Desktop broker 將使用此 binding",
        )
        onAuthorityChanged?(authority)
        startHeartbeat(cloud: cloud, authority: authority, configuration: configuration)
    }

    private func loadOrAuthorize(oauth: any DesktopOAuthAPI) async throws -> OAuthTokens {
        if let stored = try tokenStore.read() {
            if !stored.isExpired { return stored.tokens }
            if let refreshToken = stored.tokens.refreshToken {
                let refreshed = try await oauth.refreshAccessToken(refreshToken)
                let merged = OAuthTokens(
                    accessToken: refreshed.accessToken,
                    tokenType: refreshed.tokenType,
                    expiresIn: refreshed.expiresIn,
                    refreshToken: refreshed.refreshToken ?? refreshToken,
                )
                try tokenStore.save(merged, savedAt: Date())
                return merged
            }
            try tokenStore.delete()
        }

        let authorization = try await oauth.authorize(state: UUID().uuidString)
        let tokens = try await oauth.exchangeCode(authorization.code, verifier: authorization.verifier)
        try tokenStore.save(tokens, savedAt: Date())
        return tokens
    }

    private func startHeartbeat(
        cloud: any DesktopIdentityCloudAPI,
        authority: DesktopIdentityAuthority,
        configuration: DesktopIdentityLifecycleConfiguration,
    ) {
        heartbeatTask?.cancel()
        heartbeatTask = Task { [weak self] in
            guard let self else { return }
            while !Task.isCancelled {
                do {
                    let response = try await cloud.sendHeartbeat(
                        deviceId: authority.deviceId,
                        organizationId: configuration.organizationId,
                        issuedAt: ISO8601DateFormatter().string(from: Date()),
                        nonce: UUID().uuidString.lowercased(),
                        status: "ONLINE",
                        runtimeVersion: "PlanLoopDesktop/1.0",
                    )
                    guard response.deviceId == authority.deviceId else {
                        throw DesktopIdentityLifecycleError.responseBindingMismatch
                    }
                    snapshot.lastHeartbeatAt = Date()
                    snapshot.message = "Cloud heartbeat 已確認 device binding"
                    try await Task.sleep(nanoseconds: heartbeatIntervalNanoseconds)
                } catch is CancellationError {
                    return
                } catch {
                    failClosed("heartbeat fail closed：\(error.localizedDescription)")
                    return
                }
            }
        }
    }

    private func failClosed(_ message: String) {
        lifecycleTask?.cancel()
        lifecycleTask = nil
        heartbeatTask?.cancel()
        heartbeatTask = nil
        activeAuthority = nil
        onAuthorityChanged?(nil)
        snapshot.state = message.localizedCaseInsensitiveContains("heartbeat") ? .revoked : .failed
        snapshot.deviceId = ""
        snapshot.sessionId = ""
        snapshot.message = message
    }
}

struct DesktopIdentityAuthority: Equatable {
    let deviceId: String
    let sessionId: String
    let organizationId: String
    let workspaceId: String
    let membershipId: String
    let deviceStatus: String
    let sessionStatus: String
}
