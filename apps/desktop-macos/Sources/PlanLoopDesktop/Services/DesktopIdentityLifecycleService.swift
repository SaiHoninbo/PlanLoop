import CryptoKit
import Foundation
import os

struct DesktopIdentityLifecycleTraceEvent: Equatable, Sendable {
    let stage: String
    let detail: String
}

enum DesktopRepositoryAuthorityOperation: Sendable {
    case establishExistingAuthority
    case declareOrRebindConfiguredRepositories
}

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
    func approveEnrollment(accessToken: String, requestId: String) async throws -> EnrollmentApprovalResponse
    func createControlSession(
        accessToken: String,
        deviceId: String,
        workspaceId: String,
        projectRef: String,
    ) async throws -> ControlSessionResponse
    func registerEndpoint(
        accessToken: String,
        deviceId: String,
        endpointIdentity: String,
    ) async throws -> EndpointRegistrationResponse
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

/// Optional, explicit transport for the one-time Genesis provider adoption.
/// It is deliberately not part of `DesktopIdentityCloudAPI`, so normal
/// identity lifecycle implementations and mocks cannot accidentally acquire
/// this operation by conforming to the baseline API.
protocol DesktopProviderGoalAdoptionCloudAPI: Sendable {
    func adoptInitialProviderGoal(
        accessToken: String,
        input: InitialProviderGoalAdoptionInput,
    ) async throws -> ProviderGoalAdoptionResponse
}

/// Optional, explicit transport for zero-to-one Genesis admission. Keeping it
/// separate from the baseline lifecycle prevents ordinary startup/login from
/// ever creating a Goal as a side effect.
protocol DesktopGenesisAdmissionCloudAPI: Sendable {
    func admitInitialGenesis(
        accessToken: String,
        input: InitialGenesisAdmissionInput,
    ) async throws -> GenesisAdmissionResponse
}

protocol DesktopLeaseCloudAPI: Sendable {
    func acquireDesktopLease(
        accessToken: String,
        deviceId: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
    ) async throws -> DesktopLeaseResponse
    func releaseDesktopLease(
        accessToken: String,
        deviceId: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
    ) async throws
}

protocol DesktopRepoDiscoveryCloudAPI: Sendable {
    func discoverDeclaredRepositories(accessToken: String, workspaceId: String, deviceId: String) async throws -> DeviceRepositoryDiscoveryResponse
}

@MainActor protocol DesktopOAuthAPI: Sendable {
    func authorize(state: String) async throws -> (code: String, verifier: String)
    func exchangeCode(_ code: String, verifier: String) async throws -> OAuthTokens
    func refreshAccessToken(_ refreshToken: String) async throws -> OAuthTokens
}

protocol DesktopDeviceIdentity: DeviceProofSigner, Sendable {
    func deviceId() throws -> String
    func enrollmentIdempotencyKey(membershipId: String) throws -> String
}

protocol AsyncDesktopDeviceIdentity: DesktopDeviceIdentity, AsyncDeviceProofSigner {
    func deviceIdAsync() async throws -> String
    func enrollmentIdempotencyKeyAsync(membershipId: String) async throws -> String
}

protocol DesktopOAuthTokenPersistence: Sendable {
    func save(_ tokens: OAuthTokens, savedAt: Date) throws
    func read() throws -> StoredOAuthTokens?
    func delete() throws
}

protocol AsyncDesktopOAuthTokenPersistence: DesktopOAuthTokenPersistence {
    func saveAsync(_ tokens: OAuthTokens, savedAt: Date) async throws
    func readAsync() async throws -> StoredOAuthTokens?
    func deleteAsync() async throws
}

/// Marker contract for token stores that can persist and retrieve credentials
/// bound to an exact OAuth provider and organization. Legacy token stores only
/// expose `StoredOAuthTokens` and are intentionally never trusted for resume.
protocol DesktopBoundOAuthCredentialPersistence: DesktopOAuthTokenPersistence {
    func saveBound(_ credential: StoredOAuthCredential) throws
    func readBound() throws -> StoredOAuthCredential?
}

protocol AsyncDesktopBoundOAuthCredentialPersistence: DesktopBoundOAuthCredentialPersistence, AsyncDesktopOAuthTokenPersistence {
    func saveBoundAsync(_ credential: StoredOAuthCredential) async throws
    func readBoundAsync() async throws -> StoredOAuthCredential?
}

extension CloudDeviceClient: DesktopIdentityCloudAPI {}
extension CloudDeviceClient: DesktopProviderGoalAdoptionCloudAPI {}
extension CloudDeviceClient: DesktopGenesisAdmissionCloudAPI {}
extension CloudDeviceClient: DesktopLeaseCloudAPI {}
extension CloudDeviceClient: DesktopRepoDiscoveryCloudAPI {}
extension OAuthPKCEClient: DesktopOAuthAPI {}
extension DeviceIdentityStore: DesktopDeviceIdentity {}
extension DeviceIdentityStore: AsyncDesktopDeviceIdentity {}
extension OAuthTokenStore: DesktopOAuthTokenPersistence {}
extension OAuthTokenStore: AsyncDesktopOAuthTokenPersistence {}
extension OAuthTokenStore: DesktopBoundOAuthCredentialPersistence {}
extension OAuthTokenStore: AsyncDesktopBoundOAuthCredentialPersistence {}

