import SwiftUI

private enum DesktopSurface: Hashable {
    case home
    case projects
    case settings
    case advancedDiagnostics
}

struct ContentView: View {
    @ObservedObject var store: DesktopStore
    @State private var selectedSurface: DesktopSurface? = .home

    var body: some View {
        NavigationSplitView {
            SidebarView(selection: $selectedSurface)
        } detail: {
            switch selectedSurface ?? .home {
            case .home:
                HomeView(store: store)
            case .projects:
                ProjectsView(store: store)
            case .settings:
                SettingsView(
                    store: store,
                    openProjects: { selectedSurface = .projects },
                    openAdvancedDiagnostics: { selectedSurface = .advancedDiagnostics },
                )
            case .advancedDiagnostics:
                AdvancedDiagnosticsView(store: store)
            }
        }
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

private struct SidebarView: View {
    @Binding var selection: DesktopSurface?

    var body: some View {
        List(selection: $selection) {
            Section("PlanLoop") {
                NavigationLink(value: DesktopSurface.home) {
                    Label("總覽", systemImage: "house")
                }
                NavigationLink(value: DesktopSurface.projects) {
                    Label("專案", systemImage: "folder")
                }
                NavigationLink(value: DesktopSurface.settings) {
                    Label("設定", systemImage: "gearshape")
                }
            }
        }
        .listStyle(.sidebar)
        .navigationTitle("PlanLoop")
        .frame(minWidth: 250)
    }
}

struct HomeView: View {
    @ObservedObject var store: DesktopStore
    @ObservedObject private var identityLifecycleService: DesktopIdentityLifecycleService

    init(store: DesktopStore) {
        self.store = store
        _identityLifecycleService = ObservedObject(wrappedValue: store.identityLifecycleService)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                HStack(alignment: .firstTextBaseline) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("PlanLoop")
                            .font(.largeTitle.bold())
                        Text("你的本機開發入口")
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    Label(presentationTitle, systemImage: store.productReadiness.systemImage)
                        .foregroundStyle(readinessTint)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .background(.regularMaterial, in: Capsule())
                }

                OnboardingProgressCard(
                    snapshot: store.productReadiness,
                    hasPendingEnrollmentApproval: identityLifecycleService.hasPendingEnrollmentApproval,
                )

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

                HStack(alignment: .top, spacing: 16) {
                    ProductSummaryCard(
                        title: "此 Mac",
                        systemImage: "desktopcomputer",
                        value: identitySummary,
                        detail: "使用現有 Desktop 連線狀態",
                    )
                    ProductSummaryCard(
                        title: "ChatGPT",
                        systemImage: "bubble.left.and.bubble.right",
                        value: store.productReadiness.chatGPTSummary,
                        detail: "在 ChatGPT 完成連接與驗證",
                    )
                }

                ProductSummaryCard(
                    title: "專案",
                    systemImage: "folder",
                    value: store.productReadiness.repositorySummary,
                    detail: "專案資料只留在本機",
                )

                EngineeringWorkStatusCard(
                    readback: store.engineeringWorkStatus,
                    refresh: store.refreshEngineeringWorkStatus,
                )

                FreshSessionWorkContextDiscoveryCard(
                    state: store.freshSessionWorkContextDiscovery,
                    resolve: { workspaceId, repositoryId, projectRef in
                        store.resolveFreshSessionWorkContext(
                            workspaceId: workspaceId,
                            repositoryId: repositoryId,
                            projectRef: projectRef,
                        )
                    },
                )

                EngineeringHandoffCard(snapshot: store.engineeringHandoff)
            }
            .padding(28)
        }
        .background(.windowBackground)
        .onAppear {
            store.refreshProductReadiness()
            store.refreshEngineeringWorkStatus()
        }
    }

    private var presentationTitle: String {
        DesktopProductReadinessPresentation.title(
            for: store.productReadiness,
            hasPendingEnrollmentApproval: identityLifecycleService.hasPendingEnrollmentApproval,
        )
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

    private var readinessTint: Color {
        switch store.productReadiness.state {
        case .ready: return .green
        case .starting: return .orange
        case .degraded: return .red
        default: return .secondary
        }
    }
}

