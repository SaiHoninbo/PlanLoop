import CryptoKit
import Foundation
import Security

/// The only local identity used for the platform-bootstrap operator secret.
///
/// This scope is deliberately independent from the OAuth, device-signing, and
/// Cloudflare tunnel Keychain records.  It identifies a purpose-bound secret,
/// not a PlanLoop user, membership, Goal, or runtime authority.
struct PlatformBootstrapOperatorSecretScope: Equatable, Sendable {
    static let purpose = "PLATFORM_BOOTSTRAP_OPERATOR"
    static let environment = "production"
    static let keychainService = "com.planloop.desktop.operator"
    static let productionProjectId = "6a59dc909ae692d1d8d96d72"
    static let productionServiceId = "6a59ddf59ae692d1d8d96e60"
    static let productionCloudHost = "planloop.foodiebro.tech"
    /// One non-secret operation identity is frozen for the pending create-only
    /// material operation. It is never used as a secret or authorization token.
    static let pendingOperationId = "3ae3d203-57d6-4d16-92dc-2b1fee8c814c"

    let projectId: String
    let serviceId: String
    let operationId: String

    init(operationId: String) throws {
        let projectId = Self.productionProjectId
        let serviceId = Self.productionServiceId
        let operationId = operationId.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard Self.isSafeComponent(projectId), Self.isSafeComponent(serviceId), UUID(uuidString: operationId) != nil else {
            throw PlatformBootstrapOperatorSecretError.invalidScope
        }
        self.projectId = projectId
        self.serviceId = serviceId
        self.operationId = operationId
    }

    /// A deterministic, non-secret Keychain account identity.
    var keychainAccount: String {
        [Self.purpose, Self.environment, projectId, serviceId, operationId].joined(separator: "|")
    }

    /// Safe to retain in redacted evidence and local diagnostics.
    var custodyReference: String {
        "keychain://\(Self.keychainService)/\(keychainAccount)"
    }

    private static func isSafeComponent(_ value: String) -> Bool {
        value.range(of: "^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$", options: .regularExpression) != nil
    }
}

struct PlatformBootstrapOperatorOperation: Equatable, Sendable {
    let scope: PlatformBootstrapOperatorSecretScope

    init(operationId: String = PlatformBootstrapOperatorSecretScope.pendingOperationId) throws {
        scope = try PlatformBootstrapOperatorSecretScope(operationId: operationId)
    }

    var operationId: String { scope.operationId }
    var custodyReference: String { scope.custodyReference }
}

struct PlatformBootstrapOperatorSecretEvidence: Equatable, Sendable {
    let secretPresent: Bool
    let sha256: String
    let custodyReference: String
}

enum PlatformBootstrapOperatorSecretError: LocalizedError, Equatable {
    case invalidScope
    case alreadyPresent
    case notPresent
    case malformedStoredSecret
    case keychain(KeychainOperationDiagnostic)
    case randomGenerationFailed(OSStatus)

    var errorDescription: String? {
        switch self {
        case .invalidScope:
            return "Platform bootstrap secret scope 無效"
        case .alreadyPresent:
            return "Platform bootstrap secret 已存在；拒絕覆寫"
        case .notPresent:
            return "Platform bootstrap secret 不存在"
        case .malformedStoredSecret:
            return "Platform bootstrap secret 格式無效"
        case .keychain(let diagnostic):
            return "Platform bootstrap secret Keychain 操作失敗（operation: \(diagnostic.operation.rawValue), status: \(diagnostic.osStatus)）"
        case .randomGenerationFailed(let status):
            return "Platform bootstrap secret 隨機產生失敗（OSStatus: \(status)）"
        }
    }
}

/// Narrow custody boundary for the one operator-only bootstrap secret.
///
/// Callers receive only redacted evidence.  Raw secret access is restricted to
/// the closure boundary used by `CloudDeviceClient.admitPlatformBootstrap`.
protocol PlatformBootstrapOperatorSecretCustody: AnyObject, Sendable {
    var scope: PlatformBootstrapOperatorSecretScope { get }

    func status() throws -> Bool
    func create() throws -> PlatformBootstrapOperatorSecretEvidence
    func digest() throws -> String

    /// The result type is fixed to the existing bootstrap readback so this
    /// boundary cannot be used as a generic secret getter by supported callers.
    func withSecret(
        _ operation: @escaping @Sendable (String) async throws -> PlatformBootstrapReadback,
    ) async throws -> PlatformBootstrapReadback