struct DesktopIdentityLifecycleConfiguration {
    let configuration: DesktopConfiguration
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
        self.configuration = configuration
        self.cloudBaseURL = cloudBaseURL
        self.organizationSlug = configuration.organizationSlug.trimmingCharacters(in: .whitespacesAndNewlines)
        self.organizationId = configuration.organizationId.lowercased()
        self.workspaceId = configuration.workspaceId.lowercased()
        self.membershipId = configuration.membershipId.lowercased()
        self.projectRef = configuration.projectRef.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

private struct PendingEnrollmentApprovalContext: Sendable {
    let accessToken: String
    let requestId: String
    let deviceId: String
    let configuration: DesktopIdentityLifecycleConfiguration
    let repositoryOperation: DesktopRepositoryAuthorityOperation
}

private struct ActiveDesktopLeaseContext: Sendable {
    let cloud: any DesktopLeaseCloudAPI
    let accessToken: String
    let deviceId: String
    let organizationId: String
    let workspaceId: String
    let membershipId: String
}

enum DesktopIdentityLifecycleError: LocalizedError, Equatable {
    case invalidConfiguration
    case providerDiscoveryFailed
    case providerContractInvalid
    case oauthCredentialInvalid
    case responseBindingMismatch
    case deviceNotActive
    case desktopConcurrencyLimitReached
    case desktopLeaseUnavailable
    case localRepositoryDeclarationRebindRequired
    case providerGoalAdoptionUnavailable
    case genesisAdmissionUnavailable

