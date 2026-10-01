import CryptoKit
import Foundation

private struct AnyCodingKey: CodingKey {
    let stringValue: String
    init?(stringValue: String) { self.stringValue = stringValue }
    let intValue: Int? = nil
    init?(intValue: Int) { return nil }
}

private func rejectUnknownKeys(_ decoder: Decoder, allowed: Set<String>) throws {
    let container = try decoder.container(keyedBy: AnyCodingKey.self)
    let unknown = container.allKeys.map(\.stringValue).filter { !allowed.contains($0) }
    guard unknown.isEmpty else {
        throw DecodingError.dataCorrupted(
            .init(codingPath: decoder.codingPath, debugDescription: "Unknown MCP compatibility field(s): \(unknown.sorted().joined(separator: ", "))"),
        )
    }
}

/// Lossless-enough Codable representation for the diagnostic tool descriptors
/// embedded in the bundle artifact.  Compatibility decisions use the digest
/// fields; retaining this value lets the bundle remain self-describing without
/// weakening strict top-level decoding.
enum MCPJSONValue: Codable, Equatable, Sendable {
    case object([String: MCPJSONValue])
    case array([MCPJSONValue])
    case string(String)
    case number(Double)
    case boolean(Bool)
    case null

    init(from decoder: Decoder) throws {
        if let single = try? decoder.singleValueContainer(), single.decodeNil() { self = .null; return }
        if let value = try? decoder.singleValueContainer().decode(Bool.self) { self = .boolean(value); return }
        if let value = try? decoder.singleValueContainer().decode(Double.self) { self = .number(value); return }
        if let value = try? decoder.singleValueContainer().decode(String.self) { self = .string(value); return }
        if let value = try? decoder.singleValueContainer().decode([MCPJSONValue].self) { self = .array(value); return }
        self = .object(try decoder.singleValueContainer().decode([String: MCPJSONValue].self))
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .object(let value): try container.encode(value)
        case .array(let value): try container.encode(value)
        case .string(let value): try container.encode(value)
        case .number(let value): try container.encode(value)
        case .boolean(let value): try container.encode(value)
        case .null: try container.encodeNil()
        }
    }
}

enum MCPReleaseChange: String, Codable, Equatable, Sendable {
    case firstObserved = "FIRST_OBSERVED"
    case implementationOnly = "IMPLEMENTATION_ONLY"
    case schemaChanged = "SCHEMA_CHANGED"
    case toolAddedRemoved = "TOOL_ADDED_REMOVED"

    var title: String {
        switch self {
        case .firstObserved: return "首次觀測"
        case .implementationOnly: return "工具介面未變更"
        case .schemaChanged: return "工具介面已變更"
        case .toolAddedRemoved: return "工具清單已變更"
        }
    }
}

enum MCPRefreshAdvice: String, Codable, Equatable, Sendable {
    case none = "NONE"
    case recommended = "RECOMMENDED"
    case required = "REQUIRED"

    var title: String {
        switch self {
        case .none: return "不需重新整理"
        case .recommended: return "建議重新整理"
        case .required: return "需要重新整理"
        }
    }
}

enum MCPConnectorSyncStatus: String, Codable, Equatable, Sendable {
    case unknown = "UNKNOWN"
    case current = "CURRENT"
    case outdated = "OUTDATED"

    var title: String {
        switch self {
        case .unknown: return "尚未驗證"
        case .current: return "已同步 ✓"
        case .outdated: return "需要重新整理"
        }
    }
}

// Frozen plan terminology aliases.  The implementation keeps the original
// internal names for source compatibility with the first G1 candidate while
// exposing the contract's precise model names to new callers.
typealias MCPReleaseCompatibilityClassification = MCPReleaseChange
typealias MCPConnectorSyncState = MCPConnectorSyncStatus

enum MCPCompatibilityStatus: String, Codable, Equatable, Sendable {
    case compatible = "COMPATIBLE"
    case upgradeRequired = "UPGRADE_REQUIRED"
    case runtimeTooOld = "RUNTIME_TOO_OLD"
    case appTooOld = "APP_TOO_OLD"
    case configMigrationRequired = "CONFIG_MIGRATION_REQUIRED"
    case incompatible = "INCOMPATIBLE"
    case unknown = "UNKNOWN"
}

struct MCPToolSurfaceSnapshot: Codable, Equatable, Sendable {
    let algorithm: String
    let digest: String
    let toolCount: Int
    let toolNames: [String]
    let perToolDigest: [String: String]
    let releaseKey: String?