private struct EngineeringHandoffCard: View {
    let snapshot: EngineeringHandoffSnapshot

    var body: some View {
        StatusCard(title: "工程執行與交接（唯讀）", systemImage: "arrow.triangle.branch") {
            Text("這是既有 Goal／Repo readback 的時間與交接投影；不會建立第二套生命週期，也不會授權執行。")
                .font(.callout)
                .foregroundStyle(.secondary)

            HStack(alignment: .top, spacing: 16) {
                HandoffField(label: "目前狀態", value: snapshot.state)
                HandoffField(label: "下一步", value: snapshot.nextActor)
                HandoffField(label: "最後更新", value: snapshot.provenance.observedAtLabel)
            }

            HandoffField(label: "工作名稱", value: snapshot.goalIdentity)
            HandoffField(label: "判斷摘要", value: snapshot.summary)

            Divider()
            Text("Repo 執行")
                .font(.headline)
            HandoffField(label: "Repo", value: snapshot.execution.repositoryAlias)
            StatusLine(
                label: "執行資料",
                value: "\(snapshot.execution.repositoryExecutionState) · \(snapshot.execution.status.title)",
                tint: freshnessTint(snapshot.execution.status),
            )
            StatusLine(
                label: "涵蓋度",
                value: readbackCoverageLabel,
                tint: snapshot.execution.repositoryExecutionCoverage.truncated ? .orange : .secondary,
            )
            if let providerThread = snapshot.execution.providerThread {
                VStack(alignment: .leading, spacing: 3) {
                    Text(providerThread.objective ?? "目前 Goal 的 Provider Thread")
                        .font(.callout.weight(.semibold))
                    Text("Provider Thread · \(providerThread.providerThreadID)")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    StatusLine(label: "狀態", value: providerThread.lifecycleState, tint: freshnessTint(providerThread.status))
                }
            }
            ForEach(snapshot.execution.repositoryExecutions) { execution in
                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        Text(execution.objective ?? execution.goalRef)
                            .font(.callout.weight(.semibold))
                        Spacer()
                        StatusLine(label: "狀態", value: execution.lifecycleState, tint: freshnessTint(execution.status))
                    }
                    Text("Goal \(execution.goalRef) · Provider Thread \(execution.providerThreadID)")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    Text("觀察 \(execution.observedAt.map(localTimestamp) ?? "未證明") · 到期 \(execution.expiresAt.map(localTimestamp) ?? "未證明")")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
                .padding(.vertical, 4)
            }
            if snapshot.execution.chats.isEmpty {
                Text("Turn、進度與 elapsed time 未由既有 readback 證明")
                    .font(.callout)
                    .foregroundStyle(.secondary)
            } else {
                ForEach(snapshot.execution.chats) { chat in
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Text(chat.name).font(.callout.weight(.semibold))
                            Spacer()
                            Text(chat.progress.label).font(.caption.monospaced())
                        }
                        Text(chat.activeTurnName ?? "Turn 未證明")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
            }
            Text(snapshot.execution.notification)
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)

            DisclosureGroup("詳細 provenance") {
                HandoffField(label: "觀察者", value: snapshot.observationActor)
                HandoffField(label: "工程執行者", value: snapshot.engineeringActor)
                HandoffField(label: "Observed at", value: snapshot.provenance.observedAtLabel)
                HandoffField(label: "時區", value: snapshot.provenance.timeZoneIdentifier)
                HandoffField(label: "Freshness basis", value: snapshot.provenance.freshnessBasis)
                StatusLine(label: "Freshness", value: snapshot.provenance.freshness.title, tint: freshnessTint(snapshot.provenance.freshness))
            }
        }
    }

    private func freshnessTint(_ status: EngineeringReadbackStatus) -> Color {
        switch status {
        case .fresh: return .green
        case .partial, .stale: return .orange
        case .unavailable, .ambiguous: return .red
        case .notProven: return .secondary
        }
    }

    private func localTimestamp(_ date: Date) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.timeZone = TimeZone.current
        formatter.dateFormat = "yyyy-MM-dd HH:mm:ss ZZZZ"
        return formatter.string(from: date)
    }

    private var readbackCoverageLabel: String {
        let coverage = snapshot.execution.repositoryExecutionCoverage
        return "\(coverage.returnedCount) 筆 · \(coverage.completeness)\(coverage.truncated ? "（已截斷）" : "")"
    }
}

