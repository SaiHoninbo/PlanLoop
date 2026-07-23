import Foundation

enum AuthoritySnapshotContractError: Error, Equatable, LocalizedError {
    case invalidShape
    case unsupportedVersion
    case invalidIdentifier
    case invalidPurpose
    case invalidRevision
    case invalidTimestamp
    case invalidSnapshot
    case expiredSnapshot

    var errorDescription: String? {
        switch self {
        case .invalidShape: return "authority snapshot 資料結構無效"
        case .unsupportedVersion: return "authority snapshot contract version 不支援"
        case .invalidIdentifier: return "authority snapshot identifier 無效"
        case .invalidPurpose: return "authority snapshot purpose 無效"
        case .invalidRevision: return "authority snapshot revision 無效"
        case .invalidTimestamp: return "authority snapshot timestamp 無效"
        case .invalidSnapshot: return "authority snapshot 回應無效"
        case .expiredSnapshot: return "authority snapshot 已過期"
        }
    }
}

enum AuthoritySnapshotPurpose: String, Codable, CaseIterable, Equatable, Hashable, Sendable {
    case planIdentityVerify = "PLAN_IDENTITY_VERIFY"
    case handoffCompile = "HANDOFF_COMPILE"
    case handoffConsume = "HANDOFF_CONSUME"
    case executionGate = "EXECUTION_GATE"
    case closureIntake = "CLOSURE_INTAKE"
}

enum AuthoritySnapshotKind: String, Codable, Equatable, Hashable, Sendable {
    case activeAuthority = "ACTIVE_AUTHORITY"
    case closureTombstone = "CLOSURE_TOMBSTONE"
}

enum AuthoritySnapshotSessionStatus: String, Codable, Equatable, Hashable, Sendable {
    case active = "ACTIVE"
    case closed = "CLOSED"
}

enum AuthoritySnapshotDeviceStatus: String, Codable, Equatable, Hashable, Sendable {
    case pending = "PENDING"
    case active = "ACTIVE"
    case inactive = "INACTIVE"
    case revoked = "REVOKED"
}

enum AuthoritySnapshotClassificationReason: String, Codable, Equatable, Hashable, Sendable {
    case sessionClosed = "SESSION_CLOSED"
    case deviceInactive = "DEVICE_INACTIVE"
    case deviceRevoked = "DEVICE_REVOKED"
    case staleAuthorityRevision = "STALE_AUTHORITY_REVISION"
    case identityIncomplete = "IDENTITY_INCOMPLETE"
}

struct AuthoritySnapshotRequest: Codable, Equatable, Sendable {
    let snapshotRequestVersion: Int
    let deviceId: String
    let sessionId: String
    let requestId: String
    let runId: String
    let purpose: AuthoritySnapshotPurpose
    let expectedAuthorityRevision: Int?
    let issuedAt: String
    let nonce: String
    let httpMethod: String
    let requestPath: String
    let deviceKeySignature: String

    init(
        deviceId: String,
        sessionId: String,
        requestId: String,
        runId: String,
        purpose: AuthoritySnapshotPurpose,
        expectedAuthorityRevision: Int?,
        issuedAt: String,
        nonce: String,
        requestPath: String,
        deviceKeySignature: String,
    ) {
        self.snapshotRequestVersion = 1
        self.deviceId = deviceId
        self.sessionId = sessionId
        self.requestId = requestId
        self.runId = runId
        self.purpose = purpose
        self.expectedAuthorityRevision = expectedAuthorityRevision
        self.issuedAt = issuedAt
        self.nonce = nonce
        self.httpMethod = "POST"
        self.requestPath = requestPath
        self.deviceKeySignature = deviceKeySignature
    }

    private enum CodingKeys: String, CodingKey {
        case snapshotRequestVersion
        case deviceId
        case sessionId
        case requestId
        case runId
        case purpose
        case expectedAuthorityRevision
        case issuedAt
        case nonce
        case httpMethod
        case requestPath
        case deviceKeySignature
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(snapshotRequestVersion, forKey: .snapshotRequestVersion)
        try container.encode(deviceId, forKey: .deviceId)
        try container.encode(sessionId, forKey: .sessionId)
        try container.encode(requestId, forKey: .requestId)
        try container.encode(runId, forKey: .runId)
        try container.encode(purpose, forKey: .purpose)
        try container.encode(expectedAuthorityRevision, forKey: .expectedAuthorityRevision)
        try container.encode(issuedAt, forKey: .issuedAt)
        try container.encode(nonce, forKey: .nonce)
        try container.encode(httpMethod, forKey: .httpMethod)
        try container.encode(requestPath, forKey: .requestPath)
        try container.encode(deviceKeySignature, forKey: .deviceKeySignature)
    }
}

