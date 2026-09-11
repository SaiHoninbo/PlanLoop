import Foundation

/// Read-only temporal provenance for a handoff.  This is a projection of
/// existing readback evidence, not a lifecycle or authority store.
struct EngineeringTemporalProvenance: Equatable, Sendable {
    let observedAt: Date?
    let timeZoneIdentifier: String
    let freshnessBasis: String
    let freshness: EngineeringReadbackStatus

    static let notProven = EngineeringTemporalProvenance(
        observedAt: nil,
        timeZoneIdentifier: TimeZone.current.identifier,
        freshnessBasis: "No authoritative observed_at is available.",
        freshness: .notProven,
    )

    var observedAtLabel: String {
        guard let observedAt else { return "未證明 observed_at" }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.timeZone = TimeZone.current
        formatter.dateFormat = "yyyy-MM-dd HH:mm:ss ZZZZ"
        return formatter.string(from: observedAt)
    }
}

enum EngineeringExecutionProgress: Equatable, Sendable {
    case determinate(completed: Int, total: Int)
    case indeterminate
    case notProven

    var label: String {
        switch self {
        case let .determinate(completed, total): return String(completed) + "/" + String(total)
        case .indeterminate: return "進度未定（執行中）"
        case .notProven: return "未證明"
        }
    }
}

struct EngineeringChatProjection: Equatable, Sendable, Identifiable {
    let id: String
    let name: String
    let status: EngineeringReadbackStatus
    let activeTurnName: String?
    let progress: EngineeringExecutionProgress
    let elapsedSeconds: TimeInterval?
    let terminalState: String?
}

/// Read-only facts from the existing ProviderThreadBinding / provider
/// execution readback.  This is an input to presentation only; it does not
/// create a second thread or turn lifecycle.
struct EngineeringProviderThreadReadback: Equatable, Sendable {
    let providerGoalID: String
    let providerThreadID: String
    let lifecycleState: String
    let reusable: Bool
    let objective: String?
    let observedAt: Date?
    let expiresAt: Date?
    let terminalDisposition: String?
    let terminalAt: Date?
    let status: EngineeringReadbackStatus
}

/// Repo-wide execution identity. Kept separate from the current Goal's
/// provider-thread projection so multiple Goals on one Repo remain distinct.
struct EngineeringRepositoryExecutionReadback: Equatable, Sendable, Identifiable {
    let id: String
    let goalID: String
    let goalRef: String
    let goalRepoBindingID: String
    let providerGoalID: String
    let providerThreadBindingID: String
    let providerThreadID: String
    let reusable: Bool
    let objective: String?
    let lifecycleState: String
    let observedAt: Date?
    let expiresAt: Date?
    let terminalDisposition: String?
    let terminalAt: Date?
    let status: EngineeringReadbackStatus
}

struct EngineeringExecutionSurfaceProjection: Equatable, Sendable {
    let repositoryAlias: String
    let providerThread: EngineeringProviderThreadReadback?
    let repositoryExecutions: [EngineeringRepositoryExecutionReadback]
    let repositoryExecutionCoverage: EngineeringRepositoryExecutionCoverage
    let repositoryExecutionState: String
    let chats: [EngineeringChatProjection]
    let activeChatID: String?
    let status: EngineeringReadbackStatus
    let notification: String

    static let notProven = EngineeringExecutionSurfaceProjection(
        repositoryAlias: "Repo 未證明",
        providerThread: nil,
        repositoryExecutions: [],
        repositoryExecutionCoverage: EngineeringRepositoryExecutionCoverage(completeness: "COMPLETE", returnedCount: 0, truncated: false),
        repositoryExecutionState: "NOT_PROVEN",
        chats: [],
        activeChatID: nil,
        status: .notProven,
        notification: "目前沒有可信的 Repo＋Provider Thread 終止通知來源；不會自行推導或模擬通知。",
    )
}

struct EngineeringHandoffSnapshot: Equatable, Sendable {
    /// The actor that produced this projection.  This is deliberately
    /// separate from the engineering actor that owns a Goal/Turn.
    let observationActor: String
    /// The engineering executor is only shown when an existing authoritative
    /// provider readback proves it.  A read-only Desktop projection must not
    /// infer an executor from executionAuthority or writer custody alone.
    let engineeringActor: String
    let role: String
    let state: String
    let nextActor: String
    let goalIdentity: String
    let summary: String
    let provenance: EngineeringTemporalProvenance
    let execution: EngineeringExecutionSurfaceProjection

