import Foundation

@MainActor
final class MCPCompatibilityService {
    nonisolated static let chatGPTReadbackAuthority = "EXPLICIT_CHATGPT_READBACK"

    private let store: MCPCompatibilityStore
    private(set) var document: MCPCompatibilityDocument
    private(set) var state: MCPCompatibilityState

    init(store: MCPCompatibilityStore = MCPCompatibilityStore()) {
        self.store = store
        self.document = store.load()
        self.state = Self.makeState(document: document, releaseChange: Self.releaseChange(for: document))
    }

    /// Observe the descriptor returned by a local runtime. The optional
    /// release key comes from the bundle-only surface artifact and is never
    /// inferred from a ChatGPT or connector response.
    @discardableResult
    func observeRuntimeToolsList(
        _ data: Data,
        releaseKey: String? = nil,
        appVersion: String? = nil,
        runtimeVersion: String? = nil,
        observedAt: Date = Date(),
    ) throws -> MCPCompatibilityState {
        let payload = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        if let rawReleaseKey = payload?["release_key"], !(rawReleaseKey is String) {
            throw MCPCompatibilityServiceError.invalidArtifact
        }
        let artifactReleaseKey = payload?["release_key"] as? String
        var artifact: MCPCompatibilityArtifact?
        if payload?["schema_version"] != nil {
            let decoder = JSONDecoder()
            guard let decoded = try? decoder.decode(MCPCompatibilityArtifact.self, from: data),
                  let validated = try? decoded.validated() else { throw MCPCompatibilityServiceError.invalidArtifact }
            artifact = validated
            let resolvedAppVersion = appVersion ?? validated.appVersion
            if resolvedAppVersion != validated.appVersion {
                throw MCPCompatibilityServiceError.invalidArtifact
            }
            if let supplied = releaseKey, supplied.caseInsensitiveCompare(validated.releaseKey) != .orderedSame {
                throw MCPCompatibilityServiceError.invalidArtifact
            }
        }
        if let supplied = releaseKey, let embedded = artifactReleaseKey,
           supplied.caseInsensitiveCompare(embedded) != .orderedSame {
            throw MCPCompatibilityServiceError.invalidArtifact
        }
        if let embedded = artifactReleaseKey,
           embedded.range(of: "^[0-9a-fA-F]{64}$", options: .regularExpression) == nil {
            throw MCPCompatibilityServiceError.invalidReleaseKey
        }
        let toolsData: Data
        if let artifactTools = payload?["tools"] {
            toolsData = try JSONSerialization.data(withJSONObject: ["result": ["tools": artifactTools]])
        } else {
            toolsData = data
        }
        let surface = try MCPToolSurfaceFingerprint.make(from: toolsData)
        let resolvedReleaseKey = (releaseKey ?? artifactReleaseKey ?? surface.releaseKey ?? "UNKNOWN").lowercased()
        guard resolvedReleaseKey == "UNKNOWN" || resolvedReleaseKey.range(of: "^[0-9a-fA-F]{64}$", options: .regularExpression) != nil else {
            throw MCPCompatibilityServiceError.invalidReleaseKey
        }
        if let artifact {
            let artifactNames = artifact.toolNames
            let artifactPerTool = Dictionary(uniqueKeysWithValues: artifact.perToolDigests.map { ($0.name, $0.digest) })
            guard artifact.toolCount == surface.toolCount,
                  artifactNames == surface.toolNames,
                  artifactPerTool == surface.perToolDigest,
                  artifact.toolSurfaceDigest.caseInsensitiveCompare(surface.digest) == .orderedSame,
                  artifact.releaseKey.caseInsensitiveCompare(resolvedReleaseKey) == .orderedSame else {
                throw MCPCompatibilityServiceError.invalidArtifact
            }
        }
        let exactFrozenSurface = surface.toolNames == MCPCompatibilityArtifact.frozenToolNames
        let previous = document.currentRuntime?.surface
        let sameRelease = document.currentRuntime?.releaseKey == resolvedReleaseKey && resolvedReleaseKey != "UNKNOWN"
        if sameRelease, let previous,
           previous.algorithm != surface.algorithm ||
           previous.digest.caseInsensitiveCompare(surface.digest) != .orderedSame ||
           previous.toolCount != surface.toolCount ||
           previous.toolNames != surface.toolNames ||
           previous.perToolDigest != surface.perToolDigest {
            throw MCPCompatibilityServiceError.artifactInstability
        }
        if sameRelease, let previousRuntime = document.currentRuntime, previousRuntime.runtimeIdentity != nil {
            guard let artifact,
                  artifact.runtimeIdentity == previousRuntime.runtimeIdentity,
                  artifact.sourceIdentity == previousRuntime.sourceIdentity,
                  artifact.canonicalization == previousRuntime.canonicalizationVersion else {
                throw MCPCompatibilityServiceError.artifactInstability
            }
        }
        let calculatedReleaseChange = MCPCompatibilityResolver.releaseChange(previous: previous, current: surface, sameRelease: sameRelease)
        // A startup re-observation of the same release must not wash a durable
        // SCHEMA_CHANGED/TOOL_ADDED_REMOVED classification into IMPLEMENTATION_ONLY.
        // The descriptor is immutable for a release key; preserve the prior
        // classification once it has been persisted.
        let releaseChange = sameRelease ? (document.releaseChange ?? calculatedReleaseChange) : calculatedReleaseChange
        let previousDocument = document
        if let previousRuntime = document.currentRuntime, !sameRelease {
            document.previousRelease = MCPPreviousRelease(runtime: previousRuntime)
            document.lastVerifiedChatGPT = nil
        }
        document.appVersion = appVersion ?? artifact?.appVersion ?? document.appVersion
        document.runtimeVersion = runtimeVersion ?? artifact?.serverVersion ?? document.runtimeVersion
        document.minimumSupportedRuntime = artifact?.minimumSupportedRuntime ?? document.minimumSupportedRuntime
        document.maximumTestedRuntime = artifact?.maximumTestedRuntime ?? document.maximumTestedRuntime
        document.configSchemaVersion = MCPCompatibilityDocument.currentSchemaVersion
        // A positive compatibility result is reserved for the exact frozen
        // client-visible surface.  Generic observations remain useful for
        // release-change diagnostics, but arbitrary 17-name payloads cannot
        // claim compatibility.
        let compatibilityStatus: MCPCompatibilityStatus
        if artifact != nil && exactFrozenSurface && resolvedReleaseKey != "UNKNOWN" {
            compatibilityStatus = .compatible
        } else if resolvedReleaseKey == "UNKNOWN" {
            compatibilityStatus = .unknown
        } else {
            compatibilityStatus = .incompatible
        }
        document.compatibilityStatus = compatibilityStatus
        document.currentRuntime = MCPObservedRuntime(
            surface: surface,
            observedAt: observedAt,
            releaseKey: resolvedReleaseKey,
            runtimeIdentity: artifact?.runtimeIdentity,
            sourceIdentity: artifact?.sourceIdentity,
            canonicalizationVersion: artifact?.canonicalization,
        )
        document.releaseChange = releaseChange
        do {
            try store.save(document)
        } catch {
            document = previousDocument
            state = Self.makeState(document: document, releaseChange: Self.releaseChange(for: document))
            throw error
        }
        state = Self.makeState(document: document, releaseChange: releaseChange)
        return state
    }

