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
    case attachInitialRepository
}

protocol DesktopIdentityCloudAPI: Sendable {
    func discoverPlanLoopHumanAuth() async throws -> OAuthProviderMetadata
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

/// Optional transport bootstrap capability. Keeping this separate from the
/// baseline identity API prevents fakes and read-only lifecycle callers from
/// accidentally acquiring a tunnel credential operation.
protocol DesktopManagedTransportBootstrapCloudAPI: Sendable {
    func requestManagedTransportBootstrap(
        accessToken: String,
        deviceId: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
        sessionId: String,
        endpointIdentity: String,
    ) async throws -> ManagedTransportBootstrapResponse
}

protocol DesktopDeviceRegistrationReadbackCloudAPI: Sendable {
    func isRegisteredDeviceActive(
        accessToken: String,
        deviceId: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
    ) async throws -> Bool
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

protocol DesktopProviderGoalAttestationCloudAPI: Sendable {
    func attestBoundProviderGoal(
        accessToken: String,
        workspaceId: String,
        sessionId: String,
        deviceId: String,
        readback: DesktopCodexGoalReadback,
    ) async throws -> ProviderGoalBindingAttestationWire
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

/// Optional, explicit transport for binding the active control session to the
/// repository selected during a confirmed Genesis admission.  Keeping this
/// mutation capability separate from the readonly discovery API prevents
/// repository selection/readback callers from acquiring a session mutation by
/// conforming to the discovery contract.
protocol DesktopRepositoryBindingCloudAPI: Sendable {
    func bindDeclaredRepository(
        accessToken: String,
        input: RepositoryBindingBody,
    ) async throws -> DeviceRepositoryBindingResponse
}

/// Explicit owner operation for advancing a stale active GoalRepoBinding after
/// a confirmed same-identity repository location change. This is separate from
/// readonly discovery and never creates a Goal or dispatches a Writer.
protocol DesktopGoalRepoSessionBindingCloudAPI: Sendable {
    func fetchCurrentGoalRepoBinding(
        accessToken: String,
        sessionId: String,
    ) async throws -> CurrentGoalRepoBindingReadback
    func createGoalRepoBindingSuccessor(
        accessToken: String,
        input: GoalRepoBindingSuccessorRequest,
    ) async throws -> CurrentGoalRepoBindingReadback
}

/// Execution admission is invoked only by an explicit Desktop execution
/// request. OAuth credentials remain private to this lifecycle owner, while a
/// prepared signed observation can be retained token-free for exact retry.
protocol DesktopExecutionAdmissionCloudAPI: Sendable {
    func prepareExecutionAdmission(
        organizationId: String,
        workspaceId: String,
        sessionId: String,
        intentId: String,
        deviceId: String,
        currentBranch: String,
        currentHead: String,
        currentStatusDigest: String,
        v2Context: EngineeringWorkStatusV2Context,
    ) async throws -> PreparedExecutionAdmissionRequest
    func submitExecutionAdmission(
        accessToken: String,
        preparedRequest: PreparedExecutionAdmissionRequest,
    ) async throws -> ExecutionAdmissionCloudReadback
}

extension CloudDeviceClient: DesktopExecutionAdmissionCloudAPI {}
extension CloudDeviceClient: DesktopExecutionScopeApprovalCloudAPI {}

/// Cloud projection read used only after Desktop has accepted the exact
/// admission binding. OAuth remains inside DesktopIdentityLifecycleService.
protocol DesktopTrustedExecutionIntentCloudAPI: Sendable {
    func fetchTrustedExecutionIntent(
        accessToken: String,
        requestId: String,
        requestedPaths: [String],
    ) async throws -> DesktopTrustedExecutionIntentReadback
}

extension CloudDeviceClient: DesktopTrustedExecutionIntentCloudAPI {}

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

protocol DesktopInitialRepositoryLocationCloudAPI: Sendable {
    func attachInitialRepositoryLocation(accessToken: String, input: RepositoryDeclarationBody) async throws -> DeviceRepositoryDeclarationResponse
}

/// Explicit Cloud mutation capability for rebinding a repository location.
/// It stays separate from readonly discovery so ordinary login can never gain
/// declaration authority merely by implementing the baseline Cloud API.
protocol DesktopRepositoryDeclarationCloudAPI: Sendable {
    func fetchProductionRuntimeBuildIdentity(accessToken: String) async throws -> CloudRuntimeBuildIdentityReadback
    func declareRepository(
        accessToken: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
        deviceId: String,
        logicalKey: String,
        displayName: String,
        canonicalAlias: String,
        synonyms: [String],
        normalizedRemoteIdentity: String,
        defaultBranch: String,
        canonicalRepoPathHash: String,
        repositoryId: String?,
        expectedRegistryRevision: Int?,
        expectedLocationRevision: Int?,
    ) async throws -> DeviceRepositoryDeclarationResponse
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

/// Credentials are stored only when bound to the exact provider contract and
/// organization. Lifecycle callers use the async Keychain path for reads and
/// writes, while explicit sign-out uses the synchronous delete operation.
protocol DesktopBoundOAuthCredentialPersistence: Sendable {
    func saveBound(_ credential: StoredOAuthCredential) throws
    func readBound() throws -> StoredOAuthCredential?
    func deleteBound() throws
}

protocol AsyncDesktopBoundOAuthCredentialPersistence: DesktopBoundOAuthCredentialPersistence {
    func saveBoundAsync(_ credential: StoredOAuthCredential) async throws
    func readBoundAsync() async throws -> StoredOAuthCredential?
}

extension CloudDeviceClient: DesktopIdentityCloudAPI {}
extension CloudDeviceClient: DesktopManagedTransportBootstrapCloudAPI {}
extension CloudDeviceClient: DesktopDeviceRegistrationReadbackCloudAPI {}
extension CloudDeviceClient: DesktopProviderGoalAdoptionCloudAPI {}
extension CloudDeviceClient: DesktopProviderGoalAttestationCloudAPI {}
extension CloudDeviceClient: DesktopGenesisAdmissionCloudAPI {}
extension CloudDeviceClient: DesktopRepositoryBindingCloudAPI {}
extension CloudDeviceClient: DesktopGoalRepoSessionBindingCloudAPI {}
extension CloudDeviceClient: DesktopLeaseCloudAPI {}
extension CloudDeviceClient: DesktopRepoDiscoveryCloudAPI {}
extension CloudDeviceClient: DesktopInitialRepositoryLocationCloudAPI {}
extension CloudDeviceClient: DesktopRepositoryDeclarationCloudAPI {}
extension CloudDeviceClient: DesktopAuthoritativeEngineeringWorkStatusCloudAPI {}
extension CloudDeviceClient: DesktopRawAuthoritativeEngineeringWorkStatusCloudAPI {}
extension OAuthPKCEClient: DesktopOAuthAPI {}
extension DeviceIdentityStore: DesktopDeviceIdentity {}
extension DeviceIdentityStore: AsyncDesktopDeviceIdentity {}
extension OAuthTokenStore: DesktopBoundOAuthCredentialPersistence {}
extension OAuthTokenStore: AsyncDesktopBoundOAuthCredentialPersistence {}

private struct DesktopFirstRepositoryContext: Equatable, Sendable {
    let workspace: FreshSessionWorkContextDiscoveryWorkspaceCandidate
    let repository: FreshSessionWorkContextDiscoveryRepositoryCandidate
    let intentId: String
    let intentRevision: Int
}

struct DesktopIdentityLifecycleConfiguration {
    let configuration: DesktopConfiguration
    let cloudBaseURL: URL
    let organizationSlug: String
    let organizationId: String
    let workspaceId: String
    let membershipId: String
    let projectRef: String
    fileprivate var firstRepository: DesktopFirstRepositoryContext?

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

/// The intentionally small pre-authentication configuration.  A clean
/// install may know where the Cloud provider lives and which public
/// organization slug to discover, but it must not invent or restore a
/// workspace, membership, project, device, or session binding.
struct DesktopBootstrapConfiguration {
    let configuration: DesktopConfiguration
    let cloudBaseURL: URL
    let organizationSlug: String

    init(configuration: DesktopConfiguration) throws {
        let cloudBaseURLValue = configuration.cloudBaseURL.trimmingCharacters(in: .whitespacesAndNewlines)
        let organizationSlugValue = configuration.organizationSlug.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let cloudBaseURL = URL(string: cloudBaseURLValue),
              cloudBaseURL.scheme?.lowercased() == "https",
              cloudBaseURL.host != nil,
              cloudBaseURL.user == nil,
              cloudBaseURL.password == nil,
              !organizationSlugValue.isEmpty,
              organizationSlugValue.count <= 128,
              organizationSlugValue.rangeOfCharacter(from: .controlCharacters) == nil else {
            throw DesktopIdentityLifecycleError.invalidBootstrapConfiguration
        }
        self.configuration = configuration
        self.cloudBaseURL = cloudBaseURL
        self.organizationSlug = organizationSlugValue
    }
}

private struct PendingEnrollmentApprovalContext: Sendable {
    enum Continuation: Sendable {
        case firstWork
        case controlSession(DesktopIdentityLifecycleConfiguration, OAuthProviderMetadata, DesktopRepositoryAuthorityOperation)
    }

    let id = UUID()
    let accessToken: String
    let requestId: String
    let deviceId: String
    let cloudBaseURL: URL
    let continuation: Continuation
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
    case invalidBootstrapConfiguration
    case humanAuthDiscoveryFailed
    case providerContractInvalid
    case oauthCredentialInvalid
    case responseBindingMismatch
    case deviceNotActive
    case desktopConcurrencyLimitReached
    case desktopLeaseUnavailable
    case productionRuntimeIdentityUnverified
    case localRepositoryDeclarationRebindRequired
    case repositoryDeclarationUnavailable
    case repositoryDeclarationIdentityMismatch
    case repositoryDeclarationResultUnverified
    case repositoryDeclarationReadbackMismatch
    case providerGoalAdoptionUnavailable
    case genesisAdmissionUnavailable
    case genesisLoginExpired
    case repositoryBindingUnavailable
    case goalRepoBindingRepairUnavailable
    case goalRepoBindingRepairNotRequired
    case goalRepoBindingRepairPreflightMismatch
    case goalRepoBindingRepairResultUnverified
    case authoritativeReadbackUnavailable
    case freshSessionDiscoveryUnavailable
    case preAuthorityCredentialUnavailable
    case freshSessionWorkContextSelectionRequired

    var errorDescription: String? {
        switch self {
        case .invalidConfiguration: return "Desktop identity 設定不完整或不是合法 Cloud binding"
        case .invalidBootstrapConfiguration: return "Desktop 尚未設定合法的 Cloud bootstrap（需 HTTPS Cloud URL 與 organization slug）"
        case .humanAuthDiscoveryFailed: return "PlanLoop Cloud 人員登入設定讀取失敗；尚未開始 OAuth 授權"
        case .providerContractInvalid: return "Cloud OAuth provider 未提供 PKCE S256 contract"
        case .oauthCredentialInvalid: return "OAuth credential contract 無法安全驗證"
        case .responseBindingMismatch: return "Cloud 回應與 Desktop identity binding 不一致"
        case .deviceNotActive: return "Cloud 尚未將 Desktop device 狀態設為 ACTIVE"
        case .desktopConcurrencyLimitReached: return "此帳號目前已達 Desktop 同時使用上限"
        case .desktopLeaseUnavailable: return "Desktop lease authority 尚未可用，為安全起見不啟動 runtime"
        case .productionRuntimeIdentityUnverified: return "無法確認 Cloud production build identity；未執行 Repository rebind"
        case .localRepositoryDeclarationRebindRequired: return "本機 Repo 與既有 Cloud declaration 不一致；需由獨立授權的 declaration／rebind operation 處理"
        case .repositoryDeclarationUnavailable: return "Cloud client 未提供明確的 repository declaration／rebind operation"
        case .repositoryDeclarationIdentityMismatch: return "既有 planloop declaration 的 remote 或 default branch 與本機不符；為避免重新指派錯誤 Repository，未執行 rebind"
        case .repositoryDeclarationResultUnverified: return "Cloud rebind 結果尚未確認；Cloud 可能已更新位置。請先重新讀取 Repository discovery，再決定是否重試"
        case .repositoryDeclarationReadbackMismatch: return "Cloud repository declaration 已回應，但 fresh discovery 未精確讀回相同 Repository 與本機位置"
        case .providerGoalAdoptionUnavailable: return "目前 Cloud client 未提供明確的 Genesis provider Goal adoption operation"
        case .genesisAdmissionUnavailable: return "目前 Cloud client 未提供明確的 zero-to-one Genesis admission operation"
        case .genesisLoginExpired: return "PlanLoop 登入已到期。請到「帳號」登出後重新登入，再確認建立目標。"
        case .repositoryBindingUnavailable: return "目前 Cloud client 未提供明確的 repository binding operation"
        case .goalRepoBindingRepairUnavailable: return "目前沒有可安全使用的正式 Cloud／Repo／Goal 綁定讀回；未執行綁定修復"
        case .goalRepoBindingRepairNotRequired: return "Cloud 讀回的 GoalRepoBinding 與 Control Session revision 已一致，沒有執行修復"
        case .goalRepoBindingRepairPreflightMismatch: return "Goal／Repo 綁定修復預檢與目前 Cloud 或本機 Repo 不一致；未寫入 Cloud"
        case .goalRepoBindingRepairResultUnverified: return "Cloud 綁定操作結果無法確認。請先重新讀取狀態，不要重複送出綁定操作"
        case .authoritativeReadbackUnavailable: return "目前沒有 active Cloud authority 的工程工作狀態 readback"
        case .freshSessionDiscoveryUnavailable: return "目前沒有可用的 OAuth credential／Cloud client 供 fresh-session discovery readback"
        case .preAuthorityCredentialUnavailable: return "目前沒有可安全重用的 bound OAuth credential；未開啟瀏覽器登入"
        case .freshSessionWorkContextSelectionRequired: return "Cloud 尚未提供唯一可用的 Workspace／membership／Intent 工作上下文；未建立 Desktop authority"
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
                  UUID(uuidString: repository.location.deviceRepositoryLocationId) != nil,
                  let observedAt = parseTimestamp(repository.location.deviceRepositoryObservedAt),
                  observedAt <= now.addingTimeInterval(maximumClockSkew),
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
                    "\"deviceRepositoryLocationId\":\(jsonString(repository.location.deviceRepositoryLocationId))," +
                    "\"deviceRepositoryObservedAt\":\(jsonString(repository.location.deviceRepositoryObservedAt))," +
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
        guard let data = try? JSONSerialization.data(withJSONObject: [value], options: .withoutEscapingSlashes),
              let encoded = String(data: data, encoding: .utf8),
              encoded.count >= 2 else { return "\"\"" }
        return String(encoded.dropFirst().dropLast())
    }
}

@MainActor
final class DesktopIdentityLifecycleService: ObservableObject, MaterialApprovalAuthoritativeAdapter {
    private static let readonlyCapabilityRenewalLeadTime: TimeInterval = 60

    @Published private(set) var snapshot = DesktopIdentityLifecycleSnapshot()
    @Published private(set) var isApprovingPendingEnrollment = false
    @Published private(set) var isRegisteringFirstWorkDevice = false
    @Published private(set) var isPreparingGoalRepoBindingRepair = false
    @Published private(set) var isConfirmingGoalRepoBindingRepair = false

    var hasPendingEnrollmentApproval: Bool { pendingEnrollmentContext != nil }
    var canAttachInitialRepository: Bool {
        runtimeLaunchMode.allowsRepositoryRebind && firstWorkSession?.firstRepository != nil &&
            firstWorkSession?.registeredDeviceId.isEmpty == false &&
            firstWorkSession?.credential.isReusable(clockSkew: 0) == true
    }

    var onAuthorityChanged: ((DesktopIdentityAuthority?) -> Void)?
    /// Fires after an explicit repository location declaration has been
    /// validated against a fresh Cloud discovery projection, before the
    /// lifecycle attempts to create the next Control Session.
    var onRepositoryRebindReadback: ((ManagedMCPRepositoryBinding) throws -> Void)?
    /// Notifies the Desktop product owner when a validated memory-only grant
    /// becomes available. The credential and capability token stay in this
    /// lifecycle service; consumers may only retry their existing startup seam.
    var onReadonlyCapabilityGrantAvailable: (() -> Void)?
    /// Reads the already-bound provider Goal from the managed local runtime.
    /// Renewal cannot prepare a new Goal or activate a paused one.
    var readBoundProviderGoal: ((String, String) async throws -> DesktopCodexGoalReadback)?
    var readUnstartedWriterProof: ((EngineeringExecutionJobClaim, EngineeringRepositoryObservation) async throws -> DesktopUnstartedWriterRecoveryProof)?
    /// Fires only after the active device's Cloud heartbeat is confirmed. The
    /// product owner may use this existing lifecycle cadence for bounded work
    /// discovery; this callback does not grant execution authority.
    var onHeartbeat: (() -> Void)?
    /// Delivers a validated, one-shot transport credential to the existing
    /// tunnel adapter. The token never enters DesktopIdentityAuthority/UI.
    var onManagedTransportBootstrapReady: ((ManagedTransportBootstrapResponse?) -> Void)?
    var onTrace: ((DesktopIdentityLifecycleTraceEvent) -> Void)?
    private(set) var traceEvents: [DesktopIdentityLifecycleTraceEvent] = []
    private(set) var startInvocationCount = 0
    private(set) var stopInvocationCount = 0

    private let identity: any DesktopDeviceIdentity
    private let tokenStore: any AsyncDesktopBoundOAuthCredentialPersistence
    private let cloudFactory: (URL, any DeviceProofSigner) -> any DesktopIdentityCloudAPI
    private let oauthFactory: @MainActor (OAuthConfiguration) -> any DesktopOAuthAPI
    private let managedRuntimeStore: ManagedMCPRuntimeConfigurationStoring?
    private let runtimeLaunchMode: DesktopRuntimeLaunchMode
    private let lifecycleTraceFileChannel: LifecycleTraceFileChannel?
    private let heartbeatIntervalNanoseconds: UInt64
    private let readonlyCapabilityNow: () -> Date
    private let logger = Logger(subsystem: "com.planloop.desktop", category: "identity-lifecycle")
    private var lifecycleTask: Task<Void, Never>?
    private var heartbeatTask: Task<Void, Never>?
    private var authorityGeneration: UInt64 = 0
    private var activeAuthority: DesktopIdentityAuthority? {
        didSet {
            authorityGeneration &+= 1
            lastEngineeringWorkStatusReadback = nil
            activeReadonlyCapabilityGrant = nil
            pendingReadonlyCapabilityIssuance = nil
        }
    }
    /// Retained only for the lifetime of an ACTIVE authority session.  The
    /// credential never crosses into DesktopStore or SwiftUI; explicit
    /// Genesis admission consumes it inside this lifecycle owner.
    private var activeCloud: (any DesktopIdentityCloudAPI)?
    private var activeCredential: StoredOAuthCredential?
    private struct FirstWorkSession {
        let cloudBaseURL: URL
        let workspace: FreshSessionWorkContextDiscoveryWorkspaceCandidate
        let credential: StoredOAuthCredential
        var registeredDeviceId = ""
        var firstRepository: DesktopFirstRepositoryContext?
    }
    // An authenticated workspace can exist before device or execution authority.
    private var firstWorkSession: FirstWorkSession?
    private var firstWorkExpiryTask: Task<Void, Never>?
    /// Retains exact signed no-change facts for idempotent retries after an
    /// ambiguous HTTP result in this active Desktop process/session.
    var pendingNoChangeClosureFacts: [String: WriterLeaseNoChangeObservationFactsV1] = [:]
    /// Short-lived Cloud capability held only while its exact authenticated
    /// authority session is active. It is never persisted or sent to a child.
    private var activeReadonlyCapabilityGrant: DesktopReadonlyCapabilityGrant?
    private var pendingReadonlyCapabilityIssuance: (id: UUID, accessToken: String)?
    private var activeLifecycleConfiguration: DesktopIdentityLifecycleConfiguration?
    private struct ConfirmedFirstWork {
        let intentDigest: String
        let sessionId: String
        var genesisInput: InitialGenesisAdmissionInput?
        var genesisReceipt: GenesisAdmissionResponse?
        var preparedGoal: PreparedDesktopCodexGoal?
        var adoptionInput: InitialProviderGoalAdoptionInput?
    }
    private var confirmedFirstWork: ConfirmedFirstWork?
    private var pendingProviderGenesis: PendingProviderGenesisReadback?
    private var isCompletingFirstWork = false
    private var pendingEnrollmentContext: PendingEnrollmentApprovalContext?
    private var activeDesktopLease: ActiveDesktopLeaseContext?
    /// Cleanup is intentionally asynchronous so stopping authority never
    /// blocks the UI. A later acquire must nevertheless wait for this task;
    /// otherwise a quick stop/start can race the Cloud concurrency lease.
    private var pendingDesktopLeaseReleaseTask: Task<Void, Never>?
    /// Last Cloud-authoritative readback is retained only as a bounded source
    /// of Goal/GoalVersion/GoalRepoBinding identifiers for the next refresh.
    /// It is never treated as local reality and is accepted only when its
    /// session and identity still match the active authority.
    private var lastEngineeringWorkStatusReadback: EngineeringWorkStatusCloudReadback?
    private struct PendingExecutionAdmission {
        let ownerBindingId: String
        let intentId: String
        let jobId: String?
        let preparedRequest: PreparedExecutionAdmissionRequest
    }
    private var pendingExecutionAdmission: PendingExecutionAdmission?

    init(
        identity: any DesktopDeviceIdentity = DeviceIdentityStore(),
        tokenStore: any AsyncDesktopBoundOAuthCredentialPersistence = OAuthTokenStore(),
        cloudFactory: @escaping (URL, any DeviceProofSigner) -> any DesktopIdentityCloudAPI = { url, identity in
            CloudDeviceClient(baseURL: url, identity: identity)
        },
        oauthFactory: @escaping @MainActor (OAuthConfiguration) -> any DesktopOAuthAPI = { configuration in
            OAuthPKCEClient(configuration: configuration)
        },
        managedRuntimeStore: ManagedMCPRuntimeConfigurationStoring? = nil,
        runtimeLaunchMode: DesktopRuntimeLaunchMode = .standard,
        lifecycleTraceFileChannel: LifecycleTraceFileChannel? = nil,
        heartbeatIntervalNanoseconds: UInt64 = 30_000_000_000,
        readonlyCapabilityNow: @escaping () -> Date = Date.init,
    ) {
        self.identity = identity
        self.tokenStore = tokenStore
        self.cloudFactory = cloudFactory
        self.oauthFactory = oauthFactory
        self.managedRuntimeStore = managedRuntimeStore
        self.runtimeLaunchMode = runtimeLaunchMode
        self.lifecycleTraceFileChannel = lifecycleTraceFileChannel
        self.heartbeatIntervalNanoseconds = heartbeatIntervalNanoseconds
        self.readonlyCapabilityNow = readonlyCapabilityNow
    }

    var currentAuthority: DesktopIdentityAuthority? { activeAuthority }

    var approvedFirstWorkGoalID: String? {
        guard let pendingProviderGenesis, activeAuthority?.goalId == pendingProviderGenesis.receipt.goalId,
              activeAuthority?.authorityRevision == pendingProviderGenesis.receipt.authorityRevision else { return nil }
        return pendingProviderGenesis.receipt.goalId
    }

    /// Returns only an unexpired, session-bound capability from this lifecycle
    /// owner. The OAuth credential remains private to this service.
    func currentReadonlyCapabilityGrant(now: Date? = nil) -> DesktopReadonlyCapabilityGrant? {
        guard let grant = activeReadonlyCapabilityGrant,
              let authority = activeAuthority,
              grant.sessionId == authority.sessionId,
              grant.expiresAt > (now ?? readonlyCapabilityNow()) else {
            activeReadonlyCapabilityGrant = nil
            return nil
        }
        return grant
    }

    /// Exposes the existing Cloud adapter through its narrow material
    /// authorization interface, without exposing OAuth credential state.
    func currentMaterialAuthorizationCloudAPI() -> (any DesktopMaterialAuthorizationCloudAPI)? {
        guard activeAuthority != nil else { return nil }
        return activeCloud as? any DesktopMaterialAuthorizationCloudAPI
    }

    func listPendingMaterialOperations() async throws -> [PendingMaterialOperationEvent] {
        let (cloud, accessToken, context, authority) = try currentMaterialApprovalSession()
        let events = try await cloud.listPendingMaterialOperations(accessToken: accessToken, context: context)
        guard activeAuthority == authority, activeCredential?.tokens.accessToken == accessToken,
              events.allSatisfy({ Self.materialEvent($0, matches: context) }) else {
            throw MaterialApprovalContractError.readbackMismatch
        }
        return events
    }

    func requestMaterialOperation(_ proposal: MaterialOperationProposal) async throws -> PendingMaterialOperationEvent {
        let (cloud, accessToken, context, authority) = try currentMaterialApprovalSession()
        let event = try await cloud.createPendingMaterialOperation(
            accessToken: accessToken,
            context: context,
            proposal: proposal,
        )
        guard activeAuthority == authority, activeCredential?.tokens.accessToken == accessToken,
              Self.materialEvent(event, matches: context),
              event.operation == proposal.operation,
              event.targetDescription == proposal.targetDescription,
              event.scopeDescription == proposal.scopeDescription,
              event.planDescription == proposal.planDescription else {
            throw MaterialApprovalContractError.readbackMismatch
        }
        return event
    }

    func requestMaterialOperation(
        _ proposal: MaterialOperationProposal,
        matching envelope: OwnerCapabilityProtocolV1.RequestEnvelope,
    ) async throws -> PendingMaterialOperationEvent {
        let (_, _, context, _) = try currentMaterialApprovalSession()
        guard envelope.sessionId == context.sessionId,
              envelope.repositoryId == context.repositoryId,
              envelope.goalId == context.goalId,
              envelope.authorityRevision == context.authorityRevision else {
            throw MaterialApprovalContractError.readbackMismatch
        }
        return try await requestMaterialOperation(proposal)
    }

    func approveMaterialOperation(_ event: PendingMaterialOperationEvent) async throws -> MaterialAuthorizationReadback {
        let (cloud, accessToken, context, authority) = try currentMaterialApprovalSession()
        guard Self.materialEvent(event, matches: context) else { throw MaterialApprovalContractError.readbackMismatch }
        let grant = try await cloud.approveMaterialOperation(accessToken: accessToken, context: context, event: event)
        guard activeAuthority == authority, activeCredential?.tokens.accessToken == accessToken else {
            throw MaterialApprovalContractError.readbackMismatch
        }
        let readback = try Self.materialReadback(grant)
        guard readback.matches(event), readback.isReusable() else {
            throw MaterialApprovalContractError.readbackMismatch
        }
        return readback
    }

    func readMaterialAuthorization(for event: PendingMaterialOperationEvent) async throws -> MaterialAuthorizationReadback? {
        let (cloud, accessToken, context, authority) = try currentMaterialApprovalSession()
        guard Self.materialEvent(event, matches: context) else { throw MaterialApprovalContractError.readbackMismatch }
        guard let grant = try await cloud.readMaterialAuthorization(accessToken: accessToken, context: context, event: event) else {
            return nil
        }
        guard activeAuthority == authority, activeCredential?.tokens.accessToken == accessToken else {
            throw MaterialApprovalContractError.readbackMismatch
        }
        let readback = try Self.materialReadback(grant)
        guard readback.matches(event) else { throw MaterialApprovalContractError.readbackMismatch }
        return readback
    }

    func cancelMaterialOperation(_ event: PendingMaterialOperationEvent) async throws {
        let (cloud, accessToken, context, authority) = try currentMaterialApprovalSession()
        guard Self.materialEvent(event, matches: context) else { throw MaterialApprovalContractError.readbackMismatch }
        try await cloud.cancelMaterialOperation(accessToken: accessToken, context: context, event: event)
        guard activeAuthority == authority, activeCredential?.tokens.accessToken == accessToken else {
            throw MaterialApprovalContractError.readbackMismatch
        }
    }

    func revokeMaterialAuthorization(
        for event: PendingMaterialOperationEvent,
        reason: String,
    ) async throws -> MaterialAuthorizationReadback {
        let (cloud, accessToken, context, authority) = try currentMaterialApprovalSession()
        guard Self.materialEvent(event, matches: context) else { throw MaterialApprovalContractError.readbackMismatch }
        let grant = try await cloud.revokeMaterialAuthorization(
            accessToken: accessToken,
            context: context,
            event: event,
            reason: reason,
        )
        guard activeAuthority == authority, activeCredential?.tokens.accessToken == accessToken else {
            throw MaterialApprovalContractError.readbackMismatch
        }
        let readback = try Self.materialReadback(grant)
        guard readback.matches(event), readback.status == .revoked else {
            throw MaterialApprovalContractError.readbackMismatch
        }
        return readback
    }

    private func currentMaterialApprovalSession() throws -> (
        any DesktopMaterialApprovalCloudAPI,
        String,
        MaterialApprovalCloudContext,
        DesktopIdentityAuthority
    ) {
        guard let authority = activeAuthority,
              authority.deviceStatus == "ACTIVE",
              authority.sessionStatus == "ACTIVE",
              let repositoryId = authority.repositoryId,
              let goalId = authority.goalId,
              let credential = activeCredential,
              credential.isReusable(),
              let cloud = activeCloud as? any DesktopMaterialApprovalCloudAPI else {
            throw MaterialApprovalContractError.approvalUnavailable
        }
        let context = MaterialApprovalCloudContext(
            organizationId: authority.organizationId,
            workspaceId: authority.workspaceId,
            sessionId: authority.sessionId,
            deviceId: authority.deviceId,
            repositoryId: repositoryId,
            goalId: goalId,
            authorityRevision: authority.authorityRevision,
        )
        return (cloud, credential.tokens.accessToken, context, authority)
    }

    private static func materialEvent(
        _ event: PendingMaterialOperationEvent,
        matches context: MaterialApprovalCloudContext,
    ) -> Bool {
        event.source == .cloudAuthoritative
            && event.organizationId == context.organizationId.lowercased()
            && event.workspaceId == context.workspaceId.lowercased()
            && event.sessionId == context.sessionId.lowercased()
            && event.deviceId == context.deviceId.lowercased()
            && event.repositoryId == context.repositoryId.lowercased()
            && event.goalId == context.goalId.lowercased()
            && event.authorityRevision == context.authorityRevision
    }

    private static func materialReadback(
        _ grant: OwnerCapabilityProtocolV1.MaterialAuthorizationGrant,
    ) throws -> MaterialAuthorizationReadback {
        guard let operation = MaterialApprovalOperation(rawValue: grant.operation),
              let status = MaterialAuthorizationStatus(rawValue: grant.status.rawValue) else {
            throw MaterialApprovalContractError.readbackMismatch
        }
        return MaterialAuthorizationReadback(
            contractVersion: grant.contractVersion,
            approvalRef: grant.approvalRef,
            goalId: grant.goalId,
            operation: operation,
            scopeDigest: grant.scopeDigest,
            targetDigest: grant.targetDigest,
            planDigest: grant.planDigest,
            authorityRevision: grant.authorityRevision,
            approvedAt: grant.approvedAt,
            expiresAt: grant.expiresAt,
            status: status,
            replayPolicy: grant.replayPolicy,
        )
    }

