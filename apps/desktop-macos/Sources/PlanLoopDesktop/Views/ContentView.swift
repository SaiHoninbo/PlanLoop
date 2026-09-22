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