    static let empty = EngineeringHandoffSnapshot(
        observationActor: "Desktop 唯讀投影",
        engineeringActor: "NOT_PROVEN",
        role: "Desktop 唯讀投影",
        state: "NOT_PROVEN",
        nextActor: "NOT_PROVEN",
        goalIdentity: "Goal 未證明",
        summary: "尚未取得可供交接的 authoritative readback。",
        provenance: .notProven,
        execution: .notProven,
    )

    static func from(
        readback: EngineeringWorkStatusReadback,
        observedAt: Date? = nil,
        authoritativeGoal: String? = nil,
        repositoryAlias: String? = nil,
        providerThread: EngineeringProviderThreadReadback? = nil,
    ) -> EngineeringHandoffSnapshot {
        let localReality = readback.localReality.status
        let state = readback.continuation.rawValue
        let summary = [
            readback.goalIntent.value,
            readback.localReality.value,
            readback.continuationReason,
        ].joined(separator: "；")
        let provenance = EngineeringTemporalProvenance(
            observedAt: observedAt,
            timeZoneIdentifier: TimeZone.current.identifier,
            freshnessBasis: observedAt == nil
                ? "Engineering readback has no authoritative observed_at."
                : "Existing engineering readback observed_at; no new timestamp authority created.",
            freshness: observedAt == nil ? .notProven : localReality,
        )
        let primaryProviderThread = providerThread ?? readback.providerThread
        let executions = readback.repositoryExecutions.filter { execution in
            guard let primaryProviderThread else { return true }
            return execution.providerGoalID != primaryProviderThread.providerGoalID || execution.providerThreadID != primaryProviderThread.providerThreadID
        }
        let allExecutionStates = executions.map(\.lifecycleState) + (primaryProviderThread.map { [$0.lifecycleState] } ?? [])
        let repositoryExecutionState: String
        if allExecutionStates.contains("ACTIVE_ATTESTED") { repositoryExecutionState = "ACTIVE" }
        else if allExecutionStates.contains("BOUND_NOT_PROVEN") { repositoryExecutionState = "PARTIAL" }
        else if allExecutionStates.contains("TERMINAL") { repositoryExecutionState = "TERMINAL" }
        else { repositoryExecutionState = "NOT_PROVEN" }
        let terminalProofPresent = executions.contains(where: { $0.lifecycleState == "TERMINAL" && $0.terminalDisposition != nil && $0.terminalAt != nil })
            || (primaryProviderThread?.lifecycleState == "TERMINAL" && primaryProviderThread?.terminalDisposition != nil && primaryProviderThread?.terminalAt != nil)
        let execution = EngineeringExecutionSurfaceProjection(
            repositoryAlias: repositoryAlias ?? readback.repository.value,
            providerThread: primaryProviderThread,
            repositoryExecutions: executions,
            repositoryExecutionCoverage: readback.repositoryExecutionCoverage,
            repositoryExecutionState: repositoryExecutionState,
            chats: [],
            activeChatID: nil,
            status: primaryProviderThread?.status ?? .notProven,
            notification: terminalProofPresent
                ? "Repo execution 已有完整終止證據；僅顯示既有 readback，不會自動續跑。"
                : primaryProviderThread == nil
                ? "Provider Thread、Turn、step count 與終止事件尚未由既有 provider readback 證明。"
                : "Provider Thread 已由既有 readback 證明；Turn、step count 與終止通知仍未證明。",
        )
        return EngineeringHandoffSnapshot(
            observationActor: "Desktop 唯讀投影",
            engineeringActor: "NOT_PROVEN",
            role: "Desktop 唯讀投影",
            state: state,
            // CONTINUE_ALLOWED is a reconciliation result, not a provider
            // thread/turn assignment.  Do not manufacture the next actor.
            nextActor: "NOT_PROVEN",
            goalIdentity: authoritativeGoal ?? readback.goalIntent.value,
            summary: String(summary.prefix(512)),
            provenance: provenance,
            execution: execution,
        )
    }
}
