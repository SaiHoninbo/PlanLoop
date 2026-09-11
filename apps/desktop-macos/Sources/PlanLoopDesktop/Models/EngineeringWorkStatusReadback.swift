import Foundation

/// Presentation states for one readback dimension. This is deliberately not
/// a lifecycle owner or an authority state machine.
enum EngineeringReadbackStatus: String, CaseIterable, Equatable, Sendable {
    case fresh = "FRESH"
    case partial = "PARTIAL"
    case stale = "STALE"
    case unavailable = "UNAVAILABLE"
    case ambiguous = "AMBIGUOUS"
    case notProven = "NOT_PROVEN"

    var title: String {
        switch self {
        case .fresh: return "Fresh"
        case .partial: return "Partial"
        case .stale: return "Stale"
        case .unavailable: return "Unavailable"
        case .ambiguous: return "Ambiguous"
        case .notProven: return "Not proven"
        }
    }
}

enum EngineeringReadbackClaimLevel: String, CaseIterable, Equatable, Sendable {
    case noLocalRepoClaim = "NO_LOCAL_REPO_CLAIM"
    case identifiedOnly = "IDENTIFIED_ONLY"
    case partialRepoEvidence = "PARTIAL_REPO_EVIDENCE"
    case freshRepoEvidence = "FRESH_REPO_EVIDENCE"
    case verifiedEvidence = "VERIFIED_EVIDENCE"
    case executionEvidence = "EXECUTION_EVIDENCE"

    var title: String {
        switch self {
        case .noLocalRepoClaim: return "No local Repo claim"
        case .identifiedOnly: return "Identified only"
        case .partialRepoEvidence: return "Partial Repo evidence"
        case .freshRepoEvidence: return "Fresh Repo evidence"
        case .verifiedEvidence: return "Verified evidence"
        case .executionEvidence: return "Execution evidence"
        }
    }
}

enum EngineeringReadbackContinuationDecision: String, CaseIterable, Equatable, Sendable {
    case continueAllowed = "CONTINUE_ALLOWED"
    case reconcileAndContinue = "RECONCILE_AND_CONTINUE"
    case pmDecisionRequired = "PM_DECISION_REQUIRED"
    case notProven = "NOT_PROVEN"

    var title: String {
        switch self {
        case .continueAllowed: return "CONTINUE_ALLOWED"
        case .reconcileAndContinue: return "RECONCILE_AND_CONTINUE"
        case .pmDecisionRequired: return "PM_DECISION_REQUIRED"
        case .notProven: return "NOT_PROVEN"
        }
    }
}

struct EngineeringReadbackField: Equatable, Sendable {
    let value: String
    let status: EngineeringReadbackStatus
    let reason: String
}

struct EngineeringRepositoryExecutionCoverage: Equatable, Sendable {
    let completeness: String
    let returnedCount: Int
    let truncated: Bool
}

struct EngineeringWorkStatusReadback: Equatable, Sendable {
    let goalIntent: EngineeringReadbackField
    let providerThread: EngineeringProviderThreadReadback?
    let repositoryExecutions: [EngineeringRepositoryExecutionReadback]
    let repositoryExecutionCoverage: EngineeringRepositoryExecutionCoverage
    let repository: EngineeringReadbackField
    let branch: EngineeringReadbackField
    let worktree: EngineeringReadbackField
    let localReality: EngineeringReadbackField
    let frozenRequiredScope: EngineeringReadbackField
    let evidenceCeiling: EngineeringReadbackField
    let writer: EngineeringReadbackField
    let authority: EngineeringReadbackField
    let continuation: EngineeringReadbackContinuationDecision
    let continuationReason: String
    let contentIsReadonly: Bool
    let executionAuthority: Bool