    var errorDescription: String? {
        switch self {
        case .invalidConfiguration: return "Desktop identity 設定不完整或不是合法 Cloud binding"
        case .providerDiscoveryFailed: return "Cloud OAuth provider discovery 失敗"
        case .providerContractInvalid: return "Cloud OAuth provider 未提供 PKCE S256 contract"
        case .oauthCredentialInvalid: return "OAuth credential contract 無法安全驗證"
        case .responseBindingMismatch: return "Cloud 回應與 Desktop identity binding 不一致"
        case .deviceNotActive: return "Cloud 尚未將 Desktop device 狀態設為 ACTIVE"
        case .desktopConcurrencyLimitReached: return "此帳號目前已達 Desktop 同時使用上限"
        case .desktopLeaseUnavailable: return "Desktop lease authority 尚未可用，為安全起見不啟動 runtime"
        case .localRepositoryDeclarationRebindRequired: return "本機 Repo 與既有 Cloud declaration 不一致；需由獨立授權的 declaration／rebind operation 處理"
        case .providerGoalAdoptionUnavailable: return "目前 Cloud client 未提供明確的 Genesis provider Goal adoption operation"
        case .genesisAdmissionUnavailable: return "目前 Cloud client 未提供明確的 zero-to-one Genesis admission operation"
        }
    }
}

enum DesktopRepositoryDiscoveryValidator {
    private static let canonicalAliasPattern = try! NSRegularExpression(pattern: "^[a-z0-9][a-z0-9._-]{0,63}$")
    private static let identifierPattern = try! NSRegularExpression(pattern: "^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
    private static let digestPattern = try! NSRegularExpression(pattern: "^[a-f0-9]{64}$")
    private static let requiredScopes = Set(["repository:list", "repository:resolve"])
    private static let maximumLifetime: TimeInterval = 300
    private static let maximumClockSkew: TimeInterval = 30

    static func validate(
        _ response: DeviceRepositoryDiscoveryResponse,
        workspaceId: String,
        deviceId: String,
        membershipId: String,
        now: Date = Date(),
    ) throws -> DeviceRepositoryDiscoveryResponse {
        let authority = response.authority
        let projection = response.projection
        guard authority.authorityVersion == 1,
              authority.authorityKind == "WORKSPACE_REPO_DISCOVERY",
              matches(identifierPattern, authority.authorityId),
              authority.workspaceId == workspaceId,
              authority.deviceId == deviceId,
              authority.membershipId == membershipId,
              authority.authorityRevision > 0,
              authority.authorityRevision == projection.registryRevision,
              Set(authority.scope) == requiredScopes,
              authority.scope.count == requiredScopes.count,
              projection.projectionVersion == 1,
              projection.workspaceId == workspaceId,
              projection.deviceId == deviceId,
              projection.membershipId == membershipId,
              projection.registryRevision > 0,
              authority.projectionDigest == projection.projectionDigest,
              matches(digestPattern, projection.projectionDigest),
              authority.issuedAt == projection.issuedAt,
              authority.expiresAt == projection.expiresAt,
              let issuedAt = parseTimestamp(projection.issuedAt),
              let expiresAt = parseTimestamp(projection.expiresAt),
              issuedAt <= now.addingTimeInterval(maximumClockSkew),
              expiresAt > now,
              expiresAt.timeIntervalSince(issuedAt) > 0,
              expiresAt.timeIntervalSince(issuedAt) <= maximumLifetime else {
            throw DesktopIdentityLifecycleError.responseBindingMismatch
        }

        var logicalRepositoryIds = Set<String>()
        var aliases = Set<String>()
        for repository in projection.repositories {
            guard matches(identifierPattern, repository.logicalRepositoryId),
                  logicalRepositoryIds.insert(repository.logicalRepositoryId).inserted,
                  matches(canonicalAliasPattern, repository.canonicalAlias),
                  aliases.insert(repository.canonicalAlias).inserted,
                  !repository.displayName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  repository.displayName.count <= 256,
                  DesktopStore.normalizeRemoteIdentity(repository.normalizedRemoteIdentity) == repository.normalizedRemoteIdentity,
                  !repository.defaultBranch.isEmpty,
                  repository.defaultBranch.count <= 255,
                  !repository.defaultBranch.contains(where: { $0.isWhitespace }),
                  repository.location.workspaceId == workspaceId,
                  repository.location.deviceId == deviceId,
                  matches(digestPattern, repository.location.canonicalRepoPathHash),
                  repository.location.locationRevision > 0,
                  Set(repository.synonyms).count == repository.synonyms.count else {
                throw DesktopIdentityLifecycleError.responseBindingMismatch
            }
            for synonym in repository.synonyms {
                guard synonym != repository.canonicalAlias,
                      matches(canonicalAliasPattern, synonym),
                      aliases.insert(synonym).inserted else {
                    throw DesktopIdentityLifecycleError.responseBindingMismatch
                }
            }
        }
        guard projectionDigest(projection) == projection.projectionDigest else {
            throw DesktopIdentityLifecycleError.responseBindingMismatch
        }
        return response
    }

    static func projectionDigest(_ projection: DeviceRepositoryDiscoveryProjection) -> String {
        let repositories = projection.repositories
            .sorted { $0.logicalRepositoryId < $1.logicalRepositoryId }
            .map { repository -> String in
                let synonyms = repository.synonyms.sorted().map(jsonString).joined(separator: ",")
                return "{" +
                    "\"logicalRepositoryId\":\(jsonString(repository.logicalRepositoryId))," +
                    "\"canonicalAlias\":\(jsonString(repository.canonicalAlias))," +
                    "\"synonyms\":[\(synonyms)]," +
                    "\"displayName\":\(jsonString(repository.displayName))," +
                    "\"normalizedRemoteIdentity\":\(jsonString(repository.normalizedRemoteIdentity))," +
                    "\"defaultBranch\":\(jsonString(repository.defaultBranch))," +
                    "\"location\":{" +
                    "\"workspaceId\":\(jsonString(repository.location.workspaceId))," +
                    "\"deviceId\":\(jsonString(repository.location.deviceId))," +
                    "\"canonicalRepoPathHash\":\(jsonString(repository.location.canonicalRepoPathHash))," +
                    "\"locationRevision\":\(repository.location.locationRevision)" +
                    "}}"
            }
            .joined(separator: ",")
        let fields: [(String, String)] = [
            ("projection_version", String(projection.projectionVersion)),
            ("workspace_id", projection.workspaceId),
            ("device_id", projection.deviceId),
            ("membership_id", projection.membershipId),
            ("registry_revision", String(projection.registryRevision)),
            ("issued_at", projection.issuedAt),
            ("expires_at", projection.expiresAt),
            ("repositories", "[\(repositories)]"),
        ]
        let body = fields.map { lengthPrefixed($0.0) + lengthPrefixed($0.1) }.joined()
        let bytes = Data("PLANLOOP_REPOSITORY_REGISTRY_PROJECTION_V1.1\n\(body)".utf8)
        return SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    }

    private static func matches(_ expression: NSRegularExpression, _ value: String) -> Bool {
        expression.firstMatch(in: value, range: NSRange(value.startIndex..., in: value))?.range == NSRange(value.startIndex..., in: value)
    }

    private static func parseTimestamp(_ value: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = fractional.date(from: value) { return date }
        return ISO8601DateFormatter().date(from: value)
    }

    private static func lengthPrefixed(_ value: String) -> String {
        "\(value.lengthOfBytes(using: .utf8)):\(value)"
    }

    private static func jsonString(_ value: String) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: [value]),
              let encoded = String(data: data, encoding: .utf8),
              encoded.count >= 2 else { return "\"\"" }
        return String(encoded.dropFirst().dropLast())
    }
}

@MainActor
final class DesktopIdentityLifecycleService: ObservableObject {
    @Published private(set) var snapshot = DesktopIdentityLifecycleSnapshot()
    @Published private(set) var isApprovingPendingEnrollment = false

    var hasPendingEnrollmentApproval: Bool { pendingEnrollmentContext != nil }

    var onAuthorityChanged: ((DesktopIdentityAuthority?) -> Void)?
    var onTrace: ((DesktopIdentityLifecycleTraceEvent) -> Void)?
    private(set) var traceEvents: [DesktopIdentityLifecycleTraceEvent] = []
    private(set) var startInvocationCount = 0
    private(set) var stopInvocationCount = 0

    private let identity: any DesktopDeviceIdentity
    private let tokenStore: any DesktopOAuthTokenPersistence
    private let cloudFactory: (URL, any DeviceProofSigner) -> any DesktopIdentityCloudAPI
    private let oauthFactory: @MainActor (OAuthConfiguration) -> any DesktopOAuthAPI
    private let managedRuntimeStore: ManagedMCPRuntimeConfigurationStoring?
    private let lifecycleTraceFileChannel: LifecycleTraceFileChannel?
    private let userInfoProbe: any OidcUserInfoCompatibilityProbing
    private let heartbeatIntervalNanoseconds: UInt64
    private let logger = Logger(subsystem: "com.planloop.desktop", category: "identity-lifecycle")
    private var lifecycleTask: Task<Void, Never>?
    private var heartbeatTask: Task<Void, Never>?
    private var activeAuthority: DesktopIdentityAuthority?
    private var pendingEnrollmentContext: PendingEnrollmentApprovalContext?
    private var activeDesktopLease: ActiveDesktopLeaseContext?