    init(
        algorithm: String = "PLANLOOP_MCP_TOOL_SURFACE_V1",
        digest: String,
        toolCount: Int,
        toolNames: [String],
        perToolDigest: [String: String],
        releaseKey: String? = nil,
    ) {
        self.algorithm = algorithm
        self.digest = digest
        self.toolCount = toolCount
        self.toolNames = toolNames
        self.perToolDigest = perToolDigest
        self.releaseKey = releaseKey
    }

    private enum CodingKeys: String, CodingKey {
        case algorithm
        case digest
        case toolCount = "tool_count"
        case toolNames = "tool_names"
        case perToolDigest = "per_tool_digest"
        case releaseKey = "release_key"
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        try rejectUnknownKeys(decoder, allowed: ["algorithm", "digest", "tool_count", "tool_names", "per_tool_digest", "release_key"])
        self.algorithm = try values.decode(String.self, forKey: .algorithm)
        self.digest = try values.decode(String.self, forKey: .digest)
        self.toolCount = try values.decode(Int.self, forKey: .toolCount)
        self.toolNames = try values.decode([String].self, forKey: .toolNames)
        self.perToolDigest = try values.decode([String: String].self, forKey: .perToolDigest)
        self.releaseKey = try values.decodeIfPresent(String.self, forKey: .releaseKey)
    }
}

struct MCPObservedRuntime: Codable, Equatable, Sendable {
    let releaseKey: String
    let algorithm: String
    let digest: String
    let observedAt: Date
    let toolCount: Int
    let toolNames: [String]
    let perToolDigest: [String: String]
    let runtimeIdentity: String?
    let sourceIdentity: String?
    let canonicalizationVersion: String?

    init(
        surface: MCPToolSurfaceSnapshot,
        observedAt: Date,
        releaseKey: String? = nil,
        runtimeIdentity: String? = nil,
        sourceIdentity: String? = nil,
        canonicalizationVersion: String? = nil,
    ) {
        self.releaseKey = releaseKey ?? surface.releaseKey ?? "UNKNOWN"
        self.algorithm = surface.algorithm
        self.digest = surface.digest
        self.observedAt = observedAt
        self.toolCount = surface.toolCount
        self.toolNames = surface.toolNames
        self.perToolDigest = surface.perToolDigest
        self.runtimeIdentity = runtimeIdentity
        self.sourceIdentity = sourceIdentity
        self.canonicalizationVersion = canonicalizationVersion
    }

    var surface: MCPToolSurfaceSnapshot {
        MCPToolSurfaceSnapshot(
            algorithm: algorithm,
            digest: digest,
            toolCount: toolCount,
            toolNames: toolNames,
            perToolDigest: perToolDigest,
            releaseKey: releaseKey,
        )
    }

    private enum CodingKeys: String, CodingKey {
        case releaseKey = "release_key"
        case algorithm
        case digest
        case observedAt = "observed_at"
        case toolCount = "tool_count"
        case toolNames = "tool_names"
        case perToolDigest = "per_tool_digest"
        case runtimeIdentity = "runtime_identity"
        case sourceIdentity = "source_identity"
        case canonicalizationVersion = "canonicalization_version"
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        try rejectUnknownKeys(decoder, allowed: ["release_key", "algorithm", "digest", "observed_at", "tool_count", "tool_names", "per_tool_digest", "runtime_identity", "source_identity", "canonicalization_version"])
        self.releaseKey = try values.decode(String.self, forKey: .releaseKey)
        self.algorithm = try values.decode(String.self, forKey: .algorithm)
        self.digest = try values.decode(String.self, forKey: .digest)
        self.observedAt = try values.decode(Date.self, forKey: .observedAt)
        self.toolCount = try values.decode(Int.self, forKey: .toolCount)
        self.toolNames = try values.decode([String].self, forKey: .toolNames)
        self.perToolDigest = try values.decode([String: String].self, forKey: .perToolDigest)
        self.runtimeIdentity = try values.decodeIfPresent(String.self, forKey: .runtimeIdentity)
        self.sourceIdentity = try values.decodeIfPresent(String.self, forKey: .sourceIdentity)
        self.canonicalizationVersion = try values.decodeIfPresent(String.self, forKey: .canonicalizationVersion)
    }
}

struct MCPPreviousRelease: Codable, Equatable, Sendable {
    let releaseKey: String
    let algorithm: String
    let digest: String
    let toolCount: Int
    let toolNames: [String]
    let perToolDigest: [String: String]
    let runtimeIdentity: String?
    let sourceIdentity: String?
    let canonicalizationVersion: String?

