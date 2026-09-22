import Foundation

enum CapabilityPolicyV2ContractError: Error, Equatable, LocalizedError, Sendable {
    case invalidShape
    case unsupportedVersion
    case invalidBinding
    case invalidCapability
    case duplicateCapability
    case invalidRevision
    case invalidExpiry
    case defaultEffectNotDeny

    var errorDescription: String? {
        switch self {
        case .invalidShape: return "V2 capability policy 資料結構無效"
        case .unsupportedVersion: return "V2 capability policy version 不支援"
        case .invalidBinding: return "V2 capability policy binding 無效"
        case .invalidCapability: return "V2 capability policy capability 無效"
        case .duplicateCapability: return "V2 capability policy 含有重複 capability"
        case .invalidRevision: return "V2 capability policy authority revision 無效"
        case .invalidExpiry: return "V2 capability policy expiry 無效"
        case .defaultEffectNotDeny: return "V2 capability policy 必須 default deny"
        }
    }
}

struct CapabilityPolicyV2Binding: Codable, Equatable, Sendable {
    let workspaceId: String
    let sessionId: String
    let deviceId: String
    let repositoryId: String
    let goalRef: String

    init(workspaceId: String, sessionId: String, deviceId: String, repositoryId: String, goalRef: String) {
        self.workspaceId = workspaceId
        self.sessionId = sessionId
        self.deviceId = deviceId
        self.repositoryId = repositoryId
        self.goalRef = goalRef
    }

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case workspaceId, sessionId, deviceId, repositoryId, goalRef
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        guard Set(container.allKeys.map(\.stringValue)) == Set(CodingKeys.allCases.map(\.rawValue)) else {
            throw CapabilityPolicyV2ContractError.invalidShape
        }
        workspaceId = try container.decode(String.self, forKey: .workspaceId)
        sessionId = try container.decode(String.self, forKey: .sessionId)
        deviceId = try container.decode(String.self, forKey: .deviceId)
        repositoryId = try container.decode(String.self, forKey: .repositoryId)
        goalRef = try container.decode(String.self, forKey: .goalRef)
    }
}

struct CapabilityPolicyV2Entry: Codable, Equatable, Sendable {
    let capabilityId: String
    let effect: String
    let binding: CapabilityPolicyV2Binding
    let authorityRevision: Int
    let issuedAt: String
    let expiresAt: String

    init(
        capabilityId: String,
        effect: String,
        binding: CapabilityPolicyV2Binding,
        authorityRevision: Int,
        issuedAt: String,
        expiresAt: String,
    ) {
        self.capabilityId = capabilityId
        self.effect = effect
        self.binding = binding
        self.authorityRevision = authorityRevision
        self.issuedAt = issuedAt
        self.expiresAt = expiresAt
    }

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case capabilityId, effect, binding, authorityRevision, issuedAt, expiresAt
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        guard Set(container.allKeys.map(\.stringValue)) == Set(CodingKeys.allCases.map(\.rawValue)) else {
            throw CapabilityPolicyV2ContractError.invalidShape
        }
        capabilityId = try container.decode(String.self, forKey: .capabilityId)
        effect = try container.decode(String.self, forKey: .effect)
        binding = try container.decode(CapabilityPolicyV2Binding.self, forKey: .binding)
        authorityRevision = try container.decode(Int.self, forKey: .authorityRevision)
        issuedAt = try container.decode(String.self, forKey: .issuedAt)
        expiresAt = try container.decode(String.self, forKey: .expiresAt)
    }
}

struct CapabilityPolicyV2Snapshot: Codable, Equatable, Sendable {
    private static let registeredCapabilityIds: Set<String> = [
        "LOCAL_REPO_READONLY",
        "LOCAL_SOURCE_WRITE",
        "TEST_BUILD",
        "AUTO_REPAIR",
        "INDEPENDENT_VERIFIER",
        "GIT_LIFECYCLE",
        "CLOUD_SYNC",
        "PLUGIN_SYNC",
        "MULTI_AGENT",
        "EXTERNAL_MCP_CONNECTORS",
    ]