    init(
        identity: any DesktopDeviceIdentity = DeviceIdentityStore(),
        tokenStore: any DesktopOAuthTokenPersistence = OAuthTokenStore(),
        cloudFactory: @escaping (URL, any DeviceProofSigner) -> any DesktopIdentityCloudAPI = { url, identity in
            CloudDeviceClient(baseURL: url, identity: identity)
        },
        oauthFactory: @escaping @MainActor (OAuthConfiguration) -> any DesktopOAuthAPI = { configuration in
            OAuthPKCEClient(configuration: configuration)
        },
        managedRuntimeStore: ManagedMCPRuntimeConfigurationStoring? = nil,
        lifecycleTraceFileChannel: LifecycleTraceFileChannel? = try? LifecycleTraceFileChannel(),
        userInfoProbe: any OidcUserInfoCompatibilityProbing = OidcUserInfoCompatibilityProbe(),
        heartbeatIntervalNanoseconds: UInt64 = 30_000_000_000,
    ) {
        self.identity = identity
        self.tokenStore = tokenStore
        self.cloudFactory = cloudFactory
        self.oauthFactory = oauthFactory
        self.managedRuntimeStore = managedRuntimeStore
        self.lifecycleTraceFileChannel = lifecycleTraceFileChannel
        self.userInfoProbe = userInfoProbe
        self.heartbeatIntervalNanoseconds = heartbeatIntervalNanoseconds
    }

    func start(
        configuration: DesktopConfiguration,
        repositoryOperation: DesktopRepositoryAuthorityOperation = .establishExistingAuthority,
    ) {
        startInvocationCount += 1
        trace("start.enter", detail: "invocation=\(startInvocationCount)")
        stop()
        do {
            let lifecycleConfiguration = try DesktopIdentityLifecycleConfiguration(configuration: configuration)
            trace("configuration.validated", detail: "host=\(lifecycleConfiguration.cloudBaseURL.host ?? "-")")
            snapshot = DesktopIdentityLifecycleSnapshot(state: .authenticating, message: "正在向 Cloud 取得 OAuth provider metadata…")
            lifecycleTask = Task { @MainActor [weak self] in
                guard let self else { return }
                self.trace("lifecycleTask.enter")
                do {
                    try await self.run(
                        configuration: lifecycleConfiguration,
                        repositoryOperation: repositoryOperation,
                    )
                } catch is CancellationError {
                    self.trace("lifecycleTask.cancelled")
                    return
                } catch {
                    self.trace("lifecycleTask.failed", detail: "errorType=\(String(reflecting: type(of: error)))")
                    self.failClosed(error.localizedDescription)
                }
            }
            trace("lifecycleTask.created")
        } catch {
            trace("configuration.invalid", detail: "errorType=\(String(reflecting: type(of: error)))")
            failClosed(error.localizedDescription)
        }
    }

