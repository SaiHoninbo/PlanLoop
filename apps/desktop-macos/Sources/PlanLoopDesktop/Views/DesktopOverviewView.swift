import SwiftUI

private struct GoalRepoBindingReadbackSnapshot: Equatable {
    let authority: DesktopIdentityAuthority
    let binding: CurrentGoalRepoBindingReadback?
}

struct DesktopOverviewView: View {
    @ObservedObject var store: DesktopStore
    @ObservedObject var usageProjection: PlanLoopCodexUsageProjectionProvider
    @ObservedObject var quotaSource: PlanLoopCodexAppServerClient
    @ObservedObject var hudController: PlanLoopFloatingHUDController
    @State private var requestedWriterAction = ""
    @State private var selectedWriterPaths = Set<String>()
    @State private var materialOperation: MaterialApprovalOperation = .schemaMigration
    @State private var materialTarget = ""
    @State private var materialScope = ""
    @State private var materialPlan = ""
    @State private var materialRevokeReason = "Owner 在執行前取消"
    @State private var goalRepoBindingRepairPreview: GoalRepoSessionBindingRepairPreview?
    @State private var isConfirmingGoalRepoBindingRepair = false
    @State private var goalRepoBindingRepairNotice: String?
    @State private var goalRepoBindingRepairNoticeIsError = false
    @State private var isReadingGoalRepoBinding = false
    @State private var goalRepoBindingReadback: GoalRepoBindingReadbackSnapshot?
    @State private var goalRepoBindingReadbackNotice: String?
    @State private var goalRepoBindingReadbackNoticeIsError = false
    @State private var isReadingRecoverableGoalRepoBinding = false
    @State private var recoverableGoalRepoBindingReadback: DesktopRecoverableGoalRepoBindingReadback?
    @State private var recoverableGoalRepoBindingReadbackNotice: String?
    @State private var recoverableGoalRepoBindingReadbackNoticeIsError = false
    @State private var isReadingRecoverableGoalAuthorityDiagnostics = false
    @State private var recoverableGoalAuthorityDiagnostics: GoalAuthorityLocationHistoryEnvelope?
    @State private var recoverableGoalAuthorityDiagnosticsNotice: String?
    @State private var recoverableGoalAuthorityDiagnosticsNoticeIsError = false

    private var usage: DesktopUsagePresentation {
        DesktopUsagePresentation(snapshot: usageProjection.snapshot.accountQuotaSnapshot)
    }

    private var statuses: [OverviewConnection] {
        let codex = usageProjection.snapshot.availability
        let connector = store.mcpCompatibilityState.connectorSync
        let identity = store.identityLifecycleService.snapshot
        let cloud = identity.state
        let cloudStatus = cloud.overviewCloudStatus
        let cloudTone: OverviewConnection.Tone = switch cloud.cloudConnectionHealth {
        case .connected: .good
        case .attention: .attention
        case .unknown: .unknown
        }
        let companion = store.runtimeService.isCompanionRunning
        return [
            OverviewConnection(
                name: "Codex", icon: "cube", value: codex == .available ? "來源可用" : codex == .checking ? "檢查中" : "來源不可用",
                tone: codex == .available ? .good : .unknown,
            ),
            OverviewConnection(
                name: "ChatGPT Web Plugin", icon: "bubble.left.and.bubble.right", value: connector == .current ? "已驗證" : connector == .outdated ? "需重新整理" : "尚未驗證",
                tone: connector == .current ? .good : connector == .outdated ? .attention : .unknown,
            ),
            OverviewConnection(
                name: "PlanLoop Cloud", icon: "cloud", value: cloudStatus,
                tone: cloudTone,
            ),
            OverviewConnection(
                name: "本機 Companion", icon: "desktopcomputer", value: companion ? "執行中" : "未啟動",
                tone: companion ? .good : .unknown,
            ),
            OverviewConnection(
                name: "HUD", icon: "rectangle.inset.filled", value: hudController.trackingEnabled ? "已啟用" : "已停用",
                tone: hudController.trackingEnabled ? .good : .unknown,
            ),
        ]
    }

    private var attention: [String] {
        var messages: [String] = []
        if usageProjection.snapshot.availability == .unavailable { messages.append("Codex 使用量來源不可用") }
        if store.mcpCompatibilityState.connectorSync == .outdated { messages.append("ChatGPT Web Plugin 需要重新整理") }
        if store.identityLifecycleService.snapshot.state == .failed || store.identityLifecycleService.snapshot.state == .revoked {
            messages.append("PlanLoop Cloud 需要重新連線")
        }
        if store.pendingMaterialOperation != nil || store.pendingGenesisAdmission != nil {
            messages.append("有一項操作需要在 PlanLoop Cloud 處理")
        }
        return messages
    }

    private var hasUnknown: Bool {
        statuses.contains { $0.tone == .unknown } || !usage.isCurrent
    }

    private var companionCompatibility: (value: String, color: Color) {
        guard store.mcpCompatibilityState.currentRuntime != nil else {
            return ("尚未觀測", DesktopPalette.muted)
        }
        return switch store.mcpCompatibilityState.compatibilityStatus {
        case .compatible: ("相容", DesktopPalette.success)
        case .upgradeRequired, .runtimeTooOld, .appTooOld, .configMigrationRequired: ("需要更新", DesktopPalette.warning)
        case .incompatible: ("不相容", DesktopPalette.warning)
        case .unknown: ("已觀測，尚未驗證", DesktopPalette.muted)
        }
    }

