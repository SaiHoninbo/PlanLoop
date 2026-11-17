import AppKit
import CodexUsageStatusCore
import SwiftUI

struct MenuBarView: View {
    @ObservedObject var store: DesktopStore
    @ObservedObject private var hudController: PlanLoopFloatingHUDController
    @ObservedObject private var usageProjection: CodexUsageProjectionProvider
    @State private var selectedTab: DesktopMenuTab = .overview

    init(
        store: DesktopStore,
        hudController: PlanLoopFloatingHUDController,
        usageProjection: CodexUsageProjectionProvider,
    ) {
        self.store = store
        _hudController = ObservedObject(wrappedValue: hudController)
        _usageProjection = ObservedObject(wrappedValue: usageProjection)
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Image(systemName: "lock.shield.fill")
                    .foregroundStyle(.tint)
                VStack(alignment: .leading, spacing: 2) {
                    Text("PlanLoop")
                        .font(.headline)
                    Text(DesktopProductReadinessPresentation.title(
                        for: store.productReadiness,
                        hasPendingEnrollmentApproval: store.identityLifecycleService.hasPendingEnrollmentApproval,
                    ))
                    .font(.caption)
                    .foregroundStyle(.secondary)
                }
                Spacer()
                Button {
                    store.refreshProductReadiness()
                } label: {
                    Image(systemName: "arrow.clockwise")
                }
                .buttonStyle(.borderless)
                .help("重新整理狀態")
            }
            .padding(.horizontal, 16)
            .padding(.top, 14)
            .padding(.bottom, 10)

            HStack(spacing: 4) {
                ForEach(DesktopMenuTab.allCases, id: \.self) { tab in
                    Button {
                        selectedTab = tab
                    } label: {
                        VStack(spacing: 5) {
                            Image(systemName: tab.systemImage)
                            Text(tab.title).font(.caption)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 8)
                        .contentShape(RoundedRectangle(cornerRadius: 9))
                        .background {
                            if selectedTab == tab {
                                RoundedRectangle(cornerRadius: 9).fill(.quaternary)
                            }
                        }
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(selectedTab == tab ? Color.accentColor : Color.secondary)
                    .accessibilityIdentifier("planloop.tab.\(tab.rawValue)")
                }
            }
            .padding(.horizontal, 12)
            .padding(.bottom, 10)

            Divider()

            Group {
                switch selectedTab {
                case .overview:
                    OverviewTabView(
                        store: store,
                        usageProjection: usageProjection,
                        showFloatingHUD: hudController.showHUDManually,
                    )
                case .history:
                    HistoryTabView(
                        usageProjection: usageProjection,
                        showFloatingHUD: hudController.showHUDManually,
                    )
                case .account:
                    AccountTabView(store: store)
                case .settings:
                    SettingsTabView(store: store, hudController: hudController)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)

            if !store.notice.isEmpty {
                Text(store.notice)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 7)
            }

            Divider()
            HStack {
                Button {
                    hudController.toggleVisibility()
                } label: {
                    Label(
                        hudController.isHUDVisible ? "隱藏 HUD" : "顯示 HUD",
                        systemImage: hudController.isHUDVisible ? "eye.slash" : "rectangle.topthird.inset.filled",
                    )
                }
                .buttonStyle(.borderless)
                .accessibilityIdentifier("planloop.open-floating-hud")
                Text(hudController.trackingSummary)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                Spacer()
                Button("離開") { NSApp.terminate(nil) }
                    .buttonStyle(.borderless)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
        }
        .frame(width: 430, height: 620)
        .background(.regularMaterial)
        .preferredColorScheme(.dark)
        .accessibilityIdentifier("planloop.menu-bar-popover")
        .sheet(
            isPresented: Binding(
                get: { store.currentPendingRepositorySelection != nil },
                set: { presented in
                    if !presented { store.cancelCurrentRepositorySelection() }
                }
            )
        ) {
            if let selection = store.currentPendingRepositorySelection {
                RepositoryAliasConfirmationView(store: store, selection: selection)
                    .id(selection.id)
            }
        }
        .sheet(
            isPresented: Binding(
                get: { store.pendingGenesisAdmission != nil },
                set: { presented in
                    if !presented { store.cancelPendingGenesisAdmission() }
                }
            )
        ) {
            if let pending = store.pendingGenesisAdmission {
                GenesisAdmissionConfirmationView(store: store, pending: pending)
                .id(pending.intentDigest)
            }
        }
        .sheet(
            isPresented: Binding(
                get: { store.pendingMaterialOperation != nil },
                set: { presented in
                    if !presented { store.cancelPendingMaterialOperation() }
                }
            )
        ) {
            if let pending = store.pendingMaterialOperation {
                MaterialApprovalCardView(store: store, event: pending)
                    .id(pending.eventId)
            }
        }
    }
}