    static let empty = EngineeringWorkStatusReadback(
        goalIntent: EngineeringReadbackField(value: "未證明 Goal / Intent", status: .notProven, reason: "目前沒有 authoritative Goal / Intent readback。"),
        providerThread: nil,
        repositoryExecutions: [],
        repositoryExecutionCoverage: EngineeringRepositoryExecutionCoverage(completeness: "COMPLETE", returnedCount: 0, truncated: false),
        repository: EngineeringReadbackField(value: "未加入 Repo", status: .unavailable, reason: "先加入本機 Repo 才能建立 readback。"),
        branch: EngineeringReadbackField(value: "未證明 branch", status: .notProven, reason: "目前沒有 branch readback。"),
        worktree: EngineeringReadbackField(value: "未證明 worktree", status: .notProven, reason: "目前沒有 worktree readback。"),
        localReality: EngineeringReadbackField(value: "Unavailable", status: .unavailable, reason: "尚未取得本機 Repo 現實。"),
        frozenRequiredScope: EngineeringReadbackField(value: "未證明 frozen required scope", status: .notProven, reason: "Desktop 尚未接入 Engineering Intent frozen-scope readback。"),
        evidenceCeiling: EngineeringReadbackField(value: EngineeringReadbackClaimLevel.noLocalRepoClaim.title, status: .notProven, reason: "沒有本機 Repo readback 就不宣稱 evidence。"),
        writer: EngineeringReadbackField(value: "未證明 writer custody", status: .notProven, reason: "Desktop 不從 reconnect 推導 writer custody。"),
        authority: EngineeringReadbackField(value: "未證明 authority", status: .notProven, reason: "尚未取得 Cloud authority readback。"),
        continuation: .notProven,
        continuationReason: "readback 尚未完成；此面不會自動授權續跑。",
        contentIsReadonly: true,
        executionAuthority: false,
    )
}

struct EngineeringRepositoryObservation: Equatable, Sendable {
    let root: RepoRoot
    let currentBranch: String?
    let currentHead: String?
    let currentStatusDigest: String?
    let status: EngineeringReadbackStatus
    let reason: String
}

