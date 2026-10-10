import SwiftUI

/// A compact projection of DesktopStore. Confirmation views call the same
/// explicit store operations as the retired workspace and never authorize by
/// appearing on screen.
struct HUDView: View {
    @ObservedObject var store: DesktopStore
    let close: () -> Void
    @State private var showExecutionControls = false
    @State private var showReadbackDetails = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                header
                readinessCard

                if let selection = store.currentPendingRepositorySelection {
                    RepositoryAliasConfirmationView(store: store, selection: selection)
                }
                if let pending = store.pendingGenesisAdmission {
                    GenesisAdmissionConfirmationView(store: store, pending: pending)
                }
                if let event = store.pendingMaterialOperation {
                    MaterialApprovalCardView(store: store, event: event)
                }

                readbackCard

                DisclosureGroup("本次執行操作", isExpanded: $showExecutionControls) {
                    ExecutionAdmissionView(store: store)
                        .padding(.top, 8)
                }
                .padding(12)
                .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))

                if !store.notice.isEmpty {
                    Label(store.notice, systemImage: "exclamationmark.circle")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(16)
        }
        .frame(width: 440, height: 620)
        .background(.windowBackground)
    }

    private var header: some View {
        HStack(alignment: .top) {
            VStack(alignment: .leading, spacing: 3) {
                Text("PlanLoop HUD").font(.title3.bold())
                Text("目前需要注意的執行與人類決策")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            Button(action: close) {
                Image(systemName: "xmark")
                    .font(.caption.weight(.semibold))
            }
            .buttonStyle(.plain)
            .accessibilityLabel("關閉 HUD")
        }
    }

    private var readinessCard: some View {
        StatusCard(title: "產品狀態", systemImage: store.productReadiness.systemImage) {
            Text(DesktopProductReadinessPresentation.title(
                for: store.productReadiness,
                hasPendingEnrollmentApproval: store.identityLifecycleService.hasPendingEnrollmentApproval,
            ))
            .font(.headline)
            Text(DesktopProductReadinessPresentation.detail(
                for: store.productReadiness,
                hasPendingEnrollmentApproval: store.identityLifecycleService.hasPendingEnrollmentApproval,
            ))
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            StatusLine(
                label: "Identity",
                value: store.identityLifecycleService.snapshot.state.title,
                tint: store.identityLifecycleService.snapshot.state == .active ? .green : .orange,
            )
            StatusLine(
                label: "Runtime",
                value: store.runtimeService.snapshot.state.title,
                tint: store.runtimeService.snapshot.state == .running ? .green : .secondary,
            )
            StatusLine(
                label: "Companion",
                value: store.runtimeService.isCompanionRunning ? "執行中" : "未啟動",
                tint: store.runtimeService.isCompanionRunning ? .green : .secondary,
            )
            StatusLine(
                label: "Material Gate",
                value: store.pendingMaterialOperation?.card.title ?? "目前沒有待核准操作",
                tint: store.pendingMaterialOperation == nil ? .secondary : .orange,
            )
        }
    }

    private var readbackCard: some View {
        StatusCard(title: "Goal / Intent 與證據", systemImage: "scope") {
            Text(store.engineeringWorkStatus.goalIntent.value)
                .font(.callout.weight(.semibold))
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
            StatusLine(
                label: "Goal readback",
                value: store.engineeringWorkStatus.goalIntent.status.title,
                tint: readbackTint(store.engineeringWorkStatus.goalIntent.status),
            )
            StatusLine(
                label: "Continuation",
                value: store.engineeringWorkStatus.continuation.title,
                tint: continuationTint(store.engineeringWorkStatus.continuation),
            )
            Text(store.engineeringWorkStatus.continuationReason)
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            StatusLine(label: "Writer", value: store.engineeringWorkStatus.writer.value, tint: .secondary)
            StatusLine(label: "Authority", value: store.engineeringWorkStatus.authority.value, tint: .secondary)
            StatusLine(label: "Verification", value: store.candidateVerifierStatus, tint: .secondary)
            StatusLine(label: "Execution admission", value: store.executionAdmissionStatus, tint: .secondary)
            StatusLine(label: "Trusted intent", value: store.trustedExecutionIntentStatus, tint: .secondary)

            DisclosureGroup("查看 readback 細節", isExpanded: $showReadbackDetails) {
                VStack(alignment: .leading, spacing: 9) {
                    HUDReadbackLine(label: "Repo", field: store.engineeringWorkStatus.repository)
                    HUDReadbackLine(label: "Branch", field: store.engineeringWorkStatus.branch)
                    HUDReadbackLine(label: "Worktree", field: store.engineeringWorkStatus.worktree)
                    HUDReadbackLine(label: "Local reality", field: store.engineeringWorkStatus.localReality)
                    HUDReadbackLine(label: "Frozen scope", field: store.engineeringWorkStatus.frozenRequiredScope)
                    HUDReadbackLine(label: "Evidence ceiling", field: store.engineeringWorkStatus.evidenceCeiling)
                    Text("CONTINUE_ALLOWED 只代表條件相容，不是 execution authorization。此 readback 不會自動續跑或執行。")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
                .padding(.top, 7)
            }
            Button("重新讀取狀態") {
                store.refreshProductReadiness()
                store.refreshEngineeringWorkStatus()
            }
            .buttonStyle(.bordered)
            .controlSize(.small)
        }
    }

    private func readbackTint(_ status: EngineeringReadbackStatus) -> Color {
        switch status {
        case .fresh: return .green
        case .partial, .stale, .ambiguous: return .orange
        case .unavailable, .notProven: return .secondary
        }
    }

    private func continuationTint(_ status: EngineeringReadbackContinuationDecision) -> Color {
        switch status {
        case .continueAllowed: return .green
        case .reconcileAndContinue: return .orange
        case .pmDecisionRequired: return .red
        case .notProven: return .secondary
        }
    }
}

private struct HUDReadbackLine: View {
    let label: String
    let field: EngineeringReadbackField

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack {
                Text(label).foregroundStyle(.secondary)
                Spacer()
                Text(field.status.title).font(.caption2.weight(.semibold))
            }
            Text(field.value)
                .font(.caption.monospaced())
                .textSelection(.enabled)
            Text(field.reason)
                .font(.caption2)
                .foregroundStyle(.tertiary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}
