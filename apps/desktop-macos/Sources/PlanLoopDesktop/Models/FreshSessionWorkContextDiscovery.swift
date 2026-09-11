import Foundation

/// Cloud-authoritative, read-only facts used when a new Desktop/Host session
/// has not yet established a ControlSession.  This model deliberately keeps
/// candidate resolution separate from Goal/session mutation and does not carry
/// OAuth material or execution authority.
struct FreshSessionWorkContextDiscoveryWorkspaceCandidate: Decodable, Equatable, Sendable {
    let organizationId: String
    let workspaceId: String
    let membershipId: String?
    let role: String
    let status: String
    let displayName: String?

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case organizationId, workspaceId, membershipId, role, status, displayName
    }

    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        organizationId = try value.decode(String.self, forKey: .organizationId)
        workspaceId = try value.decode(String.self, forKey: .workspaceId)
        membershipId = try value.decodeIfPresent(String.self, forKey: .membershipId)
        role = try value.decode(String.self, forKey: .role)
        status = try value.decode(String.self, forKey: .status)
        displayName = try value.decodeIfPresent(String.self, forKey: .displayName)
    }
}

struct FreshSessionWorkContextDiscoveryIntentCandidate: Decodable, Equatable, Sendable {
    let intentId: String
    let revision: Int
    let state: String
    let goalLinked: Bool
    let goalId: String?
    let updatedAt: String

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case intentId, revision, state, goalLinked, goalId, updatedAt
    }

    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        intentId = try value.decode(String.self, forKey: .intentId)
        revision = try value.decode(Int.self, forKey: .revision)
        state = try value.decode(String.self, forKey: .state)
        goalLinked = try value.decode(Bool.self, forKey: .goalLinked)
        goalId = try value.decodeIfPresent(String.self, forKey: .goalId)
        updatedAt = try value.decode(String.self, forKey: .updatedAt)
    }
}

struct FreshSessionWorkContextDiscoveryRepositoryCandidate: Decodable, Equatable, Sendable {
    let organizationId: String
    let workspaceId: String
    let repositoryId: String
    let canonicalAlias: String
    let displayName: String
    let status: String

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case organizationId, workspaceId, repositoryId, canonicalAlias, displayName, status
    }

    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        organizationId = try value.decode(String.self, forKey: .organizationId)
        workspaceId = try value.decode(String.self, forKey: .workspaceId)
        repositoryId = try value.decode(String.self, forKey: .repositoryId)
        canonicalAlias = try value.decode(String.self, forKey: .canonicalAlias)
        displayName = try value.decode(String.self, forKey: .displayName)
        status = try value.decode(String.self, forKey: .status)
    }
}

struct FreshSessionWorkContextDiscoveryCloudReadback: Decodable, Equatable, Sendable {
    let kind: String
    let version: Int
    let authority: String
    let source: String
    let observedAt: String
    let identityResolution: String
    let workspaceResolution: String
    let workspaceCandidates: [FreshSessionWorkContextDiscoveryWorkspaceCandidate]
    let selectedWorkspaceId: String?
    let workspaceScopeCompleteness: String
    let repositoryResolution: String
    let repositoryCandidates: [FreshSessionWorkContextDiscoveryRepositoryCandidate]
    let selectedRepositoryId: String?
    let repositoryScopeCompleteness: String
    let repositoryId: String?
    let intentResolution: String
    let candidates: [FreshSessionWorkContextDiscoveryIntentCandidate]
    let selectedIntentId: String?
    let intentScopeCompleteness: String
    let conflicts: [String]
    let executionAuthorized: Bool
    let contentDigest: String

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case kind, version, authority, source, observedAt, identityResolution,
             workspaceResolution, workspaceCandidates, selectedWorkspaceId,
             workspaceScopeCompleteness, repositoryResolution, repositoryCandidates,
             selectedRepositoryId, repositoryScopeCompleteness, repositoryId, intentResolution,
             candidates, selectedIntentId, intentScopeCompleteness, conflicts,
             executionAuthorized, contentDigest
    }

    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        kind = try value.decode(String.self, forKey: .kind)
        version = try value.decode(Int.self, forKey: .version)
        authority = try value.decode(String.self, forKey: .authority)
        source = try value.decode(String.self, forKey: .source)
        observedAt = try value.decode(String.self, forKey: .observedAt)
        identityResolution = try value.decode(String.self, forKey: .identityResolution)
        workspaceResolution = try value.decode(String.self, forKey: .workspaceResolution)
        workspaceCandidates = try value.decode([FreshSessionWorkContextDiscoveryWorkspaceCandidate].self, forKey: .workspaceCandidates)
        selectedWorkspaceId = try value.decodeIfPresent(String.self, forKey: .selectedWorkspaceId)
        workspaceScopeCompleteness = try value.decode(String.self, forKey: .workspaceScopeCompleteness)
        repositoryResolution = try value.decode(String.self, forKey: .repositoryResolution)
        repositoryCandidates = try value.decode([FreshSessionWorkContextDiscoveryRepositoryCandidate].self, forKey: .repositoryCandidates)
        selectedRepositoryId = try value.decodeIfPresent(String.self, forKey: .selectedRepositoryId)
        repositoryScopeCompleteness = try value.decode(String.self, forKey: .repositoryScopeCompleteness)
        repositoryId = try value.decodeIfPresent(String.self, forKey: .repositoryId)
        intentResolution = try value.decode(String.self, forKey: .intentResolution)
        candidates = try value.decode([FreshSessionWorkContextDiscoveryIntentCandidate].self, forKey: .candidates)
        selectedIntentId = try value.decodeIfPresent(String.self, forKey: .selectedIntentId)
        intentScopeCompleteness = try value.decode(String.self, forKey: .intentScopeCompleteness)
        conflicts = try value.decode([String].self, forKey: .conflicts)
        executionAuthorized = try value.decode(Bool.self, forKey: .executionAuthorized)
        contentDigest = try value.decode(String.self, forKey: .contentDigest)
    }
}

/// Presentation-only state.  `.loaded` is still a candidate readback: the
/// Desktop must not silently bind a session or create an Intent from it.
enum FreshSessionWorkContextDiscoveryState: Equatable, Sendable {
    case idle
    case loading
    case loaded(FreshSessionWorkContextDiscoveryCloudReadback)
    case unavailable(String)

    static let initial: Self = .idle

    var readback: FreshSessionWorkContextDiscoveryCloudReadback? {
        guard case .loaded(let readback) = self else { return nil }
        return readback
    }

    var title: String {
        switch self {
        case .idle: return "尚未解析"
        case .loading: return "正在解析"
        case .loaded: return "已取得唯讀候選"
        case .unavailable: return "無法解析"
        }
    }
}