private struct MaterialApprovalCardView: View {
    @ObservedObject var store: DesktopStore
    let event: PendingMaterialOperationEvent
    @State private var showTechnicalDetails = false

    private var card: MaterialApprovalCard { event.card }
    private var isApproving: Bool { store.materialApprovalState == .approving }

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            Label("需要你的批准", systemImage: "checkmark.shield")
                .font(.title2.bold())
                .foregroundStyle(.tint)
            Text(card.title)
                .font(.title3.weight(.semibold))
            Text(card.purpose)
                .fixedSize(horizontal: false, vertical: true)

            VStack(alignment: .leading, spacing: 10) {
                ApprovalImpactRow(label: "影響", value: card.impact)
                ApprovalImpactRow(label: "作用目標", value: card.target)
                ApprovalImpactRow(label: "範圍", value: card.scope)
                ApprovalImpactRow(label: "服務中斷", value: card.interruption)
                ApprovalImpactRow(label: "復原方式", value: card.reversibility)
                ApprovalImpactRow(label: "有效時間", value: card.duration)
            }
            .padding(14)
            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))

            DisclosureGroup("查看技術細節", isExpanded: $showTechnicalDetails) {
                VStack(alignment: .leading, spacing: 6) {
                    TechnicalDetailRow(label: "Approval ref", value: card.technicalDetails.approvalRef ?? "核准後由 authoritative path 產生")
                    TechnicalDetailRow(label: "Goal", value: card.technicalDetails.goalId)
                    TechnicalDetailRow(label: "Operation", value: card.technicalDetails.operation)
                    TechnicalDetailRow(label: "Scope digest", value: card.technicalDetails.scopeDigest)
                    TechnicalDetailRow(label: "Target digest", value: card.technicalDetails.targetDigest ?? "無")
                    TechnicalDetailRow(label: "Plan digest", value: card.technicalDetails.planDigest ?? "無")
                    TechnicalDetailRow(label: "Authority revision", value: String(card.technicalDetails.authorityRevision))
                    TechnicalDetailRow(label: "Event", value: card.technicalDetails.eventId)
                }
                .padding(.top, 8)
            }

            if case let .failed(reason) = store.materialApprovalState {
                Text(reason)
                    .font(.callout)
                    .foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
            }

            HStack {
                Button("取消") { store.cancelPendingMaterialOperation() }
                    .disabled(isApproving)
                Spacer()
                Button("批准並繼續") {
                    Task { await store.approvePendingMaterialOperation() }
                }
                .buttonStyle(.borderedProminent)
                .disabled(isApproving)
            }
        }
        .padding(24)
        .frame(minWidth: 560)
    }
}