    @discardableResult
    func recordChatGPTVerification(
        digest: String,
        evidenceId: String,
        endpointIdentity: String,
        verifiedAt: Date = Date(),
    ) throws -> MCPCompatibilityState {
        let normalizedEndpoint = endpointIdentity.trimmingCharacters(in: .whitespacesAndNewlines)
        let normalizedEvidence = evidenceId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard digest.range(of: "^[0-9a-fA-F]{64}$", options: .regularExpression) != nil,
              normalizedEvidence.utf8.count <= 256,
              !normalizedEvidence.isEmpty,
              normalizedEndpoint.range(of: "^[A-Za-z0-9_-]{16,256}$", options: .regularExpression) != nil else {
            throw MCPCompatibilityServiceError.invalidVerificationEvidence
        }
        guard let current = document.currentRuntime,
              document.compatibilityStatus == .compatible,
              current.releaseKey != "UNKNOWN",
              current.runtimeIdentity != nil,
              current.sourceIdentity != nil,
              current.canonicalizationVersion == MCPCompatibilityArtifact.canonicalizationVersion,
              current.digest.caseInsensitiveCompare(digest) == .orderedSame else {
            throw MCPCompatibilityServiceError.digestDoesNotMatchCurrentRuntime
        }
        let previousDocument = document
        document.lastVerifiedChatGPT = MCPChatGPTVerification(
            digest: digest.lowercased(),
            releaseKey: current.releaseKey,
            endpointIdentity: normalizedEndpoint,
            verifiedAt: verifiedAt,
            evidenceId: normalizedEvidence,
            authority: Self.chatGPTReadbackAuthority,
        )
        do {
            try store.save(document)
        } catch {
            document = previousDocument
            state = Self.makeState(document: document, releaseChange: Self.releaseChange(for: document))
            throw error
        }
        state = Self.makeState(document: document, releaseChange: state.releaseChange)
        return state
    }