    /// Separate fixed-scope readback boundary for pre-graph eligibility. It
    /// cannot be used to return the raw secret or an arbitrary response type.
    func withSecretForEligibility(
        _ operation: @escaping @Sendable (String) async throws -> FirstUserEligibilityReadback,
    ) async throws -> FirstUserEligibilityReadback
}

/// macOS Keychain-backed operator custody.  This adapter is deliberately
/// create-only: a pre-existing item is a hard stop, so it cannot silently
/// rotate or replace an operator secret.  The Keychain is local custody only;
/// Cloud remains the authority for identity, membership, and bootstrap state.
final class KeychainPlatformBootstrapOperatorSecretCustody: PlatformBootstrapOperatorSecretCustody, @unchecked Sendable {
    private static let secretByteCount = 32
    private static let secretPattern = "^[A-Za-z0-9_-]{43}$"
    private static let localizedReason = "PlanLoop Desktop needs access to the platform bootstrap operator secret for the approved bootstrap operation."

    let scope: PlatformBootstrapOperatorSecretScope
    private let security: any KeychainSecurityAPI
    private let executor: any KeychainAsyncExecutor

    init(
        scope: PlatformBootstrapOperatorSecretScope,
        security: any KeychainSecurityAPI = SystemKeychainSecurityAPI(),
        executor: any KeychainAsyncExecutor = DetachedKeychainExecutor(),
    ) {
        self.scope = scope
        self.security = security
        self.executor = executor
    }

    func status() throws -> Bool {
        let result = security.copy(
            service: PlatformBootstrapOperatorSecretScope.keychainService,
            account: scope.keychainAccount,
            authenticationContext: nil,
        )
        if result.status == errSecItemNotFound { return false }
        guard result.status == errSecSuccess, result.data != nil else {
            throw keychainError(.copy, status: result.status)
        }
        return true
    }

    func create() throws -> PlatformBootstrapOperatorSecretEvidence {
        let existing = security.copy(
            service: PlatformBootstrapOperatorSecretScope.keychainService,
            account: scope.keychainAccount,
            authenticationContext: nil,
        )
        if existing.status == errSecSuccess, existing.data != nil {
            throw PlatformBootstrapOperatorSecretError.alreadyPresent
        }
        guard existing.status == errSecItemNotFound else {
            throw keychainError(.copy, status: existing.status)
        }

        var encodedData = try generateSecretData()
        defer { wipe(&encodedData) }
        let digest = Self.sha256Hex(encodedData)
        let addStatus = security.add(
            data: encodedData,
            service: PlatformBootstrapOperatorSecretScope.keychainService,
            account: scope.keychainAccount,
            authenticationContext: nil,
        )
        if addStatus == errSecDuplicateItem {
            throw PlatformBootstrapOperatorSecretError.alreadyPresent
        }
        guard addStatus == errSecSuccess else {
            throw keychainError(.add, status: addStatus)
        }
        return PlatformBootstrapOperatorSecretEvidence(
            secretPresent: true,
            sha256: digest,
            custodyReference: scope.custodyReference,
        )
    }

    func digest() throws -> String {
        var secretData = try loadSecretData(authenticationContext: nil)
        defer { wipe(&secretData) }
        return Self.sha256Hex(secretData)
    }

    func withSecret(
        _ operation: @escaping @Sendable (String) async throws -> PlatformBootstrapReadback,
    ) async throws -> PlatformBootstrapReadback {
        var secretData = try await executor.execute { [self] in
            try loadSecretData(authenticationContext: KeychainAuthenticationContext(localizedReason: Self.localizedReason))
        }
        defer { wipe(&secretData) }
        guard let secret = String(data: secretData, encoding: .utf8), Self.isTransportSafe(secret) else {
            throw PlatformBootstrapOperatorSecretError.malformedStoredSecret
        }
        return try await operation(secret)
    }

    func withSecretForEligibility(
        _ operation: @escaping @Sendable (String) async throws -> FirstUserEligibilityReadback,
    ) async throws -> FirstUserEligibilityReadback {
        var secretData = try await executor.execute { [self] in
            try loadSecretData(authenticationContext: KeychainAuthenticationContext(localizedReason: Self.localizedReason))
        }
        defer { wipe(&secretData) }
        guard let secret = String(data: secretData, encoding: .utf8), Self.isTransportSafe(secret) else {
            throw PlatformBootstrapOperatorSecretError.malformedStoredSecret
        }
        return try await operation(secret)
    }