enum EngineeringWorkStatusReadbackResolver {
    static func resolve(
        authoritative: EngineeringWorkStatusCloudReadback,
        localObservation: EngineeringRepositoryObservation?,
    ) -> EngineeringWorkStatusReadback {
        let goalStatus: EngineeringReadbackStatus = authoritative.goal.goalId != nil && authoritative.goal.goalVersionId != nil ? .fresh : .partial
        let goal = EngineeringReadbackField(
            value: "Goal: \(authoritative.goal.goalRef ?? "未證明") · Intent: \(authoritative.goal.intentId) · revision \(authoritative.goal.intentRevision)",
            status: goalStatus,
            reason: "來源為 Cloud authoritative engineering work-status readback；不代表執行授權。",
        )
        // The Cloud client validates this field against the signed request,
        // but keep the presentation layer fail-closed as well: a malformed or
        // test-double Cloud response must not turn caller-supplied repository
        // facts into a fresh authoritative claim.
        let observationAttested = authoritative.localObservationAttestation.status == "ATTESTED"
        let attestedReality = authoritative.localObservation.map {
            $0.coherence == "COHERENT" && $0.worktreeIdentity == "PROVEN" && $0.goalWorktreeBinding == "PROVEN"
        } ?? false
        let cloudFreshness = observationAttested
            ? status(from: authoritative.freshness)
            : statusWithoutObservationAttestation(from: authoritative.freshness)
        let boundedCloudFreshness: EngineeringReadbackStatus = cloudFreshness == .fresh && !attestedReality ? .partial : cloudFreshness
        let localStatus = mergedStatus(
            localObservation?.status,
            boundedCloudFreshness,
        )
        let repository = EngineeringReadbackField(
            value: "\(localObservation?.root.alias ?? authoritative.repository.repositoryId ?? "Repo 未證明") · \(authoritative.repository.canonicalRemoteIdentity ?? "remote 未證明")",
            status: localStatus,
            reason: "Repo identity／binding 來自 Cloud authority；本機 path 仍只在 Desktop 顯示。",
        )
        let providerThread = providerThread(from: authoritative.providerThread)
        let repositoryExecutions = authoritative.repositoryExecutions.compactMap(repositoryExecution(from:))
        let repositoryExecutionCoverage = authoritative.repositoryExecutionCoverage.map {
            EngineeringRepositoryExecutionCoverage(completeness: $0.completeness, returnedCount: $0.returnedCount, truncated: $0.truncated)
        } ?? EngineeringRepositoryExecutionCoverage(completeness: "COMPLETE", returnedCount: repositoryExecutions.count, truncated: false)
        let branchValue = authoritative.repository.currentBranch ?? authoritative.repository.branch ?? localObservation?.currentBranch ?? "branch 未證明"
        let branch = EngineeringReadbackField(
            value: branchValue,
            status: branchValue == "branch 未證明" ? .notProven : localStatus,
            reason: authoritative.repository.currentBranch != nil ? "來自 Cloud composition 的 current local observation。" : "來自 authoritative repository binding；current checkout branch 尚未完整證明。",
        )
        let worktree = EngineeringReadbackField(
            value: localObservation?.root.path ?? "worktree 未證明",
            status: localObservation == nil ? .notProven : localStatus,
            reason: "worktree path 僅在本機顯示；未上傳 path 或 source。",
        )
        let localReality = EngineeringReadbackField(
            value: localStatus.title,
            status: localStatus,
            reason: localObservation.map { observation in
                let cloudStatus = boundedCloudFreshness
                return observation.status == cloudStatus
                    ? observation.reason
                    : "\(observation.reason) Cloud freshness=\(authoritative.freshness)；以較保守狀態呈現。"
            } ?? "Cloud 已回傳 authoritative composition，但 Desktop 尚未取得完整 local Repo observation。",
        )
        let frozenScope = authoritative.goal.frozenScopeDigest.map {
            EngineeringReadbackField(value: $0, status: .fresh, reason: "由 Cloud authoritative Engineering Intent frozenScopeDigest 證明。")
        } ?? EngineeringReadbackField(value: "未證明 frozen required scope", status: .notProven, reason: "Cloud readback 沒有可驗證的 frozenScopeDigest。")
        let evidenceLevel = observationAttested
            ? authoritative.evidenceCeiling.level
            : downgradedEvidenceCeiling(from: authoritative.evidenceCeiling.level)
        let evidenceStatus = evidenceCeilingStatus(from: evidenceLevel)
        let evidence = EngineeringReadbackField(
            value: evidenceLevel,
            status: evidenceStatus,
            reason: "\(authoritative.evidenceCeiling.reason) P1 applicability=\(authoritative.evidence.applicability)：\(authoritative.evidence.reasons.joined(separator: ", ")).",
        )
        let writerStatus: EngineeringReadbackStatus = authoritative.writer.writerAuthority == "ACTIVE" || authoritative.writer.writerAuthority == "RELEASED" ? .fresh : .notProven
        let writer = EngineeringReadbackField(
            value: authoritative.writer.leaseId.map { "\(authoritative.writer.writerAuthority) · lease \($0)" } ?? authoritative.writer.writerAuthority,
            status: writerStatus,
            reason: "由 Cloud writer custody ledger readback 投影；reconnect 不會恢復 writer。",
        )
        let authorityStatus = status(from: authoritative.authorityRevision.status)
        let authority = EngineeringReadbackField(
            value: "Cloud authority · revision \(authoritative.authorityRevision.value)",
            status: authorityStatus,
            reason: authoritative.authorityRevision.reason,
        )
        let continuation = continuation(from: authoritative.reconciliation.decision)
        return EngineeringWorkStatusReadback(
            goalIntent: goal,
            providerThread: providerThread,
            repositoryExecutions: repositoryExecutions,
            repositoryExecutionCoverage: repositoryExecutionCoverage,
            repository: repository,
            branch: branch,
            worktree: worktree,
            localReality: localReality,
            frozenRequiredScope: frozenScope,
            evidenceCeiling: evidence,
            writer: writer,
            authority: authority,
            continuation: continuation,
            continuationReason: "\(authoritative.reconciliation.reasons.joined(separator: ", "))。\(authoritative.reconciliation.decision == "CONTINUE_ALLOWED" ? "這只代表條件相容，不等於 execution authorization。" : "需依既有 authority／PM 路徑處理；此 readback 不會自動續跑。")",
            contentIsReadonly: true,
            executionAuthority: false,
        )
    }