struct ActiveAuthoritySnapshot: Codable, Equatable, Sendable {
    let snapshotVersion: Int
    let snapshotKind: AuthoritySnapshotKind
    let requestId: String
    let runId: String
    let purpose: AuthoritySnapshotPurpose
    let sessionId: String
    let workspaceId: String
    let deviceId: String
    let projectId: String
    let repositoryId: String
    let activeGoalRef: String
    let authorityRevision: Int
    let expectedAuthorityRevision: Int?
    let sessionStatus: AuthoritySnapshotSessionStatus
    let deviceStatus: AuthoritySnapshotDeviceStatus
    let observedAt: String
    let expiresAt: String
    let classificationReasons: [AuthoritySnapshotClassificationReason]
}

struct ClosureTombstoneSnapshot: Codable, Equatable, Sendable {
    let snapshotVersion: Int
    let snapshotKind: AuthoritySnapshotKind
    let requestId: String
    let runId: String
    let purpose: AuthoritySnapshotPurpose
    let sessionId: String
    let workspaceId: String
    let deviceId: String
    let projectId: String?
    let repositoryId: String?
    let activeGoalRef: String?
    let authorityRevision: Int
    let expectedAuthorityRevision: Int?
    let sessionStatus: AuthoritySnapshotSessionStatus
    let deviceStatus: AuthoritySnapshotDeviceStatus
    let observedAt: String
    let expiresAt: String
    let classificationReasons: [AuthoritySnapshotClassificationReason]
    let authorityUsable: Bool
    let closureSuccessAuthorized: Bool
    let executionAuthorized: Bool
}

enum SessionAuthoritySnapshot: Encodable, Equatable, Sendable {
    case active(ActiveAuthoritySnapshot)
    case tombstone(ClosureTombstoneSnapshot)

    var snapshotKind: AuthoritySnapshotKind {
        switch self {
        case .active: return .activeAuthority
        case .tombstone: return .closureTombstone
        }
    }

    var requestId: String {
        switch self {
        case .active(let snapshot): return snapshot.requestId
        case .tombstone(let snapshot): return snapshot.requestId
        }
    }

    var runId: String {
        switch self {
        case .active(let snapshot): return snapshot.runId
        case .tombstone(let snapshot): return snapshot.runId
        }
    }

    var purpose: AuthoritySnapshotPurpose {
        switch self {
        case .active(let snapshot): return snapshot.purpose
        case .tombstone(let snapshot): return snapshot.purpose
        }
    }

    var sessionId: String {
        switch self {
        case .active(let snapshot): return snapshot.sessionId
        case .tombstone(let snapshot): return snapshot.sessionId
        }
    }

    var deviceId: String {
        switch self {
        case .active(let snapshot): return snapshot.deviceId
        case .tombstone(let snapshot): return snapshot.deviceId
        }
    }

    var expectedAuthorityRevision: Int? {
        switch self {
        case .active(let snapshot): return snapshot.expectedAuthorityRevision
        case .tombstone(let snapshot): return snapshot.expectedAuthorityRevision
        }
    }

    var expiresAt: String {
        switch self {
        case .active(let snapshot): return snapshot.expiresAt
        case .tombstone(let snapshot): return snapshot.expiresAt
        }
    }

    static func decodeStrict(_ data: Data) throws -> SessionAuthoritySnapshot {
        guard let object = try? JSONSerialization.jsonObject(with: data),
              let dictionary = object as? [String: Any],
              let kind = dictionary["snapshotKind"] as? String else {
            throw AuthoritySnapshotContractError.invalidShape
        }

        let commonKeys: Set<String> = [
            "snapshotVersion", "snapshotKind", "requestId", "runId", "purpose", "sessionId", "workspaceId", "deviceId",
            "projectId", "repositoryId", "activeGoalRef", "authorityRevision", "expectedAuthorityRevision", "sessionStatus",
            "deviceStatus", "observedAt", "expiresAt", "classificationReasons",
        ]
        let allowedKeys: Set<String>
        switch kind {
        case AuthoritySnapshotKind.activeAuthority.rawValue:
            allowedKeys = commonKeys
        case AuthoritySnapshotKind.closureTombstone.rawValue:
            allowedKeys = commonKeys.union(["authorityUsable", "closureSuccessAuthorized", "executionAuthorized"])
        default:
            throw AuthoritySnapshotContractError.invalidSnapshot
        }
        guard Set(dictionary.keys) == allowedKeys else { throw AuthoritySnapshotContractError.invalidShape }

        let decoder = JSONDecoder()
        switch kind {
        case AuthoritySnapshotKind.activeAuthority.rawValue:
            let snapshot = try decoder.decode(ActiveAuthoritySnapshot.self, from: data)
            try snapshot.validate()
            return .active(snapshot)
        case AuthoritySnapshotKind.closureTombstone.rawValue:
            let snapshot = try decoder.decode(ClosureTombstoneSnapshot.self, from: data)
            try snapshot.validate()
            return .tombstone(snapshot)
        default:
            throw AuthoritySnapshotContractError.invalidSnapshot
        }
    }

    func encode(to encoder: Encoder) throws {
        switch self {
        case .active(let snapshot): try snapshot.encode(to: encoder)
        case .tombstone(let snapshot): try snapshot.encode(to: encoder)
        }
    }
}