    /// Compatibility overload retained for callers that do not yet have an
    /// endpoint identity; it can never produce CURRENT.
    @discardableResult
    func recordChatGPTVerification(
        digest: String,
        evidenceId: String,
        verifiedAt: Date = Date(),
    ) throws -> MCPCompatibilityState {
        try recordChatGPTVerification(digest: digest, evidenceId: evidenceId, endpointIdentity: "UNKNOWN", verifiedAt: verifiedAt)
    }

    private static func makeState(document: MCPCompatibilityDocument, releaseChange: MCPReleaseChange) -> MCPCompatibilityState {
        MCPCompatibilityState(
            currentRuntime: document.currentRuntime,
            previousRelease: document.previousRelease,
            releaseChange: releaseChange,
            refreshAdvice: MCPCompatibilityResolver.refreshAdvice(for: releaseChange, hasPreviousRelease: document.previousRelease != nil),
            compatibilityStatus: document.compatibilityStatus,
            connectorSync: MCPCompatibilityResolver.syncStatus(current: document.currentRuntime, verification: document.lastVerifiedChatGPT),
            lastVerifiedChatGPT: document.lastVerifiedChatGPT,
        )
    }

    private static func releaseChange(for document: MCPCompatibilityDocument) -> MCPReleaseChange {
        if let persisted = document.releaseChange { return persisted }
        guard let current = document.currentRuntime?.surface else { return .firstObserved }
        let previous = document.previousRelease?.surface
        let sameRelease = document.currentRuntime?.releaseKey == document.previousRelease?.releaseKey && document.currentRuntime?.releaseKey != "UNKNOWN"
        return MCPCompatibilityResolver.releaseChange(previous: previous, current: current, sameRelease: sameRelease)
    }
}

enum MCPCompatibilityServiceError: LocalizedError, Equatable {
    case invalidVerificationEvidence
    case digestDoesNotMatchCurrentRuntime
    case invalidReleaseKey
    case invalidArtifact
    case artifactInstability

    var errorDescription: String? {
        switch self {
        case .invalidVerificationEvidence: return "ChatGPT 驗證 evidence 必須包含 endpoint identity、digest 與 evidence ID"
        case .digestDoesNotMatchCurrentRuntime: return "ChatGPT 驗證 digest 與目前 runtime 不一致"
        case .invalidReleaseKey: return "MCP runtime release key 格式無效"
        case .invalidArtifact: return "MCP compatibility artifact 無效"
        case .artifactInstability: return "同一 MCP release 的工具描述不一致"
        }
    }
}