    private func loadSecretData(authenticationContext: KeychainAuthenticationContext?) throws -> Data {
        let result = security.copy(
            service: PlatformBootstrapOperatorSecretScope.keychainService,
            account: scope.keychainAccount,
            authenticationContext: authenticationContext,
        )
        if result.status == errSecItemNotFound { throw PlatformBootstrapOperatorSecretError.notPresent }
        guard result.status == errSecSuccess, var data = result.data else {
            throw keychainError(.copy, status: result.status)
        }
        guard Self.isTransportSafe(data) else {
            wipe(&data)
            throw PlatformBootstrapOperatorSecretError.malformedStoredSecret
        }
        return data
    }

    private func generateSecretData() throws -> Data {
        var randomBytes = [UInt8](repeating: 0, count: Self.secretByteCount)
        let status = randomBytes.withUnsafeMutableBytes { buffer in
            SecRandomCopyBytes(kSecRandomDefault, buffer.count, buffer.baseAddress!)
        }
        guard status == errSecSuccess else { throw PlatformBootstrapOperatorSecretError.randomGenerationFailed(status) }
        defer { randomBytes.resetBytes(in: randomBytes.indices) }
        var raw = Data(randomBytes)
        defer { raw.resetBytes(in: raw.indices) }
        let encoded = raw.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
        guard Self.isTransportSafe(encoded) else { throw PlatformBootstrapOperatorSecretError.malformedStoredSecret }
        return Data(encoded.utf8)
    }

    private static func isTransportSafe(_ data: Data) -> Bool {
        guard let value = String(data: data, encoding: .utf8) else { return false }
        return isTransportSafe(value)
    }

    private static func isTransportSafe(_ value: String) -> Bool {
        value.range(of: secretPattern, options: .regularExpression) != nil
    }

    private static func sha256Hex(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    private func keychainError(_ operation: KeychainOperation, status: OSStatus) -> PlatformBootstrapOperatorSecretError {
        let message = (SecCopyErrorMessageString(status, nil) as String?)?
            .replacingOccurrences(of: "\n", with: " ")
            .prefix(160)
            .description ?? "unavailable"
        return .keychain(KeychainOperationDiagnostic(
            operation: operation,
            service: PlatformBootstrapOperatorSecretScope.keychainService,
            account: scope.keychainAccount,
            osStatus: status,
            securityMessage: message,
        ))
    }

    private func wipe(_ data: inout Data) {
        data.resetBytes(in: data.indices)
    }
}

struct PlatformBootstrapOperatorSecretStatus: Equatable, Sendable {
    let secretPresent: Bool
    let sha256: String?
    let custodyReference: String
}

/// Bounded operator surface.  It exposes status/create/digest and the direct
/// bootstrap use operation only; there is deliberately no raw-secret getter.
final class PlatformBootstrapOperator: @unchecked Sendable {
    private let custody: any PlatformBootstrapOperatorSecretCustody
    private let cloud: CloudDeviceClient

    init(custody: any PlatformBootstrapOperatorSecretCustody, cloud: CloudDeviceClient) {
        self.custody = custody
        self.cloud = cloud
    }

    func status() throws -> PlatformBootstrapOperatorSecretStatus {
        let present = try custody.status()
        return PlatformBootstrapOperatorSecretStatus(
            secretPresent: present,
            sha256: present ? try custody.digest() : nil,
            custodyReference: custody.scope.custodyReference,
        )
    }

    func create() throws -> PlatformBootstrapOperatorSecretEvidence {
        try custody.create()
    }

    func digest() throws -> String {
        try custody.digest()
    }

    func bootstrapUse(
        accessToken: String,
        request: PlatformBootstrapRequest,
    ) async throws -> PlatformBootstrapReadback {
        try await cloud.admitPlatformBootstrap(accessToken: accessToken, request: request, custody: custody)
    }

    func readFirstUserEligibility() async throws -> FirstUserEligibilityReadback {
        try await cloud.readFirstUserEligibility(custody: custody)
    }
}

/// Exact local invocation surface for the bounded operator operations.
/// Raw secrets, bearer tokens, and arbitrary values are not accepted as
/// command-line arguments. Eligibility remains an in-process custody action:
/// the existing Keychain closure supplies the secret directly to the existing
/// CloudDeviceClient and returns only its redacted projection.
enum PlatformBootstrapOperatorInvocation {
    enum Action: String, Equatable, Sendable {
        case status
        case create
        case eligibility
    }

    enum InvocationError: LocalizedError, Equatable, Sendable {
        case malformedArguments
        case unsupportedAction
        case outputEncodingFailed

        var errorDescription: String? {
            switch self {
            case .malformedArguments:
                return "Platform bootstrap operator command 格式無效"
            case .unsupportedAction:
                return "Platform bootstrap operator 只允許 status、create 或 eligibility"
            case .outputEncodingFailed:
                return "Platform bootstrap operator evidence 無法編碼"
            }
        }
    }