    private static func providerThread(
        from cloud: EngineeringWorkStatusCloudProviderThread?,
    ) -> EngineeringProviderThreadReadback? {
        guard let cloud,
              !cloud.providerThreadId.isEmpty,
              !cloud.providerGoalId.isEmpty else {
            return nil
        }
        let terminalAt = parseDate(cloud.terminalAt)
        let observedAt = parseDate(cloud.observedAt)
        let expiresAt = parseDate(cloud.expiresAt)
        let status: EngineeringReadbackStatus
        switch cloud.executionState {
        case "ACTIVE_ATTESTED", "TERMINAL": status = .fresh
        case "BOUND_NOT_PROVEN": status = .partial
        default: status = .notProven
        }
        return EngineeringProviderThreadReadback(
            providerGoalID: cloud.providerGoalId,
            providerThreadID: cloud.providerThreadId,
            lifecycleState: cloud.executionState,
            reusable: cloud.reusable,
            objective: cloud.objective,
            observedAt: observedAt,
            expiresAt: expiresAt,
            terminalDisposition: cloud.terminalDisposition,
            terminalAt: terminalAt,
            status: status,
        )
    }

    private static func repositoryExecution(
        from cloud: EngineeringWorkStatusCloudRepositoryExecution,
    ) -> EngineeringRepositoryExecutionReadback? {
        guard !cloud.goalId.isEmpty,
              !cloud.goalRepoBindingId.isEmpty,
              !cloud.providerGoalId.isEmpty,
              !cloud.providerThreadBindingId.isEmpty,
              !cloud.providerThreadId.isEmpty else {
            return nil
        }
        let terminalAt = parseDate(cloud.terminalAt)
        let observedAt = parseDate(cloud.observedAt)
        let expiresAt = parseDate(cloud.expiresAt)
        let status: EngineeringReadbackStatus
        switch cloud.executionState {
        case "ACTIVE_ATTESTED", "TERMINAL": status = .fresh
        case "BOUND_NOT_PROVEN": status = .partial
        default: status = .notProven
        }
        return EngineeringRepositoryExecutionReadback(
            id: cloud.providerThreadBindingId,
            goalID: cloud.goalId,
            goalRef: cloud.goalRef,
            goalRepoBindingID: cloud.goalRepoBindingId,
            providerGoalID: cloud.providerGoalId,
            providerThreadBindingID: cloud.providerThreadBindingId,
            providerThreadID: cloud.providerThreadId,
            reusable: cloud.reusable,
            objective: cloud.objective,
            lifecycleState: cloud.executionState,
            observedAt: observedAt,
            expiresAt: expiresAt,
            terminalDisposition: cloud.terminalDisposition,
            terminalAt: terminalAt,
            status: status,
        )
    }

    private static func parseDate(_ raw: String?) -> Date? {
        guard let raw else { return nil }
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.date(from: raw) ?? ISO8601DateFormatter().date(from: raw)
    }

    private static func status(from raw: String) -> EngineeringReadbackStatus {
        switch raw {
        case "FRESH", "PROVEN", "MATCH", "REFRESHED", "ACTIVE", "RELEASED": return .fresh
        case "PARTIAL": return .partial
        case "STALE", "EXPIRED", "SUPERSEDED", "FENCED": return .stale
        case "UNAVAILABLE": return .unavailable
        case "AMBIGUOUS": return .ambiguous
        default: return .notProven
        }
    }