    /// Read-only preflight for the one known authority gap left by the earlier
    /// repository-location declaration: the active session revision is one
    /// ahead of its current formal GoalRepoBinding. No Cloud mutation occurs.
    func prepareGoalRepoSessionBindingRepair(root: RepoRoot) async throws -> GoalRepoSessionBindingRepairPreview {
        guard !isPreparingGoalRepoBindingRepair, !isConfirmingGoalRepoBindingRepair else {
            throw DesktopIdentityLifecycleError.goalRepoBindingRepairUnavailable
        }
        isPreparingGoalRepoBindingRepair = true
        defer { isPreparingGoalRepoBindingRepair = false }
        return try await readGoalRepoSessionBindingRepairPreview(root: root)
    }

    /// Owner-confirmed repair of the existing Goal/GoalVersion/Repo binding.
    /// It never creates a Goal, dispatches a Writer, or retries an uncertain
    /// Cloud write. The old readonly capability is closed before the refreshed
    /// session and a fresh capability are read back.
    func confirmGoalRepoSessionBindingRepair(
        preview: GoalRepoSessionBindingRepairPreview,
    ) async throws -> GoalRepoSessionBindingRepairResult {
        guard !isPreparingGoalRepoBindingRepair, !isConfirmingGoalRepoBindingRepair else {
            throw DesktopIdentityLifecycleError.goalRepoBindingRepairUnavailable
        }
        isConfirmingGoalRepoBindingRepair = true
        defer { isConfirmingGoalRepoBindingRepair = false }

        let latest = try await readGoalRepoSessionBindingRepairPreview(root: preview.root)
        guard latest == preview else {
            trace(
                "goalRepoBindingRepair.preflight.changed",
                detail: "binding=\(latest.currentBinding == preview.currentBinding); sessionRevision=\(latest.sessionAuthorityRevision == preview.sessionAuthorityRevision); root=\(latest.root == preview.root); checkout=\(latest.checkoutBranch == preview.checkoutBranch); head=\(latest.observedHead == preview.observedHead); status=\(latest.observedStatusDigest == preview.observedStatusDigest); location=\(latest.deviceRepositoryLocationId == preview.deviceRepositoryLocationId && latest.deviceRepositoryLocationRevision == preview.deviceRepositoryLocationRevision); registry=\(latest.repositoryRegistryRevision == preview.repositoryRegistryRevision)",
            )
            throw DesktopIdentityLifecycleError.goalRepoBindingRepairPreflightMismatch
        }
        guard let authority = activeAuthority,
              let credential = activeCredential, credential.isReusable(),
              let configuration = activeLifecycleConfiguration,
              let cloud = activeCloud,
              let bindingCloud = cloud as? any DesktopGoalRepoSessionBindingCloudAPI else {
            throw DesktopIdentityLifecycleError.goalRepoBindingRepairUnavailable
        }
        let repairGeneration = authorityGeneration
        func requireRepairAuthority() throws {
            guard authorityGeneration == repairGeneration,
                  activeCredential?.tokens.accessToken == credential.tokens.accessToken else {
                throw DesktopIdentityLifecycleError.goalRepoBindingRepairResultUnverified
            }
        }

        let current = preview.currentBinding
        let request = GoalRepoBindingSuccessorRequest(
            predecessorBindingId: current.bindingId,
            workspaceId: current.workspaceId,
            sessionId: current.sessionId,
            goalId: current.goalId,
            goalVersionId: current.goalVersionId,
            expectedAuthorityRevision: preview.sessionAuthorityRevision,
            repositoryId: current.repositoryId,
            canonicalRemoteIdentity: current.canonicalRemoteIdentity,
            branch: current.branch,
            inheritedHead: current.inheritedHead,
            inheritedStatusDigest: current.inheritedStatusDigest,
        )

        let successor: CurrentGoalRepoBindingReadback
        do {
            let posted = try await bindingCloud.createGoalRepoBindingSuccessor(
                accessToken: credential.tokens.accessToken,
                input: request,
            )
            try requireRepairAuthority()
            guard Self.isExpectedGoalRepoBindingSuccessor(posted, preview: preview) else {
                invalidateAuthorityAfterGoalRepoBindingMutation()
                failClosed("Cloud 已回應，但 GoalRepoBinding successor 與預檢不一致")
                snapshot.state = .failed
                snapshot.message = "Cloud 綁定操作已送出，但讀回不一致；舊 8888 權限已關閉。請先重新讀取，不要重試。"
                throw DesktopIdentityLifecycleError.goalRepoBindingRepairResultUnverified
            }
            let fresh = try await bindingCloud.fetchCurrentGoalRepoBinding(
                accessToken: credential.tokens.accessToken,
                sessionId: current.sessionId,
            )
            try requireRepairAuthority()
            guard fresh == posted, Self.isExpectedGoalRepoBindingSuccessor(fresh, preview: preview) else {
                invalidateAuthorityAfterGoalRepoBindingMutation()
                failClosed("Cloud GoalRepoBinding successor 尚未通過新鮮讀回")
                snapshot.state = .failed
                snapshot.message = "Cloud 已更新 GoalRepoBinding，但新鮮讀回不一致；舊 8888 權限已關閉。請先重新讀取，不要重試。"
                throw DesktopIdentityLifecycleError.goalRepoBindingRepairResultUnverified
            }
            successor = fresh
        } catch let error as DesktopIdentityLifecycleError {
            throw error
        } catch {
            // A timeout can occur after the transaction committed. Read once
            // before deciding whether the operation was rejected or applied.
            // Never send the POST a second time from this recovery path.
            let postError = error
            try requireRepairAuthority()
            let currentReadback: CurrentGoalRepoBindingReadback
            do {
                currentReadback = try await bindingCloud.fetchCurrentGoalRepoBinding(
                    accessToken: credential.tokens.accessToken,
                    sessionId: current.sessionId,
                )
            } catch {
                try requireRepairAuthority()
                invalidateAuthorityAfterGoalRepoBindingMutation()
                failClosed("Cloud 綁定操作結果無法讀回")
                snapshot.state = .failed
                snapshot.message = "Cloud 綁定結果無法確認；舊 8888 權限已關閉。請先重新讀取，不要重試。"
                throw DesktopIdentityLifecycleError.goalRepoBindingRepairResultUnverified
            }
            try requireRepairAuthority()
            if currentReadback == current { throw postError }
            guard Self.isExpectedGoalRepoBindingSuccessor(currentReadback, preview: preview) else {
                invalidateAuthorityAfterGoalRepoBindingMutation()
                failClosed("Cloud 綁定操作結果與預檢不一致")
                snapshot.state = .failed
                snapshot.message = "Cloud 綁定結果不確定；舊 8888 權限已關閉。請先重新讀取，不要重試。"
                throw DesktopIdentityLifecycleError.goalRepoBindingRepairResultUnverified
            }
            successor = currentReadback
        }

        invalidateAuthorityAfterGoalRepoBindingMutation()
        let refreshGeneration = authorityGeneration
        var refreshedGeneration: UInt64?
        snapshot.state = .authenticating
        snapshot.message = "既有 GoalRepoBinding 已讀回；正在重新確認 Control Session 與唯讀能力…"
        do {
            let provider = try await cloud.discoverPlanLoopHumanAuth()
            guard !Task.isCancelled, authorityGeneration == refreshGeneration,
                  activeCredential?.tokens.accessToken == credential.tokens.accessToken else {
                throw CancellationError()
            }
            guard provider.pkceMethod == "S256", !provider.canonicalAudience.isEmpty,
                  credentialMatches(credential, provider: provider, organizationId: configuration.organizationId),
                  credential.isReusable() else {
                throw DesktopIdentityLifecycleError.oauthCredentialInvalid
            }
            try await establishActiveAuthorityWithStageTrace(
                cloud: cloud,
                accessToken: credential.tokens.accessToken,
                deviceId: authority.deviceId,
                deviceStatus: authority.deviceStatus,
                configuration: configuration,
                provider: provider,
                repositoryOperation: .establishExistingAuthority,
            )
            refreshedGeneration = authorityGeneration
            guard let refreshed = activeAuthority,
                  refreshed.sessionId == successor.sessionId,
                  refreshed.workspaceId == successor.workspaceId,
                  refreshed.repositoryId == successor.repositoryId,
                  refreshed.activeGoalRef == successor.legacyActiveGoalRef,
                  refreshed.goalId == successor.goalId,
                  refreshed.goalVersionId == successor.goalVersionId,
                  refreshed.goalRepoBindingId == successor.bindingId,
                  refreshed.authorityRevision == successor.authorityRevision else {
                throw DesktopIdentityLifecycleError.responseBindingMismatch
            }
            let capabilityReady = currentReadonlyCapabilityGrant() != nil
            return GoalRepoSessionBindingRepairResult(
                binding: successor,
                authorityRefreshed: true,
                readonlyCapabilityReady: capabilityReady,
                message: capabilityReady
                    ? "既有 Goal、Repo 與 Session 已重新核對；唯讀能力已恢復，未授予 Writer。"
                    : "既有 Goal、Repo 與 Session 已核對；唯讀 capability 尚未恢復，M2-C 工程讀取仍未就緒。8888 受管 runtime 可能已重新啟動，但無 capability 時須拒絕受管資料請求。未授予 Writer。",
            )
        } catch is CancellationError {
            throw DesktopIdentityLifecycleError.goalRepoBindingRepairResultUnverified
        } catch {
            guard authorityGeneration == (refreshedGeneration ?? refreshGeneration),
                  activeCredential?.tokens.accessToken == credential.tokens.accessToken else {
                throw DesktopIdentityLifecycleError.goalRepoBindingRepairResultUnverified
            }
            failClosed("GoalRepoBinding 已更新，但 Session／唯讀能力重新讀回失敗")
            snapshot.state = .failed
            snapshot.message = "GoalRepoBinding 已更新；Control Session 或唯讀能力尚未確認，Managed 8888 保持關閉。請勿再次建立 successor。"
            return GoalRepoSessionBindingRepairResult(
                binding: successor,
                authorityRefreshed: false,
                readonlyCapabilityReady: false,
                message: snapshot.message,
            )
        }
    }

    private func readGoalRepoSessionBindingRepairPreview(
        root: RepoRoot,
    ) async throws -> GoalRepoSessionBindingRepairPreview {
        guard let authority = activeAuthority,
              authority.deviceStatus == "ACTIVE",
              let credential = activeCredential, credential.isReusable(),
              let configuration = activeLifecycleConfiguration,
              let cloud = activeCloud,
              let bindingCloud = cloud as? any DesktopGoalRepoSessionBindingCloudAPI,
              let repositoryCloud = cloud as? any DesktopRepoDiscoveryCloudAPI,
              let repositoryId = authority.repositoryId,
              let activeGoalRef = authority.activeGoalRef,
              UUID(uuidString: activeGoalRef) != nil,
              activeGoalRef != configuration.projectRef,
              let lease = activeDesktopLease,
              lease.deviceId == authority.deviceId,
              lease.organizationId == authority.organizationId,
              lease.workspaceId == authority.workspaceId,
              lease.membershipId == authority.membershipId,
              root.alias == "planloop" else {
            throw goalRepoBindingRepairPreflightFailure("active-cloud-authority-or-lease")
        }
        let configuredRoots = configuration.configuration.roots.filter { $0.alias == "planloop" }
        guard configuredRoots.count == 1 else { throw goalRepoBindingRepairPreflightFailure("configured-root-count") }
        guard configuredRoots[0].id == root.id else { throw goalRepoBindingRepairPreflightFailure("configured-root-id") }
        guard let configuredCanonicalPath = BundleRuntimeLocator.canonicalFilesystemPath(configuredRoots[0].path),
              let selectedCanonicalPath = BundleRuntimeLocator.canonicalFilesystemPath(root.path),
              configuredCanonicalPath == selectedCanonicalPath else {
            throw goalRepoBindingRepairPreflightFailure("configured-root-path")
        }
        guard UUID(uuidString: authority.sessionId) != nil, authority.sessionStatus == "ACTIVE" else {
            throw goalRepoBindingRepairPreflightFailure("session-id-or-status")
        }
        let generation = authorityGeneration

        let freshRoot = try DesktopStore.materializeRepositoryRoot(alias: "planloop", path: configuredRoots[0].path, id: root.id)
        guard let normalizedRemote = freshRoot.normalizedRemoteIdentity,
              let defaultBranch = freshRoot.defaultBranch,
              let pathDigest = Self.repositoryPathDigest(path: freshRoot.path),
              let observedHead = freshRoot.observedHead,
              let observedStatusDigest = freshRoot.observedStatusDigest else {
            throw goalRepoBindingRepairPreflightFailure("local-repository-observation")
        }
        let checkoutBranch = try Self.readCheckoutBranch(path: freshRoot.path)
        let binding = try await bindingCloud.fetchCurrentGoalRepoBinding(
            accessToken: credential.tokens.accessToken,
            sessionId: authority.sessionId,
        )
        // Cloud omits the adopted Goal projection when the Session and binding
        // revisions differ. Use its current-binding readback for this preview
        // and still require an exact match if adopted IDs are available.
        let hasNoAdoptedGoal = authority.goalId == nil && authority.goalVersionId == nil && authority.goalRepoBindingId == nil
        let matchesAdoptedGoal = binding.goalId == authority.goalId
            && binding.goalVersionId == authority.goalVersionId
            && binding.bindingId == authority.goalRepoBindingId
        guard binding.isValid(),
              hasNoAdoptedGoal || matchesAdoptedGoal,
              binding.workspaceId == authority.workspaceId,
              binding.sessionId == authority.sessionId,
              binding.legacyActiveGoalRef == activeGoalRef,
              binding.repositoryId == repositoryId,
              binding.canonicalRemoteIdentity == normalizedRemote,
              binding.branch == defaultBranch else {
            throw goalRepoBindingRepairPreflightFailure("current-binding-identity")
        }
        if binding.authorityRevision == authority.authorityRevision {
            throw DesktopIdentityLifecycleError.goalRepoBindingRepairNotRequired
        }
        guard authority.authorityRevision > 1,
              binding.authorityRevision == authority.authorityRevision - 1 else {
            throw goalRepoBindingRepairPreflightFailure("current-binding-revision")
        }

        let discovery = try DesktopRepositoryDiscoveryValidator.validate(
            try await repositoryCloud.discoverDeclaredRepositories(
                accessToken: credential.tokens.accessToken,
                workspaceId: authority.workspaceId,
                deviceId: authority.deviceId,
            ),
            workspaceId: authority.workspaceId,
            deviceId: authority.deviceId,
            membershipId: authority.membershipId,
        )
        let repositories = discovery.projection.repositories.filter { $0.canonicalAlias == "planloop" }
        guard repositories.count == 1,
              let repository = repositories.first,
              repository.logicalRepositoryId == repositoryId,
              repository.normalizedRemoteIdentity == normalizedRemote,
              repository.defaultBranch == defaultBranch,
              repository.location.canonicalRepoPathHash == pathDigest,
              UUID(uuidString: repository.location.deviceRepositoryLocationId) != nil,
              repository.location.locationRevision > 1,
              discovery.projection.registryRevision > 0 else {
            throw goalRepoBindingRepairPreflightFailure("fresh-repository-discovery")
        }
        guard let readBoundProviderGoal,
              try await readBoundProviderGoal(binding.goalId, activeGoalRef).matchesActiveProviderGoal(activeGoalRef) else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        guard !Task.isCancelled, authorityGeneration == generation,
              activeCredential?.tokens.accessToken == credential.tokens.accessToken,
              activeCredential?.isReusable() == true else {
            throw goalRepoBindingRepairPreflightFailure("authority-changed-during-readback")
        }
        return GoalRepoSessionBindingRepairPreview(
            currentBinding: binding,
            sessionAuthorityRevision: authority.authorityRevision,
            root: freshRoot,
            checkoutBranch: checkoutBranch,
            observedHead: observedHead,
            observedStatusDigest: observedStatusDigest,
            deviceRepositoryLocationId: repository.location.deviceRepositoryLocationId,
            deviceRepositoryLocationRevision: repository.location.locationRevision,
            repositoryRegistryRevision: discovery.projection.registryRevision,
        )
    }

    private func goalRepoBindingRepairPreflightFailure(_ reason: String) -> DesktopIdentityLifecycleError {
        trace("goalRepoBindingRepair.preflight.rejected", detail: reason)
        return .goalRepoBindingRepairPreflightMismatch
    }

    private func invalidateAuthorityAfterGoalRepoBindingMutation() {
        heartbeatTask?.cancel()
        heartbeatTask = nil
        pendingExecutionAdmission = nil
        activeAuthority = nil
        onAuthorityChanged?(nil)
        onManagedTransportBootstrapReady?(nil)
    }

    private static func isExpectedGoalRepoBindingSuccessor(
        _ binding: CurrentGoalRepoBindingReadback,
        preview: GoalRepoSessionBindingRepairPreview,
    ) -> Bool {
        let predecessor = preview.currentBinding
        return binding.isValid()
            && binding.bindingId != predecessor.bindingId
            && binding.workspaceId == predecessor.workspaceId
            && binding.sessionId == predecessor.sessionId
            && binding.goalId == predecessor.goalId
            && binding.goalVersionId == predecessor.goalVersionId
            && binding.goalVersion == predecessor.goalVersion
            && binding.legacyActiveGoalRef == predecessor.legacyActiveGoalRef
            && binding.repositoryId == predecessor.repositoryId
            && binding.canonicalRemoteIdentity == predecessor.canonicalRemoteIdentity
            && binding.branch == predecessor.branch
            && binding.inheritedHead == predecessor.inheritedHead
            && binding.inheritedStatusDigest == predecessor.inheritedStatusDigest
            && binding.authorityRevision == preview.sessionAuthorityRevision + 1
    }

    private static func readCheckoutBranch(path: String) throws -> String {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/git")
        process.arguments = ["--no-pager", "--no-optional-locks", "-c", "core.fsmonitor=false", "-C", path, "symbolic-ref", "--quiet", "--short", "HEAD"]
        let output = Pipe()
        process.standardOutput = output
        process.standardError = Pipe()
        try process.run()
        let bytes = output.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        guard process.terminationStatus == 0,
              let value = String(data: bytes, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !value.isEmpty,
              value.rangeOfCharacter(from: .controlCharacters) == nil else {
            throw DesktopIdentityLifecycleError.goalRepoBindingRepairPreflightMismatch
        }
        return value
    }

    /// The existing lifecycle owner keeps both OAuth and capability credentials
    /// private. Each verifier read rechecks current Cloud binding and exact
    /// device repository location; no stale cached root can authorize a run.
    func fetchCandidateVerifierAuthority(
        for context: DesktopVerifiedTerminalExecutionContext,
        repository: RepoRoot,
    ) async throws -> CandidateVerifierCloudAuthorityV1 {
        guard context.isValid, context.candidateContentDigest != nil,
              let authority = activeAuthority, Self.custodyAuthority(authority, matches: context),
              let capability = currentReadonlyCapabilityGrant(),
              let credential = activeCredential, credential.isReusable(),
              let cloud = activeCloud as? any DesktopCandidateVerifierCloudAPI,
              let repoCloud = activeCloud as? any DesktopRepoDiscoveryCloudAPI else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        let discovery = try DesktopRepositoryDiscoveryValidator.validate(
            try await repoCloud.discoverDeclaredRepositories(accessToken: credential.tokens.accessToken, workspaceId: context.workspaceId, deviceId: context.deviceId),
            workspaceId: context.workspaceId, deviceId: context.deviceId, membershipId: context.membershipId,
        )
        let entries = discovery.projection.repositories.filter { $0.logicalRepositoryId == context.repositoryId }
        guard entries.count == 1, let entry = entries.first,
              entry.normalizedRemoteIdentity == repository.normalizedRemoteIdentity,
              entry.defaultBranch == repository.defaultBranch,
              entry.location.canonicalRepoPathHash == Self.repositoryPathDigest(path: repository.path) else {
            throw DesktopIdentityLifecycleError.responseBindingMismatch
        }
        let readback = try await cloud.fetchCandidateVerifierAuthority(capability: capability, jobId: context.engineeringExecutionJobId, executionRunId: context.executionRunId)
        guard activeAuthority == authority, readback.matches(context, repository: repository),
              currentReadonlyCapabilityGrant()?.capabilityId == capability.capabilityId else {
            throw DesktopIdentityLifecycleError.responseBindingMismatch
        }
        return readback
    }

    func prepareCandidateIntegrityEvidence(
        result: CandidateBoundVerifierProductResultV1,
        context: DesktopVerifiedTerminalExecutionContext,
        repository: RepoRoot,
    ) async throws -> PreparedCandidateIntegrityEvidenceRequestV1 {
        guard let current = activeAuthority, Self.custodyAuthority(current, matches: context),
              let cloud = activeCloud as? any DesktopCandidateIntegrityEvidenceCloudAPI else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        let authority = try await fetchCandidateVerifierAuthority(for: context, repository: repository)
        let facts = try CandidateIntegrityEvidenceFactsV1.produce(result, context: context, repository: repository, authority: authority)
        let prepared = try await cloud.prepareCandidateIntegrityEvidence(facts: facts)
        let latest = try await fetchCandidateVerifierAuthority(for: context, repository: repository)
        guard activeAuthority == current, prepared.isValid(), prepared.envelope.facts == facts, latest == authority else {
            throw DesktopIdentityLifecycleError.responseBindingMismatch
        }
        return prepared
    }

    func submitCandidateIntegrityEvidence(
        request: PreparedCandidateIntegrityEvidenceRequestV1,
        context: DesktopVerifiedTerminalExecutionContext,
        repository: RepoRoot,
    ) async throws -> CandidateIntegrityEvidenceCloudReceiptV1 {
        guard let current = activeAuthority, Self.custodyAuthority(current, matches: context), request.isValid(),
              let cloud = activeCloud as? any DesktopCandidateIntegrityEvidenceCloudAPI else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        let authority = try await fetchCandidateVerifierAuthority(for: context, repository: repository)
        guard request.envelope.facts.matches(authority) else { throw DesktopIdentityLifecycleError.responseBindingMismatch }
        let receipt = try await cloud.submitCandidateIntegrityEvidence(request: request)
        let latest = try await fetchCandidateVerifierAuthority(for: context, repository: repository)
        guard activeAuthority == current, receipt.matches(request.envelope.facts), latest == authority else {
            throw DesktopIdentityLifecycleError.responseBindingMismatch
        }
        return receipt
    }

    /// Reads the Cloud-owned engineering work status through an explicit
    /// read-only capability. OAuth credentials remain inside this lifecycle
    /// owner and never cross into DesktopStore or SwiftUI.
    func fetchAuthoritativeEngineeringWorkStatus(
        currentBranch: String?,
        currentHead: String?,
        currentStatusDigest: String?,
        localObservation: EngineeringRepositoryObservation? = nil,
    ) async throws -> EngineeringWorkStatusCloudReadback {
        guard let cloud = activeCloud as? any DesktopAuthoritativeEngineeringWorkStatusCloudAPI,
              let credential = activeCredential,
              let configuration = activeLifecycleConfiguration,
              let authority = activeAuthority else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        let generation = authorityGeneration
        let v2Context = engineeringWorkStatusV2Context(
            authority: authority,
            localObservation: localObservation,
            previousReadback: lastEngineeringWorkStatusReadback,
        )
        let readback = try await cloud.fetchEngineeringWorkStatus(
            accessToken: credential.tokens.accessToken,
            organizationId: authority.organizationId,
            workspaceId: configuration.workspaceId,
            sessionId: authority.sessionId,
            intentId: configuration.projectRef,
            deviceId: authority.deviceId,
            currentBranch: currentBranch,
            currentHead: currentHead,
            currentStatusDigest: currentStatusDigest,
            v2Context: v2Context,
        )
        guard !Task.isCancelled, authorityGeneration == generation,
              activeCredential?.tokens.accessToken == credential.tokens.accessToken,
              activeCredential?.isReusable() == true,
              readback.identity.organizationId == authority.organizationId,
              readback.identity.workspaceId == configuration.workspaceId,
              readback.identity.sessionId == authority.sessionId,
              readback.identity.deviceId == authority.deviceId,
              readback.identity.membershipId == authority.membershipId || readback.identity.membershipId == nil else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        lastEngineeringWorkStatusReadback = readback
        return readback
    }

    /// Companion-only read that keeps the exact Cloud JSON bytes paired with
    /// the already decoded Desktop DTO. The child verifies contentDigest over
    /// those bytes; no credential or signature material crosses the socket.
    func fetchAuthoritativeEngineeringWorkStatusWithRawBody(
        currentBranch: String?,
        currentHead: String?,
        currentStatusDigest: String?,
        localObservation: EngineeringRepositoryObservation?,
    ) async throws -> DesktopRawEngineeringWorkStatusCloudReadback {
        guard let cloud = activeCloud as? any DesktopRawAuthoritativeEngineeringWorkStatusCloudAPI,
              let credential = activeCredential,
              let configuration = activeLifecycleConfiguration,
              let authority = activeAuthority else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        let generation = authorityGeneration
        let response = try await cloud.fetchEngineeringWorkStatusWithRawBody(
            accessToken: credential.tokens.accessToken,
            organizationId: authority.organizationId,
            workspaceId: configuration.workspaceId,
            sessionId: authority.sessionId,
            intentId: configuration.projectRef,
            deviceId: authority.deviceId,
            currentBranch: currentBranch,
            currentHead: currentHead,
            currentStatusDigest: currentStatusDigest,
            v2Context: engineeringWorkStatusV2Context(
                authority: authority,
                localObservation: localObservation,
                previousReadback: lastEngineeringWorkStatusReadback,
            ),
        )
        let readback = response.readback
        guard !Task.isCancelled, authorityGeneration == generation,
              activeCredential?.tokens.accessToken == credential.tokens.accessToken,
              activeCredential?.isReusable() == true,
              activeLifecycleConfiguration?.workspaceId == configuration.workspaceId,
              readback.identity.organizationId == authority.organizationId,
              readback.identity.workspaceId == configuration.workspaceId,
              readback.identity.sessionId == authority.sessionId,
              readback.identity.deviceId == authority.deviceId,
              readback.identity.membershipId == authority.membershipId || readback.identity.membershipId == nil else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        lastEngineeringWorkStatusReadback = readback
        return response
    }

    var dispatchedRunReviewRepository: RepoRoot? {
        guard activeCloud is any DesktopDispatchedRunReconciliationCloudAPI,
              activeCredential?.isReusable() == true,
              let authority = activeAuthority, let status = lastEngineeringWorkStatusReadback,
              let job = dispatchedJob(in: status, authority: authority) else { return nil }
        let matches = authority.repositoryBindings.filter { $0.repositoryId == job.repositoryId }
        guard matches.count == 1 else { return nil }
        return matches[0].root
    }

    private func dispatchedJob(
        in status: EngineeringWorkStatusCloudReadback,
        authority: DesktopIdentityAuthority,
    ) -> EngineeringWorkStatusCloudExecutionJob? {
        guard status.authority == "CLOUD_AUTHORITATIVE", status.source == "CLOUD_CONTROL_PLANE", !status.executionAuthority,
              status.identity.organizationId == authority.organizationId,
              status.identity.workspaceId == authority.workspaceId,
              status.identity.sessionId == authority.sessionId,
              status.identity.deviceId == authority.deviceId,
              status.identity.membershipId == authority.membershipId,
              status.identity.sessionStatus == "ACTIVE",
              status.identity.authorityRevision == authority.authorityRevision,
              status.goal.intentId == authority.projectRef,
              ["EXPIRED", "FENCED"].contains(status.writer.status),
              let job = status.executionJob, job.status == "RUNNING", job.terminalAt == nil,
              job.deviceId == authority.deviceId,
              job.repositoryId == status.repository.repositoryId,
              job.repositoryBindingId == status.repository.repositoryBindingId,
              let runId = job.executionRunId, UUID(uuidString: runId) != nil,
              let leaseId = job.writerLeaseId, leaseId == status.writer.leaseId else { return nil }
        return job
    }

    func reviewDispatchedRun(
        localObservation: EngineeringRepositoryObservation,
        observe: (DesktopDispatchedRunReconciliationReadback, String) async throws -> DesktopDispatchedRunObservation,
    ) async throws -> DesktopDispatchedRunObservation {
        guard let cloud = activeCloud as? any DesktopDispatchedRunReconciliationCloudAPI,
              let authority = activeAuthority, let credential = activeCredential, credential.isReusable(),
              let previousStatus = lastEngineeringWorkStatusReadback,
              let target = dispatchedJob(in: previousStatus, authority: authority),
              let runId = target.executionRunId,
              let boundRepository = dispatchedRunReviewRepository,
              let repositoryPath = BundleRuntimeLocator.canonicalFilesystemPath(localObservation.root.path),
              BundleRuntimeLocator.canonicalFilesystemPath(boundRepository.path) == repositoryPath,
              localObservation.status == .fresh,
              let head = localObservation.currentHead, head == target.repositoryObservation?.head,
              let branch = localObservation.currentBranch, branch == target.repositoryObservation?.branch,
              let statusDigest = localObservation.currentStatusDigest else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }

        func stillOwnsReview() -> Bool {
            activeAuthority == authority && activeCredential?.tokens.accessToken == credential.tokens.accessToken
                && activeCredential?.isReusable() == true
                && activeLifecycleConfiguration?.workspaceId == authority.workspaceId
        }

        let status = try await fetchAuthoritativeEngineeringWorkStatus(
            currentBranch: branch, currentHead: head, currentStatusDigest: statusDigest, localObservation: localObservation,
        )
        guard stillOwnsReview(), dispatchedJob(in: status, authority: authority) == target else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        let readback = try await cloud.fetchDispatchedRunReconciliation(
            accessToken: credential.tokens.accessToken, workspaceId: authority.workspaceId,
            sessionId: authority.sessionId, jobId: target.jobId, executionRunId: runId,
        )
        let now = Date()
        guard stillOwnsReview(), readback.isValid, readback.jobId == target.jobId,
              readback.executionRunId == runId, readback.leaseId == target.writerLeaseId,
              readback.sessionId == authority.sessionId, readback.deviceId == authority.deviceId,
              readback.authorityRevision == authority.authorityRevision,
              readback.repositoryBindingId == target.repositoryBindingId, readback.repositoryId == target.repositoryId,
              readback.goalId == status.goal.goalId, readback.goalVersionId == status.goal.goalVersionId,
              readback.leaseEpoch == status.writer.epoch, readback.leaseFencingToken == status.writer.fencingToken,
              readback.expectedHead == head,
              let observedAt = Self.parseExecutionAdmissionTimestamp(readback.observedAt),
              observedAt <= now, now.timeIntervalSince(observedAt) <= 60 else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }

        let observation = try await observe(readback, repositoryPath)
        guard stillOwnsReview(), observation.matches(readback),
              let currentStatus = lastEngineeringWorkStatusReadback,
              dispatchedJob(in: currentStatus, authority: authority) == target else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        return observation
    }