    init(surface: MCPToolSurfaceSnapshot, releaseKey: String? = nil) {
        self.releaseKey = releaseKey ?? surface.releaseKey ?? "UNKNOWN"
        self.algorithm = surface.algorithm
        self.digest = surface.digest
        self.toolCount = surface.toolCount
        self.toolNames = surface.toolNames
        self.perToolDigest = surface.perToolDigest
        self.runtimeIdentity = nil
        self.sourceIdentity = nil
        self.canonicalizationVersion = nil
    }

    init(runtime: MCPObservedRuntime) {
        self.releaseKey = runtime.releaseKey
        self.algorithm = runtime.algorithm
        self.digest = runtime.digest
        self.toolCount = runtime.toolCount
        self.toolNames = runtime.toolNames
        self.perToolDigest = runtime.perToolDigest
        self.runtimeIdentity = runtime.runtimeIdentity
        self.sourceIdentity = runtime.sourceIdentity
        self.canonicalizationVersion = runtime.canonicalizationVersion
    }

    var surface: MCPToolSurfaceSnapshot {
        MCPToolSurfaceSnapshot(
            algorithm: algorithm,
            digest: digest,
            toolCount: toolCount,
            toolNames: toolNames,
            perToolDigest: perToolDigest,
            releaseKey: releaseKey,
        )
    }

    private enum CodingKeys: String, CodingKey {
        case releaseKey = "release_key"
        case algorithm
        case digest
        case toolCount = "tool_count"
        case toolNames = "tool_names"
        case perToolDigest = "per_tool_digest"
        case runtimeIdentity = "runtime_identity"
        case sourceIdentity = "source_identity"
        case canonicalizationVersion = "canonicalization_version"
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        try rejectUnknownKeys(decoder, allowed: ["release_key", "algorithm", "digest", "tool_count", "tool_names", "per_tool_digest", "runtime_identity", "source_identity", "canonicalization_version"])
        self.releaseKey = try values.decode(String.self, forKey: .releaseKey)
        self.algorithm = try values.decode(String.self, forKey: .algorithm)
        self.digest = try values.decode(String.self, forKey: .digest)
        self.toolCount = try values.decode(Int.self, forKey: .toolCount)
        self.toolNames = try values.decode([String].self, forKey: .toolNames)
        self.perToolDigest = try values.decode([String: String].self, forKey: .perToolDigest)
        self.runtimeIdentity = try values.decodeIfPresent(String.self, forKey: .runtimeIdentity)
        self.sourceIdentity = try values.decodeIfPresent(String.self, forKey: .sourceIdentity)
        self.canonicalizationVersion = try values.decodeIfPresent(String.self, forKey: .canonicalizationVersion)
    }
}

struct MCPChatGPTVerification: Codable, Equatable, Sendable {
    let digest: String
    let releaseKey: String
    let endpointIdentity: String
    let verifiedAt: Date
    let evidenceId: String
    let authority: String

    init(
        digest: String,
        releaseKey: String = "UNKNOWN",
        endpointIdentity: String = "UNKNOWN",
        verifiedAt: Date,
        evidenceId: String,
        authority: String,
    ) {
        self.digest = digest
        self.releaseKey = releaseKey
        self.endpointIdentity = endpointIdentity
        self.verifiedAt = verifiedAt
        self.evidenceId = evidenceId
        self.authority = authority
    }

    private enum CodingKeys: String, CodingKey {
        case digest
        case releaseKey = "release_key"
        case endpointIdentity = "endpoint_identity"
        case verifiedAt = "verified_at"
        case evidenceId = "evidence_id"
        case authority
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        try rejectUnknownKeys(decoder, allowed: ["digest", "release_key", "endpoint_identity", "verified_at", "evidence_id", "authority"])
        self.digest = try values.decode(String.self, forKey: .digest)
        self.releaseKey = try values.decode(String.self, forKey: .releaseKey)
        self.endpointIdentity = try values.decode(String.self, forKey: .endpointIdentity)
        self.verifiedAt = try values.decode(Date.self, forKey: .verifiedAt)
        self.evidenceId = try values.decode(String.self, forKey: .evidenceId)
        self.authority = try values.decode(String.self, forKey: .authority)
    }
}

struct MCPCompatibilityDocument: Codable, Equatable, Sendable {
    static let currentSchemaVersion = 1

    let schemaVersion: Int
    var appVersion: String?
    var runtimeVersion: String?
    var configSchemaVersion: Int?
    var minimumSupportedRuntime: String?
    var maximumTestedRuntime: String?
    var compatibilityStatus: MCPCompatibilityStatus
    var releaseChange: MCPReleaseChange?
    var currentRuntime: MCPObservedRuntime?
    var previousRelease: MCPPreviousRelease?
    var lastVerifiedChatGPT: MCPChatGPTVerification?