    private static func statusWithoutObservationAttestation(from raw: String) -> EngineeringReadbackStatus {
        switch raw {
        case "FRESH": return .notProven
        default: return status(from: raw)
        }
    }

    private static func downgradedEvidenceCeiling(from raw: String) -> String {
        switch raw {
        case "FRESH_REPO_EVIDENCE", "VERIFIED_EVIDENCE", "EXECUTION_EVIDENCE": return EngineeringReadbackClaimLevel.partialRepoEvidence.rawValue
        default: return raw
        }
    }

    /// Cloud freshness is an authoritative correlation check; a local
    /// observation can add detail but may never make a Cloud-stale readback
    /// look fresh. The merge therefore keeps the most conservative status.
    private static func mergedStatus(
        _ local: EngineeringReadbackStatus?,
        _ cloud: EngineeringReadbackStatus,
    ) -> EngineeringReadbackStatus {
        guard let local else { return cloud }
        if local == .unavailable || cloud == .unavailable { return .unavailable }
        if local == .ambiguous || cloud == .ambiguous { return .ambiguous }
        if local == .stale || cloud == .stale { return .stale }
        if local == .partial || cloud == .partial { return .partial }
        if local == .notProven || cloud == .notProven { return .notProven }
        return .fresh
    }

    private static func evidenceCeilingStatus(from raw: String) -> EngineeringReadbackStatus {
        switch raw {
        case "FRESH_REPO_EVIDENCE", "VERIFIED_EVIDENCE", "EXECUTION_EVIDENCE": return .fresh
        case "IDENTIFIED_ONLY", "PARTIAL_REPO_EVIDENCE": return .partial
        default: return .notProven
        }
    }

    private static func continuation(from raw: String) -> EngineeringReadbackContinuationDecision {
        switch raw {
        case "CONTINUE_ALLOWED": return .continueAllowed
        case "RECONCILE_AND_CONTINUE": return .reconcileAndContinue
        case "PM_DECISION_REQUIRED": return .pmDecisionRequired
        default: return .notProven
        }
    }

