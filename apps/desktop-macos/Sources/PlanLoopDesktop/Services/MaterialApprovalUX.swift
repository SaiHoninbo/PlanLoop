import Foundation

/// Product-facing projection of the existing material-authorization contract.
///
/// This type is deliberately not an authority store. The event must come from
/// an authoritative Cloud reader and the approve action must go through the
/// injected authoritative adapter. Desktop only renders the request and
/// verifies the exact readback before dismissing the card.
enum MaterialApprovalOperation: String, Codable, CaseIterable, Sendable {
    case push = "PUSH"
    case pullRequest = "PR"
    case merge = "MERGE"
    case release = "RELEASE"
    case deploy = "DEPLOY"
    case productionMutation = "PRODUCTION_MUTATION"
    case productionDatabaseMutation = "PRODUCTION_DB_MUTATION"
    case schemaMigration = "SCHEMA_MIGRATION"
    case secretAccess = "SECRET_ACCESS"
    case externalInfrastructureMutation = "EXTERNAL_INFRASTRUCTURE_MUTATION"
    case cloudflareTunnelDNSMutation = "CLOUDFLARE_TUNNEL_DNS_MUTATION"
    case newAuthorityScope = "NEW_AUTHORITY_SCOPE"
    case newCapabilityAuthority = "NEW_CAPABILITY_AUTHORITY"
    case privilegedSystemIntegration = "PRIVILEGED_SYSTEM_INTEGRATION"
    case trustedOperatorRuntimeProvisioning = "TRUSTED_OPERATOR_RUNTIME_PROVISIONING"
    case nativeAccountActivation = "NATIVE_ACCOUNT_ACTIVATION"
    case passwordCredentialMaterialization = "PASSWORD_CREDENTIAL_MATERIALIZATION"

    var title: String {
        switch self {
        case .push: return "推送程式碼"
        case .pullRequest: return "建立 Pull Request"
        case .merge: return "合併程式碼"
        case .release: return "發佈版本"
        case .productionMutation: return "修改正式資料"
        case .productionDatabaseMutation: return "修改正式資料庫"
        case .secretAccess: return "存取受控 secret"
        case .externalInfrastructureMutation: return "修改外部基礎設施"
        case .cloudflareTunnelDNSMutation: return "修改 Cloudflare / DNS"
        case .newAuthorityScope: return "擴大授權範圍"
        case .newCapabilityAuthority: return "新增 capability 授權"
        case .privilegedSystemIntegration: return "連接特權系統"
        case .trustedOperatorRuntimeProvisioning: return "建立一次性安全執行環境"
        case .nativeAccountActivation: return "啟用既有帳號登入"
        case .passwordCredentialMaterialization: return "啟用正式登入憑證"
        case .deploy: return "更新正式服務"
        case .schemaMigration: return "修改正式資料庫結構"
        }
    }

    var purpose: String {
        switch self {
        case .push: return "將這次核准範圍內的 commit 推送到遠端。"
        case .pullRequest: return "替這次核准範圍建立遠端 Pull Request。"
        case .merge: return "將已審核的變更合併到指定分支。"
        case .release: return "建立或更新指定版本的 release。"
        case .productionMutation: return "對指定正式資料執行受控變更。"
        case .productionDatabaseMutation: return "對指定正式資料庫資料執行受控變更。"
        case .secretAccess: return "使用這次核准範圍內的受控 secret。"
        case .externalInfrastructureMutation: return "對指定外部基礎設施執行受控變更。"
        case .cloudflareTunnelDNSMutation: return "更新指定 Cloudflare tunnel 或 DNS 設定。"
        case .newAuthorityScope: return "擴大這個 Goal 可使用的 authority scope。"
        case .newCapabilityAuthority: return "新增這個 Goal 的 capability authority。"
        case .privilegedSystemIntegration: return "連接需要額外權限的系統整合。"
        case .trustedOperatorRuntimeProvisioning:
            return "建立只用於這次受控流程的 ephemeral trusted operator runtime。"
        case .nativeAccountActivation:
            return "把既有 PlanLoop User 綁定到核准的 native identity。"
        case .passwordCredentialMaterialization:
            return "為既有帳號建立正式登入所需的 credential。"
        case .deploy:
            return "將已驗證的版本更新到正式 Cloud。"
        case .schemaMigration:
            return "依照核准的 migration 計畫更新正式資料庫結構。"
        }
    }