    init(
        schemaVersion: Int = MCPCompatibilityDocument.currentSchemaVersion,
        appVersion: String? = nil,
        runtimeVersion: String? = nil,
        configSchemaVersion: Int? = nil,
        minimumSupportedRuntime: String? = nil,
        maximumTestedRuntime: String? = nil,
        compatibilityStatus: MCPCompatibilityStatus = .unknown,
        releaseChange: MCPReleaseChange? = nil,
        currentRuntime: MCPObservedRuntime? = nil,
        previousRelease: MCPPreviousRelease? = nil,
        lastVerifiedChatGPT: MCPChatGPTVerification? = nil,
    ) {
        self.schemaVersion = schemaVersion
        self.appVersion = appVersion
        self.runtimeVersion = runtimeVersion
        self.configSchemaVersion = configSchemaVersion
        self.minimumSupportedRuntime = minimumSupportedRuntime
        self.maximumTestedRuntime = maximumTestedRuntime
        self.compatibilityStatus = compatibilityStatus
        self.releaseChange = releaseChange
        self.currentRuntime = currentRuntime
        self.previousRelease = previousRelease
        self.lastVerifiedChatGPT = lastVerifiedChatGPT
    }

    private enum CodingKeys: String, CodingKey {
        case schemaVersion = "schema_version"
        case appVersion = "app_version"
        case runtimeVersion = "runtime_version"
        case configSchemaVersion = "config_schema_version"
        case minimumSupportedRuntime = "minimum_supported_runtime"
        case maximumTestedRuntime = "maximum_tested_runtime"
        case compatibilityStatus = "compatibility_status"
        case releaseChange = "release_change"
        case currentRuntime = "current_runtime"
        case previousRelease = "previous_release"
        case lastVerifiedChatGPT = "last_verified_chatgpt"
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        try rejectUnknownKeys(decoder, allowed: ["schema_version", "app_version", "runtime_version", "config_schema_version", "minimum_supported_runtime", "maximum_tested_runtime", "compatibility_status", "release_change", "current_runtime", "previous_release", "last_verified_chatgpt"])
        // State is versioned on disk.  A missing version is not an old
        // version; it is an unversioned/malformed document that the store
        // must preserve instead of silently upgrading and overwriting.
        self.schemaVersion = try values.decode(Int.self, forKey: .schemaVersion)
        self.appVersion = try values.decodeIfPresent(String.self, forKey: .appVersion)
        self.runtimeVersion = try values.decodeIfPresent(String.self, forKey: .runtimeVersion)
        self.configSchemaVersion = try values.decodeIfPresent(Int.self, forKey: .configSchemaVersion)
        self.minimumSupportedRuntime = try values.decodeIfPresent(String.self, forKey: .minimumSupportedRuntime)
        self.maximumTestedRuntime = try values.decodeIfPresent(String.self, forKey: .maximumTestedRuntime)
        self.compatibilityStatus = try values.decodeIfPresent(MCPCompatibilityStatus.self, forKey: .compatibilityStatus) ?? .unknown
        self.releaseChange = try values.decodeIfPresent(MCPReleaseChange.self, forKey: .releaseChange)
        self.currentRuntime = try values.decodeIfPresent(MCPObservedRuntime.self, forKey: .currentRuntime)
        self.previousRelease = try values.decodeIfPresent(MCPPreviousRelease.self, forKey: .previousRelease)
        self.lastVerifiedChatGPT = try values.decodeIfPresent(MCPChatGPTVerification.self, forKey: .lastVerifiedChatGPT)
    }

    /// Validate persisted observations before they can influence UI or
    /// connector-sync classification.  Codable shape validation alone is not
    /// sufficient because state is user-writable and may be tampered with.
    func validated() throws -> MCPCompatibilityDocument {
        guard schemaVersion == Self.currentSchemaVersion else { throw MCPCompatibilityError.invalidState }
        try Self.validateRuntime(currentRuntime)
        try Self.validatePrevious(previousRelease)
        if let verification = lastVerifiedChatGPT {
            guard let currentRuntime,
                  verification.authority == MCPCompatibilityService.chatGPTReadbackAuthority,
                  verification.endpointIdentity.range(of: "^[A-Za-z0-9_-]{16,256}$", options: .regularExpression) != nil,
                  !verification.evidenceId.isEmpty,
                  verification.evidenceId.utf8.count <= 256,
                  verification.releaseKey.caseInsensitiveCompare(currentRuntime.releaseKey) == .orderedSame,
                  verification.digest.caseInsensitiveCompare(currentRuntime.digest) == .orderedSame,
                  Self.isDigest(verification.digest) else { throw MCPCompatibilityError.invalidState }
        }
        if compatibilityStatus == .compatible {
            guard let currentRuntime,
                  currentRuntime.toolCount == MCPCompatibilityArtifact.frozenToolNames.count,
                  currentRuntime.toolNames == MCPCompatibilityArtifact.frozenToolNames,
                  currentRuntime.releaseKey != "UNKNOWN",
                  Self.isDigest(currentRuntime.releaseKey),
                  currentRuntime.runtimeIdentity != nil,
                  currentRuntime.sourceIdentity != nil,
                  currentRuntime.canonicalizationVersion == MCPCompatibilityArtifact.canonicalizationVersion else {
                throw MCPCompatibilityError.invalidState
            }
        }
        return self
    }