    static func resolve(
        configuration: DesktopConfiguration,
        identity: DesktopIdentityLifecycleSnapshot,
        authority: DesktopIdentityAuthority?,
        repositoryObservation: EngineeringRepositoryObservation?,
    ) -> EngineeringWorkStatusReadback {
        let authoritativeGoal = authority?.activeGoalRef?.nilIfEmpty
        let configuredIntent = configuration.projectRef.nilIfEmpty
        let goal = authoritativeGoal ?? configuredIntent
        let goalStatus: EngineeringReadbackStatus
        if authoritativeGoal != nil, identity.state == .active {
            goalStatus = .fresh
        } else if goal != nil {
            goalStatus = .partial
        } else {
            goalStatus = .notProven
        }
        let goalIntent = EngineeringReadbackField(
            value: "Goal: \(goal ?? "未證明") · Intent: \(configuredIntent ?? "未證明")",
            status: goalStatus,
            reason: authoritativeGoal != nil && identity.state == .active
                ? "來源為既有 active Cloud authority；不代表執行授權。"
                : goal == nil
                    ? "目前沒有 authoritative Goal / Intent identity。"
                    : "目前只有 Desktop project reference；尚未由 authoritative Goal authority 證明。",
        )

        let repositoryField: EngineeringReadbackField
        let branchField: EngineeringReadbackField
        let worktreeField: EngineeringReadbackField
        let realityField: EngineeringReadbackField
        if let observation = repositoryObservation {
            repositoryField = EngineeringReadbackField(
                value: "\(observation.root.alias) · \(observation.root.normalizedRemoteIdentity ?? "remote 未證明")",
                status: observation.status,
                reason: observation.reason,
            )
            branchField = EngineeringReadbackField(
                value: observation.currentBranch ?? "branch 未證明",
                status: observation.currentBranch == nil ? .notProven : observation.status,
                reason: observation.currentBranch == nil ? "Git checkout branch 尚未讀取。" : "來自本次唯讀 Git readback。",
            )
            worktreeField = EngineeringReadbackField(
                value: observation.root.path,
                status: observation.status,
                reason: "worktree path 僅在本機顯示；未上傳 path 或 source。",
            )
            realityField = EngineeringReadbackField(
                value: observation.status.title,
                status: observation.status,
                reason: observation.reason,
            )
        } else {
            repositoryField = EngineeringReadbackField(value: "未加入 Repo", status: .unavailable, reason: "目前沒有可用的本機 Repo。")
            branchField = EngineeringReadbackField(value: "branch 未證明", status: .notProven, reason: "沒有 Repo 就不宣稱 branch。")
            worktreeField = EngineeringReadbackField(value: "worktree 未證明", status: .notProven, reason: "沒有 Repo 就不宣稱 worktree。")
            realityField = EngineeringReadbackField(value: "Unavailable", status: .unavailable, reason: "本機 Repo 尚未可用。")
        }

        let frozenScope = EngineeringReadbackField(
            value: "未證明 frozen required scope",
            status: .notProven,
            reason: "Desktop 目前沒有安全的 Engineering Intent frozen-scope readback seam。",
        )
        let evidenceLevel: EngineeringReadbackClaimLevel
        switch realityField.status {
        case .fresh: evidenceLevel = .freshRepoEvidence
        case .partial: evidenceLevel = .partialRepoEvidence
        case .stale: evidenceLevel = .partialRepoEvidence
        case .unavailable, .ambiguous, .notProven: evidenceLevel = .noLocalRepoClaim
        }
        let evidence = EngineeringReadbackField(
            value: evidenceLevel.title,
            status: realityField.status == .fresh ? .fresh : realityField.status,
            reason: "此處只投影本機 Repo readback；不把 runtime／PM acceptance／execution evidence 混入。",
        )

        let authorityField: EngineeringReadbackField
        if let authority {
            authorityField = EngineeringReadbackField(
                value: "Cloud authority active · revision \(authority.authorityRevision)",
                status: identity.state == .active ? .fresh : .stale,
                reason: "來自既有 DesktopIdentityLifecycle authority readback；不能由此面授予執行權。",
            )
        } else {
            authorityField = EngineeringReadbackField(value: "未證明 authority", status: .notProven, reason: "目前沒有 active Cloud authority。")
        }
        let writerField = EngineeringReadbackField(
            value: "未證明 writer custody",
            status: .notProven,
            reason: "現有 Desktop readback 沒有可安全投影的 writer custody identity；reconnect 不會恢復 writer。",
        )

        let continuationReason: String
        if identity.state != .active {
            continuationReason = "Desktop identity 尚未 active；無法證明 Goal、authority 與 writer continuity。"
        } else if realityField.status != .fresh {
            continuationReason = "本機 Repo 現實不是 Fresh；不能安全恢復續跑。"
        } else {
            continuationReason = "條件只能在 readback 中呈現；Desktop 尚未接入 continuation enforcement，且 CONTINUE_ALLOWED 不等於 execution authorization。"
        }
        return EngineeringWorkStatusReadback(
            goalIntent: goalIntent,
            providerThread: nil,
            repositoryExecutions: [],
            repositoryExecutionCoverage: EngineeringRepositoryExecutionCoverage(completeness: "COMPLETE", returnedCount: 0, truncated: false),
            repository: repositoryField,
            branch: branchField,
            worktree: worktreeField,
            localReality: realityField,
            frozenRequiredScope: frozenScope,
            evidenceCeiling: evidence,
            writer: writerField,
            authority: authorityField,
            continuation: .pmDecisionRequired,
            continuationReason: continuationReason,
            contentIsReadonly: true,
            executionAuthority: false,
        )
    }
}

private extension String {
    var nilIfEmpty: String? {
        isEmpty ? nil : self
    }
}