private struct HandoffField: View {
    let label: String
    let value: String

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(label)
                .font(.caption)
                .foregroundStyle(.secondary)
            Text(value)
                .font(.callout.weight(.semibold))
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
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

private struct FreshSessionWorkContextDiscoveryCard: View {
    let state: FreshSessionWorkContextDiscoveryState
    let resolve: (_ workspaceId: String?, _ repositoryId: String?, _ projectRef: String?) -> Void

    var body: some View {
        StatusCard(title: "新工作階段工作上下文（唯讀）", systemImage: "point.3.connected.trianglepath.dotted") {
            Text("解析目前 Cloud workspace、Repo 與 Intent 候選；不會建立 Intent、重綁 session 或授權執行。")
                .font(.callout)
                .foregroundStyle(.secondary)

            HStack(alignment: .firstTextBaseline) {
                Text(state.title)
                    .font(.headline)
                Spacer()
                Button("重新解析") { resolve(nil, nil, nil) }
                    .buttonStyle(.bordered)
                    .disabled({
                        if case .loading = state { return true }
                        return false
                    }())
            }

            switch state {
            case .idle:
                Text("尚未向 Cloud 讀取新工作階段候選。")
                    .foregroundStyle(.secondary)
            case .loading:
                ProgressView("正在取得唯讀候選…")
            case .unavailable(let message):
                Text(message)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            case .loaded(let readback):
                discoveryReadback(readback)
            }
        }
    }

    @ViewBuilder
    private func discoveryReadback(
        _ readback: FreshSessionWorkContextDiscoveryCloudReadback,
    ) -> some View {
        StatusLine(
            label: "身分解析",
            value: readback.identityResolution,
            tint: readback.identityResolution == "NEW_ONLY" || readback.identityResolution == "OLD_ONLY" ? .green : .orange,
        )
        StatusLine(
            label: "Workspace",
            value: "\(readback.workspaceResolution) · \(readback.workspaceCandidates.count) 個候選 · \(readback.workspaceScopeCompleteness)",
            tint: readback.workspaceResolution == "AUTO_BOUND_SINGLE_WORKSPACE" || readback.workspaceResolution == "EXPLICIT_WORKSPACE_SELECTED" ? .green : .orange,
        )
        if (readback.workspaceResolution == "AMBIGUOUS_WORKSPACES" || readback.workspaceResolution == "WORKSPACE_SELECTION_UNRESOLVED") && !readback.workspaceCandidates.isEmpty {
            Menu("選擇 Workspace") {
                ForEach(readback.workspaceCandidates, id: \.workspaceId) { candidate in
                    Button(candidate.displayName ?? candidate.workspaceId) {
                        resolve(candidate.workspaceId, nil, nil)
                    }
                }
            }
            .buttonStyle(.bordered)
        }
        StatusLine(
            label: "Repo",
            value: "\(readback.repositoryResolution) · \(readback.repositoryCandidates.count) 個候選 · \(readback.repositoryScopeCompleteness)",
            tint: readback.repositoryResolution == "AUTO_BOUND_SINGLE_REPOSITORY" || readback.repositoryResolution == "EXPLICIT_REPOSITORY_SELECTED" ? .green : .orange,
        )
        if (readback.repositoryResolution == "AMBIGUOUS_REPOSITORIES" || readback.repositoryResolution == "REPOSITORY_SELECTION_UNRESOLVED"), let selectedWorkspaceId = readback.selectedWorkspaceId, !readback.repositoryCandidates.isEmpty {
            Menu("選擇 Repo") {
                ForEach(readback.repositoryCandidates, id: \.repositoryId) { candidate in
                    Button(candidate.displayName) {
                        resolve(selectedWorkspaceId, candidate.repositoryId, nil)
                    }
                }
            }
            .buttonStyle(.bordered)
        }
        StatusLine(
            label: "Intent",
            value: "\(readback.intentResolution) · \(readback.candidates.count) 個候選 · \(readback.intentScopeCompleteness)",
            tint: readback.intentResolution == "AUTO_BOUND_SINGLE_INTENT" ? .green : .orange,
        )
        if readback.intentResolution == "AMBIGUOUS_INTENTS" {
            Menu("選擇 Intent") {
                ForEach(readback.candidates, id: \.intentId) { candidate in
                    Button(candidate.intentId) {
                        resolve(readback.selectedWorkspaceId, readback.selectedRepositoryId, candidate.intentId)
                    }
                }
            }
            .buttonStyle(.bordered)
        }
        if let selectedWorkspaceId = readback.selectedWorkspaceId {
            Text("已解析 Workspace：\(selectedWorkspaceId)")
                .font(.caption)
                .foregroundStyle(.secondary)
        }
        if let selectedIntentId = readback.selectedIntentId {
            Text("已解析 Intent：\(selectedIntentId)")
                .font(.caption)
                .foregroundStyle(.secondary)
        }
        if let selectedRepositoryId = readback.selectedRepositoryId {
            Text("已解析 Repo：\(selectedRepositoryId)")
                .font(.caption)
                .foregroundStyle(.secondary)
        }
        if !readback.conflicts.isEmpty {
            Text("需要明確處理：\(readback.conflicts.joined(separator: "、"))")
                .font(.caption)
                .foregroundStyle(.orange)
                .fixedSize(horizontal: false, vertical: true)
        }
        HandoffField(label: "Observed at", value: readback.observedAt)
        HandoffField(label: "執行授權", value: readback.executionAuthorized ? "不安全：不應出現" : "未授權（正確）")
    }
}

private struct OnboardingProgressCard: View {
    let snapshot: DesktopProductReadinessSnapshot
    let hasPendingEnrollmentApproval: Bool