    private static func validateRuntime(_ runtime: MCPObservedRuntime?) throws {
        guard let runtime else { return }
        guard runtime.algorithm == MCPToolSurfaceFingerprint.algorithm,
              runtime.toolCount == runtime.toolNames.count,
              runtime.toolNames == runtime.toolNames.sorted(),
              Set(runtime.toolNames).count == runtime.toolNames.count,
              runtime.perToolDigest.count == runtime.toolCount,
              runtime.perToolDigest.keys.allSatisfy({ runtime.toolNames.contains($0) }),
              runtime.perToolDigest.values.allSatisfy(isDigest),
              isDigest(runtime.digest),
              runtime.releaseKey == "UNKNOWN" || isDigest(runtime.releaseKey),
              runtime.runtimeIdentity == nil || Self.isRuntimeIdentity(runtime.runtimeIdentity!),
              runtime.sourceIdentity == nil || isDigest(runtime.sourceIdentity!),
              runtime.canonicalizationVersion == nil || runtime.canonicalizationVersion == MCPCompatibilityArtifact.canonicalizationVersion else {
            throw MCPCompatibilityError.invalidState
        }
    }

    private static func validatePrevious(_ previous: MCPPreviousRelease?) throws {
        guard let previous else { return }
        guard previous.algorithm == MCPToolSurfaceFingerprint.algorithm,
              previous.toolCount == previous.toolNames.count,
              previous.toolNames == previous.toolNames.sorted(),
              Set(previous.toolNames).count == previous.toolNames.count,
              previous.perToolDigest.count == previous.toolCount,
              previous.perToolDigest.keys.allSatisfy({ previous.toolNames.contains($0) }),
              previous.perToolDigest.values.allSatisfy(isDigest),
              isDigest(previous.digest),
              previous.releaseKey == "UNKNOWN" || isDigest(previous.releaseKey) else {
            throw MCPCompatibilityError.invalidState
        }
    }

    private static func isDigest(_ value: String) -> Bool {
        value.range(of: "^[0-9a-fA-F]{64}$", options: .regularExpression) != nil
    }

    private static func isRuntimeIdentity(_ value: String) -> Bool {
        value.utf8.count <= 512 && value.contains("@") && value.contains(":") && !value.contains(where: { $0.isWhitespace || $0.isNewline })
    }
}

struct MCPCompatibilityState: Equatable, Sendable {
    var currentRuntime: MCPObservedRuntime?
    var previousRelease: MCPPreviousRelease?
    var releaseChange: MCPReleaseChange
    var refreshAdvice: MCPRefreshAdvice
    var compatibilityStatus: MCPCompatibilityStatus
    var connectorSync: MCPConnectorSyncStatus
    var lastVerifiedChatGPT: MCPChatGPTVerification?

    static let unknown = MCPCompatibilityState(
        currentRuntime: nil,
        previousRelease: nil,
        releaseChange: .firstObserved,
        refreshAdvice: .none,
        compatibilityStatus: .unknown,
        connectorSync: .unknown,
        lastVerifiedChatGPT: nil,
    )

    var releaseTitle: String {
        guard currentRuntime != nil else { return "尚未觀測 runtime" }
        return releaseChange.title
    }

    var refreshTitle: String { refreshAdvice.title }

    var recommendation: String {
        switch connectorSync {
        case .unknown: return "建議：重新整理 ChatGPT tools，並以實際 readonly 呼叫完成驗證。"
        case .current: return "ChatGPT connector 與目前 runtime digest 一致。"
        case .outdated: return "建議：重新整理 ChatGPT tools；目前 connector 仍是舊介面。"
        }
    }
}

struct MCPCompatibilityResolver: Sendable {
    func releaseClassification(previous: MCPReleaseDescriptor?, current: MCPReleaseDescriptor) -> MCPReleaseChange {
        Self.releaseChange(previous: previous?.surface, current: current.surface, sameRelease: previous?.releaseKey == current.releaseKey)
    }

