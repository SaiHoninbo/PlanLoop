import Foundation

struct CurrentGoalRepoBindingReadback: Decodable, Equatable, Sendable {
    let bindingId: String
    let workspaceId: String
    let sessionId: String
    let goalId: String
    let goalVersionId: String
    let goalVersion: Int
    let legacyActiveGoalRef: String
    let repositoryId: String
    let canonicalRemoteIdentity: String
    let branch: String
    let inheritedHead: String
    let inheritedStatusDigest: String
    let authorityRevision: Int
    let boundAt: String
    let boundByUserId: String

    init(
        bindingId: String,
        workspaceId: String,
        sessionId: String,
        goalId: String,
        goalVersionId: String,
        goalVersion: Int,
        legacyActiveGoalRef: String,
        repositoryId: String,
        canonicalRemoteIdentity: String,
        branch: String,
        inheritedHead: String,
        inheritedStatusDigest: String,
        authorityRevision: Int,
        boundAt: String,
        boundByUserId: String,
    ) {
        self.bindingId = bindingId
        self.workspaceId = workspaceId
        self.sessionId = sessionId
        self.goalId = goalId
        self.goalVersionId = goalVersionId
        self.goalVersion = goalVersion
        self.legacyActiveGoalRef = legacyActiveGoalRef
        self.repositoryId = repositoryId
        self.canonicalRemoteIdentity = canonicalRemoteIdentity
        self.branch = branch
        self.inheritedHead = inheritedHead
        self.inheritedStatusDigest = inheritedStatusDigest
        self.authorityRevision = authorityRevision
        self.boundAt = boundAt
        self.boundByUserId = boundByUserId
    }

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case bindingId, workspaceId, sessionId, goalId, goalVersionId, goalVersion,
             legacyActiveGoalRef, repositoryId, canonicalRemoteIdentity, branch,
             inheritedHead, inheritedStatusDigest, authorityRevision, boundAt, boundByUserId
    }

    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        bindingId = try value.decode(String.self, forKey: .bindingId)
        workspaceId = try value.decode(String.self, forKey: .workspaceId)
        sessionId = try value.decode(String.self, forKey: .sessionId)
        goalId = try value.decode(String.self, forKey: .goalId)
        goalVersionId = try value.decode(String.self, forKey: .goalVersionId)
        goalVersion = try value.decode(Int.self, forKey: .goalVersion)
        legacyActiveGoalRef = try value.decode(String.self, forKey: .legacyActiveGoalRef)
        repositoryId = try value.decode(String.self, forKey: .repositoryId)
        canonicalRemoteIdentity = try value.decode(String.self, forKey: .canonicalRemoteIdentity)
        branch = try value.decode(String.self, forKey: .branch)
        inheritedHead = try value.decode(String.self, forKey: .inheritedHead)
        inheritedStatusDigest = try value.decode(String.self, forKey: .inheritedStatusDigest)
        authorityRevision = try value.decode(Int.self, forKey: .authorityRevision)
        boundAt = try value.decode(String.self, forKey: .boundAt)
        boundByUserId = try value.decode(String.self, forKey: .boundByUserId)
    }

    func isValid() -> Bool {
        let identifiers = [bindingId, workspaceId, sessionId, goalId, goalVersionId, repositoryId, boundByUserId]
        return identifiers.allSatisfy { UUID(uuidString: $0) != nil }
            && !legacyActiveGoalRef.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && goalVersion > 0
            && authorityRevision > 0
            && !canonicalRemoteIdentity.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !branch.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !inheritedHead.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && inheritedStatusDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil
            && Self.parseTimestamp(boundAt) != nil
    }

    private static func parseTimestamp(_ value: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = fractional.date(from: value) { return date }
        return ISO8601DateFormatter().date(from: value)
    }
}

struct GoalRepoBindingSuccessorRequest: Encodable, Equatable, Sendable {
    let predecessorBindingId: String
    let workspaceId: String
    let sessionId: String
    let goalId: String
    let goalVersionId: String
    let expectedAuthorityRevision: Int
    let repositoryId: String
    let canonicalRemoteIdentity: String
    let branch: String
    let inheritedHead: String
    let inheritedStatusDigest: String
}

struct GoalRepoSessionBindingRepairPreview: Equatable, Sendable {
    let currentBinding: CurrentGoalRepoBindingReadback
    let sessionAuthorityRevision: Int
    let root: RepoRoot
    let checkoutBranch: String
    let observedHead: String
    let observedStatusDigest: String
    let deviceRepositoryLocationId: String
    let deviceRepositoryLocationRevision: Int
    let repositoryRegistryRevision: Int

    var successorAuthorityRevision: Int { sessionAuthorityRevision + 1 }
}

struct GoalRepoSessionBindingRepairResult: Equatable, Sendable {
    let binding: CurrentGoalRepoBindingReadback
    let authorityRefreshed: Bool
    let readonlyCapabilityReady: Bool
    let message: String
}