private let authorityIdentifierPattern = "^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$"
private let projectIdentifierPattern = "^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$"

private func validAuthorityIdentifier(_ value: String) -> Bool {
    value.range(of: authorityIdentifierPattern, options: .regularExpression) != nil
}

private func validProjectIdentifier(_ value: String) -> Bool {
    value.range(of: projectIdentifierPattern, options: .regularExpression) != nil
}

private func parseAuthorityTimestamp(_ value: String) throws -> Date {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    guard let date = formatter.date(from: value) else { throw AuthoritySnapshotContractError.invalidTimestamp }
    return date
}

private func validateCommon(
    snapshotVersion: Int,
    snapshotKind: AuthoritySnapshotKind,
    requestId: String,
    runId: String,
    purpose: AuthoritySnapshotPurpose,
    sessionId: String,
    workspaceId: String,
    deviceId: String,
    authorityRevision: Int,
    observedAt: String,
    expiresAt: String,
) throws {
    guard snapshotVersion == 1, snapshotKind == .activeAuthority || snapshotKind == .closureTombstone else { throw AuthoritySnapshotContractError.invalidSnapshot }
    guard validAuthorityIdentifier(requestId), validAuthorityIdentifier(runId), validAuthorityIdentifier(sessionId), validAuthorityIdentifier(workspaceId), validAuthorityIdentifier(deviceId) else {
        throw AuthoritySnapshotContractError.invalidIdentifier
    }
    guard purpose.rawValue.range(of: authorityIdentifierPattern, options: .regularExpression) != nil else {
        throw AuthoritySnapshotContractError.invalidPurpose
    }
    guard authorityRevision >= 1 else { throw AuthoritySnapshotContractError.invalidRevision }
    let observedDate = try parseAuthorityTimestamp(observedAt)
    let expiryDate = try parseAuthorityTimestamp(expiresAt)
    guard expiryDate > observedDate else { throw AuthoritySnapshotContractError.invalidTimestamp }
}

private extension ActiveAuthoritySnapshot {
    func validate() throws {
        try validateCommon(snapshotVersion: snapshotVersion, snapshotKind: snapshotKind, requestId: requestId, runId: runId, purpose: purpose, sessionId: sessionId, workspaceId: workspaceId, deviceId: deviceId, authorityRevision: authorityRevision, observedAt: observedAt, expiresAt: expiresAt)
        if let expectedAuthorityRevision { guard expectedAuthorityRevision >= 1 else { throw AuthoritySnapshotContractError.invalidRevision } }
        guard snapshotKind == .activeAuthority, sessionStatus == .active, deviceStatus == .active, validProjectIdentifier(projectId), validAuthorityIdentifier(repositoryId), validAuthorityIdentifier(activeGoalRef), classificationReasons.isEmpty else {
            throw AuthoritySnapshotContractError.invalidSnapshot
        }
    }
}

private extension ClosureTombstoneSnapshot {
    func validate() throws {
        try validateCommon(snapshotVersion: snapshotVersion, snapshotKind: snapshotKind, requestId: requestId, runId: runId, purpose: purpose, sessionId: sessionId, workspaceId: workspaceId, deviceId: deviceId, authorityRevision: authorityRevision, observedAt: observedAt, expiresAt: expiresAt)
        if let expectedAuthorityRevision { guard expectedAuthorityRevision >= 1 else { throw AuthoritySnapshotContractError.invalidRevision } }
        guard snapshotKind == .closureTombstone, purpose == .closureIntake, !classificationReasons.isEmpty, Set(classificationReasons).count == classificationReasons.count, authorityUsable == false, closureSuccessAuthorized == false, executionAuthorized == false else {
            throw AuthoritySnapshotContractError.invalidSnapshot
        }
        if let projectId { guard validProjectIdentifier(projectId) else { throw AuthoritySnapshotContractError.invalidIdentifier } }
        if let repositoryId { guard validAuthorityIdentifier(repositoryId) else { throw AuthoritySnapshotContractError.invalidIdentifier } }
        if let activeGoalRef { guard validAuthorityIdentifier(activeGoalRef) else { throw AuthoritySnapshotContractError.invalidIdentifier } }
    }
}

extension ProviderContractV11 {
    static func authoritySnapshotBytes(request: AuthoritySnapshotRequest) -> Data {
        canonicalBytes(domain: "AUTHORITY_SNAPSHOT_REQUEST", fields: [
            ("snapshot_request_version", String(request.snapshotRequestVersion)),
            ("device_id", request.deviceId),
            ("session_id", request.sessionId),
            ("request_id", request.requestId),
            ("run_id", request.runId),
            ("purpose", request.purpose.rawValue),
            ("expected_authority_revision", request.expectedAuthorityRevision.map(String.init) ?? "null"),
            ("issued_at", request.issuedAt),
            ("nonce", request.nonce),
            ("http_method", request.httpMethod),
            ("request_path", request.requestPath),
        ])
    }
}