    func connectorSyncStatus(current: MCPReleaseDescriptor?, verificationDigest: String?) -> MCPConnectorSyncStatus {
        guard let current, let verificationDigest, current.releaseKey != "UNKNOWN" else { return .unknown }
        guard verificationDigest.range(of: "^[0-9a-fA-F]{64}$", options: .regularExpression) != nil else { return .unknown }
        return verificationDigest.caseInsensitiveCompare(current.toolSurfaceDigest) == .orderedSame ? .current : .outdated
    }

    static func releaseChange(previous: MCPToolSurfaceSnapshot?, current: MCPToolSurfaceSnapshot, sameRelease: Bool = false) -> MCPReleaseChange {
        if previous == nil { return .firstObserved }
        if sameRelease { return .implementationOnly }
        if previous?.toolNames != current.toolNames { return .toolAddedRemoved }
        return previous?.perToolDigest == current.perToolDigest ? .implementationOnly : .schemaChanged
    }

    static func refreshAdvice(for change: MCPReleaseChange) -> MCPRefreshAdvice {
        refreshAdvice(for: change, hasPreviousRelease: false)
    }

    /// A schema/tool-surface transition is actionable with a trusted prior
    /// release descriptor.  Without one (for example on first observation),
    /// the Desktop can only recommend a refresh because it has no baseline to
    /// compare against.  Keep the baseline dimension separate from connector
    /// sync: this advice never claims ChatGPT was verified.
    static func refreshAdvice(for change: MCPReleaseChange, hasPreviousRelease: Bool) -> MCPRefreshAdvice {
        switch change {
        case .firstObserved, .implementationOnly: return .none
        case .schemaChanged: return hasPreviousRelease ? .required : .recommended
        case .toolAddedRemoved: return hasPreviousRelease ? .required : .recommended
        }
    }

    static func syncStatus(current: MCPObservedRuntime?, verification: MCPChatGPTVerification?) -> MCPConnectorSyncStatus {
        guard let current, let verification, current.releaseKey != "UNKNOWN" else { return .unknown }
        guard current.toolCount == MCPCompatibilityArtifact.frozenToolNames.count,
              current.toolNames == MCPCompatibilityArtifact.frozenToolNames,
              current.runtimeIdentity != nil,
              current.sourceIdentity != nil,
              current.canonicalizationVersion == MCPCompatibilityArtifact.canonicalizationVersion else { return .unknown }
        guard verification.endpointIdentity != "UNKNOWN",
              verification.releaseKey.caseInsensitiveCompare(current.releaseKey) == .orderedSame else { return .outdated }
        return verification.digest.caseInsensitiveCompare(current.digest) == .orderedSame ? .current : .outdated
    }
}

struct MCPToolDigest: Codable, Equatable, Hashable, Sendable {
    let name: String
    let digest: String

    private enum CodingKeys: String, CodingKey { case name, digest }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        try rejectUnknownKeys(decoder, allowed: ["name", "digest"])
        self.name = try values.decode(String.self, forKey: .name)
        self.digest = try values.decode(String.self, forKey: .digest)
    }
}

struct MCPProtocolParity: Codable, Equatable, Sendable {
    let legacyModernExact: Bool

    init(legacyModernExact: Bool = true) { self.legacyModernExact = legacyModernExact }

    private enum CodingKeys: String, CodingKey { case legacyModernExact = "legacy_modern_exact" }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        try rejectUnknownKeys(decoder, allowed: ["legacy_modern_exact"])
        self.legacyModernExact = try values.decode(Bool.self, forKey: .legacyModernExact)
    }
}

/// The bundle-only artifact is intentionally a flat, strict projection. The
/// runtime lanes and descriptor payload remain in the JSON for diagnostics,
/// while these fields are sufficient to reconstruct a release identity.
struct MCPCompatibilityArtifact: Codable, Equatable, Sendable {
    static let currentSchemaVersion = 1
    static let canonicalizationVersion = "planloop-mcp-tool-surface-v1"
    static let frozenToolNames = [
        "list_dir", "list_repositories", "planloop_context_get", "planloop_engineering_work_status_get", "planloop_genesis_admission_intent_prepare", "planloop_goal_state_get",
        "planloop_implementation_gap_get", "planloop_project_state_get", "planloop_review_packet_get",
        "planloop_run_get", "planloop_runs_list", "planloop_source_change_summary_get", "read_file",
        "read_files", "repo_git_snapshot_get", "resolve_repository", "review_skills_list", "review_skills_resolve",
        "review_skills_validate", "search_text",
    ]