    let snapshotVersion: Int
    let sessionId: String
    let workspaceId: String
    let deviceId: String
    let repositoryId: String
    let canonicalAlias: String
    let canonicalRepoPathHash: String
    let locationRevision: Int
    let registryRevision: Int
    let activeGoalRef: String
    let authorityRevision: Int
    let defaultEffect: String
    let capabilities: [CapabilityPolicyV2Entry]
    let issuedAt: String
    let expiresAt: String

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case snapshotVersion, sessionId, workspaceId, deviceId, repositoryId,
             canonicalAlias, canonicalRepoPathHash, locationRevision, registryRevision,
             activeGoalRef, authorityRevision, defaultEffect, capabilities, issuedAt, expiresAt
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        guard Set(container.allKeys.map(\.stringValue)) == Set(CodingKeys.allCases.map(\.rawValue)) else {
            throw CapabilityPolicyV2ContractError.invalidShape
        }
        snapshotVersion = try container.decode(Int.self, forKey: .snapshotVersion)
        sessionId = try container.decode(String.self, forKey: .sessionId)
        workspaceId = try container.decode(String.self, forKey: .workspaceId)
        deviceId = try container.decode(String.self, forKey: .deviceId)
        repositoryId = try container.decode(String.self, forKey: .repositoryId)
        canonicalAlias = try container.decode(String.self, forKey: .canonicalAlias)
        canonicalRepoPathHash = try container.decode(String.self, forKey: .canonicalRepoPathHash)
        locationRevision = try container.decode(Int.self, forKey: .locationRevision)
        registryRevision = try container.decode(Int.self, forKey: .registryRevision)
        activeGoalRef = try container.decode(String.self, forKey: .activeGoalRef)
        authorityRevision = try container.decode(Int.self, forKey: .authorityRevision)
        defaultEffect = try container.decode(String.self, forKey: .defaultEffect)
        capabilities = try container.decode([CapabilityPolicyV2Entry].self, forKey: .capabilities)
        issuedAt = try container.decode(String.self, forKey: .issuedAt)
        expiresAt = try container.decode(String.self, forKey: .expiresAt)
        try validate()
    }

    static func decodeStrict(_ data: Data, now: Date = Date()) throws -> CapabilityPolicyV2Snapshot {
        guard let object = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw CapabilityPolicyV2ContractError.invalidShape }
        let expected: Set<String> = ["snapshotVersion", "sessionId", "workspaceId", "deviceId", "repositoryId", "canonicalAlias", "canonicalRepoPathHash", "locationRevision", "registryRevision", "activeGoalRef", "authorityRevision", "defaultEffect", "capabilities", "issuedAt", "expiresAt"]
        guard Set(object.keys) == expected else { throw CapabilityPolicyV2ContractError.invalidShape }
        let snapshot = try JSONDecoder().decode(CapabilityPolicyV2Snapshot.self, from: data)
        try snapshot.validate(now: now)
        return snapshot
    }

    func validate(now: Date = Date()) throws {
        guard snapshotVersion == 2 else { throw CapabilityPolicyV2ContractError.unsupportedVersion }
        guard defaultEffect == "DENY" else { throw CapabilityPolicyV2ContractError.defaultEffectNotDeny }
        let identifiers = [sessionId, workspaceId, deviceId, repositoryId, activeGoalRef]
        guard identifiers.allSatisfy({ !$0.isEmpty && $0.count <= 256 && $0.rangeOfCharacter(from: .controlCharacters) == nil }) else { throw CapabilityPolicyV2ContractError.invalidBinding }
        guard canonicalAlias.range(of: "^[a-z0-9][a-z0-9._-]{0,63}$", options: .regularExpression) != nil,
              canonicalRepoPathHash.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              locationRevision >= 1,
              registryRevision >= 1,
              authorityRevision >= 1 else { throw CapabilityPolicyV2ContractError.invalidBinding }
        let issued = try parseDate(issuedAt)
        let expires = try parseDate(expiresAt)
        guard expires > issued, expires > now else { throw CapabilityPolicyV2ContractError.invalidExpiry }
        var seen = Set<String>()
        for entry in capabilities {
            guard entry.effect == "ALLOW" || entry.effect == "DENY",
                  Self.registeredCapabilityIds.contains(entry.capabilityId),
                  seen.insert(entry.capabilityId).inserted else {
                if seen.contains(entry.capabilityId) { throw CapabilityPolicyV2ContractError.duplicateCapability }
                throw CapabilityPolicyV2ContractError.invalidCapability
            }
            let entryIssued = try parseDate(entry.issuedAt)
            let entryExpires = try parseDate(entry.expiresAt)
            guard entry.binding == CapabilityPolicyV2Binding(workspaceId: workspaceId, sessionId: sessionId, deviceId: deviceId, repositoryId: repositoryId, goalRef: activeGoalRef),
                  entry.authorityRevision == authorityRevision,
                  entryIssued >= issued,
                  entryExpires <= expires,
                  entryExpires > entryIssued else { throw CapabilityPolicyV2ContractError.invalidBinding }
        }
    }

    func allows(_ capabilityId: String, now: Date = Date()) -> Bool {
        guard (try? validate(now: now)) != nil,
              let entry = capabilities.first(where: { $0.capabilityId == capabilityId }),
              entry.effect == "ALLOW",
              ((try? parseDate(entry.expiresAt)) ?? .distantPast) > now else { return false }
        return true
    }

    private func parseDate(_ value: String) throws -> Date {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = formatter.date(from: value) { return date }
        if let date = ISO8601DateFormatter().date(from: value) { return date }
        throw CapabilityPolicyV2ContractError.invalidExpiry
    }
}