private struct ApprovalImpactRow: View {
    let label: String
    let value: String

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(label)
                .foregroundStyle(.secondary)
                .frame(width: 76, alignment: .leading)
            Text(value)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

private struct TechnicalDetailRow: View {
    let label: String
    let value: String

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label)
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
            Text(value)
                .font(.caption.monospaced())
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

private struct GenesisAdmissionConfirmationView: View {
    @ObservedObject var store: DesktopStore
    let pending: PendingGenesisAdmission

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("確認建立第一個 Goal")
                .font(.title2.bold())
            Text("Repo：\(pending.intent.repositoryClaim.repositoryAlias)")
                .font(.headline)
            Text("Goal：\(pending.intent.goalRef)")
                .font(.headline)
            Text("Branch：\(pending.intent.repositoryClaim.branch)")
                .font(.subheadline)
            Text("Inherited HEAD：\(pending.intent.repositoryClaim.inheritedHead)")
                .font(.caption.monospaced())
            Text("Inherited status digest：\(pending.intent.repositoryClaim.inheritedStatusDigest)")
                .font(.caption.monospaced())
            if let authorityRevision = store.identityLifecycleService.currentAuthority?.authorityRevision {
                Text("Current authority revision：\(authorityRevision)")
                    .font(.subheadline)
            } else {
                Text("Current authority revision：尚未取得")
                    .font(.subheadline)
            }
            Text(pending.intent.goalContractPayload.objective)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            Text("這份資料只來自 ChatGPT 的非權威 intent。按下確認後，Desktop 會重新取得 local Repo status、location 與 active Cloud authority；任何不一致都會 fail closed。")
                .font(.callout)
                .foregroundStyle(.secondary)
            Text("intent digest：\(pending.intentDigest)")
                .font(.caption.monospaced())
                .textSelection(.enabled)

            HStack {
                Button("取消") { store.cancelPendingGenesisAdmission() }
                Spacer()
                Button("確認並建立第一個 Goal") { store.confirmPendingGenesisAdmission() }
                    .buttonStyle(.borderedProminent)
            }
        }
        .padding(24)
        .frame(minWidth: 560)
    }
}

private struct RepositoryAliasConfirmationView: View {
    @ObservedObject var store: DesktopStore
    let selection: DesktopStore.PendingRepositorySelection
    @State private var selectedAlias = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            Text("加入專案")
                .font(.title2.bold())
            Text(selection.displayName)
                .font(.headline)
            Text(selection.path)
                .font(.caption)
                .foregroundStyle(.secondary)
                .textSelection(.enabled)
            Text("請選擇這個專案在 PlanLoop 中使用的名稱。資料夾名稱不會自動成為專案識別。")
                .font(.callout)
                .foregroundStyle(.secondary)

            Picker("專案名稱", selection: $selectedAlias) {
                Text("請選擇…").tag("")
                ForEach(store.availableRepositoryAliases, id: \.self) { alias in
                    Text(alias).tag(alias)
                }
            }

            HStack {
                Button("取消") { store.cancelCurrentRepositorySelection() }
                Spacer()
                Button("加入專案") {
                    store.confirmCurrentRepositorySelection(alias: selectedAlias)
                }
                .buttonStyle(.borderedProminent)
                .disabled(selectedAlias.isEmpty)
            }
        }
        .padding(24)
        .frame(minWidth: 520)
    }
}

struct OverviewTabView: View {
    @ObservedObject var store: DesktopStore
    @ObservedObject var usageProjection: CodexUsageProjectionProvider
    @ObservedObject private var identityLifecycleService: DesktopIdentityLifecycleService
    let showFloatingHUD: () -> Void