    var impact: String {
        switch self {
        case .push, .pullRequest, .merge, .release:
            return "會改變遠端 Git 狀態；只包含這次核准的 repository 與 target。"
        case .productionMutation, .productionDatabaseMutation:
            return "會改變正式環境資料；只包含這次核准的 target 與 scope。"
        case .secretAccess:
            return "可能讓受控 runtime 使用指定 secret；不會在 UI 顯示 secret 內容。"
        case .externalInfrastructureMutation, .cloudflareTunnelDNSMutation:
            return "會改變外部連線或基礎設施；可能影響服務可用性。"
        case .newAuthorityScope, .newCapabilityAuthority, .privilegedSystemIntegration:
            return "會改變這個 Goal 的權限邊界；後續操作仍須符合 exact grant。"
        case .trustedOperatorRuntimeProvisioning:
            return "不會重啟正式服務、不會修改資料庫結構；流程完成後會自動移除。"
        case .nativeAccountActivation:
            return "只會影響指定的既有帳號 identity 綁定，不建立新 User 或 Membership。"
        case .passwordCredentialMaterialization:
            return "會寫入指定既有帳號的登入 credential，並保留既有 authority chain。"
        case .deploy:
            return "可能造成短暫服務影響；只包含這次核准的版本與目標。"
        case .schemaMigration:
            return "可能改變資料庫結構與相容性；需要明確 migration 與 rollback 說明。"
        }
    }

    var interruption: String {
        switch self {
        case .push, .pullRequest, .merge, .release, .productionMutation, .productionDatabaseMutation, .secretAccess, .newAuthorityScope, .newCapabilityAuthority:
            return "不預期直接中斷正式服務"
        case .trustedOperatorRuntimeProvisioning, .nativeAccountActivation, .passwordCredentialMaterialization:
            return "不預期中斷正式服務"
        case .deploy, .externalInfrastructureMutation, .cloudflareTunnelDNSMutation, .privilegedSystemIntegration:
            return "可能有短暫服務影響"
        case .schemaMigration:
            return "依 migration 計畫而定"
        }
    }

    var reversibility: String {
        switch self {
        case .push, .pullRequest, .merge, .release:
            return "依 Git/release 流程的 revert 或 rollback 能力而定"
        case .productionMutation, .productionDatabaseMutation:
            return "依 target-specific rollback 或補償流程而定"
        case .secretAccess:
            return "可撤銷 runtime 使用權；不保證已完成的外部副作用可逆"
        case .externalInfrastructureMutation, .cloudflareTunnelDNSMutation:
            return "依外部系統的 rollback 能力而定"
        case .newAuthorityScope, .newCapabilityAuthority, .privilegedSystemIntegration:
            return "可由 authority lifecycle 撤銷"
        case .trustedOperatorRuntimeProvisioning:
            return "可復原：runtime 完成後自動移除"
        case .nativeAccountActivation:
            return "可由受控 identity 流程撤銷或重新綁定"
        case .passwordCredentialMaterialization:
            return "需透過 credential lifecycle 撤銷"
        case .deploy:
            return "依既有 release rollback 能力而定"
        case .schemaMigration:
            return "需查看 migration-specific rollback"
        }
    }
}

enum MaterialApprovalEventSource: String, Codable, Sendable {
    case cloudAuthoritative = "CLOUD_AUTHORITATIVE"
}

enum MaterialApprovalContractError: Error, Equatable, LocalizedError, Sendable {
    case invalidIdentifier(String)
    case invalidDigest(String)
    case unsupportedOperation(String)
    case invalidRevision
    case invalidTimestamp(String)
    case requestExpired
    case eventNotAuthoritative
    case readbackMismatch
    case approvalUnavailable
    case authorizationNotReusable

    var errorDescription: String? {
        switch self {
        case let .invalidIdentifier(field): return "Material approval \(field) 無效"
        case let .invalidDigest(field): return "Material approval \(field) 必須是 SHA-256 digest"
        case let .unsupportedOperation(operation): return "不支援的 material operation：\(operation)"
        case .invalidRevision: return "Material approval authority revision 無效"
        case let .invalidTimestamp(field): return "Material approval \(field) 時間無效"
        case .requestExpired: return "Material operation event 已過期"
        case .eventNotAuthoritative: return "Material approval event 不是 authoritative Cloud input"
        case .readbackMismatch: return "Material approval readback 與原始 request 不一致"
        case .approvalUnavailable: return "目前沒有可用的 authoritative approval path"
        case .authorizationNotReusable: return "既有 authorization 已失效，不能直接重用"
        }
    }
}