    private func desktopStatusRow(_ title: String, value: String, icon: String, color: Color) -> some View {
        HStack(spacing: 8) {
            Label(title, systemImage: icon)
                .foregroundStyle(DesktopPalette.muted)
            Spacer(minLength: 8)
            Text(value).foregroundStyle(color)
        }
        .font(.caption)
        .accessibilityElement(children: .combine)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                DesktopPageHeading(title: "概覽", english: "Overview", subtitle: "PlanLoop 狀態與資源一覽")

                if let observation = store.latestAcc2ShadowObservation {
                    DesktopCard {
                        VStack(alignment: .leading, spacing: 6) {
                            Text("最近一次 ACC-2 Shadow（僅觀察，不控制派工）").font(.headline)
                            Text("Run：\(observation.executionRunId)")
                                .font(.caption.monospaced())
                                .textSelection(.enabled)
                            Text(observation.summary)
                                .font(.caption.monospaced())
                                .foregroundStyle(DesktopPalette.muted)
                                .textSelection(.enabled)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(18)
                    }
                    .accessibilityIdentifier("planloop.overview.acc2-shadow")
                }

                if let authority = store.identityLifecycleService.currentAuthority,
                   authority.sessionStatus == "ACTIVE" {
                    DesktopCard {
                        VStack(alignment: .leading, spacing: 10) {
                            Text("Cloud Goal／Repo 繫結讀回").font(.headline)
                            Text("唯讀讀取目前 Control Session 的 Cloud GoalRepoBinding。這裡會顯示 Session、Goal、GoalVersion、Repo 與 revision 的實際關聯；不建立或修改任何綁定。")
                                .font(.callout).foregroundStyle(DesktopPalette.muted)
                                .fixedSize(horizontal: false, vertical: true)
                            Button(isReadingGoalRepoBinding ? "正在讀取 Cloud 綁定…" : "讀取目前 Goal／Repo 繫結") {
                                readCurrentGoalRepoBinding(for: authority)
                            }
                            .disabled(isReadingGoalRepoBinding)
                            .accessibilityIdentifier("planloop.overview.goal-repo-binding.read")

                            if let goalRepoBindingReadbackNotice {
                                Label(goalRepoBindingReadbackNotice, systemImage: goalRepoBindingReadbackNoticeIsError ? "exclamationmark.circle" : "info.circle")
                                    .font(.callout)
                                    .foregroundStyle(goalRepoBindingReadbackNoticeIsError ? DesktopPalette.warning : DesktopPalette.muted)
                                    .textSelection(.enabled)
                                    .accessibilityIdentifier("planloop.overview.goal-repo-binding.read-notice")
                            }
                            if let snapshot = goalRepoBindingReadback,
                               snapshot.authority.sessionId == authority.sessionId {
                                VStack(alignment: .leading, spacing: 5) {
                                    Text("Session：\(snapshot.authority.sessionId) · Workspace：\(snapshot.authority.workspaceId)")
                                    Text("Desktop authority revision：\(snapshot.authority.authorityRevision) · activeGoalRef：\(snapshot.authority.activeGoalRef ?? "未設定")")
                                    if let binding = snapshot.binding {
                                        Text("Cloud Goal：\(binding.goalId) · GoalVersion：v\(binding.goalVersion)（\(binding.goalVersionId)）")
                                        Text("Cloud Repo：\(binding.repositoryId) · \(binding.canonicalRemoteIdentity) · \(binding.branch)")
                                        Text("Cloud binding：\(binding.bindingId) · revision \(binding.authorityRevision)")
                                        Text("Cloud legacyActiveGoalRef：\(binding.legacyActiveGoalRef)")
                                        Text("Session/ref 對應：\(binding.sessionId == snapshot.authority.sessionId && binding.workspaceId == snapshot.authority.workspaceId && (snapshot.authority.activeGoalRef.map { $0 == binding.legacyActiveGoalRef } ?? false) ? "一致" : "不一致或未完整核對")")
                                        if let goalId = snapshot.authority.goalId {
                                            Text("Desktop Goal ID 對應：\(goalId == binding.goalId ? "一致" : "不一致")")
                                        } else {
                                            Text("Desktop Goal ID：尚未由目前 authority 提供")
                                        }
                                        if let goalVersionId = snapshot.authority.goalVersionId {
                                            Text("Desktop GoalVersion ID 對應：\(goalVersionId == binding.goalVersionId ? "一致" : "不一致")")
                                        } else {
                                            Text("Desktop GoalVersion ID：尚未由目前 authority 提供")
                                        }
                                        if let repositoryId = snapshot.authority.repositoryId {
                                            Text("Desktop Repo ID 對應：\(repositoryId == binding.repositoryId ? "一致" : "不一致")")
                                        } else {
                                            Text("Desktop Repo ID：尚未由目前 authority 提供")
                                        }
                                    } else {
                                        Text("Cloud 未回傳目前 binding（HTTP 404：GOAL_REPO_BINDING_NOT_FOUND）。這是讀回結果；尚未執行綁定。")
                                    }
                                }
                                .font(.caption)
                                .textSelection(.enabled)
                                .accessibilityIdentifier("planloop.overview.goal-repo-binding.readback")
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(18)
                    }
                    .accessibilityIdentifier("planloop.overview.goal-repo-binding.read-card")
                }

                if store.identityLifecycleService.currentAuthority == nil,
                   (store.identityLifecycleService.snapshot.state == .connectionInterrupted
                    || store.identityLifecycleService.snapshot.state == .notConfigured
                    || store.identityLifecycleService.snapshot.state == .failed),
                   DesktopRecoverableSessionBinding(configuration: store.configuration) != nil {
                    DesktopCard {
                        VStack(alignment: .leading, spacing: 10) {
                            Text("保存 Session 的 Cloud Goal／Repo 唯讀讀回").font(.headline)
                            Text("使用本機保存的 Session locator 唯讀讀取 Cloud binding。這不證明 Session 仍 ACTIVE，也不讀取 Device Lease、Endpoint 或 Tunnel 狀態；不建立 Session 或修改 binding。")
                                .font(.callout).foregroundStyle(DesktopPalette.muted)
                                .fixedSize(horizontal: false, vertical: true)
                            Button(isReadingRecoverableGoalRepoBinding ? "正在讀取保存 Session…" : "唯讀讀取保存 Session 的 Goal／Repo 繫結") {
                                readRecoverableGoalRepoBinding()
                            }
                            .disabled(isReadingRecoverableGoalRepoBinding)
                            .accessibilityIdentifier("planloop.overview.recoverable-goal-repo-binding.read")

                            if let recoverableGoalRepoBindingReadbackNotice {
                                Label(
                                    recoverableGoalRepoBindingReadbackNotice,
                                    systemImage: recoverableGoalRepoBindingReadbackNoticeIsError ? "exclamationmark.circle" : "info.circle",
                                )
                                .font(.callout)
                                .foregroundStyle(recoverableGoalRepoBindingReadbackNoticeIsError ? DesktopPalette.warning : DesktopPalette.muted)
                                .textSelection(.enabled)
                                .accessibilityIdentifier("planloop.overview.recoverable-goal-repo-binding.notice")
                            }
                            if let readback = recoverableGoalRepoBindingReadback {
                                VStack(alignment: .leading, spacing: 5) {
                                    Text("保存 Session：\(readback.sessionId) · Workspace：\(readback.workspaceId)")
                                    if let binding = readback.binding {
                                        Text("Cloud Goal：\(binding.goalId) · GoalVersion：v\(binding.goalVersion)（\(binding.goalVersionId)）")
                                        Text("Cloud Repo：\(binding.repositoryId) · \(binding.canonicalRemoteIdentity) · \(binding.branch)")
                                        Text("Cloud binding：\(binding.bindingId) · revision \(binding.authorityRevision)")
                                        Text("Cloud legacyActiveGoalRef：\(binding.legacyActiveGoalRef)")
                                    } else {
                                        Text("Cloud 未回傳此 Session 的 current GoalRepoBinding（404）。")
                                    }
                                    Text("此 GET 不證明 Session、Device、Lease、Endpoint 或 Tunnel 目前有效。")
                                        .foregroundStyle(DesktopPalette.muted)
                                }
                                .font(.caption)
                                .textSelection(.enabled)
                                .accessibilityIdentifier("planloop.overview.recoverable-goal-repo-binding.readback")
                            }

                            Divider().overlay(DesktopPalette.stroke)

                            goalAuthorityDiagnosticsContent
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(18)
                    }
                    .accessibilityIdentifier("planloop.overview.recoverable-goal-repo-binding.card")
                }

                if store.identityLifecycleService.currentAuthority != nil {
                    DesktopCard {
                        goalAuthorityDiagnosticsContent
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(18)
                    }
                    .accessibilityIdentifier("planloop.overview.active-goal-authority-diagnostics.card")
                }

                if let authority = store.identityLifecycleService.currentAuthority,
                   authority.repositoryId != nil,
                   let activeGoalRef = authority.activeGoalRef,
                   UUID(uuidString: activeGoalRef) != nil,
                   activeGoalRef != authority.projectRef {
                    DesktopCard {
                        VStack(alignment: .leading, spacing: 10) {
                            Text("既有 Goal／Repo successor 修復").font(.headline)
                            Text("唯讀檢查目前 Cloud GoalRepoBinding、Control Session revision、正式 Repo declaration、本機 planloop 路徑及 RUNNING Job 的 Writer Lease custody。只有身分與位置修訂符合契約，且舊 Run 已無開放工作或 Lease 已 fencing 收束時，才會提供一次明確的 successor 確認。")
                                .font(.callout).foregroundStyle(DesktopPalette.muted)
                                .fixedSize(horizontal: false, vertical: true)
                            HStack {
                                Button(store.identityLifecycleService.isPreparingGoalRepoBindingRepair ? "正在唯讀檢查…" : "唯讀檢查 Goal／Repo 繫結") {
                                    prepareGoalRepoBindingRepair()
                                }
                                .disabled(store.identityLifecycleService.isPreparingGoalRepoBindingRepair || store.identityLifecycleService.isConfirmingGoalRepoBindingRepair)
                                .accessibilityIdentifier("planloop.overview.goal-repo-binding.inspect")
                                if goalRepoBindingRepairPreview != nil {
                                    Button("確認繫結既有 Goal…") {
                                        isConfirmingGoalRepoBindingRepair = true
                                    }
                                    .disabled(store.identityLifecycleService.isConfirmingGoalRepoBindingRepair)
                                    .accessibilityIdentifier("planloop.overview.goal-repo-binding.confirm")
                                }
                            }
                            if let goalRepoBindingRepairNotice {
                                Label(goalRepoBindingRepairNotice, systemImage: goalRepoBindingRepairNoticeIsError ? "exclamationmark.circle" : "info.circle")
                                    .font(.callout)
                                    .foregroundStyle(goalRepoBindingRepairNoticeIsError ? DesktopPalette.warning : DesktopPalette.muted)
                                    .textSelection(.enabled)
                                    .accessibilityIdentifier("planloop.overview.goal-repo-binding.notice")
                            }
                            if let preview = goalRepoBindingRepairPreview {
                                VStack(alignment: .leading, spacing: 5) {
                                    Text("Goal：\(preview.currentBinding.goalId) · v\(preview.currentBinding.goalVersion)")
                                    Text("Repo：\(preview.currentBinding.repositoryId) · \(preview.currentBinding.branch)")
                                    Text("本機路徑：\(preview.root.path)")
                                    Text("Session authority revision：\(preview.sessionAuthorityRevision) → \(preview.successorAuthorityRevision)")
                                    Text("Repo location revision：\(preview.deviceRepositoryLocationRevision) · registry \(preview.repositoryRegistryRevision)")
                                    Text("保留原綁定的 inherited HEAD／status；本機目前 HEAD：\(preview.observedHead) · checkout：\(preview.checkoutBranch)")
                                    Text("確認後 Cloud 會建立同一 Goal／Version／Repo 的 successor，並撤銷舊唯讀 capability。Session 讀回後 Desktop 可能重新啟動 8888 受管 runtime；若新唯讀 capability 未就緒，受管資料請求必須 fail closed。此操作不建立 Goal、不派發 Writer。")
                                        .foregroundStyle(DesktopPalette.muted)
                                }
                                .font(.caption)
                                .textSelection(.enabled)
                                .accessibilityIdentifier("planloop.overview.goal-repo-binding.preview")
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(18)
                    }
                    .accessibilityIdentifier("planloop.overview.goal-repo-binding")
                    .confirmationDialog(
                        "將既有 M2-C Goal 繫結到目前 Control Session？",
                        isPresented: $isConfirmingGoalRepoBindingRepair,
                        titleVisibility: .visible,
                    ) {
                        Button(store.identityLifecycleService.isConfirmingGoalRepoBindingRepair ? "正在確認…" : "確認一次 successor 綁定") {
                            confirmGoalRepoBindingRepair()
                        }
                        .disabled(store.identityLifecycleService.isConfirmingGoalRepoBindingRepair)
                        Button("取消", role: .cancel) { isConfirmingGoalRepoBindingRepair = false }
                    } message: {
                        if let preview = goalRepoBindingRepairPreview {
                            Text("只沿用 Cloud 讀回的 Goal \(preview.currentBinding.goalId)、Version \(preview.currentBinding.goalVersionId)、Repo \(preview.currentBinding.repositoryId) 與原 inherited HEAD/status。Session revision \(preview.sessionAuthorityRevision)；新 binding 預期為 \(preview.successorAuthorityRevision)。Cloud 會撤銷舊唯讀 capability；不建立 Goal、不執行 Writer、不重新宣告 Repo 位置。若結果不確定，Desktop 會清除舊 authority、停止 8888/tunnel，且不會自動重送。")
                        }
                    }
                }

                if let pending = store.pendingMaterialOperation {
                    let card = pending.card
                    DesktopCard {
                        VStack(alignment: .leading, spacing: 10) {
                            Text("待核准操作").font(.headline)
                            Text(card.title).font(.title3.weight(.semibold))
                            Text(card.purpose).fixedSize(horizontal: false, vertical: true)
                            Text(card.impact)
                                .font(.callout)
                                .foregroundStyle(DesktopPalette.muted)
                                .fixedSize(horizontal: false, vertical: true)
                            Group {
                                Text("目標").font(.caption.weight(.semibold))
                                Text(card.target)
                                Text("操作範圍").font(.caption.weight(.semibold))
                                Text(card.scope)
                                Text("執行計畫").font(.caption.weight(.semibold))
                                Text(card.plan)
                            }
                            .fixedSize(horizontal: false, vertical: true)
                            Text("Goal \(pending.goalId) · authority revision \(pending.authorityRevision)")
                                .font(.caption.monospaced())
                                .textSelection(.enabled)
                            Text("到期：\(pending.expiresAt)")
                                .font(.caption)
                                .foregroundStyle(DesktopPalette.muted)
                            if case let .failed(message) = store.materialApprovalState {
                                Text(message)
                                    .font(.caption)
                                    .foregroundStyle(DesktopPalette.muted)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                            HStack {
                                Button("取消這項請求") {
                                    Task { await store.cancelPendingMaterialOperation() }
                                }
                                .disabled(store.materialApprovalState == .approving)
                                Button(store.materialApprovalState == .approving ? "核准中…" : "核准此確切操作") {
                                    Task { await store.approvePendingMaterialOperation() }
                                }
                                .disabled(store.materialApprovalState == .approving)
                                .accessibilityIdentifier("planloop.overview.material-approval.approve")
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(18)
                    }
                    .accessibilityIdentifier("planloop.overview.material-approval")
                } else if let event = store.materialAuthorizationEvent,
                          let grant = store.materialAuthorizationReadback {
                    DesktopCard {
                        VStack(alignment: .leading, spacing: 10) {
                            Text(grant.status == .active ? "Cloud 一次性授權已核准" : "Cloud 一次性授權已結束")
                                .font(.headline)
                            Text(event.operation.title).font(.title3.weight(.semibold))
                            Text(event.targetDescription)
                            Text(event.scopeDescription)
                            Text(event.planDescription)
                            Text("Approval \(grant.approvalRef) · \(grant.status.rawValue) · SINGLE_USE")
                                .font(.caption.monospaced())
                                .textSelection(.enabled)
                            if grant.status == .active {
                                TextField("撤銷原因", text: $materialRevokeReason)
                                Button(store.materialApprovalState == .approving ? "撤銷中…" : "撤銷尚未消耗的授權") {
                                    Task { await store.revokeMaterialAuthorization(reason: materialRevokeReason) }
                                }
                                .disabled(store.materialApprovalState == .approving
                                    || materialRevokeReason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                                .accessibilityIdentifier("planloop.overview.material-approval.revoke")
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(18)
                    }
                    .accessibilityIdentifier("planloop.overview.material-authorization")
                } else {
                    DesktopCard {
                        VStack(alignment: .leading, spacing: 10) {
                            Text("提出重大操作請求").font(.headline)
                            Text("此操作只會向目前 Cloud session 提出一項請求。只有 Cloud 驗證此 Mac、Repo、Goal 和 Workspace 後，Owner 再核准畫面上的相同目標、範圍與計畫，Cloud 才會簽發一次性授權。")
                                .font(.caption)
                                .foregroundStyle(DesktopPalette.muted)
                                .fixedSize(horizontal: false, vertical: true)
                            Picker("操作", selection: $materialOperation) {
                                ForEach(MaterialApprovalOperation.allCases, id: \.self) { operation in
                                    Text(operation.title).tag(operation)
                                }
                            }
                            TextField("確切目標，例如正式資料庫識別碼", text: $materialTarget, axis: .vertical)
                                .lineLimit(1...3)
                            TextField("精確範圍，例如只套用 migration 0036", text: $materialScope, axis: .vertical)
                                .lineLimit(1...3)
                            TextField("執行計畫，例如核對前置條件、執行單次 migration、讀回結果", text: $materialPlan, axis: .vertical)
                                .lineLimit(1...4)
                            HStack {
                                Button("向 Cloud 提出待核准請求") {
                                    let proposal = MaterialOperationProposal(
                                        operation: materialOperation,
                                        targetDescription: materialTarget.trimmingCharacters(in: .whitespacesAndNewlines),
                                        scopeDescription: materialScope.trimmingCharacters(in: .whitespacesAndNewlines),
                                        planDescription: materialPlan.trimmingCharacters(in: .whitespacesAndNewlines),
                                    )
                                    Task { await store.requestMaterialOperation(proposal) }
                                }
                                .disabled([
                                    materialTarget.trimmingCharacters(in: .whitespacesAndNewlines),
                                    materialScope.trimmingCharacters(in: .whitespacesAndNewlines),
                                    materialPlan.trimmingCharacters(in: .whitespacesAndNewlines),
                                ].contains(where: \.isEmpty) || store.materialApprovalState == .approving)
                                .accessibilityIdentifier("planloop.overview.material-approval.request")
                                Button("讀取待核准請求") {
                                    Task { await store.refreshPendingMaterialOperations() }
                                }
                            }
                            if case let .failed(message) = store.materialApprovalState {
                                Text(message).font(.caption).foregroundStyle(DesktopPalette.muted)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(18)
                    }
                    .accessibilityIdentifier("planloop.overview.material-approval.refresh")
                }

                if let pending = store.pendingGenesisAdmission {
                    DesktopCard {
                        VStack(alignment: .leading, spacing: 10) {
                            Text("確認建立工程目標").font(.headline)
                            Text(pending.intent.goalContractPayload.objective)
                                .fixedSize(horizontal: false, vertical: true)
                            Text("\(pending.intent.repositoryClaim.repositoryAlias) · \(pending.intent.repositoryClaim.branch)")
                                .font(.caption).foregroundStyle(DesktopPalette.muted)
                            Text(pending.intent.goalRef).font(.caption.monospaced())
                                .textSelection(.enabled)
                            if pending.intent.goalContractPayload.engineeringIntentRef != nil {
                                Text("確認後會將工作繫結至 Codex Goal，並在 Cloud 核對裝置證明後加入工程佇列。")
                                    .font(.caption).foregroundStyle(DesktopPalette.muted)
                            }
                            HStack {
                                Button("取消") { store.cancelPendingGenesisAdmission() }
                                Button(store.isConfirmingGenesisAdmission ? "正在建立…" : "確認建立目標") {
                                    store.confirmPendingGenesisAdmission()
                                }
                                .accessibilityIdentifier("planloop.overview.genesis.confirm")
                            }
                            .disabled(store.isConfirmingGenesisAdmission)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(18)
                    }
                    .accessibilityIdentifier("planloop.overview.genesis")
                }

                if let feedback = store.genesisAdmissionFeedback {
                    Text(feedback)
                        .font(.callout)
                        .foregroundStyle(DesktopPalette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("planloop.overview.genesis.feedback")
                }

                if let job = store.pendingInitialExecutionScope {
                    DesktopCard {
                        VStack(alignment: .leading, spacing: 8) {
                            Text("審閱工作執行範圍").font(.headline)
                            Text(job.intentId).font(.caption.monospaced()).textSelection(.enabled)
                            Text("選取本次 Writer 可在隔離工作樹修改的路徑。")
                                .font(.callout)
                            ForEach(job.requestedPaths, id: \.self) { path in
                                Toggle(isOn: Binding(
                                    get: { selectedWriterPaths.contains(path) },
                                    set: { selected in
                                        if selected { selectedWriterPaths.insert(path) }
                                        else { selectedWriterPaths.remove(path) }
                                    },
                                )) {
                                    Text(path).font(.caption.monospaced())
                                }
                                .disabled(store.isApprovingInitialExecutionScope)
                            }
                            TextField("輸入要執行的具體修改", text: $requestedWriterAction)
                                .textFieldStyle(.roundedBorder)
                                .accessibilityIdentifier("planloop.overview.execution-scope.action")
                            Text(store.executionAdmissionStatus).font(.caption).foregroundStyle(DesktopPalette.muted)
                            Button(store.isApprovingInitialExecutionScope ? "核准中…" : "核准此工作範圍") {
                                let action = requestedWriterAction.trimmingCharacters(in: .whitespacesAndNewlines)
                                let paths = job.requestedPaths.filter(selectedWriterPaths.contains)
                                Task { await store.approveInitialExecutionScope(job, paths: paths, action: action) }
                            }
                            .disabled(store.isApprovingInitialExecutionScope || store.isRequestingExecutionAdmission
                                || selectedWriterPaths.isEmpty
                                || requestedWriterAction.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                            .accessibilityIdentifier("planloop.overview.execution-scope.approve")
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(18)
                    }
                    .onChange(of: job.jobId, initial: true) { _, _ in
                        requestedWriterAction = ""
                        selectedWriterPaths = job.requestedPaths.count == 1 ? Set(job.requestedPaths) : []
                    }
                    .onDisappear {
                        requestedWriterAction = ""
                        selectedWriterPaths.removeAll()
                    }
                }

                if store.canReviewDispatchedRun {
                    HStack(spacing: 12) {
                        Button(store.isReviewingDispatchedRun ? "核對中…" : "核對原 Run（唯讀）") {
                            Task { await store.reviewDispatchedRun() }
                        }
                        .disabled(store.isReviewingDispatchedRun)
                        .accessibilityIdentifier("planloop.overview.dispatched-run.review")
                        if let message = store.dispatchedRunReviewMessage {
                            Text(message).font(.caption).foregroundStyle(DesktopPalette.muted)
                        }
                    }
                }

                DesktopCard {
                    VStack(alignment: .leading, spacing: 16) {
                        HStack(alignment: .top, spacing: 14) {
                            Image(systemName: "cube.transparent.fill")
                                .font(.system(size: 26, weight: .semibold))
                                .foregroundStyle(Color.purple.opacity(0.95))
                                .frame(width: 52, height: 52)
                                .background(DesktopPalette.accent.opacity(0.23), in: RoundedRectangle(cornerRadius: 12))
                            VStack(alignment: .leading, spacing: 2) {
                                Text("Codex 用量").font(.system(size: 21, weight: .bold))
                                Text("Codex Usage").font(.caption).foregroundStyle(DesktopPalette.muted)
                            }
                            Spacer()
                            Label("來源觀測：\(usage.lastSync)", systemImage: "arrow.triangle.2.circlepath")
                                .font(.caption)
                                .foregroundStyle(DesktopPalette.muted)
                        }

                        Text(quotaSource.hasReadback
                             ? "來源帳號尚未與 Codex 核對；各額度更新時間分別顯示。"
                             : "尚未取得 Codex App Server 額度讀回。")
                            .font(.caption)
                            .foregroundStyle(DesktopPalette.muted)

                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Text(usage.remaining).font(.system(size: 27, weight: .bold, design: .rounded))
                            Text("剩餘額度").foregroundStyle(DesktopPalette.muted)
                            Spacer()
                            Text(usage.window).font(.caption).foregroundStyle(DesktopPalette.muted)
                        }
                        GeometryReader { geometry in
                            ZStack(alignment: .leading) {
                                Capsule().fill(DesktopPalette.stroke.opacity(0.5))
                                if let fraction = usage.remainingFraction {
                                    Capsule()
                                        .fill(LinearGradient(colors: [.cyan, DesktopPalette.accent], startPoint: .leading, endPoint: .trailing))
                                        .frame(width: geometry.size.width * min(1, max(0, fraction)))
                                }
                            }
                        }
                        .frame(height: 10)
                        .accessibilityLabel("剩餘額度 \(usage.remaining)")

                        HStack(alignment: .top, spacing: 14) {
                            OverviewMetric(icon: "square.stack.3d.up", title: "剩餘額度", value: usage.remaining)
                            Divider().frame(height: 44)
                            OverviewMetric(icon: "calendar", title: "重置時間", value: usage.reset)
                            Divider().frame(height: 44)
                            OverviewMetric(icon: "gift", title: "重置 Credits", value: usage.resetCredits)
                        }
                        if let snapshot = quotaSource.snapshotV2 {
                            HStack(alignment: .top, spacing: 14) {
                                quotaWindow(snapshot.fiveHour?.displayName ?? "5 小時", value: snapshot.fiveHour, snapshot: snapshot)
                                Divider().frame(height: 44)
                                quotaWindow(snapshot.sevenDay?.displayName ?? "7 天", value: snapshot.sevenDay, snapshot: snapshot)
                            }
                            if let credits = DesktopQuotaV2Presentation.credits(snapshot, now: Date()) {
                                Text("重置券來源更新 \(credits.observedAt.formatted(date: .abbreviated, time: .shortened))")
                                    .font(.caption2).foregroundStyle(DesktopPalette.muted)
                            } else {
                                Text("重置券狀態無法確認")
                                    .font(.caption2).foregroundStyle(DesktopPalette.muted)
                            }
                        }
                    }
                    .padding(18)
                }
                .accessibilityIdentifier("planloop.overview.usage")

                DesktopCard {
                    VStack(alignment: .leading, spacing: 12) {
                        HStack {
                            Label("連線狀態", systemImage: "dot.radiowaves.left.and.right")
                                .font(.system(size: 15, weight: .semibold))
                            Text("Connections Status").font(.caption).foregroundStyle(DesktopPalette.muted)
                            Spacer()
                        }
                        HStack(spacing: 8) {
                            ForEach(statuses) { status in OverviewConnectionView(status: status) }
                        }
                        Divider()
                        let compatibility = companionCompatibility
                        desktopStatusRow("Companion 相容性", value: compatibility.value,
                                         icon: "point.3.connected.trianglepath.dotted", color: compatibility.color)
                        desktopStatusRow("Writer Lease / Writer", value: "未提供狀態",
                                         icon: "pencil.and.outline", color: DesktopPalette.muted)
                        desktopStatusRow("Desktop Runtime", value: store.desktopBuildIdentity == nil ? "尚未識別" : "已識別",
                                         icon: "desktopcomputer", color: store.desktopBuildIdentity == nil ? DesktopPalette.muted : DesktopPalette.success)
                        let deviceRegistered = !store.identityLifecycleService.snapshot.deviceId.isEmpty
                        desktopStatusRow("Device", value: deviceRegistered ? "已註冊" : "尚未註冊",
                                         icon: "laptopcomputer", color: deviceRegistered ? DesktopPalette.success : DesktopPalette.muted)
                    }
                    .padding(14)
                }

                HStack(alignment: .top, spacing: 12) {
                    DesktopCard {
                        VStack(alignment: .leading, spacing: 10) {
                            Label("需要處理", systemImage: attention.isEmpty && !hasUnknown ? "checkmark.circle" : "exclamationmark.circle")
                                .font(.system(size: 15, weight: .semibold))
                            if attention.isEmpty {
                                Text(hasUnknown ? "部分狀態尚未確認" : "目前沒有需要處理的項目")
                                    .font(.callout.weight(.medium))
                                    .foregroundStyle(hasUnknown ? DesktopPalette.warning : DesktopPalette.success)
                                Text(hasUnknown ? "資料取得後會在此更新。" : "各項狀態正常。")
                                    .font(.caption).foregroundStyle(DesktopPalette.muted)
                            } else {
                                ForEach(attention, id: \.self) { message in
                                    Label(message, systemImage: "exclamationmark.circle.fill")
                                        .font(.caption).foregroundStyle(DesktopPalette.warning)
                                }
                            }
                        }
                        .padding(16)
                    }
                    DesktopCard {
                        VStack(alignment: .leading, spacing: 10) {
                            Label("正在執行的工作", systemImage: "waveform.path")
                                .font(.system(size: 15, weight: .semibold))
                            Text(DesktopOverviewWorkSummary.text(for: usageProjection.snapshot))
                                .font(.callout.weight(.semibold))
                            Text("個別對話詳情請查看 HUD。")
                                .font(.caption).foregroundStyle(DesktopPalette.muted)
                        }
                        .padding(16)
                    }
                }
            }
            .padding(20)
        }
        .accessibilityIdentifier("planloop.overview")
        .task {
            await store.refreshPendingMaterialOperations()
        }
    }

    private func prepareGoalRepoBindingRepair() {
        guard let root = store.configuration.roots.first(where: { $0.alias == "planloop" }) else {
            goalRepoBindingRepairPreview = nil
            goalRepoBindingRepairNotice = "本機沒有唯一的 planloop Repo；未呼叫 Cloud。"
            goalRepoBindingRepairNoticeIsError = true
            return
        }
        goalRepoBindingRepairNotice = nil
        goalRepoBindingRepairPreview = nil
        Task { @MainActor in
            do {
                goalRepoBindingRepairPreview = try await store.identityLifecycleService.prepareGoalRepoSessionBindingRepair(root: root)
                goalRepoBindingRepairNotice = "唯讀預檢通過。尚未修改 Cloud；只有下一步明確確認會建立 successor binding。"
                goalRepoBindingRepairNoticeIsError = false
            } catch {
                goalRepoBindingRepairNotice = error.localizedDescription
                goalRepoBindingRepairNoticeIsError = true
            }
        }
    }

    private func readCurrentGoalRepoBinding(for authority: DesktopIdentityAuthority) {
        isReadingGoalRepoBinding = true
        goalRepoBindingReadback = nil
        goalRepoBindingReadbackNotice = nil
        Task { @MainActor in
            defer { isReadingGoalRepoBinding = false }
            do {
                let binding = try await store.identityLifecycleService.readCurrentGoalRepoBindingForActiveSession()
                guard store.identityLifecycleService.currentAuthority == authority else {
                    goalRepoBindingReadbackNotice = "讀取期間 Session authority 已改變；請以目前 Session 重新讀取。"
                    goalRepoBindingReadbackNoticeIsError = true
                    return
                }
                goalRepoBindingReadback = GoalRepoBindingReadbackSnapshot(authority: authority, binding: binding)
                if binding == nil {
                    goalRepoBindingReadbackNotice = "Cloud 已回傳 GOAL_REPO_BINDING_NOT_FOUND（404）；未執行任何綁定操作。"
                } else {
                    goalRepoBindingReadbackNotice = "已取得目前 Session 的 Cloud 權威 GoalRepoBinding；未執行任何綁定操作。"
                }
                goalRepoBindingReadbackNoticeIsError = false
            } catch {
                goalRepoBindingReadbackNotice = error.localizedDescription
                goalRepoBindingReadbackNoticeIsError = true
            }
        }
    }

    private func readRecoverableGoalRepoBinding() {
        let configuration = store.configuration
        isReadingRecoverableGoalRepoBinding = true
        recoverableGoalRepoBindingReadback = nil
        recoverableGoalRepoBindingReadbackNotice = nil
        Task { @MainActor in
            defer { isReadingRecoverableGoalRepoBinding = false }
            do {
                let readback = try await store.identityLifecycleService.readRecoverableGoalRepoBinding(
                    configuration: configuration,
                )
                guard store.identityLifecycleService.currentAuthority == nil,
                      store.configuration.enrolledDeviceId == configuration.enrolledDeviceId,
                      store.configuration.activeSessionId == configuration.activeSessionId,
                      store.configuration.workspaceId == configuration.workspaceId else {
                    recoverableGoalRepoBindingReadbackNotice = "讀取期間保存的 Session locator 已改變；請重新讀取目前狀態。"
                    recoverableGoalRepoBindingReadbackNoticeIsError = true
                    return
                }
                recoverableGoalRepoBindingReadback = readback
                recoverableGoalRepoBindingReadbackNotice = readback.binding == nil
                    ? "Cloud 回傳 GOAL_REPO_BINDING_NOT_FOUND（404）；沒有執行綁定操作。"
                    : "已讀取保存 Session 的 binding；Session 與 Device 執行狀態尚未核對。"
                recoverableGoalRepoBindingReadbackNoticeIsError = false
            } catch {
                recoverableGoalRepoBindingReadbackNotice = error.localizedDescription
                recoverableGoalRepoBindingReadbackNoticeIsError = true
            }
        }
    }

    private func readRecoverableGoalAuthorityDiagnostics() {
        let configuration = store.configuration
        let startingAuthority = store.identityLifecycleService.currentAuthority
        isReadingRecoverableGoalAuthorityDiagnostics = true
        recoverableGoalAuthorityDiagnostics = nil
        recoverableGoalAuthorityDiagnosticsNotice = nil
        Task { @MainActor in
            defer { isReadingRecoverableGoalAuthorityDiagnostics = false }
            do {
                let envelope = try await store.identityLifecycleService.readRecoverableGoalAuthorityDiagnostics(
                    configuration: configuration,
                )
                guard store.identityLifecycleService.currentAuthority == startingAuthority,
                      store.configuration.enrolledDeviceId == configuration.enrolledDeviceId,
                      store.configuration.activeSessionId == configuration.activeSessionId,
                      store.configuration.workspaceId == configuration.workspaceId,
                      store.configuration.organizationId == configuration.organizationId else {
                    recoverableGoalAuthorityDiagnosticsNotice = "讀取期間保存的 Session／Workspace locator 或權威狀態已改變；請以目前狀態重新讀取。"
                    recoverableGoalAuthorityDiagnosticsNoticeIsError = true
                    return
                }
                recoverableGoalAuthorityDiagnostics = envelope
                recoverableGoalAuthorityDiagnosticsNotice = "已取得 Cloud Owner／Admin 唯讀權威診斷；未建立 Session、未授予執行權、未修改 Cloud。"
                recoverableGoalAuthorityDiagnosticsNoticeIsError = false
            } catch {
                recoverableGoalAuthorityDiagnosticsNotice = error.localizedDescription
                recoverableGoalAuthorityDiagnosticsNoticeIsError = true
            }
        }
    }

    private var goalAuthorityDiagnosticsContent: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Owner／Admin 權威診斷").font(.subheadline.weight(.semibold))
            Text("使用目前合法的 Cloud Owner／Admin 身分，唯讀取得 GoalVersion、完整綁定診斷、位置歷史與執行權摘要。結果只供診斷，不會建立 Session、授予執行權或修改 Cloud。")
                .font(.callout).foregroundStyle(DesktopPalette.muted)
                .fixedSize(horizontal: false, vertical: true)
            Button(isReadingRecoverableGoalAuthorityDiagnostics ? "正在讀取管理者診斷…" : "唯讀讀取 Goal／Repo 權威診斷") {
                readRecoverableGoalAuthorityDiagnostics()
            }
            .disabled(isReadingRecoverableGoalAuthorityDiagnostics)
            .accessibilityIdentifier("planloop.overview.recoverable-goal-authority-diagnostics.read")

            if let recoverableGoalAuthorityDiagnosticsNotice {
                Label(
                    recoverableGoalAuthorityDiagnosticsNotice,
                    systemImage: recoverableGoalAuthorityDiagnosticsNoticeIsError ? "exclamationmark.circle" : "info.circle",
                )
                .font(.callout)
                .foregroundStyle(recoverableGoalAuthorityDiagnosticsNoticeIsError ? DesktopPalette.warning : DesktopPalette.muted)
                .textSelection(.enabled)
                .accessibilityIdentifier("planloop.overview.recoverable-goal-authority-diagnostics.notice")
            }
            if let diagnostics = recoverableGoalAuthorityDiagnostics {
                VStack(alignment: .leading, spacing: 5) {
                    ForEach(Self.authorityDiagnosticsLines(diagnostics), id: \.self) { line in
                        Text(line)
                            .font(.caption)
                            .textSelection(.enabled)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .accessibilityIdentifier("planloop.overview.recoverable-goal-authority-diagnostics.readback")
            }
        }
    }

    private static func authorityDiagnosticsLines(
        _ envelope: GoalAuthorityLocationHistoryEnvelope,
    ) -> [String] {
        let readback = envelope.readback
        let detailed = readback.staleBindingDiagnostics ?? envelope.staleBindingDiagnostics
        var lines = [
            "Authority：\(readback.authority) · bindingAuthority：\(readback.bindingAuthority ?? "未提供") · executionAuthority：\(readback.executionAuthority.map { String(describing: $0) } ?? "未提供")",
            "Source：\(readback.source) · scope：\(readback.scope ?? "未提供") · reason：\(readback.reason ?? "未提供")",
        ]

        if let session = detailed?.session {
            let repositoryMatch: String
            if let bindingRepositoryId = readback.binding?.repositoryId {
                repositoryMatch = bindingRepositoryId.caseInsensitiveCompare(session.repositoryId) == .orderedSame ? "一致" : "不一致"
            } else {
                repositoryMatch = "無法比對"
            }
            lines.append("Session：\(session.id) · status：\(session.status) · revision：\(session.authorityRevision) · activeGoalRef：\(session.activeGoalRef ?? "未提供")")
            lines.append("Session repositoryId：\(session.repositoryId) · 與 Binding Repo 對應：\(repositoryMatch)")
        } else if let session = readback.session {
            lines.append("Session：\(session.sessionId) · status：\(session.status ?? "未提供") · revision：\(number(session.authorityRevision)) · activeGoalRef：\(session.activeGoalRef ?? "未提供")")
            lines.append("Session repositoryId：詳細唯讀投影未提供 · reason：\(detailed?.reason ?? "未提供")")
        }
        if let goal = readback.goal {
            lines.append("Goal：\(goal.goalId ?? "未提供") · status：\(goal.status ?? "未提供") · workspace：\(goal.workspaceId ?? "未提供")")
        }
        if let goalVersion = readback.goalVersion {
            lines.append("GoalVersion：\(number(goalVersion.goalVersion)) · ID：\(goalVersion.goalVersionId ?? "未提供") · contractDigest：\(goalVersion.contractDigest == nil ? "未提供" : "已提供（隱藏）")")
        }
        if let binding = readback.binding {
            lines.append("Binding：\(binding.bindingId ?? "未提供") · revision：\(number(binding.authorityRevision)) · Session：\(binding.sessionId ?? "未提供")")
            lines.append("Goal／GoalVersion／Repo：\(binding.goalId ?? "未提供") / \(binding.goalVersionId ?? "未提供") / \(binding.repositoryId ?? "未提供") · workspace：\(binding.workspaceId ?? "未提供")")
        } else if let binding = detailed?.currentBinding {
            lines.append("Binding：\(binding.id) · revision：\(binding.authorityRevision) · Goal／GoalVersion：\(binding.goalId) / \(binding.goalVersionId) v\(binding.goalVersion)")
        } else {
            lines.append("Binding：Cloud 未提供綁定 tuple")
        }

        if let checks = readback.diagnostics?.sessionBinding {
            lines.append("Session／Binding checks：bindingPresent=\(flag(checks.bindingPresent)) · bindingId=\(match(checks.bindingIdMatches)) · organization=\(match(checks.bindingOrganizationIdMatches)) · workspace=\(match(checks.bindingWorkspaceIdMatches)) · session=\(match(checks.sessionIdMatches)) · repo=\(match(checks.repositoryIdMatches)) · GoalRef=\(match(checks.activeGoalRefMatches)) · revision=\(match(checks.authorityRevisionMatches))")
        }
        if let checks = readback.diagnostics?.goalVersion {
            lines.append("GoalVersion checks：present=\(flag(checks.present)) · active=\(flag(checks.active)) · Goal=\(match(checks.goalIdMatches)) · version=\(match(checks.versionMatches)) · contract=\(match(checks.contractDigestMatches))")
        }
        if let attestation = readback.diagnostics?.attestation {
            lines.append("Attestation：\(attestation.status ?? "未提供") · active=\(flag(attestation.observedActive)) · expiryValid=\(flag(attestation.expiryValid)) · observationFresh=\(flag(attestation.observationFresh)) · proofTimeValid=\(flag(attestation.proofTimeValid)) · binding=\(match(attestation.bindingMatches)) · session=\(match(attestation.sessionMatches)) · device=\(match(attestation.deviceMatches)) · repo=\(match(attestation.repositoryMatches)) · GoalVersion=\(match(attestation.goalVersionMatches)) · contract=\(match(attestation.contractDigestMatches)) · providerThread=\(match(attestation.providerThreadMatches)) · location=\(match(attestation.locationRevisionMatches)) · pathDigest=\(match(attestation.pathDigestMatches)) · provenance=\(match(attestation.provenanceMatches))")
        }
        if let history = readback.diagnostics?.locationHistory {
            lines.append(locationHistoryLine(history))
        } else if let history = detailed?.locationHistory {
            lines.append(locationHistoryLine(history))
        }
        if let detailed {
            if let device = detailed.device {
                lines.append("Device：status=\(device.status ?? "未提供") · heartbeat=\(device.lastHeartbeatAt ?? "未提供") · leaseExpires=\(device.desktopLeaseExpiresAt ?? "未提供")")
            }
            if let location = detailed.location {
                lines.append("Current repository location：revision=\(location.locationRevision) · observedAt=\(location.observedAt ?? "未提供") · pathHash=已提供（隱藏）")
            }
            if let matches = detailed.locationCurrentMatchesHistory {
                lines.append("Current location matches history：\(match(matches))")
            }
            if let change = detailed.adjacentLocationChange {
                lines.append("相鄰位置變更分類：\(change)")
            }
            if let bindings = detailed.bindingHistory {
                lines.append("Binding history：rows=\(bindings.count) · truncated=\(flag(detailed.coverage?.bindingHistoryTruncated))")
                for binding in bindings.prefix(8) {
                    lines.append("Binding \(binding.id)：revision=\(binding.authorityRevision) · Goal=\(binding.goalId) · GoalVersion=\(binding.goalVersionId) v\(binding.goalVersion) · boundAt=\(binding.boundAt)")
                }
            }
            if let events = detailed.audit {
                lines.append("Authority audit：rows=\(events.count) · truncated=\(flag(detailed.coverage?.auditTruncated))")
                for event in events.prefix(12) {
                    let revision = event.revisions
                    let revisionParts = [
                        revision?.authorityRevisionBefore.map { "authorityBefore=\($0)" },
                        revision?.authorityRevisionAfter.map { "authorityAfter=\($0)" },
                        revision?.authorityRevision.map { "authority=\($0)" },
                        revision?.locationRevision.map { "location=\($0)" },
                        revision?.deviceRepositoryLocationRevision.map { "deviceLocation=\($0)" },
                        revision?.registryRevision.map { "registry=\($0)" },
                        revision?.capabilitiesRevoked.map { "capabilitiesRevoked=\($0)" },
                    ].compactMap { $0 }
                    let revisionText = revisionParts.isEmpty ? "" : " · " + revisionParts.joined(separator: " ")
                    lines.append("Audit \(event.createdAt ?? "未提供")：\(event.action ?? "未提供") · \(event.resourceType ?? "未提供") \(event.resourceId ?? "")\(revisionText)")
                }
            }
            if let jobs = detailed.jobs {
                lines.append("Execution Jobs：rows=\(jobs.count) · truncated=\(flag(detailed.coverage?.jobsTruncated))")
                for job in jobs.prefix(12) {
                    lines.append("Job \(job.id ?? "未提供")：status=\(job.status ?? "未提供") · GoalVersion=\(job.goalVersionId ?? "未提供") · Binding=\(job.repositoryBindingId ?? "未提供") · Run=\(job.executionRunId ?? "未提供") · Lease=\(job.writerLeaseId ?? "未提供")")
                }
            }
            if let custody = detailed.writerCustody {
                lines.append("Writer custody：rows=\(custody.count) · scope=\(detailed.coverage?.writerScope ?? "未提供")")
                for entry in custody.prefix(12) {
                    lines.append("Custody \(entry.repositoryBindingId ?? "未提供")：scope=\(entry.authorityScope ?? "未提供") · resolution=\(entry.resolutionStatus ?? "未提供") · writer=\(entry.writerAuthority ?? "未提供") · reason=\(entry.reason ?? "未提供") · lease=\(entry.leaseId ?? "未提供") · expires=\(entry.expiresAt ?? "未提供") · epoch=\(number(entry.currentEpoch))")
                }
            }
            if let recovery = detailed.historicalRunRecovery {
                lines.append("Historical run recovery：authority=\(recovery.authority ?? "未提供") · executionAuthority=\(recovery.executionAuthority.map { String(describing: $0) } ?? "未提供") · automaticContinuation=\(recovery.automaticContinuation.map { String(describing: $0) } ?? "未提供") · processTermination=\(recovery.processTermination ?? "未提供") · disposition=\(recovery.disposition ?? "未提供")")
                for run in (recovery.runs ?? []).prefix(4) {
                    let job = run.job
                    lines.append("Historical Run：job=\(job?.id ?? "未提供") · status=\(job?.status ?? "未提供") · run=\(job?.executionRunId ?? "未提供") · lease=\(job?.writerLeaseId ?? "未提供") · admissionMatches=\(flag(run.admission?.recordMatchesOriginalJob)) · custody=\(run.custody?.resolutionStatus ?? "未提供")/\(run.custody?.writerAuthority ?? "未提供") · custodyReason=\(run.custody?.reason ?? "未提供") · custodyMatchesJob=\(flag(run.custody?.matchesJob)) · custodyMatchesAdmission=\(flag(run.custody?.matchesOriginalAdmission)) · runEvidenceClear=\(flag(run.evidence?.dispatchedRunEvidenceClear)) · terminalEvents=\(number(run.evidence?.terminalLedgerEventCount)) · competingJob=\(run.evidence?.competingRunningJobId ?? "無")")
                }
                lines.append("Historical run coverage：truncated=\(flag(recovery.coverage?.runningJobsTruncated)) · scope=\(recovery.coverage?.bindingScope ?? "未提供")")
            }
            if let coverage = detailed.coverage {
                lines.append("Diagnostic coverage：bindingHistoryTruncated=\(flag(coverage.bindingHistoryTruncated)) · locationHistoryTruncated=\(flag(coverage.locationHistoryTruncated)) · auditTruncated=\(flag(coverage.auditTruncated)) · jobsTruncated=\(flag(coverage.jobsTruncated)) · repairEligibility=\(coverage.causeAndRepairEligibility ?? "未提供")")
            }
        }
        lines.append("此為管理者唯讀診斷；不代表 Session／Lease／Endpoint／Tunnel 已就緒或取得執行權。")
        return lines
    }

    private static func locationHistoryLine(
        _ history: GoalAuthorityLocationHistoryEnvelope.LocationHistory,
    ) -> String {
        switch history {
        case .summary(let summary):
            return "Location history：current=\(number(summary.currentRevision)) · previous=\(number(summary.previousRevision)) · changedSincePrevious=\(flag(summary.changedSincePrevious)) · changedSinceAttestation=\(flag(summary.pathChangedSinceAttestation)) · attestedRevisionCurrent=\(match(summary.attestedRevisionMatchesCurrent)) · available=\(flag(summary.historyAvailable)) · truncated=\(flag(summary.truncated))"
        case .revisions(let revisions):
            let ordered = revisions.map(\.locationRevision).sorted(by: >).map(String.init).joined(separator: " → ")
            return "Location history revisions：\(ordered.isEmpty ? "未提供" : ordered) · rows=\(revisions.count) · path hashes hidden"
        }
    }

    private static func flag(_ value: Bool?) -> String {
        guard let value else { return "未知" }
        return value ? "是" : "否"
    }

    private static func match(_ value: Bool?) -> String {
        guard let value else { return "未知" }
        return value ? "一致" : "不一致"
    }

    private static func number(_ value: Int?) -> String {
        value.map { String($0) } ?? "未提供"
    }

    private func confirmGoalRepoBindingRepair() {
        guard let preview = goalRepoBindingRepairPreview else { return }
        isConfirmingGoalRepoBindingRepair = false
        Task { @MainActor in
            do {
                let result = try await store.identityLifecycleService.confirmGoalRepoSessionBindingRepair(preview: preview)
                goalRepoBindingRepairPreview = nil
                goalRepoBindingRepairNotice = result.message
                goalRepoBindingRepairNoticeIsError = !result.authorityRefreshed || !result.readonlyCapabilityReady
            } catch {
                goalRepoBindingRepairPreview = nil
                goalRepoBindingRepairNotice = error.localizedDescription
                goalRepoBindingRepairNoticeIsError = true
            }
        }
    }

    private func quotaWindow(_ title: String, value: DesktopCodexQuotaV2.Window?, snapshot: DesktopCodexQuotaV2) -> some View {
        let valid = DesktopQuotaV2Presentation.window(value, in: snapshot, now: Date())
        return VStack(alignment: .leading, spacing: 3) {
            Text(title).font(.caption).foregroundStyle(DesktopPalette.muted)
            Text(valid.map { "剩餘 \($0.remainingPercent)%" } ?? "無法確認")
                .font(.callout.weight(.semibold))
            if let valid {
                Text("更新 \(valid.observedAt.formatted(date: .abbreviated, time: .shortened)) · 重置 \(valid.resetsAt.formatted(date: .abbreviated, time: .shortened))")
                    .font(.caption2).foregroundStyle(DesktopPalette.muted)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

enum DesktopOverviewWorkSummary {
    static func text(for snapshot: PlanLoopCodexUsageSnapshot) -> String {
        switch snapshot.availability {
        case .checking: return "正在讀取 Codex 工作階段"
        case .unavailable: return "工作階段來源尚未確認"
        case .available:
            let current = snapshot.trackedSessions.filter { $0.completedAt == nil }
            let knownStates: Set<String> = ["執行中", "等待中", "工具執行中"]
            guard current.allSatisfy({ knownStates.contains($0.state) }) else {
                return "部分工作階段的狀態尚未確認"
            }
            return current.isEmpty ? "目前沒有進行中的工作" : "\(current.count) 個工作階段進行中"
        }
    }
}

private struct OverviewMetric: View {
    let icon: String
    let title: String
    let value: String

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: icon).font(.title3).frame(width: 24)
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(.caption).foregroundStyle(DesktopPalette.muted)
                Text(value).font(.callout.weight(.semibold)).lineLimit(2)
            }
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct OverviewConnection: Identifiable {
    enum Tone { case good, attention, unknown }
    let name: String
    let icon: String
    let value: String
    let tone: Tone
    var id: String { name }
}

private struct OverviewConnectionView: View {
    let status: OverviewConnection

    private var tint: Color {
        switch status.tone {
        case .good: return DesktopPalette.success
        case .attention: return DesktopPalette.warning
        case .unknown: return DesktopPalette.muted
        }
    }

    var body: some View {
        HStack(spacing: 7) {
            Image(systemName: status.icon).font(.system(size: 17))
            VStack(alignment: .leading, spacing: 3) {
                Text(status.name).font(.system(size: 10, weight: .semibold)).lineLimit(1)
                HStack(spacing: 4) {
                    Circle().fill(tint).frame(width: 6, height: 6)
                    Text(status.value).font(.system(size: 10)).foregroundStyle(tint).lineLimit(1)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(9)
        .frame(maxWidth: .infinity, minHeight: 53, alignment: .leading)
        .background(DesktopPalette.background.opacity(0.28), in: RoundedRectangle(cornerRadius: 9))
        .overlay(RoundedRectangle(cornerRadius: 9).stroke(DesktopPalette.stroke.opacity(0.6), lineWidth: 0.7))
        .accessibilityElement(children: .combine)
    }
}