    init(
        store: DesktopStore,
        usageProjection: CodexUsageProjectionProvider,
        showFloatingHUD: @escaping () -> Void = {},
    ) {
        self.store = store
        self.usageProjection = usageProjection
        self.showFloatingHUD = showFloatingHUD
        _identityLifecycleService = ObservedObject(wrappedValue: store.identityLifecycleService)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                ProductReadinessCard(
                    snapshot: store.productReadiness,
                    hasPendingEnrollmentApproval: identityLifecycleService.hasPendingEnrollmentApproval,
                    primaryAction: {
                        if identityLifecycleService.hasPendingEnrollmentApproval {
                            store.approvePendingEnrollment()
                        } else {
                            store.performPrimaryReadinessAction()
                        }
                    },
                )

                CodexUsageSummaryCard(snapshot: usageProjection.snapshot)
                DesktopRuntimeSummaryCard(store: store)

                HStack(spacing: 10) {
                    ProductSummaryCard(
                        title: "此 Mac",
                        systemImage: "desktopcomputer",
                        value: identitySummary,
                        detail: "裝置與 Cloud 工作階段",
                    )
                    ProductSummaryCard(
                        title: "專案",
                        systemImage: "folder",
                        value: store.productReadiness.repositorySummary,
                        detail: "本機 Repository 綁定",
                    )
                }

                Button(action: showFloatingHUD) {
                    Label("查看目前對話詳情", systemImage: "rectangle.topthird.inset.filled")
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(.bordered)

                EngineeringWorkStatusCard(
                    readback: store.engineeringWorkStatus,
                    refresh: store.refreshEngineeringWorkStatus,
                )

                ExecutionAdmissionCard(store: store)
            }
            .padding(14)
        }
        .onAppear {
            store.refreshProductReadiness()
            store.refreshEngineeringWorkStatus()
        }
    }

    private var identitySummary: String {
        switch identityLifecycleService.snapshot.state {
        case .active: return "已連線"
        case .awaitingApproval: return "等待核准"
        case .authenticating, .enrolling: return "正在連線"
        case .failed, .revoked: return "需要重新連線"
        default: return "尚未連線"
        }
    }

}

private struct EngineeringWorkStatusCard: View {
    let readback: EngineeringWorkStatusReadback
    let refresh: () -> Void

    var body: some View {
        StatusCard(title: "工程工作狀態（唯讀）", systemImage: "scope") {
            HStack(alignment: .firstTextBaseline) {
                Text("重新取得 Fresh Repo reality 後的目前工作上下文。")
                    .font(.callout)
                    .foregroundStyle(.secondary)
                Spacer()
                Button("重新讀取") { refresh() }
                    .buttonStyle(.bordered)
            }

            EngineeringReadbackLine(label: "Goal / Intent", field: readback.goalIntent)
            EngineeringReadbackLine(label: "Repo", field: readback.repository)
            EngineeringReadbackLine(label: "Branch", field: readback.branch)
            EngineeringReadbackLine(label: "Worktree", field: readback.worktree)
            EngineeringReadbackLine(label: "Local reality", field: readback.localReality)
            EngineeringReadbackLine(label: "Frozen required scope", field: readback.frozenRequiredScope)
            EngineeringReadbackLine(label: "Evidence ceiling", field: readback.evidenceCeiling)
            EngineeringReadbackLine(label: "Writer", field: readback.writer)
            EngineeringReadbackLine(label: "Authority", field: readback.authority)

            Divider()
            StatusLine(
                label: "Continuation",
                value: readback.continuation.title,
                tint: continuationTint,
            )
            Text(readback.continuationReason)
                .font(.callout)
                .foregroundStyle(.secondary)
            Text("這個 readback 只顯示條件相容性；CONTINUE_ALLOWED 永遠不等於 execution authorization。此面不會自動續跑、不會取得 writer、不會授權執行。")
                .font(.caption)
                .foregroundStyle(.secondary)
        }
    }

    private var continuationTint: Color {
        switch readback.continuation {
        case .continueAllowed: return .green
        case .reconcileAndContinue: return .orange
        case .pmDecisionRequired: return .red
        case .notProven: return .secondary
        }
    }
}

private struct EngineeringReadbackLine: View {
    let label: String
    let field: EngineeringReadbackField

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(alignment: .firstTextBaseline) {
                Text(label).foregroundStyle(.secondary)
                Spacer()
                Text(field.status.title)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(statusTint)
            }
            Text(field.value)
                .font(.callout.weight(.semibold))
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(field.reason)
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var statusTint: Color {
        switch field.status {
        case .fresh: return .green
        case .partial: return .orange
        case .stale: return .orange
        case .unavailable, .ambiguous: return .red
        case .notProven: return .secondary
        }
    }
}

private struct ExecutionAdmissionCard: View {
    @ObservedObject var store: DesktopStore
    @State private var trustedExecutionPathDraft = ""