    static let commandFlag = "--planloop-platform-bootstrap-operator"

    static func action(arguments: [String]) throws -> Action? {
        guard let flagIndex = arguments.firstIndex(of: commandFlag) else { return nil }
        guard arguments.count == flagIndex + 2 else {
            throw InvocationError.malformedArguments
        }
        guard let action = Action(rawValue: arguments[flagIndex + 1]) else {
            throw InvocationError.unsupportedAction
        }
        return action
    }

    static func execute<Custody: PlatformBootstrapOperatorSecretCustody>(
        _ action: Action,
        custody: Custody,
    ) async throws -> Data {
        switch action {
        case .status:
            return try encode(PlatformBootstrapOperatorInvocationEvidence(
                action: action.rawValue,
                operationId: custody.scope.operationId,
                custodyReference: custody.scope.custodyReference,
                secretPresent: try custody.status(),
                sha256: nil,
            ))
        case .create:
            let evidence = try custody.create()
            return try encode(PlatformBootstrapOperatorInvocationEvidence(
                action: action.rawValue,
                operationId: custody.scope.operationId,
                custodyReference: evidence.custodyReference,
                secretPresent: evidence.secretPresent,
                sha256: evidence.sha256,
            ))
        case .eligibility:
            let configuration = URLSessionConfiguration.ephemeral
            configuration.timeoutIntervalForRequest = 20
            configuration.timeoutIntervalForResource = 30
            let cloud = CloudDeviceClient(
                baseURL: URL(string: "https://planloop.foodiebro.tech")!,
                session: URLSession(configuration: configuration),
            )
            let readback = try await PlatformBootstrapOperator(custody: custody, cloud: cloud).readFirstUserEligibility()
            return try encode(FirstUserEligibilityInvocationEvidence(
                operationId: custody.scope.operationId,
                custodyReference: custody.scope.custodyReference,
                readback: readback,
            ))
        }
    }

    private static func encode<E: Encodable>(_ evidence: E) throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        do {
            return try encoder.encode(evidence)
        } catch {
            throw InvocationError.outputEncodingFailed
        }
    }
}

private struct PlatformBootstrapOperatorInvocationEvidence: Encodable, Equatable, Sendable {
    let action: String
    let operationId: String
    let custodyReference: String
    let secretPresent: Bool
    let sha256: String?
}

private struct FirstUserEligibilityInvocationEvidence: Encodable, Equatable, Sendable {
    struct Target: Encodable, Equatable, Sendable {
        let organizationId: String
        let organizationSlug: String
        let workspaceSlug: String
    }

    struct Components: Encodable, Equatable, Sendable {
        let organization: String
        let workspace: String
        let providerBinding: String
        let platformGuard: String
        let bootstrapAudit: String
        let user: String
        let membership: String
    }

    struct GlobalRowCardinality: Encodable, Equatable, Sendable {
        let organizations: String
        let workspaces: String
        let providerBindings: String
        let users: String
        let memberships: String
    }

    let action = "eligibility"
    let operationId: String
    let custodyReference: String
    let schemaVersion: Int
    let scope: String
    let classification: String
    let target: Target
    let components: Components
    let globalRowCardinality: GlobalRowCardinality
    let reasonCodes: [String]
    let writesPerformed: Int

    init(
        operationId: String,
        custodyReference: String,
        readback: FirstUserEligibilityReadback,
    ) {
        self.operationId = operationId
        self.custodyReference = custodyReference
        self.schemaVersion = readback.schemaVersion
        self.scope = readback.scope
        self.classification = readback.classification
        self.target = Target(
            organizationId: readback.target.organizationId,
            organizationSlug: readback.target.organizationSlug,
            workspaceSlug: readback.target.workspaceSlug,
        )
        self.components = Components(
            organization: readback.components.organization,
            workspace: readback.components.workspace,
            providerBinding: readback.components.providerBinding,
            platformGuard: readback.components.platformGuard,
            bootstrapAudit: readback.components.bootstrapAudit,
            user: readback.components.user,
            membership: readback.components.membership,
        )
        self.globalRowCardinality = GlobalRowCardinality(
            organizations: readback.globalRowCardinality.organizations,
            workspaces: readback.globalRowCardinality.workspaces,
            providerBindings: readback.globalRowCardinality.providerBindings,
            users: readback.globalRowCardinality.users,
            memberships: readback.globalRowCardinality.memberships,
        )
        self.reasonCodes = readback.reasonCodes
        self.writesPerformed = readback.writesPerformed
    }
}