    let schemaVersion: Int
    let algorithm: String
    let canonicalization: String?
    let appVersion: String
    let minimumSupportedRuntime: String?
    let maximumTestedRuntime: String?
    let serverName: String
    let serverVersion: String
    let sourceIdentity: String
    let sourceHeadContext: String
    let sourceCommit: String
    let sourceTree: String
    let sourceSnapshotDigest: String?
    let builtArtifactSHA256: String
    let packageLockSHA256: String
    let runtimeIdentity: String
    let releaseKey: String
    let toolCount: Int
    let toolNames: [String]
    let perToolDigests: [MCPToolDigest]
    let toolSurfaceDigest: String
    let protocolParity: MCPProtocolParity
    let tools: MCPJSONValue?

    private enum CodingKeys: String, CodingKey {
        case schemaVersion = "schema_version"
        case algorithm
        case canonicalization
        case appVersion = "app_version"
        case minimumSupportedRuntime = "minimum_supported_runtime"
        case maximumTestedRuntime = "maximum_tested_runtime"
        case serverName = "server_name"
        case serverVersion = "server_version"
        case sourceIdentity = "source_identity"
        case sourceHeadContext = "source_head_context"
        case sourceCommit = "source_commit"
        case sourceTree = "source_tree"
        case sourceSnapshotDigest = "source_snapshot_digest"
        case builtArtifactSHA256 = "built_artifact_sha256"
        case packageLockSHA256 = "package_lock_sha256"
        case runtimeIdentity = "runtime_identity"
        case releaseKey = "release_key"
        case toolCount = "tool_count"
        case toolNames = "tool_names"
        case perToolDigests = "per_tool_digests"
        case toolSurfaceDigest = "tool_surface_digest"
        case protocolParity = "protocol_parity"
        case tools
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        try rejectUnknownKeys(decoder, allowed: ["schema_version", "algorithm", "canonicalization", "app_version", "server_name", "server_version", "source_identity", "source_head_context", "source_commit", "source_tree", "source_snapshot_digest", "built_artifact_sha256", "package_lock_sha256", "runtime_identity", "release_key", "tool_count", "tool_names", "per_tool_digests", "tool_surface_digest", "protocol_parity", "tools", "minimum_supported_runtime", "maximum_tested_runtime"])
        self.schemaVersion = try values.decode(Int.self, forKey: .schemaVersion)
        self.algorithm = try values.decode(String.self, forKey: .algorithm)
        self.canonicalization = try values.decodeIfPresent(String.self, forKey: .canonicalization)
        self.appVersion = try values.decode(String.self, forKey: .appVersion)
        self.minimumSupportedRuntime = try values.decodeIfPresent(String.self, forKey: .minimumSupportedRuntime)
        self.maximumTestedRuntime = try values.decodeIfPresent(String.self, forKey: .maximumTestedRuntime)
        self.serverName = try values.decode(String.self, forKey: .serverName)
        self.serverVersion = try values.decode(String.self, forKey: .serverVersion)
        self.sourceIdentity = try values.decode(String.self, forKey: .sourceIdentity)
        self.sourceHeadContext = try values.decode(String.self, forKey: .sourceHeadContext)
        self.sourceCommit = try values.decode(String.self, forKey: .sourceCommit)
        self.sourceTree = try values.decode(String.self, forKey: .sourceTree)
        self.sourceSnapshotDigest = try values.decodeIfPresent(String.self, forKey: .sourceSnapshotDigest)
        self.builtArtifactSHA256 = try values.decode(String.self, forKey: .builtArtifactSHA256)
        self.packageLockSHA256 = try values.decode(String.self, forKey: .packageLockSHA256)
        self.runtimeIdentity = try values.decode(String.self, forKey: .runtimeIdentity)
        self.releaseKey = try values.decode(String.self, forKey: .releaseKey)
        self.toolCount = try values.decode(Int.self, forKey: .toolCount)
        self.toolNames = try values.decode([String].self, forKey: .toolNames)
        self.perToolDigests = try values.decode([MCPToolDigest].self, forKey: .perToolDigests)
        self.toolSurfaceDigest = try values.decode(String.self, forKey: .toolSurfaceDigest)
        self.protocolParity = try values.decode(MCPProtocolParity.self, forKey: .protocolParity)
        self.tools = try values.decodeIfPresent(MCPJSONValue.self, forKey: .tools)
    }

