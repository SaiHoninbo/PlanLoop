import SwiftUI

/// These presenters deliberately expose the same explicit confirmations that
/// were previously reachable from the full workspace.
struct MaterialApprovalCardView: View {
    @ObservedObject var store: DesktopStore
    let event: PendingMaterialOperationEvent
    @State private var showTechnicalDetails = false

    private var card: MaterialApprovalCard { event.card }
    private var isApproving: Bool { store.materialApprovalState == .approving }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label("需要你的批准", systemImage: "checkmark.shield")
                .font(.headline)
                .foregroundStyle(.tint)
            Text(card.title).font(.title3.weight(.semibold))
            Text(card.purpose)
                .font(.callout)
                .fixedSize(horizontal: false, vertical: true)

            VStack(alignment: .leading, spacing: 8) {
                ApprovalImpactRow(label: "影響", value: card.impact)
                ApprovalImpactRow(label: "作用目標", value: card.target)
                ApprovalImpactRow(label: "範圍", value: card.scope)
                ApprovalImpactRow(label: "服務中斷", value: card.interruption)
                ApprovalImpactRow(label: "復原方式", value: card.reversibility)
                ApprovalImpactRow(label: "有效時間", value: card.duration)
            }
            .padding(10)
            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 10))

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
                .padding(.top, 7)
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
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
    }
}

private struct ApprovalImpactRow: View {
    let label: String
    let value: String

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(label)
                .foregroundStyle(.secondary)
                .frame(width: 66, alignment: .leading)
            Text(value)
                .fixedSize(horizontal: false, vertical: true)
        }
        .font(.caption)
    }
}

private struct TechnicalDetailRow: View {
    let label: String
    let value: String

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
            Text(value)
                .font(.caption2.monospaced())
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

struct GenesisAdmissionConfirmationView: View {
    @ObservedObject var store: DesktopStore
    let pending: PendingGenesisAdmission

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("確認建立第一個 Goal").font(.headline)
            Text("Repo：\(pending.intent.repositoryClaim.repositoryAlias)").font(.subheadline.weight(.semibold))
            Text("Goal：\(pending.intent.goalRef)").font(.subheadline.weight(.semibold))
            Text("Branch：\(pending.intent.repositoryClaim.branch)").font(.caption)
            Text("Inherited HEAD：\(pending.intent.repositoryClaim.inheritedHead)")
                .font(.caption2.monospaced()).textSelection(.enabled)
            Text("Inherited status digest：\(pending.intent.repositoryClaim.inheritedStatusDigest)")
                .font(.caption2.monospaced()).textSelection(.enabled)
            if let authorityRevision = store.identityLifecycleService.currentAuthority?.authorityRevision {
                Text("Current authority revision：\(authorityRevision)").font(.caption)
            } else {
                Text("Current authority revision：尚未取得").font(.caption)
            }
            Text(pending.intent.goalContractPayload.objective)
                .font(.callout)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            Text("資料來自 ChatGPT 的非權威 intent。確認後 Desktop 會重新讀取 Repo status、location 與 active Cloud authority；任何不一致都會 fail closed。")
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            Text("intent digest：\(pending.intentDigest)")
                .font(.caption2.monospaced()).textSelection(.enabled)

            HStack {
                Button("取消") { store.cancelPendingGenesisAdmission() }
                Spacer()
                Button("確認並建立第一個 Goal") { store.confirmPendingGenesisAdmission() }
                    .buttonStyle(.borderedProminent)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
    }
}

struct RepositoryAliasConfirmationView: View {
    @ObservedObject var store: DesktopStore
    let selection: DesktopStore.PendingRepositorySelection
    @State private var selectedAlias = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("加入專案").font(.headline)
            Text(selection.displayName).font(.subheadline.weight(.semibold))
            Text(selection.path)
                .font(.caption2).foregroundStyle(.secondary).textSelection(.enabled)
            Text("請明確選擇 PlanLoop 專案名稱；資料夾名稱不會自動成為專案識別。")
                .font(.caption).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            Picker("專案名稱", selection: $selectedAlias) {
                Text("請選擇…").tag("")
                ForEach(store.availableRepositoryAliases, id: \.self) { alias in
                    Text(alias).tag(alias)
                }
            }
            HStack {
                Button("取消") { store.cancelCurrentRepositorySelection() }
                Spacer()
                Button("加入專案") { store.confirmCurrentRepositorySelection(alias: selectedAlias) }
                    .buttonStyle(.borderedProminent)
                    .disabled(selectedAlias.isEmpty)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
    }
}

struct ExecutionAdmissionView: View {
    @ObservedObject var store: DesktopStore
    @State private var trustedExecutionPathDraft = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(store.executionAdmissionStatus)
                .font(.caption).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)

            if let admission = store.acceptedExecutionAdmission {
                Text("Run \(admission.writerLease.executionRunId)")
                    .font(.caption2.monospaced()).textSelection(.enabled)
                Text("Scope \(admission.writerLease.scopeDigest)")
                    .font(.caption2.monospaced()).textSelection(.enabled)

                DisclosureGroup("本次最小路徑範圍（\(store.selectedTrustedExecutionPaths.count)）") {
                    if store.trustedExecutionPathCandidates.isEmpty {
                        Text("目前 WriterLease 沒有可選路徑。")
                            .font(.caption).foregroundStyle(.secondary)
                    } else {
                        ScrollView {
                            LazyVStack(alignment: .leading, spacing: 5) {
                                ForEach(store.trustedExecutionPathCandidates, id: \.self) { path in
                                    Toggle(isOn: Binding(
                                        get: { store.selectedTrustedExecutionPaths.contains(path) },
                                        set: { store.setTrustedExecutionPath(path, selected: $0) },
                                    )) {
                                        Text(path).font(.caption2.monospaced()).textSelection(.enabled)
                                    }
                                    .toggleStyle(.checkbox)
                                    .disabled(store.isAutomaticExecutionScopeBound)
                                }
                            }
                        }
                        .frame(maxHeight: 120)
                        VStack(alignment: .leading, spacing: 6) {
                            TextField("新增本次檔案路徑", text: $trustedExecutionPathDraft)
                                .textFieldStyle(.roundedBorder)
                            Button("加入最小範圍") {
                                if store.addTrustedExecutionPath(trustedExecutionPathDraft) {
                                    trustedExecutionPathDraft = ""
                                }
                            }
                            .disabled(trustedExecutionPathDraft.isEmpty)
                        }
                    }
                    Text("路徑只會縮小本次 Cloud intent 的 requested paths，不會修改 WriterLease 核准範圍。")
                        .font(.caption2).foregroundStyle(.tertiary)
                }
            }

            if let action = store.trustedExecutionIntentAction {
                Text("Cloud 核准動作：\(action)").font(.caption2)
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
                .font(.caption2).foregroundStyle(.tertiary)
                .fixedSize(horizontal: false, vertical: true)
            Text("Admission、intent 讀取與 Execute 是分開的明確操作；Companion 啟動不會執行 Codex。")
                .font(.caption2).foregroundStyle(.tertiary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}