    /// Pulls one Cloud Job only while this exact Desktop identity session is
    /// active. The returned Job remains data; execution still enters through
    /// the existing fresh-observation and Admission path.
    func claimPendingEngineeringExecutionJob(includeUnstartedRecovery: Bool = false) async throws -> EngineeringExecutionJobClaim? {
        guard let cloud = activeCloud as? any DesktopEngineeringExecutionJobCloudAPI else { return nil }
        guard let credential = activeCredential,
              let configuration = activeLifecycleConfiguration,
              let authority = activeAuthority,
              credential.isReusable() else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        let job: EngineeringExecutionJobClaim?
        if includeUnstartedRecovery, let recoveryCloud = cloud as? CloudDeviceClient {
            job = try await recoveryCloud.claimEngineeringExecutionJob(
                accessToken: credential.tokens.accessToken, workspaceId: configuration.workspaceId,
                sessionId: authority.sessionId, deviceId: authority.deviceId, includeUnstartedRecovery: true,
            )
        } else {
            job = try await cloud.claimPendingEngineeringExecutionJob(
                accessToken: credential.tokens.accessToken,
                workspaceId: configuration.workspaceId,
                sessionId: authority.sessionId,
                deviceId: authority.deviceId,
            )
        }
        guard activeAuthority == authority,
              activeCredential?.tokens.accessToken == credential.tokens.accessToken,
              activeLifecycleConfiguration?.workspaceId == configuration.workspaceId else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        if let job {
            guard job.matchesBoundRootIntent(configuration.projectRef),
                  job.deviceId == authority.deviceId,
                  authority.repositoryId == nil || job.repositoryId == authority.repositoryId,
                  authority.goalId == nil || job.goalId == authority.goalId,
                  authority.goalVersionId == nil || job.goalVersionId == authority.goalVersionId,
                  authority.goalRepoBindingId == nil || job.repositoryBindingId == authority.goalRepoBindingId else {
                throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
            }
        }
        return job
    }

    private static func parseExecutionAdmissionTimestamp(_ value: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: value) ?? ISO8601DateFormatter().date(from: value)
    }

    private func recoveryLeaseMatches(_ result: ExecutionAdmissionCloudReadback, job: EngineeringExecutionJobClaim?) -> Bool {
        guard let job, job.isUnstartedRecoveryCandidate else { return true }
        return result.executionRunId == job.executionRunId
            && result.writerLease.executionRunId == job.executionRunId
            && result.writerLease.leaseId != job.unstartedRecoveryLeaseId
            && result.writerLease.allowedRelativePaths == job.requestedPaths
    }

    /// Signs a fresh Desktop-owned repository observation and asks Cloud to
    /// issue the per-run WriterLease. Work Status is used only to validate the
    /// current Goal/Repo observation; its `executionAuthority` field is never
    /// treated as admission authority.
    func admitCurrentExecution(
        for ownerBinding: DesktopCompanionOwnerBinding?,
        localObservation: EngineeringRepositoryObservation,
        claimedJob: EngineeringExecutionJobClaim? = nil,
    ) async throws -> DesktopExecutionAdmissionReceipt {
        guard localObservation.status == .fresh,
              let currentBranch = localObservation.currentBranch,
              let currentHead = localObservation.currentHead,
              let currentStatusDigest = localObservation.currentStatusDigest,
              currentHead.range(of: "^(?:[a-f0-9]{40}|[a-f0-9]{64})$", options: .regularExpression) != nil,
              currentStatusDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              let authority = activeAuthority,
              authority.deviceStatus == "ACTIVE",
              authority.sessionStatus == "ACTIVE",
              let credential = activeCredential,
              credential.isReusable(),
              let configuration = activeLifecycleConfiguration,
              configuration.workspaceId == authority.workspaceId,
              let goalId = authority.goalId ?? ownerBinding?.goalId,
              let goalVersionId = authority.goalVersionId ?? ownerBinding?.goalVersionId,
              let repositoryId = authority.repositoryId ?? ownerBinding?.repositoryId,
              let goalRepoBindingId = authority.goalRepoBindingId ?? ownerBinding?.goalRepoBindingId,
              let cloud = activeCloud as? any DesktopExecutionAdmissionCloudAPI else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }

        if let ownerBinding {
            guard ownerBinding.deviceId == authority.deviceId,
                  ownerBinding.sessionId == authority.sessionId,
                  ownerBinding.organizationId == authority.organizationId,
                  ownerBinding.workspaceId == authority.workspaceId,
                  ownerBinding.authorityRevision == authority.authorityRevision,
                  ownerBinding.repositoryId == repositoryId,
                  ownerBinding.goalId == goalId,
                  ownerBinding.goalVersionId == goalVersionId,
                  ownerBinding.goalRepoBindingId == goalRepoBindingId else {
                throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
            }
        } else if claimedJob == nil {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        if let claimedJob {
            guard DesktopAutomaticExecutionDispatchPolicy.matches(job: claimedJob, authority: authority, intentId: configuration.projectRef) else {
                throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
            }
        }
        let bindingId = ownerBinding?.bindingId ?? DesktopCompanionOwnerBinding.identifier(
            sessionId: authority.sessionId, authorityRevision: authority.authorityRevision,
        )
        let admissionIntentId = claimedJob?.intentId ?? configuration.projectRef

        // Resolve an ambiguous previous HTTP outcome with the exact original
        // request before creating a new requestId/nonce pair. Never regenerate
        // the Cloud idempotency identity during reconciliation.
        if let pending = pendingExecutionAdmission {
            guard pending.ownerBindingId == bindingId else {
                pendingExecutionAdmission = nil
                throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
            }
            // An uncertain admission may already have issued a lease. A
            // different Job must not discard that exact retry identity.
            guard pending.intentId == admissionIntentId,
                  pending.jobId == claimedJob?.jobId else {
                throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
            }
            do {
                let result = try await cloud.submitExecutionAdmission(
                    accessToken: credential.tokens.accessToken,
                    preparedRequest: pending.preparedRequest,
                )
                guard activeAuthority == authority,
                      activeCredential?.tokens.accessToken == credential.tokens.accessToken,
                      activeLifecycleConfiguration?.workspaceId == authority.workspaceId,
                      result.requestId == pending.preparedRequest.requestId,
                      (claimedJob == nil || result.engineeringExecutionJobId == claimedJob?.jobId),
                      recoveryLeaseMatches(result, job: claimedJob),
                      result.writerLease.ownerId == authority.deviceId,
                      result.writerLease.repositoryBindingId == goalRepoBindingId,
                      result.writerLease.expectedHead == pending.preparedRequest.expectedHead,
                      result.writerLease.expectedHead == currentHead,
                      let leaseExpiry = Self.parseExecutionAdmissionTimestamp(result.writerLease.expiresAt),
                      leaseExpiry > Date() else {
                    pendingExecutionAdmission = nil
                    throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
                }
                if ownerBinding != nil { pendingExecutionAdmission = nil }
                return DesktopExecutionAdmissionReceipt(
                    cloudReadback: result,
                    repositoryObservation: pending.preparedRequest.repositoryObservation,
                )
            } catch {
                if let cloudError = error as? CloudDeviceClientError, cloudError.statusCode != nil {
                    pendingExecutionAdmission = nil
                }
                throw error
            }
        }

        let workStatus = try await fetchAuthoritativeEngineeringWorkStatus(
            currentBranch: currentBranch,
            currentHead: currentHead,
            currentStatusDigest: currentStatusDigest,
            localObservation: localObservation,
        )
        guard activeAuthority == authority,
              activeCredential?.tokens.accessToken == credential.tokens.accessToken,
              activeLifecycleConfiguration?.workspaceId == authority.workspaceId,
              workStatus.freshness == "FRESH",
              workStatus.localObservationAttestation.status == "ATTESTED",
              workStatus.identity.organizationId == authority.organizationId,
              workStatus.identity.workspaceId == authority.workspaceId,
              workStatus.identity.sessionId == authority.sessionId,
              workStatus.identity.deviceId == authority.deviceId,
              workStatus.identity.authorityRevision == authority.authorityRevision,
              workStatus.goal.goalId == goalId,
              workStatus.goal.goalVersionId == goalVersionId,
              workStatus.goal.intentId == configuration.projectRef,
              workStatus.repository.repositoryId == repositoryId,
              workStatus.repository.repositoryBindingId == goalRepoBindingId,
              workStatus.repository.currentBranch == currentBranch,
              workStatus.repository.currentHead?.lowercased() == currentHead.lowercased(),
              workStatus.repository.currentStatusDigest == currentStatusDigest,
              var v2Context = engineeringWorkStatusV2Context(
                authority: authority,
                localObservation: localObservation,
                previousReadback: workStatus,
              ) else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }

        if let claimedJob, claimedJob.isUnstartedRecoveryCandidate {
            guard let readUnstartedWriterProof else { throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable }
            let proof = try await readUnstartedWriterProof(claimedJob, localObservation)
            guard proof.jobId == claimedJob.jobId, proof.executionRunId == claimedJob.executionRunId,
                  proof.predecessorLeaseId == claimedJob.unstartedRecoveryLeaseId else {
                throw DesktopIdentityLifecycleError.responseBindingMismatch
            }
            v2Context.unstartedRecovery = proof
        }
        let prepared = try await cloud.prepareExecutionAdmission(
            organizationId: authority.organizationId,
            workspaceId: authority.workspaceId,
            sessionId: authority.sessionId,
            intentId: admissionIntentId,
            deviceId: authority.deviceId,
            currentBranch: currentBranch,
            currentHead: currentHead,
            currentStatusDigest: currentStatusDigest,
            v2Context: v2Context,
        )
        guard activeAuthority == authority,
              activeCredential?.tokens.accessToken == credential.tokens.accessToken else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        pendingExecutionAdmission = PendingExecutionAdmission(
            ownerBindingId: bindingId,
            intentId: admissionIntentId,
            jobId: claimedJob?.jobId,
            preparedRequest: prepared,
        )
        do {
            let result = try await cloud.submitExecutionAdmission(
                accessToken: credential.tokens.accessToken,
                preparedRequest: prepared,
            )
            guard activeAuthority == authority,
                  activeCredential?.tokens.accessToken == credential.tokens.accessToken,
                  activeLifecycleConfiguration?.workspaceId == authority.workspaceId,
                  result.requestId == prepared.requestId,
                  (claimedJob == nil || result.engineeringExecutionJobId == claimedJob?.jobId),
                  recoveryLeaseMatches(result, job: claimedJob),
                  result.writerLease.ownerId == authority.deviceId,
                  result.writerLease.repositoryBindingId == goalRepoBindingId,
                  result.writerLease.expectedHead == currentHead,
                  let leaseExpiry = Self.parseExecutionAdmissionTimestamp(result.writerLease.expiresAt),
                  leaseExpiry > Date() else {
                pendingExecutionAdmission = nil
                throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
            }
            if ownerBinding != nil { pendingExecutionAdmission = nil }
            return DesktopExecutionAdmissionReceipt(
                cloudReadback: result,
                repositoryObservation: prepared.repositoryObservation,
            )
        } catch {
            if let cloudError = error as? CloudDeviceClientError, cloudError.statusCode != nil {
                pendingExecutionAdmission = nil
            }
            throw error
        }
    }

    /// Uses the existing authenticated owner/admin action for this exact Job.
    /// A scope approval never substitutes for the later device-signed admission.
    func approveInitialExecutionScope(
        for job: EngineeringExecutionJobClaim,
        allowedRelativePaths: [String],
        action: String,
    ) async throws {
        guard let authority = activeAuthority, let credential = activeCredential,
              credential.isReusable(), credential.organizationId == authority.organizationId,
              let cloud = activeCloud as? any DesktopExecutionScopeApprovalCloudAPI,
              job.successorRootIntentId == nil, job.intentId == authority.projectRef,
              let paths = DesktopTrustedExecutionPathSelection.canonicalExactSubset(allowedRelativePaths, of: job.requestedPaths),
              DesktopAutomaticExecutionDispatchPolicy.matches(job: job, authority: authority, intentId: job.intentId) else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        let approval = try await cloud.approveInitialExecutionScope(
            accessToken: credential.tokens.accessToken, workspaceId: authority.workspaceId, job: job,
            allowedRelativePaths: paths, action: action,
        )
        guard activeAuthority == authority, approval.status == "ACTIVE",
              UUID(uuidString: approval.id) != nil,
              approval.scopeDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              approval.organizationId == authority.organizationId, approval.workspaceId == authority.workspaceId,
              approval.goalId == job.goalId, approval.goalVersionId == job.goalVersionId,
              approval.repositoryBindingId == job.repositoryBindingId, approval.allowedRelativePaths == paths else {
            throw DesktopIdentityLifecycleError.responseBindingMismatch
        }
    }

    func confirmExecutionAdmissionDelivery(requestId: String) {
        if pendingExecutionAdmission?.preparedRequest.requestId == requestId {
            pendingExecutionAdmission = nil
        }
    }

    /// Reads the V2 directive projection for an already accepted admission.
    /// This is an explicit Desktop action: it does not run Codex and it never
    /// exposes the human bearer to DesktopStore or the Companion process.
    func fetchTrustedExecutionIntent(
        for ownerBinding: DesktopCompanionOwnerBinding,
        admission: DesktopExecutionAdmissionBinding,
        localObservation: EngineeringRepositoryObservation,
        requestedPaths: [String],
        now: Date = Date(),
    ) async throws -> DesktopTrustedExecutionIntentReadback {
        guard admission.matches(ownerBinding: ownerBinding),
              ownerBinding.expiresAt > now,
              localObservation.status == .fresh,
              let currentHead = localObservation.currentHead,
              let currentStatusDigest = localObservation.currentStatusDigest,
              currentHead.caseInsensitiveCompare(admission.writerLease.expectedHead) == .orderedSame,
              currentHead.range(of: "^(?:[a-f0-9]{40}|[a-f0-9]{64})$", options: .regularExpression) != nil,
              currentStatusDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              DesktopTrustedExecutionPathSelection.canonicalSubset(
                requestedPaths,
                of: admission.writerLease.allowedRelativePaths,
              ) == requestedPaths,
              let leaseExpiry = Self.parseExecutionAdmissionTimestamp(admission.writerLease.expiresAt),
              leaseExpiry > now,
              let authority = activeAuthority,
              authority.deviceId == ownerBinding.deviceId,
              authority.sessionId == ownerBinding.sessionId,
              authority.organizationId == ownerBinding.organizationId,
              authority.workspaceId == ownerBinding.workspaceId,
              authority.authorityRevision == ownerBinding.authorityRevision,
              authority.repositoryId == nil || authority.repositoryId == ownerBinding.repositoryId,
              authority.goalId == nil || authority.goalId == ownerBinding.goalId,
              authority.goalVersionId == nil || authority.goalVersionId == ownerBinding.goalVersionId,
              authority.goalRepoBindingId == nil || authority.goalRepoBindingId == ownerBinding.goalRepoBindingId,
              authority.deviceStatus == "ACTIVE",
              authority.sessionStatus == "ACTIVE",
              let credential = activeCredential,
              credential.isReusable(),
              let configuration = activeLifecycleConfiguration,
              configuration.workspaceId == ownerBinding.workspaceId,
              let cloud = activeCloud as? any DesktopTrustedExecutionIntentCloudAPI else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }

        let requestPaths = requestedPaths
        let result = try await cloud.fetchTrustedExecutionIntent(
            accessToken: credential.tokens.accessToken,
            requestId: admission.requestId,
            requestedPaths: requestPaths,
        )
        guard activeAuthority == authority,
              activeCredential?.tokens.accessToken == credential.tokens.accessToken,
              activeLifecycleConfiguration?.workspaceId == ownerBinding.workspaceId,
              result.validates(
                ownerBinding: ownerBinding,
                admission: admission,
                requestedPaths: requestPaths,
                now: Date(),
              ) else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        return result
    }

    /// Reads the existing Cloud custody projection through the OAuth credential
    /// owner. The lease is returned only when it still matches a fresh Goal and
    /// repository binding; this remains custody evidence and is not execution
    /// admission or authority.
    func fetchWriterLeaseCustodyReadback(
        for ownerBinding: DesktopCompanionOwnerBinding,
        localObservation: EngineeringRepositoryObservation,
        now: Date? = nil,
    ) async throws -> DesktopWriterLeaseCustodyReadback {
        let initialValidationTime = now ?? Date()
        guard let cloud = activeCloud as? any DesktopWriterLeaseAuthorityCloudAPI,
              let credential = activeCredential,
              let configuration = activeLifecycleConfiguration,
              let authority = activeAuthority,
              authority.organizationId == ownerBinding.organizationId,
              authority.workspaceId == ownerBinding.workspaceId,
              authority.sessionId == ownerBinding.sessionId,
              authority.deviceId == ownerBinding.deviceId,
              authority.authorityRevision == ownerBinding.authorityRevision,
              configuration.workspaceId == ownerBinding.workspaceId,
              initialValidationTime < ownerBinding.expiresAt else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }

        guard localObservation.status == .fresh,
              let currentBranch = localObservation.currentBranch,
              !currentBranch.isEmpty,
              let currentHead = localObservation.currentHead,
              currentHead.lowercased() == ownerBinding.expectedHead.lowercased(),
              let currentStatusDigest = localObservation.currentStatusDigest,
              !currentStatusDigest.isEmpty else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }

        let workStatus = try await fetchAuthoritativeEngineeringWorkStatus(
            currentBranch: currentBranch,
            currentHead: currentHead,
            currentStatusDigest: currentStatusDigest,
            localObservation: localObservation,
        )
        let statusValidationTime = now ?? Date()
        let observationFormatter = ISO8601DateFormatter()
        observationFormatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard workStatus.freshness == "FRESH",
              let observedAt = observationFormatter.date(from: workStatus.observedAt),
              observedAt <= statusValidationTime,
              statusValidationTime.timeIntervalSince(observedAt) < 300,
              workStatus.identity.organizationId == ownerBinding.organizationId,
              workStatus.identity.workspaceId == ownerBinding.workspaceId,
              workStatus.identity.sessionId == ownerBinding.sessionId,
              workStatus.identity.deviceId == ownerBinding.deviceId,
              workStatus.identity.authorityRevision == ownerBinding.authorityRevision,
              workStatus.goal.goalId == ownerBinding.goalId,
              workStatus.goal.goalVersionId == ownerBinding.goalVersionId,
              workStatus.repository.repositoryId == ownerBinding.repositoryId,
              workStatus.repository.repositoryBindingId == ownerBinding.goalRepoBindingId,
              workStatus.repository.currentHead?.lowercased() == ownerBinding.expectedHead.lowercased(),
              workStatus.writer.status == "ACTIVE",
              workStatus.writer.writerAuthority == "ACTIVE",
              workStatus.writer.leaseId == ownerBinding.writerLeaseId,
              workStatus.writer.epoch == ownerBinding.writerEpoch,
              workStatus.writer.fencingToken == ownerBinding.writerFencingToken else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        guard activeAuthority == authority,
              activeCredential?.tokens.accessToken == credential.tokens.accessToken,
              activeLifecycleConfiguration?.workspaceId == ownerBinding.workspaceId else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }

        let readback = try await cloud.fetchWriterLeaseAuthority(
            accessToken: credential.tokens.accessToken,
            workspaceId: ownerBinding.workspaceId,
            repositoryBindingId: ownerBinding.goalRepoBindingId,
        )
        let readbackValidationTime = now ?? Date()
        guard activeAuthority == authority,
              activeCredential?.tokens.accessToken == credential.tokens.accessToken,
              activeLifecycleConfiguration?.workspaceId == ownerBinding.workspaceId,
              readbackValidationTime < ownerBinding.expiresAt,
              readback.authorityScope == "CUSTODY_LEDGER_ONLY",
              readback.repositoryBindingId == ownerBinding.goalRepoBindingId,
              readback.resolutionStatus == .active,
              readback.writerAuthority == .active,
              let lease = readback.lease,
              lease.repositoryBindingId == ownerBinding.goalRepoBindingId,
              lease.leaseId == ownerBinding.writerLeaseId,
              lease.epoch == ownerBinding.writerEpoch,
              lease.fencingToken == ownerBinding.writerFencingToken,
              lease.expectedHead.lowercased() == ownerBinding.expectedHead.lowercased(),
              !lease.allowedRelativePaths.isEmpty,
              lease.expiresAtDate > readbackValidationTime,
              readback.currentEpoch == lease.epoch,
              readback.currentFencingToken == lease.fencingToken else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        return readback
    }

    /// Records terminal facts and the exact Job result while preserving the
    /// active lease for commit, push, and integration custody. This transition
    /// never releases or advances the WriterLease fencing counters.
    func recordVerifiedTerminalResultWhileLeaseActive(
        for ownerBinding: DesktopCompanionOwnerBinding,
        admission: DesktopExecutionAdmissionBinding,
        localObservation: EngineeringRepositoryObservation,
        terminalProof: DesktopExecutionOwnerProtocolV2.TerminalProof,
        now: Date = Date(),
    ) async throws -> DesktopWriterLeaseCustodyReadback {
        guard admission.matches(ownerBinding: ownerBinding),
              terminalProof.canonicalHead.caseInsensitiveCompare(admission.writerLease.expectedHead) == .orderedSame,
              let authority = activeAuthority,
              authority.organizationId == ownerBinding.organizationId,
              authority.workspaceId == ownerBinding.workspaceId,
              authority.sessionId == ownerBinding.sessionId,
              authority.deviceId == ownerBinding.deviceId,
              authority.authorityRevision == ownerBinding.authorityRevision,
              let credential = activeCredential,
              credential.isReusable(),
              let configuration = activeLifecycleConfiguration,
              configuration.workspaceId == ownerBinding.workspaceId,
              let cloud = activeCloud as? any DesktopWriterLeaseAuthorityCloudAPI else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }

        func isExactNoChangeClosure(_ readback: DesktopWriterLeaseCustodyReadback) -> Bool {
            guard terminalProof.status == "completed",
                  terminalProof.candidateContentDigest == nil,
                  localObservation.status == .fresh,
                  localObservation.currentHead?.caseInsensitiveCompare(ownerBinding.expectedHead) == .orderedSame,
                  let worktree = admission.repositoryObservation?.worktreeIdentity,
                  let workspaceIdentity = terminalProof.workspaceObservation?.workspaceIdentity,
                  Self.noChangeWorktreeIdentityMatches(root: localObservation.root, admitted: worktree, workspace: workspaceIdentity),
                  let lease = readback.lease else { return false }
            return readback.repositoryBindingId == ownerBinding.goalRepoBindingId
                && readback.resolutionStatus == .fenced
                && readback.writerAuthority == .released
                && readback.reason == .noChangeClosed
                && lease.leaseId == admission.writerLease.leaseId
                && lease.executionRunId == admission.writerLease.executionRunId
                && lease.repositoryBindingId == ownerBinding.goalRepoBindingId
                && lease.epoch == admission.writerLease.epoch
                && lease.fencingToken == admission.writerLease.fencingToken
                && readback.noChangeClosure?.terminalProofDigest == terminalProof.terminalProofDigest
                && (readback.currentEpoch ?? 0) > lease.epoch
                && (readback.currentFencingToken ?? 0) > lease.fencingToken
        }

        func recoverCommittedNoChangeClosure(_ readback: DesktopWriterLeaseCustodyReadback) async throws -> DesktopWriterLeaseCustodyReadback {
            let retryKey = Self.noChangeClosureRetryKey(jobId: admission.engineeringExecutionJobId, terminalProofDigest: terminalProof.terminalProofDigest)
            guard activeAuthority == authority,
                  activeCredential?.tokens.accessToken == credential.tokens.accessToken,
                  activeLifecycleConfiguration?.workspaceId == ownerBinding.workspaceId,
                  isExactNoChangeClosure(readback),
                  let facts = pendingNoChangeClosureFacts[retryKey],
                  facts.terminalProofDigest == terminalProof.terminalProofDigest,
                  facts.requestId == readback.noChangeClosure?.requestId else {
                throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
            }
            let recovered = try await cloud.closeNoChangeWriterLease(accessToken: credential.tokens.accessToken, facts: facts)
            guard activeAuthority == authority,
                  activeCredential?.tokens.accessToken == credential.tokens.accessToken,
                  activeLifecycleConfiguration?.workspaceId == ownerBinding.workspaceId,
                  isExactNoChangeClosure(recovered),
                  recovered.noChangeClosure?.eventId == readback.noChangeClosure?.eventId else {
                throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
            }
            return recovered
        }

        let custody: DesktopWriterLeaseCustodyReadback
        do {
            custody = try await fetchWriterLeaseCustodyReadback(for: ownerBinding, localObservation: localObservation, now: now)
        } catch {
            // An earlier closure may have committed while its response was
            // lost. Only recover from the exact persisted terminal proof; no
            // new request ID or nonce is minted on this path.
            let priorReadback = try await cloud.fetchWriterLeaseAuthority(
                accessToken: credential.tokens.accessToken,
                workspaceId: ownerBinding.workspaceId,
                repositoryBindingId: ownerBinding.goalRepoBindingId,
            )
            do { return try await recoverCommittedNoChangeClosure(priorReadback) } catch {
                throw error
            }
        }
        if custody.reason == .noChangeClosed {
            return try await recoverCommittedNoChangeClosure(custody)
        }
        guard custody.resolutionStatus == .active,
              custody.writerAuthority == .active,
              let lease = custody.lease,
              lease.leaseId == admission.writerLease.leaseId,
              lease.ownerId == admission.writerLease.ownerId,
              lease.executionRunId == admission.writerLease.executionRunId,
              lease.repositoryBindingId == admission.writerLease.repositoryBindingId,
              lease.scopeDigest == admission.writerLease.scopeDigest,
              lease.expectedHead.caseInsensitiveCompare(admission.writerLease.expectedHead) == .orderedSame,
              lease.allowedRelativePaths == admission.writerLease.allowedRelativePaths,
              lease.epoch == admission.writerLease.epoch,
              lease.fencingToken == admission.writerLease.fencingToken,
              lease.expiresAtDate > now,
              activeAuthority == authority,
              activeCredential?.tokens.accessToken == credential.tokens.accessToken else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }

        let recorded = try await cloud.recordWriterLeaseTerminal(
            accessToken: credential.tokens.accessToken,
            workspaceId: ownerBinding.workspaceId,
            repositoryBindingId: ownerBinding.goalRepoBindingId,
            leaseId: lease.leaseId,
            expectedEpoch: lease.epoch,
            expectedFencingToken: lease.fencingToken,
            expectedLeaseDigest: terminalProof.expectedLeaseDigest,
            terminalProofDigest: terminalProof.terminalProofDigest,
            candidateContentDigest: terminalProof.candidateContentDigest,
            canonicalHead: terminalProof.canonicalHead,
            changedPathsDigest: terminalProof.changedPathsDigest,
            executionStatus: terminalProof.status,
            testSummary: terminalProof.testSummary,
            buildSummary: terminalProof.buildSummary,
        )
        guard activeAuthority == authority,
              activeCredential?.tokens.accessToken == credential.tokens.accessToken,
              activeLifecycleConfiguration?.workspaceId == ownerBinding.workspaceId,
              recorded.authorityScope == "CUSTODY_LEDGER_ONLY",
              recorded.repositoryBindingId == ownerBinding.goalRepoBindingId,
              recorded.resolutionStatus == .active,
              recorded.writerAuthority == .active,
              recorded.lease?.leaseId == lease.leaseId,
              recorded.lease?.epoch == lease.epoch,
              recorded.lease?.fencingToken == lease.fencingToken,
              recorded.currentEpoch == lease.epoch,
              recorded.currentFencingToken == lease.fencingToken else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }

        if let jobId = admission.engineeringExecutionJobId {
            guard let resultCloud = activeCloud as? any DesktopEngineeringExecutionJobCloudAPI else {
                throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
            }
            let terminalStatus = terminalProof.status.uppercased()
            guard ["COMPLETED", "FAILED", "INTERRUPTED", "CANCELLED"].contains(terminalStatus) else {
                throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
            }
            let result = try await resultCloud.persistEngineeringExecutionJobResult(
                accessToken: credential.tokens.accessToken,
                jobId: jobId,
                workspaceId: ownerBinding.workspaceId,
                deviceId: ownerBinding.deviceId,
                repositoryBindingId: ownerBinding.goalRepoBindingId,
                executionRunId: admission.writerLease.executionRunId,
                writerLeaseId: lease.leaseId,
                status: terminalStatus,
                finalHead: terminalProof.canonicalHead,
                changedPathsDigest: terminalProof.changedPathsDigest,
                terminalProofDigest: terminalProof.terminalProofDigest,
                candidateContentDigest: terminalProof.candidateContentDigest,
                testSummary: terminalProof.testSummary,
                buildSummary: terminalProof.buildSummary,
                failureReason: terminalStatus == "COMPLETED" ? nil : terminalProof.status,
                workspaceObservation: terminalProof.workspaceObservation,
            )
            guard activeAuthority == authority,
                  activeCredential?.tokens.accessToken == credential.tokens.accessToken,
                  activeLifecycleConfiguration?.workspaceId == ownerBinding.workspaceId,
                  result.jobId == jobId,
                  result.executionRunId == admission.writerLease.executionRunId,
                  result.status == terminalStatus else {
                throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
            }
        }
        return recorded
    }

    /// Completes a normal no-change terminal only after a new local Git status
    /// read, purpose-bound device signature, Cloud event commit, and V2 custody
    /// response. This is distinct from source-change integration release.
    func closeNoChangeWriterLeaseAfterVerifiedTerminal(
        for ownerBinding: DesktopCompanionOwnerBinding,
        admission: DesktopExecutionAdmissionBinding,
        localObservation: EngineeringRepositoryObservation,
        terminalProof: DesktopExecutionOwnerProtocolV2.TerminalProof,
        now: Date = Date(),
    ) async throws -> DesktopWriterLeaseCustodyReadback? {
        guard admission.matches(ownerBinding: ownerBinding),
              terminalProof.status == "completed",
              terminalProof.candidateContentDigest == nil,
              let admittedObservation = admission.repositoryObservation,
              let workspaceObservation = terminalProof.workspaceObservation,
              let workspaceIdentity = workspaceObservation.workspaceIdentity,
              let jobId = admission.engineeringExecutionJobId,
              let intentId = admission.intentId,
              let authority = activeAuthority,
              authority.organizationId == ownerBinding.organizationId,
              authority.workspaceId == ownerBinding.workspaceId,
              authority.sessionId == ownerBinding.sessionId,
              authority.deviceId == ownerBinding.deviceId,
              authority.authorityRevision == ownerBinding.authorityRevision,
              let credential = activeCredential,
              credential.isReusable(),
              let cloud = activeCloud as? any DesktopWriterLeaseAuthorityCloudAPI else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        let root = localObservation.root
        let worktree = admittedObservation.worktreeIdentity
        let emptyChangedPathsDigest = ProviderContractV11.payloadDigest(canonicalJSON: "{\"changedPaths\":[]}")
        let sourceStatus: WriterLeaseNoChangeSourceStatusV1
        do {
            sourceStatus = try WriterLeaseNoChangeObservationV1Producer.sourceStatus(root: root)
        } catch WriterLeaseNoChangeObservationV1Error.repositoryDirty {
            // Candidate-less but genuinely dirty or untracked source remains a
            // terminal-only result. Keep the WriterLease active and do not
            // claim this was a normal no-change completion.
            return nil
        }
        guard localObservation.status == .fresh,
              let branch = localObservation.currentBranch,
              branch == workspaceObservation.branchRef,
              let head = localObservation.currentHead,
              head.caseInsensitiveCompare(terminalProof.canonicalHead) == .orderedSame,
              head.caseInsensitiveCompare(admission.writerLease.expectedHead) == .orderedSame,
              terminalProof.changedPathsDigest.caseInsensitiveCompare(emptyChangedPathsDigest) == .orderedSame,
              workspaceObservation.currentHead.caseInsensitiveCompare(head) == .orderedSame,
              workspaceObservation.indexState == "EMPTY",
              workspaceObservation.worktreeState == "CLEAN",
              workspaceObservation.worktreeStatusDigest?.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              Self.noChangeWorktreeIdentityMatches(root: root, admitted: worktree, workspace: workspaceIdentity),
              root.observedHead?.caseInsensitiveCompare(head) == .orderedSame,
              let observedStatusDigest = root.observedStatusDigest,
              observedStatusDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              activeAuthority == authority,
              activeCredential?.tokens.accessToken == credential.tokens.accessToken else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }

        let statusDigest = try WriterLeaseNoChangeObservationV1Producer.statusDigest(sourceStatus)
        let terminalWorkspaceObservationDigest = try WriterLeaseNoChangeObservationV1Producer.terminalWorkspaceObservationDigest(workspaceObservation)
        let formatter = ISO8601DateFormatter()
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let facts = WriterLeaseNoChangeObservationFactsV1(
            organizationId: ownerBinding.organizationId.lowercased(),
            workspaceId: ownerBinding.workspaceId.lowercased(),
            sessionId: ownerBinding.sessionId.lowercased(),
            deviceId: ownerBinding.deviceId.lowercased(),
            intentId: intentId,
            repositoryId: ownerBinding.repositoryId.lowercased(),
            goalId: ownerBinding.goalId.lowercased(),
            goalVersionId: ownerBinding.goalVersionId.lowercased(),
            repositoryBindingId: ownerBinding.goalRepoBindingId.lowercased(),
            branch: branch,
            head: head.lowercased(),
            statusDigest: statusDigest,
            worktreeIdentity: WriterLeaseNoChangeWorktreeIdentityV1(
                pathDigest: worktree.pathDigest.lowercased(),
                device: root.filesystemDeviceId!,
                inode: root.filesystemInode!,
                locationRevision: worktree.locationRevision,
            ),
            requestId: UUID().uuidString.lowercased(),
            nonce: UUID().uuidString.lowercased(),
            issuedAt: formatter.string(from: now),
            engineeringExecutionJobId: jobId.lowercased(),
            executionRunId: admission.writerLease.executionRunId.lowercased(),
            writerLeaseId: admission.writerLease.leaseId,
            writerEpoch: admission.writerLease.epoch,
            writerFencingToken: admission.writerLease.fencingToken,
            writerLeaseDigest: terminalProof.expectedLeaseDigest.lowercased(),
            expectedHead: admission.writerLease.expectedHead.lowercased(),
            terminalProofDigest: terminalProof.terminalProofDigest.lowercased(),
            terminalStatus: "completed",
            terminalChangedPathsDigest: terminalProof.changedPathsDigest.lowercased(),
            terminalWorkspaceObservationDigest: terminalWorkspaceObservationDigest,
            sourceStatus: sourceStatus,
        )
        pendingNoChangeClosureFacts[Self.noChangeClosureRetryKey(jobId: jobId, terminalProofDigest: terminalProof.terminalProofDigest)] = facts
        guard activeAuthority == authority,
              activeCredential?.tokens.accessToken == credential.tokens.accessToken,
              activeLifecycleConfiguration?.workspaceId == ownerBinding.workspaceId else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        let closed = try await cloud.closeNoChangeWriterLease(accessToken: credential.tokens.accessToken, facts: facts)
        guard activeAuthority == authority,
              activeCredential?.tokens.accessToken == credential.tokens.accessToken,
              activeLifecycleConfiguration?.workspaceId == ownerBinding.workspaceId,
              closed.repositoryBindingId == ownerBinding.goalRepoBindingId,
              closed.resolutionStatus == .fenced,
              closed.writerAuthority == .released,
              closed.reason == .noChangeClosed,
              closed.noChangeClosure?.requestId == facts.requestId,
              closed.noChangeClosure?.terminalProofDigest == terminalProof.terminalProofDigest,
              closed.noChangeClosure?.observationDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        return closed
    }

    static func noChangeClosureRetryKey(jobId: String?, terminalProofDigest: String) -> String {
        "\(jobId ?? "missing-job"):\(terminalProofDigest.lowercased())"
    }

    /// Releases only after Cloud has a current exact custody revision proving
    /// integration. Cloud revalidates that revision and terminal identity
    /// before advancing the WriterLease fencing counters.
    func releaseWriterLeaseAfterVerifiedTerminal(
        for ownerBinding: DesktopCompanionOwnerBinding,
        admission: DesktopExecutionAdmissionBinding,
        localObservation: EngineeringRepositoryObservation,
        terminalProof: DesktopExecutionOwnerProtocolV2.TerminalProof,
        integrationReceipt: CloudVerifiedGoalGitCustodyIntegrationReceiptV1,
        integrationObservationReceipt: GoalGitCustodyObservationCloudReadback,
        integrationPreparedRequest: GoalGitCustodyIntegrationPreparedRequest,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
        now: Date = Date(),
    ) async throws -> DesktopWriterLeaseCustodyReadback {
        guard terminalContext.isValid,
              integrationReceipt.matches(
                  receipt: integrationObservationReceipt,
                  request: integrationPreparedRequest,
                  terminalContext: terminalContext,
              ),
              terminalContext.organizationId == ownerBinding.organizationId,
              terminalContext.workspaceId == ownerBinding.workspaceId,
              terminalContext.sessionId == ownerBinding.sessionId,
              terminalContext.deviceId == ownerBinding.deviceId,
              terminalContext.goalId == ownerBinding.goalId,
              terminalContext.repositoryBindingId == ownerBinding.goalRepoBindingId,
              terminalContext.engineeringExecutionJobId == admission.engineeringExecutionJobId,
              terminalContext.executionRunId == admission.writerLease.executionRunId,
              terminalContext.writerLeaseId == admission.writerLease.leaseId,
              terminalContext.writerEpoch == admission.writerLease.epoch,
              terminalContext.writerFencingToken == admission.writerLease.fencingToken,
              terminalProof.status == "completed",
              terminalProof.terminalProofDigest.caseInsensitiveCompare(terminalContext.terminalProofDigest) == .orderedSame,
              terminalProof.canonicalHead.caseInsensitiveCompare(terminalContext.canonicalHead) == .orderedSame,
              terminalProof.changedPathsDigest.caseInsensitiveCompare(terminalContext.changedPathsDigest) == .orderedSame,
              terminalProof.candidateContentDigest?.caseInsensitiveCompare(terminalContext.candidateContentDigest ?? "") == .orderedSame else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        guard admission.matches(ownerBinding: ownerBinding),
              let jobId = admission.engineeringExecutionJobId,
              UUID(uuidString: jobId) != nil,
              UUID(uuidString: admission.writerLease.executionRunId) != nil,
              let candidateContentDigest = terminalProof.candidateContentDigest,
              candidateContentDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              terminalProof.canonicalHead.caseInsensitiveCompare(admission.writerLease.expectedHead) == .orderedSame,
              let authority = activeAuthority,
              authority.organizationId == ownerBinding.organizationId,
              authority.workspaceId == ownerBinding.workspaceId,
              authority.sessionId == ownerBinding.sessionId,
              authority.deviceId == ownerBinding.deviceId,
              authority.authorityRevision == ownerBinding.authorityRevision,
              let credential = activeCredential,
              credential.isReusable(),
              let configuration = activeLifecycleConfiguration,
              configuration.workspaceId == ownerBinding.workspaceId,
              let cloud = activeCloud as? any DesktopWriterLeaseAuthorityCloudAPI else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }

        let custody = try await fetchWriterLeaseCustodyReadback(
            for: ownerBinding,
            localObservation: localObservation,
            now: now,
        )
        guard custody.resolutionStatus == .active,
              custody.writerAuthority == .active,
              let lease = custody.lease,
              lease.leaseId == admission.writerLease.leaseId,
              lease.ownerId == admission.writerLease.ownerId,
              lease.executionRunId == admission.writerLease.executionRunId,
              lease.repositoryBindingId == admission.writerLease.repositoryBindingId,
              lease.scopeDigest == admission.writerLease.scopeDigest,
              lease.expectedHead.caseInsensitiveCompare(admission.writerLease.expectedHead) == .orderedSame,
              lease.allowedRelativePaths == admission.writerLease.allowedRelativePaths,
              lease.epoch == admission.writerLease.epoch,
              lease.fencingToken == admission.writerLease.fencingToken,
              lease.expiresAtDate > now,
              activeAuthority == authority,
              activeCredential?.tokens.accessToken == credential.tokens.accessToken else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }

        let released = try await cloud.releaseWriterLease(
            accessToken: credential.tokens.accessToken,
            workspaceId: ownerBinding.workspaceId,
            goalId: ownerBinding.goalId,
            jobId: jobId,
            executionRunId: admission.writerLease.executionRunId,
            repositoryBindingId: ownerBinding.goalRepoBindingId,
            leaseId: lease.leaseId,
            expectedEpoch: lease.epoch,
            expectedFencingToken: lease.fencingToken,
            expectedLeaseDigest: terminalProof.expectedLeaseDigest,
            terminalProofDigest: terminalProof.terminalProofDigest,
            candidateContentDigest: candidateContentDigest.lowercased(),
            canonicalHead: terminalProof.canonicalHead,
            changedPathsDigest: terminalProof.changedPathsDigest,
            executionStatus: terminalProof.status,
            testSummary: terminalProof.testSummary,
            buildSummary: terminalProof.buildSummary,
            integrationCustodyRevision: integrationReceipt.revision,
        )
        guard activeAuthority == authority,
              activeCredential?.tokens.accessToken == credential.tokens.accessToken,
              activeLifecycleConfiguration?.workspaceId == ownerBinding.workspaceId,
              released.authorityScope == "CUSTODY_LEDGER_ONLY",
              released.repositoryBindingId == ownerBinding.goalRepoBindingId,
              released.resolutionStatus == .fenced,
              released.writerAuthority == .released,
              released.lease?.leaseId == lease.leaseId,
              released.lease?.epoch == lease.epoch,
              released.lease?.fencingToken == lease.fencingToken,
              (released.currentEpoch ?? 0) > lease.epoch,
              (released.currentFencingToken ?? 0) > lease.fencingToken else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        return released
    }

    /// Performs only the owner/admin PM acceptance readback for a retained,
    /// already completed Job. This is a trigger/readback boundary: it never
    /// signs or submits custody facts and does not treat EngineeringWorkStatus
    /// as execution authority.
    func fetchEngineeringExecutionPmAcceptance(
        for terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) async throws -> EngineeringExecutionPmAcceptanceReadback? {
        guard terminalContext.isValid,
              terminalContext.terminalStatus == "COMPLETED",
              terminalContext.canonicalHead.caseInsensitiveCompare(terminalContext.expectedHead) == .orderedSame,
              let authority = activeAuthority,
              authority.organizationId == terminalContext.organizationId,
              authority.workspaceId == terminalContext.workspaceId,
              authority.sessionId == terminalContext.sessionId,
              authority.membershipId == terminalContext.membershipId,
              authority.deviceId == terminalContext.deviceId,
              authority.repositoryId == terminalContext.repositoryId,
              authority.goalId == terminalContext.goalId,
              authority.goalVersionId == terminalContext.goalVersionId,
              authority.goalRepoBindingId == terminalContext.repositoryBindingId,
              authority.authorityRevision == terminalContext.authorityRevision,
              authority.deviceStatus == "ACTIVE",
              let credential = activeCredential,
              credential.isReusable(),
              let configuration = activeLifecycleConfiguration,
              configuration.workspaceId == terminalContext.workspaceId,
              let cloud = activeCloud as? any DesktopEngineeringExecutionJobCloudAPI else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }

        let readback = try await cloud.fetchEngineeringExecutionPmAcceptance(
            accessToken: credential.tokens.accessToken,
            workspaceId: terminalContext.workspaceId,
            jobId: terminalContext.engineeringExecutionJobId,
            executionRunId: terminalContext.executionRunId,
        )
        guard activeAuthority == authority,
              activeCredential?.tokens.accessToken == credential.tokens.accessToken,
              activeLifecycleConfiguration?.workspaceId == terminalContext.workspaceId else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        guard let readback else { return nil }
        let digestPattern = "^[a-f0-9]{64}$"
        let candidateDigests = [readback.reviewedCandidate.diffSha256,
                                readback.reviewedCandidate.changedPathsDigest,
                                readback.terminalProofDigest,
                                readback.decisionDigest]
        let candidateIdentityMatchesTerminal: Bool
        switch (readback.reviewedCandidate.escrowDigest, readback.reviewedCandidate.candidateContentDigest) {
        case (.some, .none):
            // Legacy V1 is readable but cannot authorize V2 escrow composition.
            candidateIdentityMatchesTerminal = true
        case (.none, let .some(candidateDigest)):
            candidateIdentityMatchesTerminal = terminalContext.candidateContentDigest?.caseInsensitiveCompare(candidateDigest) == .orderedSame
        default:
            candidateIdentityMatchesTerminal = false
        }
        let fractionalTimestamp = ISO8601DateFormatter()
        fractionalTimestamp.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let decidedAtIsValid = fractionalTimestamp.date(from: readback.decidedAt) != nil
            || ISO8601DateFormatter().date(from: readback.decidedAt) != nil
        guard UUID(uuidString: readback.id) != nil,
              UUID(uuidString: readback.auditEventId) != nil,
              ["ACCEPTED", "ACCEPTED_WITH_DECLARED_LIMITS", "NOT_ACCEPTED"].contains(readback.decision),
              candidateIdentityMatchesTerminal,
              candidateDigests.allSatisfy({ $0.lowercased().range(of: digestPattern, options: .regularExpression) != nil }),
              readback.reviewedCandidate.custodyRevision > 0,
              decidedAtIsValid,
              readback.organizationId == terminalContext.organizationId,
              readback.workspaceId == terminalContext.workspaceId,
              readback.goalId == terminalContext.goalId,
              readback.jobId == terminalContext.engineeringExecutionJobId,
              readback.goalVersionId == terminalContext.goalVersionId,
              readback.repositoryBindingId == terminalContext.repositoryBindingId,
              readback.repositoryId == terminalContext.repositoryId,
              readback.deviceId == terminalContext.deviceId,
              readback.executionRunId == terminalContext.executionRunId,
              readback.terminalProofDigest.lowercased() == terminalContext.terminalProofDigest.lowercased(),
              readback.reviewedCandidate.baselineCommit.caseInsensitiveCompare(terminalContext.expectedHead) == .orderedSame,
              readback.reviewedCandidate.changedPathsDigest.lowercased() == terminalContext.changedPathsDigest.lowercased() else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        return readback
    }

    /// Rebuilds the accepted escrow metadata only after re-reading the exact
    /// PM authority and matching it to the retained terminal context and the
    /// locally persisted E1 byte projection. The request contains file hashes
    /// and lengths only; candidate bytes remain in the private local sink.
    func composeAcceptedCandidateEscrowAuthority(
        for terminalContext: DesktopVerifiedTerminalExecutionContext,
        localCandidate: AcceptedCandidateEscrowLocalCandidateV1,
    ) async throws -> AcceptedCandidateEscrowAuthorityReadback {
        guard terminalContext.isValid,
              terminalContext.terminalStatus == "COMPLETED",
              terminalContext.canonicalHead.caseInsensitiveCompare(terminalContext.expectedHead) == .orderedSame,
              localCandidate.candidateContentDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              localCandidate.acceptedDiffSha256.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              localCandidate.changedPathsDigest.caseInsensitiveCompare(terminalContext.changedPathsDigest) == .orderedSame,
              localCandidate.candidateContentDigest.caseInsensitiveCompare(terminalContext.candidateContentDigest ?? "") == .orderedSame,
              !localCandidate.changedPaths.isEmpty,
              localCandidate.changedPaths.count == localCandidate.files.count,
              let authority = activeAuthority,
              authority.organizationId == terminalContext.organizationId,
              authority.workspaceId == terminalContext.workspaceId,
              authority.sessionId == terminalContext.sessionId,
              authority.membershipId == terminalContext.membershipId,
              authority.deviceId == terminalContext.deviceId,
              authority.repositoryId == terminalContext.repositoryId,
              authority.goalId == terminalContext.goalId,
              authority.goalVersionId == terminalContext.goalVersionId,
              authority.goalRepoBindingId == terminalContext.repositoryBindingId,
              authority.authorityRevision == terminalContext.authorityRevision,
              authority.deviceStatus == "ACTIVE",
              let credential = activeCredential,
              credential.isReusable(),
              let configuration = activeLifecycleConfiguration,
              configuration.workspaceId == terminalContext.workspaceId,
              let cloud = activeCloud as? any DesktopEngineeringExecutionJobCloudAPI else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }

        guard let acceptance = try await fetchEngineeringExecutionPmAcceptance(for: terminalContext),
              ["ACCEPTED", "ACCEPTED_WITH_DECLARED_LIMITS"].contains(acceptance.decision),
              acceptance.reviewedCandidate.escrowDigest == nil,
              let reviewedCandidateDigest = acceptance.reviewedCandidate.candidateContentDigest,
              reviewedCandidateDigest.caseInsensitiveCompare(localCandidate.candidateContentDigest) == .orderedSame,
              acceptance.reviewedCandidate.diffSha256.caseInsensitiveCompare(localCandidate.acceptedDiffSha256) == .orderedSame,
              acceptance.reviewedCandidate.changedPathsDigest.caseInsensitiveCompare(localCandidate.changedPathsDigest) == .orderedSame,
              acceptance.reviewedCandidate.baselineCommit.caseInsensitiveCompare(terminalContext.expectedHead) == .orderedSame else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        guard activeAuthority == authority,
              activeCredential?.tokens.accessToken == credential.tokens.accessToken,
              activeLifecycleConfiguration?.workspaceId == terminalContext.workspaceId else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }

        let idempotencyKey = "accepted-escrow-v1:\(terminalContext.engineeringExecutionJobId.lowercased()):\(terminalContext.executionRunId.lowercased())"
        let composed = try await cloud.composeAcceptedCandidateEscrowAuthority(
            accessToken: credential.tokens.accessToken,
            workspaceId: terminalContext.workspaceId,
            jobId: terminalContext.engineeringExecutionJobId,
            executionRunId: terminalContext.executionRunId,
            terminalProofDigest: terminalContext.terminalProofDigest,
            changedPaths: localCandidate.changedPaths,
            files: localCandidate.files,
            idempotencyKey: idempotencyKey,
        )
        guard activeAuthority == authority,
              activeCredential?.tokens.accessToken == credential.tokens.accessToken,
              activeLifecycleConfiguration?.workspaceId == terminalContext.workspaceId,
              Self.acceptedEscrowAuthority(
                  composed,
                  matches: terminalContext,
                  acceptance: acceptance,
                  localCandidate: localCandidate,
              ) else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }

        guard let persisted = try await cloud.fetchAcceptedCandidateEscrowAuthority(
            accessToken: credential.tokens.accessToken,
            workspaceId: terminalContext.workspaceId,
            jobId: terminalContext.engineeringExecutionJobId,
            executionRunId: terminalContext.executionRunId,
        ),
              activeAuthority == authority,
              activeCredential?.tokens.accessToken == credential.tokens.accessToken,
              activeLifecycleConfiguration?.workspaceId == terminalContext.workspaceId,
              persisted == composed,
              Self.acceptedEscrowAuthority(
                  persisted,
                  matches: terminalContext,
                  acceptance: acceptance,
                  localCandidate: localCandidate,
              ) else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        return persisted
    }

    /// Reads the separate 0032 external-durability authority for the exact
    /// terminal Job/Run. The returned wrapper exists only after authenticated
    /// Cloud transport and exact accepted-authority / WriterLease binding; this
    /// method does not sign or submit custody facts.
    func fetchExternalDurableEscrowAdmission(
        for terminalContext: DesktopVerifiedTerminalExecutionContext,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
    ) async throws -> CloudVerifiedExternalDurableEscrowAdmissionV1? {
        guard terminalContext.isValid,
              terminalContext.terminalStatus == "COMPLETED",
              let authority = activeAuthority,
              authority.organizationId == terminalContext.organizationId,
              authority.workspaceId == terminalContext.workspaceId,
              authority.sessionId == terminalContext.sessionId,
              authority.membershipId == terminalContext.membershipId,
              authority.deviceId == terminalContext.deviceId,
              authority.repositoryId == terminalContext.repositoryId,
              authority.goalId == terminalContext.goalId,
              authority.goalVersionId == terminalContext.goalVersionId,
              authority.goalRepoBindingId == terminalContext.repositoryBindingId,
              authority.authorityRevision == terminalContext.authorityRevision,
              authority.deviceStatus == "ACTIVE",
              acceptedAuthority.organizationId == terminalContext.organizationId,
              acceptedAuthority.workspaceId == terminalContext.workspaceId,
              acceptedAuthority.goalId == terminalContext.goalId,
              acceptedAuthority.goalVersionId == terminalContext.goalVersionId,
              acceptedAuthority.repositoryBindingId == terminalContext.repositoryBindingId,
              acceptedAuthority.repositoryId == terminalContext.repositoryId,
              acceptedAuthority.deviceId == terminalContext.deviceId,
              acceptedAuthority.jobId == terminalContext.engineeringExecutionJobId,
              acceptedAuthority.executionRunId == terminalContext.executionRunId,
              acceptedAuthority.durableEscrowProven == false,
              acceptedAuthority.manifest.durableEscrowProven == false,
              let credential = activeCredential,
              credential.isReusable(),
              let configuration = activeLifecycleConfiguration,
              configuration.workspaceId == terminalContext.workspaceId,
              let cloud = activeCloud as? any DesktopEngineeringExecutionJobCloudAPI else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }

        let readback = try await cloud.fetchExternalDurableEscrowAdmission(
            accessToken: credential.tokens.accessToken,
            workspaceId: terminalContext.workspaceId,
            jobId: terminalContext.engineeringExecutionJobId,
            executionRunId: terminalContext.executionRunId,
            acceptedAuthority: acceptedAuthority,
            terminalContext: terminalContext,
        )
        guard activeAuthority == authority,
              activeCredential?.tokens.accessToken == credential.tokens.accessToken,
              activeLifecycleConfiguration?.workspaceId == terminalContext.workspaceId else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        guard let readback else { return nil }
        guard readback.matches(acceptedAuthority: acceptedAuthority, terminalContext: terminalContext) else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        return readback
    }

    /// Fetches the current Cloud lease for exactly the retained terminal run.
    /// The custody ledger readback grants no execution or Git authority.
    func fetchGoalGitCustodyV2ActiveLease(
        for context: DesktopVerifiedTerminalExecutionContext,
    ) async throws -> DesktopWriterLeaseCustodyReadback {
        guard context.isValid, context.hasV2CompanionEvidence, context.v2ObservationBlocker() == nil,
              let authority = activeAuthority, Self.custodyAuthority(authority, matches: context),
              let credential = activeCredential, credential.isReusable(),
              activeLifecycleConfiguration?.workspaceId == context.workspaceId,
              let cloud = activeCloud as? any DesktopWriterLeaseAuthorityCloudAPI else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        let leaseReadback = try await cloud.fetchWriterLeaseAuthority(
            accessToken: credential.tokens.accessToken, workspaceId: context.workspaceId,
            repositoryBindingId: context.repositoryBindingId,
        )
        guard activeAuthority == authority, activeCredential?.tokens.accessToken == credential.tokens.accessToken,
              activeLifecycleConfiguration?.workspaceId == context.workspaceId,
              context.v2ObservationBlocker() == nil,
              leaseReadback.authorityScope == "CUSTODY_LEDGER_ONLY",
              leaseReadback.repositoryBindingId == context.repositoryBindingId,
              leaseReadback.resolutionStatus == .active, leaseReadback.writerAuthority == .active,
              let lease = leaseReadback.lease, lease.leaseId == context.writerLeaseId,
              lease.ownerId == context.deviceId, lease.executionRunId == context.executionRunId,
              lease.repositoryBindingId == context.repositoryBindingId,
              lease.epoch == context.writerEpoch, lease.fencingToken == context.writerFencingToken,
              lease.expectedHead == context.expectedHead, lease.expiresAtDate > Date(),
              leaseReadback.currentEpoch == lease.epoch, leaseReadback.currentFencingToken == lease.fencingToken else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        return leaseReadback
    }

    func prepareGoalGitCustodyObservationV2(
        v1: GoalGitCustodyObservationV1Facts,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        externalDurableAdmission: CloudVerifiedExternalDurableEscrowAdmissionV1,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) async throws -> (GoalGitCustodyObservationV2Facts, PreparedGoalGitCustodyObservationV2Request) {
        guard let authority = activeAuthority, Self.custodyAuthority(authority, matches: terminalContext),
              Self.custodyAcceptedAuthority(acceptedAuthority, matches: terminalContext),
              externalDurableAdmission.matches(acceptedAuthority: acceptedAuthority, terminalContext: terminalContext),
              externalDurableAdmission.authorizes(facts: v1, acceptedAuthority: acceptedAuthority, terminalContext: terminalContext),
              let cloud = activeCloud as? any DesktopGoalGitCustodyV2CloudAPI else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        let lease = try await fetchGoalGitCustodyV2ActiveLease(for: terminalContext)
        let facts = try GoalGitCustodyObservationV2FactsProducer.produce(
            v1: v1, terminalContext: terminalContext, activeLease: lease, acceptedAuthority: acceptedAuthority,
        )
        let prepared = try await cloud.prepareGoalGitCustodyObservationV2(
            facts: facts, acceptedAuthority: acceptedAuthority, activeLease: lease,
            externalDurableAdmission: externalDurableAdmission, terminalContext: terminalContext,
        )
        guard activeAuthority == authority, prepared.matches(facts) else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        let finalLease = try await fetchGoalGitCustodyV2ActiveLease(for: terminalContext)
        let finalFacts = try GoalGitCustodyObservationV2FactsProducer.produce(
            v1: v1, terminalContext: terminalContext, activeLease: finalLease, acceptedAuthority: acceptedAuthority,
        )
        guard activeAuthority == authority, finalFacts == facts else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        return (facts, prepared)
    }

    func submitGoalGitCustodyObservationV2(
        _ prepared: PreparedGoalGitCustodyObservationV2Request,
        facts: GoalGitCustodyObservationV2Facts,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        externalDurableAdmission: CloudVerifiedExternalDurableEscrowAdmissionV1,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) async throws -> GoalGitCustodyObservationCloudReadback {
        guard let authority = activeAuthority, Self.custodyAuthority(authority, matches: terminalContext),
              Self.custodyAcceptedAuthority(acceptedAuthority, matches: terminalContext),
              externalDurableAdmission.matches(acceptedAuthority: acceptedAuthority, terminalContext: terminalContext),
              externalDurableAdmission.authorizes(facts: facts.v1, acceptedAuthority: acceptedAuthority, terminalContext: terminalContext),
              prepared.matches(facts), let cloud = activeCloud as? any DesktopGoalGitCustodyV2CloudAPI else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        let lease = try await fetchGoalGitCustodyV2ActiveLease(for: terminalContext)
        let checked = try GoalGitCustodyObservationV2FactsProducer.produce(
            v1: facts.v1, terminalContext: terminalContext, activeLease: lease, acceptedAuthority: acceptedAuthority,
        )
        guard checked == facts, activeAuthority == authority else { throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable }
        let receipt = try await cloud.submitGoalGitCustodyObservationV2(prepared, facts: facts)
        guard activeAuthority == authority, prepared.matches(facts) else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        return receipt
    }

    /// Revalidates the exact V2 request against Cloud's current custody
    /// revision before issuing the existing local commit permit projection.
    func fetchGoalGitCustodyV2CommitAdmission(
        receipt: GoalGitCustodyObservationCloudReadback,
        prepared: PreparedGoalGitCustodyObservationV2Request,
        facts: GoalGitCustodyObservationV2Facts,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        externalDurableAdmission: CloudVerifiedExternalDurableEscrowAdmissionV1,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) async throws -> GoalGitCustodyCommitActionAdmissionV1 {
        guard let authority = activeAuthority, Self.custodyAuthority(authority, matches: terminalContext),
              Self.custodyAcceptedAuthority(acceptedAuthority, matches: terminalContext),
              externalDurableAdmission.matches(acceptedAuthority: acceptedAuthority, terminalContext: terminalContext),
              externalDurableAdmission.authorizes(facts: facts.v1, acceptedAuthority: acceptedAuthority, terminalContext: terminalContext),
              prepared.matches(facts), let credential = activeCredential, credential.isReusable(),
              activeLifecycleConfiguration?.workspaceId == terminalContext.workspaceId,
              let cloud = activeCloud as? any DesktopGoalGitCustodyV2CloudAPI else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        let lease = try await fetchGoalGitCustodyV2ActiveLease(for: terminalContext)
        let checked = try GoalGitCustodyObservationV2FactsProducer.produce(
            v1: facts.v1, terminalContext: terminalContext, activeLease: lease, acceptedAuthority: acceptedAuthority,
        )
        guard checked == facts, activeAuthority == authority else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        let permit = try await cloud.fetchGoalGitCustodyV2CommitAdmission(
            accessToken: credential.tokens.accessToken, receipt: receipt, prepared: prepared,
            facts: facts, context: terminalContext,
        )
        let finalLease = try await fetchGoalGitCustodyV2ActiveLease(for: terminalContext)
        let finalFacts = try GoalGitCustodyObservationV2FactsProducer.produce(
            v1: facts.v1, terminalContext: terminalContext, activeLease: finalLease, acceptedAuthority: acceptedAuthority,
        )
        guard activeAuthority == authority, activeCredential?.tokens.accessToken == credential.tokens.accessToken,
              activeLifecycleConfiguration?.workspaceId == terminalContext.workspaceId,
              finalFacts == facts, permit.isFresh() else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        return permit
    }

    func prepareGoalGitCustodyPostPushObservationV2(
        original: GoalGitCustodyObservationV2Facts,
        observed: GoalGitCustodyObservationV1Facts,
        readback: GoalGitCustodyPostCommitReadbackV1,
        anchors: DesktopMCPReadObservationAnchorsV2,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        externalDurableAdmission: CloudVerifiedExternalDurableEscrowAdmissionV1,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) async throws -> (GoalGitCustodyObservationV2Facts, PreparedGoalGitCustodyObservationV2Request) {
        guard let authority = activeAuthority, Self.custodyAuthority(authority, matches: terminalContext),
              Self.custodyAcceptedAuthority(acceptedAuthority, matches: terminalContext),
              externalDurableAdmission.authorizes(facts: observed, acceptedAuthority: acceptedAuthority, terminalContext: terminalContext),
              let cloud = activeCloud as? any DesktopGoalGitCustodyV2CloudAPI else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        let lease = try await fetchGoalGitCustodyV2ActiveLease(for: terminalContext)
        let uniqueObservation = GoalGitCustodyObservationV2FactsProducer.reidentify(observed)
        let facts = try GoalGitCustodyObservationV2FactsProducer.producePostPush(
            original: original, observed: uniqueObservation, readback: readback, anchors: anchors,
            activeLease: lease, acceptedAuthority: acceptedAuthority, terminalContext: terminalContext,
        )
        let prepared = try await cloud.prepareGoalGitCustodyPostPushObservationV2(
            facts: facts, original: original, readback: readback, anchors: anchors, activeLease: lease,
            acceptedAuthority: acceptedAuthority, externalDurableAdmission: externalDurableAdmission,
            terminalContext: terminalContext,
        )
        let finalLease = try await fetchGoalGitCustodyV2ActiveLease(for: terminalContext)
        let checked = try GoalGitCustodyObservationV2FactsProducer.producePostPush(
            original: original, observed: facts.v1, readback: readback, anchors: anchors,
            activeLease: finalLease, acceptedAuthority: acceptedAuthority, terminalContext: terminalContext,
        )
        guard activeAuthority == authority, checked == facts, prepared.matches(facts) else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        return (facts, prepared)
    }

    func submitGoalGitCustodyPostPushObservationV2(
        _ prepared: PreparedGoalGitCustodyObservationV2Request,
        facts: GoalGitCustodyObservationV2Facts,
        original: GoalGitCustodyObservationV2Facts,
        observed: GoalGitCustodyObservationV1Facts,
        readback: GoalGitCustodyPostCommitReadbackV1,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        externalDurableAdmission: CloudVerifiedExternalDurableEscrowAdmissionV1,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) async throws -> GoalGitCustodyObservationCloudReadback {
        guard let authority = activeAuthority, Self.custodyAuthority(authority, matches: terminalContext),
              Self.custodyAcceptedAuthority(acceptedAuthority, matches: terminalContext),
              externalDurableAdmission.authorizes(facts: facts.v1, acceptedAuthority: acceptedAuthority, terminalContext: terminalContext),
              facts.v1.observation == observed.observation, facts.v1.requestId != observed.requestId,
              prepared.matches(facts), let cloud = activeCloud as? any DesktopGoalGitCustodyV2CloudAPI else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        let lease = try await fetchGoalGitCustodyV2ActiveLease(for: terminalContext)
        let checked = try GoalGitCustodyObservationV2FactsProducer.producePostPush(
            original: original, observed: facts.v1, readback: readback, anchors: facts.readObservationAnchors,
            activeLease: lease, acceptedAuthority: acceptedAuthority, terminalContext: terminalContext,
        )
        guard checked == facts, activeAuthority == authority else { throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable }
        let receipt = try await cloud.submitGoalGitCustodyObservationV2(prepared, facts: facts)
        guard activeAuthority == authority, prepared.matches(facts),
              receipt.state == "INTEGRATION_PROVEN" || receipt.state == "PUSH_OBSERVED" else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        return receipt
    }

    func fetchGoalGitCustodyV2IntegrationReceipt(
        receipt: GoalGitCustodyObservationCloudReadback,
        prepared: PreparedGoalGitCustodyObservationV2Request,
        facts: GoalGitCustodyObservationV2Facts,
        original: GoalGitCustodyObservationV2Facts,
        observed: GoalGitCustodyObservationV1Facts,
        readback: GoalGitCustodyPostCommitReadbackV1,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        externalDurableAdmission: CloudVerifiedExternalDurableEscrowAdmissionV1,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) async throws -> CloudVerifiedGoalGitCustodyIntegrationReceiptV1 {
        guard receipt.state == "INTEGRATION_PROVEN",
              let authority = activeAuthority, Self.custodyAuthority(authority, matches: terminalContext),
              Self.custodyAcceptedAuthority(acceptedAuthority, matches: terminalContext),
              externalDurableAdmission.authorizes(facts: facts.v1, acceptedAuthority: acceptedAuthority, terminalContext: terminalContext),
              facts.v1.observation == observed.observation, prepared.matches(facts),
              let credential = activeCredential, credential.isReusable(),
              activeLifecycleConfiguration?.workspaceId == terminalContext.workspaceId,
              let cloud = activeCloud as? any DesktopGoalGitCustodyV2CloudAPI else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        let lease = try await fetchGoalGitCustodyV2ActiveLease(for: terminalContext)
        let checked = try GoalGitCustodyObservationV2FactsProducer.producePostPush(
            original: original, observed: facts.v1, readback: readback, anchors: facts.readObservationAnchors,
            activeLease: lease, acceptedAuthority: acceptedAuthority, terminalContext: terminalContext,
        )
        guard checked == facts, activeAuthority == authority else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        let result = try await cloud.fetchGoalGitCustodyV2IntegrationReceipt(
            accessToken: credential.tokens.accessToken, receipt: receipt, prepared: prepared, facts: facts, context: terminalContext,
        )
        let finalLease = try await fetchGoalGitCustodyV2ActiveLease(for: terminalContext)
        let finalFacts = try GoalGitCustodyObservationV2FactsProducer.producePostPush(
            original: original, observed: facts.v1, readback: readback, anchors: facts.readObservationAnchors,
            activeLease: finalLease, acceptedAuthority: acceptedAuthority, terminalContext: terminalContext,
        )
        guard activeAuthority == authority, activeCredential?.tokens.accessToken == credential.tokens.accessToken,
              activeLifecycleConfiguration?.workspaceId == terminalContext.workspaceId, finalFacts == facts,
              result.matches(receipt: receipt, request: .v2(prepared, facts), terminalContext: terminalContext) else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        return result
    }

    /// Device-signs custody only after the authenticated 0032 admission and
    /// all retained Job/Run authority facts still match this active Desktop.
    /// The caller must persist the returned exact request before submitting it.
    func prepareGoalGitCustodyObservation(
        facts: GoalGitCustodyObservationV1Facts,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        externalDurableAdmission: CloudVerifiedExternalDurableEscrowAdmissionV1,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) async throws -> PreparedGoalGitCustodyObservationRequest {
        guard terminalContext.isValid,
              let authority = activeAuthority,
              Self.custodyAuthority(authority, matches: terminalContext),
              Self.custodyAcceptedAuthority(acceptedAuthority, matches: terminalContext),
              externalDurableAdmission.matches(
                acceptedAuthority: acceptedAuthority,
                terminalContext: terminalContext,
              ),
              externalDurableAdmission.authorizes(
                facts: facts,
                acceptedAuthority: acceptedAuthority,
                terminalContext: terminalContext,
              ),
              let cloud = activeCloud as? any DesktopEngineeringExecutionJobCloudAPI else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }

        let prepared = try await cloud.prepareGoalGitCustodyObservation(
            facts: facts,
            acceptedAuthority: acceptedAuthority,
            externalDurableAdmission: externalDurableAdmission,
            terminalContext: terminalContext,
        )
        guard activeAuthority == authority,
              Self.custodyAuthority(authority, matches: terminalContext),
              prepared.matches(
                facts: facts,
                acceptedAuthority: acceptedAuthority,
                externalDurableAdmission: externalDurableAdmission,
                terminalContext: terminalContext,
              ) else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        return prepared
    }

    /// Submits only a previously prepared exact device-signed request. This
    /// wrapper re-joins the current Desktop authority before the network call
    /// and after its response; an authority change keeps the request pending so
    /// the same requestId/nonce/signature/body can be retried idempotently.
    func submitGoalGitCustodyObservation(
        _ preparedRequest: PreparedGoalGitCustodyObservationRequest,
        facts: GoalGitCustodyObservationV1Facts,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        externalDurableAdmission: CloudVerifiedExternalDurableEscrowAdmissionV1,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) async throws -> GoalGitCustodyObservationCloudReadback {
        guard terminalContext.isValid,
              let authority = activeAuthority,
              Self.custodyAuthority(authority, matches: terminalContext),
              Self.custodyAcceptedAuthority(acceptedAuthority, matches: terminalContext),
              preparedRequest.matches(
                facts: facts,
                acceptedAuthority: acceptedAuthority,
                externalDurableAdmission: externalDurableAdmission,
                terminalContext: terminalContext,
              ),
              let cloud = activeCloud as? any DesktopEngineeringExecutionJobCloudAPI else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }

        let receipt = try await cloud.submitGoalGitCustodyObservation(preparedRequest)
        guard activeAuthority == authority,
              Self.custodyAuthority(authority, matches: terminalContext),
              receipt.revision > 0,
              UUID(uuidString: receipt.custodyId) != nil,
              UUID(uuidString: receipt.revisionId) != nil,
              receipt.decisionDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        return receipt
    }

    /// Prepares the post-push signed observation from fresh local Git evidence.
    /// The caller must persist `preparedRequest` before submitting it.
    func preparePostPushGoalGitCustodyObservation(
        pushResult: GoalGitCustodyPushResultV1,
        currentFacts: GoalGitCustodyObservationV1Facts,
        priorReceipt: GoalGitCustodyObservationCloudReadback,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        externalDurableAdmission: CloudVerifiedExternalDurableEscrowAdmissionV1,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
        registeredRepository: RepoRoot,
        candidateWorktree: URL,
        scratchRoot: URL = FileManager.default.temporaryDirectory,
        remoteCommandRunner: any GoalGitCustodyRemoteGitCommandRunningV1 = GoalGitCustodyRemoteGitProcessRunnerV1(),
        now: Date = Date(),
    ) async throws -> (facts: GoalGitCustodyObservationV1Facts, preparedRequest: PreparedGoalGitCustodyObservationRequest) {
        guard terminalContext.isValid,
              priorReceipt.state == "COMMITTED",
              let authority = activeAuthority,
              Self.custodyAuthority(authority, matches: terminalContext) else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }

        let remoteObservation = try GoalGitCustodyRemoteObservationProducerV1.observe(
            registeredRepository: registeredRepository,
            candidateCommit: pushResult.pushedCommit,
            baselineCommit: currentFacts.baselineCommit,
            candidateWorktree: candidateWorktree,
            scratchRoot: scratchRoot,
            commandRunner: remoteCommandRunner,
        )
        let facts = try GoalGitCustodyPostPushObservationV1.compose(
            pushResult: pushResult,
            remoteObservation: remoteObservation,
            currentFacts: currentFacts,
            now: now,
        )
        let prepared = try await prepareGoalGitCustodyObservation(
            facts: facts,
            acceptedAuthority: acceptedAuthority,
            externalDurableAdmission: externalDurableAdmission,
            terminalContext: terminalContext,
        )
        guard activeAuthority == authority,
              prepared.matches(
                  facts: facts,
                  acceptedAuthority: acceptedAuthority,
                  externalDurableAdmission: externalDurableAdmission,
                  terminalContext: terminalContext,
              ) else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        return (facts, prepared)
    }

    /// Submits only the exact signed bytes that Desktop has already persisted.
    /// Cloud receipt state is accepted only if it advances the same COMMITTED
    /// custody identity into PUSH_OBSERVED or INTEGRATION_PROVEN.
    func submitPostPushGoalGitCustodyObservation(
        facts: GoalGitCustodyObservationV1Facts,
        preparedRequest: PreparedGoalGitCustodyObservationRequest,
        priorReceipt: GoalGitCustodyObservationCloudReadback,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        externalDurableAdmission: CloudVerifiedExternalDurableEscrowAdmissionV1,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) async throws -> GoalGitCustodyObservationCloudReadback {
        guard terminalContext.isValid,
              priorReceipt.state == "COMMITTED",
              preparedRequest.matches(
                  facts: facts,
                  acceptedAuthority: acceptedAuthority,
                  externalDurableAdmission: externalDurableAdmission,
                  terminalContext: terminalContext,
              ),
              let authority = activeAuthority,
              Self.custodyAuthority(authority, matches: terminalContext) else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        let receipt = try await submitGoalGitCustodyObservation(
            preparedRequest,
            facts: facts,
            acceptedAuthority: acceptedAuthority,
            externalDurableAdmission: externalDurableAdmission,
            terminalContext: terminalContext,
        )
        guard activeAuthority == authority,
              GoalGitCustodyPostPushObservationV1.isPostPushReceipt(receipt, priorReceipt: priorReceipt) else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        return receipt
    }

    /// Obtains a fresh authenticated Cloud decision for a persisted custody
    /// receipt. A process-memory admission is returned only if this exact
    /// Desktop authority, candidate, lease and signed request remain current
    /// across the readback. This method does not invoke Git.
    func fetchGoalGitCustodyCurrentReadback(
        receipt: GoalGitCustodyObservationCloudReadback,
        preparedRequest: PreparedGoalGitCustodyObservationRequest,
        facts: GoalGitCustodyObservationV1Facts,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        externalDurableAdmission: CloudVerifiedExternalDurableEscrowAdmissionV1,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) async throws -> CloudVerifiedGoalGitCustodyCurrentReadbackV1 {
        guard terminalContext.isValid,
              receipt.state == "COMMIT_ELIGIBLE",
              let authority = activeAuthority,
              Self.custodyAuthority(authority, matches: terminalContext),
              Self.custodyAcceptedAuthority(acceptedAuthority, matches: terminalContext),
              externalDurableAdmission.matches(
                acceptedAuthority: acceptedAuthority,
                terminalContext: terminalContext,
              ),
              externalDurableAdmission.authorizes(
                facts: facts,
                acceptedAuthority: acceptedAuthority,
                terminalContext: terminalContext,
              ),
              preparedRequest.matches(
                facts: facts,
                acceptedAuthority: acceptedAuthority,
                externalDurableAdmission: externalDurableAdmission,
                terminalContext: terminalContext,
              ),
              let credential = activeCredential,
              credential.isReusable(),
              let configuration = activeLifecycleConfiguration,
              configuration.workspaceId == terminalContext.workspaceId,
              let cloud = activeCloud as? any DesktopEngineeringExecutionJobCloudAPI else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }

        let readback = try await cloud.fetchGoalGitCustodyCurrentReadback(
            accessToken: credential.tokens.accessToken,
            workspaceId: terminalContext.workspaceId,
            goalId: terminalContext.goalId,
            receipt: receipt,
            preparedRequest: preparedRequest,
            terminalContext: terminalContext,
        )
        guard activeAuthority == authority,
              activeCredential?.tokens.accessToken == credential.tokens.accessToken,
              activeLifecycleConfiguration?.workspaceId == terminalContext.workspaceId,
              Self.custodyAuthority(authority, matches: terminalContext),
              preparedRequest.matches(
                facts: facts,
                acceptedAuthority: acceptedAuthority,
                externalDurableAdmission: externalDurableAdmission,
                terminalContext: terminalContext,
              ),
              readback.state == "COMMIT_ELIGIBLE",
              readback.custodyId == receipt.custodyId,
              readback.revisionId == receipt.revisionId,
              readback.revision == receipt.revision,
              readback.decisionDigest == receipt.decisionDigest else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        return readback
    }

    /// Requires an exact latest Cloud INTEGRATION_PROVEN readback for the
    /// retained signed request before a WriterLease release can be attempted.
    /// Neither Companion input nor Desktop-local state can mint this proof.
    func fetchGoalGitCustodyIntegrationReceipt(
        receipt: GoalGitCustodyObservationCloudReadback,
        preparedRequest: PreparedGoalGitCustodyObservationRequest,
        facts: GoalGitCustodyObservationV1Facts,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        externalDurableAdmission: CloudVerifiedExternalDurableEscrowAdmissionV1,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) async throws -> CloudVerifiedGoalGitCustodyIntegrationReceiptV1 {
        guard terminalContext.isValid,
              receipt.state == "INTEGRATION_PROVEN",
              facts.organizationId == terminalContext.organizationId,
              facts.workspaceId == terminalContext.workspaceId,
              facts.sessionId == terminalContext.sessionId,
              facts.deviceId == terminalContext.deviceId,
              facts.repositoryId == terminalContext.repositoryId,
              facts.goalId == terminalContext.goalId,
              facts.goalVersionId == terminalContext.goalVersionId,
              facts.repositoryBindingId == terminalContext.repositoryBindingId,
              facts.engineeringExecutionJobId == terminalContext.engineeringExecutionJobId,
              facts.executionRunId == terminalContext.executionRunId,
              facts.writerLeaseId == terminalContext.writerLeaseId,
              facts.terminalProofDigest.caseInsensitiveCompare(terminalContext.terminalProofDigest) == .orderedSame,
              facts.baselineCommit.caseInsensitiveCompare(terminalContext.expectedHead) == .orderedSame,
              facts.observation.currentCandidateBytesDigest.caseInsensitiveCompare(terminalContext.candidateContentDigest ?? "") == .orderedSame,
              facts.observation.remoteContainment == "PROVEN",
              facts.observation.integrationContainment == "PROVEN",
              let authority = activeAuthority,
              Self.custodyAuthority(authority, matches: terminalContext),
              Self.custodyAcceptedAuthority(acceptedAuthority, matches: terminalContext),
              externalDurableAdmission.matches(acceptedAuthority: acceptedAuthority, terminalContext: terminalContext),
              externalDurableAdmission.authorizes(facts: facts, acceptedAuthority: acceptedAuthority, terminalContext: terminalContext),
              preparedRequest.matches(
                  facts: facts,
                  acceptedAuthority: acceptedAuthority,
                  externalDurableAdmission: externalDurableAdmission,
                  terminalContext: terminalContext,
              ),
              let credential = activeCredential,
              credential.isReusable(),
              let configuration = activeLifecycleConfiguration,
              configuration.workspaceId == terminalContext.workspaceId,
              let cloud = activeCloud as? any DesktopEngineeringExecutionJobCloudAPI else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }

        let verified = try await cloud.fetchGoalGitCustodyIntegrationReceipt(
            accessToken: credential.tokens.accessToken,
            workspaceId: terminalContext.workspaceId,
            goalId: terminalContext.goalId,
            receipt: receipt,
            preparedRequest: preparedRequest,
            terminalContext: terminalContext,
        )
        guard activeAuthority == authority,
              activeCredential?.tokens.accessToken == credential.tokens.accessToken,
              activeLifecycleConfiguration?.workspaceId == terminalContext.workspaceId,
              Self.custodyAuthority(authority, matches: terminalContext),
              preparedRequest.matches(
                  facts: facts,
                  acceptedAuthority: acceptedAuthority,
                  externalDurableAdmission: externalDurableAdmission,
                  terminalContext: terminalContext,
              ),
              verified.matches(
                  receipt: receipt,
                  preparedRequest: preparedRequest,
                  terminalContext: terminalContext,
              ) else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        return verified
    }

    /// Revalidates a short-lived Cloud-issued push grant against the exact
    /// active Desktop identity, signed COMMITTED request, PM candidate, and
    /// external-durability admission. The returned value is process-memory
    /// only; this method does not perform a push.
    func fetchGoalGitCustodyPushAuthority(
        receipt: GoalGitCustodyObservationCloudReadback,
        preparedRequest: PreparedGoalGitCustodyObservationRequest,
        facts: GoalGitCustodyObservationV1Facts,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        externalDurableAdmission: CloudVerifiedExternalDurableEscrowAdmissionV1,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) async throws -> CloudVerifiedGoalGitCustodyPushAuthorityV1 {
        guard terminalContext.isValid,
              receipt.state == "COMMITTED",
              let authority = activeAuthority,
              Self.custodyAuthority(authority, matches: terminalContext),
              Self.custodyAcceptedAuthority(acceptedAuthority, matches: terminalContext),
              externalDurableAdmission.matches(acceptedAuthority: acceptedAuthority, terminalContext: terminalContext),
              externalDurableAdmission.authorizes(
                facts: facts,
                acceptedAuthority: acceptedAuthority,
                terminalContext: terminalContext,
              ),
              preparedRequest.matches(
                facts: facts,
                acceptedAuthority: acceptedAuthority,
                externalDurableAdmission: externalDurableAdmission,
                terminalContext: terminalContext,
              ),
              let credential = activeCredential,
              credential.isReusable(),
              let configuration = activeLifecycleConfiguration,
              configuration.workspaceId == terminalContext.workspaceId,
              let cloud = activeCloud as? any DesktopEngineeringExecutionJobCloudAPI else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }

        let grant = try await cloud.fetchGoalGitCustodyPushAuthority(
            accessToken: credential.tokens.accessToken,
            workspaceId: terminalContext.workspaceId,
            goalId: terminalContext.goalId,
            receipt: receipt,
            preparedRequest: preparedRequest,
            facts: facts,
            acceptedAuthority: acceptedAuthority,
            terminalContext: terminalContext,
        )
        guard activeAuthority == authority,
              activeCredential?.tokens.accessToken == credential.tokens.accessToken,
              activeLifecycleConfiguration?.workspaceId == terminalContext.workspaceId,
              Self.custodyAuthority(authority, matches: terminalContext),
              Self.custodyAcceptedAuthority(acceptedAuthority, matches: terminalContext),
              externalDurableAdmission.matches(acceptedAuthority: acceptedAuthority, terminalContext: terminalContext),
              preparedRequest.matches(
                facts: facts,
                acceptedAuthority: acceptedAuthority,
                externalDurableAdmission: externalDurableAdmission,
                terminalContext: terminalContext,
              ),
              grant.matches(
                receipt: receipt,
                preparedRequest: preparedRequest,
                facts: facts,
                acceptedAuthority: acceptedAuthority,
                terminalContext: terminalContext,
              ) else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        return grant
    }

    private static func custodyAuthority(
        _ authority: DesktopIdentityAuthority,
        matches context: DesktopVerifiedTerminalExecutionContext,
    ) -> Bool {
        authority.organizationId == context.organizationId
            && authority.workspaceId == context.workspaceId
            && authority.sessionId == context.sessionId
            && authority.membershipId == context.membershipId
            && authority.deviceId == context.deviceId
            && authority.repositoryId == context.repositoryId
            && authority.goalId == context.goalId
            && authority.goalVersionId == context.goalVersionId
            && authority.goalRepoBindingId == context.repositoryBindingId
            && authority.authorityRevision == context.authorityRevision
            && authority.deviceStatus == "ACTIVE"
    }

    private static func custodyAcceptedAuthority(
        _ accepted: AcceptedCandidateEscrowAuthorityReadback,
        matches context: DesktopVerifiedTerminalExecutionContext,
    ) -> Bool {
        accepted.organizationId == context.organizationId
            && accepted.workspaceId == context.workspaceId
            && accepted.goalId == context.goalId
            && accepted.goalVersionId == context.goalVersionId
            && accepted.repositoryBindingId == context.repositoryBindingId
            && accepted.repositoryId == context.repositoryId
            && accepted.deviceId == context.deviceId
            && accepted.jobId == context.engineeringExecutionJobId
            && accepted.executionRunId == context.executionRunId
            && accepted.terminalProofDigest.caseInsensitiveCompare(context.terminalProofDigest) == .orderedSame
            && accepted.candidateContentDigest.caseInsensitiveCompare(context.candidateContentDigest ?? "") == .orderedSame
            && accepted.durableEscrowProven == false
            && accepted.manifest.durableEscrowProven == false
    }

    private static func acceptedEscrowAuthority(
        _ readback: AcceptedCandidateEscrowAuthorityReadback,
        matches context: DesktopVerifiedTerminalExecutionContext,
        acceptance: EngineeringExecutionPmAcceptanceReadback,
        localCandidate: AcceptedCandidateEscrowLocalCandidateV1,
    ) -> Bool {
        readback.organizationId == context.organizationId
            && readback.workspaceId == context.workspaceId
            && readback.goalId == context.goalId
            && readback.goalVersionId == context.goalVersionId
            && readback.repositoryBindingId == context.repositoryBindingId
            && readback.repositoryId == context.repositoryId
            && readback.deviceId == context.deviceId
            && readback.jobId == context.engineeringExecutionJobId
            && readback.executionRunId == context.executionRunId
            && readback.pmAcceptanceId == acceptance.id
            && readback.terminalProofDigest.caseInsensitiveCompare(context.terminalProofDigest) == .orderedSame
            && readback.candidateContentDigest.caseInsensitiveCompare(context.candidateContentDigest ?? "") == .orderedSame
            && readback.custodyRevision == acceptance.reviewedCandidate.custodyRevision
            && readback.baselineCommit.caseInsensitiveCompare(acceptance.reviewedCandidate.baselineCommit) == .orderedSame
            && readback.acceptedDiffSha256.caseInsensitiveCompare(acceptance.reviewedCandidate.diffSha256) == .orderedSame
            && readback.changedPathsDigest.caseInsensitiveCompare(acceptance.reviewedCandidate.changedPathsDigest) == .orderedSame
            && readback.pmAcceptanceDigest.caseInsensitiveCompare(acceptance.decisionDigest) == .orderedSame
            && readback.manifest.candidateContentDigest.caseInsensitiveCompare(readback.candidateContentDigest) == .orderedSame
            && readback.manifest.changedPaths == localCandidate.changedPaths
            && readback.manifest.files == localCandidate.files
            && readback.acceptedEscrowDigest.caseInsensitiveCompare(readback.manifest.escrowDigest) == .orderedSame
            && !readback.durableEscrowProven
            && !readback.manifest.durableEscrowProven
    }

    /// Builds V2 input only from a validated active Goal chain, its exact
    /// repository binding, and the freshly materialized local filesystem
    /// identity.  Any missing or mismatched component returns nil so the
    /// Cloud client keeps the legacy V1 repository-only proof path.
    private func engineeringWorkStatusV2Context(
        authority: DesktopIdentityAuthority,
        localObservation: EngineeringRepositoryObservation?,
        previousReadback: EngineeringWorkStatusCloudReadback?,
    ) -> EngineeringWorkStatusV2Context? {
        guard let localObservation,
              let filesystemDevice = localObservation.root.filesystemDeviceId,
              let filesystemInode = localObservation.root.filesystemInode else {
            return nil
        }
        if let previousReadback {
            guard previousReadback.identity.organizationId == authority.organizationId,
                  previousReadback.identity.workspaceId == authority.workspaceId,
                  previousReadback.identity.sessionId == authority.sessionId,
                  previousReadback.identity.deviceId == authority.deviceId,
                  previousReadback.goal.intentId == activeLifecycleConfiguration?.projectRef,
                  authority.activeGoalRef == nil || previousReadback.goal.goalRef == authority.activeGoalRef else {
                return nil
            }
            // A prior readback may fill missing Goal-chain identifiers only
            // while the active session authority revision is unchanged.  If
            // the revision advanced, discard the cache and stay V1 until a
            // fresh Cloud response supplies the new authoritative IDs.
            let authorityHasCompleteGoalContext = authority.repositoryId != nil &&
                authority.goalId != nil &&
                authority.goalVersionId != nil &&
                authority.goalRepoBindingId != nil
            if !authorityHasCompleteGoalContext {
                guard previousReadback.identity.authorityRevision == authority.authorityRevision else {
                    return nil
                }
            }
        }
        let repositoryId = authority.repositoryId ?? previousReadback?.repository.repositoryId
        let goalId = authority.goalId ?? previousReadback?.goal.goalId
        let goalVersionId = authority.goalVersionId ?? previousReadback?.goal.goalVersionId
        let goalRepoBindingId = authority.goalRepoBindingId ?? previousReadback?.repository.repositoryBindingId
        guard let repositoryId, let goalId, let goalVersionId, let goalRepoBindingId,
              let observedPathDigest = Self.repositoryPathDigest(path: localObservation.root.path) else {
            return nil
        }
        if let authoritativeRepositoryId = authority.repositoryId,
           let previousRepositoryId = previousReadback?.repository.repositoryId,
           authoritativeRepositoryId != previousRepositoryId {
            return nil
        }
        let matchingBindings = authority.repositoryBindings.filter {
            $0.repositoryId == repositoryId &&
            $0.root.alias == localObservation.root.alias &&
            Self.repositoryPathDigest(path: $0.root.path) == observedPathDigest &&
            $0.canonicalRepoPathHash == observedPathDigest &&
            $0.root.filesystemDeviceId == localObservation.root.filesystemDeviceId &&
            $0.root.filesystemInode == localObservation.root.filesystemInode
        }
        guard matchingBindings.count == 1, let binding = matchingBindings.first else {
            return nil
        }
        guard let worktreeIdentity = EngineeringWorkStatusV2Context.WorktreeIdentityProjection(
            pathDigest: binding.canonicalRepoPathHash,
            device: filesystemDevice,
            inode: filesystemInode,
            locationRevision: binding.locationRevision,
        ) else {
            return nil
        }
        return EngineeringWorkStatusV2Context(
            repositoryId: repositoryId,
            goalId: goalId,
            goalVersionId: goalVersionId,
            goalRepoBindingId: goalRepoBindingId,
            worktreeIdentity: worktreeIdentity,
        )
    }

    /// Explicitly reads the bounded fresh-session Workspace/Repo/Intent candidates.
    /// This method is intentionally not called by `start`, login, heartbeat,
    /// or `onAuthorityChanged`; the caller must present a user-facing action.
    /// It never creates an Intent, rebinds a session, or grants execution.
    func fetchFreshSessionWorkContext(
        configuration: DesktopConfiguration,
        workspaceId: String? = nil,
        repositoryId: String? = nil,
        projectRef: String? = nil,
    ) async throws -> FreshSessionWorkContextDiscoveryCloudReadback {
        let bootstrapConfiguration = try DesktopBootstrapConfiguration(configuration: configuration)
        let requestedConfiguration = try? DesktopIdentityLifecycleConfiguration(configuration: configuration)
        let context: FreshSessionDiscoveryContext
        if let requestedConfiguration {
            context = try await freshSessionDiscoveryContext(configuration: requestedConfiguration)
        } else {
            // A pre-authority caller may use this explicit read-only action
            // only after the lifecycle has already materialized a Cloud-owned
            // credential. It must never turn bootstrap inputs into authority.
            guard let cloud = activeCloud as? any DesktopFreshSessionWorkContextDiscoveryCloudAPI,
                  let credential = activeCredential,
                  credential.isReusable(),
                  let activeConfiguration = activeLifecycleConfiguration,
                  activeConfiguration.cloudBaseURL == bootstrapConfiguration.cloudBaseURL,
                  activeConfiguration.organizationSlug == bootstrapConfiguration.organizationSlug else {
                throw DesktopIdentityLifecycleError.preAuthorityCredentialUnavailable
            }
            context = FreshSessionDiscoveryContext(cloud: cloud, credential: credential)
        }
        let cloud = context.cloud
        let readback = try await cloud.fetchFreshSessionWorkContext(
            accessToken: context.credential.tokens.accessToken,
            workspaceId: workspaceId,
            repositoryId: repositoryId,
            projectRef: projectRef,
        )
        guard readback.executionAuthorized == false,
              (readback.selectedWorkspaceId == nil || readback.workspaceCandidates.contains(where: { $0.workspaceId == readback.selectedWorkspaceId })) else {
            throw DesktopIdentityLifecycleError.responseBindingMismatch
        }
        if let requestedConfiguration {
            guard readback.workspaceCandidates.allSatisfy({ $0.organizationId.lowercased() == requestedConfiguration.organizationId }),
                  readback.repositoryCandidates.allSatisfy({ $0.organizationId.lowercased() == requestedConfiguration.organizationId }) else {
                throw DesktopIdentityLifecycleError.responseBindingMismatch
            }
        }
        return readback
    }

    private struct FreshSessionDiscoveryContext {
        let cloud: any DesktopFreshSessionWorkContextDiscoveryCloudAPI
        let credential: StoredOAuthCredential
    }

    private func freshSessionDiscoveryContext(
        configuration: DesktopIdentityLifecycleConfiguration,
    ) async throws -> FreshSessionDiscoveryContext {
        if let cloud = activeCloud as? any DesktopFreshSessionWorkContextDiscoveryCloudAPI,
           let credential = activeCredential,
           credential.isReusable(),
           let activeConfiguration = activeLifecycleConfiguration,
           activeConfiguration.organizationId == configuration.organizationId,
           activeConfiguration.workspaceId == configuration.workspaceId,
           activeConfiguration.membershipId == configuration.membershipId,
           activeConfiguration.cloudBaseURL == configuration.cloudBaseURL {
            return FreshSessionDiscoveryContext(cloud: cloud, credential: credential)
        }

        let cloud = cloudFactory(configuration.cloudBaseURL, identity)
        guard let discoveryCloud = cloud as? any DesktopFreshSessionWorkContextDiscoveryCloudAPI else {
            throw DesktopIdentityLifecycleError.freshSessionDiscoveryUnavailable
        }

        let provider: OAuthProviderMetadata
        do {
            provider = try await cloud.discoverPlanLoopHumanAuth()
        } catch {
            throw DesktopIdentityLifecycleError.humanAuthDiscoveryFailed
        }
        guard provider.pkceMethod == "S256", !provider.canonicalAudience.isEmpty else {
            throw DesktopIdentityLifecycleError.providerContractInvalid
        }

        guard let credential = await readBoundCredential(),
              credentialMatches(credential, provider: provider, organizationId: configuration.organizationId),
              credential.isReusable() else {
            throw DesktopIdentityLifecycleError.preAuthorityCredentialUnavailable
        }
        return FreshSessionDiscoveryContext(cloud: discoveryCloud, credential: credential)
    }

    func start(
        configuration: DesktopConfiguration,
        repositoryOperation: DesktopRepositoryAuthorityOperation = .establishExistingAuthority,
    ) {
        start(configuration: configuration, repositoryOperation: repositoryOperation, resuming: nil)
    }

    func refreshFirstWork(configuration: DesktopConfiguration) {
        guard let firstWorkSession, !isRegisteringFirstWorkDevice, !isApprovingPendingEnrollment else { return }
        start(configuration: configuration, repositoryOperation: .establishExistingAuthority, resuming: firstWorkSession)
    }

    func attachInitialRepository(configuration: DesktopConfiguration) {
        guard canAttachInitialRepository, let firstWorkSession else { return }
        start(configuration: configuration, repositoryOperation: .attachInitialRepository, resuming: firstWorkSession)
    }

    private func start(
        configuration: DesktopConfiguration,
        repositoryOperation: DesktopRepositoryAuthorityOperation,
        resuming: FirstWorkSession?,
    ) {
        startInvocationCount += 1
        trace("start.enter", detail: "invocation=\(startInvocationCount)")
        stop()
        do {
            let bootstrapConfiguration = try DesktopBootstrapConfiguration(configuration: configuration)
            if let resuming, resuming.cloudBaseURL != bootstrapConfiguration.cloudBaseURL {
                throw DesktopIdentityLifecycleError.responseBindingMismatch
            }
            trace("configuration.validated", detail: "host=\(bootstrapConfiguration.cloudBaseURL.host ?? "-")")
            snapshot = DesktopIdentityLifecycleSnapshot(state: .authenticating, message: "正在向 Cloud 取得 OAuth provider metadata…")
            lifecycleTask = Task { @MainActor [weak self] in
                guard let self else { return }
                self.trace("lifecycleTask.enter")
                do {
                    try await self.run(
                        bootstrapConfiguration: bootstrapConfiguration,
                        repositoryOperation: repositoryOperation,
                        resuming: resuming,
                    )
                } catch is CancellationError {
                    self.trace("lifecycleTask.cancelled")
                    return
                } catch {
                    guard !Task.isCancelled else { return }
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
        pendingExecutionAdmission = nil
        confirmedFirstWork = nil
        pendingProviderGenesis = nil
        activeAuthority = nil
        activeCloud = nil
        activeCredential = nil
        clearFirstWorkSession()
        activeLifecycleConfiguration = nil
        onManagedTransportBootstrapReady?(nil)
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
            try tokenStore.deleteBound()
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

    /// An absent intent is permitted only for the persisted, Cloud-approved
    /// handoff of this same session. It cannot authorize a new Genesis.
    func completeConfirmedFirstWork(
        intent: GenesisAdmissionIntent? = nil,
        repositoryRoot: RepoRoot,
        prepareGoal: (String, String) async throws -> PreparedDesktopCodexGoal,
        observeGoal: (PreparedDesktopCodexGoal) async throws -> DesktopCodexGoalReadback,
    ) async throws -> ProviderGoalAdoptionResponse {
        guard !isCompletingFirstWork,
              let authority = activeAuthority,
              let goalRef = authority.projectRef,
              let payload = intent?.goalContractPayload ?? pendingProviderGenesis?.goalContractPayload,
              payload.engineeringIntentRef == goalRef,
              intent.map({ $0.goalRef == goalRef }) ?? true,
              let adoptionCloud = activeCloud as? any DesktopProviderGoalAdoptionCloudAPI else {
            throw DesktopIdentityLifecycleError.providerGoalAdoptionUnavailable
        }
        guard activeCredential?.isReusable() == true else {
            throw DesktopIdentityLifecycleError.genesisLoginExpired
        }
        let claim: GenesisAdmissionRepositoryClaim
        let digest: String
        if let pendingProviderGenesis {
            claim = GenesisAdmissionRepositoryClaim(
                repositoryAlias: repositoryRoot.alias, canonicalRemoteIdentity: pendingProviderGenesis.canonicalRemoteIdentity,
                branch: pendingProviderGenesis.branch, inheritedHead: pendingProviderGenesis.inheritedHead,
                inheritedStatusDigest: pendingProviderGenesis.inheritedStatusDigest,
            )
            let binding = try validatedGenesisRepositoryBinding(claim: claim, repositoryRoot: repositoryRoot, authority: authority)
            guard payload == pendingProviderGenesis.goalContractPayload, binding.repositoryId == pendingProviderGenesis.receipt.repositoryId,
                  intent.map({ $0.repositoryClaim == claim }) ?? true else {
                throw DesktopIdentityLifecycleError.responseBindingMismatch
            }
            if let attempt = confirmedFirstWork, attempt.genesisReceipt == pendingProviderGenesis.receipt {
                digest = attempt.intentDigest
            } else {
                digest = pendingProviderGenesis.receipt.resultDigest
            }
        } else if let intent {
            claim = intent.repositoryClaim
            digest = try GenesisAdmissionIntentCanonicalizer.digest(for: intent)
        } else {
            throw DesktopIdentityLifecycleError.providerGoalAdoptionUnavailable
        }
        if let attempt = confirmedFirstWork {
            guard attempt.intentDigest == digest, attempt.sessionId == authority.sessionId else {
                throw DesktopIdentityLifecycleError.responseBindingMismatch
            }
        } else {
            if pendingProviderGenesis == nil,
               !(intent.flatMap({ Self.parseISO8601($0.expiresAt) }).map({ $0 > Date() }) ?? false) {
                throw GenesisAdmissionCarrierError.expired
            }
            confirmedFirstWork = ConfirmedFirstWork(intentDigest: digest, sessionId: authority.sessionId)
        }
        isCompletingFirstWork = true
        defer { isCompletingFirstWork = false }

        let genesis: GenesisAdmissionResponse
        if let receipt = confirmedFirstWork?.genesisReceipt {
            genesis = receipt
        } else if let pendingProviderGenesis {
            genesis = pendingProviderGenesis.receipt
            confirmedFirstWork?.genesisReceipt = genesis
        } else if let intent {
            genesis = try await admitInitialGenesis(intent: intent, repositoryRoot: repositoryRoot)
            guard confirmedFirstWork?.intentDigest == digest else { throw CancellationError() }
            confirmedFirstWork?.genesisReceipt = genesis
            pendingProviderGenesis = PendingProviderGenesisReadback(
                receipt: genesis, goalContractPayload: payload, canonicalRemoteIdentity: claim.canonicalRemoteIdentity,
                branch: claim.branch, inheritedHead: claim.inheritedHead, inheritedStatusDigest: claim.inheritedStatusDigest,
            )
        } else {
            throw DesktopIdentityLifecycleError.providerGoalAdoptionUnavailable
        }

        guard let current = activeAuthority, current.sessionId == authority.sessionId, current.deviceStatus == "ACTIVE",
              current.activeGoalRef == goalRef, current.repositoryId == genesis.repositoryId,
              current.goalId == genesis.goalId, current.goalVersionId == genesis.goalVersionId,
              current.goalRepoBindingId == genesis.goalRepoBindingId, current.authorityRevision == genesis.authorityRevision,
              let contractDigest = genesis.goalContractDigest,
              contractDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
            throw DesktopIdentityLifecycleError.responseBindingMismatch
        }

        let input: InitialProviderGoalAdoptionInput
        if let retained = confirmedFirstWork?.adoptionInput {
            input = retained
        } else {
            let objective = payload.objective
            let prepared: PreparedDesktopCodexGoal
            if let retained = confirmedFirstWork?.preparedGoal {
                prepared = retained
            } else {
                prepared = try await prepareGoal(objective, genesis.goalId)
                guard activeAuthority == current, confirmedFirstWork?.intentDigest == digest,
                      prepared.matches(objective: objective) else { throw DesktopIdentityLifecycleError.responseBindingMismatch }
                confirmedFirstWork?.preparedGoal = prepared
            }
            let provider = try await observeGoal(prepared)
            guard activeAuthority == current, confirmedFirstWork?.intentDigest == digest, provider.matches(prepared),
                  let observedAt = Self.parseISO8601(provider.observedAt), let createdAt = Self.parseISO8601(genesis.createdAt),
                  observedAt > createdAt, repositoryRoot.normalizedRemoteIdentity == claim.canonicalRemoteIdentity,
                  repositoryRoot.defaultBranch == claim.branch, repositoryRoot.observedHead == claim.inheritedHead,
                  repositoryRoot.observedStatusDigest == claim.inheritedStatusDigest else {
                throw DesktopIdentityLifecycleError.responseBindingMismatch
            }
            let timestamp = ISO8601DateFormatter()
            timestamp.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            input = InitialProviderGoalAdoptionInput(
                organizationId: current.organizationId, workspaceId: current.workspaceId, goalId: genesis.goalId,
                goalVersionId: genesis.goalVersionId, goalVersion: genesis.goalVersion, goalRepoBindingId: genesis.goalRepoBindingId,
                goalContractDigest: contractDigest, providerGoalId: provider.providerGoalId, providerThreadId: provider.providerThreadId,
                sessionId: current.sessionId, deviceId: current.deviceId, membershipId: current.membershipId,
                repositoryId: genesis.repositoryId, expectedAuthorityRevision: current.authorityRevision,
                canonicalRemoteIdentity: claim.canonicalRemoteIdentity, branch: claim.branch,
                inheritedHead: claim.inheritedHead, inheritedStatusDigest: claim.inheritedStatusDigest,
                providerObjective: objective, providerObservedAt: provider.observedAt, providerEvidenceDigest: provider.providerEvidenceDigest,
                attestationRequestId: UUID().uuidString.lowercased(), attestationIssuedAt: timestamp.string(from: Date()),
                attestationNonce: UUID().uuidString.lowercased(), includeCapabilityPolicyV2: current.managedRuntime == nil ? nil : true,
            )
            confirmedFirstWork?.adoptionInput = input
        }

        guard activeAuthority == current else {
            throw DesktopIdentityLifecycleError.responseBindingMismatch
        }
        guard let credential = activeCredential, credential.isReusable() else {
            throw DesktopIdentityLifecycleError.genesisLoginExpired
        }
        let response = try await adoptionCloud.adoptInitialProviderGoal(accessToken: credential.tokens.accessToken, input: input)
        guard confirmedFirstWork?.intentDigest == digest, response.goalId == current.goalId,
              response.goalVersionId == current.goalVersionId, response.predecessorGoalRepoBindingId == current.goalRepoBindingId,
              response.sessionId == current.sessionId, response.providerGoalId == input.providerGoalId,
              response.providerThreadId == input.providerThreadId, response.authorityRevision == current.authorityRevision + 1,
              response.goalRepoBindingId != genesis.goalRepoBindingId,
              current.managedRuntime == nil || response.capabilityPolicyV2 != nil else {
            throw DesktopIdentityLifecycleError.responseBindingMismatch
        }
        _ = try reconcileActiveAuthority(
            current, repositoryId: current.repositoryId, activeGoalRef: response.providerGoalId,
            authorityRevision: response.authorityRevision, capabilityPolicyV2: response.capabilityPolicyV2,
            goalRepoBindingId: response.goalRepoBindingId,
        )
        confirmedFirstWork = nil
        pendingProviderGenesis = nil
        return response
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

    /// Lifecycle-owned Genesis entrypoint used by the Desktop confirmation
    /// gate. It deliberately accepts only a non-authoritative intent and a
    /// freshly materialized local RepoRoot. Authority, repository binding,
    /// location evidence, and the reusable OAuth credential are all resolved
    /// here from the active lifecycle state; none are supplied by the widget.
    func admitInitialGenesis(
        intent: GenesisAdmissionIntent,
        repositoryRoot: RepoRoot,
    ) async throws -> GenesisAdmissionResponse {
        guard let credential = activeCredential, credential.isReusable() else {
            throw DesktopIdentityLifecycleError.genesisLoginExpired
        }
        guard let initialAuthority = activeAuthority,
              initialAuthority.deviceStatus == "ACTIVE",
              initialAuthority.sessionStatus == "ACTIVE",
              (initialAuthority.activeGoalRef?.isEmpty ?? true),
              let cloud = activeCloud,
              credential.organizationId == initialAuthority.organizationId.lowercased(),
              let configuration = activeLifecycleConfiguration,
              configuration.organizationId == initialAuthority.organizationId,
              configuration.workspaceId == initialAuthority.workspaceId,
              configuration.membershipId == initialAuthority.membershipId,
              let genesisCloud = cloud as? any DesktopGenesisAdmissionCloudAPI,
              UUID(uuidString: intent.idempotencyKey) != nil,
              let remote = repositoryRoot.normalizedRemoteIdentity,
              let branch = repositoryRoot.defaultBranch,
              let head = repositoryRoot.observedHead,
              let statusDigest = repositoryRoot.observedStatusDigest else {
            throw DesktopIdentityLifecycleError.genesisAdmissionUnavailable
        }

        let binding = try validatedGenesisRepositoryBinding(claim: intent.repositoryClaim, repositoryRoot: repositoryRoot, authority: initialAuthority)

        let intentRef = intent.goalContractPayload.engineeringIntentRef
        if let intentRef, intentRef != configuration.projectRef || intentRef != intent.goalRef {
            throw DesktopIdentityLifecycleError.responseBindingMismatch
        }

        var authority = initialAuthority
        if let boundRepositoryId = authority.repositoryId {
            // A session bound to a different repository is never silently
            // rebound as a side effect of an intent.  Rebinding remains an
            // independently authorized operation.
            guard boundRepositoryId == binding.repositoryId else {
                throw DesktopIdentityLifecycleError.responseBindingMismatch
            }
        } else {
            guard let bindingCloud = cloud as? any DesktopRepositoryBindingCloudAPI else {
                throw DesktopIdentityLifecycleError.repositoryBindingUnavailable
            }
            let bindInput = RepositoryBindingBody(
                organizationId: authority.organizationId,
                workspaceId: authority.workspaceId,
                membershipId: authority.membershipId,
                deviceId: authority.deviceId,
                sessionId: authority.sessionId,
                repositoryId: binding.repositoryId,
                expectedLocationRevision: binding.locationRevision,
                expectedRegistryRevision: binding.registryRevision,
                expectedAuthorityRevision: authority.authorityRevision,
            )
            let bindResponse = try await bindingCloud.bindDeclaredRepository(
                accessToken: credential.tokens.accessToken,
                input: bindInput,
            )
            guard Self.validateRepositoryBindingResponse(
                bindResponse,
                input: bindInput,
                expectedAlias: binding.root.alias,
            ) else {
                throw DesktopIdentityLifecycleError.responseBindingMismatch
            }
            authority = try reconcileActiveAuthority(
                authority,
                repositoryId: bindResponse.repositoryId,
                activeGoalRef: authority.activeGoalRef,
                authorityRevision: bindResponse.authorityRevision,
            )
        }

        let retained = isCompletingFirstWork ? confirmedFirstWork?.genesisInput : nil
        if let retained {
            guard retained.sessionId == authority.sessionId, retained.repositoryId == binding.repositoryId,
                  retained.expectedAuthorityRevision == authority.authorityRevision,
                  retained.deviceRepositoryLocationId == binding.deviceRepositoryLocationId,
                  retained.deviceRepositoryLocationRevision == binding.locationRevision,
                  retained.deviceRepositoryPathDigest == binding.canonicalRepoPathHash,
                  retained.deviceRepositoryObservedAt == binding.deviceRepositoryObservedAt,
                  retained.operationId == intent.idempotencyKey else {
                throw DesktopIdentityLifecycleError.responseBindingMismatch
            }
        }
        let input = retained ?? InitialGenesisAdmissionInput(
            organizationId: authority.organizationId,
            workspaceId: authority.workspaceId,
            repositoryId: binding.repositoryId,
            sessionId: authority.sessionId,
            deviceId: authority.deviceId,
            membershipId: authority.membershipId,
            expectedAuthorityRevision: authority.authorityRevision,
            canonicalRemoteIdentity: remote,
            branch: branch,
            inheritedHead: head,
            inheritedStatusDigest: statusDigest,
            deviceRepositoryLocationId: binding.deviceRepositoryLocationId,
            deviceRepositoryLocationRevision: binding.locationRevision,
            deviceRepositoryPathDigest: binding.canonicalRepoPathHash,
            deviceRepositoryObservedAt: binding.deviceRepositoryObservedAt,
            goalRef: intent.goalRef,
            goalContractPayload: intent.goalContractPayload,
            goalContractSchemaVersion: intent.contractSchemaVersion,
            linkReadyIntent: intentRef == nil ? nil : true,
            operationId: intent.idempotencyKey,
        )
        if isCompletingFirstWork { confirmedFirstWork?.genesisInput = input }
        let response = try await genesisCloud.admitInitialGenesis(
            accessToken: credential.tokens.accessToken,
            input: input,
        )
        guard Self.validateGenesisResponse(response, input: input) else {
            throw DesktopIdentityLifecycleError.responseBindingMismatch
        }
        // Genesis creates the GoalRepoBinding and advances the same session
        // authority once more.  Reconcile only to the persisted revision
        // returned by Cloud; never infer the post-Genesis revision locally.
        _ = try reconcileActiveAuthority(
            authority,
            repositoryId: binding.repositoryId,
            activeGoalRef: intent.goalRef,
            authorityRevision: response.authorityRevision,
            capabilityPolicyV2: response.capabilityPolicyV2,
            goalId: response.goalId,
            goalVersionId: response.goalVersionId,
            goalRepoBindingId: response.goalRepoBindingId,
        )
        return response
    }

    private func validatedGenesisRepositoryBinding(
        claim: GenesisAdmissionRepositoryClaim,
        repositoryRoot: RepoRoot,
        authority: DesktopIdentityAuthority,
    ) throws -> ManagedMCPRepositoryBinding {
        let bindings = authority.repositoryBindings.filter { $0.root.alias == claim.repositoryAlias }
        guard bindings.count == 1, let binding = bindings.first,
              binding.root.alias == repositoryRoot.alias,
              binding.root.path == repositoryRoot.path,
              binding.root.normalizedRemoteIdentity == repositoryRoot.normalizedRemoteIdentity,
              binding.root.defaultBranch == repositoryRoot.defaultBranch,
              binding.canonicalRepoPathHash == Self.repositoryPathDigest(path: repositoryRoot.path),
              binding.root.filesystemDeviceId == repositoryRoot.filesystemDeviceId,
              binding.root.filesystemInode == repositoryRoot.filesystemInode,
              UUID(uuidString: binding.deviceRepositoryLocationId) != nil,
              binding.locationRevision > 0,
              !binding.deviceRepositoryObservedAt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              repositoryRoot.normalizedRemoteIdentity == claim.canonicalRemoteIdentity,
              repositoryRoot.defaultBranch == claim.branch,
              repositoryRoot.observedHead == claim.inheritedHead,
              repositoryRoot.observedStatusDigest == claim.inheritedStatusDigest else {
            throw DesktopIdentityLifecycleError.responseBindingMismatch
        }
        return binding
    }

    private static func validateRepositoryBindingResponse(
        _ response: DeviceRepositoryBindingResponse,
        input: RepositoryBindingBody,
        expectedAlias: String,
    ) -> Bool {
        guard response.authorityVersion == 1,
              response.authorityKind == DeviceRepositoryBindingResponse.declaredAuthorityKind,
              UUID(uuidString: response.bindingId) != nil,
              response.workspaceId == input.workspaceId,
              response.membershipId == input.membershipId,
              response.deviceId == input.deviceId,
              response.repositoryId == input.repositoryId,
              response.canonicalAlias == expectedAlias,
              response.locationRevision == input.expectedLocationRevision,
              response.registryRevision == input.expectedRegistryRevision,
              response.authorityRevision == input.expectedAuthorityRevision + 1,
              let issuedAt = parseISO8601(response.issuedAt),
              let expiresAt = parseISO8601(response.expiresAt),
              expiresAt > issuedAt else {
            return false
        }
        return true
    }

    private static func validateGenesisResponse(
        _ response: GenesisAdmissionResponse,
        input: InitialGenesisAdmissionInput,
    ) -> Bool {
        let identifiers = [
            response.genesisId, response.guardId, response.operationId, response.organizationId,
            response.workspaceId, response.actorUserId, response.goalId, response.goalVersionId,
            response.goalRepoBindingId,
        ]
        let digests = [response.requestDigest, response.resultDigest, response.auditDigest]
        return response.status == "ACTIVE" &&
            response.operationId == input.operationId &&
            response.organizationId == input.organizationId &&
            response.workspaceId == input.workspaceId &&
            response.repositoryId == input.repositoryId &&
            response.goalVersion == 1 &&
            response.authorityRevision == input.expectedAuthorityRevision + 1 &&
            (input.linkReadyIntent != true || response.goalContractDigest?.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil) &&
            identifiers.allSatisfy { UUID(uuidString: $0) != nil } &&
            digests.allSatisfy { $0.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil } &&
            parseISO8601(response.createdAt) != nil
    }

    private static func parseISO8601(_ value: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = fractional.date(from: value) { return date }
        return ISO8601DateFormatter().date(from: value)
    }

    private func reconcileActiveAuthority(
        _ authority: DesktopIdentityAuthority,
        repositoryId: String?,
        activeGoalRef: String?,
        authorityRevision: Int,
        capabilityPolicyV2: CapabilityPolicyV2Snapshot? = nil,
        goalId: String? = nil,
        goalVersionId: String? = nil,
        goalRepoBindingId: String? = nil,
    ) throws -> DesktopIdentityAuthority {
        guard authorityRevision > authority.authorityRevision,
              let current = activeAuthority,
              current.sessionId == authority.sessionId,
              current.authorityRevision == authority.authorityRevision else {
            throw DesktopIdentityLifecycleError.responseBindingMismatch
        }
        var managedRuntime = authority.managedRuntime
        if authority.managedRuntime != nil {
            guard let managedRuntimeStore,
                  let configuration = activeLifecycleConfiguration else {
                throw DesktopIdentityLifecycleError.responseBindingMismatch
            }
            managedRuntime = try managedRuntimeStore.materialize(
                configuration: configuration.configuration,
                deviceId: authority.deviceId,
                workspaceId: authority.workspaceId,
                repositoryId: repositoryId,
                activeGoalRef: activeGoalRef,
                authorityRevision: authorityRevision,
                repositoryBindings: authority.repositoryBindings,
                provider: nil,
                capabilityPolicyV2: capabilityPolicyV2 ?? authority.managedRuntime?.capabilityPolicyV2,
                now: Date(),
            )
        }
        let updated = DesktopIdentityAuthority(
            deviceId: authority.deviceId,
            sessionId: authority.sessionId,
            organizationId: authority.organizationId,
            workspaceId: authority.workspaceId,
            membershipId: authority.membershipId,
            projectRef: activeLifecycleConfiguration?.projectRef,
            deviceStatus: authority.deviceStatus,
            sessionStatus: authority.sessionStatus,
            repositoryId: repositoryId,
            activeGoalRef: activeGoalRef,
            goalId: goalId ?? authority.goalId,
            goalVersionId: goalVersionId ?? authority.goalVersionId,
            goalRepoBindingId: goalRepoBindingId ?? authority.goalRepoBindingId,
            authorityRevision: authorityRevision,
            endpointIdentity: authority.endpointIdentity,
            managedRuntime: managedRuntime,
            repositoryBindings: authority.repositoryBindings,
        )
        if activeAuthority?.deviceId != updated.deviceId
            || activeAuthority?.sessionId != updated.sessionId
            || activeAuthority?.organizationId != updated.organizationId
            || activeAuthority?.workspaceId != updated.workspaceId
            || activeAuthority?.repositoryId != updated.repositoryId
            || activeAuthority?.goalId != updated.goalId
            || activeAuthority?.goalVersionId != updated.goalVersionId
            || activeAuthority?.goalRepoBindingId != updated.goalRepoBindingId
            || activeAuthority?.authorityRevision != updated.authorityRevision {
            pendingExecutionAdmission = nil
        }
        activeAuthority = updated
        onAuthorityChanged?(updated)
        if let cloud = activeCloud, let configuration = activeLifecycleConfiguration {
            startHeartbeat(cloud: cloud, authority: updated, configuration: configuration)
        }
        return updated
    }

    private static func repositoryPathDigest(path: String) -> String? {
        guard let canonicalPath = BundleRuntimeLocator.canonicalFilesystemPath(path) else { return nil }
        return SHA256.hash(data: Data(canonicalPath.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    /// Binds the fresh source-status observation to the durable registered
    /// repository path. The terminal workspace can be an isolated worktree;
    /// its identity is separately carried by the terminal proof. Device/inode
    /// are point-in-time evidence and are not compared across remounts.
    static func noChangeWorktreeIdentityMatches(
        root: RepoRoot,
        admitted: ExecutionAdmissionObservationV1WorktreeIdentity,
        workspace: DesktopExecutionOwnerProtocolV2.WorkspaceIdentity,
    ) -> Bool {
        guard admitted.locationRevision > 0,
              admitted.pathDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              workspace.pathDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              workspace.device.range(of: "^[0-9]{1,32}$", options: .regularExpression) != nil,
              workspace.inode.range(of: "^[0-9]{1,32}$", options: .regularExpression) != nil,
              root.filesystemDeviceId?.range(of: "^[0-9]{1,32}$", options: .regularExpression) != nil,
              root.filesystemInode?.range(of: "^[0-9]{1,32}$", options: .regularExpression) != nil else {
            return false
        }
        guard let observedPathDigest = repositoryPathDigest(path: root.path) else { return false }
        return observedPathDigest.caseInsensitiveCompare(admitted.pathDigest) == .orderedSame
    }

    /// Completes a clean-install binding from the Cloud-owned, human-
    /// authenticated fresh-session projection. No local UUID, folder name,
    /// or projectRef is accepted as a substitute for this readback.
    private enum PostAuthWorkContext {
        case emptyWorkspace(FreshSessionWorkContextDiscoveryWorkspaceCandidate)
        case configured(DesktopIdentityLifecycleConfiguration)
    }

    private func resolvePostAuthWorkContext(
        bootstrapConfiguration: DesktopBootstrapConfiguration,
        cloud: any DesktopIdentityCloudAPI,
        accessToken: String,
        resuming: FirstWorkSession?,
    ) async throws -> PostAuthWorkContext {
        guard let discoveryCloud = cloud as? any DesktopFreshSessionWorkContextDiscoveryCloudAPI else {
            trace("freshSessionWorkContext.failed")
            throw DesktopIdentityLifecycleError.freshSessionDiscoveryUnavailable
        }

        let readback: FreshSessionWorkContextDiscoveryCloudReadback
        do {
            readback = try await discoveryCloud.fetchFreshSessionWorkContext(
                accessToken: accessToken,
                workspaceId: nil,
                repositoryId: nil,
                projectRef: nil,
            )
            trace("freshSessionWorkContext.readback.received")
        } catch {
            trace("freshSessionWorkContext.failed")
            throw DesktopIdentityLifecycleError.freshSessionDiscoveryUnavailable
        }

        guard readback.authority == "CLOUD_AUTHORITATIVE",
              readback.source == "CLOUD_CONTROL_PLANE",
              readback.executionAuthorized == false,
              (readback.identityResolution == "NEW_ONLY" || readback.identityResolution == "OLD_ONLY"),
              readback.workspaceResolution == "AUTO_BOUND_SINGLE_WORKSPACE",
              readback.workspaceCandidates.count == 1,
              let selectedWorkspaceId = readback.selectedWorkspaceId,
              let workspace = readback.workspaceCandidates.first,
              workspace.workspaceId == selectedWorkspaceId,
              workspace.status == "ACTIVE",
              !workspace.role.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              workspace.role.rangeOfCharacter(from: .controlCharacters) == nil,
              readback.workspaceScopeCompleteness == "COMPLETE",
              UUID(uuidString: workspace.organizationId) != nil,
              UUID(uuidString: workspace.workspaceId) != nil,
              let membershipId = workspace.membershipId,
              UUID(uuidString: membershipId) != nil,
              membershipId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false else {
            trace("freshSessionWorkContext.selection.failed")
            throw DesktopIdentityLifecycleError.freshSessionWorkContextSelectionRequired
        }

        let organizationId = workspace.organizationId.lowercased()
        let workspaceId = workspace.workspaceId.lowercased()
        let normalizedMembershipId = membershipId.lowercased()
        guard readback.repositoryCandidates.allSatisfy({
            $0.organizationId.lowercased() == organizationId && $0.workspaceId.lowercased() == workspaceId
        }) else {
            trace("freshSessionWorkContext.selection.failed")
            throw DesktopIdentityLifecycleError.responseBindingMismatch
        }
        if let resuming,
           resuming.credential.organizationId != organizationId
                || resuming.workspace.workspaceId.lowercased() != workspaceId
                || resuming.workspace.membershipId?.lowercased() != normalizedMembershipId {
            trace("freshSessionWorkContext.selection.failed", detail: "authenticated_workspace_changed")
            throw DesktopIdentityLifecycleError.responseBindingMismatch
        }

        if readback.intentResolution == "FIRST_USE_ZERO_INTENT",
           readback.candidates.isEmpty,
           readback.selectedIntentId == nil,
           readback.intentScopeCompleteness == "COMPLETE",
           readback.conflicts.isEmpty {
            trace("freshSessionWorkContext.intent.missing")
            return .emptyWorkspace(workspace)
        }
        guard readback.intentResolution == "AUTO_BOUND_SINGLE_INTENT",
              readback.candidates.count == 1,
              let selectedIntentId = readback.selectedIntentId,
              let intent = readback.candidates.first,
              intent.intentId == selectedIntentId,
              readback.intentScopeCompleteness == "COMPLETE",
              !selectedIntentId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            trace("freshSessionWorkContext.selection.failed")
            throw DesktopIdentityLifecycleError.freshSessionWorkContextSelectionRequired
        }

        // If repositories were already configured locally, a clean-install
        // bootstrap may continue only when the Cloud projection selected one
        // unambiguously. Empty roots remain a valid first-use state.
        if !bootstrapConfiguration.configuration.roots.isEmpty {
            guard readback.repositoryResolution == "AUTO_BOUND_SINGLE_REPOSITORY",
                  readback.repositoryCandidates.count == 1,
                  let selectedRepositoryId = readback.selectedRepositoryId,
                  readback.repositoryId == selectedRepositoryId else {
                trace("freshSessionWorkContext.selection.failed")
                throw DesktopIdentityLifecycleError.freshSessionWorkContextSelectionRequired
            }
        }

        var resolved = bootstrapConfiguration.configuration
        resolved.cloudBaseURL = bootstrapConfiguration.cloudBaseURL.absoluteString
        resolved.organizationSlug = bootstrapConfiguration.organizationSlug
        resolved.organizationId = organizationId
        resolved.workspaceId = workspaceId
        resolved.membershipId = normalizedMembershipId
        resolved.projectRef = selectedIntentId
        var configuration = try DesktopIdentityLifecycleConfiguration(configuration: resolved)
        if intent.state == "INTENT_READY", !intent.goalLinked,
           readback.conflicts.isEmpty,
           readback.repositoryResolution == "AUTO_BOUND_SINGLE_REPOSITORY",
           readback.repositoryScopeCompleteness == "COMPLETE",
           readback.repositoryCandidates.count == 1,
           let repository = readback.repositoryCandidates.first,
           readback.selectedRepositoryId == repository.repositoryId, readback.repositoryId == repository.repositoryId,
           UUID(uuidString: repository.repositoryId) != nil,
           repository.status == "ACTIVE", repository.canonicalAlias == "planloop" {
            configuration.firstRepository = DesktopFirstRepositoryContext(
                workspace: workspace, repository: repository, intentId: selectedIntentId, intentRevision: intent.revision,
            )
        }
        return .configured(configuration)
    }

    private func waitForFirstWork(_ session: FirstWorkSession) {
        firstWorkSession = session
        snapshot = DesktopIdentityLifecycleSnapshot(
            state: .awaitingFirstWork,
            deviceId: session.registeredDeviceId,
            message: session.firstRepository == nil ? "工作區尚無工作" : "工作已就緒。請繫結此 Mac 的本機 Repo。",
        )
        trace("freshSessionWorkContext.awaitingFirstWork")
        let timeToExpiry = session.credential.expiresAt.timeIntervalSinceNow
        firstWorkExpiryTask = Task { @MainActor [weak self] in
            do {
                try await Task.sleep(for: .seconds(max(0, timeToExpiry)))
            } catch {
                return
            }
            guard let self else { return }
            self.stop()
            self.snapshot.message = "PlanLoop 登入已到期"
        }
    }

    private func clearFirstWorkSession() {
        firstWorkExpiryTask?.cancel()
        firstWorkExpiryTask = nil
        firstWorkSession = nil
        isRegisteringFirstWorkDevice = false
    }

    private func run(
        bootstrapConfiguration: DesktopBootstrapConfiguration,
        repositoryOperation: DesktopRepositoryAuthorityOperation,
        resuming: FirstWorkSession?,
    ) async throws {
        trace("run.enter")
        let cloud = cloudFactory(bootstrapConfiguration.cloudBaseURL, identity)
        if let traceableCloud = cloud as? CloudDeviceClientTraceConfigurable {
            let traceChannel = lifecycleTraceFileChannel
            traceableCloud.setTraceHandler { [weak self, traceChannel] event in
                traceChannel?.append(stage: event.stage)
                Task { @MainActor [weak self] in
                    self?.trace(event.stage, detail: event.detail, persistToFile: false)
                }
            }
        }
        trace("cloudClient.created", detail: "host=\(bootstrapConfiguration.cloudBaseURL.host ?? "-")")
        let provider: OAuthProviderMetadata
        do {
            provider = try await cloud.discoverPlanLoopHumanAuth()
        } catch {
            trace("planLoopHumanAuth.failed", detail: "errorType=\(String(reflecting: type(of: error)))")
            throw DesktopIdentityLifecycleError.humanAuthDiscoveryFailed
        }
        trace("planLoopHumanAuth.ready", detail: "providerMetadata=cloud-owned")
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
        // A fully bound installation keeps the existing resume/refresh path.
        // A clean or partial installation deliberately skips any stored
        // credential because its organization binding is not authoritative
        // until the post-OAuth fresh-session readback completes.
        let existingConfiguration: DesktopIdentityLifecycleConfiguration?
        if !bootstrapConfiguration.configuration.enrolledDeviceId.isEmpty,
           !bootstrapConfiguration.configuration.activeSessionId.isEmpty {
            // These fields are written by Desktop only after Cloud returns an
            // active authority. A config that contains only hand-entered
            // organization/workspace/membership/project values is treated as
            // bootstrap and must be rebound through Cloud readback.
            existingConfiguration = try? DesktopIdentityLifecycleConfiguration(configuration: bootstrapConfiguration.configuration)
        } else {
            existingConfiguration = nil
        }
        let tokens: OAuthTokens
        let savedAt: Date
        if let resuming {
            guard existingConfiguration == nil,
                  credentialMatches(resuming.credential, provider: provider, organizationId: resuming.workspace.organizationId.lowercased()),
                  resuming.credential.isReusable(clockSkew: 0) else {
                throw DesktopIdentityLifecycleError.preAuthorityCredentialUnavailable
            }
            tokens = resuming.credential.tokens
            savedAt = resuming.credential.savedAt
            trace("oauthCredential.resumed", detail: "awaiting_first_work=true")
        } else {
            tokens = try await loadOrAuthorize(
                oauth: oauth,
                provider: provider,
                configuration: existingConfiguration,
            )
            savedAt = Date()
        }
        trace("oauthAuthorization.completed")
        let accessToken = tokens.accessToken
        try Task.checkCancellation()
        let configuration: DesktopIdentityLifecycleConfiguration
        if let existingConfiguration {
            configuration = existingConfiguration
            activeCredential = await readBoundCredential()
        } else {
            let workContext = try await resolvePostAuthWorkContext(
                bootstrapConfiguration: bootstrapConfiguration,
                cloud: cloud,
                accessToken: accessToken,
                resuming: resuming,
            )
            try Task.checkCancellation()
            switch workContext {
            case .emptyWorkspace(let workspace):
                if case .attachInitialRepository = repositoryOperation {
                    throw DesktopIdentityLifecycleError.freshSessionWorkContextSelectionRequired
                }
                guard let credential = try? makeStoredCredential(
                    tokens: tokens,
                    provider: provider,
                    organizationId: workspace.organizationId,
                    savedAt: savedAt,
                ), credential.isReusable(clockSkew: 0) else {
                    throw DesktopIdentityLifecycleError.oauthCredentialInvalid
                }
                waitForFirstWork(FirstWorkSession(
                    cloudBaseURL: bootstrapConfiguration.cloudBaseURL,
                    workspace: workspace,
                    credential: credential,
                    registeredDeviceId: resuming?.registeredDeviceId ?? "",
                ))
                return
            case .configured(let resolved):
                if case .attachInitialRepository = repositoryOperation {
                    guard let expected = resuming?.firstRepository, resolved.firstRepository == expected else {
                        throw DesktopIdentityLifecycleError.freshSessionWorkContextSelectionRequired
                    }
                }
                configuration = resolved
            }
            guard let credential = try? makeStoredCredential(
                tokens: tokens,
                provider: provider,
                organizationId: configuration.organizationId,
                savedAt: savedAt,
            ), credential.isReusable(clockSkew: 0) else {
                throw DesktopIdentityLifecycleError.oauthCredentialInvalid
            }
            try await saveBoundCredential(credential)
            activeCredential = credential
            trace("freshSessionWorkContext.configuration.ready")
        }
        try Task.checkCancellation()
        activeCloud = cloud
        activeLifecycleConfiguration = configuration
        snapshot.state = .enrolling
        snapshot.message = "正在建立 Cloud enrollment challenge…"
        let access = EnrollmentAccess(
            cloud: cloud,
            accessToken: accessToken,
            organizationId: configuration.organizationId,
            workspaceId: configuration.workspaceId,
            membershipId: configuration.membershipId,
        )
        switch try await requestDeviceRegistration(access) {
        case .pending(let deviceId, let requestId):
            pendingEnrollmentContext = PendingEnrollmentApprovalContext(
                accessToken: accessToken,
                requestId: requestId,
                deviceId: deviceId,
                cloudBaseURL: configuration.cloudBaseURL,
                continuation: .controlSession(configuration, provider, repositoryOperation),
            )
            snapshot.deviceId = deviceId
            snapshot.state = .awaitingApproval
            snapshot.message = "等待 workspace owner／admin 核准；請按「核准此裝置 enrollment」；heartbeat 與 session 均保持停止"
        case .approved(let deviceId), .alreadyActive(let deviceId):
            snapshot.deviceId = deviceId
            try await acquireDesktopLeaseIfAvailable(
                cloud: cloud,
                accessToken: accessToken,
                deviceId: deviceId,
                configuration: configuration,
            )
            try await establishActiveAuthorityWithStageTrace(
                cloud: cloud,
                accessToken: accessToken,
                deviceId: deviceId,
                deviceStatus: "ACTIVE",
                configuration: configuration,
                provider: provider,
                repositoryOperation: repositoryOperation,
            )
        }
    }

    private struct EnrollmentAccess {
        let cloud: any DesktopIdentityCloudAPI
        let accessToken: String
        let organizationId: String
        let workspaceId: String
        let membershipId: String
    }

    private enum DeviceRegistration {
        case pending(deviceId: String, requestId: String)
        case approved(deviceId: String)
        case alreadyActive(deviceId: String)
    }

    private func requestDeviceRegistration(_ access: EnrollmentAccess) async throws -> DeviceRegistration {
        let deviceId: String
        let idempotencyKey: String
        if let asyncIdentity = identity as? any AsyncDesktopDeviceIdentity {
            deviceId = try await asyncIdentity.deviceIdAsync()
            idempotencyKey = try await asyncIdentity.enrollmentIdempotencyKeyAsync(
                membershipId: access.membershipId,
            )
        } else {
            deviceId = try identity.deviceId()
            idempotencyKey = try identity.enrollmentIdempotencyKey(membershipId: access.membershipId)
        }

        try Task.checkCancellation()
        let challenge: EnrollmentChallengeResponse
        trace("deviceEnrollment.challenge.started")
        do {
            challenge = try await access.cloud.requestEnrollmentChallenge(
                accessToken: access.accessToken,
                deviceId: deviceId,
                organizationId: access.organizationId,
                workspaceId: access.workspaceId,
                membershipId: access.membershipId,
            )
        } catch {
            if let cloudError = error as? CloudDeviceClientError, cloudError.statusCode != nil {
                trace("deviceEnrollment.challenge.rejected")
                if cloudError.isActiveDeviceReenrollmentForbidden {
                    try Task.checkCancellation()
                    trace("deviceEnrollment.activeDeviceRecovery.started")
                    return .alreadyActive(deviceId: deviceId)
                }
            }
            throw error
        }
        try Task.checkCancellation()
        guard challenge.deviceId == deviceId,
              challenge.organizationId == access.organizationId,
              challenge.workspaceId == access.workspaceId else {
            throw DesktopIdentityLifecycleError.responseBindingMismatch
        }
        trace("deviceEnrollment.challenge.accepted")

        let issuedAt = ISO8601DateFormatter().string(from: Date())
        trace("deviceEnrollment.submission.started")
        let enrollment: EnrollmentResponse
        do {
            enrollment = try await access.cloud.enroll(
                accessToken: access.accessToken,
                deviceId: deviceId,
                organizationId: access.organizationId,
                workspaceId: access.workspaceId,
                membershipId: access.membershipId,
                idempotencyKey: idempotencyKey,
                challengeId: challenge.challengeId,
                nonce: challenge.nonce,
                issuedAt: issuedAt,
            )
        } catch {
            if let cloudError = error as? CloudDeviceClientError, cloudError.statusCode != nil {
                trace("deviceEnrollment.submission.rejected")
            }
            throw error
        }
        try Task.checkCancellation()
        guard enrollment.deviceId == deviceId else { throw DesktopIdentityLifecycleError.responseBindingMismatch }
        trace("deviceEnrollment.submission.accepted")

        trace("deviceEnrollment.status.started")
        let status: EnrollmentStatusResponse
        do {
            status = try await access.cloud.enrollmentStatus(accessToken: access.accessToken, requestId: enrollment.requestId)
        } catch {
            if let cloudError = error as? CloudDeviceClientError, cloudError.statusCode != nil {
                trace("deviceEnrollment.status.rejected")
            }
            throw error
        }
        try Task.checkCancellation()
        guard status.requestId == enrollment.requestId,
              status.deviceId == deviceId else {
            throw DesktopIdentityLifecycleError.responseBindingMismatch
        }
        switch status.requestStatus {
        case "PENDING":
            trace("deviceEnrollment.status.accepted")
            return .pending(deviceId: deviceId, requestId: enrollment.requestId)
        case "REJECTED", "EXPIRED", "CANCELLED":
            trace("deviceEnrollment.status.rejected")
            throw DesktopIdentityLifecycleError.deviceNotActive
        case "APPROVED":
            guard status.deviceStatus == "ACTIVE" else {
                trace("deviceEnrollment.status.rejected")
                throw DesktopIdentityLifecycleError.deviceNotActive
            }
            trace("deviceEnrollment.status.accepted")
            return .approved(deviceId: deviceId)
        default:
            trace("deviceEnrollment.status.rejected")
            throw DesktopIdentityLifecycleError.responseBindingMismatch
        }

    }

    func registerFirstWorkDevice() {
        guard let session = firstWorkSession,
              session.credential.isReusable(clockSkew: 0),
              let membershipId = session.workspace.membershipId,
              session.registeredDeviceId.isEmpty,
              pendingEnrollmentContext == nil,
              !isRegisteringFirstWorkDevice else { return }
        let access = EnrollmentAccess(
            cloud: cloudFactory(session.cloudBaseURL, identity),
            accessToken: session.credential.tokens.accessToken,
            organizationId: session.credential.organizationId,
            workspaceId: session.workspace.workspaceId.lowercased(),
            membershipId: membershipId.lowercased(),
        )
        isRegisteringFirstWorkDevice = true
        snapshot.message = "工作區尚無工作"
        lifecycleTask = Task { @MainActor [weak self] in
            guard let self else { return }
            defer {
                if !Task.isCancelled { self.isRegisteringFirstWorkDevice = false }
            }
            do {
                switch try await self.requestDeviceRegistration(access) {
                case .pending(let deviceId, let requestId):
                    self.pendingEnrollmentContext = PendingEnrollmentApprovalContext(
                        accessToken: access.accessToken,
                        requestId: requestId,
                        deviceId: deviceId,
                        cloudBaseURL: session.cloudBaseURL,
                        continuation: .firstWork,
                    )
                case .approved(let deviceId):
                    self.confirmFirstWorkDevice(deviceId)
                case .alreadyActive(let deviceId):
                    guard let readback = access.cloud as? any DesktopDeviceRegistrationReadbackCloudAPI,
                          try await readback.isRegisteredDeviceActive(
                              accessToken: access.accessToken,
                              deviceId: deviceId,
                              organizationId: access.organizationId,
                              workspaceId: access.workspaceId,
                              membershipId: access.membershipId,
                          ) else {
                        throw DesktopIdentityLifecycleError.responseBindingMismatch
                    }
                    try Task.checkCancellation()
                    self.confirmFirstWorkDevice(deviceId)
                }
            } catch {
                guard !Task.isCancelled else { return }
                self.reportFirstWorkRegistrationFailure(error)
            }
        }
    }

    private func confirmFirstWorkDevice(_ deviceId: String) {
        guard firstWorkSession?.credential.isReusable(clockSkew: 0) == true else { return }
        firstWorkSession?.registeredDeviceId = deviceId
        snapshot.deviceId = deviceId
        snapshot.message = "工作區尚無工作"
        trace("deviceEnrollment.firstWork.confirmed")
    }

    private func reportFirstWorkRegistrationFailure(_ error: Error) {
        if (error as? CloudDeviceClientError)?.statusCode == 401 {
            failClosed("PlanLoop 登入已失效")
        } else {
            snapshot.message = "工作區尚無工作。未能確認此 Mac 的註冊：\(error.localizedDescription)"
        }
    }

    func approvePendingEnrollment() async {
        guard let context = pendingEnrollmentContext, !isApprovingPendingEnrollment else { return }
        isApprovingPendingEnrollment = true
        defer {
            if pendingEnrollmentContext?.id == context.id {
                pendingEnrollmentContext = nil
                isApprovingPendingEnrollment = false
            }
        }

        do {
            let cloud = cloudFactory(context.cloudBaseURL, identity)
            let approval = try await cloud.approveEnrollment(
                accessToken: context.accessToken,
                requestId: context.requestId,
            )
            guard pendingEnrollmentContext?.id == context.id else { return }
            guard approval.requestId == context.requestId,
                  approval.deviceId == context.deviceId,
                  approval.status == "ACTIVE" else {
                throw DesktopIdentityLifecycleError.responseBindingMismatch
            }

            let status = try await cloud.enrollmentStatus(
                accessToken: context.accessToken,
                requestId: context.requestId,
            )
            guard pendingEnrollmentContext?.id == context.id else { return }
            guard status.requestId == context.requestId,
                  status.deviceId == context.deviceId,
                  status.requestStatus == "APPROVED",
                  status.deviceStatus == "ACTIVE" else {
                throw DesktopIdentityLifecycleError.responseBindingMismatch
            }

            switch context.continuation {
            case .firstWork:
                confirmFirstWorkDevice(status.deviceId)
            case .controlSession(let configuration, let provider, let repositoryOperation):
                activeCloud = cloud
                activeLifecycleConfiguration = configuration
                try await acquireDesktopLeaseIfAvailable(
                    cloud: cloud,
                    accessToken: context.accessToken,
                    deviceId: context.deviceId,
                    configuration: configuration,
                )
                try await establishActiveAuthorityWithStageTrace(
                    cloud: cloud,
                    accessToken: context.accessToken,
                    deviceId: context.deviceId,
                    deviceStatus: status.deviceStatus,
                    configuration: configuration,
                    provider: provider,
                    repositoryOperation: repositoryOperation,
                )
                if activeAuthority != nil {
                    activeCredential = await readBoundCredential()
                }
            }
        } catch {
            guard pendingEnrollmentContext?.id == context.id else { return }
            switch context.continuation {
            case .firstWork: reportFirstWorkRegistrationFailure(error)
            case .controlSession: failClosed(error.localizedDescription)
            }
        }
    }

    private func acquireDesktopLeaseIfAvailable(
        cloud: any DesktopIdentityCloudAPI,
        accessToken: String,
        deviceId: String,
        configuration: DesktopIdentityLifecycleConfiguration,
    ) async throws {
        trace("desktopLease.acquire.started")
        try await awaitPendingDesktopLeaseRelease()
        guard let leaseCloud = cloud as? any DesktopLeaseCloudAPI else {
            if managedRuntimeStore != nil {
                trace("desktopLease.acquire.unavailable")
                throw DesktopIdentityLifecycleError.desktopLeaseUnavailable
            }
            trace("desktopLease.acquire.skipped")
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
            trace("desktopLease.acquire.accepted")
            trace("desktopLease.acquired", detail: "device=\(deviceId)")
        } catch {
            if let cloudError = error as? CloudDeviceClientError, cloudError.statusCode != nil {
                trace("desktopLease.acquire.rejected")
                if cloudError.isDesktopConcurrencyLimitReached {
                    throw DesktopIdentityLifecycleError.desktopConcurrencyLimitReached
                }
            }
            throw error
        }
    }

    private func resolveConfiguredRepositoryBindings(
        cloud: any DesktopIdentityCloudAPI,
        accessToken: String,
        deviceId: String,
        configuration: DesktopIdentityLifecycleConfiguration,
        operation: DesktopRepositoryAuthorityOperation,
    ) async throws -> [ManagedMCPRepositoryBinding] {
        let roots = configuration.configuration.roots
        guard !roots.isEmpty else { return [] }
        guard let repoCloud = cloud as? any DesktopRepoDiscoveryCloudAPI else {
            throw DesktopIdentityLifecycleError.responseBindingMismatch
        }
        let configuredAliases = roots.map(\.alias)
        guard Set(configuredAliases).count == configuredAliases.count,
              configuredAliases.filter({ $0 == "planloop" }).count == 1 else {
            throw DesktopIdentityLifecycleError.responseBindingMismatch
        }

        let declarationCloud: (any DesktopRepositoryDeclarationCloudAPI)?
        switch operation {
        case .establishExistingAuthority, .attachInitialRepository:
            declarationCloud = nil
        case .declareOrRebindConfiguredRepositories:
            guard let mutationCloud = cloud as? any DesktopRepositoryDeclarationCloudAPI else {
                throw DesktopIdentityLifecycleError.repositoryDeclarationUnavailable
            }
            do {
                let identity = try await mutationCloud.fetchProductionRuntimeBuildIdentity(accessToken: accessToken)
                guard identity.service == "planloop-cloud",
                      identity.commitSha.range(of: "^[a-f0-9]{40}$", options: .regularExpression) != nil,
                      identity.commitSha != String(repeating: "0", count: 40),
                      identity.branch == "main",
                      identity.sourceRepository == CloudRuntimeBuildIdentityReadback.expectedRepository,
                      identity.deployment == CloudRuntimeDeploymentIdentity.expectedProduction,
                      identity.rebindCompatibilityContract == CloudRuntimeBuildIdentityReadback.supportedRebindCompatibilityContract,
                      identity.buildIdentityStatus == "PROVEN" else {
                    throw DesktopIdentityLifecycleError.productionRuntimeIdentityUnverified
                }
                trace("repositoryAuthority.productionIdentity.proven", detail: "source=official-main; rebindCompatibility=\(identity.rebindCompatibilityContract)")
            } catch {
                trace(
                    "repositoryAuthority.productionIdentity.unverified",
                    detail: "errorType=\(String(reflecting: type(of: error)))",
                )
                throw DesktopIdentityLifecycleError.productionRuntimeIdentityUnverified
            }
            declarationCloud = mutationCloud
        }

        var discovery = try DesktopRepositoryDiscoveryValidator.validate(
            try await repoCloud.discoverDeclaredRepositories(
                accessToken: accessToken,
                workspaceId: configuration.workspaceId,
                deviceId: deviceId,
            ),
            workspaceId: configuration.workspaceId,
            deviceId: deviceId,
            membershipId: configuration.membershipId,
        )

        if case .attachInitialRepository = operation {
            guard let context = configuration.firstRepository,
                  let root = roots.first(where: { $0.alias == context.repository.canonicalAlias }),
                  let pathHash = Self.repositoryPathDigest(path: root.path) else {
                throw DesktopIdentityLifecycleError.localRepositoryDeclarationRebindRequired
            }
            let existing = discovery.projection.repositories.first { $0.logicalRepositoryId == context.repository.repositoryId }
            if let existing {
                guard existing.canonicalAlias == root.alias, existing.normalizedRemoteIdentity == root.normalizedRemoteIdentity,
                      existing.defaultBranch == root.defaultBranch else {
                    throw DesktopIdentityLifecycleError.repositoryDeclarationReadbackMismatch
                }
                if existing.location.canonicalRepoPathHash != pathHash {
                    // Older Desktop builds hashed Foundation's abbreviated Mac path. Only
                    // repair an already declared location for this same selected directory.
                    let legacyPath = URL(fileURLWithPath: root.path).standardizedFileURL.resolvingSymlinksInPath().path
                    let legacyHash = SHA256.hash(data: Data(legacyPath.utf8)).map { String(format: "%02x", $0) }.joined()
                    guard legacyHash == existing.location.canonicalRepoPathHash,
                          let physicalRoot = BundleRuntimeLocator.canonicalFilesystemPath(root.path),
                          BundleRuntimeLocator.canonicalFilesystemPath(legacyPath) == physicalRoot else {
                        throw DesktopIdentityLifecycleError.localRepositoryDeclarationRebindRequired
                    }
                    discovery = try await attachInitialRepositoryLocation(
                        cloud: cloud, repoCloud: repoCloud, accessToken: accessToken, deviceId: deviceId,
                        configuration: configuration, root: root, pathHash: pathHash, candidate: context.repository,
                        registryRevision: discovery.projection.registryRevision, previousLocation: existing.location,
                    )
                }
            } else {
                discovery = try await attachInitialRepositoryLocation(
                    cloud: cloud, repoCloud: repoCloud, accessToken: accessToken, deviceId: deviceId,
                    configuration: configuration, root: root, pathHash: pathHash, candidate: context.repository,
                    registryRevision: discovery.projection.registryRevision,
                )
            }
            guard discovery.projection.repositories.contains(where: {
                $0.logicalRepositoryId == context.repository.repositoryId && $0.canonicalAlias == root.alias
            }) else { throw DesktopIdentityLifecycleError.repositoryDeclarationReadbackMismatch }
        }

        // Complete every local/Cloud identity check before issuing the one
        // permitted location mutation. This prevents a bad secondary root
        // from being discovered only after planloop has already been rebound.
        var selectedRoots: [(root: RepoRoot, entry: DeviceRepositoryDiscoveryEntry, remote: String, branch: String, pathHash: String)] = []
        var planLoopRebind: (root: RepoRoot, entry: DeviceRepositoryDiscoveryEntry, remote: String, branch: String, pathHash: String)?
        for root in roots {
            do {
                guard let remote = root.normalizedRemoteIdentity,
                      let branch = root.defaultBranch,
                      !remote.isEmpty,
                      !branch.isEmpty,
                      DesktopStore.isCanonicalRepositoryAlias(root.alias) else {
                    throw DesktopIdentityLifecycleError.responseBindingMismatch
                }
                guard let pathHash = Self.repositoryPathDigest(path: root.path) else {
                    throw DesktopIdentityLifecycleError.localRepositoryDeclarationRebindRequired
                }
                let matches = discovery.projection.repositories.filter {
                    $0.canonicalAlias == root.alias || $0.synonyms.contains(root.alias)
                }
                guard !matches.isEmpty else {
                    throw DesktopIdentityLifecycleError.localRepositoryDeclarationRebindRequired
                }
                guard matches.count == 1, let selected = matches.first else {
                    throw DesktopIdentityLifecycleError.responseBindingMismatch
                }
                guard selected.normalizedRemoteIdentity == remote,
                      selected.defaultBranch == branch else {
                    if root.alias == "planloop", case .declareOrRebindConfiguredRepositories = operation {
                        throw DesktopIdentityLifecycleError.repositoryDeclarationIdentityMismatch
                    }
                    throw DesktopIdentityLifecycleError.localRepositoryDeclarationRebindRequired
                }
                selectedRoots.append((root, selected, remote, branch, pathHash))
                if selected.location.canonicalRepoPathHash != pathHash {
                    guard root.alias == "planloop",
                          case .declareOrRebindConfiguredRepositories = operation,
                          selected.canonicalAlias == "planloop" else {
                        throw DesktopIdentityLifecycleError.localRepositoryDeclarationRebindRequired
                    }
                    guard planLoopRebind == nil else {
                        throw DesktopIdentityLifecycleError.responseBindingMismatch
                    }
                    planLoopRebind = (root, selected, remote, branch, pathHash)
                }
            } catch {
                if root.alias == "planloop" { throw error }
                trace("repositoryAuthority.aliasRejected", detail: "alias=\(root.alias)")
            }
        }

        if let rebind = planLoopRebind {
            guard let lease = activeDesktopLease,
                  lease.deviceId == deviceId,
                  lease.organizationId == configuration.organizationId,
                  lease.workspaceId == configuration.workspaceId,
                  lease.membershipId == configuration.membershipId,
                  lease.accessToken == accessToken else {
                throw DesktopIdentityLifecycleError.desktopLeaseUnavailable
            }
            guard let declarationCloud else {
                throw DesktopIdentityLifecycleError.repositoryDeclarationUnavailable
            }
            let declaration: DeviceRepositoryDeclarationResponse
            do {
                declaration = try await declarationCloud.declareRepository(
                    accessToken: accessToken,
                    organizationId: configuration.organizationId,
                    workspaceId: configuration.workspaceId,
                    membershipId: configuration.membershipId,
                    deviceId: deviceId,
                    logicalKey: rebind.entry.canonicalAlias,
                    displayName: rebind.entry.displayName,
                    canonicalAlias: rebind.entry.canonicalAlias,
                    synonyms: rebind.entry.synonyms,
                    normalizedRemoteIdentity: rebind.remote,
                    defaultBranch: rebind.branch,
                    canonicalRepoPathHash: rebind.pathHash,
                    repositoryId: rebind.entry.logicalRepositoryId,
                    expectedRegistryRevision: discovery.projection.registryRevision,
                    expectedLocationRevision: rebind.entry.location.locationRevision,
                )
            } catch {
                trace("repositoryAuthority.declarationResultUnverified", detail: "errorType=\(String(reflecting: type(of: error)))")
                throw DesktopIdentityLifecycleError.repositoryDeclarationResultUnverified
            }
            guard declaration.workspaceId == configuration.workspaceId,
                  declaration.membershipId == configuration.membershipId,
                  declaration.deviceId == deviceId,
                  declaration.logicalRepositoryId == rebind.entry.logicalRepositoryId,
                  declaration.canonicalAlias == rebind.entry.canonicalAlias,
                  declaration.normalizedRemoteIdentity == rebind.remote,
                  declaration.defaultBranch == rebind.branch,
                  declaration.canonicalRepoPathHash == rebind.pathHash,
                  declaration.locationRevision > rebind.entry.location.locationRevision,
                  declaration.registryRevision > discovery.projection.registryRevision else {
                throw DesktopIdentityLifecycleError.repositoryDeclarationReadbackMismatch
            }

            // A write response is not the final authority. Obtain a new,
            // validated Cloud projection and require it to match the exact
            // declaration response before creating a Control Session.
            do {
                discovery = try DesktopRepositoryDiscoveryValidator.validate(
                    try await repoCloud.discoverDeclaredRepositories(
                        accessToken: accessToken,
                        workspaceId: configuration.workspaceId,
                        deviceId: deviceId,
                    ),
                    workspaceId: configuration.workspaceId,
                    deviceId: deviceId,
                    membershipId: configuration.membershipId,
                )
            } catch {
                trace("repositoryAuthority.readbackUnavailable", detail: "errorType=\(String(reflecting: type(of: error)))")
                throw DesktopIdentityLifecycleError.repositoryDeclarationResultUnverified
            }
            let readbackMatches = discovery.projection.repositories.filter {
                $0.canonicalAlias == "planloop"
            }
            guard readbackMatches.count == 1,
                  let readback = readbackMatches.first,
                  discovery.projection.registryRevision == declaration.registryRevision,
                  readback.logicalRepositoryId == declaration.logicalRepositoryId,
                  readback.canonicalAlias == declaration.canonicalAlias,
                  readback.synonyms == declaration.synonyms,
                  readback.displayName == declaration.displayName,
                  readback.normalizedRemoteIdentity == declaration.normalizedRemoteIdentity,
                  readback.defaultBranch == declaration.defaultBranch,
                  readback.location.workspaceId == declaration.workspaceId,
                  readback.location.deviceId == declaration.deviceId,
                  readback.location.deviceRepositoryLocationId == declaration.deviceRepositoryLocationId,
                  readback.location.deviceRepositoryObservedAt == declaration.deviceRepositoryObservedAt,
                  readback.location.canonicalRepoPathHash == declaration.canonicalRepoPathHash,
                  readback.location.locationRevision == declaration.locationRevision else {
                throw DesktopIdentityLifecycleError.repositoryDeclarationReadbackMismatch
            }
            trace(
                "repositoryAuthority.rebound",
                detail: "alias=planloop; registryRevision=\(declaration.registryRevision); locationRevision=\(declaration.locationRevision)",
            )
            try onRepositoryRebindReadback?(ManagedMCPRepositoryBinding(
                root: rebind.root,
                repositoryId: readback.logicalRepositoryId,
                deviceRepositoryLocationId: readback.location.deviceRepositoryLocationId,
                deviceRepositoryObservedAt: readback.location.deviceRepositoryObservedAt,
                canonicalRepoPathHash: readback.location.canonicalRepoPathHash,
                locationRevision: readback.location.locationRevision,
                registryRevision: discovery.projection.registryRevision,
            ))
        }

        var bindings: [ManagedMCPRepositoryBinding] = []
        for root in roots {
            do {
                guard let expected = selectedRoots.first(where: { $0.root.alias == root.alias }) else {
                    throw DesktopIdentityLifecycleError.responseBindingMismatch
                }
                let matches = discovery.projection.repositories.filter {
                    $0.canonicalAlias == root.alias || $0.synonyms.contains(root.alias)
                }
                guard matches.count == 1,
                      let selected = matches.first,
                      selected.logicalRepositoryId == expected.entry.logicalRepositoryId,
                      selected.normalizedRemoteIdentity == expected.remote,
                      selected.defaultBranch == expected.branch,
                      selected.location.canonicalRepoPathHash == expected.pathHash else {
                    throw DesktopIdentityLifecycleError.repositoryDeclarationReadbackMismatch
                }
                bindings.append(ManagedMCPRepositoryBinding(
                    root: root,
                    repositoryId: selected.logicalRepositoryId,
                    deviceRepositoryLocationId: selected.location.deviceRepositoryLocationId,
                    deviceRepositoryObservedAt: selected.location.deviceRepositoryObservedAt,
                    canonicalRepoPathHash: selected.location.canonicalRepoPathHash,
                    locationRevision: selected.location.locationRevision,
                    registryRevision: discovery.projection.registryRevision,
                ))
            } catch {
                if root.alias == "planloop" { throw error }
                trace("repositoryAuthority.aliasRejected", detail: "alias=\(root.alias)")
            }
        }
        guard bindings.contains(where: { $0.root.alias == "planloop" }) else {
            throw DesktopIdentityLifecycleError.responseBindingMismatch
        }
        let operationDetail: String
        switch operation {
        case .establishExistingAuthority, .attachInitialRepository:
            operationDetail = "existing-authority"
        case .declareOrRebindConfiguredRepositories:
            operationDetail = planLoopRebind == nil ? "explicit-rebind-noop" : "explicit-rebind-readback-validated"
        }
        trace(
            "repositoryAuthority.discovered",
            detail: "repositoryCount=\(bindings.count); operation=\(operationDetail)",
        )
        return bindings
    }

    private func attachInitialRepositoryLocation(
        cloud: any DesktopIdentityCloudAPI,
        repoCloud: any DesktopRepoDiscoveryCloudAPI,
        accessToken: String,
        deviceId: String,
        configuration: DesktopIdentityLifecycleConfiguration,
        root: RepoRoot,
        pathHash: String,
        candidate: FreshSessionWorkContextDiscoveryRepositoryCandidate,
        registryRevision: Int,
        previousLocation: DeviceRepositoryDiscoveryLocation? = nil,
    ) async throws -> DeviceRepositoryDiscoveryResponse {
        guard let lease = activeDesktopLease, lease.deviceId == deviceId, lease.accessToken == accessToken,
              lease.organizationId == configuration.organizationId, lease.workspaceId == configuration.workspaceId,
              lease.membershipId == configuration.membershipId,
              let locationCloud = cloud as? any DesktopInitialRepositoryLocationCloudAPI,
              let remote = root.normalizedRemoteIdentity, let branch = root.defaultBranch else {
            throw DesktopIdentityLifecycleError.repositoryDeclarationUnavailable
        }
        try Task.checkCancellation()
        let declaration = try await locationCloud.attachInitialRepositoryLocation(accessToken: accessToken, input: RepositoryDeclarationBody(
            organizationId: configuration.organizationId, workspaceId: configuration.workspaceId,
            membershipId: configuration.membershipId, deviceId: deviceId, logicalKey: candidate.canonicalAlias,
            displayName: candidate.displayName, canonicalAlias: candidate.canonicalAlias, synonyms: [],
            normalizedRemoteIdentity: remote, defaultBranch: branch, canonicalRepoPathHash: pathHash,
            repositoryId: candidate.repositoryId, expectedRegistryRevision: registryRevision,
            expectedLocationRevision: previousLocation?.locationRevision, initialLocationOnly: true,
            expectedCanonicalRepoPathHash: previousLocation?.canonicalRepoPathHash,
        ))
        try Task.checkCancellation()
        guard declaration.workspaceId == configuration.workspaceId, declaration.membershipId == configuration.membershipId,
              declaration.deviceId == deviceId, declaration.logicalRepositoryId == candidate.repositoryId,
              declaration.canonicalAlias == candidate.canonicalAlias, declaration.normalizedRemoteIdentity == remote,
              declaration.defaultBranch == branch, declaration.canonicalRepoPathHash == pathHash,
              declaration.locationRevision == (previousLocation?.locationRevision ?? 0) + 1,
              previousLocation.map({ $0.deviceRepositoryLocationId == declaration.deviceRepositoryLocationId }) ?? true,
              declaration.registryRevision == registryRevision + 1 else {
            throw DesktopIdentityLifecycleError.repositoryDeclarationReadbackMismatch
        }
        let readback = try DesktopRepositoryDiscoveryValidator.validate(
            try await repoCloud.discoverDeclaredRepositories(accessToken: accessToken, workspaceId: configuration.workspaceId, deviceId: deviceId),
            workspaceId: configuration.workspaceId, deviceId: deviceId, membershipId: configuration.membershipId,
        )
        guard readback.projection.registryRevision == declaration.registryRevision,
              readback.projection.repositories.contains(where: {
                  $0.logicalRepositoryId == declaration.logicalRepositoryId && $0.canonicalAlias == declaration.canonicalAlias &&
                      $0.normalizedRemoteIdentity == remote && $0.defaultBranch == branch &&
                      $0.location.canonicalRepoPathHash == pathHash && $0.location.workspaceId == declaration.workspaceId &&
                      $0.location.deviceId == declaration.deviceId && $0.location.locationRevision == declaration.locationRevision &&
                      $0.location.deviceRepositoryLocationId == declaration.deviceRepositoryLocationId &&
                      $0.location.deviceRepositoryObservedAt == declaration.deviceRepositoryObservedAt
              }) else { throw DesktopIdentityLifecycleError.repositoryDeclarationReadbackMismatch }
        return readback
    }

    private func establishActiveAuthorityWithStageTrace(
        cloud: any DesktopIdentityCloudAPI,
        accessToken: String,
        deviceId: String,
        deviceStatus: String,
        configuration: DesktopIdentityLifecycleConfiguration,
        provider: OAuthProviderMetadata,
        repositoryOperation: DesktopRepositoryAuthorityOperation,
    ) async throws {
        trace("controlAuthority.establish.started")
        do {
            if configuration.firstRepository != nil,
               !configuration.configuration.roots.contains(where: {
                   $0.alias == "planloop" && $0.normalizedRemoteIdentity?.isEmpty == false && $0.defaultBranch?.isEmpty == false
               }) {
                throw DesktopIdentityLifecycleError.localRepositoryDeclarationRebindRequired
            }
            try await establishActiveAuthority(
                cloud: cloud,
                accessToken: accessToken,
                deviceId: deviceId,
                deviceStatus: deviceStatus,
                configuration: configuration,
                provider: provider,
                repositoryOperation: repositoryOperation,
            )
            trace("controlAuthority.establish.accepted")
        } catch DesktopIdentityLifecycleError.localRepositoryDeclarationRebindRequired {
            guard let firstRepository = configuration.firstRepository,
                  let credential = activeCredential, credential.isReusable(clockSkew: 0) else {
                throw DesktopIdentityLifecycleError.localRepositoryDeclarationRebindRequired
            }
            try Task.checkCancellation()
            releaseDesktopLeaseIfHeld()
            activeCloud = nil
            activeCredential = nil
            activeLifecycleConfiguration = nil
            waitForFirstWork(FirstWorkSession(
                cloudBaseURL: configuration.cloudBaseURL, workspace: firstRepository.workspace, credential: credential,
                registeredDeviceId: deviceId, firstRepository: firstRepository,
            ))
        } catch {
            if let cloudError = error as? CloudDeviceClientError, cloudError.statusCode != nil {
                trace("controlAuthority.establish.rejected")
            }
            throw error
        }
    }

    private func establishActiveAuthority(
        cloud: any DesktopIdentityCloudAPI,
        accessToken: String,
        deviceId: String,
        deviceStatus: String,
        configuration: DesktopIdentityLifecycleConfiguration,
        provider: OAuthProviderMetadata,
        repositoryOperation: DesktopRepositoryAuthorityOperation,
    ) async throws {
        let startingGeneration = authorityGeneration
        func requireUnchangedAuthority() throws {
            try Task.checkCancellation()
            guard authorityGeneration == startingGeneration else { throw CancellationError() }
        }
        // Resolve or explicitly rebind the configured repository before
        // creating the Control Session. The rebind operation is invoked only
        // by the separately confirmed Desktop action; ordinary login uses
        // `.establishExistingAuthority` and remains read-only here.
        let managedRepositoryBindings = try await resolveConfiguredRepositoryBindings(
            cloud: cloud,
            accessToken: accessToken,
            deviceId: deviceId,
            configuration: configuration,
            operation: repositoryOperation,
        )
        try requireUnchangedAuthority()

        let session = try await cloud.createControlSession(
            accessToken: accessToken,
            deviceId: deviceId,
            workspaceId: configuration.workspaceId,
            projectRef: configuration.projectRef,
        )
        try requireUnchangedAuthority()
        guard session.deviceId == deviceId,
              session.workspaceId == configuration.workspaceId,
              session.status == "ACTIVE" else {
            throw DesktopIdentityLifecycleError.responseBindingMismatch
        }

        let boundRepositoryId = session.repositoryId
        let boundAuthorityRevision = session.authorityRevision
        let recoveredGenesis = session.pendingProviderGenesis
        let adoptedGoal = session.adoptedGoalBinding
        if let recoveredGenesis {
            let receipt = recoveredGenesis.receipt
            guard adoptedGoal == nil, !receipt.created, receipt.status == "ACTIVE",
                  receipt.organizationId == configuration.organizationId, receipt.workspaceId == configuration.workspaceId,
                  receipt.repositoryId == boundRepositoryId, receipt.authorityRevision == boundAuthorityRevision,
                  receipt.goalVersion == 1, session.projectRef == configuration.projectRef, session.activeGoalRef == session.projectRef,
                  recoveredGenesis.goalContractPayload.engineeringIntentRef == session.projectRef,
                  [receipt.goalId, receipt.goalVersionId, receipt.goalRepoBindingId].allSatisfy({ UUID(uuidString: $0) != nil }),
                  receipt.goalContractDigest?.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
                  Self.parseISO8601(receipt.createdAt) != nil else {
                throw DesktopIdentityLifecycleError.responseBindingMismatch
            }
        }
        if let adoptedGoal {
            guard adoptedGoal.organizationId == configuration.organizationId, adoptedGoal.workspaceId == session.workspaceId,
                  adoptedGoal.sessionId == session.sessionId, adoptedGoal.repositoryId == boundRepositoryId,
                  adoptedGoal.authorityRevision == boundAuthorityRevision, session.projectRef == configuration.projectRef,
                  adoptedGoal.codexGoalId == session.activeGoalRef, adoptedGoal.codexGoalId != session.projectRef,
                  [adoptedGoal.goalId, adoptedGoal.goalVersionId, adoptedGoal.goalRepoBindingId].allSatisfy({ UUID(uuidString: $0) != nil }) else {
                throw DesktopIdentityLifecycleError.responseBindingMismatch
            }
        }
        if !configuration.configuration.roots.isEmpty, let boundRepositoryId {
            guard managedRepositoryBindings.filter({ $0.repositoryId == boundRepositoryId }).count == 1 else {
                throw DesktopIdentityLifecycleError.responseBindingMismatch
            }
        }

        var endpointIdentity: String?
        var managedRuntime: ManagedMCPRuntimeConfiguration?
        var transportBootstrap: ManagedTransportBootstrapResponse?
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
            try requireUnchangedAuthority()
            guard registration.deviceId == deviceId,
                  registration.endpointIdentity == identity,
                  registration.status == "ACTIVE",
                  registration.revokedAt == nil else {
                throw DesktopIdentityLifecycleError.responseBindingMismatch
            }
            var runtimeConfiguration = configuration.configuration
            // Use the same validated destination for the tunnel and the MCP listener.
            if let transportCloud = cloud as? any DesktopManagedTransportBootstrapCloudAPI {
                let binding = ManagedTransportBootstrapBinding(
                    organizationId: configuration.organizationId,
                    deviceId: deviceId,
                    workspaceId: configuration.workspaceId,
                    membershipId: configuration.membershipId,
                    sessionId: session.sessionId,
                    endpointIdentity: identity,
                )
                do {
                    let bootstrap = try await transportCloud.requestManagedTransportBootstrap(
                        accessToken: accessToken,
                        deviceId: deviceId,
                        organizationId: configuration.organizationId,
                        workspaceId: configuration.workspaceId,
                        membershipId: configuration.membershipId,
                        sessionId: session.sessionId,
                        endpointIdentity: identity,
                    )
                    try bootstrap.validate(for: binding)
                    transportBootstrap = bootstrap
                    runtimeConfiguration.tunnelHostname = bootstrap.tunnelHostname
                } catch {
                    if runtimeLaunchMode.allowsUnavailableManagedTransportBootstrapForExistingTunnel,
                       let cloudError = error as? CloudDeviceClientError,
                       cloudError.statusCode == 503,
                       cloudError.cloudErrorCode == "MANAGED_TRANSPORT_BOOTSTRAP_UNAVAILABLE" {
                        trace(
                            "managedTransportBootstrap.unavailable_existing_tunnel_validation",
                            detail: "device=\(deviceId)",
                        )
                    } else if error is ManagedTransportBootstrapError {
                        throw DesktopIdentityLifecycleError.responseBindingMismatch
                    } else {
                        throw error
                    }
                }
                try requireUnchangedAuthority()
            } else {
                trace("managedTransportBootstrap.unavailable", detail: "cloud adapter does not implement managed transport")
            }
            managedRuntime = try managedRuntimeStore.materialize(
                configuration: runtimeConfiguration,
                deviceId: deviceId,
                workspaceId: configuration.workspaceId,
                repositoryId: boundRepositoryId,
                activeGoalRef: session.activeGoalRef,
                authorityRevision: boundAuthorityRevision,
                repositoryBindings: managedRepositoryBindings,
                provider: provider,
                capabilityPolicyV2: session.capabilityPolicyV2,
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
            projectRef: configuration.projectRef,
            deviceStatus: deviceStatus,
            sessionStatus: session.status,
            repositoryId: boundRepositoryId,
            activeGoalRef: session.activeGoalRef,
            goalId: adoptedGoal?.goalId ?? recoveredGenesis?.receipt.goalId,
            goalVersionId: adoptedGoal?.goalVersionId ?? recoveredGenesis?.receipt.goalVersionId,
            goalRepoBindingId: adoptedGoal?.goalRepoBindingId ?? recoveredGenesis?.receipt.goalRepoBindingId,
            authorityRevision: boundAuthorityRevision,
            endpointIdentity: endpointIdentity,
            managedRuntime: managedRuntime,
            repositoryBindings: managedRepositoryBindings,
        )
        try requireUnchangedAuthority()
        pendingExecutionAdmission = nil
        pendingProviderGenesis = recoveredGenesis
        activeAuthority = authority
        let establishedGeneration = authorityGeneration
        await issueReadonlyCapabilityIfAvailable(
            accessToken: accessToken,
            authority: authority,
        )
        try Task.checkCancellation()
        guard authorityGeneration == establishedGeneration else { throw CancellationError() }

        if managedRuntime != nil {
            onManagedTransportBootstrapReady?(transportBootstrap)
            if let transportBootstrap {
                trace("managedTransportBootstrap.validated", detail: "device=\(deviceId) endpoint=\(transportBootstrap.endpointIdentity)")
            }
        }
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
        configuration: DesktopIdentityLifecycleConfiguration?,
    ) async throws -> OAuthTokens {
        if let configuration {
            if let stored = await readBoundCredential() {
                if credentialMatches(stored, provider: provider, organizationId: configuration.organizationId),
                   stored.isReusable() {
                    trace("oauthCredential.resumed", detail: "bound=true")
                    return stored.tokens
                }

                if credentialMatches(stored, provider: provider, organizationId: configuration.organizationId),
                   let refreshToken = stored.tokens.refreshToken,
                   !refreshToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    do {
                        let refreshed = try await oauth.refreshAccessToken(refreshToken)
                        if let rebound = try? makeStoredCredential(
                            tokens: refreshed,
                            provider: provider,
                            organizationId: configuration.organizationId,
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
        configuration: DesktopIdentityLifecycleConfiguration?,
    ) async throws -> OAuthTokens {
        let authorization = try await oauth.authorize(state: UUID().uuidString)
        let tokens = try await oauth.exchangeCode(authorization.code, verifier: authorization.verifier)
        if let configuration {
            guard let credential = try? makeStoredCredential(
                tokens: tokens,
                provider: provider,
                organizationId: configuration.organizationId,
                savedAt: Date(),
            ) else {
                throw DesktopIdentityLifecycleError.oauthCredentialInvalid
            }
            try await saveBoundCredential(credential)
        } else {
            // Do not persist credentials before the Cloud
            // organization/workspace binding is resolved.
            trace("oauthCredential.deferred", detail: "awaiting_authoritative_work_context")
        }
        return tokens
    }

    private func readBoundCredential() async -> StoredOAuthCredential? {
        do {
            return try await tokenStore.readBoundAsync()
        } catch {
            trace("oauthCredential.read.failed", detail: "errorType=\(String(reflecting: type(of: error)))")
            return nil
        }
    }

    private func saveBoundCredential(_ credential: StoredOAuthCredential) async throws {
        try await tokenStore.saveBoundAsync(credential)
    }

    private func makeStoredCredential(
        tokens: OAuthTokens,
        provider: OAuthProviderMetadata,
        organizationId: String,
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
            organizationId: organizationId,
        )
    }

    private func credentialMatches(
        _ credential: StoredOAuthCredential,
        provider: OAuthProviderMetadata,
        organizationId: String,
    ) -> Bool {
        credential.schemaVersion == StoredOAuthCredential.currentSchemaVersion &&
        credential.tokenPurpose == StoredOAuthCredential.desktopIdentityTokenPurpose &&
        credential.providerBindingId == provider.providerBindingId.trimmingCharacters(in: .whitespacesAndNewlines) &&
        credential.normalizedIssuer == provider.authorizationIssuer.trimmingCharacters(in: .whitespacesAndNewlines) &&
        credential.canonicalAudience == provider.canonicalAudience.trimmingCharacters(in: .whitespacesAndNewlines) &&
        credential.clientId == provider.clientId.trimmingCharacters(in: .whitespacesAndNewlines) &&
        credential.redirectURI == provider.redirectUri.trimmingCharacters(in: .whitespacesAndNewlines) &&
        credential.organizationId == organizationId.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    private func startHeartbeat(
        cloud: any DesktopIdentityCloudAPI,
        authority: DesktopIdentityAuthority,
        configuration: DesktopIdentityLifecycleConfiguration,
    ) {
        heartbeatTask?.cancel()
        let generation = authorityGeneration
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
                    guard !Task.isCancelled, authorityGeneration == generation else { return }
                    guard response.deviceId == authority.deviceId else {
                        throw DesktopIdentityLifecycleError.responseBindingMismatch
                    }
                    snapshot.lastHeartbeatAt = Date()
                    snapshot.message = "Cloud heartbeat 已確認 device binding"
                    await refreshReadonlyCapabilityIfNeeded(authority: authority)
                    guard !Task.isCancelled, authorityGeneration == generation else { return }
                    onHeartbeat?()
                    try await Task.sleep(nanoseconds: heartbeatIntervalNanoseconds)
                } catch is CancellationError {
                    return
                } catch {
                    guard !Task.isCancelled, authorityGeneration == generation else { return }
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
        pendingExecutionAdmission = nil
        confirmedFirstWork = nil
        pendingProviderGenesis = nil
        activeAuthority = nil
        activeCloud = nil
        activeCredential = nil
        clearFirstWorkSession()
        activeLifecycleConfiguration = nil
        onManagedTransportBootstrapReady?(nil)
        pendingEnrollmentContext = nil
        isApprovingPendingEnrollment = false
        onAuthorityChanged?(nil)
        snapshot.state = message.localizedCaseInsensitiveContains("heartbeat") ? .revoked : .failed
        snapshot.deviceId = ""
        snapshot.sessionId = ""
        snapshot.message = message
    }

    private func issueReadonlyCapabilityIfAvailable(
        accessToken: String,
        authority: DesktopIdentityAuthority,
    ) async {
        guard !Task.isCancelled, activeAuthority == authority else { return }
        guard pendingReadonlyCapabilityIssuance?.accessToken != accessToken else { return }
        guard let issuer = activeCloud as? any DesktopReadonlyCapabilityIssuanceCloudAPI,
              let credential = activeCredential,
              credential.isReusable(),
              credential.tokens.accessToken == accessToken else {
            _ = currentReadonlyCapabilityGrant()
            trace("readonlyCapability.unavailable", detail: "active authority, credential, or Cloud issuer missing")
            return
        }
        let requestId = UUID()
        pendingReadonlyCapabilityIssuance = (requestId, accessToken)
        defer {
            if pendingReadonlyCapabilityIssuance?.id == requestId {
                pendingReadonlyCapabilityIssuance = nil
            }
        }

        func issueGrant() async throws -> DesktopReadonlyCapabilityGrant {
            try await issuer.issueReadonlyCapability(
                accessToken: accessToken,
                sessionId: authority.sessionId,
                ttlSeconds: nil,
            )
        }

        do {
            let grant: DesktopReadonlyCapabilityGrant
            do {
                grant = try await issueGrant()
            } catch let error as CloudDeviceClientError where error.cloudErrorCode == "FRESH_PROVIDER_ACTIVE_READBACK_REQUIRED" {
                guard ownsReadonlyCapabilityIssuance(requestId, accessToken: accessToken) else { return }
                try await renewBoundProviderAttestation(authority: authority, accessToken: accessToken, requestId: requestId)
                guard ownsReadonlyCapabilityIssuance(requestId, accessToken: accessToken) else { return }
                grant = try await issueGrant()
            }
            guard ownsReadonlyCapabilityIssuance(requestId, accessToken: accessToken) else {
                trace("readonlyCapability.staleResponse", detail: "authority or credential changed")
                return
            }
            guard grant.sessionId == authority.sessionId,
                  grant.scope == .readonlyFilesystem,
                  grant.expiresAt > readonlyCapabilityNow(),
                  Self.isBoundedOpaqueValue(grant.capabilityId, maximumUTF8Length: 256),
                  Self.isBoundedOpaqueValue(grant.token, maximumUTF8Length: 4_096) else {
                trace("readonlyCapability.rejected", detail: "Cloud grant did not match active session custody")
                return
            }
            activeReadonlyCapabilityGrant = grant
            onReadonlyCapabilityGrantAvailable?()
            trace("readonlyCapability.ready", detail: "session-bound; memory-only")
        } catch {
            guard ownsReadonlyCapabilityIssuance(requestId, accessToken: accessToken) else { return }
            _ = currentReadonlyCapabilityGrant()
            // Capability issuance is a sibling product plane. Cloud identity
            // remains active, while owner-capability callbacks stay closed.
            trace("readonlyCapability.unavailable", detail: "errorType=\(String(reflecting: type(of: error)))")
        }
    }

    private func ownsReadonlyCapabilityIssuance(_ requestId: UUID, accessToken: String) -> Bool {
        !Task.isCancelled && pendingReadonlyCapabilityIssuance?.id == requestId
            && activeCredential?.tokens.accessToken == accessToken && activeCredential?.isReusable() == true
    }

    private func renewBoundProviderAttestation(authority: DesktopIdentityAuthority, accessToken: String, requestId: UUID) async throws {
        guard let goalId = authority.goalId, UUID(uuidString: goalId) != nil,
              let providerGoalId = authority.activeGoalRef, UUID(uuidString: providerGoalId) != nil,
              let projectRef = authority.projectRef, projectRef != providerGoalId,
              let bindingId = authority.goalRepoBindingId, let versionId = authority.goalVersionId,
              let repositoryId = authority.repositoryId, let readBoundProviderGoal,
              let cloud = activeCloud as? any DesktopProviderGoalAttestationCloudAPI else {
            throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
        }
        let readback = try await readBoundProviderGoal(goalId, providerGoalId)
        guard ownsReadonlyCapabilityIssuance(requestId, accessToken: accessToken),
              readback.matchesActiveProviderGoal(providerGoalId) else {
            throw DesktopIdentityLifecycleError.responseBindingMismatch
        }
        let attestation = try await cloud.attestBoundProviderGoal(
            accessToken: accessToken, workspaceId: authority.workspaceId, sessionId: authority.sessionId,
            deviceId: authority.deviceId, readback: readback,
        )
        guard attestation.organizationId == authority.organizationId, attestation.membershipId == authority.membershipId,
              attestation.goalId == goalId, attestation.goalRepoBindingId == bindingId, attestation.goalVersionId == versionId,
              attestation.repositoryId == repositoryId, attestation.authorityRevision == authority.authorityRevision else {
            throw DesktopIdentityLifecycleError.responseBindingMismatch
        }
    }

    /// Reacquires the existing short-lived readonly capability on the
    /// established identity heartbeat. A still-valid grant remains in custody
    /// until its fully validated replacement can be swapped in atomically.
    private func refreshReadonlyCapabilityIfNeeded(authority: DesktopIdentityAuthority) async {
        guard activeAuthority == authority else { return }
        if let current = currentReadonlyCapabilityGrant(),
           current.expiresAt.timeIntervalSince(readonlyCapabilityNow()) > Self.readonlyCapabilityRenewalLeadTime {
            return
        }
        guard let credential = activeCredential,
              credential.isReusable() else {
            trace("readonlyCapability.renewalUnavailable", detail: "active credential missing or expired")
            return
        }
        await issueReadonlyCapabilityIfAvailable(
            accessToken: credential.tokens.accessToken,
            authority: authority,
        )
    }

    private static func isBoundedOpaqueValue(_ value: String, maximumUTF8Length: Int) -> Bool {
        !value.isEmpty
            && value.utf8.count <= maximumUTF8Length
            && value.unicodeScalars.allSatisfy {
                !CharacterSet.whitespacesAndNewlines.contains($0)
                    && !CharacterSet.controlCharacters.contains($0)
            }
    }

    private func releaseDesktopLeaseIfHeld() {
        guard let lease = activeDesktopLease else { return }
        activeDesktopLease = nil
        pendingDesktopLeaseReleaseTask = Task { [lease] in
            try? await lease.cloud.releaseDesktopLease(
                accessToken: lease.accessToken,
                deviceId: lease.deviceId,
                organizationId: lease.organizationId,
                workspaceId: lease.workspaceId,
                membershipId: lease.membershipId,
            )
        }
    }

    /// The local lifecycle may become stopped/failed as soon as it has revoked
    /// its own authority. Before it asks Cloud for another desktop lease,
    /// however, it must wait until the previous release request has completed.
    /// This preserves fail-closed restart behavior without making `stop()` a
    /// blocking UI operation.
    private func awaitPendingDesktopLeaseRelease() async throws {
        if let releaseTask = pendingDesktopLeaseReleaseTask {
            await releaseTask.value
            pendingDesktopLeaseReleaseTask = nil
        }
        try Task.checkCancellation()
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
    let projectRef: String?
    let deviceStatus: String
    let sessionStatus: String
    let repositoryId: String?
    let activeGoalRef: String?
    /// Goal-chain identifiers are populated only from a validated Genesis or
    /// other Cloud-authoritative binding response.  They remain nil on a
    /// legacy/session-only authority, which deliberately keeps work-status
    /// observations on V1.
    let goalId: String?
    let goalVersionId: String?
    let goalRepoBindingId: String?
    let authorityRevision: Int
    let endpointIdentity: String?
    let managedRuntime: ManagedMCPRuntimeConfiguration?
    let repositoryBindings: [ManagedMCPRepositoryBinding]

    init(
        deviceId: String,
        sessionId: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
        projectRef: String? = nil,
        deviceStatus: String,
        sessionStatus: String,
        repositoryId: String?,
        activeGoalRef: String?,
        goalId: String? = nil,
        goalVersionId: String? = nil,
        goalRepoBindingId: String? = nil,
        authorityRevision: Int,
        endpointIdentity: String?,
        managedRuntime: ManagedMCPRuntimeConfiguration?,
        repositoryBindings: [ManagedMCPRepositoryBinding],
    ) {
        self.deviceId = deviceId
        self.sessionId = sessionId
        self.organizationId = organizationId
        self.workspaceId = workspaceId
        self.membershipId = membershipId
        self.projectRef = projectRef
        self.deviceStatus = deviceStatus
        self.sessionStatus = sessionStatus
        self.repositoryId = repositoryId
        self.activeGoalRef = activeGoalRef
        self.goalId = goalId
        self.goalVersionId = goalVersionId
        self.goalRepoBindingId = goalRepoBindingId
        self.authorityRevision = authorityRevision
        self.endpointIdentity = endpointIdentity
        self.managedRuntime = managedRuntime
        self.repositoryBindings = repositoryBindings
    }
}