    func validated() throws -> MCPCompatibilityArtifact {
        guard schemaVersion == Self.currentSchemaVersion,
              algorithm == "PLANLOOP_MCP_TOOL_SURFACE_V1",
              canonicalization == Self.canonicalizationVersion,
              !appVersion.isEmpty, !serverName.isEmpty, !serverVersion.isEmpty, Self.isDigest(sourceIdentity),
              Self.isCommit(sourceHeadContext), Self.isCommit(sourceCommit), Self.isCommit(sourceTree),
              sourceSnapshotDigest == nil || Self.isDigest(sourceSnapshotDigest!),
              runtimeIdentity.contains("@"), runtimeIdentity.hasSuffix(":\(builtArtifactSHA256)"),
              releaseKey.range(of: "^[0-9a-fA-F]{64}$", options: .regularExpression) != nil, toolCount == MCPToolSurfaceFingerprint.frozenToolNames.count,
              toolNames == Self.frozenToolNames,
              Set(toolNames).count == toolNames.count,
              perToolDigests.map(\.name) == toolNames,
              perToolDigests.allSatisfy({ Self.isDigest($0.digest) }),
              Self.isDigest(toolSurfaceDigest), Self.isDigest(builtArtifactSHA256),
              Self.isDigest(packageLockSHA256), protocolParity.legacyModernExact else { throw MCPCompatibilityError.invalidArtifact }
        let input = "\(appVersion)|\(runtimeIdentity)|\(sourceIdentity)|\(Self.canonicalizationVersion)|\(toolSurfaceDigest)"
        let expectedReleaseKey = SHA256.hash(data: Data(input.utf8)).map { String(format: "%02x", $0) }.joined()
        guard expectedReleaseKey.caseInsensitiveCompare(releaseKey) == .orderedSame else { throw MCPCompatibilityError.invalidArtifact }
        return self
    }

    private static func isDigest(_ value: String) -> Bool {
        value.range(of: "^[0-9a-fA-F]{64}$", options: .regularExpression) != nil
    }

    private static func isCommit(_ value: String) -> Bool {
        value.range(of: "^[0-9a-fA-F]{40}$", options: .regularExpression) != nil
    }

    private static func isRuntimeIdentity(_ value: String) -> Bool {
        value.utf8.count <= 512 && value.contains("@") && value.contains(":") && !value.contains(where: { $0.isWhitespace || $0.isNewline })
    }
}

struct MCPReleaseDescriptor: Codable, Equatable, Sendable {
    let releaseKey: String
    let appVersion: String
    let bundledRuntimeIdentity: String
    let sourceIdentity: String
    let canonicalization: String
    let toolCount: Int
    let toolNames: [String]
    let perToolDigests: [MCPToolDigest]
    let toolSurfaceDigest: String

    init(artifact: MCPCompatibilityArtifact, appVersion: String, bundledRuntimeIdentity: String? = nil) throws {
        let artifact = try artifact.validated()
        guard appVersion == artifact.appVersion,
              bundledRuntimeIdentity == nil || bundledRuntimeIdentity == artifact.runtimeIdentity else {
            throw MCPCompatibilityError.invalidArtifact
        }
        self.releaseKey = artifact.releaseKey
        self.appVersion = appVersion
        self.bundledRuntimeIdentity = bundledRuntimeIdentity ?? artifact.runtimeIdentity
        self.sourceIdentity = artifact.sourceIdentity
        self.canonicalization = artifact.canonicalization ?? MCPCompatibilityArtifact.canonicalizationVersion
        self.toolCount = artifact.toolCount
        self.toolNames = artifact.toolNames
        self.perToolDigests = artifact.perToolDigests
        self.toolSurfaceDigest = artifact.toolSurfaceDigest
    }

    var surface: MCPToolSurfaceSnapshot {
        MCPToolSurfaceSnapshot(
            algorithm: canonicalization,
            digest: toolSurfaceDigest,
            toolCount: toolCount,
            toolNames: toolNames,
            perToolDigest: Dictionary(uniqueKeysWithValues: perToolDigests.map { ($0.name, $0.digest) }),
            releaseKey: releaseKey,
        )
    }
}

enum MCPCompatibilityError: LocalizedError, Equatable {
    case invalidArtifact
    case invalidState
    case artifactInstability
    case artifactNotFound
    case unreadableArtifact

    var errorDescription: String? {
        switch self {
        case .invalidArtifact: return "MCP compatibility artifact 無效；已 fail closed。"
        case .invalidState: return "MCP compatibility state 無效；既有檔案已保留。"
        case .artifactInstability: return "同一 MCP release 的工具描述不一致；已 fail closed。"
        case .artifactNotFound: return "尚未找到 bundled MCP compatibility artifact。"
        case .unreadableArtifact: return "無法讀取 bundled MCP compatibility artifact。"
        }
    }
}