struct PendingMaterialOperationEvent: Codable, Equatable, Identifiable, Sendable {
    let eventId: String
    let organizationId: String
    let workspaceId: String
    let sessionId: String
    let deviceId: String
    let repositoryId: String
    let goalId: String
    let operation: MaterialApprovalOperation
    let scopeDigest: String
    let targetDigest: String
    let planDigest: String
    let authorityRevision: Int
    let targetDescription: String
    let scopeDescription: String
    let planDescription: String
    let createdAt: String
    let expiresAt: String
    let source: MaterialApprovalEventSource

    init(
        eventId: String,
        organizationId: String,
        workspaceId: String,
        sessionId: String,
        deviceId: String,
        repositoryId: String,
        goalId: String,
        operation: MaterialApprovalOperation,
        scopeDigest: String,
        targetDigest: String,
        planDigest: String,
        authorityRevision: Int,
        targetDescription: String,
        scopeDescription: String,
        planDescription: String,
        createdAt: String,
        expiresAt: String,
        source: MaterialApprovalEventSource = .cloudAuthoritative,
    ) throws {
        guard Self.isIdentifier(eventId) else { throw MaterialApprovalContractError.invalidIdentifier("eventId") }
        for (field, value) in [
            ("organizationId", organizationId), ("workspaceId", workspaceId), ("sessionId", sessionId),
            ("deviceId", deviceId), ("repositoryId", repositoryId), ("goalId", goalId),
        ] where !Self.isIdentifier(value) {
            throw MaterialApprovalContractError.invalidIdentifier(field)
        }
        guard Self.isDigest(scopeDigest) else { throw MaterialApprovalContractError.invalidDigest("scopeDigest") }
        guard Self.isDigest(targetDigest) else { throw MaterialApprovalContractError.invalidDigest("targetDigest") }
        guard Self.isDigest(planDigest) else { throw MaterialApprovalContractError.invalidDigest("planDigest") }
        guard authorityRevision >= 1 else { throw MaterialApprovalContractError.invalidRevision }
        guard Self.isTimestamp(createdAt) else { throw MaterialApprovalContractError.invalidTimestamp("createdAt") }
        guard let createdDate = Self.parseTimestamp(createdAt),
              let expiryDate = Self.parseTimestamp(expiresAt),
              expiryDate > createdDate,
              expiryDate.timeIntervalSince(createdDate) <= 300 else {
            throw MaterialApprovalContractError.invalidTimestamp("expiresAt")
        }
        for (field, value) in [
            ("targetDescription", targetDescription), ("scopeDescription", scopeDescription), ("planDescription", planDescription),
        ] where value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || value.count > 2_048 {
            throw MaterialApprovalContractError.invalidIdentifier(field)
        }
        guard source == .cloudAuthoritative else { throw MaterialApprovalContractError.eventNotAuthoritative }
        self.eventId = eventId
        self.organizationId = organizationId.lowercased()
        self.workspaceId = workspaceId.lowercased()
        self.sessionId = sessionId.lowercased()
        self.deviceId = deviceId.lowercased()
        self.repositoryId = repositoryId.lowercased()
        self.goalId = goalId
        self.operation = operation
        self.scopeDigest = scopeDigest.lowercased()
        self.targetDigest = targetDigest.lowercased()
        self.planDigest = planDigest.lowercased()
        self.authorityRevision = authorityRevision
        self.targetDescription = targetDescription
        self.scopeDescription = scopeDescription
        self.planDescription = planDescription
        self.createdAt = createdAt
        self.expiresAt = expiresAt
        self.source = source
    }

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case eventId, organizationId, workspaceId, sessionId, deviceId, repositoryId, goalId, operation,
             scopeDigest, targetDigest, planDigest, authorityRevision, targetDescription, scopeDescription,
             planDescription, createdAt, expiresAt, source
    }

    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let container = try decoder.container(keyedBy: CodingKeys.self)
        try self.init(
            eventId: container.decode(String.self, forKey: .eventId),
            organizationId: container.decode(String.self, forKey: .organizationId),
            workspaceId: container.decode(String.self, forKey: .workspaceId),
            sessionId: container.decode(String.self, forKey: .sessionId),
            deviceId: container.decode(String.self, forKey: .deviceId),
            repositoryId: container.decode(String.self, forKey: .repositoryId),
            goalId: container.decode(String.self, forKey: .goalId),
            operation: container.decode(MaterialApprovalOperation.self, forKey: .operation),
            scopeDigest: container.decode(String.self, forKey: .scopeDigest),
            targetDigest: container.decode(String.self, forKey: .targetDigest),
            planDigest: container.decode(String.self, forKey: .planDigest),
            authorityRevision: container.decode(Int.self, forKey: .authorityRevision),
            targetDescription: container.decode(String.self, forKey: .targetDescription),
            scopeDescription: container.decode(String.self, forKey: .scopeDescription),
            planDescription: container.decode(String.self, forKey: .planDescription),
            createdAt: container.decode(String.self, forKey: .createdAt),
            expiresAt: container.decode(String.self, forKey: .expiresAt),
            source: container.decode(MaterialApprovalEventSource.self, forKey: .source),
        )
    }

    var id: String { eventId }

    var card: MaterialApprovalCard { MaterialApprovalCard(event: self) }

    fileprivate static func isIdentifier(_ value: String) -> Bool {
        value.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$", options: .regularExpression) != nil
    }

    fileprivate static func isDigest(_ value: String) -> Bool {
        value.range(of: "^[a-fA-F0-9]{64}$", options: .regularExpression) != nil
    }

    fileprivate static func isTimestamp(_ value: String) -> Bool {
        parseTimestamp(value) != nil
    }

    fileprivate static func parseTimestamp(_ value: String) -> Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = formatter.date(from: value) { return date }
        formatter.formatOptions = [.withInternetDateTime]
        return formatter.date(from: value)
    }
}

