import CryptoKit
import Foundation

/// The URL carrier is deliberately separate from the Cloud Genesis request.
/// Nothing in this value is an authority claim or a credential.
let genesisAdmissionIntentVersion = 1
let genesisAdmissionIntentKind = "planloop.genesis-admission-intent"
let genesisAdmissionIntentMaxBytes = 16 * 1024
let genesisAdmissionIntentMaxLifetime: TimeInterval = 24 * 60 * 60

struct GenesisAdmissionRepositoryClaim: Codable, Equatable, Sendable {
    let repositoryAlias: String
    let canonicalRemoteIdentity: String
    let branch: String
    let inheritedHead: String
    let inheritedStatusDigest: String
}

struct GenesisAdmissionIntent: Codable, Equatable, Sendable {
    let version: Int
    let kind: String
    let messageId: String
    let correlationId: String
    let idempotencyKey: String
    let issuedAt: String
    let expiresAt: String
    let goalRef: String
    let goalContractPayload: GenesisGoalContractPayload
    let contractSchemaVersion: Int
    let repositoryClaim: GenesisAdmissionRepositoryClaim

    init(
        messageId: String,
        correlationId: String,
        idempotencyKey: String,
        issuedAt: String,
        expiresAt: String,
        goalRef: String,
        goalContractPayload: GenesisGoalContractPayload,
        contractSchemaVersion: Int,
        repositoryClaim: GenesisAdmissionRepositoryClaim,
        version: Int = genesisAdmissionIntentVersion,
        kind: String = genesisAdmissionIntentKind,
    ) {
        self.version = version
        self.kind = kind
        self.messageId = messageId
        self.correlationId = correlationId
        self.idempotencyKey = idempotencyKey
        self.issuedAt = issuedAt
        self.expiresAt = expiresAt
        self.goalRef = goalRef
        self.goalContractPayload = goalContractPayload
        self.contractSchemaVersion = contractSchemaVersion
        self.repositoryClaim = repositoryClaim
    }
}

enum GenesisAdmissionCarrierError: LocalizedError, Equatable {
    case invalidScheme
    case invalidHost
    case invalidPath
    case invalidQuery
    case malformedPayload
    case unsupportedIntent
    case expired
    case lifetimeInvalid
    case oversized
    case unknownField(String)
    case invalidField(String)
    case repositoryClaimMismatch(String)
    case replayConflict
    case replayLedgerFull

    var errorDescription: String? {
        switch self {
        case .invalidScheme: return "Genesis deep-link scheme 無效"
        case .invalidHost: return "Genesis deep-link host 無效"
        case .invalidPath: return "Genesis deep-link path 無效"
        case .invalidQuery: return "Genesis deep-link query 必須只有一份 intent"
        case .malformedPayload: return "Genesis intent payload 無法解析"
        case .unsupportedIntent: return "Genesis intent 版本或 kind 不受支援"
        case .expired: return "工程目標確認卡已過期。請從原工作重新開啟確認卡。"
        case .lifetimeInvalid: return "Genesis intent 有效期無效"
        case .oversized: return "Genesis intent 超過 bounded carrier 大小"
        case let .unknownField(field): return "Genesis intent 含未知欄位：\(field)"
        case let .invalidField(field): return "Genesis intent 欄位無效：\(field)"
        case let .repositoryClaimMismatch(field): return "Repo claim 與 Desktop fresh evidence 不一致：\(field)"
        case .replayConflict: return "同一 idempotency key 對應了不同 Genesis intent"
        case .replayLedgerFull: return "Genesis intent replay ledger 已達 bounded 上限"
        }
    }
}

enum GenesisAdmissionIntentCanonicalizer {
    static func canonicalBytes(for intent: GenesisAdmissionIntent) throws -> Data {
        try GenesisCanonicalJSON.canonicalBytes(for: intent) { _ in }
    }

    static func digest(for intent: GenesisAdmissionIntent) throws -> String {
        SHA256.hash(data: try canonicalBytes(for: intent)).map { String(format: "%02x", $0) }.joined()
    }

    static func base64URL(for intent: GenesisAdmissionIntent) throws -> String {
        let data = try canonicalBytes(for: intent)
        guard data.count <= genesisAdmissionIntentMaxBytes else { throw GenesisAdmissionCarrierError.oversized }
        return data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .trimmingCharacters(in: CharacterSet(charactersIn: "="))
    }
}

struct PendingGenesisAdmission: Equatable, Sendable {
    let intent: GenesisAdmissionIntent
    let intentDigest: String
}

/// Strict deep-link receiver. It only creates a pending value; it never calls
/// Cloud and never turns a PM message into trusted authority.
final class GenesisAdmissionDeepLinkReceiver: @unchecked Sendable {
    private struct ReplayEntry {
        let digest: String
        let expiresAt: Date
    }

    private static let maximumReplayEntries = 256
    private let now: @Sendable () -> Date
    private let lock = NSLock()
    private var replayEntries: [String: ReplayEntry] = [:]