    func stop() {
        stopInvocationCount += 1
        trace("stop.enter", detail: "invocation=\(stopInvocationCount)")
        lifecycleTask?.cancel()
        lifecycleTask = nil
        heartbeatTask?.cancel()
        heartbeatTask = nil
        releaseDesktopLeaseIfHeld()
        activeAuthority = nil
        pendingEnrollmentContext = nil
        isApprovingPendingEnrollment = false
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

    /// Performs provider adoption only when the caller explicitly supplies a
    /// cloud client that implements the separate adoption capability. This is
    /// intentionally absent from `start` and therefore cannot run as a side
    /// effect of ordinary Desktop identity bootstrap.
    func adoptInitialProviderGoal(
        cloud: any DesktopIdentityCloudAPI,
        accessToken: String,
        input: InitialProviderGoalAdoptionInput,
    ) async throws -> ProviderGoalAdoptionResponse {
        guard let adoptionCloud = cloud as? any DesktopProviderGoalAdoptionCloudAPI else {
            throw DesktopIdentityLifecycleError.providerGoalAdoptionUnavailable
        }
        return try await adoptionCloud.adoptInitialProviderGoal(accessToken: accessToken, input: input)
    }

    /// Creates the first Cloud-authoritative Goal only when an explicit caller
    /// supplies the full Genesis contract/evidence input. This method is never
    /// invoked from `start`, login, heartbeat, or any normal lifecycle path.
    func admitInitialGenesis(
        cloud: any DesktopIdentityCloudAPI,
        accessToken: String,
        input: InitialGenesisAdmissionInput,
    ) async throws -> GenesisAdmissionResponse {
        guard let genesisCloud = cloud as? any DesktopGenesisAdmissionCloudAPI else {
            throw DesktopIdentityLifecycleError.genesisAdmissionUnavailable
        }
        return try await genesisCloud.admitInitialGenesis(accessToken: accessToken, input: input)
    }

    private func run(
        configuration: DesktopIdentityLifecycleConfiguration,
        repositoryOperation: DesktopRepositoryAuthorityOperation,
    ) async throws {
        trace("run.enter")
        let cloud = cloudFactory(configuration.cloudBaseURL, identity)
        if let traceableCloud = cloud as? CloudDeviceClientTraceConfigurable {
            let traceChannel = lifecycleTraceFileChannel
            traceableCloud.setTraceHandler { [weak self, traceChannel] event in
                traceChannel?.append(stage: event.stage)
                Task { @MainActor [weak self] in
                    self?.trace(event.stage, detail: event.detail, persistToFile: false)
                }
            }
        }
        trace("cloudClient.created", detail: "host=\(configuration.cloudBaseURL.host ?? "-")")
        let provider: OAuthProviderMetadata
        do {
            provider = try await cloud.discoverProvider(organizationSlug: configuration.organizationSlug)
        } catch {
            trace("providerDiscovery.failed", detail: "errorType=\(String(reflecting: type(of: error)))")
            throw DesktopIdentityLifecycleError.providerDiscoveryFailed
        }
        trace("providerDiscovery.completed", detail: "pkce=\(provider.pkceMethod)")
        guard provider.pkceMethod == "S256", !provider.canonicalAudience.isEmpty else {
            throw DesktopIdentityLifecycleError.providerContractInvalid
        }

        let oauth = oauthFactory(OAuthConfiguration(
            authorizationEndpoint: provider.authorizationEndpoint,
            tokenEndpoint: provider.tokenEndpoint,
            clientId: provider.clientId,
            audience: provider.canonicalAudience,
            redirectURI: provider.redirectUri,
            scopes: provider.scopes,
        ))
        if let traceableOAuth = oauth as? OAuthPKCETraceConfigurable {
            traceableOAuth.setTraceHandler { [weak self] event in
                self?.trace(event.stage, detail: event.detail)
            }
        }
        trace("oauthClient.created")
        let tokens = try await loadOrAuthorize(
            oauth: oauth,
            provider: provider,
            configuration: configuration,
        )
        trace("oauthAuthorization.completed")
        let accessToken = tokens.accessToken
        trace("userinfoProbe.started")
        let userInfoOutcome = await userInfoProbe.probe(provider: provider, accessToken: accessToken)
        switch userInfoOutcome {
        case .completed(let diagnostic):
            trace("userinfoProbe.completed", detail: diagnostic.traceDetail)
        case .failed(let failure):
            trace("userinfoProbe.failed", detail: "failureClass=\(failure.rawValue)")
        }
        try Task.checkCancellation()
        let deviceId: String
        let idempotencyKey: String
        if let asyncIdentity = identity as? any AsyncDesktopDeviceIdentity {
            deviceId = try await asyncIdentity.deviceIdAsync()
            idempotencyKey = try await asyncIdentity.enrollmentIdempotencyKeyAsync(
                membershipId: configuration.membershipId,
            )
        } else {
            deviceId = try identity.deviceId()
            idempotencyKey = try identity.enrollmentIdempotencyKey(membershipId: configuration.membershipId)
        }

        snapshot.state = .enrolling
        snapshot.deviceId = deviceId
        snapshot.message = "正在建立 Cloud enrollment challenge…"
        let challenge: EnrollmentChallengeResponse
        do {
            challenge = try await cloud.requestEnrollmentChallenge(
                accessToken: accessToken,
                deviceId: deviceId,
                organizationId: configuration.organizationId,
                workspaceId: configuration.workspaceId,
                membershipId: configuration.membershipId,
            )
        } catch let error as CloudDeviceClientError where error.isActiveDeviceReenrollmentForbidden {
            snapshot.message = "Cloud 已確認此 installation 的 ACTIVE device，正在恢復既有 authority session…"
            try await acquireDesktopLeaseIfAvailable(
                cloud: cloud,
                accessToken: accessToken,
                deviceId: deviceId,
                configuration: configuration,
            )
            try await establishActiveAuthority(
                cloud: cloud,
                accessToken: accessToken,
                deviceId: deviceId,
                deviceStatus: "ACTIVE",
                configuration: configuration,
                repositoryOperation: repositoryOperation,
            )
            return
        }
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

        let status = try await cloud.enrollmentStatus(accessToken: accessToken, requestId: enrollment.requestId)
        guard status.requestId == enrollment.requestId,
              status.deviceId == deviceId else {
            throw DesktopIdentityLifecycleError.responseBindingMismatch
        }
        switch status.requestStatus {
        case "PENDING":
            snapshot.state = .awaitingApproval
            pendingEnrollmentContext = PendingEnrollmentApprovalContext(
                accessToken: accessToken,
                requestId: enrollment.requestId,
                deviceId: deviceId,
                configuration: configuration,
                repositoryOperation: repositoryOperation,
            )
            snapshot.message = "等待 workspace owner／admin 核准；請按「核准此裝置 enrollment」；heartbeat 與 session 均保持停止"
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

        try await acquireDesktopLeaseIfAvailable(
            cloud: cloud,
            accessToken: accessToken,
            deviceId: deviceId,
            configuration: configuration,
        )
        try await establishActiveAuthority(
            cloud: cloud,
            accessToken: accessToken,
            deviceId: deviceId,
            deviceStatus: status.deviceStatus,
            configuration: configuration,
            repositoryOperation: repositoryOperation,
        )
    }

    func approvePendingEnrollment() async {
        guard let context = pendingEnrollmentContext, !isApprovingPendingEnrollment else { return }
        isApprovingPendingEnrollment = true
        defer { isApprovingPendingEnrollment = false }

        do {
            let cloud = cloudFactory(context.configuration.cloudBaseURL, identity)
            let approval = try await cloud.approveEnrollment(
                accessToken: context.accessToken,
                requestId: context.requestId,
            )
            guard approval.requestId == context.requestId,
                  approval.deviceId == context.deviceId,
                  approval.status == "ACTIVE" else {
                throw DesktopIdentityLifecycleError.responseBindingMismatch
            }

            let status = try await cloud.enrollmentStatus(
                accessToken: context.accessToken,
                requestId: context.requestId,
            )
            guard status.requestId == context.requestId,
                  status.deviceId == context.deviceId,
                  status.requestStatus == "APPROVED",
                  status.deviceStatus == "ACTIVE" else {
                throw DesktopIdentityLifecycleError.responseBindingMismatch
            }

            try await acquireDesktopLeaseIfAvailable(
                cloud: cloud,
                accessToken: context.accessToken,
                deviceId: context.deviceId,
                configuration: context.configuration,
            )
            try await establishActiveAuthority(
                cloud: cloud,
                accessToken: context.accessToken,
                deviceId: context.deviceId,
                deviceStatus: status.deviceStatus,
                configuration: context.configuration,
                repositoryOperation: context.repositoryOperation,
            )
            pendingEnrollmentContext = nil
        } catch {
            pendingEnrollmentContext = nil
            failClosed(error.localizedDescription)
        }
    }

    private func acquireDesktopLeaseIfAvailable(
        cloud: any DesktopIdentityCloudAPI,
        accessToken: String,
        deviceId: String,
        configuration: DesktopIdentityLifecycleConfiguration,
    ) async throws {
        guard let leaseCloud = cloud as? any DesktopLeaseCloudAPI else {
            if managedRuntimeStore != nil { throw DesktopIdentityLifecycleError.desktopLeaseUnavailable }
            return
        }
        do {
            let lease = try await leaseCloud.acquireDesktopLease(
                accessToken: accessToken,
                deviceId: deviceId,
                organizationId: configuration.organizationId,
                workspaceId: configuration.workspaceId,
                membershipId: configuration.membershipId,
            )
            let leaseDateFormatter = ISO8601DateFormatter()
            leaseDateFormatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            guard lease.deviceId == deviceId,
                  lease.membershipId == configuration.membershipId,
                  let expiresAt = leaseDateFormatter.date(from: lease.expiresAt),
                  expiresAt > Date() else {
                throw DesktopIdentityLifecycleError.responseBindingMismatch
            }
            activeDesktopLease = ActiveDesktopLeaseContext(
                cloud: leaseCloud,
                accessToken: accessToken,
                deviceId: deviceId,
                organizationId: configuration.organizationId,
                workspaceId: configuration.workspaceId,
                membershipId: configuration.membershipId,
            )
            trace("desktopLease.acquired", detail: "device=\(deviceId)")
        } catch let error as CloudDeviceClientError where error.isDesktopConcurrencyLimitReached {
            throw DesktopIdentityLifecycleError.desktopConcurrencyLimitReached
        }
    }

    private func establishActiveAuthority(
        cloud: any DesktopIdentityCloudAPI,
        accessToken: String,
        deviceId: String,
        deviceStatus: String,
        configuration: DesktopIdentityLifecycleConfiguration,
        repositoryOperation: DesktopRepositoryAuthorityOperation,
    ) async throws {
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

        var endpointIdentity: String?
        var managedRuntime: ManagedMCPRuntimeConfiguration?
        let boundRepositoryId = session.repositoryId
        let boundAuthorityRevision = session.authorityRevision
        var managedRepositoryBindings: [ManagedMCPRepositoryBinding] = []
        if !configuration.configuration.roots.isEmpty {
            guard let repoCloud = cloud as? any DesktopRepoDiscoveryCloudAPI else {
                throw DesktopIdentityLifecycleError.responseBindingMismatch
            }
            let configuredAliases = configuration.configuration.roots.map(\.alias)
            guard Set(configuredAliases).count == configuredAliases.count,
                  configuredAliases.filter({ $0 == "planloop" }).count == 1 else {
                throw DesktopIdentityLifecycleError.responseBindingMismatch
            }
            let discovery = try DesktopRepositoryDiscoveryValidator.validate(try await repoCloud.discoverDeclaredRepositories(
                accessToken: accessToken,
                workspaceId: configuration.workspaceId,
                deviceId: deviceId,
            ), workspaceId: configuration.workspaceId, deviceId: deviceId, membershipId: configuration.membershipId)
            for root in configuration.configuration.roots {
                do {
                    guard let remote = root.normalizedRemoteIdentity,
                          let branch = root.defaultBranch,
                          !remote.isEmpty,
                          !branch.isEmpty,
                          DesktopStore.isCanonicalRepositoryAlias(root.alias) else {
                        throw DesktopIdentityLifecycleError.responseBindingMismatch
                    }
                    let canonicalPath = URL(fileURLWithPath: root.path).standardizedFileURL.resolvingSymlinksInPath().path
                    let pathDigest = SHA256.hash(data: Data(canonicalPath.utf8)).map { String(format: "%02x", $0) }.joined()
                    let existingMatches = discovery.projection.repositories.filter {
                        $0.canonicalAlias == root.alias || $0.synonyms.contains(root.alias)
                    }
                    guard existingMatches.count == 1 else {
                        if existingMatches.isEmpty {
                            throw DesktopIdentityLifecycleError.localRepositoryDeclarationRebindRequired
                        }
                        throw DesktopIdentityLifecycleError.responseBindingMismatch
                    }
                    guard let selected = existingMatches.first,
                          selected.normalizedRemoteIdentity == remote,
                          selected.defaultBranch == branch,
                          selected.location.canonicalRepoPathHash == pathDigest else {
                        throw DesktopIdentityLifecycleError.localRepositoryDeclarationRebindRequired
                    }
                    managedRepositoryBindings.append(ManagedMCPRepositoryBinding(
                        root: root,
                        repositoryId: selected.logicalRepositoryId,
                        canonicalRepoPathHash: selected.location.canonicalRepoPathHash,
                        locationRevision: selected.location.locationRevision,
                        registryRevision: discovery.projection.registryRevision,
                    ))
                } catch {
                    if root.alias == "planloop" { throw error }
                    trace("repositoryAuthority.aliasRejected", detail: "alias=\(root.alias)")
                }
            }
            guard managedRepositoryBindings.contains(where: { $0.root.alias == "planloop" }) else {
                throw DesktopIdentityLifecycleError.responseBindingMismatch
            }
            if let boundRepositoryId {
                guard managedRepositoryBindings.filter({ $0.repositoryId == boundRepositoryId }).count == 1 else {
                    throw DesktopIdentityLifecycleError.responseBindingMismatch
                }
            }
            let operationDetail: String
            switch repositoryOperation {
            case .establishExistingAuthority:
                operationDetail = "existing-authority"
            case .declareOrRebindConfiguredRepositories:
                operationDetail = "declare-or-rebind-requested; declaration/rebind remains deferred to its explicit Cloud authority operation"
            }
            trace(
                "repositoryAuthority.discovered",
                detail: "repositoryCount=\(managedRepositoryBindings.count); operation=\(operationDetail)",
            )
        }
        if let managedRuntimeStore {
            guard session.authorityRevision >= 1 else {
                throw DesktopIdentityLifecycleError.responseBindingMismatch
            }
            let identity = try managedRuntimeStore.loadOrCreateEndpointIdentity()
            let registration = try await cloud.registerEndpoint(
                accessToken: accessToken,
                deviceId: deviceId,
                endpointIdentity: identity,
            )
            guard registration.deviceId == deviceId,
                  registration.endpointIdentity == identity,
                  registration.status == "ACTIVE",
                  registration.revokedAt == nil else {
                throw DesktopIdentityLifecycleError.responseBindingMismatch
            }
            managedRuntime = try managedRuntimeStore.materialize(
                configuration: configuration.configuration,
                deviceId: deviceId,
                workspaceId: configuration.workspaceId,
                repositoryId: boundRepositoryId,
                activeGoalRef: session.activeGoalRef,
                authorityRevision: boundAuthorityRevision,
                repositoryBindings: managedRepositoryBindings,
                now: Date(),
            )
            endpointIdentity = identity
        }

        let authority = DesktopIdentityAuthority(
            deviceId: deviceId,
            sessionId: session.sessionId,
            organizationId: configuration.organizationId,
            workspaceId: configuration.workspaceId,
            membershipId: configuration.membershipId,
            deviceStatus: deviceStatus,
            sessionStatus: session.status,
            repositoryId: boundRepositoryId,
            activeGoalRef: session.activeGoalRef,
            authorityRevision: boundAuthorityRevision,
            endpointIdentity: endpointIdentity,
            managedRuntime: managedRuntime,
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

    private func loadOrAuthorize(
        oauth: any DesktopOAuthAPI,
        provider: OAuthProviderMetadata,
        configuration: DesktopIdentityLifecycleConfiguration,
    ) async throws -> OAuthTokens {
        if let stored = await readBoundCredential() {
            if credentialMatches(stored, provider: provider, configuration: configuration),
               stored.isReusable() {
                trace("oauthCredential.resumed", detail: "bound=true")
                return stored.tokens
            }

            if credentialMatches(stored, provider: provider, configuration: configuration),
               let refreshToken = stored.tokens.refreshToken,
               !refreshToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                do {
                    let refreshed = try await oauth.refreshAccessToken(refreshToken)
                    if let rebound = try? makeStoredCredential(
                        tokens: refreshed,
                        provider: provider,
                        configuration: configuration,
                        savedAt: Date(),
                    ), rebound.isReusable() {
                        try await saveBoundCredential(rebound)
                        trace("oauthCredential.refreshed", detail: "bound=true")
                        return rebound.tokens
                    }
                } catch {
                    trace("oauthCredential.refresh.failed", detail: "errorType=\(String(reflecting: type(of: error)))")
                }
            } else {
                trace("oauthCredential.rejected", detail: "binding_or_expiry_invalid")
            }
        }

        trace("oauthAuthorization.started")
        return try await authorizeInBrowser(
            oauth: oauth,
            provider: provider,
            configuration: configuration,
        )
    }

    private func authorizeInBrowser(
        oauth: any DesktopOAuthAPI,
        provider: OAuthProviderMetadata,
        configuration: DesktopIdentityLifecycleConfiguration,
    ) async throws -> OAuthTokens {
        let authorization = try await oauth.authorize(state: UUID().uuidString)
        let tokens = try await oauth.exchangeCode(authorization.code, verifier: authorization.verifier)
        if tokenStore is any DesktopBoundOAuthCredentialPersistence {
            guard let credential = try? makeStoredCredential(
                tokens: tokens,
                provider: provider,
                configuration: configuration,
                savedAt: Date(),
            ) else {
                throw DesktopIdentityLifecycleError.oauthCredentialInvalid
            }
            try await saveBoundCredential(credential)
        } else if let asyncTokenStore = tokenStore as? any AsyncDesktopOAuthTokenPersistence {
            try await asyncTokenStore.saveAsync(tokens, savedAt: Date())
        } else {
            try tokenStore.save(tokens, savedAt: Date())
        }
        return tokens
    }

    private func readBoundCredential() async -> StoredOAuthCredential? {
        guard let boundStore = tokenStore as? any DesktopBoundOAuthCredentialPersistence else { return nil }
        do {
            if let asyncStore = boundStore as? any AsyncDesktopBoundOAuthCredentialPersistence {
                return try await asyncStore.readBoundAsync()
            }
            return try boundStore.readBound()
        } catch {
            trace("oauthCredential.read.failed", detail: "errorType=\(String(reflecting: type(of: error)))")
            return nil
        }
    }

    private func saveBoundCredential(_ credential: StoredOAuthCredential) async throws {
        guard let boundStore = tokenStore as? any DesktopBoundOAuthCredentialPersistence else {
            throw StoredOAuthCredentialError.invalid
        }
        if let asyncStore = boundStore as? any AsyncDesktopBoundOAuthCredentialPersistence {
            try await asyncStore.saveBoundAsync(credential)
        } else {
            try boundStore.saveBound(credential)
        }
    }

    private func makeStoredCredential(
        tokens: OAuthTokens,
        provider: OAuthProviderMetadata,
        configuration: DesktopIdentityLifecycleConfiguration,
        savedAt: Date,
    ) throws -> StoredOAuthCredential {
        try StoredOAuthCredential(
            tokens: tokens,
            savedAt: savedAt,
            providerBindingId: provider.providerBindingId,
            normalizedIssuer: provider.authorizationIssuer,
            canonicalAudience: provider.canonicalAudience,
            clientId: provider.clientId,
            redirectURI: provider.redirectUri,
            organizationId: configuration.organizationId,
        )
    }

    private func credentialMatches(
        _ credential: StoredOAuthCredential,
        provider: OAuthProviderMetadata,
        configuration: DesktopIdentityLifecycleConfiguration,
    ) -> Bool {
        credential.schemaVersion == StoredOAuthCredential.currentSchemaVersion &&
        credential.tokenPurpose == StoredOAuthCredential.desktopIdentityTokenPurpose &&
        credential.providerBindingId == provider.providerBindingId.trimmingCharacters(in: .whitespacesAndNewlines) &&
        credential.normalizedIssuer == provider.authorizationIssuer.trimmingCharacters(in: .whitespacesAndNewlines) &&
        credential.canonicalAudience == provider.canonicalAudience.trimmingCharacters(in: .whitespacesAndNewlines) &&
        credential.clientId == provider.clientId.trimmingCharacters(in: .whitespacesAndNewlines) &&
        credential.redirectURI == provider.redirectUri.trimmingCharacters(in: .whitespacesAndNewlines) &&
        credential.organizationId == configuration.organizationId.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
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
        trace("lifecycle.failClosed")
        lifecycleTask?.cancel()
        lifecycleTask = nil
        heartbeatTask?.cancel()
        heartbeatTask = nil
        releaseDesktopLeaseIfHeld()
        activeAuthority = nil
        pendingEnrollmentContext = nil
        isApprovingPendingEnrollment = false
        onAuthorityChanged?(nil)
        snapshot.state = message.localizedCaseInsensitiveContains("heartbeat") ? .revoked : .failed
        snapshot.deviceId = ""
        snapshot.sessionId = ""
        snapshot.message = message
    }

    private func releaseDesktopLeaseIfHeld() {
        guard let lease = activeDesktopLease else { return }
        activeDesktopLease = nil
        Task {
            try? await lease.cloud.releaseDesktopLease(
                accessToken: lease.accessToken,
                deviceId: lease.deviceId,
                organizationId: lease.organizationId,
                workspaceId: lease.workspaceId,
                membershipId: lease.membershipId,
            )
        }
    }

    private func trace(_ stage: String, detail: String = "", persistToFile: Bool = true) {
        if persistToFile {
            lifecycleTraceFileChannel?.append(stage: stage)
        }
        let event = DesktopIdentityLifecycleTraceEvent(stage: stage, detail: detail)
        traceEvents.append(event)
        onTrace?(event)
        logger.info("stage=\(stage, privacy: .public) detail=\(detail, privacy: .public)")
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
    let repositoryId: String?
    let activeGoalRef: String?
    let authorityRevision: Int
    let endpointIdentity: String?
    let managedRuntime: ManagedMCPRuntimeConfiguration?
}