    var body: some View {
        StatusCard(title: "本次執行權限", systemImage: "lock.shield") {
            Text(store.executionAdmissionStatus)
                .font(.callout)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)

            if let admission = store.acceptedExecutionAdmission {
                Text("Run \(admission.writerLease.executionRunId)")
                    .font(.caption.monospaced())
                    .textSelection(.enabled)
                Text("Scope \(admission.writerLease.scopeDigest)")
                    .font(.caption.monospaced())
                    .textSelection(.enabled)

                DisclosureGroup("選取本次最小路徑範圍（\(store.selectedTrustedExecutionPaths.count)）") {
                    if store.trustedExecutionPathCandidates.isEmpty {
                        Text("目前 WriterLease 沒有可選路徑。")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    } else {
                        ScrollView {
                            LazyVStack(alignment: .leading, spacing: 6) {
                                ForEach(store.trustedExecutionPathCandidates, id: \.self) { path in
                                    Toggle(isOn: Binding(
                                        get: { store.selectedTrustedExecutionPaths.contains(path) },
                                        set: { store.setTrustedExecutionPath(path, selected: $0) },
                                    )) {
                                        Text(path)
                                            .font(.caption.monospaced())
                                            .textSelection(.enabled)
                                    }
                                    .toggleStyle(.checkbox)
                                    .disabled(store.isAutomaticExecutionScopeBound)
                                }
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .frame(maxHeight: 180)

                        HStack(spacing: 8) {
                            TextField("新增本次檔案路徑（例如 src/login.ts）", text: $trustedExecutionPathDraft)
                                .textFieldStyle(.roundedBorder)
                            Button("加入最小範圍") {
                                if store.addTrustedExecutionPath(trustedExecutionPathDraft) {
                                    trustedExecutionPathDraft = ""
                                }
                            }
                            .disabled(trustedExecutionPathDraft.isEmpty)
                        }
                    }
                    Text("選取只會縮小本次 Cloud intent 的 requested paths，不會修改 WriterLease 核准範圍。")
                        .font(.caption2)
                        .foregroundStyle(.tertiary)
                    Text("若 lease 核准的是目錄，可輸入其中本次真正需要的檔案。加入子路徑會移除已選的父目錄；用父目錄取代子路徑前，先取消原選取。")
                        .font(.caption2)
                        .foregroundStyle(.tertiary)
                }
            }
            if let action = store.trustedExecutionIntentAction {
                Text("Cloud 核准動作：\(action)")
                    .font(.caption)
                    .fixedSize(horizontal: false, vertical: true)
            }

            Button {
                Task { await store.requestExecutionAdmissionForActiveCompanion() }
            } label: {
                if store.isRequestingExecutionAdmission {
                    Label("正在向 Cloud 取得 lease…", systemImage: "arrow.triangle.2.circlepath")
                } else if store.hasLiveAcceptedExecutionAdmission {
                    Label("准入已確認（未啟動 Codex）", systemImage: "checkmark.shield")
                } else if store.isExecutionAdmissionAwaitingCompanion {
                    Label("重送本次執行 lease", systemImage: "arrow.clockwise")
                } else {
                    Label("為目前 Repo 取得本次執行 lease", systemImage: "lock.open")
                }
            }
            .buttonStyle(.bordered)
            .disabled(!store.canRequestExecutionAdmission)

            Button {
                Task { await store.resolveTrustedExecutionIntentForActiveCompanion() }
            } label: {
                if store.isResolvingTrustedExecutionIntent {
                    Label("正在讀取已核准 intent…", systemImage: "arrow.triangle.2.circlepath")
                } else {
                    Label("讀取已核准 V2 intent（不執行）", systemImage: "doc.text.magnifyingglass")
                }
            }
            .buttonStyle(.bordered)
            .disabled(!store.canResolveTrustedExecutionIntent)

            Button {
                Task { await store.executeTrustedDirectiveForActiveCompanion() }
            } label: {
                if store.isExecutingTrustedDirective {
                    Label("正在重新驗證並送出 Execute…", systemImage: "arrow.triangle.2.circlepath")
                } else {
                    Label("明確執行已核准的原始碼修改", systemImage: "play.fill")
                }
            }
            .buttonStyle(.borderedProminent)
            .disabled(!store.canExecuteTrustedDirective)

            Text(store.trustedExecutionIntentStatus)
                .font(.caption)
                .foregroundStyle(.tertiary)
                .fixedSize(horizontal: false, vertical: true)

            Text("Admission、intent 讀取與 Execute 是三個分開的明確操作；啟動 Companion 不會執行 Codex。")
                .font(.caption)
                .foregroundStyle(.tertiary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

private struct ProductSummaryCard: View {
    let title: String
    let systemImage: String
    let value: String
    let detail: String

    var body: some View {
        StatusCard(title: title, systemImage: systemImage) {
            Text(value)
                .font(.title3.bold())
            Text(detail)
                .font(.callout)
                .foregroundStyle(.secondary)
        }
    }
}

private struct ProductReadinessCard: View {
    let snapshot: DesktopProductReadinessSnapshot
    let hasPendingEnrollmentApproval: Bool
    let primaryAction: () -> Void

    var body: some View {
        StatusCard(
            title: DesktopProductReadinessPresentation.title(
                for: snapshot,
                hasPendingEnrollmentApproval: hasPendingEnrollmentApproval,
            ),
            systemImage: snapshot.systemImage,
        ) {
            Text(DesktopProductReadinessPresentation.detail(
                for: snapshot,
                hasPendingEnrollmentApproval: hasPendingEnrollmentApproval,
            ))
            .font(.title3)
            .foregroundStyle(.primary)
            .fixedSize(horizontal: false, vertical: true)

            HStack(spacing: 12) {
                Button(DesktopProductReadinessPresentation.primaryActionTitle(
                    for: snapshot,
                    hasPendingEnrollmentApproval: hasPendingEnrollmentApproval,
                ), action: primaryAction)
                .buttonStyle(.borderedProminent)
                .disabled(DesktopProductReadinessPresentation.primaryActionDisabled(
                    for: snapshot,
                    hasPendingEnrollmentApproval: hasPendingEnrollmentApproval,
                ))
            }

            Divider()
            ReadinessSummaryRow(label: "專案", value: snapshot.repositorySummary)
            ReadinessSummaryRow(label: "ChatGPT", value: snapshot.chatGPTSummary)
        }
    }
}

private struct ReadinessSummaryRow: View {
    let label: String
    let value: String

    var body: some View {
        HStack {
            Text(label).foregroundStyle(.secondary)
            Spacer()
            Text(value)
                .fontWeight(.semibold)
                .multilineTextAlignment(.trailing)
        }
    }
}

struct ProjectManagementView: View {
    @ObservedObject var store: DesktopStore

    var body: some View {
        StatusCard(title: "專案與本機 Repo", systemImage: "folder.badge.gearshape") {
            HStack {
                Text("管理此 Mac 已加入的本機 Repository。")
                    .font(.callout)
                    .foregroundStyle(.secondary)
                Spacer(minLength: 4)
                Button {
                    store.addFolders()
                } label: {
                    Label("加入專案", systemImage: "folder.badge.plus")
                }
                .buttonStyle(.borderedProminent)
            }

            if store.configuration.roots.isEmpty {
                ContentUnavailableView(
                    "尚未加入專案",
                    systemImage: "folder.badge.questionmark",
                    description: Text("使用「加入專案」選擇本機 Git Repository。"),
                )
            } else {
                ForEach(store.configuration.roots) { root in
                    ProjectRow(root: root) {
                        store.selectedRootID = root.id
                        store.removeSelectedRoot()
                    }
                }
            }
        }
    }
}

private struct ProjectRow: View {
    let root: RepoRoot
    let remove: () -> Void

    var body: some View {
        HStack(spacing: 14) {
            Image(systemName: "folder.fill")
                .font(.title2)
                .foregroundStyle(.tint)
                .frame(width: 34)
            VStack(alignment: .leading, spacing: 4) {
                Text(root.alias).font(.headline)
                Text(root.path)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                Text("已加入")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            Button("移除", role: .destructive, action: remove)
                .buttonStyle(.borderless)
        }
        .padding(16)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14))
    }
}
