import Foundation

/// A display projection that keeps the Overview History view inside one
/// Cloud-returned Goal and the bindings associated with that Goal.
struct DesktopEngineeringHistoryProjection: Equatable {
    let goalId: String?
    let bindingIds: Set<String>
    let bindings: [GoalAuthorityLocationHistoryEnvelope.DiagnosticBinding]
    let jobs: [GoalAuthorityLocationHistoryEnvelope.DiagnosticJob]
    let auditEvents: [GoalAuthorityLocationHistoryEnvelope.DiagnosticAuditEvent]
    let writerCustody: [GoalAuthorityLocationHistoryEnvelope.WriterCustody]
    let recoveryRuns: [GoalAuthorityLocationHistoryEnvelope.HistoricalRunRecovery.Run]

    init(envelope: GoalAuthorityLocationHistoryEnvelope) {
        let readback = envelope.readback
        let diagnostics = readback.staleBindingDiagnostics ?? envelope.staleBindingDiagnostics
        let resolvedGoalId = readback.goal?.goalId
            ?? diagnostics?.currentBinding?.goalId
            ?? readback.binding?.goalId
        goalId = resolvedGoalId

        guard let resolvedGoalId else {
            bindingIds = []
            bindings = []
            jobs = []
            auditEvents = []
            writerCustody = []
            recoveryRuns = []
            return
        }

        let goalBindings = (diagnostics?.bindingHistory ?? []).filter { $0.goalId == resolvedGoalId }
        var resolvedBindingIds = Set(goalBindings.map(\.id))
        if let binding = diagnostics?.currentBinding, binding.goalId == resolvedGoalId {
            resolvedBindingIds.insert(binding.id)
        }
        if let binding = readback.binding,
           binding.goalId == resolvedGoalId,
           let bindingId = binding.bindingId {
            resolvedBindingIds.insert(bindingId)
        }
        bindingIds = resolvedBindingIds
        bindings = goalBindings

        let goalJobs = (diagnostics?.jobs ?? []).filter { $0.goalId == resolvedGoalId }
        jobs = goalJobs
        let goalJobIds = Set(goalJobs.compactMap(\.id))

        auditEvents = (diagnostics?.audit ?? []).filter { event in
            event.resourceType == "GOAL_REPO_BINDING"
                && event.resourceId.map(resolvedBindingIds.contains) == true
        }
        writerCustody = (diagnostics?.writerCustody ?? []).filter { entry in
            entry.repositoryBindingId.map(resolvedBindingIds.contains) == true
        }
        recoveryRuns = (diagnostics?.historicalRunRecovery?.runs ?? []).filter { run in
            guard let jobId = run.job?.id,
                  let bindingId = run.job?.repositoryBindingId else { return false }
            return resolvedBindingIds.contains(bindingId) && goalJobIds.contains(jobId)
        }
    }
}