struct MaterialApprovalTechnicalDetails: Equatable, Sendable {
    let approvalRef: String?
    let workspaceId: String
    let sessionId: String
    let deviceId: String
    let repositoryId: String
    let goalId: String
    let operation: String
    let scopeDigest: String
    let targetDigest: String?
    let planDigest: String?
    let authorityRevision: Int
    let eventId: String
    let targetDescription: String
    let scopeDescription: String
    let planDescription: String
    let expiresAt: String?
}

struct MaterialApprovalCard: Equatable, Sendable {
    let title: String
    let purpose: String
    let impact: String
    let target: String
    let scope: String
    let plan: String
    let interruption: String
    let reversibility: String
    let duration: String
    let technicalDetails: MaterialApprovalTechnicalDetails

    init(event: PendingMaterialOperationEvent) {
        title = event.operation.title
        purpose = event.operation.purpose
        impact = event.operation.impact
        target = event.targetDescription
        scope = event.scopeDescription
        plan = event.planDescription
        interruption = event.operation.interruption
        reversibility = event.operation.reversibility
        duration = "核准有效至：\(event.expiresAt)"
        technicalDetails = MaterialApprovalTechnicalDetails(
            approvalRef: nil,
            workspaceId: event.workspaceId,
            sessionId: event.sessionId,
            deviceId: event.deviceId,
            repositoryId: event.repositoryId,
            goalId: event.goalId,
            operation: event.operation.rawValue,
            scopeDigest: event.scopeDigest,
            targetDigest: event.targetDigest,
            planDigest: event.planDigest,
            authorityRevision: event.authorityRevision,
            eventId: event.eventId,
            targetDescription: event.targetDescription,
            scopeDescription: event.scopeDescription,
            planDescription: event.planDescription,
            expiresAt: event.expiresAt,
        )
    }
}

enum MaterialAuthorizationStatus: String, Codable, Sendable {
    case active = "ACTIVE"
    case consumed = "CONSUMED"
    case expired = "EXPIRED"
    case revoked = "REVOKED"
}

/// Readback returned by the authoritative adapter. Desktop accepts it only
/// when all exact request bindings match; it never fabricates this record.
struct MaterialAuthorizationReadback: Codable, Equatable, Sendable {
    let contractVersion: Int
    let approvalRef: String
    let goalId: String
    let operation: MaterialApprovalOperation
    let scopeDigest: String
    let targetDigest: String?
    let planDigest: String?
    let authorityRevision: Int
    let approvedAt: String
    let expiresAt: String?
    let status: MaterialAuthorizationStatus
    let replayPolicy: OwnerCapabilityProtocolV1.MaterialAuthorizationGrant.ReplayPolicy

    func matches(_ event: PendingMaterialOperationEvent) -> Bool {
        contractVersion == 1
            && replayPolicy == .singleUse
            && approvalRef == event.eventId
            && goalId == event.goalId
            && expiresAt == event.expiresAt
            && operation == event.operation
            && scopeDigest.caseInsensitiveCompare(event.scopeDigest) == .orderedSame
            && targetDigest?.lowercased() == event.targetDigest.lowercased()
            && planDigest?.lowercased() == event.planDigest.lowercased()
            && authorityRevision == event.authorityRevision
    }