    private var currentStep: DesktopOnboardingStep {
        DesktopOnboardingProgress.currentStep(
            for: snapshot,
            hasPendingEnrollmentApproval: hasPendingEnrollmentApproval,
        )
    }

    var body: some View {
        StatusCard(title: "開始使用", systemImage: "list.number") {
            HStack(alignment: .top, spacing: 8) {
                ForEach(DesktopOnboardingStep.allCases, id: \.self) { step in
                    HStack(spacing: 8) {
                        Image(systemName: step.rawValue < currentStep.rawValue ? "checkmark.circle.fill" : "\(step.rawValue).circle")
                            .foregroundStyle(step.rawValue <= currentStep.rawValue ? Color.accentColor : Color.secondary)
                        Text(step.title)
                            .font(.callout.weight(step == currentStep ? .semibold : .regular))
                            .foregroundStyle(step.rawValue <= currentStep.rawValue ? .primary : .secondary)
                            .fixedSize()
                    }
                    if step != DesktopOnboardingStep.allCases.last {
                        Image(systemName: "chevron.right")
                            .font(.caption)
                            .foregroundStyle(.tertiary)
                            .padding(.horizontal, 2)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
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

struct ProjectsView: View {
    @ObservedObject var store: DesktopStore

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            HStack(alignment: .firstTextBaseline) {
                VStack(alignment: .leading, spacing: 6) {
                    Text("專案")
                        .font(.largeTitle.bold())
                    Text("管理已加入這台 Mac 的本機專案。")
                        .foregroundStyle(.secondary)
                }
                Spacer()
                Button {
                    store.addFolders()
                } label: {
                    Label("加入專案", systemImage: "folder.badge.plus")
                }
                .buttonStyle(.borderedProminent)
            }

            if !store.configuration.roots.isEmpty {
                Text("\(store.configuration.roots.count) 個專案")
                    .font(.callout.weight(.semibold))
                    .foregroundStyle(.secondary)
            }

            if store.configuration.roots.isEmpty {
                ContentUnavailableView(
                    "尚未加入專案",
                    systemImage: "folder.badge.questionmark",
                    description: Text("使用「加入專案」選擇本機 Git Repo。"),
                )
            } else {
                ScrollView {
                    LazyVStack(spacing: 12) {
                        ForEach(store.configuration.roots) { root in
                            ProjectRow(root: root) {
                                store.selectedRootID = root.id
                                store.removeSelectedRoot()
                            }
                        }
                    }
                }
            }
            Spacer()
        }
        .padding(28)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.windowBackground)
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