    init(now: @escaping @Sendable () -> Date = { Date() }) { self.now = now }

    func receive(_ url: URL) throws -> PendingGenesisAdmission {
        guard url.scheme?.lowercased() == "planloop" else { throw GenesisAdmissionCarrierError.invalidScheme }
        guard url.host?.lowercased() == "genesis", url.user == nil, url.password == nil, url.port == nil else { throw GenesisAdmissionCarrierError.invalidHost }
        guard url.path == "/admit", url.fragment == nil else { throw GenesisAdmissionCarrierError.invalidPath }
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false), components.queryItems?.count == 1,
              let item = components.queryItems?.first, item.name == "intent", let encoded = item.value else { throw GenesisAdmissionCarrierError.invalidQuery }
        let data = try decodeBase64URL(encoded)
        guard data.count <= genesisAdmissionIntentMaxBytes else { throw GenesisAdmissionCarrierError.oversized }
        let currentTime = now()
        let intent = try parse(data, now: currentTime)
        let digest = try GenesisAdmissionIntentCanonicalizer.digest(for: intent)
        guard let expiresAt = parseTimestamp(intent.expiresAt) else { throw GenesisAdmissionCarrierError.malformedPayload }
        lock.lock()
        defer { lock.unlock() }
        replayEntries = replayEntries.filter { $0.value.expiresAt > currentTime }
        if let previous = replayEntries[intent.idempotencyKey] {
            guard previous.digest == digest else { throw GenesisAdmissionCarrierError.replayConflict }
            return PendingGenesisAdmission(intent: intent, intentDigest: digest)
        }
        guard replayEntries.count < Self.maximumReplayEntries else { throw GenesisAdmissionCarrierError.replayLedgerFull }
        replayEntries[intent.idempotencyKey] = ReplayEntry(digest: digest, expiresAt: expiresAt)
        return PendingGenesisAdmission(intent: intent, intentDigest: digest)
    }

    static func compareRepositoryClaim(_ intent: GenesisAdmissionIntent, against trusted: GenesisAdmissionRepositoryClaim) throws {
        guard intent.repositoryClaim.repositoryAlias == trusted.repositoryAlias else { throw GenesisAdmissionCarrierError.repositoryClaimMismatch("repositoryAlias") }
        guard intent.repositoryClaim.canonicalRemoteIdentity == trusted.canonicalRemoteIdentity else { throw GenesisAdmissionCarrierError.repositoryClaimMismatch("canonicalRemoteIdentity") }
        guard intent.repositoryClaim.branch == trusted.branch else { throw GenesisAdmissionCarrierError.repositoryClaimMismatch("branch") }
        guard intent.repositoryClaim.inheritedHead == trusted.inheritedHead else { throw GenesisAdmissionCarrierError.repositoryClaimMismatch("inheritedHead") }
        guard intent.repositoryClaim.inheritedStatusDigest == trusted.inheritedStatusDigest else { throw GenesisAdmissionCarrierError.repositoryClaimMismatch("inheritedStatusDigest") }
    }

    private func parse(_ data: Data, now: Date) throws -> GenesisAdmissionIntent {
        guard let object = try? JSONSerialization.jsonObject(with: data) else { throw GenesisAdmissionCarrierError.malformedPayload }
        try validate(object)
        guard let intent = try? JSONDecoder().decode(GenesisAdmissionIntent.self, from: data) else { throw GenesisAdmissionCarrierError.malformedPayload }
        guard intent.version == genesisAdmissionIntentVersion, intent.kind == genesisAdmissionIntentKind else { throw GenesisAdmissionCarrierError.unsupportedIntent }
        guard intent.contractSchemaVersion == intent.goalContractPayload.schemaVersion,
              intent.goalContractPayload.isValidForSubmission else {
            throw GenesisAdmissionCarrierError.invalidField("goalContractPayload")
        }
        guard let issued = parseTimestamp(intent.issuedAt), let expires = parseTimestamp(intent.expiresAt), expires > issued,
              expires.timeIntervalSince(issued) <= genesisAdmissionIntentMaxLifetime else { throw GenesisAdmissionCarrierError.lifetimeInvalid }
        guard expires > now else { throw GenesisAdmissionCarrierError.expired }
        guard data.count <= genesisAdmissionIntentMaxBytes else { throw GenesisAdmissionCarrierError.oversized }
        return intent
    }

    private func validate(_ value: Any) throws {
        guard let root = value as? [String: Any] else { throw GenesisAdmissionCarrierError.malformedPayload }
        try exact(root, ["version", "kind", "messageId", "correlationId", "idempotencyKey", "issuedAt", "expiresAt", "goalRef", "goalContractPayload", "contractSchemaVersion", "repositoryClaim"])
        guard root["version"] as? Int == genesisAdmissionIntentVersion, root["kind"] as? String == genesisAdmissionIntentKind else { throw GenesisAdmissionCarrierError.unsupportedIntent }
        for field in ["messageId", "correlationId", "idempotencyKey"] {
            try boundedText(root[field], field, maximum: 128)
            guard let identifier = root[field] as? String,
                  identifier.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$", options: .regularExpression) != nil else {
                throw GenesisAdmissionCarrierError.invalidField(field)
            }
        }
        for field in ["issuedAt", "expiresAt"] { try boundedText(root[field], field, maximum: 64) }
        try boundedText(root["goalRef"], "goalRef", maximum: 256)
        guard let schema = root["contractSchemaVersion"] as? Int, [1, 2].contains(schema) else { throw GenesisAdmissionCarrierError.invalidField("contractSchemaVersion") }
        guard let claim = root["repositoryClaim"] as? [String: Any] else { throw GenesisAdmissionCarrierError.invalidField("repositoryClaim") }
        try exact(claim, ["repositoryAlias", "canonicalRemoteIdentity", "branch", "inheritedHead", "inheritedStatusDigest"])
        try boundedText(claim["repositoryAlias"], "repositoryClaim.repositoryAlias", maximum: 64)
        guard let repositoryAlias = claim["repositoryAlias"] as? String,
              repositoryAlias.range(of: "^[a-z0-9][a-z0-9._-]{0,63}$", options: .regularExpression) != nil else {
            throw GenesisAdmissionCarrierError.invalidField("repositoryClaim.repositoryAlias")
        }
        try boundedText(claim["canonicalRemoteIdentity"], "repositoryClaim.canonicalRemoteIdentity", maximum: 2048)
        try boundedText(claim["branch"], "repositoryClaim.branch", maximum: 255)
        try boundedText(claim["inheritedHead"], "repositoryClaim.inheritedHead", maximum: 256)
        guard let digest = claim["inheritedStatusDigest"] as? String, digest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else { throw GenesisAdmissionCarrierError.invalidField("repositoryClaim.inheritedStatusDigest") }
        if schema == 1 { try validateContract(root["goalContractPayload"]) }
    }

    private func validateContract(_ value: Any?) throws {
        guard let contract = value as? [String: Any] else { throw GenesisAdmissionCarrierError.invalidField("goalContractPayload") }
        try exact(contract, ["objective", "acceptanceCriteria", "constraints", "nonGoals", "stopConditions", "verificationPolicy"])
        try boundedText(contract["objective"], "goalContractPayload.objective", maximum: 4096)
        guard let criteria = contract["acceptanceCriteria"] as? [[String: Any]] else { throw GenesisAdmissionCarrierError.invalidField("goalContractPayload.acceptanceCriteria") }
        for criterion in criteria {
            try exact(criterion, ["criterionId", "description", "required", "verification"])
            try boundedText(criterion["criterionId"], "criterionId", maximum: 256)
            try boundedText(criterion["description"], "description", maximum: 4096)
            guard criterion["required"] is Bool, let verification = criterion["verification"] as? [String: Any] else { throw GenesisAdmissionCarrierError.invalidField("acceptanceCriteria") }
            try exact(verification, ["verifierId", "verifierVersion", "verifierPolicyVersion", "typedParameters", "expectedResult", "freeFormCommand"])
            try boundedText(verification["verifierId"], "verifierId", maximum: 256)
            try boundedText(verification["verifierVersion"], "verifierVersion", maximum: 256)
            try boundedText(verification["verifierPolicyVersion"], "verifierPolicyVersion", maximum: 256)
            guard verification["typedParameters"] is [String: Any], verification["expectedResult"] is [String: Any], verification["freeFormCommand"] as? Bool == false else { throw GenesisAdmissionCarrierError.invalidField("verification") }
        }
        guard contract["constraints"] is [String], contract["nonGoals"] is [String], contract["stopConditions"] is [String], contract["verificationPolicy"] is [String: Any] else { throw GenesisAdmissionCarrierError.invalidField("goalContractPayload") }
    }

    private func exact(_ value: [String: Any], _ keys: [String]) throws {
        let allowed = Set(keys)
        if let unexpected = value.keys.first(where: { !allowed.contains($0) }) { throw GenesisAdmissionCarrierError.unknownField(unexpected) }
        if keys.contains(where: { value[$0] == nil }) { throw GenesisAdmissionCarrierError.malformedPayload }
    }

    private func boundedText(_ value: Any?, _ field: String, maximum: Int) throws {
        guard let text = value as? String, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, text.count <= maximum,
              !text.unicodeScalars.contains(where: { $0.value < 32 || $0.value == 127 }) else { throw GenesisAdmissionCarrierError.invalidField(field) }
    }

    private func parseTimestamp(_ value: String) -> Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.date(from: value) ?? ISO8601DateFormatter().date(from: value)
    }

    private func decodeBase64URL(_ value: String) throws -> Data {
        guard value.range(of: "^[A-Za-z0-9_-]+$", options: .regularExpression) != nil else { throw GenesisAdmissionCarrierError.malformedPayload }
        var encoded = value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        encoded += String(repeating: "=", count: (4 - encoded.count % 4) % 4)
        guard let data = Data(base64Encoded: encoded) else { throw GenesisAdmissionCarrierError.malformedPayload }
        return data
    }
}