    func isReusable(at date: Date = Date()) -> Bool {
        guard contractVersion == 1, replayPolicy == .singleUse, status == .active else { return false }
        guard let expiresAt else { return true }
        guard let expiry = PendingMaterialOperationEvent.parseTimestamp(expiresAt) else { return false }
        return expiry > date
    }
}

@MainActor
protocol MaterialApprovalAuthoritativeAdapter: AnyObject {
    func listPendingMaterialOperations() async throws -> [PendingMaterialOperationEvent]
    func requestMaterialOperation(_ proposal: MaterialOperationProposal) async throws -> PendingMaterialOperationEvent
    func approveMaterialOperation(_ event: PendingMaterialOperationEvent) async throws -> MaterialAuthorizationReadback
    func readMaterialAuthorization(for event: PendingMaterialOperationEvent) async throws -> MaterialAuthorizationReadback?
    func cancelMaterialOperation(_ event: PendingMaterialOperationEvent) async throws
    func revokeMaterialAuthorization(for event: PendingMaterialOperationEvent, reason: String) async throws -> MaterialAuthorizationReadback
}

struct MaterialOperationProposal: Codable, Equatable, Sendable {
    let operation: MaterialApprovalOperation
    let targetDescription: String
    let scopeDescription: String
    let planDescription: String
}

struct MaterialApprovalCloudContext: Equatable, Sendable {
    let organizationId: String
    let workspaceId: String
    let sessionId: String
    let deviceId: String
    let repositoryId: String
    let goalId: String
    let authorityRevision: Int
}

protocol DesktopMaterialApprovalCloudAPI: Sendable {
    func listPendingMaterialOperations(
        accessToken: String,
        context: MaterialApprovalCloudContext,
    ) async throws -> [PendingMaterialOperationEvent]
    func createPendingMaterialOperation(
        accessToken: String,
        context: MaterialApprovalCloudContext,
        proposal: MaterialOperationProposal,
    ) async throws -> PendingMaterialOperationEvent
    func approveMaterialOperation(
        accessToken: String,
        context: MaterialApprovalCloudContext,
        event: PendingMaterialOperationEvent,
    ) async throws -> OwnerCapabilityProtocolV1.MaterialAuthorizationGrant
    func readMaterialAuthorization(
        accessToken: String,
        context: MaterialApprovalCloudContext,
        event: PendingMaterialOperationEvent,
    ) async throws -> OwnerCapabilityProtocolV1.MaterialAuthorizationGrant?
    func cancelMaterialOperation(
        accessToken: String,
        context: MaterialApprovalCloudContext,
        event: PendingMaterialOperationEvent,
    ) async throws
    func revokeMaterialAuthorization(
        accessToken: String,
        context: MaterialApprovalCloudContext,
        event: PendingMaterialOperationEvent,
        reason: String,
    ) async throws -> OwnerCapabilityProtocolV1.MaterialAuthorizationGrant
}

extension MaterialApprovalAuthoritativeAdapter {
    func listPendingMaterialOperations() async throws -> [PendingMaterialOperationEvent] { [] }
    func requestMaterialOperation(_: MaterialOperationProposal) async throws -> PendingMaterialOperationEvent {
        throw MaterialApprovalContractError.approvalUnavailable
    }
    func cancelMaterialOperation(_: PendingMaterialOperationEvent) async throws {
        throw MaterialApprovalContractError.approvalUnavailable
    }
    func revokeMaterialAuthorization(for _: PendingMaterialOperationEvent, reason _: String) async throws -> MaterialAuthorizationReadback {
        throw MaterialApprovalContractError.approvalUnavailable
    }
}

/// Safe default until a real Cloud authoritative endpoint is wired. It makes
/// the product lane visible without turning a local UI action into authority.
@MainActor
final class UnavailableMaterialApprovalAuthoritativeAdapter: MaterialApprovalAuthoritativeAdapter {
    func approveMaterialOperation(_: PendingMaterialOperationEvent) async throws -> MaterialAuthorizationReadback {
        throw MaterialApprovalContractError.approvalUnavailable
    }

    func readMaterialAuthorization(for _: PendingMaterialOperationEvent) async throws -> MaterialAuthorizationReadback? {
        nil
    }
}

enum MaterialApprovalUIState: Equatable, Sendable {
    case idle
    case pending
    case approving
    case approved
    case failed(String)
}
