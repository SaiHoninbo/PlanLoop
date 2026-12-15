import AppKit
import Combine
import CryptoKit
import Foundation

struct DesktopBuildIdentity: Equatable, Sendable {
    let sourceCommit: String
    let sourceTree: String

    init?(runtimeManifestData: Data) {
        guard let manifest = (try? JSONSerialization.jsonObject(with: runtimeManifestData)) as? [String: Any],
              manifest["manifest_version"] as? Int == 1,
              let desktop = manifest["desktop"] as? [String: Any],
              Set(desktop.keys) == Set(["source_commit", "source_tree"]),
              let sourceCommit = desktop["source_commit"] as? String,
              let sourceTree = desktop["source_tree"] as? String,
              Self.isGitObjectID(sourceCommit),
              Self.isGitObjectID(sourceTree) else {
            return nil
        }

        self.sourceCommit = sourceCommit
        self.sourceTree = sourceTree
    }

    private static func isGitObjectID(_ value: String) -> Bool {
        value.range(of: "^[a-f0-9]{40}$", options: .regularExpression) != nil
    }
}

@MainActor
final class DesktopStore: ObservableObject {
    private struct ValidatedExternalDurableCustodyComposition: Sendable {
        let terminalContext: DesktopVerifiedTerminalExecutionContext
        let acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback
        let facts: ValidatedUnsignedGoalGitCustodyObservationV1
        let admission: CloudVerifiedExternalDurableEscrowAdmissionV1

        var isValid: Bool {
            terminalContext.isValid && admission.authorizes(
                facts: facts.facts,
                acceptedAuthority: acceptedAuthority,
                terminalContext: terminalContext,
            )
        }
    }

    struct PendingRepositorySelection: Identifiable, Equatable {
        let id: UUID
        let path: String
        let displayName: String

        init(id: UUID = UUID(), path: String) {
            self.id = id
            self.path = path
            self.displayName = URL(fileURLWithPath: path).lastPathComponent
        }
    }

    /// Product aliases that can be explicitly confirmed in PlanLoop Desktop.
    /// Legacy `desktop_control` bindings are retired; persisted records are
    /// removed by `loadConfiguration(from:)` without touching their folders.
    static let requiredRepositoryAliases = ["planloop", "idin_pm"]

    enum RepositoryIdentityError: LocalizedError, Equatable {
        case pathIsNotDirectory(String)
        case repositoryPathIsSymlink
        case gitCommandFailed(String)
        case missingRemoteIdentity
        case invalidRemoteIdentity(String)
        case missingDefaultBranch
        case invalidDefaultBranch(String)
        case invalidRepositoryAlias
        case repositoryAliasNotRequired
        case duplicateRepositoryAlias
        case duplicateRepositoryPath
        case duplicateRepositoryFilesystemIdentity
        case duplicateRepositoryRemote

        var errorDescription: String? {
            switch self {
            case let .pathIsNotDirectory(path):
                return "本機 Repo 路徑不是有效目錄：\(path)"
            case .repositoryPathIsSymlink:
                return "Repo 路徑不得經過 symlink；請選擇實際 checkout 目錄"
            case let .gitCommandFailed(command):
                return "無法讀取 Git Repo identity（\(command)）"
            case .missingRemoteIdentity:
                return "Repo 缺少 origin remote identity；未保存為可用 Repo"
            case .invalidRemoteIdentity:
                return "Repo remote identity 不受支援、含 credential，或格式無效"
            case .missingDefaultBranch:
                return "Repo 缺少 default branch；未保存為可用 Repo"
            case let .invalidDefaultBranch(branch):
                return "Repo default branch 格式無效：\(branch)"
            case .invalidRepositoryAlias:
                return "Repo alias 必須是 1–64 字元的小寫 canonical alias"
            case .repositoryAliasNotRequired:
                return "Repo alias 必須從 planloop、idin_pm 中明確選擇"
            case .duplicateRepositoryAlias:
                return "Repo alias 已被使用；未保存重複 authority"
            case .duplicateRepositoryPath:
                return "同一個 Repo 路徑已加入；未保存重複 authority"
            case .duplicateRepositoryFilesystemIdentity:
                return "同一個實體 Repo 已由其他 alias 使用；未保存重複 authority"
            case .duplicateRepositoryRemote:
                return "同一個 Git remote 已由其他 alias 使用；未保存重複 authority"
            }
        }
    }

    @Published var configuration: DesktopConfiguration {
        didSet {
            saveConfiguration()
            authorityBrokerService.reconfigure(configuration)
            refreshProductReadiness()
        }
    }
    @Published var selectedRootID: UUID?
    @Published private(set) var pendingRepositorySelections: [PendingRepositorySelection] = []
    @Published private(set) var mcpCompatibilityState: MCPCompatibilityState = .unknown
    @Published private(set) var desktopBuildIdentity: DesktopBuildIdentity?
    @Published private(set) var productReadiness: DesktopProductReadinessSnapshot = .empty
    @Published private(set) var engineeringWorkStatus: EngineeringWorkStatusReadback = .empty
    @Published private(set) var isReviewingDispatchedRun = false
    @Published private(set) var dispatchedRunReviewMessage: String?
    @Published private(set) var candidateVerifierStatus = "等待具備正式驗證契約與產品 runtime 的 exact candidate。"
    private(set) var candidateVerifierResults: [CandidateBoundVerifierProductResultV1] = []
    private(set) var candidateIntegrityEvidenceReceipts: [CandidateIntegrityEvidenceCloudReceiptV1] = []
    private var pendingCandidateIntegrityEvidence = CandidateIntegrityEvidencePendingV1()
    private var candidateIntegritySubmissionContexts: [String: (DesktopVerifiedTerminalExecutionContext, RepoRoot)] = [:]
    private var isSubmittingCandidateIntegrityEvidence = false
    private let candidateBoundVerifierProduct = CandidateBoundVerifierProductV1()
    private var candidateVerifierTask: Task<Void, Never>?
    private var pendingCandidateVerifierContexts = CandidateVerifierPendingContextsV1()
    @Published private(set) var pendingGenesisAdmission: PendingGenesisAdmission? = nil
    @Published private(set) var isConfirmingGenesisAdmission = false
    @Published private(set) var genesisAdmissionFeedback: String?
    private var attemptedAutomaticHandoffGoalID: String?
    @Published private(set) var pendingMaterialOperation: PendingMaterialOperationEvent? = nil
    @Published private(set) var materialApprovalState: MaterialApprovalUIState = .idle
    @Published private(set) var materialAuthorizationReadback: MaterialAuthorizationReadback? = nil
    @Published private(set) var materialAuthorizationEvent: PendingMaterialOperationEvent? = nil
    @Published private(set) var isRequestingExecutionAdmission = false
    @Published private(set) var executionAdmissionStatus = "等待目前 Companion owner binding。"
    @Published private(set) var acceptedExecutionAdmission: DesktopExecutionAdmissionBinding? {
        didSet {
            guard oldValue != acceptedExecutionAdmission else { return }
            trustedExecutionIntent = nil
            selectedTrustedExecutionPaths = []
            trustedExecutionIntentStatus = "Admission 已改變或清除；等待目前有效的 Cloud admission。"
        }
    }
    @Published private(set) var isResolvingTrustedExecutionIntent = false
    @Published private(set) var pendingInitialExecutionScope: EngineeringExecutionJobClaim?
    @Published private(set) var isApprovingInitialExecutionScope = false
    @Published private(set) var isExecutingTrustedDirective = false
    @Published private(set) var selectedTrustedExecutionPaths: Set<String> = []
    @Published private(set) var trustedExecutionIntentStatus = "等待有效且已確認的 execution admission。"
    @Published private(set) var custodyObservationStatus = "等待 completed Job 的 terminal facts。"
    @Published var notice: String = ""

    let runtimeService: PlanLoopRuntimeService
    let tunnelService: CloudflareTunnelService
    let authorityBrokerService: AuthorityBrokerService
    let identityLifecycleService: DesktopIdentityLifecycleService
    let googleAccountAuthorizationService: GoogleAccountAuthorizationService
    let mcpCompatibilityService: MCPCompatibilityService
    let chatGPTReadbackIngress: ChatGPTReadbackIngress
    let materialApprovalAdapter: any MaterialApprovalAuthoritativeAdapter

    private let configurationURL: URL
    private let custodyReadbackURL: URL
    private let ownerCapabilitySocketPath: URL
    private let managedCompanionWorkspaceRoot: ManagedCompanionWorkspaceRoot
    private let runtimeLaunchMode: DesktopRuntimeLaunchMode
    let onboardingReceiptStore: ChatGPTOnboardingReceiptStore
    private(set) var onboardingReceipt: ChatGPTOnboardingReceipt?
    private var readinessCancellables = Set<AnyCancellable>()
    private let genesisDeepLinkReceiver = GenesisAdmissionDeepLinkReceiver()
    private var managedEndpointIdentity: String?
    /// A confirmed repository target stays in memory until Cloud's fresh
    /// declaration readback proves the exact existing logical repository.
    private var pendingPlanloopRebindRoot: RepoRoot?
    private var pendingPlanloopRebindCloudLocationConfirmed = false
    private var pendingPlanloopRebindLocationWasPersisted = false
    private var isStartingConfirmedRepositoryRebind = false
    private var pendingCompanionOwnerBinding: DesktopCompanionOwnerBinding?
    private(set) var activeCompanionOwnerBinding: DesktopCompanionOwnerBinding?
    private var pendingCompanionExecutionAdmission: DesktopExecutionAdmissionBinding?
    private var automaticExecutionDispatchInProgress = false
    private var automaticExecutionJobId: String?
    private var automaticClaimedJob: EngineeringExecutionJobClaim?
    private var automaticExecutionRequestedPaths: [String]?
    private var automaticExecutionRetryHold = DesktopAutomaticExecutionRetryHold()
    private var automaticallyDispatchedExecutionJobIds = Set<String>()
    /// Cloud-authenticated projection is process-memory only. It is not yet
    /// sent to the construction-only child or treated as an executed directive.
    private var trustedExecutionIntent: DesktopTrustedExecutionIntentReadback?
    private var executionAdmissionExpiryTask: Task<Void, Never>?
    private var pendingGoalGitCustodyReadbacks: [DesktopPendingGoalGitCustodyReadback] = []
    private let goalGitCustodyPushAuthorityConsumption = GoalGitCustodyPushAuthorityConsumptionV1()
    private var pmAcceptanceReadbackDecisions: [String: String] = [:]
    /// Process-memory projection of the exact Cloud escrow authority readback.
    /// It contains metadata only and is deliberately not persisted as proof of
    /// external durability or custody completion.
    private var acceptedCandidateEscrowAuthorityReadbacks: [String: AcceptedCandidateEscrowAuthorityReadback] = [:]
    /// Process-memory only. Unsigned custody facts are recomputed from the
    /// bounded retained context and exact readbacks; they are never persisted.
    private var validatedUnsignedGoalGitCustodyFacts: [String: ValidatedUnsignedGoalGitCustodyObservationV1] = [:]
    /// Process-memory only exact join of the authenticated 0032 admission,
    /// 0031 accepted candidate authority, unsigned facts and retained terminal
    /// context. The custody caller may sign and submit only while this join and
    /// the current Desktop authority still match.
    private var validatedExternalDurableCustodyCompositions: [String: ValidatedExternalDurableCustodyComposition] = [:]
    /// Cloud-issued push authority is a short-lived opaque in-memory value.
    /// It is never encoded into the pending custody queue or written to disk.
    private var processGoalGitCustodyPushAuthorities: [String: CloudVerifiedGoalGitCustodyPushAuthorityV1] = [:]
    private var isRefreshingCustodyPmAcceptance = false
    private(set) var writerLeaseCustodyReadback: DesktopWriterLeaseCustodyReadback?
    private var ownerCapabilitySocketAdapter: OwnerCapabilitySocketAdapter?

    init(
        runtimeService: PlanLoopRuntimeService? = nil,
        tunnelService: CloudflareTunnelService? = nil,
        authorityBrokerService: AuthorityBrokerService? = nil,
        identityLifecycleService: DesktopIdentityLifecycleService? = nil,
        googleAccountAuthorizationService: GoogleAccountAuthorizationService? = nil,
        mcpCompatibilityService: MCPCompatibilityService? = nil,
        chatGPTReadbackIngress: ChatGPTReadbackIngress? = nil,
        materialApprovalAdapter: (any MaterialApprovalAuthoritativeAdapter)? = nil,
        configurationURL: URL? = nil,
        onboardingReceiptStore: ChatGPTOnboardingReceiptStore? = nil,
        ownerCapabilitySocketPath: URL? = nil,
        managedCompanionWorkspaceRoot: ManagedCompanionWorkspaceRoot? = nil,
        runtimeLaunchMode: DesktopRuntimeLaunchMode = .standard,
    ) {
        self.runtimeService = runtimeService ?? PlanLoopRuntimeService()
        self.tunnelService = tunnelService ?? CloudflareTunnelService()
        self.authorityBrokerService = authorityBrokerService ?? AuthorityBrokerService()
        self.runtimeLaunchMode = runtimeLaunchMode
        let resolvedIdentityLifecycleService = identityLifecycleService ?? DesktopIdentityLifecycleService(
            managedRuntimeStore: ManagedMCPRuntimeConfigurationStore(),
            runtimeLaunchMode: runtimeLaunchMode,
        )
        self.identityLifecycleService = resolvedIdentityLifecycleService
        self.googleAccountAuthorizationService = googleAccountAuthorizationService ?? GoogleAccountAuthorizationService()
        self.mcpCompatibilityService = mcpCompatibilityService ?? MCPCompatibilityService()
        self.chatGPTReadbackIngress = chatGPTReadbackIngress ?? ChatGPTReadbackIngress()
        self.materialApprovalAdapter = materialApprovalAdapter ?? resolvedIdentityLifecycleService
        self.managedCompanionWorkspaceRoot = managedCompanionWorkspaceRoot ?? ManagedCompanionWorkspaceRoot()
        let directory = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("PlanLoop Desktop", isDirectory: true)
        let resolvedConfigurationURL = configurationURL ?? directory.appendingPathComponent("configuration.json")
        self.configurationURL = resolvedConfigurationURL
        self.custodyReadbackURL = resolvedConfigurationURL.deletingLastPathComponent()
            .appendingPathComponent("pending-goal-git-custody-readbacks-v1.json")
        self.ownerCapabilitySocketPath = ownerCapabilitySocketPath ?? OwnerCapabilitySocketAdapter.defaultSocketPath()
        self.onboardingReceiptStore = onboardingReceiptStore ?? ChatGPTOnboardingReceiptStore()
        self.configuration = Self.loadConfiguration(from: resolvedConfigurationURL)
        self.selectedRootID = configuration.roots.first?.id
        self.pendingGoalGitCustodyReadbacks = Self.loadPendingGoalGitCustodyReadbacks(from: custodyReadbackURL)
        if !pendingGoalGitCustodyReadbacks.isEmpty {
            self.custodyObservationStatus = "已恢復受限 terminal context；等待同一 Workspace 的 PM acceptance 唯讀回讀。"
        }
        self.onboardingReceipt = self.onboardingReceiptStore.load()
        self.chatGPTReadbackIngress.onObservation = { [weak self] observation in
            self?.consumeChatGPTReadback(observation)
        }
        refreshMCPCompatibility()
        self.identityLifecycleService.onAuthorityChanged = { [weak self] authority in
            self?.applyIdentityAuthority(authority)
        }
        self.identityLifecycleService.onRepositoryRebindReadback = { [weak self] binding in
            guard let self else { return }
            try self.persistPendingPlanloopRebindAfterCloudReadback(binding)
        }
        self.identityLifecycleService.onManagedTransportBootstrapReady = { [weak self] bootstrap in
            self?.tunnelService.prepareManagedTransportBootstrap(bootstrap)
        }
        self.identityLifecycleService.onReadonlyCapabilityGrantAvailable = { [weak self] in
            self?.startOwnerCapabilitySocketIfReady()
        }
        let goalRuntime = self.runtimeService
        self.identityLifecycleService.readBoundProviderGoal = { cloudGoalId, providerGoalId in
            try await goalRuntime.readActiveCodexGoal(cloudGoalId: cloudGoalId, providerGoalId: providerGoalId)
        }
        self.identityLifecycleService.readUnstartedWriterProof = { job, observation in
            try await goalRuntime.readUnstartedWriterProof(job: job, observation: observation)
        }
        self.identityLifecycleService.onHeartbeat = { [weak self] in
            self?.resumeApprovedFirstWorkIfNeeded()
            self?.scheduleAutomaticExecutionJobPoll()
        }
        observeReadinessDependencies()
        refreshProductReadiness()
        refreshEngineeringWorkStatus()
    }

    /// Accept only an authoritative pending-operation event. This is a UI
    /// projection boundary; it does not grant authority or create a grant.
    func receivePendingMaterialOperation(_ event: PendingMaterialOperationEvent) {
        guard event.source == .cloudAuthoritative else {
            materialApprovalState = .failed(MaterialApprovalContractError.eventNotAuthoritative.localizedDescription)
            return
        }
        guard let expiresAt = OwnerCapabilityProtocolV1DateFormatter.parse(event.expiresAt), expiresAt > Date() else {
            pendingMaterialOperation = nil
            materialApprovalState = .failed(MaterialApprovalContractError.requestExpired.localizedDescription)
            return
        }
        pendingMaterialOperation = event
        materialAuthorizationEvent = event
        materialApprovalState = .pending
        materialAuthorizationReadback = nil
    }

    func refreshPendingMaterialOperations() async {
        guard materialApprovalState != .approving else { return }
        pendingMaterialOperation = nil
        materialAuthorizationEvent = nil
        materialAuthorizationReadback = nil
        materialApprovalState = .idle
        do {
            let events = try await materialApprovalAdapter.listPendingMaterialOperations()
            guard events.count <= 1 else {
                materialApprovalState = .failed("Cloud 回傳多筆同時待核准操作；保持 fail closed。")
                return
            }
            guard let event = events.first else {
                return
            }
            if let readback = try await materialApprovalAdapter.readMaterialAuthorization(for: event) {
                guard readback.matches(event) else {
                    pendingMaterialOperation = event
                    materialAuthorizationEvent = event
                    materialApprovalState = .failed(MaterialApprovalContractError.readbackMismatch.localizedDescription)
                    return
                }
                materialAuthorizationEvent = event
                materialAuthorizationReadback = readback
                if readback.isReusable() {
                    pendingMaterialOperation = nil
                    materialApprovalState = .approved
                    notice = "已恢復同一個 Cloud exact material approval；不需要重複核准。"
                } else {
                    pendingMaterialOperation = nil
                    materialApprovalState = .failed("Cloud 授權已終止或到期；請建立新的 exact operation request。")
                }
            } else {
                receivePendingMaterialOperation(event)
            }
        } catch {
            materialApprovalState = .failed(error.localizedDescription)
        }
    }

    func requestMaterialOperation(_ proposal: MaterialOperationProposal) async {
        guard pendingMaterialOperation == nil,
              materialApprovalState != .approving else { return }
        materialApprovalState = .approving
        do {
            let event = try await materialApprovalAdapter.requestMaterialOperation(proposal)
            receivePendingMaterialOperation(event)
            notice = "Cloud 已建立這項待核准操作；尚未授予執行權。"
        } catch {
            materialApprovalState = .failed(error.localizedDescription)
            notice = "Cloud 未建立待核准操作：\(error.localizedDescription)"
        }
    }

    func revokeMaterialAuthorization(reason: String) async {
        guard let event = materialAuthorizationEvent,
              materialAuthorizationReadback?.status == .active else { return }
        materialApprovalState = .approving
        do {
            let revoked = try await materialApprovalAdapter.revokeMaterialAuthorization(for: event, reason: reason)
            guard revoked.matches(event), revoked.status == .revoked else {
                throw MaterialApprovalContractError.readbackMismatch
            }
            materialAuthorizationReadback = revoked
            materialApprovalState = .idle
            notice = "Cloud 已撤銷這項尚未消耗的 material authorization。"
        } catch {
            materialApprovalState = .failed(error.localizedDescription)
            notice = "Cloud 未撤銷 material authorization：\(error.localizedDescription)"
        }
    }

    /// Reconcile a pending event against the existing authoritative grant.
    /// A reusable exact grant dismisses the card; any mismatch leaves the card
    /// pending so the user can make a new material decision.
    func restoreMaterialApproval(for event: PendingMaterialOperationEvent) async {
        do {
            let readback = try await materialApprovalAdapter.readMaterialAuthorization(for: event)
            guard let readback else {
                receivePendingMaterialOperation(event)
                return
            }
            guard readback.matches(event) else {
                receivePendingMaterialOperation(event)
                materialApprovalState = .failed(MaterialApprovalContractError.readbackMismatch.localizedDescription)
                return
            }
            materialAuthorizationReadback = readback
            materialAuthorizationEvent = event
            if readback.isReusable() {
                pendingMaterialOperation = nil
                materialApprovalState = .approved
                notice = "已重用這個 exact material approval；不需要再次核准。"
            } else {
                receivePendingMaterialOperation(event)
                materialApprovalState = .pending
            }
        } catch {
            receivePendingMaterialOperation(event)
            materialApprovalState = .failed(error.localizedDescription)
        }
    }

    func cancelPendingMaterialOperation() async {
        guard let event = pendingMaterialOperation else { return }
        materialApprovalState = .approving
        do {
            try await materialApprovalAdapter.cancelMaterialOperation(event)
            pendingMaterialOperation = nil
            materialApprovalState = .idle
            notice = "已在 Cloud 取消這項待核准操作；未建立 authorization。"
        } catch {
            materialApprovalState = .failed(error.localizedDescription)
            notice = "Cloud 未取消待核准操作：\(error.localizedDescription)"
        }
    }

    /// Submit exactly one card decision to the authoritative adapter, then
    /// require an exact durable readback before dismissing the card.
    func approvePendingMaterialOperation() async {
        guard let event = pendingMaterialOperation else { return }
        materialApprovalState = .approving
        do {
            let approved = try await materialApprovalAdapter.approveMaterialOperation(event)
            guard approved.matches(event), approved.isReusable() else {
                throw MaterialApprovalContractError.readbackMismatch
            }
            let readback = try await materialApprovalAdapter.readMaterialAuthorization(for: event)
            guard let readback, readback.matches(event), readback.isReusable() else {
                throw MaterialApprovalContractError.readbackMismatch
            }
            materialAuthorizationReadback = readback
            materialAuthorizationEvent = event
            pendingMaterialOperation = nil
            materialApprovalState = .approved
            notice = "已批准並取得 exact durable approval；同一 operation 不會重複詢問。"
            if event.operation == .push {
                await continueApprovedGoalGitCustodyPush(for: event)
            }
        } catch {
            materialApprovalState = .failed(error.localizedDescription)
            notice = "Material approval 維持 fail closed：\(error.localizedDescription)"
        }
    }

    /// Continue the exact custody push only after the user approved the
    /// authoritative PUSH card. Ambiguous or missing local COMMITTED custody
    /// records leave the approval unused by the Git adapter.
    private func continueApprovedGoalGitCustodyPush(for event: PendingMaterialOperationEvent) async {
        guard event.source == .cloudAuthoritative,
              event.operation == .push,
              let authority = identityLifecycleService.currentAuthority,
              authority.goalId == event.goalId,
              authority.authorityRevision == event.authorityRevision else {
            custodyObservationStatus = "Approved PUSH does not match the current Cloud Goal authority; no local adapter ran."
            return
        }
        let candidates = pendingGoalGitCustodyReadbacks.filter { record in
            record.terminalContext.goalId == event.goalId
                && record.terminalContext.authorityRevision == event.authorityRevision
                && record.postCommitCustodyObservationReceipt?.state == "COMMITTED"
        }
        guard candidates.count == 1, let record = candidates.first else {
            custodyObservationStatus = "Approved PUSH has no single exact COMMITTED custody target; no local adapter ran."
            return
        }
        _ = await executeAuthorizedGoalGitCustodyPush(for: record.terminalContext.key)
    }

    func addFolders() {
        let panel = NSOpenPanel()
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.allowsMultipleSelection = true
        panel.prompt = "加入本地 repo"
        guard panel.runModal() == .OK else { return }

        queueRepositoryPathsForConfirmation(panel.urls.map(\.path))
    }

    var currentPendingRepositorySelection: PendingRepositorySelection? {
        pendingRepositorySelections.first
    }

    var availableRepositoryAliases: [String] {
        let used = Set(configuration.roots.map(\.alias))
        return Self.requiredRepositoryAliases.filter { !used.contains($0) }
    }

    func queueRepositoryPathsForConfirmation(_ paths: [String]) {
        let configuredPaths = Set(configuration.roots.map(\.path))
        var alreadyPending = Set(pendingRepositorySelections.map(\.path))
        for path in paths {
            let standardized = URL(fileURLWithPath: path).standardizedFileURL.path
            guard !configuredPaths.contains(standardized), !alreadyPending.contains(standardized) else {
                notice = "Repo 已在本機設定或等待確認；未重複加入。"
                continue
            }
            pendingRepositorySelections.append(PendingRepositorySelection(path: standardized))
            alreadyPending.insert(standardized)
        }
        refreshProductReadiness()
    }

    func confirmCurrentRepositorySelection(alias: String) {
        guard let selection = currentPendingRepositorySelection else { return }
        do {
            let root = try Self.materializeConfirmedRepositoryRoot(
                alias: alias,
                path: selection.path,
                existingRoots: configuration.roots
            )
            configuration.roots.append(root)
            selectedRootID = root.id
            pendingRepositorySelections.removeFirst()
            notice = "已確認 \(root.alias)；目錄名稱不作為 authority alias。"
        } catch {
            notice = "加入 Repo 已 fail closed：\(error.localizedDescription)"
        }
        refreshProductReadiness()
    }

    func cancelCurrentRepositorySelection() {
        guard !pendingRepositorySelections.isEmpty else { return }
        pendingRepositorySelections.removeFirst()
        notice = "已取消 Repo alias 確認；未保存任何 authority。"
        refreshProductReadiness()
    }

    static func materializeConfirmedRepositoryRoot(
        alias: String,
        path: String,
        existingRoots: [RepoRoot]
    ) throws -> RepoRoot {
        guard requiredRepositoryAliases.contains(alias) else {
            throw RepositoryIdentityError.repositoryAliasNotRequired
        }
        guard !existingRoots.contains(where: { $0.alias == alias }) else {
            throw RepositoryIdentityError.duplicateRepositoryAlias
        }
        let root = try materializeRepositoryRoot(alias: alias, path: path)
        guard !existingRoots.contains(where: { $0.path == root.path }) else {
            throw RepositoryIdentityError.duplicateRepositoryPath
        }
        guard !existingRoots.contains(where: {
            $0.filesystemDeviceId == root.filesystemDeviceId && $0.filesystemInode == root.filesystemInode
        }) else {
            throw RepositoryIdentityError.duplicateRepositoryFilesystemIdentity
        }
        guard !existingRoots.contains(where: {
            $0.normalizedRemoteIdentity == root.normalizedRemoteIdentity
        }) else {
            throw RepositoryIdentityError.duplicateRepositoryRemote
        }
        return root
    }

    static func materializeRepositoryRoot(alias: String, path: String, id: UUID = UUID()) throws -> RepoRoot {
        guard isCanonicalRepositoryAlias(alias) else {
            throw RepositoryIdentityError.invalidRepositoryAlias
        }
        let requestedURL = URL(fileURLWithPath: path).standardizedFileURL
        let candidateURL = requestedURL.resolvingSymlinksInPath()
        guard candidateURL.path == requestedURL.path else {
            throw RepositoryIdentityError.repositoryPathIsSymlink
        }
        var isDirectory: ObjCBool = false
        guard let canonicalPath = BundleRuntimeLocator.canonicalFilesystemPath(candidateURL.path),
              FileManager.default.fileExists(atPath: canonicalPath, isDirectory: &isDirectory), isDirectory.boolValue else {
            throw RepositoryIdentityError.pathIsNotDirectory(candidateURL.path)
        }

        let remoteOutput = try runGit(arguments: ["config", "--get", "remote.origin.url"], in: candidateURL, allowFailure: true)
        guard let remote = normalizeRemoteIdentity(remoteOutput) else {
            if remoteOutput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                throw RepositoryIdentityError.missingRemoteIdentity
            }
            throw RepositoryIdentityError.invalidRemoteIdentity(remoteOutput.trimmingCharacters(in: .whitespacesAndNewlines))
        }

        let branchOutput = try runGit(
            arguments: ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"],
            in: candidateURL,
            allowFailure: true,
        )
        guard let branch = normalizedBranch(
            branchOutput.replacingOccurrences(of: "origin/", with: "", options: [.anchored]),
        ) else {
            throw RepositoryIdentityError.missingDefaultBranch
        }
        // A detached checkout has no trustworthy branch claim for a Genesis
        // handoff, even when the remote's default branch ref exists.
        let checkoutBranch = try runGit(
            arguments: ["symbolic-ref", "--quiet", "--short", "HEAD"],
            in: candidateURL,
            allowFailure: true,
        )
        guard normalizedBranch(checkoutBranch) != nil else {
            throw RepositoryIdentityError.missingDefaultBranch
        }
        let head = try runGit(arguments: ["rev-parse", "HEAD"], in: candidateURL)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard head.range(of: "^[a-f0-9]{40}$", options: .regularExpression) != nil else {
            throw RepositoryIdentityError.gitCommandFailed("rev-parse HEAD")
        }
        let attributes = try FileManager.default.attributesOfItem(atPath: canonicalPath)
        guard let device = attributes[.systemNumber] as? NSNumber,
              let inode = attributes[.systemFileNumber] as? NSNumber,
              device.uint64Value > 0,
              inode.uint64Value > 0 else {
            throw RepositoryIdentityError.pathIsNotDirectory(candidateURL.path)
        }
        let statusDigest = try inheritedStatusDigest(for: canonicalPath)

        return RepoRoot(
            id: id,
            alias: alias,
            path: canonicalPath,
            normalizedRemoteIdentity: remote,
            defaultBranch: branch,
            observedHead: head,
            observedStatusDigest: statusDigest,
            filesystemDeviceId: device.stringValue,
            filesystemInode: inode.stringValue,
        )
    }

    /// Computes the frozen Genesis inherited-status digest over the exact raw
    /// bytes emitted by Git. The command intentionally disables optional index
    /// locks and fsmonitor/index refreshes so confirmation remains readonly.
    nonisolated static func inheritedStatusDigest(for path: String) throws -> String {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/git")
        process.arguments = [
            "--no-pager", "--no-optional-locks",
            "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false",
            "-C", path, "status", "--porcelain=v1", "-z", "--untracked-files=all",
        ]
        let output = Pipe()
        process.standardOutput = output
        process.standardError = Pipe()
        do {
            try process.run()
        } catch {
            throw RepositoryIdentityError.gitCommandFailed("status --porcelain=v1 -z --untracked-files=all")
        }
        // Drain stdout before waiting for termination.  A dirty worktree can
        // produce more status bytes than a Pipe's kernel buffer; waiting
        // first would deadlock Git while the parent waits for Git to exit.
        let bytes = output.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else {
            throw RepositoryIdentityError.gitCommandFailed("status --porcelain=v1 -z --untracked-files=all")
        }
        return SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    }

    private static func runGit(arguments: [String], in directory: URL, allowFailure: Bool = false) throws -> String {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/git")
        process.arguments = ["-C", directory.path] + arguments
        let output = Pipe()
        process.standardOutput = output
        process.standardError = Pipe()
        do {
            try process.run()
        } catch {
            throw RepositoryIdentityError.gitCommandFailed(arguments.joined(separator: " "))
        }
        process.waitUntilExit()
        guard process.terminationStatus == 0 else {
            if allowFailure { return "" }
            throw RepositoryIdentityError.gitCommandFailed(arguments.joined(separator: " "))
        }
        return String(data: output.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
    }

    nonisolated static func normalizeRemoteIdentity(_ value: String) -> String? {
        let remote = value.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !remote.isEmpty, remote.utf8.count <= 512,
              !remote.unicodeScalars.contains(where: { $0.value < 32 || $0.value == 127 }),
              !remote.contains(where: { $0.isWhitespace }) else { return nil }
        var normalized = remote.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if normalized.hasSuffix(".git") {
            normalized.removeLast(4)
        }
        normalized = normalized.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if normalized.hasPrefix("https://") || normalized.hasPrefix("ssh://") {
            guard let components = URLComponents(string: normalized),
                  let scheme = components.scheme?.lowercased(),
                  (scheme == "https" || scheme == "ssh"),
                  components.host?.isEmpty == false,
                  components.password == nil,
                  components.query == nil,
                  components.fragment == nil,
                  components.path != "",
                  components.path != "/",
                  (scheme != "https" || components.user == nil) else { return nil }
        } else {
            guard normalized.range(of: #"^git@[a-z0-9.-]+:[^?#\s]+$"#, options: .regularExpression) != nil else { return nil }
        }
        return normalized.isEmpty ? nil : normalized
    }

    private static func normalizedBranch(_ value: String) -> String? {
        let branch = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !branch.isEmpty,
              !branch.contains(where: { $0.isWhitespace }),
              !branch.hasPrefix("/"),
              !branch.hasSuffix("/") else { return nil }
        return branch
    }

    func removeSelectedRoot() {
        guard let selectedRootID else { return }
        configuration.roots.removeAll { $0.id == selectedRootID }
        self.selectedRootID = configuration.roots.first?.id
        notice = "只移除本機 Desktop root 設定；Cloud declaration 未停用。Authenticated declaration deactivation 仍是 pending separate operation。"
        refreshProductReadiness()
    }

    /// Re-establishes existing authority after a normal connect/retry action.
    /// Repository declaration changes require the separate confirmed action
    /// below and are never a side effect of this login path.
    func startEverything() {
        clearPendingPlanloopRebind()
        do {
            let refreshedRoots = try configuration.roots.map {
                try Self.materializeRepositoryRoot(alias: $0.alias, path: $0.path, id: $0.id)
            }
            configuration.roots = refreshedRoots
            identityLifecycleService.start(
                configuration: configuration,
                repositoryOperation: .establishExistingAuthority
            )
        } catch {
            notice = "登入前的本機 identity revalidation 失敗：\(error.localizedDescription)"
        }
        refreshProductReadiness()
    }

    /// Captures an exact target for the user-confirmation UI without changing
    /// persisted settings or contacting Cloud.
    func prepareRepositoryRebindConfirmationTarget(at localPath: String) -> RepoRoot? {
        guard runtimeLaunchMode.allowsRepositoryRebind else {
            notice = "M2-C identity validation mode forbids Repository Rebind."
            return nil
        }
        let configuredRoots = configuration.roots.filter { $0.alias == "planloop" }
        guard configuredRoots.count == 1, let configuredRoot = configuredRoots.first else {
            notice = "需要唯一的本機 planloop Repo 設定；未呼叫 Cloud declaration。"
            return nil
        }
        do {
            let target = try Self.materializeRepositoryRoot(alias: "planloop", path: localPath, id: configuredRoot.id)
            guard Self.configuredRootIdentityMatchesRebindTarget(configuredRoot: configuredRoot, target: target) else {
                notice = "選取 Repo 的 remote/default branch 與既有 planloop 身分不同；未呼叫 Cloud declaration。"
                return nil
            }
            return target
        } catch {
            notice = "重新綁定前的唯讀 Repo 預檢失敗；未呼叫 Cloud declaration：\(error.localizedDescription)"
            return nil
        }
    }

    /// Starts the separately confirmed location rebind. The local root remains
    /// unchanged until Cloud returns a fresh, exact declaration readback.
    func explicitlyRebindConfiguredRepositories(expectedPlanloopRoot: RepoRoot) {
        guard runtimeLaunchMode.allowsRepositoryRebind else {
            notice = "M2-C identity validation mode forbids Repository Rebind."
            return
        }
        let configuredRoots = configuration.roots.filter { $0.alias == "planloop" }
        guard configuredRoots.count == 1,
              let configuredRoot = configuredRoots.first,
              Self.configuredRootIdentityMatchesRebindTarget(configuredRoot: configuredRoot, target: expectedPlanloopRoot) else {
            notice = "選取的本機 Repo 無法對應至唯一既有 planloop 身分；未呼叫 Cloud declaration。"
            return
        }

        do {
            let refreshedRoots = try configuration.roots.map { root in
                let path = root.alias == "planloop" ? expectedPlanloopRoot.path : root.path
                return try Self.materializeRepositoryRoot(alias: root.alias, path: path, id: root.id)
            }
            guard let refreshedTarget = refreshedRoots.first(where: { $0.alias == "planloop" }),
                  Self.rebindTargetMatches(expected: expectedPlanloopRoot, actual: refreshedTarget) else {
                notice = "確認期間內 planloop Repo 的路徑、remote 或 default branch 已改變；未呼叫 Cloud declaration。"
                return
            }

            var stagedConfiguration = configuration
            stagedConfiguration.roots = refreshedRoots
            pendingPlanloopRebindRoot = refreshedTarget
            pendingPlanloopRebindCloudLocationConfirmed = false
            pendingPlanloopRebindLocationWasPersisted = false
            isStartingConfirmedRepositoryRebind = true
            identityLifecycleService.start(
                configuration: stagedConfiguration,
                repositoryOperation: .declareOrRebindConfiguredRepositories
            )
            isStartingConfirmedRepositoryRebind = false
            if identityLifecycleService.snapshot.state == .failed {
                clearPendingPlanloopRebind()
                notice = "Repository rebind 未通過 Cloud 預檢；本機路徑保持不變。"
            } else {
                notice = "已開始明確的 Repository rebind；Cloud 讀回前不會保存本機路徑。"
            }
        } catch {
            isStartingConfirmedRepositoryRebind = false
            clearPendingPlanloopRebind()
            notice = "重新驗證本機 Repository 失敗；未呼叫 Cloud declaration：\(error.localizedDescription)"
        }
        refreshProductReadiness()
    }

    /// Compatibility entry point retained for existing callers. Rebind now
    /// requires a fresh, user-confirmed target; this overload never mutates
    /// Cloud or local configuration without that target.
    func explicitlyRebindConfiguredRepositories() {
        guard runtimeLaunchMode.allowsRepositoryRebind else {
            notice = "M2-C identity validation mode forbids Repository Rebind."
            return
        }
        notice = "請在本機 Repo 清單選取目標並確認 Cloud 位置重新綁定；目前未呼叫 Cloud declaration。"
    }

    static func rebindTargetMatches(expected: RepoRoot, actual: RepoRoot) -> Bool {
        guard let expectedPath = BundleRuntimeLocator.canonicalFilesystemPath(expected.path),
              let actualPath = BundleRuntimeLocator.canonicalFilesystemPath(actual.path) else {
            return false
        }
        return expected.id == actual.id &&
            expected.alias == "planloop" &&
            actual.alias == "planloop" &&
            expectedPath == actualPath &&
            expected.normalizedRemoteIdentity == actual.normalizedRemoteIdentity &&
            expected.defaultBranch == actual.defaultBranch
    }

    static func configuredRootIdentityMatchesRebindTarget(configuredRoot: RepoRoot, target: RepoRoot) -> Bool {
        configuredRoot.id == target.id &&
            configuredRoot.alias == "planloop" &&
            target.alias == "planloop" &&
            (configuredRoot.normalizedRemoteIdentity == nil || configuredRoot.normalizedRemoteIdentity == target.normalizedRemoteIdentity) &&
            (configuredRoot.defaultBranch == nil || configuredRoot.defaultBranch == target.defaultBranch)
    }

    static func rebindAuthorityMatches(
        expectedPlanloopRoot: RepoRoot,
        authorityRepositoryId: String?,
        repositoryBindings: [ManagedMCPRepositoryBinding],
    ) -> Bool {
        let planloopBindings = repositoryBindings.filter { $0.root.alias == "planloop" }
        guard planloopBindings.count == 1,
              let binding = planloopBindings.first,
              !binding.repositoryId.isEmpty,
              authorityRepositoryId == nil || authorityRepositoryId == binding.repositoryId else {
            return false
        }
        return rebindTargetMatches(expected: expectedPlanloopRoot, actual: binding.root)
    }

    private func persistPendingPlanloopRebindAfterCloudReadback(_ repositoryBinding: ManagedMCPRepositoryBinding) throws {
        guard let pendingPlanloopRebindRoot else { return }
        guard configuration.roots.filter({ $0.alias == "planloop" }).count == 1,
              Self.rebindAuthorityMatches(
                  expectedPlanloopRoot: pendingPlanloopRebindRoot,
                  authorityRepositoryId: repositoryBinding.repositoryId,
                  repositoryBindings: [repositoryBinding],
              ) else {
            throw DesktopIdentityLifecycleError.repositoryDeclarationReadbackMismatch
        }

        pendingPlanloopRebindCloudLocationConfirmed = true
        var updatedConfiguration = configuration
        updatedConfiguration.roots = updatedConfiguration.roots.map { root in
            root.alias == "planloop" ? pendingPlanloopRebindRoot : root
        }
        do {
            try persistConfiguration(updatedConfiguration)
        } catch {
            notice = "Cloud Repo 位置讀回已確認，但本機設定保存失敗；Control Session 與 8888 維持關閉。"
            throw error
        }
        configuration = updatedConfiguration
        pendingPlanloopRebindLocationWasPersisted = true
        notice = "Cloud Repo 位置讀回已確認並保存；正在建立 Control Session。"
    }

    private func clearPendingPlanloopRebind() {
        pendingPlanloopRebindRoot = nil
        pendingPlanloopRebindCloudLocationConfirmed = false
        pendingPlanloopRebindLocationWasPersisted = false
        isStartingConfirmedRepositoryRebind = false
    }

    func autoStartIfConfigured() {
        // Managed MCP is started only after Cloud authority and the local
        // controlled-readonly readiness gate have both succeeded.
    }

    func refreshMCPCompatibility() {
        desktopBuildIdentity = nil
        let locator = BundleRuntimeLocator(bundle: .main)
        guard let stagedArtifact = locator.readRuntimeResource(relativePath: "planloop-mcp/dist/index.js", maximumBytes: 128 * 1024 * 1024),
              let stagedLock = locator.readRuntimeResource(relativePath: "planloop-mcp/package-lock.json", maximumBytes: 8 * 1024 * 1024),
              let stagedPackage = locator.readRuntimeResource(relativePath: "planloop-mcp/package.json", maximumBytes: 1_048_576),
              let manifestData = locator.readRuntimeResource(relativePath: "runtime-manifest.json", maximumBytes: 1_048_576),
              let data = locator.readRuntimeResource(relativePath: "mcp-tool-surface.json", maximumBytes: 1_048_576) else {
            failMCPCompatibility("MCP bundled compatibility artifact 缺失或無法安全讀取，已 fail closed。")
            return
        }
        desktopBuildIdentity = DesktopBuildIdentity(runtimeManifestData: manifestData)
        guard let payload = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let manifest = (try? JSONSerialization.jsonObject(with: manifestData)) as? [String: Any],
              let manifestMCP = manifest["planloop_mcp"] as? [String: Any],
              let packageObject = try? JSONSerialization.jsonObject(with: stagedPackage, options: [.fragmentsAllowed]),
              let canonicalPackage = try? JSONSerialization.data(withJSONObject: packageObject, options: [.sortedKeys, .withoutEscapingSlashes]),
              let artifactHead = payload["source_head_context"] as? String,
              let artifactCommit = payload["source_commit"] as? String,
              let artifactTree = payload["source_tree"] as? String,
              let manifestHead = manifestMCP["source_head_context"] as? String,
              let manifestCommit = manifestMCP["source_commit"] as? String,
              let manifestTree = manifestMCP["source_tree"] as? String,
              artifactHead.caseInsensitiveCompare(manifestHead) == .orderedSame,
              artifactCommit.caseInsensitiveCompare(manifestCommit) == .orderedSame,
              artifactTree.caseInsensitiveCompare(manifestTree) == .orderedSame,
              ((payload["source_snapshot_digest"] as? String) ?? "") == ((manifestMCP["source_snapshot_digest"] as? String) ?? ""),
              let artifactSourceIdentity = payload["source_identity"] as? String,
              let builtArtifactSHA = payload["built_artifact_sha256"] as? String,
              let packageLockSHA = payload["package_lock_sha256"] as? String,
              artifactSourceIdentity.caseInsensitiveCompare(Self.sourceIdentity(packageJSON: canonicalPackage, packageLock: stagedLock, artifact: stagedArtifact)) == .orderedSame,
              builtArtifactSHA.caseInsensitiveCompare(Self.sha256(stagedArtifact)) == .orderedSame,
              packageLockSHA.caseInsensitiveCompare(Self.sha256(stagedLock)) == .orderedSame else {
            failMCPCompatibility("MCP bundled runtime provenance 與 compatibility artifact 不一致，已 fail closed。")
            return
        }
        do {
            let appVersion = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
            mcpCompatibilityState = try mcpCompatibilityService.observeRuntimeToolsList(data, appVersion: appVersion)
            if mcpCompatibilityState.compatibilityStatus != .compatible {
                failMCPCompatibility("MCP compatibility artifact 未達到 frozen readonly contract，已 fail closed。")
            }
        } catch {
            failMCPCompatibility("MCP compatibility artifact 已 fail closed：\(error.localizedDescription)")
        }
        refreshProductReadiness()
    }

    private func failMCPCompatibility(_ message: String) {
        mcpCompatibilityState = .unknown
        clearOwnerCapabilityProductPath(clearPendingBinding: true)
        runtimeService.stop()
        tunnelService.stop()
        notice = message
        refreshProductReadiness()
    }

    private static func sha256(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    private static func sourceIdentity(packageJSON: Data, packageLock: Data, artifact: Data) -> String {
        var input = Data()
        input.append(packageJSON)
        input.append(Data([0x0a]))
        input.append(packageLock)
        input.append(Data([0x0a]))
        input.append(artifact)
        return sha256(input)
    }

    func stopEverything() {
        clearPendingPlanloopRebind()
        clearOwnerCapabilityProductPath(clearPendingBinding: true)
        identityLifecycleService.stop()
        authorityBrokerService.stop()
        tunnelService.stop()
        runtimeService.stop()
        chatGPTReadbackIngress.stop()
        pendingMaterialOperation = nil
        materialApprovalState = .idle
        refreshProductReadiness()
    }

    /// Consumes only a correlated successful call from the managed runtime's
    /// authenticated readonly trace. All binding fields are taken from the
    /// current Desktop authority/runtime snapshots; the trace cannot select a
    /// different endpoint, release, or tool-surface digest.
    func consumeChatGPTReadback(_ observation: ChatGPTReadbackObservation) {
        guard let current = mcpCompatibilityState.currentRuntime,
              mcpCompatibilityState.compatibilityStatus == .compatible,
              current.toolNames.contains(observation.toolName),
              let endpointIdentity = managedEndpointIdentity else {
            return
        }
        let evidenceId = "chatgpt-readback-\(observation.requestId)-\(observation.callId)"
        let evidence = ChatGPTReadbackEvidence(
            requestId: observation.requestId,
            callId: observation.callId,
            toolName: observation.toolName,
            digest: current.digest,
            releaseKey: current.releaseKey,
            endpointIdentity: endpointIdentity,
            evidenceId: evidenceId,
            observedAt: observation.observedAt,
        )
        do {
            try evidence.validate()
            mcpCompatibilityState = try mcpCompatibilityService.recordChatGPTVerification(
                digest: evidence.digest,
                evidenceId: evidence.evidenceId,
                endpointIdentity: evidence.endpointIdentity,
                verifiedAt: evidence.observedAt,
            )
            let endpoint = tunnelService.snapshot.endpoint.isEmpty
                ? "https://\(configuration.tunnelHostname)/mcp"
                : tunnelService.snapshot.endpoint
            onboardingReceipt = try onboardingReceiptStore.saveAuthenticatedReadback(
                endpoint: endpoint,
                acknowledgedAt: evidence.observedAt,
            )
            notice = "已收到 ChatGPT 真實 readonly readback；runtime 與 connector 已驗證。"
            refreshProductReadiness()
        } catch {
            // Invalid, stale, or mismatched evidence is diagnostic-only. It
            // must never advance product readiness or replace a valid receipt.
            notice = "ChatGPT readback 未通過目前 runtime／authority binding；保持未驗證。"
        }
    }

    func startIdentityLifecycle() {
        identityLifecycleService.start(
            configuration: configuration,
            repositoryOperation: .establishExistingAuthority
        )
        refreshProductReadiness()
    }

    func chooseInitialRepositoryLocation() throws {
        guard identityLifecycleService.canAttachInitialRepository else { return }
        let panel = NSOpenPanel()
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.allowsMultipleSelection = false
        panel.message = "選擇此工作的本機 PlanLoop 儲存庫。Cloud 將核對遠端身分，並登記此 Mac 的位置。"
        panel.prompt = "繫結本機 Repo"
        guard panel.runModal() == .OK, let url = panel.url,
              identityLifecycleService.canAttachInitialRepository else { return }
        let otherRoots = configuration.roots.filter { $0.alias != "planloop" }
        let root = try Self.materializeConfirmedRepositoryRoot(alias: "planloop", path: url.path, existingRoots: otherRoots)
        var selectedConfiguration = configuration
        selectedConfiguration.roots = [root] + otherRoots
        identityLifecycleService.attachInitialRepository(configuration: selectedConfiguration)
        refreshProductReadiness()
    }

    /// Starts the Google account link for the canonical PlanLoop workspace.
    /// The OAuth browser and token exchange stay inside Desktop; MCP only
    /// observes the token-free binding readback emitted by the service.
    func authorizeGoogleAccount() {
        guard identityLifecycleService.snapshot.state == .active,
              !configuration.workspaceId.isEmpty else {
            notice = "請先完成 PlanLoop Desktop 授權，才能綁定 Google 帳號。"
            return
        }
        guard !configuration.googleOAuthClientId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            notice = "尚未設定 Google OAuth client ID；未開啟瀏覽器授權。"
            return
        }
        let workspaceId = configuration.workspaceId
        let clientId = configuration.googleOAuthClientId
        Task { [weak self] in
            guard let self else { return }
            do {
                try await self.googleAccountAuthorizationService.authorize(
                    planloopAlias: "planloop",
                    workspaceId: workspaceId,
                    clientId: clientId,
                )
                self.notice = "Google 帳號已綁定 planloop；MCP 將在下一次 readback 看到授權能力。"
            } catch {
                self.notice = "Google 授權已 fail closed：\(error.localizedDescription)"
            }
        }
    }

    func approvePendingEnrollment() {
        Task { await identityLifecycleService.approvePendingEnrollment() }
    }

    func signOutIdentity() {
        clearPendingPlanloopRebind()
        clearOwnerCapabilityProductPath(clearPendingBinding: true)
        identityLifecycleService.signOut()
        authorityBrokerService.stop()
        pendingMaterialOperation = nil
        materialApprovalState = .idle
        materialAuthorizationReadback = nil
        refreshProductReadiness()
    }

    func openGPTWebSettings() {
        guard let url = URL(string: "https://chatgpt.com/") else { return }
        NSWorkspace.shared.open(url)
        notice = "請在 ChatGPT 的 Settings → Apps 連接 PlanLoop，接著實際呼叫一個 readonly tool；Desktop 會用該次受保護 readback 完成驗證。"
    }

    /// Accepts only the non-authoritative intent carried by a planloop:// URL.
    /// Parsing, expiry, size, and replay checks happen in the strict receiver;
    /// This method also compares claims with the configured local Repo and
    /// hands an existing Cloud-approved binding back to its lifecycle owner.
    func receiveGenesisDeepLink(_ url: URL) {
        guard !isConfirmingGenesisAdmission else { return }
        do {
            let pending = try genesisDeepLinkReceiver.receive(url)
            guard let root = configuration.roots.first(where: {
                $0.alias == pending.intent.repositoryClaim.repositoryAlias
            }) else {
                throw GenesisAdmissionCarrierError.repositoryClaimMismatch("repositoryAlias")
            }
            guard root.normalizedRemoteIdentity == pending.intent.repositoryClaim.canonicalRemoteIdentity else {
                throw GenesisAdmissionCarrierError.repositoryClaimMismatch("canonicalRemoteIdentity")
            }
            guard root.defaultBranch == pending.intent.repositoryClaim.branch else {
                throw GenesisAdmissionCarrierError.repositoryClaimMismatch("branch")
            }
            guard root.observedHead == pending.intent.repositoryClaim.inheritedHead else {
                throw GenesisAdmissionCarrierError.repositoryClaimMismatch("inheritedHead")
            }
            if let intentRef = pending.intent.goalContractPayload.engineeringIntentRef,
               let authority = identityLifecycleService.currentAuthority, authority.projectRef == intentRef,
               let goalID = authority.goalId {
                if identityLifecycleService.approvedFirstWorkGoalID == goalID {
                    pendingGenesisAdmission = nil
                    resumeApprovedFirstWorkIfNeeded()
                    return
                }
                if let providerGoal = authority.activeGoalRef, providerGoal != intentRef {
                    pendingGenesisAdmission = nil
                    genesisAdmissionFeedback = "此工作已有工程目標，請接續現有工作。"
                    refreshProductReadiness()
                    return
                }
            }
            pendingGenesisAdmission = pending
            genesisAdmissionFeedback = nil
        } catch {
            pendingGenesisAdmission = nil
            genesisAdmissionFeedback = error.localizedDescription
        }
        refreshProductReadiness()
    }

    func cancelPendingGenesisAdmission() {
        guard !isConfirmingGenesisAdmission else { return }
        pendingGenesisAdmission = nil
        genesisAdmissionFeedback = nil
        refreshProductReadiness()
    }

    /// Re-materializes local Git evidence and delegates the only mutating
    /// operation to the lifecycle-owned credential boundary.
    func confirmPendingGenesisAdmission() {
        guard !isConfirmingGenesisAdmission else { return }
        guard let pending = pendingGenesisAdmission else {
            genesisAdmissionFeedback = "沒有待確認的工程目標。"
            return
        }

        guard let configuredRoot = configuration.roots.first(where: {
            $0.alias == pending.intent.repositoryClaim.repositoryAlias
        }) else {
            genesisAdmissionFeedback = "找不到已設定的 Repo。請恢復原工作繫結後再試。"
            refreshProductReadiness()
            return
        }

        do {
            // This is intentionally a fresh read rather than trusting the
            // values carried by the widget or the persisted configuration.
            let freshRoot = try Self.materializeRepositoryRoot(
                alias: configuredRoot.alias,
                path: configuredRoot.path,
            )
            let trustedClaim = GenesisAdmissionRepositoryClaim(
                repositoryAlias: freshRoot.alias,
                canonicalRemoteIdentity: freshRoot.normalizedRemoteIdentity ?? "",
                branch: freshRoot.defaultBranch ?? "",
                inheritedHead: freshRoot.observedHead ?? "",
                inheritedStatusDigest: freshRoot.observedStatusDigest ?? "",
            )
            try GenesisAdmissionDeepLinkReceiver.compareRepositoryClaim(
                pending.intent,
                against: trustedClaim,
            )
            guard freshRoot.observedStatusDigest != nil else {
                throw RepositoryIdentityError.gitCommandFailed("status digest")
            }
            genesisAdmissionFeedback = nil
            let lifecycle = identityLifecycleService
            isConfirmingGenesisAdmission = true
            Task { [weak self] in
                guard let self else { return }
                defer { self.isConfirmingGenesisAdmission = false }
                do {
                    if pending.intent.goalContractPayload.engineeringIntentRef != nil {
                        let runtime = self.runtimeService
                        _ = try await lifecycle.completeConfirmedFirstWork(
                            intent: pending.intent, repositoryRoot: freshRoot,
                            prepareGoal: { try await runtime.prepareCodexGoal(objective: $0, cloudGoalId: $1) },
                            observeGoal: { try await runtime.observeCodexGoal($0) },
                        )
                        self.genesisAdmissionFeedback = "Codex Goal 已取得 Cloud 授權，工作已加入工程佇列。"
                        self.refreshEngineeringWorkStatus()
                        self.scheduleAutomaticExecutionJobPoll()
                    } else {
                        let response = try await lifecycle.admitInitialGenesis(intent: pending.intent, repositoryRoot: freshRoot)
                        self.genesisAdmissionFeedback = response.created
                            ? "已建立 Cloud 工程目標。"
                            : "Cloud 已讀回原本的工程目標。"
                    }
                    self.pendingGenesisAdmission = nil
                    self.refreshProductReadiness()
                } catch {
                    if lifecycle.approvedFirstWorkGoalID != nil {
                        self.pendingGenesisAdmission = nil
                    }
                    self.genesisAdmissionFeedback = error.localizedDescription
                    self.refreshProductReadiness()
                }
            }
        } catch {
            genesisAdmissionFeedback = error.localizedDescription
        }
        refreshProductReadiness()
    }

    private func resumeApprovedFirstWorkIfNeeded() {
        guard runtimeLaunchMode.allowsWriterPolling, !isConfirmingGenesisAdmission,
              let goalID = identityLifecycleService.approvedFirstWorkGoalID,
              attemptedAutomaticHandoffGoalID != goalID,
              let authority = identityLifecycleService.currentAuthority,
              let boundRoot = authority.repositoryBindings.first(where: { $0.repositoryId == authority.repositoryId })?.root else { return }
        attemptedAutomaticHandoffGoalID = goalID
        if pendingGenesisAdmission?.intent.goalRef == authority.projectRef {
            pendingGenesisAdmission = nil
        }
        isConfirmingGenesisAdmission = true
        genesisAdmissionFeedback = "正在接續已核准的工程目標…"
        Task { [weak self] in
            guard let self else { return }
            defer { self.isConfirmingGenesisAdmission = false }
            do {
                let root = try Self.materializeRepositoryRoot(alias: boundRoot.alias, path: boundRoot.path)
                let runtime = self.runtimeService
                _ = try await self.identityLifecycleService.completeConfirmedFirstWork(
                    repositoryRoot: root,
                    prepareGoal: { try await runtime.prepareCodexGoal(objective: $0, cloudGoalId: $1) },
                    observeGoal: { try await runtime.observeCodexGoal($0) },
                )
                self.pendingGenesisAdmission = nil
                self.genesisAdmissionFeedback = "工程目標已繫結至 Codex，工作已加入工程佇列。"
                self.refreshEngineeringWorkStatus()
                self.scheduleAutomaticExecutionJobPoll()
            } catch {
                self.genesisAdmissionFeedback = error.localizedDescription
            }
            self.refreshProductReadiness()
        }
    }

    /// Executes the one user-facing action for the current readiness state.
    /// Existing services remain the lifecycle owners; this method is only a
    /// presentation-level dispatcher.
    func performPrimaryReadinessAction() {
        switch productReadiness.state {
        case .needsRepo:
            addFolders()
        case .needsAuthority:
            startIdentityLifecycle()
        case .needsFirstWork:
            identityLifecycleService.refreshFirstWork(configuration: configuration)
        case .starting:
            break
        case .degraded:
            if configuration.roots.isEmpty { addFolders() } else { startEverything() }
        case .needsChatGPTConnection, .readyChatGPTUnverified:
            openGPTWebSettings()
        case .ready:
            notice = "PlanLoop 已準備好；可從 Repo 或 Menu Bar 開始使用。"
        }
    }

    func refreshProductReadiness(identity: DesktopIdentityLifecycleSnapshot? = nil) {
        productReadiness = DesktopProductReadinessResolver.resolve(
            roots: configuration.roots,
            identity: identity ?? identityLifecycleService.snapshot,
            runtime: runtimeService.snapshot,
            tunnel: tunnelService.snapshot,
            compatibility: mcpCompatibilityState,
            onboardingReceipt: onboardingReceipt,
        )
    }

    /// Refreshes the engineering work readback from current local Git facts.
    /// This is a read-only observation; it never writes Git, Cloud, Goal, or
    /// authority state. Missing local facts remain explicitly unavailable.
    func refreshEngineeringWorkStatus() {
        let authority = identityLifecycleService.currentAuthority
        let localObservation = currentEngineeringRepositoryObservation()
        engineeringWorkStatus = EngineeringWorkStatusReadbackResolver.resolve(
            configuration: configuration,
            identity: identityLifecycleService.snapshot,
            authority: authority,
            repositoryObservation: localObservation,
        )
        refreshAuthoritativeEngineeringWorkStatus(localObservation: localObservation)
    }

    var canReviewDispatchedRun: Bool {
        identityLifecycleService.dispatchedRunReviewRepository != nil
    }

    func reviewDispatchedRun() async {
        guard !isReviewingDispatchedRun,
              let root = identityLifecycleService.dispatchedRunReviewRepository,
              let local = currentEngineeringRepositoryObservation(root: root),
              let authority = identityLifecycleService.currentAuthority else { return }
        isReviewingDispatchedRun = true
        dispatchedRunReviewMessage = nil
        defer { isReviewingDispatchedRun = false }
        do {
            let observation = try await identityLifecycleService.reviewDispatchedRun(localObservation: local) { readback, path in
                try await self.runtimeService.observeDispatchedRun(readback, canonicalRepositoryPath: path)
            }
            dispatchedRunReviewMessage = observation.custody.status == .fenced
                ? "已核對原 Run，未觀察到改檔。舊租約已封鎖。"
                : "已核對原 Run，未觀察到改檔。舊租約待封鎖。"
        } catch {
            if identityLifecycleService.currentAuthority == authority {
                dispatchedRunReviewMessage = "目前無法核對原 Run 的唯讀證據。"
            }
        }
    }

    private func currentEngineeringRepositoryObservation(root: RepoRoot? = nil) -> EngineeringRepositoryObservation? {
        guard let configuredRoot = root ?? configuration.roots.first else {
            return nil
        }
        guard identityLifecycleService.currentAuthority != nil else {
            return EngineeringRepositoryObservation(
                root: configuredRoot,
                currentBranch: nil,
                currentHead: nil,
                currentStatusDigest: nil,
                status: .partial,
                reason: "取得 Desktop 控制授權後會讀取 Git 狀態。",
            )
        }
        do {
            let freshRoot = try Self.materializeRepositoryRoot(alias: configuredRoot.alias, path: configuredRoot.path)
            let currentBranch = try Self.currentCheckoutBranch(for: configuredRoot.path)
            let status: EngineeringReadbackStatus
            let reason: String
            if let previousHead = configuredRoot.observedHead,
               let currentHead = freshRoot.observedHead,
               previousHead != currentHead {
                status = .stale
                reason = "HEAD 與上次保存的 Repo observation 不同；舊 evidence 不自動重用。"
            } else if let previousStatus = configuredRoot.observedStatusDigest,
                      let currentStatus = freshRoot.observedStatusDigest,
                      previousStatus != currentStatus {
                status = .stale
                reason = "dirty status digest 與上次保存的 Repo observation 不同；需重新校正。"
            } else if freshRoot.observedHead != nil, freshRoot.observedStatusDigest != nil, currentBranch != nil {
                status = .fresh
                reason = "本次由唯讀 Git readback 取得 remote、branch、HEAD 與 status digest。"
            } else {
                status = .partial
                reason = "Repo 可識別，但 branch、HEAD 或 status digest 缺少完整 correlation。"
            }
            let observation = EngineeringRepositoryObservation(
                root: freshRoot,
                currentBranch: currentBranch,
                currentHead: freshRoot.observedHead,
                currentStatusDigest: freshRoot.observedStatusDigest,
                status: status,
                reason: reason,
            )
            return observation
        } catch {
            return EngineeringRepositoryObservation(
                root: configuredRoot,
                currentBranch: nil,
                currentHead: nil,
                currentStatusDigest: nil,
                status: .unavailable,
                reason: "本次唯讀 Repo readback 失敗：\(error.localizedDescription)",
            )
        }
    }

    /// Takes a new readonly local observation for one explicit admission
    /// request. Unlike the dashboard readback, this accepts a changed HEAD and
    /// signs the current value; Cloud revalidates the frozen scope and binding.
    func currentFreshExecutionAdmissionObservation() throws -> EngineeringRepositoryObservation {
        let selectedRoot = selectedRootID.flatMap { selectedID in
            configuration.roots.first { $0.id == selectedID }
        } ?? configuration.roots.first
        guard let configuredRoot = selectedRoot else {
            throw RepositoryIdentityError.gitCommandFailed("selected repository")
        }
        let root = try Self.materializeRepositoryRoot(alias: configuredRoot.alias, path: configuredRoot.path)
        guard root.path == BundleRuntimeLocator.canonicalFilesystemPath(configuredRoot.path),
              configuredRoot.normalizedRemoteIdentity == nil
                || root.normalizedRemoteIdentity == configuredRoot.normalizedRemoteIdentity,
              let branch = try Self.currentCheckoutBranch(for: root.path),
              let head = root.observedHead,
              head.range(of: "^[a-f0-9]{40}$", options: .regularExpression) != nil,
              let statusDigest = root.observedStatusDigest,
              statusDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
            throw RepositoryIdentityError.gitCommandFailed("fresh execution admission observation")
        }
        return EngineeringRepositoryObservation(
            root: root,
            currentBranch: branch,
            currentHead: head,
            currentStatusDigest: statusDigest,
            status: .fresh,
            reason: "明確執行請求即時讀取目前 checkout HEAD 與 worktree digest。",
        )
    }

    var canRequestExecutionAdmission: Bool {
        guard let owner = activeCompanionOwnerBinding,
              owner.expiresAt > Date(),
              runtimeService.isCompanionRunning,
              !isRequestingExecutionAdmission,
              !automaticExecutionDispatchInProgress,
              !hasLiveAcceptedExecutionAdmission else { return false }
        return true
    }

    var hasLiveAcceptedExecutionAdmission: Bool {
        guard let admission = acceptedExecutionAdmission,
              let expiry = Self.parseExecutionAdmissionExpiry(admission.writerLease.expiresAt) else { return false }
        return expiry > Date()
    }

    var canResolveTrustedExecutionIntent: Bool {
        !isResolvingTrustedExecutionIntent
            && hasLiveAcceptedExecutionAdmission
            && (activeCompanionOwnerBinding?.expiresAt ?? .distantPast) > Date()
            && runtimeService.isCompanionRunning
            && selectedTrustedExecutionPathsForRequest != nil
    }

    var canExecuteTrustedDirective: Bool {
        !isExecutingTrustedDirective
            && !isResolvingTrustedExecutionIntent
            && !isRequestingExecutionAdmission
            && !automaticExecutionDispatchInProgress
            && hasLiveAcceptedExecutionAdmission
            && (activeCompanionOwnerBinding?.expiresAt ?? .distantPast) > Date()
            && runtimeService.isCompanionRunning
            && selectedTrustedExecutionPathsForRequest != nil
    }

    var trustedExecutionPathCandidates: [String] {
        guard let admission = acceptedExecutionAdmission else { return [] }
        return Set(admission.writerLease.allowedRelativePaths + Array(selectedTrustedExecutionPaths)).sorted()
    }

    var isAutomaticExecutionScopeBound: Bool {
        guard let jobId = automaticExecutionJobId else { return false }
        return acceptedExecutionAdmission?.engineeringExecutionJobId == jobId
    }

    private var selectedTrustedExecutionPathsForRequest: [String]? {
        guard let admission = acceptedExecutionAdmission else { return nil }
        return DesktopTrustedExecutionPathSelection.canonicalSubset(
            Array(selectedTrustedExecutionPaths),
            of: admission.writerLease.allowedRelativePaths,
        )
    }

    func setTrustedExecutionPath(_ path: String, selected: Bool) {
        guard !isAutomaticExecutionScopeBound else {
            trustedExecutionIntentStatus = "此 Job 的 immutable requested paths 已由 Web PM 綁定；Desktop 不會擴大或改寫路徑集合。"
            return
        }
        guard let admission = acceptedExecutionAdmission,
              DesktopTrustedExecutionPathSelection.isCanonicalRelativePath(path) else { return }
        if selected {
            guard let narrowed = DesktopTrustedExecutionPathSelection.adding(
                path,
                to: Array(selectedTrustedExecutionPaths),
                within: admission.writerLease.allowedRelativePaths,
            ) else {
                trustedExecutionIntentStatus = "此路徑不在 WriterLease 範圍內，或會擴大目前選取；未送出 Cloud 請求。"
                return
            }
            guard narrowed.count <= DesktopTrustedExecutionPathSelection.maximumRequestedPaths else {
                trustedExecutionIntentStatus = "單次 intent 最多選 64 個已核准路徑；未送出 Cloud 請求。"
                return
            }
            selectedTrustedExecutionPaths = Set(narrowed)
        } else {
            selectedTrustedExecutionPaths.remove(path)
        }
        trustedExecutionIntent = nil
        trustedExecutionIntentStatus = selectedTrustedExecutionPaths.isEmpty
            ? "請選取本次操作需要的最小已核准路徑集合；未選取時不會讀取 intent。"
            : "已選取 \(selectedTrustedExecutionPaths.count) 個已核准路徑；讀取 intent 不會啟動 Codex。"
    }

    func addTrustedExecutionPath(_ path: String) -> Bool {
        guard let admission = acceptedExecutionAdmission,
              let narrowed = DesktopTrustedExecutionPathSelection.adding(
                path,
                to: Array(selectedTrustedExecutionPaths),
                within: admission.writerLease.allowedRelativePaths,
              ),
              narrowed.count <= DesktopTrustedExecutionPathSelection.maximumRequestedPaths else {
            trustedExecutionIntentStatus = "路徑無效、超出 WriterLease 範圍、擴大既有選取，或超過 64 項；未送出 Cloud 請求。"
            return false
        }
        setTrustedExecutionPath(path, selected: true)
        return selectedTrustedExecutionPaths.contains(path)
    }

    var trustedExecutionIntentAction: String? {
        trustedExecutionIntent?.directiveIntent.action
    }

    /// Explicitly resolves the Cloud-approved V2 intent for the accepted
    /// admission. The current bundled child has no production V2 executor or
    /// runtime owner composition yet, so this action never dispatches Codex.
    func resolveTrustedExecutionIntentForActiveCompanion() async {
        guard runtimeLaunchMode.allowsWriterPolling else {
            trustedExecutionIntentStatus = "M2-C identity validation mode blocks Writer intent/admission operations."
            return
        }
        guard canResolveTrustedExecutionIntent,
              let ownerBinding = activeCompanionOwnerBinding,
              let admission = acceptedExecutionAdmission,
              let requestedPaths = selectedTrustedExecutionPathsForRequest else {
            trustedExecutionIntentStatus = "需要有效 Owner binding、已確認 admission、執行中的 Companion 與本次明確路徑選取；沒有讀取或執行指令。"
            return
        }
        isResolvingTrustedExecutionIntent = true
        trustedExecutionIntentStatus = "正在以 Desktop OAuth owner 讀取 Cloud 已驗證的 V2 execution intent。"
        defer { isResolvingTrustedExecutionIntent = false }

        do {
            let before = try currentFreshExecutionAdmissionObservation()
            let readback = try await identityLifecycleService.fetchTrustedExecutionIntent(
                for: ownerBinding,
                admission: admission,
                localObservation: before,
                requestedPaths: requestedPaths,
            )
            let after = try currentFreshExecutionAdmissionObservation()
            guard activeCompanionOwnerBinding == ownerBinding,
                  acceptedExecutionAdmission == admission,
                  selectedTrustedExecutionPathsForRequest == requestedPaths,
                  runtimeService.isCompanionRunning,
                  before.root.path == after.root.path,
                  before.root.normalizedRemoteIdentity == after.root.normalizedRemoteIdentity,
                  before.root.filesystemDeviceId == after.root.filesystemDeviceId,
                  before.root.filesystemInode == after.root.filesystemInode,
                  before.currentBranch == after.currentBranch,
                  let beforeHead = before.currentHead,
                  let afterHead = after.currentHead,
                  beforeHead.caseInsensitiveCompare(afterHead) == .orderedSame,
                  before.currentStatusDigest == after.currentStatusDigest,
                  admission.writerLease.expectedHead.caseInsensitiveCompare(afterHead) == .orderedSame,
                  readback.validates(
                    ownerBinding: ownerBinding,
                    admission: admission,
                    requestedPaths: requestedPaths,
                  ) else {
                trustedExecutionIntent = nil
                trustedExecutionIntentStatus = "Intent 回來時 Owner、lease 或 Repo 已改變；沒有傳送 directive，也沒有執行 Codex。"
                return
            }

            trustedExecutionIntent = readback
            trustedExecutionIntentStatus = "Cloud intent 已驗證並只保留在 Desktop 記憶體（本次路徑：\(requestedPaths.count)）；bundled child 尚無正式 V2 executor／Runtime owner composition，因此沒有送出 directive 或啟動 Codex。"
        } catch {
            trustedExecutionIntent = nil
            trustedExecutionIntentStatus = "Cloud intent 讀取或綁定驗證失敗；未送出 directive，未執行 Codex。"
        }
    }

    /// Manual compatibility entrypoint. Automatic Jobs use the same private
    /// execution path, but only with their exact immutable requestedPaths.
    func executeTrustedDirectiveForActiveCompanion() async {
        guard runtimeLaunchMode.allowsWriterPolling else {
            trustedExecutionIntentStatus = "M2-C identity validation mode blocks Writer execution."
            return
        }
        if let jobId = acceptedExecutionAdmission?.engineeringExecutionJobId,
           jobId == automaticExecutionJobId {
            _ = await executeTrustedDirectiveForActiveCompanion(automaticJobId: jobId)
        } else {
            _ = await executeTrustedDirectiveForActiveCompanion(automaticJobId: nil)
        }
    }

    private func executeTrustedDirectiveForActiveCompanion(automaticJobId: String?) async -> Bool {
        guard runtimeLaunchMode.allowsWriterPolling else { return false }
        let executionAllowed: Bool
        if automaticJobId == nil {
            executionAllowed = canExecuteTrustedDirective
        } else {
            executionAllowed = !isExecutingTrustedDirective
                && !isResolvingTrustedExecutionIntent
                && !isRequestingExecutionAdmission
                && hasLiveAcceptedExecutionAdmission
                && (activeCompanionOwnerBinding?.expiresAt ?? .distantPast) > Date()
                && runtimeService.isCompanionRunning
        }
        guard executionAllowed,
              let ownerBinding = activeCompanionOwnerBinding,
              let admission = acceptedExecutionAdmission,
              let requestedPaths = selectedTrustedExecutionPathsForRequest,
              automaticJobId == nil || (
                admission.engineeringExecutionJobId == automaticJobId
                    && automaticExecutionJobId == automaticJobId
                    && automaticExecutionRequestedPaths == requestedPaths
                    && (automaticJobId.map { !automaticallyDispatchedExecutionJobIds.contains($0) } ?? false)
              ) else {
            trustedExecutionIntentStatus = "需要有效 Owner、未到期 admission、執行中的 Companion 與明確最小路徑；未送出 Execute。"
            return false
        }

        isExecutingTrustedDirective = true
        trustedExecutionIntentStatus = "正在重新驗證 Repo、WriterLease custody、Cloud intent 與 LOCAL_SOURCE_WRITE。"
        defer { isExecutingTrustedDirective = false }

        do {
            let before = try currentFreshExecutionAdmissionObservation()
            let custody = try await identityLifecycleService.fetchWriterLeaseCustodyReadback(
                for: ownerBinding,
                localObservation: before,
            )
            let readback = try await identityLifecycleService.fetchTrustedExecutionIntent(
                for: ownerBinding,
                admission: admission,
                localObservation: before,
                requestedPaths: requestedPaths,
            )
            let after = try currentFreshExecutionAdmissionObservation()
            let lease = admission.writerLease
            guard let leaseExpiry = Self.parseExecutionAdmissionExpiry(lease.expiresAt) else {
                throw DesktopDirectiveRequestV2Error.requestWindowInvalid
            }
            guard activeCompanionOwnerBinding == ownerBinding,
                  acceptedExecutionAdmission == admission,
                  selectedTrustedExecutionPathsForRequest == requestedPaths,
                  runtimeService.isCompanionRunning,
                  before.root.path == after.root.path,
                  before.root.normalizedRemoteIdentity == after.root.normalizedRemoteIdentity,
                  before.root.filesystemDeviceId == after.root.filesystemDeviceId,
                  before.root.filesystemInode == after.root.filesystemInode,
                  before.currentBranch == after.currentBranch,
                  let beforeHead = before.currentHead,
                  let afterHead = after.currentHead,
                  beforeHead.caseInsensitiveCompare(afterHead) == .orderedSame,
                  before.currentStatusDigest == after.currentStatusDigest,
                  leaseExpiry > Date(),
                  custody.resolutionStatus == .active,
                  custody.writerAuthority == .active,
                  let custodyLease = custody.lease,
                  custodyLease.leaseId == lease.leaseId,
                  custodyLease.ownerId == ownerBinding.deviceId,
                  custodyLease.executionRunId == lease.executionRunId,
                  custodyLease.repositoryBindingId == lease.repositoryBindingId,
                  custodyLease.scopeDigest == lease.scopeDigest,
                  custodyLease.expectedHead.caseInsensitiveCompare(lease.expectedHead) == .orderedSame,
                  custodyLease.allowedRelativePaths == lease.allowedRelativePaths,
                  custodyLease.epoch == lease.epoch,
                  custodyLease.fencingToken == lease.fencingToken,
                  custodyLease.expiresAtDate > Date(),
                  lease.expectedHead.caseInsensitiveCompare(afterHead) == .orderedSame,
                  readback.validates(
                    ownerBinding: ownerBinding,
                    admission: admission,
                    requestedPaths: requestedPaths,
                ),
                  readback.allowsSourceMutation(now: Date()) else {
                trustedExecutionIntent = nil
                trustedExecutionIntentStatus = "Execute 前 Owner、admission、lease custody、能力政策或 Repo 已改變；fail closed，未送出。"
                return false
            }

            let directive = try DesktopDirectiveRequestV2.compile(
                readback: readback,
                ownerBinding: ownerBinding,
                admission: admission,
                requestedPaths: requestedPaths,
            )
            // The owner callback validates this exact Cloud-projected intent
            // as soon as the child receives the directive. Retain it before
            // writing to stdin so the callback cannot race a later UI update.
            trustedExecutionIntent = readback
            // Close the local TOCTOU window as far as this product boundary
            // permits: recheck all in-memory identities and the selected scope
            // immediately before writing the single request frame.
            guard activeCompanionOwnerBinding == ownerBinding,
                  acceptedExecutionAdmission == admission,
                  selectedTrustedExecutionPathsForRequest == requestedPaths,
                  runtimeService.isCompanionRunning,
                  leaseExpiry > Date(),
                  readback.allowsSourceMutation(now: Date()),
                  automaticJobId == nil || (
                    automaticExecutionJobId == automaticJobId
                        && automaticExecutionRequestedPaths == requestedPaths
                        && (automaticJobId.map { !automaticallyDispatchedExecutionJobIds.contains($0) } ?? false)
                  ) else {
                trustedExecutionIntent = nil
                trustedExecutionIntentStatus = "V2 Execute 傳送前狀態已改變或 child 不可用；未建立替代權限。"
                return false
            }

            // Record the exact Job before writing. If the transport result is
            // ambiguous, do not risk sending the same Job twice on retry.
            if let automaticJobId {
                automaticallyDispatchedExecutionJobIds.insert(automaticJobId)
            }
            guard runtimeService.sendCompanionDirectiveRequestV2(directive.bridgeEnvelope) else {
                trustedExecutionIntent = nil
                trustedExecutionIntentStatus = "V2 Execute transport 未確認寫入；同一 Job 不會重送以免重複執行。"
                return false
            }

            trustedExecutionIntent = readback
            trustedExecutionIntentStatus = "已送出一筆明確 V2 Execute；等待 Companion execution.event。Codex 執行結果尚未獨立驗證。"
            return true
        } catch {
            trustedExecutionIntent = nil
            trustedExecutionIntentStatus = "Execute 前權限讀回或投影驗證失敗；未送出 directive。"
            return false
        }
    }

    var isExecutionAdmissionAwaitingCompanion: Bool {
        pendingCompanionExecutionAdmission != nil
    }

    /// Explicit product action: obtain one Cloud lease for the current local
    /// observation, then send its token-free projection to the already-started
    /// Companion. This never runs a directive or Codex command.
    func requestExecutionAdmissionForActiveCompanion() async {
        guard runtimeLaunchMode.allowsWriterPolling else {
            executionAdmissionStatus = "M2-C identity validation mode blocks Writer Job/Lease admission."
            return
        }
        guard !automaticExecutionDispatchInProgress, !isApprovingInitialExecutionScope else { return }
        _ = await requestExecutionAdmission(claimedJob: nil, automatic: false)
    }

    func approveInitialExecutionScope(_ job: EngineeringExecutionJobClaim, paths: [String], action: String) async {
        guard runtimeLaunchMode.allowsWriterPolling,
              pendingInitialExecutionScope == job, automaticClaimedJob == job,
              !isApprovingInitialExecutionScope, !isRequestingExecutionAdmission,
              !automaticExecutionDispatchInProgress else { return }
        isApprovingInitialExecutionScope = true
        defer { isApprovingInitialExecutionScope = false }
        do {
            try await identityLifecycleService.approveInitialExecutionScope(for: job, allowedRelativePaths: paths, action: action)
            guard pendingInitialExecutionScope == job else { return }
            pendingInitialExecutionScope = nil
            executionAdmissionStatus = "Cloud 已確認此工作的執行範圍。正在重新驗證准入與租約。"
            scheduleAutomaticExecutionJobPoll()
        } catch {
            guard pendingInitialExecutionScope == job else { return }
            executionAdmissionStatus = "未能確認執行範圍核准。\(error.localizedDescription)"
        }
    }

    private func requestExecutionAdmission(
        claimedJob suppliedJob: EngineeringExecutionJobClaim?,
        automatic: Bool,
    ) async -> Bool {
        guard runtimeLaunchMode.allowsWriterPolling else { return false }
        if acceptedExecutionAdmission != nil, !hasLiveAcceptedExecutionAdmission {
            executionAdmissionExpiryTask?.cancel()
            executionAdmissionExpiryTask = nil
            acceptedExecutionAdmission = nil
            executionAdmissionStatus = "上一份 Cloud WriterLease 已到期；可以為下一次執行重新取得准入。"
        }
        if let pending = pendingCompanionExecutionAdmission {
            guard let expiry = Self.parseExecutionAdmissionExpiry(pending.writerLease.expiresAt),
                  expiry > Date() else {
                pendingCompanionExecutionAdmission = nil
                executionAdmissionStatus = "待確認的 Cloud lease 已到期；舊權限不會重送。"
                return false
            }
            guard activeCompanionOwnerBinding?.bindingId == pending.ownerBindingId,
                  runtimeService.isCompanionRunning else {
                pendingCompanionExecutionAdmission = nil
                executionAdmissionStatus = "Owner binding 或 Companion 已改變；待確認 lease 已清除。"
                return false
            }
            guard runtimeService.bindCompanionExecutionAdmission(pending) else {
                executionAdmissionStatus = "Companion 無法重收同一份 Cloud lease；未建立新准入請求。"
                return false
            }
            executionAdmissionStatus = "已重送同一份 Cloud lease，等待 Companion 確認；沒有建立新執行 Run。"
            return true
        }
        let isRecovery = suppliedJob?.isUnstartedRecoveryCandidate == true
        let existingOwner = isRecovery ? nil : activeCompanionOwnerBinding
        guard !isRequestingExecutionAdmission,
              let authority = identityLifecycleService.currentAuthority,
              existingOwner.map({ $0.expiresAt > Date() }) ?? (automatic && suppliedJob != nil),
              runtimeService.isCompanionRunning,
              acceptedExecutionAdmission == nil else {
            executionAdmissionStatus = "需要有效的 Cloud owner binding 與執行中的 Companion；未送出准入請求。"
            return false
        }

        isRequestingExecutionAdmission = true
        executionAdmissionStatus = "正在讀取目前 Repo，並向 Cloud 重新驗證凍結範圍。"
        defer { isRequestingExecutionAdmission = false }

        do {
            let claimedJob: EngineeringExecutionJobClaim?
            if let suppliedJob {
                claimedJob = suppliedJob
            } else {
                claimedJob = try await identityLifecycleService.claimPendingEngineeringExecutionJob()
            }
            if automatic {
                guard let claimedJob,
                      claimedJob.jobId == automaticExecutionJobId,
                      claimedJob.requestedPaths == automaticExecutionRequestedPaths,
                      DesktopAutomaticExecutionDispatchPolicy.matches(
                        job: claimedJob,
                        authority: authority,
                        intentId: configuration.projectRef,
                      ) else {
                    executionAdmissionStatus = "自動派工的 Job 未與目前 session、device、intent、repository、requested paths 精確相符；fail closed。"
                    return false
                }
            }
            let before = try currentFreshExecutionAdmissionObservation()
            let admissionReceipt = try await identityLifecycleService.admitCurrentExecution(
                for: existingOwner,
                localObservation: before,
                claimedJob: claimedJob,
            )
            if pendingInitialExecutionScope == claimedJob { pendingInitialExecutionScope = nil }
            let readback = admissionReceipt.cloudReadback
            let derivedOwner = claimedJob.flatMap {
                DesktopCompanionOwnerBinding(authority: authority, admitted: readback, job: $0)
            }
            let ownerBinding = isRecovery ? derivedOwner : existingOwner ?? activeCompanionOwnerBinding ?? derivedOwner
            guard let ownerBinding,
                  existingOwner != nil || (
                    ownerBinding.writerLeaseId == readback.writerLease.leaseId &&
                    ownerBinding.writerEpoch == readback.writerLease.epoch &&
                    ownerBinding.writerFencingToken == readback.writerLease.fencingToken
                  ),
                  let binding = DesktopExecutionAdmissionBinding(
                    ownerBinding: ownerBinding,
                    readback: readback,
                    repositoryObservation: admissionReceipt.repositoryObservation,
                    intentId: claimedJob?.intentId,
                ) else {
                executionAdmissionStatus = "准入結果回來時 Repo、Owner binding 或 Companion 已改變；權限沒有送入子程序。"
                return false
            }

            let dispatchPaths: [String]?
            if automatic, let claimedJob {
                guard let paths = DesktopAutomaticExecutionDispatchPolicy.executionPaths(
                    for: claimedJob, leasePaths: binding.writerLease.allowedRelativePaths,
                ) else {
                    executionAdmissionStatus = "已簽發的 Writer 租約與此工作的執行路徑不符。"
                    return false
                }
                dispatchPaths = paths
                if isRecovery {
                    // Keep the exact signed recovery receipt pending until
                    // the existing Desktop wire contract is usable.
                    let recoveryIntent = try await identityLifecycleService.fetchTrustedExecutionIntent(
                        for: ownerBinding, admission: binding, localObservation: before, requestedPaths: paths,
                    )
                    guard recoveryIntent.allowsSourceMutation(), ownerBinding.expiresAt > Date() else {
                        executionAdmissionStatus = "Cloud 尚未提供可派工的單筆寫入權限。"
                        return false
                    }
                }
            } else {
                dispatchPaths = nil
            }
            let after = try currentFreshExecutionAdmissionObservation()
            guard identityLifecycleService.currentAuthority == authority,
                  runtimeService.isCompanionRunning,
                  ownerBinding.expiresAt > Date(),
                  !automatic || (automaticClaimedJob == claimedJob && automaticExecutionJobId == claimedJob?.jobId),
                  claimedJob == nil || readback.engineeringExecutionJobId == claimedJob?.jobId,
                  before.root.path == after.root.path,
                  before.root.normalizedRemoteIdentity == after.root.normalizedRemoteIdentity,
                  before.root.filesystemDeviceId == after.root.filesystemDeviceId,
                  before.root.filesystemInode == after.root.filesystemInode,
                  before.currentBranch == after.currentBranch,
                  let beforeHead = before.currentHead,
                  let afterHead = after.currentHead,
                  beforeHead.caseInsensitiveCompare(afterHead) == .orderedSame,
                  before.currentStatusDigest == after.currentStatusDigest,
                  readback.writerLease.expectedHead.caseInsensitiveCompare(afterHead) == .orderedSame else {
                executionAdmissionStatus = "准入結果回來時 Repo、Cloud authority 或 Companion 已改變；權限沒有送入子程序。"
                return false
            }
            if isRecovery || (existingOwner == nil && activeCompanionOwnerBinding == nil) {
                recordCompanionOwnerBindingDelivery(ownerBinding, succeeded: runtimeService.bindCompanionOwner(ownerBinding))
            }
            guard activeCompanionOwnerBinding == ownerBinding,
                  !automatic || binding.engineeringExecutionJobId == claimedJob?.jobId else {
                executionAdmissionStatus = "Cloud admission 未沿用同一個 Execution Job identity；fail closed。"
                return false
            }
            if let dispatchPaths { automaticExecutionRequestedPaths = dispatchPaths }
            pendingCompanionExecutionAdmission = binding
            guard runtimeService.bindCompanionExecutionAdmission(binding, refreshBridgeCapabilities: isRecovery) else {
                executionAdmissionStatus = "Companion 尚未確認收到 Cloud lease，會重送同一份准入。"
                return false
            }
            executionAdmissionStatus = "Cloud 已簽發本次 lease；等待 construction-only Companion 嚴格解析獨立 execution.admission.binding。"
            return true
        } catch {
            if automatic, let job = suppliedJob, job.isInitialClaim,
               job.successorRootIntentId == nil, job.intentId == configuration.projectRef,
               identityLifecycleService.currentAuthority == authority, automaticClaimedJob == job,
               let rejection = error as? CloudDeviceClientError,
               rejection.statusCode == 409, rejection.cloudErrorCode == "EXECUTION_SCOPE_NOT_ACTIVE" {
                if pendingInitialExecutionScope != job {
                    executionAdmissionStatus = "等待 Owner 或管理員核准此工作所列的執行路徑。"
                    pendingInitialExecutionScope = job
                }
            } else if !automatic || !holdAutomaticExecutionForAmbiguousLease(error, authority: authority) {
                executionAdmissionStatus = "執行准入 fail closed；沒有把權限送給 Companion。"
            }
            return false
        }
    }

    func makeVerifiedTerminalExecutionContext(
        ownerBinding: DesktopCompanionOwnerBinding,
        admission: DesktopExecutionAdmissionBinding,
        terminalProof: DesktopExecutionOwnerProtocolV2.TerminalProof,
        readObservationAnchors: DesktopMCPReadObservationAnchorsV2? = nil,
        now: Date = Date(),
    ) -> DesktopVerifiedTerminalExecutionContext? {
        guard let authority = identityLifecycleService.currentAuthority,
              authority.organizationId == ownerBinding.organizationId,
              authority.workspaceId == ownerBinding.workspaceId,
              authority.sessionId == ownerBinding.sessionId,
              authority.deviceId == ownerBinding.deviceId,
              authority.repositoryId == ownerBinding.repositoryId,
              authority.goalId == ownerBinding.goalId,
              authority.goalVersionId == ownerBinding.goalVersionId,
              authority.goalRepoBindingId == ownerBinding.goalRepoBindingId,
              authority.authorityRevision == ownerBinding.authorityRevision else { return nil }
        guard admission.matches(ownerBinding: ownerBinding),
              let jobId = admission.engineeringExecutionJobId,
              let intentId = admission.intentId,
              terminalProof.status.uppercased() == "COMPLETED",
              terminalProof.canonicalHead.caseInsensitiveCompare(admission.writerLease.expectedHead) == .orderedSame else {
            return nil
        }
        let formatter = ISO8601DateFormatter()
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let context = DesktopVerifiedTerminalExecutionContext(
            organizationId: ownerBinding.organizationId.lowercased(),
            workspaceId: ownerBinding.workspaceId.lowercased(),
            sessionId: ownerBinding.sessionId.lowercased(),
            membershipId: authority.membershipId.lowercased(),
            deviceId: ownerBinding.deviceId.lowercased(),
            intentId: intentId,
            repositoryId: ownerBinding.repositoryId.lowercased(),
            goalId: ownerBinding.goalId.lowercased(),
            goalVersionId: ownerBinding.goalVersionId.lowercased(),
            repositoryBindingId: ownerBinding.goalRepoBindingId.lowercased(),
            authorityRevision: ownerBinding.authorityRevision,
            engineeringExecutionJobId: jobId.lowercased(),
            executionRunId: admission.writerLease.executionRunId.lowercased(),
            writerLeaseId: admission.writerLease.leaseId,
            writerEpoch: admission.writerLease.epoch,
            writerFencingToken: admission.writerLease.fencingToken,
            expectedHead: admission.writerLease.expectedHead.lowercased(),
            terminalProofDigest: terminalProof.terminalProofDigest.lowercased(),
            terminalStatus: "COMPLETED",
            canonicalHead: terminalProof.canonicalHead.lowercased(),
            changedPathsDigest: terminalProof.changedPathsDigest.lowercased(),
            candidateContentDigest: terminalProof.candidateContentDigest?.lowercased(),
            repositoryObservation: admission.repositoryObservation,
            workspaceObservation: terminalProof.workspaceObservation,
            companionInventory: terminalProof.companionInventory,
            // New terminal callbacks require the V2 observation lane. Preserve
            // an incomplete result when an older Companion omitted inventory.
            companionInventoryStatus: terminalProof.companionInventoryStatus ?? .partial,
            readObservationAnchors: readObservationAnchors,
            retainedAt: formatter.string(from: now),
        )
        return context.isValid ? context : nil
    }

    func retainVerifiedTerminalExecutionContext(_ context: DesktopVerifiedTerminalExecutionContext) {
        guard context.isValid else { return }
        let now = Date()
        pendingGoalGitCustodyReadbacks.removeAll { record in
            guard let retainedAt = Self.parseExecutionAdmissionExpiry(record.terminalContext.retainedAt) else { return true }
            return now.timeIntervalSince(retainedAt) > 30 * 24 * 60 * 60
        }
        let retainedKeys = Set(pendingGoalGitCustodyReadbacks.map { $0.terminalContext.key })
        pmAcceptanceReadbackDecisions = pmAcceptanceReadbackDecisions.filter { retainedKeys.contains($0.key) }
        acceptedCandidateEscrowAuthorityReadbacks = acceptedCandidateEscrowAuthorityReadbacks.filter { retainedKeys.contains($0.key) }
        validatedUnsignedGoalGitCustodyFacts = validatedUnsignedGoalGitCustodyFacts.filter { retainedKeys.contains($0.key) }
        validatedExternalDurableCustodyCompositions = validatedExternalDurableCustodyCompositions.filter { retainedKeys.contains($0.key) }
        processGoalGitCustodyPushAuthorities = processGoalGitCustodyPushAuthorities.filter { retainedKeys.contains($0.key) }
        if let existing = pendingGoalGitCustodyReadbacks.first(where: { $0.terminalContext.key == context.key }) {
            guard existing.terminalContext == context else {
                custodyObservationStatus = "同一 job/run 的 terminal facts 發生衝突；保留原記錄並 fail closed。"
                return
            }
        } else {
            guard pendingGoalGitCustodyReadbacks.count < 32 else {
                custodyObservationStatus = "本機 custody readback queue 已達上限；未丟棄或覆寫既有 terminal facts。"
                return
            }
            pendingGoalGitCustodyReadbacks.append(DesktopPendingGoalGitCustodyReadback(terminalContext: context))
        }
        guard persistPendingGoalGitCustodyReadbacks() else {
            custodyObservationStatus = "本機 terminal context 未能持久保存；保留目前記憶體資料，未啟動後續 custody readback。"
            return
        }
        custodyObservationStatus = "已保留 completed Job 的受限 terminal facts；等待精確 PM acceptance 唯讀回讀。"
        // Independent local verification does not authorize Custody or alter
        // the existing PM/release chain. Missing runtime/contract stays local.
        scheduleCandidateBoundVerification(context)
    }

    private func scheduleCandidateBoundVerification(_ context: DesktopVerifiedTerminalExecutionContext) {
        guard pendingCandidateVerifierContexts.enqueue(context) else {
            candidateVerifierStatus = "candidate verifier queue unavailable; no result accepted"
            return
        }
        guard candidateVerifierTask == nil else { return }
        candidateVerifierTask = Task { @MainActor [weak self] in
            guard let self else { return }
            defer { self.candidateVerifierTask = nil }
            while !Task.isCancelled, let context = self.pendingCandidateVerifierContexts.takeNext() {
                await self.verifyPendingCandidate(context)
                self.pendingCandidateVerifierContexts.completeActive()
            }
        }
    }

    private func verifyPendingCandidate(_ context: DesktopVerifiedTerminalExecutionContext) async {
        self.candidateVerifierResults = []
        do {
            guard let current = self.identityLifecycleService.currentAuthority,
                  let binding = current.repositoryBindings.first(where: { $0.repositoryId == context.repositoryId }),
                  let candidateBytesRoot = self.managedCompanionWorkspaceRoot.candidateBytesURL else {
                throw CandidateBoundVerifierProductV1Error.authorityMismatch
            }
            let run = try await self.candidateBoundVerifierProduct.verify(
                context: context, repository: binding.root, candidateBytesRoot: candidateBytesRoot,
                scratchRoot: FileManager.default.temporaryDirectory.resolvingSymlinksInPath(),
                readAuthority: { try await self.identityLifecycleService.fetchCandidateVerifierAuthority(for: context, repository: binding.root) },
            )
            guard self.identityLifecycleService.currentAuthority == current else { throw CandidateBoundVerifierProductV1Error.authorityMismatch }
            self.candidateVerifierResults = run.executedResults
            self.candidateVerifierStatus = run.reusedEvidence.isEmpty
                ? "exact candidate 的本機驗證結果已取得；未建立 Cloud TEST Evidence。"
                : "exact candidate 的 Cloud Candidate Integrity Evidence 已核對可重用；未重跑該 QEMU 驗證器，也未建立重複 Evidence。"
            await publishCandidateIntegrityResults(run.executedResults, context: context, repository: binding.root)
        } catch is ProductVerifierRuntimeRegistryV1Error {
            self.candidateVerifierStatus = "PRODUCT_VERIFIER_ARTIFACT_UNAVAILABLE：尚無受產品管理的 QEMU／guest manifest；未啟動驗證器。"
        } catch {
            self.candidateVerifierStatus = "candidate verifier 的當前權威／契約／bytes 讀回未通過；未接受驗證結果。"
        }
    }

    /// A rejected observation leaves every local result intact and does not stop
    /// a later exact result. This caller only publishes the dedicated proof class.
    func publishCandidateIntegrityResults(_ results: [CandidateBoundVerifierProductResultV1], context: DesktopVerifiedTerminalExecutionContext, repository: RepoRoot) async {
        for result in results where result.result.executionResult == .passed && result.authority.contractSchemaVersion == 2 {
            do {
                let prepared = try await self.identityLifecycleService.prepareCandidateIntegrityEvidence(result: result, context: context, repository: repository)
                guard pendingCandidateIntegrityEvidence.retain(prepared) else { throw CandidateIntegrityEvidenceV1Error.rejected }
                candidateIntegritySubmissionContexts[prepared.envelope.facts.requestId] = (context, repository)
            } catch {
                candidateVerifierStatus = "本機候選驗證結果保留；這筆 proof 的語義／當前權威未通過，未發布 Evidence。"
            }
    }
    await refreshCandidateIntegrityEvidence()
    }

    private func schedulePendingGoalGitCustodyPmReadback() {
        Task { @MainActor [weak self] in
            await self?.refreshPendingGoalGitCustodyPmReadbacks()
        }
        Task { @MainActor [weak self] in await self?.refreshCandidateIntegrityEvidence() }
    }

    /// Observation publication cannot change normal execution or Custody.
    /// Ambiguous failures keep the exact signed request in bounded process memory.
    func refreshCandidateIntegrityEvidence() async {
        guard !isSubmittingCandidateIntegrityEvidence else { return }
        isSubmittingCandidateIntegrityEvidence = true
        defer { isSubmittingCandidateIntegrityEvidence = false }
        for request in pendingCandidateIntegrityEvidence.requests.values.sorted(by: { $0.envelope.facts.requestId < $1.envelope.facts.requestId }) {
            guard let (context, repository) = candidateIntegritySubmissionContexts[request.envelope.facts.requestId] else { continue }
            do {
                let receipt = try await identityLifecycleService.submitCandidateIntegrityEvidence(request: request, context: context, repository: repository)
                guard pendingCandidateIntegrityEvidence.accept(receipt) else { throw CandidateIntegrityEvidenceV1Error.rejected }
                candidateIntegritySubmissionContexts.removeValue(forKey: receipt.requestId)
                if candidateIntegrityEvidenceReceipts.count == 32 { candidateIntegrityEvidenceReceipts.removeFirst() }
                candidateIntegrityEvidenceReceipts.append(receipt)
                candidateVerifierStatus = "Cloud 已建立精確候選完整性 Evidence 與依賴證明；不代表專案功能測試通過。"
            } catch {
                if pendingCandidateIntegrityEvidence.rejectUnadmitted(request.envelope.facts.requestId, error: error) {
                    candidateIntegritySubmissionContexts.removeValue(forKey: request.envelope.facts.requestId)
                }
                candidateVerifierStatus = "候選完整性 proof 尚未取得匹配的 Cloud receipt；只保留未確定結果的精確請求供重試。"
            }
        }
    }

    func refreshPendingGoalGitCustodyPmReadbacks() async {
        guard !isRefreshingCustodyPmAcceptance,
              let authority = identityLifecycleService.currentAuthority else { return }
        isRefreshingCustodyPmAcceptance = true
        defer { isRefreshingCustodyPmAcceptance = false }

        let pending = pendingGoalGitCustodyReadbacks
            .filter { record in
                let context = record.terminalContext
                return pmAcceptanceReadbackDecisions[context.key] == nil
                    && (!context.hasV2CompanionEvidence || context.v2ObservationBlocker() == nil)
                    && context.organizationId == authority.organizationId
                    && context.workspaceId == authority.workspaceId
                    && context.sessionId == authority.sessionId
                    && context.membershipId == authority.membershipId
                    && context.deviceId == authority.deviceId
                    && context.repositoryId == authority.repositoryId
                    && context.goalId == authority.goalId
                    && context.goalVersionId == authority.goalVersionId
                    && context.repositoryBindingId == authority.goalRepoBindingId
                    && context.authorityRevision == authority.authorityRevision
            }
            .prefix(4)
            .map(\.terminalContext)
        for context in pending {
            guard pendingGoalGitCustodyReadbacks.contains(where: {
                $0.terminalContext.key == context.key && $0.terminalContext == context
            }) else { continue }
            do {
                let readback = try await identityLifecycleService.fetchEngineeringExecutionPmAcceptance(for: context)
                guard let readback else { continue }
                guard pendingGoalGitCustodyReadbacks.contains(where: {
                    $0.terminalContext.key == context.key && $0.terminalContext == context
                }) else {
                    continue
                }
                guard ["ACCEPTED", "ACCEPTED_WITH_DECLARED_LIMITS"].contains(readback.decision) else {
                    pmAcceptanceReadbackDecisions[context.key] = readback.decision
                    custodyObservationStatus = "精確 PM acceptance 回讀為 NOT_ACCEPTED；未建立 custody observation。"
                    continue
                }

                // V1 acceptance remains readable for compatibility, but only
                // a candidate-bound V2 decision may enter accepted escrow.
                guard readback.reviewedCandidate.escrowDigest == nil,
                      let candidateDigest = readback.reviewedCandidate.candidateContentDigest,
                      let candidateBytesRoot = managedCompanionWorkspaceRoot.candidateBytesURL else {
                    pmAcceptanceReadbackDecisions[context.key] = readback.decision
                    custodyObservationStatus = "舊版 PM acceptance 已讀回；缺少 V2 candidate identity，未建立 accepted escrow。"
                    continue
                }
                let localCandidate = try await Task.detached(priority: .utility) {
                    try AcceptedCandidateEscrowLocalReadbackV1.read(
                        rootURL: candidateBytesRoot,
                        terminalContext: context,
                        expectedCandidateContentDigest: candidateDigest,
                        expectedChangedPathsDigest: readback.reviewedCandidate.changedPathsDigest,
                    )
                }.value
                guard localCandidate.acceptedDiffSha256.caseInsensitiveCompare(readback.reviewedCandidate.diffSha256) == .orderedSame,
                      localCandidate.changedPathsDigest.caseInsensitiveCompare(context.changedPathsDigest) == .orderedSame else {
                    throw AcceptedCandidateEscrowLocalReadbackError.identityMismatch
                }
                let escrowReadback = try await identityLifecycleService.composeAcceptedCandidateEscrowAuthority(
                    for: context,
                    localCandidate: localCandidate,
                )
                guard pendingGoalGitCustodyReadbacks.contains(where: {
                    $0.terminalContext.key == context.key && $0.terminalContext == context
                }) else {
                    continue
                }
                let repositoryBindings = authority.repositoryBindings.filter {
                    $0.repositoryId == context.repositoryId
                }
                guard let managedWorkspacesRoot = managedCompanionWorkspaceRoot.rootURL,
                      repositoryBindings.count == 1,
                      let registeredRepository = repositoryBindings.first?.root,
                      configuration.roots.contains(where: { $0 == registeredRepository }) else {
                    throw GoalGitCustodyLocalCommitAdapterV1Error.identityMismatch
                }
                let expectedCommitTreeOid = try await Task.detached(priority: .utility) {
                    try GoalGitCustodyLocalCommitAdapterV1.deriveExpectedCommitTreeOid(
                        registeredRepository: registeredRepository,
                        managedWorkspacesRoot: managedWorkspacesRoot,
                        terminalContext: context,
                        acceptedCandidate: localCandidate,
                    )
                }.value
                guard identityLifecycleService.currentAuthority == authority,
                      pendingGoalGitCustodyReadbacks.contains(where: {
                          $0.terminalContext.key == context.key && $0.terminalContext == context
                      }) else {
                    continue
                }
                let validatedUnsignedFacts = try GoalGitCustodyObservationV1FactsProducer.produce(
                    terminalContext: context,
                    pmAcceptance: readback,
                    localCandidate: localCandidate,
                    acceptedAuthority: escrowReadback,
                    expectedCommitTreeOid: expectedCommitTreeOid,
                )
                acceptedCandidateEscrowAuthorityReadbacks[context.key] = escrowReadback
                validatedUnsignedGoalGitCustodyFacts[context.key] = validatedUnsignedFacts
                pmAcceptanceReadbackDecisions[context.key] = readback.decision
                custodyObservationStatus = "PM V2、E1 candidate bytes 與 Cloud accepted escrow authority 已精確對齊；VALIDATED_UNSIGNED_CUSTODY_FACTS 已在本機記憶體建立。等待獨立 0032 external durable admission readback；未簽署或提交 custody。"
            } catch {
                // Leave this exact job/run pending for the next confirmed
                // Desktop heartbeat; error text, candidate bytes and credentials
                // are not saved in Desktop context or status.
                custodyObservationStatus = "PM acceptance／本機 candidate bytes／Cloud escrow readback 目前不可完整驗證；保留同一 job/run context 待下次重試。"
            }
        }

        // PM and accepted-candidate state remain useful while the provider
        // lane is unavailable. Retry only the exact 0032 GET for those retained
        // unsigned facts; never infer durability from the 0031 authority.
        var pendingExternalAdmission: [DesktopVerifiedTerminalExecutionContext] = []
        for record in pendingGoalGitCustodyReadbacks {
            let context = record.terminalContext
            let decision = pmAcceptanceReadbackDecisions[context.key]
            guard pendingExternalAdmission.count < 4,
                  decision.map({ ["ACCEPTED", "ACCEPTED_WITH_DECLARED_LIMITS"].contains($0) }) == true,
                  acceptedCandidateEscrowAuthorityReadbacks[context.key] != nil,
                  validatedUnsignedGoalGitCustodyFacts[context.key] != nil,
                  validatedExternalDurableCustodyCompositions[context.key] == nil,
                  context.organizationId == authority.organizationId,
                  context.workspaceId == authority.workspaceId,
                  context.sessionId == authority.sessionId,
                  context.membershipId == authority.membershipId,
                  context.deviceId == authority.deviceId,
                  context.repositoryId == authority.repositoryId,
                  context.goalId == authority.goalId,
                  context.goalVersionId == authority.goalVersionId,
                  context.repositoryBindingId == authority.goalRepoBindingId,
                  context.authorityRevision == authority.authorityRevision else { continue }
            pendingExternalAdmission.append(context)
        }
        for context in pendingExternalAdmission {
            guard pendingGoalGitCustodyReadbacks.contains(where: {
                $0.terminalContext.key == context.key && $0.terminalContext == context
            }),
                  let acceptedAuthority = acceptedCandidateEscrowAuthorityReadbacks[context.key],
                  let unsignedFacts = validatedUnsignedGoalGitCustodyFacts[context.key] else { continue }
            do {
                guard let admission = try await identityLifecycleService.fetchExternalDurableEscrowAdmission(
                    for: context,
                    acceptedAuthority: acceptedAuthority,
                ) else {
                    custodyObservationStatus = "此 exact job/run 尚無 Cloud 0032 external durable admission；unsigned custody facts 保持 UNKNOWN，未簽署或提交。"
                    continue
                }
                let durableFacts = try GoalGitCustodyObservationV1FactsProducer.addingExternalDurableAdmission(
                    admission,
                    to: unsignedFacts,
                    acceptedAuthority: acceptedAuthority,
                    terminalContext: context,
                )
                guard identityLifecycleService.currentAuthority == authority,
                      pendingGoalGitCustodyReadbacks.contains(where: {
                          $0.terminalContext.key == context.key && $0.terminalContext == context
                      }) else { continue }
                let composition = ValidatedExternalDurableCustodyComposition(
                    terminalContext: context,
                    acceptedAuthority: acceptedAuthority,
                    facts: durableFacts,
                    admission: admission,
                )
                guard composition.isValid else {
                    throw GoalGitCustodyObservationV1FactsProducerError.escrowAuthorityMismatch
                }
                validatedUnsignedGoalGitCustodyFacts[context.key] = durableFacts
                validatedExternalDurableCustodyCompositions[context.key] = composition
                custodyObservationStatus = "Cloud 0032 admission 已與精確 terminal context、0031 accepted authority 與 unsigned custody facts 對齊；仍未簽署或提交 custody。"
            } catch {
                custodyObservationStatus = "Cloud 0032 admission 目前不可完整驗證；保留同一 job/run 與 unsigned facts 待下次重試，未簽署或提交 custody。"
            }
        }

        // The exact device-signed body must reach the private local queue before
        // the first POST. If transport outcome is ambiguous, the next heartbeat
        // submits this same requestId/nonce/signature/body rather than signing a
        // second request. Receipt persistence is the only local advancement.
        let pendingSubmissions = pendingGoalGitCustodyReadbacks.compactMap { record -> DesktopVerifiedTerminalExecutionContext? in
            let context = record.terminalContext
            guard !context.hasV2CompanionEvidence, record.custodyObservationReceipt == nil,
                  validatedExternalDurableCustodyCompositions[context.key]?.isValid == true,
                  context.organizationId == authority.organizationId,
                  context.workspaceId == authority.workspaceId,
                  context.sessionId == authority.sessionId,
                  context.membershipId == authority.membershipId,
                  context.deviceId == authority.deviceId,
                  context.repositoryId == authority.repositoryId,
                  context.goalId == authority.goalId,
                  context.goalVersionId == authority.goalVersionId,
                  context.repositoryBindingId == authority.goalRepoBindingId,
                  context.authorityRevision == authority.authorityRevision else { return nil }
            return context
        }.prefix(4)

        for context in pendingSubmissions {
            guard identityLifecycleService.currentAuthority == authority,
                  let composition = validatedExternalDurableCustodyCompositions[context.key],
                  composition.isValid,
                  let currentIndex = pendingGoalGitCustodyReadbacks.firstIndex(where: {
                      $0.terminalContext.key == context.key && $0.terminalContext == context
                  }),
                  pendingGoalGitCustodyReadbacks[currentIndex].custodyObservationReceipt == nil else { continue }

            let prepared: PreparedGoalGitCustodyObservationRequest
            if let retained = pendingGoalGitCustodyReadbacks[currentIndex].preparedCustodyObservationRequest {
                guard retained.matches(
                    facts: composition.facts.facts,
                    acceptedAuthority: composition.acceptedAuthority,
                    externalDurableAdmission: composition.admission,
                    terminalContext: context,
                ) else {
                    custodyObservationStatus = "保存的 signed custody request 與目前 Cloud admission／terminal facts 不一致；停止重送並 fail closed。"
                    continue
                }
                prepared = retained
            } else {
                do {
                    let newRequest = try await identityLifecycleService.prepareGoalGitCustodyObservation(
                        facts: composition.facts.facts,
                        acceptedAuthority: composition.acceptedAuthority,
                        externalDurableAdmission: composition.admission,
                        terminalContext: context,
                    )
                    guard identityLifecycleService.currentAuthority == authority,
                          validatedExternalDurableCustodyCompositions[context.key]?.isValid == true,
                          pendingGoalGitCustodyReadbacks.indices.contains(currentIndex),
                          pendingGoalGitCustodyReadbacks[currentIndex].terminalContext == context,
                          pendingGoalGitCustodyReadbacks[currentIndex].custodyObservationReceipt == nil else { continue }
                    pendingGoalGitCustodyReadbacks[currentIndex].preparedCustodyObservationRequest = newRequest
                    guard persistPendingGoalGitCustodyReadbacks() else {
                        pendingGoalGitCustodyReadbacks[currentIndex].preparedCustodyObservationRequest = nil
                        custodyObservationStatus = "Exact signed custody request 無法安全持久保存；沒有送出 POST。"
                        continue
                    }
                    prepared = newRequest
                } catch {
                    custodyObservationStatus = "Cloud 0032 composition 無法通過裝置簽署前驗證；沒有提交 custody。"
                    continue
                }
            }

            do {
                let receipt = try await identityLifecycleService.submitGoalGitCustodyObservation(
                    prepared,
                    facts: composition.facts.facts,
                    acceptedAuthority: composition.acceptedAuthority,
                    externalDurableAdmission: composition.admission,
                    terminalContext: context,
                )
                guard identityLifecycleService.currentAuthority == authority,
                      validatedExternalDurableCustodyCompositions[context.key]?.isValid == true,
                      let receiptIndex = pendingGoalGitCustodyReadbacks.firstIndex(where: {
                          $0.terminalContext.key == context.key && $0.terminalContext == context
                      }),
                      pendingGoalGitCustodyReadbacks[receiptIndex].preparedCustodyObservationRequest == prepared,
                      pendingGoalGitCustodyReadbacks[receiptIndex].custodyObservationReceipt == nil else { continue }
                pendingGoalGitCustodyReadbacks[receiptIndex].custodyObservationReceipt = receipt
                guard persistPendingGoalGitCustodyReadbacks() else {
                    pendingGoalGitCustodyReadbacks[receiptIndex].custodyObservationReceipt = nil
                    custodyObservationStatus = "Cloud receipt 已回讀，但本機 receipt 無法持久保存；保留原 exact request 供冪等重試，未推進 closeout。"
                    continue
                }
                custodyObservationStatus = "Cloud custody receipt 已驗證並持久保存；尚未推進 Goal closeout 或宣稱 source custody closed。"
            } catch {
                custodyObservationStatus = "custody POST 結果未能確認；保留同一 requestId／nonce／signature／body，下次只重送此 exact request。"
            }
        }

        await processPendingGoalGitCustodyV2(authority: authority)
        await processCommitEligibleCustodyReadbacks()
        await resumePendingGoalGitCustodyPostPushV2()
    }

    /// V2 is submitted through its own signed contract. Persist exact facts
    /// and request before POST, and reuse them together after an ambiguous reply.
    private func processPendingGoalGitCustodyV2(authority: DesktopIdentityAuthority) async {
        let contexts = pendingGoalGitCustodyReadbacks.compactMap { record -> DesktopVerifiedTerminalExecutionContext? in
            let context = record.terminalContext
            guard context.hasV2CompanionEvidence, context.v2ObservationBlocker() == nil,
                  record.custodyObservationV2Receipt == nil,
                  validatedExternalDurableCustodyCompositions[context.key]?.isValid == true,
                  context.organizationId == authority.organizationId, context.workspaceId == authority.workspaceId,
                  context.sessionId == authority.sessionId, context.deviceId == authority.deviceId,
                  context.goalId == authority.goalId, context.repositoryId == authority.repositoryId,
                  context.repositoryBindingId == authority.goalRepoBindingId,
                  context.authorityRevision == authority.authorityRevision else { return nil }
            return context
        }.prefix(4)

        for context in contexts {
            guard identityLifecycleService.currentAuthority == authority,
                  let composition = validatedExternalDurableCustodyCompositions[context.key], composition.isValid,
                  let index = pendingGoalGitCustodyReadbacks.firstIndex(where: { $0.terminalContext == context }),
                  pendingGoalGitCustodyReadbacks[index].custodyObservationV2Receipt == nil else { continue }
            do {
                let facts: GoalGitCustodyObservationV2Facts
                let prepared: PreparedGoalGitCustodyObservationV2Request
                if let savedFacts = pendingGoalGitCustodyReadbacks[index].custodyObservationV2Facts,
                   let savedRequest = pendingGoalGitCustodyReadbacks[index].preparedCustodyObservationV2Request {
                    guard savedRequest.matches(savedFacts) else { continue }
                    facts = savedFacts
                    prepared = savedRequest
                } else {
                    guard pendingGoalGitCustodyReadbacks[index].custodyObservationV2Facts == nil,
                          pendingGoalGitCustodyReadbacks[index].preparedCustodyObservationV2Request == nil else { continue }
                    let result = try await identityLifecycleService.prepareGoalGitCustodyObservationV2(
                        v1: composition.facts.facts, acceptedAuthority: composition.acceptedAuthority,
                        externalDurableAdmission: composition.admission, terminalContext: context,
                    )
                    guard identityLifecycleService.currentAuthority == authority,
                          pendingGoalGitCustodyReadbacks.indices.contains(index),
                          pendingGoalGitCustodyReadbacks[index].terminalContext == context,
                          pendingGoalGitCustodyReadbacks[index].custodyObservationV2Receipt == nil else { continue }
                    facts = result.0
                    prepared = result.1
                    pendingGoalGitCustodyReadbacks[index].custodyObservationV2Facts = facts
                    pendingGoalGitCustodyReadbacks[index].preparedCustodyObservationV2Request = prepared
                    guard persistPendingGoalGitCustodyReadbacks() else {
                        pendingGoalGitCustodyReadbacks[index].custodyObservationV2Facts = nil
                        pendingGoalGitCustodyReadbacks[index].preparedCustodyObservationV2Request = nil
                        custodyObservationStatus = "V2 signed request 無法安全持久保存；未提交。"
                        continue
                    }
                }
                let receipt = try await identityLifecycleService.submitGoalGitCustodyObservationV2(
                    prepared, facts: facts, acceptedAuthority: composition.acceptedAuthority,
                    externalDurableAdmission: composition.admission, terminalContext: context,
                )
                guard identityLifecycleService.currentAuthority == authority,
                      let currentIndex = pendingGoalGitCustodyReadbacks.firstIndex(where: { $0.terminalContext == context }),
                      pendingGoalGitCustodyReadbacks[currentIndex].preparedCustodyObservationV2Request == prepared,
                      pendingGoalGitCustodyReadbacks[currentIndex].custodyObservationV2Receipt == nil else { continue }
                pendingGoalGitCustodyReadbacks[currentIndex].custodyObservationV2Receipt = receipt
                guard persistPendingGoalGitCustodyReadbacks() else {
                    pendingGoalGitCustodyReadbacks[currentIndex].custodyObservationV2Receipt = nil
                    continue
                }
                custodyObservationStatus = "V2 Cloud custody receipt 已保存；未授權本機 Git 動作。"
            } catch {
                custodyObservationStatus = "V2 custody 未取得匹配的 Cloud receipt；保留原簽署請求供有效證據範圍內重試。"
            }
        }
    }

    /// Advances only a persisted, exact COMMIT_ELIGIBLE receipt. A fresh
    /// authenticated current-revision readback produces the 15-second permit;
    /// the local Git adapter rechecks it immediately before its one commit.
    /// The post-commit signed request is persisted in a separate queue slot
    /// before POST and reused byte-for-byte after an ambiguous response.
    private func processCommitEligibleCustodyReadbacks() async {
        guard let authority = identityLifecycleService.currentAuthority else { return }
        let candidates = pendingGoalGitCustodyReadbacks
            .filter { record in
                record.initialCustodyObservationReceipt?.state == "COMMIT_ELIGIBLE"
                    && record.postCommitCustodyObservationReceipt == nil
            }
            .prefix(4)

        for snapshot in candidates {
            let context = snapshot.terminalContext
            guard identityLifecycleService.currentAuthority == authority,
                  context.organizationId == authority.organizationId,
                  context.workspaceId == authority.workspaceId,
                  context.sessionId == authority.sessionId,
                  context.membershipId == authority.membershipId,
                  context.deviceId == authority.deviceId,
                  context.repositoryId == authority.repositoryId,
                  context.goalId == authority.goalId,
                  context.goalVersionId == authority.goalVersionId,
                  context.repositoryBindingId == authority.goalRepoBindingId,
                  context.authorityRevision == authority.authorityRevision,
                  let acceptedAuthority = acceptedCandidateEscrowAuthorityReadbacks[context.key],
                  let composition = validatedExternalDurableCustodyCompositions[context.key],
                  let initialReceipt = snapshot.initialCustodyObservationReceipt,
                  initialReceipt.state == "COMMIT_ELIGIBLE",
                  pendingGoalGitCustodyReadbacks.contains(where: {
                      $0.terminalContext == context
                          && $0.initialCustodyObservationReceipt == initialReceipt
                  }) else { continue }
            // V2 retains the actual V1-shaped facts projection inside its
            // signed envelope. Subsequent V1 observations get their own signature.
            let originalFacts = snapshot.custodyObservationV2Facts?.v1 ?? composition.facts.facts
            guard composition.isValid,
                  composition.terminalContext == context else { continue }

            do {
                let prepared: PreparedGoalGitCustodyObservationRequest
                let postCommitFacts: GoalGitCustodyObservationV1Facts

                if let retained = snapshot.postCommitPreparedCustodyObservationRequest {
                    guard let readback = snapshot.postCommitReadback,
                          let request = try? JSONDecoder().decode(
                              GoalGitCustodyObservationV1Request.self,
                              from: retained.encodedBody,
                          ),
                          request.requestVersion == 1,
                          request.purpose == "GOAL_GIT_CUSTODY_OBSERVATION",
                          retained.requestId == request.facts.requestId,
                          GoalGitCustodyObservationV1FactsProducer.postCommitFactsMatch(
                              request.facts,
                              from: originalFacts,
                              readback: readback,
                          ),
                          retained.matches(
                              facts: request.facts,
                              acceptedAuthority: acceptedAuthority,
                              externalDurableAdmission: composition.admission,
                              terminalContext: context,
                          ) else {
                        custodyObservationStatus = "已保存的 post-commit signed request 與精確 Git readback／Cloud admission 不一致；停止重送。"
                        continue
                    }
                    prepared = retained
                    postCommitFacts = request.facts
                } else {
                    let matchingRepositoryBindings = authority.repositoryBindings.filter {
                        $0.repositoryId == context.repositoryId
                    }
                    guard let candidateBytesRoot = managedCompanionWorkspaceRoot.candidateBytesURL,
                          let managedWorkspacesRoot = managedCompanionWorkspaceRoot.rootURL,
                          matchingRepositoryBindings.count == 1,
                          let registeredRepository = matchingRepositoryBindings.first?.root,
                          configuration.roots.contains(where: { $0 == registeredRepository }) else {
                        custodyObservationStatus = "缺少精確 registered repository 或 managed worktree root；未執行本機 commit。"
                        continue
                    }

                    let localCandidate = try await Task.detached(priority: .utility) {
                        try AcceptedCandidateEscrowLocalReadbackV1.read(
                            rootURL: candidateBytesRoot,
                            terminalContext: context,
                            expectedCandidateContentDigest: originalFacts.observation.currentCandidateBytesDigest,
                            expectedChangedPathsDigest: originalFacts.changedPathsDigest,
                        )
                    }.value
                    guard localCandidate.candidateContentDigest.caseInsensitiveCompare(
                              acceptedAuthority.candidateContentDigest,
                          ) == .orderedSame,
                          localCandidate.acceptedDiffSha256.caseInsensitiveCompare(originalFacts.diffSha256) == .orderedSame,
                          localCandidate.changedPaths == originalFacts.observation.changedPaths,
                          localCandidate.changedPathsDigest.caseInsensitiveCompare(context.changedPathsDigest) == .orderedSame,
                          identityLifecycleService.currentAuthority == authority,
                          pendingGoalGitCustodyReadbacks.contains(where: {
                              $0.terminalContext == context
                                  && $0.initialCustodyObservationReceipt == initialReceipt
                          }) else {
                        custodyObservationStatus = "E1 candidate bytes 不再與 accepted authority／terminal facts 完全一致；未執行本機 commit。"
                        continue
                    }

                    guard let permit = await authorizeExactLocalCustodyCommitAction(
                        for: context.key,
                    ),
                          permit.isFresh(),
                          identityLifecycleService.currentAuthority == authority else {
                        custodyObservationStatus = "Fresh authenticated COMMIT_ELIGIBLE readback 未通過；未執行本機 commit。"
                        continue
                    }

                    let postCommitReadback: GoalGitCustodyPostCommitReadbackV1
                    if let retainedReadback = snapshot.postCommitReadback {
                        postCommitReadback = retainedReadback
                    } else {
                        postCommitReadback = try await Task.detached(priority: .utility) {
                            try GoalGitCustodyLocalCommitAdapterV1.commitExactCandidate(
                                registeredRepository: registeredRepository,
                                managedWorkspacesRoot: managedWorkspacesRoot,
                                terminalContext: context,
                                permit: permit,
                                acceptedCandidate: localCandidate,
                            )
                        }.value

                        guard identityLifecycleService.currentAuthority == authority,
                              let index = pendingGoalGitCustodyReadbacks.firstIndex(where: {
                                  $0.terminalContext == context
                                      && $0.initialCustodyObservationReceipt == initialReceipt
                              }) else {
                            custodyObservationStatus = "Local commit readback returned after authority or queue state changed; no signing or POST."
                            continue
                        }
                        pendingGoalGitCustodyReadbacks[index].postCommitReadback = postCommitReadback
                        guard persistPendingGoalGitCustodyReadbacks() else {
                            pendingGoalGitCustodyReadbacks[index].postCommitReadback = nil
                            custodyObservationStatus = "Local commit 已完成，但 exact post-commit readback 無法持久保存；未簽署或 POST，將以同一 candidate 做唯讀恢復驗證。"
                            continue
                        }
                    }

                    let unsigned = try GoalGitCustodyObservationV1FactsProducer.producePostCommit(
                        from: originalFacts,
                        admission: permit,
                        readback: postCommitReadback,
                    )
                    let enrichedPostCommitFacts: GoalGitCustodyObservationV1Facts
                    do {
                        let remoteObservation = try await Task.detached(priority: .utility) {
                            try GoalGitCustodyLocalCommitAdapterV1.observeExactPostCommitRemote(
                                registeredRepository: registeredRepository,
                                managedWorkspacesRoot: managedWorkspacesRoot,
                                terminalContext: context,
                                readback: postCommitReadback,
                            )
                        }.value
                        enrichedPostCommitFacts = try remoteObservation.applying(to: unsigned.facts)
                    } catch {
                        // Remote observation is a separate lane. Its failure
                        // must not undo the exact local COMMITTED custody path.
                        enrichedPostCommitFacts = unsigned.facts
                    }
                    guard identityLifecycleService.currentAuthority == authority,
                          let currentComposition = validatedExternalDurableCustodyCompositions[context.key],
                          currentComposition.isValid,
                          currentComposition.terminalContext == context,
                          currentComposition.acceptedAuthority == acceptedAuthority,
                          currentComposition.facts == composition.facts,
                          currentComposition.admission.hasSameAuthenticatedReadback(as: composition.admission) else {
                        custodyObservationStatus = "Cloud custody composition changed after local Git readback; no post-commit signing or POST."
                        continue
                    }
                    let newRequest = try await identityLifecycleService.prepareGoalGitCustodyObservation(
                        facts: enrichedPostCommitFacts,
                        acceptedAuthority: acceptedAuthority,
                        externalDurableAdmission: composition.admission,
                        terminalContext: context,
                    )
                    guard identityLifecycleService.currentAuthority == authority,
                          newRequest.matches(
                              facts: enrichedPostCommitFacts,
                              acceptedAuthority: acceptedAuthority,
                              externalDurableAdmission: composition.admission,
                              terminalContext: context,
                          ),
                          let index = pendingGoalGitCustodyReadbacks.firstIndex(where: {
                              $0.terminalContext == context
                                  && $0.initialCustodyObservationReceipt == initialReceipt
                          }) else {
                        custodyObservationStatus = "Post-commit custody request lost its exact authority join; no POST."
                        continue
                    }
                    pendingGoalGitCustodyReadbacks[index].postCommitPreparedCustodyObservationRequest = newRequest
                    guard persistPendingGoalGitCustodyReadbacks() else {
                        pendingGoalGitCustodyReadbacks[index].postCommitPreparedCustodyObservationRequest = nil
                        custodyObservationStatus = "Exact post-commit signed request 無法安全持久保存；沒有送出 POST。"
                        continue
                    }
                    prepared = newRequest
                    postCommitFacts = enrichedPostCommitFacts
                }

                guard identityLifecycleService.currentAuthority == authority,
                      let currentComposition = validatedExternalDurableCustodyCompositions[context.key],
                      currentComposition.isValid,
                      currentComposition.terminalContext == context,
                      currentComposition.acceptedAuthority == acceptedAuthority,
                      currentComposition.facts == composition.facts,
                      currentComposition.admission.hasSameAuthenticatedReadback(as: composition.admission),
                      pendingGoalGitCustodyReadbacks.contains(where: {
                          $0.terminalContext == context
                              && $0.initialCustodyObservationReceipt == initialReceipt
                              && $0.postCommitPreparedCustodyObservationRequest == prepared
                              && $0.postCommitCustodyObservationReceipt == nil
                      }) else {
                    custodyObservationStatus = "Post-commit request authority changed before submission; request remains queued without POST."
                    continue
                }

                let receipt = try await identityLifecycleService.submitGoalGitCustodyObservation(
                    prepared,
                    facts: postCommitFacts,
                    acceptedAuthority: acceptedAuthority,
                    externalDurableAdmission: composition.admission,
                    terminalContext: context,
                )
                guard receipt.state == "COMMITTED",
                      receipt.custodyId == initialReceipt.custodyId,
                      receipt.revision > initialReceipt.revision,
                      receipt.revisionId != initialReceipt.revisionId,
                      receipt.decisionDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
                      identityLifecycleService.currentAuthority == authority,
                      let receiptIndex = pendingGoalGitCustodyReadbacks.firstIndex(where: {
                          $0.terminalContext == context
                              && $0.initialCustodyObservationReceipt == initialReceipt
                              && $0.postCommitPreparedCustodyObservationRequest == prepared
                              && $0.postCommitCustodyObservationReceipt == nil
                      }) else {
                    custodyObservationStatus = "Cloud returned no exact COMMITTED receipt for the post-commit request; exact request remains queued and Goal closeout is not advanced."
                    continue
                }

                pendingGoalGitCustodyReadbacks[receiptIndex].postCommitCustodyObservationReceipt = receipt
                guard persistPendingGoalGitCustodyReadbacks() else {
                    pendingGoalGitCustodyReadbacks[receiptIndex].postCommitCustodyObservationReceipt = nil
                    custodyObservationStatus = "Cloud COMMITTED receipt 回讀成功但無法本機持久保存；保留同一 signed request 供冪等重試。"
                    continue
                }
                if postCommitFacts.observation.remoteObservedAt != nil {
                    do {
                        let pushAuthority = try await identityLifecycleService.fetchGoalGitCustodyPushAuthority(
                            receipt: receipt,
                            preparedRequest: prepared,
                            facts: postCommitFacts,
                            acceptedAuthority: acceptedAuthority,
                            externalDurableAdmission: composition.admission,
                            terminalContext: context,
                        )
                        guard identityLifecycleService.currentAuthority == authority,
                              let currentComposition = validatedExternalDurableCustodyCompositions[context.key],
                              currentComposition.isValid,
                              currentComposition.terminalContext == context,
                              currentComposition.acceptedAuthority == acceptedAuthority,
                              currentComposition.admission.hasSameAuthenticatedReadback(as: composition.admission),
                              pendingGoalGitCustodyReadbacks.contains(where: {
                                  $0.terminalContext == context
                                      && $0.postCommitPreparedCustodyObservationRequest == prepared
                                      && $0.postCommitCustodyObservationReceipt == receipt
                              }),
                              pushAuthority.matches(
                                  receipt: receipt,
                                  preparedRequest: prepared,
                                  facts: postCommitFacts,
                                  acceptedAuthority: acceptedAuthority,
                                  terminalContext: context,
                              ) else {
                            processGoalGitCustodyPushAuthorities.removeValue(forKey: context.key)
                            custodyObservationStatus = "Cloud COMMITTED custody 已保存，但 push authority readback 在最後身分比對時失效；沒有 push。"
                            continue
                        }
                        processGoalGitCustodyPushAuthorities[context.key] = pushAuthority
                        custodyObservationStatus = "Exact local commit 與 Cloud COMMITTED custody receipt 已持久保存；Cloud fast-forward-only push authority 僅留在記憶體，未執行 push。"
                    } catch {
                        processGoalGitCustodyPushAuthorities.removeValue(forKey: context.key)
                        custodyObservationStatus = "Exact local commit 與 Cloud COMMITTED custody receipt 已持久保存；Cloud 未簽發可用 push authority，未執行 push。"
                    }
                } else {
                    processGoalGitCustodyPushAuthorities.removeValue(forKey: context.key)
                    custodyObservationStatus = "Exact local commit 與 Cloud COMMITTED custody receipt 已持久保存；缺少 fresh remote observation，未請求 push authority，未執行 push。"
                }
            } catch {
                // Keep only bounded status. The exact signed request, if one
                // was durably queued, is retried unchanged on the next pulse.
                custodyObservationStatus = "Local commit／post-commit custody progress 未能完整確認；保留同一 job/run 與已持久證據，未推送或宣稱 closeout。"
            }
        }
    }

    /// Returns a still-current Cloud-issued push grant to a future exact Git
    /// adapter. The opaque grant is removed from this process-memory cache on
    /// consumption and is never persisted. This method performs no push.
    func takeGoalGitCustodyPushAuthority(
        for terminalContextKey: String,
        now: Date = Date(),
    ) -> CloudVerifiedGoalGitCustodyPushAuthorityV1? {
        guard let authority = identityLifecycleService.currentAuthority,
              let record = pendingGoalGitCustodyReadbacks.first(where: {
                  $0.terminalContext.key == terminalContextKey
              }) else { return nil }
        let repositoryBindings = authority.repositoryBindings.filter {
            $0.repositoryId == record.terminalContext.repositoryId
        }
        guard let grant = processGoalGitCustodyPushAuthorities[terminalContextKey],
              let receipt = record.postCommitCustodyObservationReceipt,
              let prepared = record.postCommitPreparedCustodyObservationRequest,
              receipt.state == "COMMITTED",
              let acceptedAuthority = acceptedCandidateEscrowAuthorityReadbacks[terminalContextKey],
              let composition = validatedExternalDurableCustodyCompositions[terminalContextKey],
              composition.isValid,
              composition.terminalContext == record.terminalContext,
              let request = try? JSONDecoder().decode(
                  GoalGitCustodyObservationV1Request.self,
                  from: prepared.encodedBody,
              ),
              request.requestVersion == 1,
              request.purpose == "GOAL_GIT_CUSTODY_OBSERVATION",
              prepared.requestId == request.facts.requestId,
              prepared.matches(
                  facts: request.facts,
                  acceptedAuthority: acceptedAuthority,
                  externalDurableAdmission: composition.admission,
                  terminalContext: record.terminalContext,
              ),
              record.terminalContext.organizationId == authority.organizationId,
              record.terminalContext.workspaceId == authority.workspaceId,
              record.terminalContext.sessionId == authority.sessionId,
              record.terminalContext.membershipId == authority.membershipId,
              record.terminalContext.deviceId == authority.deviceId,
              record.terminalContext.repositoryId == authority.repositoryId,
              record.terminalContext.goalId == authority.goalId,
              record.terminalContext.goalVersionId == authority.goalVersionId,
              record.terminalContext.repositoryBindingId == authority.goalRepoBindingId,
              record.terminalContext.authorityRevision == authority.authorityRevision,
              repositoryBindings.count == 1,
              let registeredRepository = repositoryBindings.first?.root,
              configuration.roots.contains(where: { $0 == registeredRepository }),
              let remoteIdentity = registeredRepository.normalizedRemoteIdentity,
              Self.normalizeRemoteIdentity(remoteIdentity) == grant.remoteIdentity,
              let defaultBranch = registeredRepository.defaultBranch,
              request.facts.branch == defaultBranch,
              request.facts.observation.branchRef == grant.ref,
              request.facts.observation.remoteHead?.caseInsensitiveCompare(grant.expectedRemoteHead) == .orderedSame,
              request.facts.observation.committedSha?.caseInsensitiveCompare(grant.commitSha) == .orderedSame,
              grant.matches(
                  receipt: receipt,
                  preparedRequest: prepared,
                  facts: request.facts,
                  acceptedAuthority: acceptedAuthority,
                  terminalContext: record.terminalContext,
                  now: now,
              ) else {
            processGoalGitCustodyPushAuthorities.removeValue(forKey: terminalContextKey)
            return nil
        }

        processGoalGitCustodyPushAuthorities.removeValue(forKey: terminalContextKey)
        return grant
    }

    /// Product caller for the exact custody push. The Cloud PUSH authorization
    /// is consumed before the one-shot Cloud grant is taken or the Git adapter
    /// can run. Tests inject mock runners; this method is not invoked by the
    /// current automatic custody readback loop.
    @discardableResult
    func executeAuthorizedGoalGitCustodyPush(
        for terminalContextKey: String,
        now: Date = Date(),
        commandRunner: any GoalGitCustodyPushGitCommandRunningV1 = GoalGitCustodyPushGitProcessRunnerV1(),
        remoteCommandRunner: any GoalGitCustodyRemoteGitCommandRunningV1 = GoalGitCustodyRemoteGitProcessRunnerV1(),
        scratchRoot: URL = FileManager.default.temporaryDirectory,
    ) async -> GoalGitCustodyObservationCloudReadback? {
        guard materialApprovalState == .approved,
              pendingMaterialOperation == nil,
              let materialReadback = materialAuthorizationReadback,
              materialReadback.operation == .push,
              let authority = identityLifecycleService.currentAuthority,
              let record = pendingGoalGitCustodyReadbacks.first(where: {
                  $0.terminalContext.key == terminalContextKey
              }),
              let receipt = record.postCommitCustodyObservationReceipt,
              receipt.state == "COMMITTED",
              let prepared = record.postCommitPreparedCustodyObservationRequest,
              let postCommit = record.postCommitReadback,
              let acceptedAuthority = acceptedCandidateEscrowAuthorityReadbacks[terminalContextKey],
              let composition = validatedExternalDurableCustodyCompositions[terminalContextKey],
              composition.isValid,
              composition.terminalContext == record.terminalContext,
              composition.acceptedAuthority == acceptedAuthority,
              let rootURL = managedCompanionWorkspaceRoot.rootURL,
              let capability = identityLifecycleService.currentReadonlyCapabilityGrant(now: now),
              let materialBackend = identityLifecycleService.currentMaterialAuthorizationCloudAPI(),
              let request = try? JSONDecoder().decode(GoalGitCustodyObservationV1Request.self, from: prepared.encodedBody),
              request.requestVersion == 1,
              request.purpose == "GOAL_GIT_CUSTODY_OBSERVATION",
              prepared.requestId == request.facts.requestId,
              prepared.matches(
                  facts: request.facts,
                  acceptedAuthority: acceptedAuthority,
                  externalDurableAdmission: composition.admission,
                  terminalContext: record.terminalContext,
              ),
              record.terminalContext.organizationId == authority.organizationId,
              record.terminalContext.workspaceId == authority.workspaceId,
              record.terminalContext.sessionId == authority.sessionId,
              record.terminalContext.membershipId == authority.membershipId,
              record.terminalContext.deviceId == authority.deviceId,
              record.terminalContext.repositoryId == authority.repositoryId,
              record.terminalContext.goalId == authority.goalId,
              record.terminalContext.goalVersionId == authority.goalVersionId,
              record.terminalContext.repositoryBindingId == authority.goalRepoBindingId,
              record.terminalContext.authorityRevision == authority.authorityRevision else {
            custodyObservationStatus = "Exact PUSH material authorization, committed custody, or active Cloud identity is unavailable; no push was attempted."
            return nil
        }

        let terminalContext = record.terminalContext
        let facts = request.facts
        let pushContext = GoalGitCustodyPushContextV1(
            receipt: receipt,
            preparedRequest: prepared,
            facts: facts,
            acceptedAuthority: acceptedAuthority,
            terminalContext: terminalContext,
        )
        do {
            // Refresh the ephemeral Cloud push authority immediately before
            // the material-authorization consume, since its TTL is only 15 s.
            let previewGrant = try await identityLifecycleService.fetchGoalGitCustodyPushAuthority(
                receipt: receipt,
                preparedRequest: prepared,
                facts: facts,
                acceptedAuthority: acceptedAuthority,
                externalDurableAdmission: composition.admission,
                terminalContext: terminalContext,
            )
            guard identityLifecycleService.currentAuthority == authority,
                  pendingGoalGitCustodyReadbacks.contains(where: { $0 == record }),
                  acceptedCandidateEscrowAuthorityReadbacks[terminalContextKey] == acceptedAuthority,
                  let currentComposition = validatedExternalDurableCustodyCompositions[terminalContextKey],
                  currentComposition.isValid,
                  currentComposition.terminalContext == terminalContext,
                  currentComposition.admission.hasSameAuthenticatedReadback(as: composition.admission) else {
                throw GoalGitCustodyPushMaterialAuthorizationError.authorizationMismatch
            }
            processGoalGitCustodyPushAuthorities[terminalContextKey] = previewGrant
            let identity = try GoalGitCustodyPushAuthorizationIdentityV1.derive(
                context: pushContext,
                grant: previewGrant,
                now: Date(),
            )
            let binding = GoalGitCustodyPushAuthorizationBindingV1(
                identity: identity,
                terminalContext: terminalContext,
                grant: previewGrant,
            )
            let registeredBindings = authority.repositoryBindings.filter {
                $0.repositoryId == terminalContext.repositoryId
            }
            guard registeredBindings.count == 1,
                  let registeredRepository = registeredBindings.first?.root,
                  configuration.roots.contains(where: { $0 == registeredRepository }),
                  let workspaceIdentity = terminalContext.workspaceObservation?.workspaceIdentity else {
                throw GoalGitCustodyPushMaterialAuthorizationError.authorizationMismatch
            }
            let candidateWorktree = try GoalGitCustodyLocalCommitAdapterV1.resolveExactManagedWorktree(
                root: rootURL,
                identity: workspaceIdentity,
                registeredRepository: try GoalGitCustodyLocalCommitAdapterV1.canonicalDirectory(registeredRepository.path),
                commandRunner: GoalGitCustodyLocalGitProcessRunnerV1(),
            )

            let pushResult = try await GoalGitCustodyPushMaterialAuthorizationV1.run(
                readback: materialReadback,
                binding: binding,
                previewGrant: previewGrant,
                capability: capability,
                backend: materialBackend,
                now: Date(),
                takeGrant: { [weak self] in
                    guard let self,
                          let grant = self.takeGoalGitCustodyPushAuthority(for: terminalContextKey, now: Date()) else {
                        throw GoalGitCustodyPushMaterialAuthorizationError.authorizationUnavailable
                    }
                    return grant
                },
                invokeAdapter: { [self] grant, materialAuthorization in
                    guard let cloudGrant = grant as? CloudVerifiedGoalGitCustodyPushAuthorityV1 else {
                        throw GoalGitCustodyPushMaterialAuthorizationError.authorizationMismatch
                    }
                    return try GoalGitCustodyFastForwardPushAdapterV1.pushExactCommit(
                        registeredRepository: registeredRepository,
                        managedWorkspacesRoot: rootURL,
                        terminalContext: terminalContext,
                        postCommit: postCommit,
                        context: pushContext,
                        grant: cloudGrant,
                        materialAuthorization: materialAuthorization,
                        consumption: goalGitCustodyPushAuthorityConsumption,
                        remoteObservation: {
                            try GoalGitCustodyRemoteObservationProducerV1.observe(
                                registeredRepository: registeredRepository,
                                candidateCommit: cloudGrant.commitSha,
                                baselineCommit: facts.baselineCommit,
                                candidateWorktree: candidateWorktree,
                                scratchRoot: scratchRoot,
                                commandRunner: remoteCommandRunner,
                            )
                        },
                        commandRunner: commandRunner,
                    )
                },
            )
            guard identityLifecycleService.currentAuthority == authority,
                  pendingGoalGitCustodyReadbacks.contains(where: {
                      $0.terminalContext == terminalContext
                          && $0.postCommitCustodyObservationReceipt == receipt
                          && $0.postCommitPreparedCustodyObservationRequest == prepared
                  }) else {
                custodyObservationStatus = "Push returned after custody identity changed; post-push observation was not submitted."
                return nil
            }
            return await submitPostPushGoalGitCustodyObservation(
                pushResult: pushResult,
                terminalContextKey: terminalContextKey,
                priorReceipt: receipt,
                acceptedAuthority: acceptedAuthority,
                composition: composition,
                registeredRepository: registeredRepository,
                candidateWorktree: candidateWorktree,
                remoteCommandRunner: remoteCommandRunner,
                scratchRoot: scratchRoot,
            )
        } catch {
            custodyObservationStatus = "Exact PUSH authorization or custody preflight failed closed; no custody completion was recorded."
            return nil
        }
    }

    private func submitPostPushGoalGitCustodyObservation(
        pushResult: GoalGitCustodyPushResultV1,
        terminalContextKey: String,
        priorReceipt: GoalGitCustodyObservationCloudReadback,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        composition: ValidatedExternalDurableCustodyComposition,
        registeredRepository: RepoRoot,
        candidateWorktree: URL,
        remoteCommandRunner: any GoalGitCustodyRemoteGitCommandRunningV1,
        scratchRoot: URL,
        now: Date = Date(),
    ) async -> GoalGitCustodyObservationCloudReadback? {
        guard priorReceipt.state == "COMMITTED",
              let record = pendingGoalGitCustodyReadbacks.first(where: { $0.terminalContext.key == terminalContextKey }),
              let context = validatedExternalDurableCustodyCompositions[terminalContextKey],
              context.isValid,
              context.terminalContext == record.terminalContext,
              context.acceptedAuthority == acceptedAuthority,
              context.admission.hasSameAuthenticatedReadback(as: composition.admission),
              let postCommitRequest = record.postCommitPreparedCustodyObservationRequest,
              let committedRequest = try? JSONDecoder().decode(
                  GoalGitCustodyObservationV1Request.self,
                  from: postCommitRequest.encodedBody,
              ) else {
            return nil
        }
        let currentFacts = committedRequest.facts
        do {
            let facts: GoalGitCustodyObservationV1Facts
            let prepared: PreparedGoalGitCustodyObservationRequest
            if let retainedFacts = record.postPushCustodyFacts,
               let retainedRequest = record.postPushPreparedCustodyObservationRequest {
                facts = retainedFacts
                prepared = retainedRequest
            } else {
                let result = try await identityLifecycleService.preparePostPushGoalGitCustodyObservation(
                    pushResult: pushResult,
                    currentFacts: currentFacts,
                    priorReceipt: priorReceipt,
                    acceptedAuthority: acceptedAuthority,
                    externalDurableAdmission: composition.admission,
                    terminalContext: record.terminalContext,
                    registeredRepository: registeredRepository,
                    candidateWorktree: candidateWorktree,
                    scratchRoot: scratchRoot,
                    remoteCommandRunner: remoteCommandRunner,
                    now: now,
                )
                facts = result.facts
                prepared = result.preparedRequest
                guard let index = pendingGoalGitCustodyReadbacks.firstIndex(where: {
                    $0.terminalContext == record.terminalContext
                        && $0.postCommitCustodyObservationReceipt == priorReceipt
                        && $0.postCommitPreparedCustodyObservationRequest == record.postCommitPreparedCustodyObservationRequest
                }) else { return nil }
                pendingGoalGitCustodyReadbacks[index].postPushCustodyFacts = facts
                pendingGoalGitCustodyReadbacks[index].postPushPreparedCustodyObservationRequest = prepared
                guard persistPendingGoalGitCustodyReadbacks() else { return nil }
            }

            guard prepared.matches(
                facts: facts,
                acceptedAuthority: acceptedAuthority,
                externalDurableAdmission: composition.admission,
                terminalContext: record.terminalContext,
            ) else { return nil }
            let receipt = try await identityLifecycleService.submitPostPushGoalGitCustodyObservation(
                facts: facts,
                preparedRequest: prepared,
                priorReceipt: priorReceipt,
                acceptedAuthority: acceptedAuthority,
                externalDurableAdmission: composition.admission,
                terminalContext: record.terminalContext,
            )
            guard identityLifecycleService.currentAuthority != nil,
                  GoalGitCustodyPostPushObservationV1.isPostPushReceipt(receipt, priorReceipt: priorReceipt),
                  let index = pendingGoalGitCustodyReadbacks.firstIndex(where: {
                      $0.terminalContext == record.terminalContext
                          && $0.postCommitCustodyObservationReceipt == priorReceipt
                          && $0.postPushCustodyFacts == facts
                          && $0.postPushPreparedCustodyObservationRequest == prepared
                  }) else { return nil }
            pendingGoalGitCustodyReadbacks[index].postPushCustodyObservationReceipt = receipt
            guard persistPendingGoalGitCustodyReadbacks() else { return nil }
            custodyObservationStatus = "Post-push signed observation is durably queued and Cloud returned an exact PUSH_OBSERVED or INTEGRATION_PROVEN receipt."
            if record.terminalContext.hasV2CompanionEvidence {
                return await submitGoalGitCustodyPostPushV2(for: terminalContextKey)
            }
            return receipt
        } catch {
            // Preserve the exact signed request if it was already durably
            // queued; a later retry must not rescan Git or mint new bytes.
            custodyObservationStatus = "Post-push observation did not complete; exact prepared request is retained for an idempotent retry."
            return nil
        }
    }

    /// Retry only already observed post-push work while the original complete
    /// inventory is still fresh. No full worktree scan is performed here.
    private func resumePendingGoalGitCustodyPostPushV2() async {
        let keys = pendingGoalGitCustodyReadbacks.filter {
            $0.custodyObservationV2Receipt != nil && $0.postPushCustodyObservationReceipt != nil
                && $0.postPushCustodyV2Receipt == nil && $0.terminalContext.v2ObservationBlocker() == nil
        }.prefix(4).map { $0.terminalContext.key }
        for key in keys { _ = await submitGoalGitCustodyPostPushV2(for: key) }
    }

    private func submitGoalGitCustodyPostPushV2(
        for key: String,
    ) async -> GoalGitCustodyObservationCloudReadback? {
        guard let authority = identityLifecycleService.currentAuthority,
              let record = pendingGoalGitCustodyReadbacks.first(where: { $0.terminalContext.key == key }),
              let original = record.custodyObservationV2Facts,
              let initialReceipt = record.custodyObservationV2Receipt,
              let prior = record.postPushCustodyObservationReceipt,
              let observed = record.postPushCustodyFacts,
              let observedRequest = record.postPushPreparedCustodyObservationRequest,
              let readback = record.postCommitReadback,
              record.postPushCustodyV2Receipt == nil,
              prior.state == "INTEGRATION_PROVEN",
              prior.custodyId == initialReceipt.custodyId, prior.revision > initialReceipt.revision,
              observed.observation.integrationContainment == "PROVEN",
              observed.observation.remoteContainment == "PROVEN",
              let accepted = acceptedCandidateEscrowAuthorityReadbacks[key],
              let composition = validatedExternalDurableCustodyCompositions[key], composition.isValid,
              composition.terminalContext == record.terminalContext,
              composition.acceptedAuthority == accepted,
              observedRequest.matches(facts: observed, acceptedAuthority: accepted,
                                      externalDurableAdmission: composition.admission, terminalContext: record.terminalContext),
              record.terminalContext.v2ObservationBlocker() == nil else { return nil }
        let context = record.terminalContext
        do {
            let facts: GoalGitCustodyObservationV2Facts
            let prepared: PreparedGoalGitCustodyObservationV2Request
            if let saved = record.postPushCustodyV2Facts, let request = record.postPushPreparedCustodyV2Request {
                guard request.matches(saved), saved.v1.observation == observed.observation else { return nil }
                facts = saved
                prepared = request
            } else {
                guard record.postPushCustodyV2Facts == nil, record.postPushPreparedCustodyV2Request == nil,
                      let identity = context.workspaceObservation?.workspaceIdentity else { return nil }
                // Authenticate the exact intermediate integration receipt
                // before signing a distinct V2 observation. On an ambiguous
                // V2 POST, retry the already persisted signed body instead.
                let integrationProof = try await identityLifecycleService.fetchGoalGitCustodyIntegrationReceipt(
                    receipt: prior, preparedRequest: observedRequest, facts: observed,
                    acceptedAuthority: accepted, externalDurableAdmission: composition.admission, terminalContext: context,
                )
                guard integrationProof.matches(receipt: prior, preparedRequest: observedRequest, terminalContext: context),
                      identityLifecycleService.currentAuthority == authority,
                      pendingGoalGitCustodyReadbacks.contains(record) else { return nil }
                let bindings = authority.repositoryBindings.filter { $0.repositoryId == context.repositoryId }
                guard bindings.count == 1, let binding = bindings.first else { return nil }
                let leaseReadback = try await identityLifecycleService.fetchGoalGitCustodyV2ActiveLease(for: context)
                guard let lease = leaseReadback.lease, identityLifecycleService.currentAuthority == authority,
                      pendingGoalGitCustodyReadbacks.contains(record) else { return nil }
                guard let anchors = await runtimeService.readDesktopWriterObservationAnchors(
                    repositoryAlias: binding.root.alias, expectedIdentity: identity,
                    expectedHead: readback.committedSha, lease: lease,
                ), identityLifecycleService.currentAuthority == authority,
                   pendingGoalGitCustodyReadbacks.contains(record) else { return nil }
                // Recheck the exact active lease after the managed bridge read.
                _ = try await identityLifecycleService.fetchGoalGitCustodyV2ActiveLease(for: context)
                guard identityLifecycleService.currentAuthority == authority,
                      pendingGoalGitCustodyReadbacks.contains(record) else { return nil }
                let result = try await identityLifecycleService.prepareGoalGitCustodyPostPushObservationV2(
                    original: original, observed: observed, readback: readback, anchors: anchors,
                    acceptedAuthority: accepted, externalDurableAdmission: composition.admission,
                    terminalContext: context,
                )
                guard identityLifecycleService.currentAuthority == authority,
                      let index = pendingGoalGitCustodyReadbacks.firstIndex(of: record) else { return nil }
                facts = result.0
                prepared = result.1
                pendingGoalGitCustodyReadbacks[index].postPushCustodyV2Facts = facts
                pendingGoalGitCustodyReadbacks[index].postPushPreparedCustodyV2Request = prepared
                guard persistPendingGoalGitCustodyReadbacks() else {
                    pendingGoalGitCustodyReadbacks[index].postPushCustodyV2Facts = nil
                    pendingGoalGitCustodyReadbacks[index].postPushPreparedCustodyV2Request = nil
                    return nil
                }
            }
            let receipt = try await identityLifecycleService.submitGoalGitCustodyPostPushObservationV2(
                prepared, facts: facts, original: original, observed: observed, readback: readback,
                acceptedAuthority: accepted, externalDurableAdmission: composition.admission, terminalContext: context,
            )
            guard identityLifecycleService.currentAuthority == authority,
                  receipt.custodyId == prior.custodyId, receipt.revision > prior.revision,
                  receipt.revisionId != prior.revisionId,
                  let index = pendingGoalGitCustodyReadbacks.firstIndex(where: {
                      $0.terminalContext == context && $0.postPushCustodyV2Facts == facts
                          && $0.postPushPreparedCustodyV2Request == prepared
                          && $0.postPushCustodyV2Receipt == nil
                  }) else { return nil }
            pendingGoalGitCustodyReadbacks[index].postPushCustodyV2Receipt = receipt
            guard persistPendingGoalGitCustodyReadbacks() else {
                pendingGoalGitCustodyReadbacks[index].postPushCustodyV2Receipt = nil
                return nil
            }
            custodyObservationStatus = "V2 post-push Cloud receipt 已持久保存；原始完整 inventory 時間保持不變。"
            return receipt
        } catch {
            custodyObservationStatus = "V2 post-push evidence 未通過完整性、時效或權威核對；保留原始證據，未授權 release。"
            return nil
        }
    }

    /// Requests a fresh authenticated Cloud readback and returns a short-lived,
    /// process-memory-only admission for the exact local commit action. This is
    /// an authorization seam only: it does not invoke Git, mutate the index, or
    /// push. A caller must request it immediately before any future local Git
    /// adapter action; it cannot be restored from the persisted receipt queue.
    func authorizeExactLocalCustodyCommitAction(
        for terminalContextKey: String,
    ) async -> GoalGitCustodyCommitActionAdmissionV1? {
        guard let authority = identityLifecycleService.currentAuthority,
              let record = pendingGoalGitCustodyReadbacks.first(where: {
                  $0.terminalContext.key == terminalContextKey
              }),
              let receipt = record.initialCustodyObservationReceipt,
              receipt.state == "COMMIT_ELIGIBLE" else {
            return nil
        }
        let context = record.terminalContext
        guard let acceptedAuthority = acceptedCandidateEscrowAuthorityReadbacks[context.key],
              let composition = validatedExternalDurableCustodyCompositions[context.key],
              composition.isValid,
              composition.terminalContext == context,
              context.organizationId == authority.organizationId,
              context.workspaceId == authority.workspaceId,
              context.sessionId == authority.sessionId,
              context.membershipId == authority.membershipId,
              context.deviceId == authority.deviceId,
              context.repositoryId == authority.repositoryId,
              context.goalId == authority.goalId,
              context.goalVersionId == authority.goalVersionId,
              context.repositoryBindingId == authority.goalRepoBindingId,
              context.authorityRevision == authority.authorityRevision else {
            return nil
        }

        do {
            if let v2Receipt = record.custodyObservationV2Receipt,
               let prepared = record.preparedCustodyObservationV2Request,
               let facts = record.custodyObservationV2Facts {
                guard v2Receipt == receipt, prepared.matches(facts) else { return nil }
                let permit = try await identityLifecycleService.fetchGoalGitCustodyV2CommitAdmission(
                    receipt: v2Receipt, prepared: prepared, facts: facts,
                    acceptedAuthority: acceptedAuthority, externalDurableAdmission: composition.admission,
                    terminalContext: context,
                )
                guard identityLifecycleService.currentAuthority == authority,
                      pendingGoalGitCustodyReadbacks.first(where: { $0.terminalContext.key == terminalContextKey }) == record,
                      acceptedCandidateEscrowAuthorityReadbacks[context.key] == acceptedAuthority,
                      let currentComposition = validatedExternalDurableCustodyCompositions[context.key],
                      currentComposition.isValid, currentComposition.terminalContext == context,
                      currentComposition.facts == composition.facts,
                      currentComposition.admission.hasSameAuthenticatedReadback(as: composition.admission),
                      permit.isFresh() else { return nil }
                custodyObservationStatus = "V2 Cloud current receipt 已核對；本機 commit permit 僅對精確候選短效有效。"
                return permit
            }
            guard let prepared = record.preparedCustodyObservationRequest else { return nil }
            let facts = composition.facts.facts
            let readback = try await identityLifecycleService.fetchGoalGitCustodyCurrentReadback(
                receipt: receipt,
                preparedRequest: prepared,
                facts: facts,
                acceptedAuthority: acceptedAuthority,
                externalDurableAdmission: composition.admission,
                terminalContext: context,
            )
            guard identityLifecycleService.currentAuthority == authority,
                  let currentRecord = pendingGoalGitCustodyReadbacks.first(where: {
                      $0.terminalContext.key == terminalContextKey
                  }),
                  currentRecord == record,
                  acceptedCandidateEscrowAuthorityReadbacks[context.key] == acceptedAuthority,
                  let currentComposition = validatedExternalDurableCustodyCompositions[context.key],
                  currentComposition.isValid,
                  currentComposition.terminalContext == context,
                  currentComposition.facts.facts == facts else {
                custodyObservationStatus = "Cloud commit eligibility readback returned after local authority or custody facts changed; no Git action admitted."
                return nil
            }
            guard let admission = GoalGitCustodyCommitActionRouterV1.admit(
                readback: readback,
                receipt: receipt,
                preparedRequest: prepared,
                facts: facts,
                acceptedAuthority: acceptedAuthority,
                externalDurableAdmission: currentComposition.admission,
                terminalContext: context,
            ), admission.isFresh() else {
                custodyObservationStatus = "Current Cloud custody state is not an exact COMMIT_ELIGIBLE match; no Git action admitted."
                return nil
            }
            custodyObservationStatus = "Authenticated current Cloud readback admits this exact local commit action for 15 seconds; no Git command or push was executed."
            return admission
        } catch {
            custodyObservationStatus = "Current Cloud custody readback could not be verified; no Git action admitted."
            return nil
        }
    }

    @discardableResult
    private func persistPendingGoalGitCustodyReadbacks() -> Bool {
        do {
            let directory = custodyReadbackURL.deletingLastPathComponent()
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            let data = try JSONEncoder().encode(pendingGoalGitCustodyReadbacks)
            guard data.count <= 1_000_000 else {
                custodyObservationStatus = "本機 custody readback 記錄超過大小上限；保留記憶體內容，未覆寫磁碟記錄。"
                return false
            }
            try data.write(to: custodyReadbackURL, options: .atomic)
            try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: custodyReadbackURL.path)
            return true
        } catch {
            custodyObservationStatus = "本機 custody context 無法持久保存；本次未以此結果推進 custody。"
            return false
        }
    }

    private func scheduleAutomaticExecutionJobPoll() {
        guard runtimeLaunchMode.allowsWriterPolling else { return }
        Task { @MainActor [weak self] in await self?.refreshCandidateIntegrityEvidence() }
        Task { @MainActor [weak self] in
            await self?.refreshPendingGoalGitCustodyPmReadbacks()
            await self?.pollAutomaticExecutionJob()
        }
    }

    /// Uses the existing confirmed-device heartbeat as a bounded outbound
    /// pull. Each Job supplies its own immutable per-run requested path set;
    /// the existing Cloud scope, lease, trusted-intent and Companion checks
    /// remain authoritative before Codex can start.
    private func pollAutomaticExecutionJob() async {
        guard runtimeLaunchMode.allowsWriterPolling else { return }
        guard !automaticExecutionRetryHold.blocks(identityLifecycleService.currentAuthority) else { return }
        guard !automaticExecutionDispatchInProgress, !isApprovingInitialExecutionScope else { return }
        automaticExecutionDispatchInProgress = true
        defer { automaticExecutionDispatchInProgress = false }

        if let pending = pendingCompanionExecutionAdmission {
            if let expiry = Self.parseExecutionAdmissionExpiry(pending.writerLease.expiresAt), expiry > Date() {
                guard pending.engineeringExecutionJobId == automaticExecutionJobId,
                      automaticExecutionJobId != nil,
                      activeCompanionOwnerBinding?.bindingId == pending.ownerBindingId,
                      runtimeService.isCompanionRunning else { return }
                // Re-send only the same token-free binding during acknowledgement.
                _ = runtimeService.bindCompanionExecutionAdmission(pending)
                return
            }
            pendingCompanionExecutionAdmission = nil
            identityLifecycleService.confirmExecutionAdmissionDelivery(requestId: pending.requestId)
            if automaticClaimedJob?.jobId == pending.engineeringExecutionJobId { automaticClaimedJob = nil }
        }

        if let admission = acceptedExecutionAdmission {
            guard let jobId = admission.engineeringExecutionJobId,
                  jobId == automaticExecutionJobId,
                  !automaticallyDispatchedExecutionJobIds.contains(jobId),
                  let requestedPaths = automaticExecutionRequestedPaths,
                  DesktopTrustedExecutionPathSelection.canonicalSubset(
                    requestedPaths,
                    of: admission.writerLease.allowedRelativePaths,
                  ) == requestedPaths else {
                if admission.engineeringExecutionJobId == automaticExecutionJobId {
                    trustedExecutionIntentStatus = "目前的 Writer 租約已不涵蓋此工作的執行路徑。"
                }
                return
            }
            selectedTrustedExecutionPaths = Set(requestedPaths)
            _ = await executeTrustedDirectiveForActiveCompanion(automaticJobId: jobId)
            return
        }

        let ownerBinding = activeCompanionOwnerBinding
        guard runtimeService.isCompanionRunning,
              !isRequestingExecutionAdmission,
              !isResolvingTrustedExecutionIntent,
              !isExecutingTrustedDirective,
              pendingCompanionExecutionAdmission == nil,
              acceptedExecutionAdmission == nil,
              trustedExecutionIntent == nil,
              !(writerLeaseCustodyReadback?.resolutionStatus == .active
                    && writerLeaseCustodyReadback?.writerAuthority == .active
                    && writerLeaseCustodyReadback?.lease.map { $0.expiresAtDate > Date() } == true),
              let authority = identityLifecycleService.currentAuthority,
              authority.repositoryId != nil, authority.goalId != nil, authority.goalVersionId != nil, authority.goalRepoBindingId != nil,
              authority.projectRef == configuration.projectRef else { return }
        if let ownerBinding, ownerBinding.expiresAt > Date() {
            guard DesktopAutomaticExecutionDispatchPolicy.matchesAuthority(authority, ownerBinding: ownerBinding, intentId: configuration.projectRef) else { return }
        }

        do {
            let claimed: EngineeringExecutionJobClaim?
            if let retained = automaticClaimedJob {
                claimed = retained
            } else {
                claimed = try await identityLifecycleService.claimPendingEngineeringExecutionJob(includeUnstartedRecovery: true)
            }
            guard let job = claimed,
                  ownerBinding == nil || (ownerBinding?.expiresAt ?? .distantPast) > Date() || job.isUnstartedRecoveryCandidate,
                  DesktopAutomaticExecutionDispatchPolicy.matches(
                    job: job,
                    authority: authority,
                    intentId: configuration.projectRef,
                  ),
                  !automaticallyDispatchedExecutionJobIds.contains(job.jobId),
                  identityLifecycleService.currentAuthority == authority,
                  activeCompanionOwnerBinding == ownerBinding,
                  runtimeService.isCompanionRunning else { return }

            automaticClaimedJob = job
            automaticExecutionJobId = job.jobId
            automaticExecutionRequestedPaths = job.requestedPaths
            let admissionWasSent = await requestExecutionAdmission(claimedJob: job, automatic: true)
            if admissionWasSent { automaticClaimedJob = nil }
            if !admissionWasSent, pendingCompanionExecutionAdmission == nil {
                automaticExecutionJobId = nil
                automaticExecutionRequestedPaths = nil
            }
        } catch {
            automaticExecutionJobId = nil
            automaticExecutionRequestedPaths = nil
            _ = holdAutomaticExecutionForAmbiguousLease(error, authority: authority)
        }
    }

    private func holdAutomaticExecutionForAmbiguousLease(
        _ error: Error,
        authority: DesktopIdentityAuthority,
    ) -> Bool {
        guard identityLifecycleService.currentAuthority == authority,
              automaticExecutionRetryHold.record(error, for: authority) else { return false }
        executionAdmissionStatus = "Cloud WriterLease 歷史事件順序不明；此工作階段已停止自動領取與准入，需先查明資料。"
        return true
    }

    private func receiveCompanionExecutionAdmissionAccepted(_ data: Data) {
        guard runtimeLaunchMode.allowsWriterPolling else { return }
        let expectedKeys: Set<String> = [
            "contractVersion", "messageType", "requestId", "executionRunId", "leaseId",
            "scopeDigest", "expectedHead", "expiresAt",
        ]
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              Set(object.keys) == expectedKeys,
              (object["contractVersion"] as? Int) == 1,
              object["messageType"] as? String == "execution.admission.binding.accepted",
              let binding = pendingCompanionExecutionAdmission,
              activeCompanionOwnerBinding?.bindingId == binding.ownerBindingId,
              object["requestId"] as? String == binding.requestId,
              object["executionRunId"] as? String == binding.writerLease.executionRunId,
              object["leaseId"] as? String == binding.writerLease.leaseId,
              object["scopeDigest"] as? String == binding.writerLease.scopeDigest,
              object["expectedHead"] as? String == binding.writerLease.expectedHead,
              let expiryText = object["expiresAt"] as? String,
              expiryText == binding.writerLease.expiresAt else {
            return
        }
        guard let expiry = Self.parseExecutionAdmissionExpiry(expiryText),
              expiry > Date() else { return }
        pendingCompanionExecutionAdmission = nil
        identityLifecycleService.confirmExecutionAdmissionDelivery(requestId: binding.requestId)
        automaticClaimedJob = nil
        acceptedExecutionAdmission = binding
        scheduleExecutionAdmissionExpiry(for: binding, at: expiry)
        executionAdmissionStatus = "Bundled Companion 已嚴格解析並保留本次 Cloud lease；child 仍是 construction-only，Codex／directive 尚未啟動。"
        scheduleAutomaticExecutionJobPoll()
    }

    private static func parseExecutionAdmissionExpiry(_ value: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: value) ?? ISO8601DateFormatter().date(from: value)
    }

    private func scheduleExecutionAdmissionExpiry(for binding: DesktopExecutionAdmissionBinding, at expiry: Date) {
        executionAdmissionExpiryTask?.cancel()
        let delay = max(0, expiry.timeIntervalSinceNow)
        let nanoseconds = UInt64(min(delay, 86_400) * 1_000_000_000)
        executionAdmissionExpiryTask = Task { @MainActor [weak self] in
            do {
                try await Task.sleep(nanoseconds: nanoseconds)
            } catch {
                return
            }
            guard let self,
                  self.acceptedExecutionAdmission?.requestId == binding.requestId,
                  self.acceptedExecutionAdmission?.writerLease.expiresAt == binding.writerLease.expiresAt else { return }
            self.acceptedExecutionAdmission = nil
            self.executionAdmissionExpiryTask = nil
            self.executionAdmissionStatus = "Cloud WriterLease 已到期；下一次執行需要新的明確 admission。"
        }
    }

    /// Enriches the local readback only when the lifecycle owner can obtain a
    /// validated Cloud-authoritative projection. Failure deliberately leaves
    /// the local projection visible and never changes continuation authority.
    private func refreshAuthoritativeEngineeringWorkStatus(localObservation: EngineeringRepositoryObservation?) {
        let branch = localObservation?.currentBranch
        let head = localObservation?.currentHead
        let statusDigest = localObservation?.currentStatusDigest
        Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                let authoritative = try await self.identityLifecycleService.fetchAuthoritativeEngineeringWorkStatus(
                    currentBranch: branch,
                    currentHead: head,
                    currentStatusDigest: statusDigest,
                )
                self.engineeringWorkStatus = EngineeringWorkStatusReadbackResolver.resolve(
                    authoritative: authoritative,
                    localObservation: localObservation,
                )
                if let authority = self.identityLifecycleService.currentAuthority,
                   let binding = DesktopCompanionOwnerBinding(authority: authority, readback: authoritative) {
                    if self.activeCompanionOwnerBinding != binding {
                        self.clearExecutionAdmissionIfOwnerChanged(to: binding)
                        self.stopOwnerCapabilitySocket()
                        self.activeCompanionOwnerBinding = nil
                        self.writerLeaseCustodyReadback = nil
                    }
                    self.pendingCompanionOwnerBinding = binding
                    self.bindCompanionOwnerIfAvailable()
                }
            } catch {
                // Cloud unavailable or not yet active: retain the bounded
                // local readback and keep all unknown authority fields closed.
            }
        }
    }

    /// Binds Companion only after a fresh Cloud work-status readback proves the
    /// exact Goal/repository/HEAD and active writer fencing identity.
    private func bindCompanionOwnerIfAvailable() {
        guard runtimeLaunchMode.allowsWriterPolling else { return }
        guard let binding = pendingCompanionOwnerBinding else { return }
        recordCompanionOwnerBindingDelivery(
            binding,
            succeeded: runtimeService.bindCompanionOwner(binding),
        )
    }

    /// Records the result of the existing Companion owner-binding write. A
    /// successful delivery is the only source for the active binding used by
    /// the sibling Owner Capability socket.
    func recordCompanionOwnerBindingDelivery(
        _ binding: DesktopCompanionOwnerBinding,
        succeeded: Bool,
    ) {
        guard runtimeLaunchMode.allowsWriterPolling else {
            stopOwnerCapabilitySocket()
            activeCompanionOwnerBinding = nil
            pendingCompanionOwnerBinding = nil
            pendingCompanionExecutionAdmission = nil
            acceptedExecutionAdmission = nil
            writerLeaseCustodyReadback = nil
            executionAdmissionStatus = "M2-C identity validation mode keeps Writer owner binding disabled."
            return
        }
        guard succeeded else {
            stopOwnerCapabilitySocket()
            activeCompanionOwnerBinding = nil
            executionAdmissionExpiryTask?.cancel()
            executionAdmissionExpiryTask = nil
            pendingCompanionExecutionAdmission = nil
            acceptedExecutionAdmission = nil
            executionAdmissionStatus = "Owner binding 未送達；執行准入保持關閉。"
            writerLeaseCustodyReadback = nil
            return
        }
        if activeCompanionOwnerBinding != binding {
            clearExecutionAdmissionIfOwnerChanged(to: binding)
            if acceptedExecutionAdmission == nil, pendingCompanionExecutionAdmission == nil,
               !automaticExecutionRetryHold.blocks(identityLifecycleService.currentAuthority) {
                executionAdmissionStatus = "Owner binding 已更新；需對目前執行重新取得 Cloud admission。"
            }
        }
        activeCompanionOwnerBinding = binding
        pendingCompanionOwnerBinding = nil
        startOwnerCapabilitySocketIfReady()
        refreshWriterLeaseCustodyReadback(
            for: binding,
            localObservation: currentEngineeringRepositoryObservation(),
        )
    }

    private func clearExecutionAdmissionIfOwnerChanged(to binding: DesktopCompanionOwnerBinding) {
        if let pending = pendingCompanionExecutionAdmission, !pending.matches(ownerBinding: binding) {
            pendingCompanionExecutionAdmission = nil
        }
        if let accepted = acceptedExecutionAdmission, !accepted.matches(ownerBinding: binding) {
            acceptedExecutionAdmission = nil
            executionAdmissionExpiryTask?.cancel()
            executionAdmissionExpiryTask = nil
        }
    }

    func companionProcessDidExit() {
        clearOwnerCapabilityProductPath(clearPendingBinding: true)
    }

    private func clearOwnerCapabilityProductPath(clearPendingBinding: Bool) {
        stopOwnerCapabilitySocket()
        activeCompanionOwnerBinding = nil
        trustedExecutionIntent = nil
        selectedTrustedExecutionPaths = []
        executionAdmissionExpiryTask?.cancel()
        executionAdmissionExpiryTask = nil
        pendingCompanionExecutionAdmission = nil
        acceptedExecutionAdmission = nil
        automaticExecutionJobId = nil
        automaticExecutionRequestedPaths = nil
        automaticClaimedJob = nil
        pendingInitialExecutionScope = nil
        executionAdmissionStatus = "Owner binding 或 Companion 已停止；執行准入已清除。"
        writerLeaseCustodyReadback = nil
        if clearPendingBinding { pendingCompanionOwnerBinding = nil }
    }

    private func refreshWriterLeaseCustodyReadback(
        for binding: DesktopCompanionOwnerBinding,
        localObservation: EngineeringRepositoryObservation?,
    ) {
        writerLeaseCustodyReadback = nil
        guard let localObservation,
              localObservation.status == .fresh,
              let currentBranch = localObservation.currentBranch,
              !currentBranch.isEmpty,
              let currentHead = localObservation.currentHead,
              currentHead.lowercased() == binding.expectedHead.lowercased(),
              let currentStatusDigest = localObservation.currentStatusDigest,
              !currentStatusDigest.isEmpty else {
            return
        }
        Task { @MainActor [weak self] in
            guard let self, self.activeCompanionOwnerBinding == binding else { return }
            do {
                let readback = try await self.identityLifecycleService.fetchWriterLeaseCustodyReadback(
                    for: binding,
                    localObservation: localObservation,
                )
                guard self.activeCompanionOwnerBinding == binding else { return }
                self.writerLeaseCustodyReadback = readback
            } catch {
                // Custody readback is an independent sibling plane. A denied,
                // stale, or missing lease never grants or blocks execution.
                guard self.activeCompanionOwnerBinding == binding else { return }
                self.writerLeaseCustodyReadback = nil
            }
        }
    }

    private func stopOwnerCapabilitySocket() {
        ownerCapabilitySocketAdapter?.stop()
        ownerCapabilitySocketAdapter = nil
    }

    private func startOwnerCapabilitySocketIfReady() {
        guard runtimeLaunchMode.allowsWriterPolling else { return }
        guard ownerCapabilitySocketAdapter == nil,
              activeCompanionOwnerBinding != nil,
              identityLifecycleService.currentReadonlyCapabilityGrant() != nil,
              let runAuthorityVerifier = authorityBrokerService.ownerCapabilitySnapshotFetcher(),
              let materialAuthorizationBackend = identityLifecycleService.currentMaterialAuthorizationCloudAPI() else {
            return
        }

        let lifecycleService = identityLifecycleService
        let service = DesktopOwnerCapabilityService(
            currentOwnerBinding: { [weak self] in
                await MainActor.run { self?.activeCompanionOwnerBinding }
            },
            currentReadonlyCapabilityGrant: { [weak lifecycleService] in
                guard let lifecycleService else { return nil }
                return await lifecycleService.currentReadonlyCapabilityGrant()
            },
            runAuthorityVerifier: runAuthorityVerifier,
            materialAuthorizationBackend: materialAuthorizationBackend,
            requestMaterialOperation: { [weak lifecycleService] envelope, proposal in
                guard let lifecycleService else { throw MaterialApprovalContractError.approvalUnavailable }
                return try await lifecycleService.requestMaterialOperation(proposal, matching: envelope)
            },
            observePendingMaterialOperation: { [weak self] event in
                await MainActor.run { self?.receivePendingMaterialOperation(event) }
            },
        )
        let executionOwnerService = DesktopExecutionOwnerCallbackService { [weak self] request in
            guard let self else { throw DesktopExecutionOwnerCallbackError("OWNER_NOT_READY") }
            return try await self.handleExecutionOwnerV2Request(request)
        }
        let adapter = OwnerCapabilitySocketAdapter(
            path: ownerCapabilitySocketPath,
            service: service,
            executionOwnerService: executionOwnerService,
        )
        do {
            try adapter.start()
            ownerCapabilitySocketAdapter = adapter
        } catch {
            adapter.stop()
            notice = "Owner Capability 本機通訊端無法安全啟動；重大授權回呼保持關閉。"
        }
    }

    @MainActor
    private func handleExecutionOwnerV2Request(
        _ request: DesktopExecutionOwnerProtocolV2.Request,
    ) async throws -> Data {
        guard runtimeLaunchMode.allowsWriterPolling else {
            throw DesktopExecutionOwnerCallbackError("M2C_VALIDATION_WRITER_DISABLED")
        }
        guard let owner = activeCompanionOwnerBinding,
              let admission = acceptedExecutionAdmission,
              admission.matches(ownerBinding: owner),
              let admissionExpiry = Self.parseExecutionAdmissionExpiry(admission.writerLease.expiresAt),
              admissionExpiry > Date(),
              request.identity.bindingId == owner.bindingId,
              request.identity.admissionRequestId == admission.requestId,
              request.identity.workspaceId == owner.workspaceId,
              request.identity.sessionId == owner.sessionId,
              request.identity.deviceId == owner.deviceId,
              request.identity.repositoryId == owner.repositoryId,
              request.identity.goalId == owner.goalId,
              request.identity.authorityRevision == owner.authorityRevision,
              request.identity.executionRunId == admission.writerLease.executionRunId,
              request.identity.goalVersionId == admission.goalVersionId,
              request.identity.repositoryBindingId == admission.repositoryBindingId,
              request.identity.leaseId == admission.writerLease.leaseId,
              request.identity.scopeDigest == admission.writerLease.scopeDigest,
              request.identity.expectedHead.caseInsensitiveCompare(admission.writerLease.expectedHead) == .orderedSame,
              request.identity.epoch == admission.writerLease.epoch,
              request.identity.fencingToken == admission.writerLease.fencingToken,
              runtimeService.isCompanionRunning else {
            throw DesktopExecutionOwnerCallbackError("ADMISSION_MISMATCH")
        }

        let expectedPlanVersionId = trustedExecutionIntent?.directiveIntent.planVersionId
        if request.operation != "execution.runtime-context.read",
           expectedPlanVersionId != request.identity.planVersionId {
            throw DesktopExecutionOwnerCallbackError("BINDING_MISMATCH")
        }

        switch request.operation {
        case "execution.runtime-context.read":
            guard let requestedPaths = request.requestedPaths,
                  selectedTrustedExecutionPathsForRequest == requestedPaths,
                  expectedPlanVersionId == request.identity.planVersionId else {
                throw DesktopExecutionOwnerCallbackError("BINDING_MISMATCH")
            }
            let before = try currentFreshExecutionAdmissionObservation()
            guard before.currentHead?.caseInsensitiveCompare(owner.expectedHead) == .orderedSame,
                  before.currentBranch?.isEmpty == false else {
                throw DesktopExecutionOwnerCallbackError("AUTHORITY_STALE")
            }
            let custody = try await identityLifecycleService.fetchWriterLeaseCustodyReadback(
                for: owner,
                localObservation: before,
            )
            guard isCurrentActiveCustody(custody, owner: owner, admission: admission) else {
                throw DesktopExecutionOwnerCallbackError("LEASE_NOT_ACTIVE")
            }
            let intent = try await identityLifecycleService.fetchTrustedExecutionIntent(
                for: owner,
                admission: admission,
                localObservation: before,
                requestedPaths: requestedPaths,
            )
            let after = try currentFreshExecutionAdmissionObservation()
            guard activeCompanionOwnerBinding == owner,
                  acceptedExecutionAdmission == admission,
                  selectedTrustedExecutionPathsForRequest == requestedPaths,
                  before.root.path == after.root.path,
                  before.root.normalizedRemoteIdentity == after.root.normalizedRemoteIdentity,
                  before.root.filesystemDeviceId == after.root.filesystemDeviceId,
                  before.root.filesystemInode == after.root.filesystemInode,
                  before.currentBranch == after.currentBranch,
                  before.currentHead?.caseInsensitiveCompare(after.currentHead ?? "") == .orderedSame,
                  before.currentStatusDigest == after.currentStatusDigest,
                  intent.validates(ownerBinding: owner, admission: admission, requestedPaths: requestedPaths),
                  intent.directiveIntent.planVersionId == request.identity.planVersionId,
                  intent.allowsSourceMutation(now: Date()) else {
                throw DesktopExecutionOwnerCallbackError("AUTHORITY_STALE")
            }
            trustedExecutionIntent = intent
            guard let branchRef = after.currentBranch else { throw DesktopExecutionOwnerCallbackError("AUTHORITY_STALE") }
            return try Self.callbackPayloadData([
                "trustedIntent": Self.trustedIntentWireObject(intent.directiveIntent),
                "capabilityPolicyV2": try Self.jsonObject(intent.capabilityPolicyV2),
                "branchRef": branchRef,
            ])

        case "execution.authority.read":
            let observation = try currentFreshExecutionAdmissionObservation()
            guard observation.currentHead?.caseInsensitiveCompare(owner.expectedHead) == .orderedSame,
                  observation.currentBranch?.isEmpty == false else {
                throw DesktopExecutionOwnerCallbackError("AUTHORITY_STALE")
            }
            let raw = try await identityLifecycleService.fetchAuthoritativeEngineeringWorkStatusWithRawBody(
                currentBranch: observation.currentBranch,
                currentHead: observation.currentHead,
                currentStatusDigest: observation.currentStatusDigest,
                localObservation: observation,
            )
            guard Self.workStatusMatches(raw.readback, owner: owner),
                  raw.rawBody.count <= 30 * 1024,
                  activeCompanionOwnerBinding == owner,
                  acceptedExecutionAdmission == admission,
                  trustedExecutionIntent?.directiveIntent.planVersionId == request.identity.planVersionId else {
                throw DesktopExecutionOwnerCallbackError("AUTHORITY_STALE")
            }
            let custody = try await identityLifecycleService.fetchWriterLeaseCustodyReadback(
                for: owner,
                localObservation: observation,
            )
            guard isCurrentActiveCustody(custody, owner: owner, admission: admission) else {
                throw DesktopExecutionOwnerCallbackError("LEASE_NOT_ACTIVE")
            }
            let decodedBody = try JSONSerialization.jsonObject(with: raw.rawBody) as? [String: Any]
            let rawRepository = decodedBody?["repository"] as? [String: Any]
            let changedPaths = rawRepository?["changedPaths"] as? [String]
            if let changedPaths,
               changedPaths.count > 32 || !changedPaths.allSatisfy({ !$0.isEmpty && $0.utf8.count <= 512 }) {
                throw DesktopExecutionOwnerCallbackError("AUTHORITY_STALE")
            }
            var repository: [String: Any] = ["head": raw.readback.repository.currentHead ?? ""]
            if let changedPaths { repository["changedPaths"] = changedPaths }
            return try Self.callbackPayloadData([
                "workContextBodyBase64": raw.rawBody.base64EncodedString(),
                "repository": repository,
                "custody": Self.custodyWireObject(custody),
            ])

        case "execution.authority.terminal":
            guard let terminalProof = request.terminalProof,
                  trustedExecutionIntent?.directiveIntent.planVersionId == request.identity.planVersionId else {
                throw DesktopExecutionOwnerCallbackError("BINDING_MISMATCH")
            }
            var readObservationAnchors: DesktopMCPReadObservationAnchorsV2?
            let observation = try currentFreshExecutionAdmissionObservation()
            let recorded = try await identityLifecycleService.recordVerifiedTerminalResultWhileLeaseActive(
                for: owner,
                admission: admission,
                localObservation: observation,
                terminalProof: terminalProof,
            )
            if recorded.reason == .noChangeClosed {
                guard activeCompanionOwnerBinding == owner,
                      acceptedExecutionAdmission == admission,
                      terminalProof.status == "completed",
                      terminalProof.candidateContentDigest == nil,
                      let closure = recorded.noChangeClosure,
                      closure.terminalProofDigest == terminalProof.terminalProofDigest,
                      let closedLease = recorded.lease,
                      closedLease.leaseId == admission.writerLease.leaseId else {
                    throw DesktopExecutionOwnerCallbackError("TERMINAL_REJECTED")
                }
                writerLeaseCustodyReadback = recorded
                return try Self.callbackPayloadData([
                    "terminalRecorded": true,
                    "released": false,
                    "noChangeClosed": true,
                    "closureEventId": closure.eventId,
                    "leaseId": closedLease.leaseId,
                    "epoch": recorded.currentEpoch ?? closedLease.epoch,
                    "fencingToken": recorded.currentFencingToken ?? closedLease.fencingToken,
                ])
            }
            guard activeCompanionOwnerBinding == owner,
                  acceptedExecutionAdmission == admission,
                  recorded.resolutionStatus == .active,
                  recorded.writerAuthority == .active,
                  let lease = recorded.lease else {
                throw DesktopExecutionOwnerCallbackError("TERMINAL_REJECTED")
            }
            // The managed bridge receives only the exact active lease tuple and
            // registered writer identity. Re-read authority after the suspension.
            if let writerIdentity = terminalProof.workspaceObservation?.workspaceIdentity,
               let currentAuthority = identityLifecycleService.currentAuthority {
                let bindings = currentAuthority.repositoryBindings.filter { $0.repositoryId == owner.repositoryId }
                if bindings.count == 1, let binding = bindings.first,
                   isCurrentActiveCustody(recorded, owner: owner, admission: admission) {
                    let beforeObservation = try currentFreshExecutionAdmissionObservation()
                    let beforeLease = try await identityLifecycleService.fetchWriterLeaseCustodyReadback(
                        for: owner, localObservation: beforeObservation,
                    )
                    guard activeCompanionOwnerBinding == owner, acceptedExecutionAdmission == admission,
                          identityLifecycleService.currentAuthority == currentAuthority,
                          isCurrentActiveCustody(beforeLease, owner: owner, admission: admission) else {
                        throw DesktopExecutionOwnerCallbackError("LEASE_NOT_ACTIVE")
                    }
                    readObservationAnchors = await runtimeService.readDesktopWriterObservationAnchors(
                        repositoryAlias: binding.root.alias,
                        expectedIdentity: writerIdentity,
                        expectedHead: terminalProof.canonicalHead.lowercased(),
                        lease: lease,
                    )
                    guard activeCompanionOwnerBinding == owner, acceptedExecutionAdmission == admission,
                          identityLifecycleService.currentAuthority == currentAuthority else {
                        throw DesktopExecutionOwnerCallbackError("AUTHORITY_STALE")
                    }
                    if readObservationAnchors != nil {
                        let freshObservation = try currentFreshExecutionAdmissionObservation()
                        let freshLease = try await identityLifecycleService.fetchWriterLeaseCustodyReadback(
                            for: owner, localObservation: freshObservation,
                        )
                        guard activeCompanionOwnerBinding == owner, acceptedExecutionAdmission == admission,
                              identityLifecycleService.currentAuthority == currentAuthority,
                              isCurrentActiveCustody(freshLease, owner: owner, admission: admission) else {
                            throw DesktopExecutionOwnerCallbackError("LEASE_NOT_ACTIVE")
                        }
                    }
                }
            }
            var finalReadback = recorded
            let emptyChangedPathsDigest = ProviderContractV11.payloadDigest(canonicalJSON: "{\"changedPaths\":[]}")
            let noChangeTerminal = terminalProof.status == "completed"
                && terminalProof.candidateContentDigest == nil
                && terminalProof.changedPathsDigest.caseInsensitiveCompare(emptyChangedPathsDigest) == .orderedSame
            var noChangeClosed = false
            if noChangeTerminal {
                // Re-materialize after the immutable terminal and Job result
                // have reached Cloud. The signed no-change status is from this
                // fresh root, never the earlier admission snapshot alone.
                let closureObservation = try currentFreshExecutionAdmissionObservation()
                if let closureReadback = try await identityLifecycleService.closeNoChangeWriterLeaseAfterVerifiedTerminal(
                    for: owner,
                    admission: admission,
                    localObservation: closureObservation,
                    terminalProof: terminalProof,
                ) {
                    finalReadback = closureReadback
                    noChangeClosed = true
                }
            }
            writerLeaseCustodyReadback = finalReadback
            if !noChangeTerminal, let terminalContext = makeVerifiedTerminalExecutionContext(
                ownerBinding: owner,
                admission: admission,
                terminalProof: terminalProof,
                readObservationAnchors: readObservationAnchors,
            ) {
                retainVerifiedTerminalExecutionContext(terminalContext)
                if terminalContext.hasV2CompanionEvidence {
                    if let blocker = terminalContext.v2ObservationBlocker() {
                        custodyObservationStatus = "V2 custody evidence is NOT_PROVEN (\(blocker)); no V1 fallback."
                    } else {
                        custodyObservationStatus = "V2 terminal evidence bound to the active writer lease; awaiting PM and escrow authority."
                    }
                    schedulePendingGoalGitCustodyPmReadback()
                } else {
                    schedulePendingGoalGitCustodyPmReadback()
                }
            }
            var response: [String: Any] = [
                "terminalRecorded": true,
                "released": false,
                "leaseId": lease.leaseId,
                "epoch": lease.epoch,
                "fencingToken": lease.fencingToken,
            ]
            if noChangeClosed, let closure = finalReadback.noChangeClosure {
                response["noChangeClosed"] = true
                response["closureEventId"] = closure.eventId
            }
            return try Self.callbackPayloadData(response)

        case "execution.authority.release":
            guard let terminalProof = request.terminalProof,
                  trustedExecutionIntent?.directiveIntent.planVersionId == request.identity.planVersionId,
                  terminalProof.status == "completed",
                  let candidateDigest = terminalProof.candidateContentDigest,
                  let record = pendingGoalGitCustodyReadbacks.first(where: {
                      $0.terminalContext.engineeringExecutionJobId == admission.engineeringExecutionJobId
                          && $0.terminalContext.executionRunId == admission.writerLease.executionRunId
                  }),
                  record.terminalContext.isValid,
                  let acceptedAuthority = acceptedCandidateEscrowAuthorityReadbacks[record.terminalContext.key],
                  let composition = validatedExternalDurableCustodyCompositions[record.terminalContext.key],
                  composition.isValid,
                  composition.terminalContext == record.terminalContext,
                  composition.acceptedAuthority == acceptedAuthority,
                  terminalProof.terminalProofDigest.caseInsensitiveCompare(record.terminalContext.terminalProofDigest) == .orderedSame,
                  terminalProof.canonicalHead.caseInsensitiveCompare(record.terminalContext.canonicalHead) == .orderedSame,
                  terminalProof.changedPathsDigest.caseInsensitiveCompare(record.terminalContext.changedPathsDigest) == .orderedSame,
                  candidateDigest.caseInsensitiveCompare(record.terminalContext.candidateContentDigest ?? "") == .orderedSame,
                  record.terminalContext.writerLeaseId == admission.writerLease.leaseId,
                  record.terminalContext.writerEpoch == admission.writerLease.epoch,
                  record.terminalContext.writerFencingToken == admission.writerLease.fencingToken else {
                throw DesktopExecutionOwnerCallbackError("BINDING_MISMATCH")
            }
            let observation = try currentFreshExecutionAdmissionObservation()
            let integrationReceipt: GoalGitCustodyObservationCloudReadback
            let integrationPreparedRequest: GoalGitCustodyIntegrationPreparedRequest
            let verifiedIntegrationReceipt: CloudVerifiedGoalGitCustodyIntegrationReceiptV1
            do {
                if record.custodyObservationV2Receipt != nil {
                    guard let receipt = record.postPushCustodyV2Receipt, receipt.state == "INTEGRATION_PROVEN",
                          let prepared = record.postPushPreparedCustodyV2Request,
                          let facts = record.postPushCustodyV2Facts,
                          let original = record.custodyObservationV2Facts,
                          let observed = record.postPushCustodyFacts, let readback = record.postCommitReadback,
                          prepared.matches(facts) else { throw DesktopExecutionOwnerCallbackError("RELEASE_REJECTED") }
                    integrationReceipt = receipt
                    integrationPreparedRequest = .v2(prepared, facts)
                    verifiedIntegrationReceipt = try await identityLifecycleService.fetchGoalGitCustodyV2IntegrationReceipt(
                        receipt: receipt, prepared: prepared, facts: facts, original: original,
                        observed: observed, readback: readback, acceptedAuthority: acceptedAuthority,
                        externalDurableAdmission: composition.admission, terminalContext: record.terminalContext,
                    )
                } else {
                    guard let receipt = record.postPushCustodyObservationReceipt, receipt.state == "INTEGRATION_PROVEN",
                          let facts = record.postPushCustodyFacts,
                          let prepared = record.postPushPreparedCustodyObservationRequest,
                          prepared.matches(facts: facts, acceptedAuthority: acceptedAuthority,
                                           externalDurableAdmission: composition.admission,
                                           terminalContext: record.terminalContext) else {
                        throw DesktopExecutionOwnerCallbackError("RELEASE_REJECTED")
                    }
                    integrationReceipt = receipt
                    integrationPreparedRequest = .v1(prepared)
                    verifiedIntegrationReceipt = try await identityLifecycleService.fetchGoalGitCustodyIntegrationReceipt(
                        receipt: receipt, preparedRequest: prepared, facts: facts, acceptedAuthority: acceptedAuthority,
                        externalDurableAdmission: composition.admission, terminalContext: record.terminalContext,
                    )
                }
            } catch {
                throw DesktopExecutionOwnerCallbackError("RELEASE_REJECTED")
            }
            guard activeCompanionOwnerBinding == owner,
                  acceptedExecutionAdmission == admission,
                  pendingGoalGitCustodyReadbacks.contains(where: { $0 == record }),
                  acceptedCandidateEscrowAuthorityReadbacks[record.terminalContext.key] == acceptedAuthority,
                  let currentComposition = validatedExternalDurableCustodyCompositions[record.terminalContext.key],
                  currentComposition.isValid, currentComposition.terminalContext == record.terminalContext,
                  verifiedIntegrationReceipt.matches(receipt: integrationReceipt, request: integrationPreparedRequest,
                                                     terminalContext: record.terminalContext) else {
                throw DesktopExecutionOwnerCallbackError("RELEASE_REJECTED")
            }
            let released = try await identityLifecycleService.releaseWriterLeaseAfterVerifiedTerminal(
                for: owner,
                admission: admission,
                localObservation: observation,
                terminalProof: terminalProof,
                integrationReceipt: verifiedIntegrationReceipt,
                integrationObservationReceipt: integrationReceipt,
                integrationPreparedRequest: integrationPreparedRequest,
                terminalContext: record.terminalContext,
            )
            guard activeCompanionOwnerBinding == owner,
                  acceptedExecutionAdmission == admission,
                  released.resolutionStatus == .fenced,
                  released.writerAuthority == .released,
                  let lease = released.lease else {
                throw DesktopExecutionOwnerCallbackError("RELEASE_REJECTED")
            }
            writerLeaseCustodyReadback = released
            acceptedExecutionAdmission = nil
            return try Self.callbackPayloadData([
                "released": true,
                "leaseId": lease.leaseId,
                "epoch": lease.epoch,
                "fencingToken": lease.fencingToken,
            ])

        default:
            throw DesktopExecutionOwnerCallbackError("UNSUPPORTED_OPERATION")
        }
    }

    private func isCurrentActiveCustody(
        _ custody: DesktopWriterLeaseCustodyReadback,
        owner: DesktopCompanionOwnerBinding,
        admission: DesktopExecutionAdmissionBinding,
    ) -> Bool {
        guard custody.resolutionStatus == .active,
              custody.writerAuthority == .active,
              custody.repositoryBindingId == admission.repositoryBindingId,
              let lease = custody.lease else { return false }
        return lease.leaseId == admission.writerLease.leaseId
            && lease.ownerId == owner.deviceId
            && lease.executionRunId == admission.writerLease.executionRunId
            && lease.repositoryBindingId == admission.repositoryBindingId
            && lease.scopeDigest == admission.writerLease.scopeDigest
            && lease.expectedHead.caseInsensitiveCompare(admission.writerLease.expectedHead) == .orderedSame
            && lease.allowedRelativePaths == admission.writerLease.allowedRelativePaths
            && lease.epoch == admission.writerLease.epoch
            && lease.fencingToken == admission.writerLease.fencingToken
            && lease.expiresAtDate > Date()
            && custody.currentEpoch == lease.epoch
            && custody.currentFencingToken == lease.fencingToken
    }

    private static func workStatusMatches(
        _ readback: EngineeringWorkStatusCloudReadback,
        owner: DesktopCompanionOwnerBinding,
    ) -> Bool {
        readback.freshness == "FRESH"
            && readback.identity.organizationId == owner.organizationId
            && readback.identity.workspaceId == owner.workspaceId
            && readback.identity.sessionId == owner.sessionId
            && readback.identity.deviceId == owner.deviceId
            && readback.identity.authorityRevision == owner.authorityRevision
            && readback.goal.goalId == owner.goalId
            && readback.goal.goalVersionId == owner.goalVersionId
            && readback.repository.repositoryId == owner.repositoryId
            && readback.repository.repositoryBindingId == owner.goalRepoBindingId
            && readback.repository.currentHead?.caseInsensitiveCompare(owner.expectedHead) == .orderedSame
            && readback.writer.status == "ACTIVE"
            && readback.writer.writerAuthority == "ACTIVE"
            && readback.writer.leaseId == owner.writerLeaseId
            && readback.writer.epoch == owner.writerEpoch
            && readback.writer.fencingToken == owner.writerFencingToken
    }

    private static func custodyWireObject(_ custody: DesktopWriterLeaseCustodyReadback) -> [String: Any] {
        guard let lease = custody.lease else { return [:] }
        return [
            "repositoryBindingId": custody.repositoryBindingId,
            "resolutionStatus": custody.resolutionStatus.rawValue,
            "writerAuthority": custody.writerAuthority.rawValue,
            "currentEpoch": custody.currentEpoch.map { $0 as Any } ?? NSNull(),
            "currentFencingToken": custody.currentFencingToken.map { $0 as Any } ?? NSNull(),
            "lease": [
                "leaseId": lease.leaseId,
                "ownerId": lease.ownerId,
                "repositoryBindingId": lease.repositoryBindingId,
                "executionRunId": lease.executionRunId,
                "scopeDigest": lease.scopeDigest,
                "expectedHead": lease.expectedHead,
                "epoch": lease.epoch,
                "fencingToken": lease.fencingToken,
                "status": "ACTIVE",
            ],
        ]
    }

    private static func trustedIntentWireObject(_ intent: DesktopTrustedDirectiveIntentV2) -> [String: Any] {
        [
            "organizationId": intent.organizationId,
            "workspaceId": intent.workspaceId,
            "goalId": intent.goalId,
            "goalVersionId": intent.goalVersionId,
            "planVersionId": intent.planVersionId,
            "repositoryBindingId": intent.repositoryBindingId,
            "executionRunId": intent.executionRunId,
            "writerLeaseId": intent.writerLeaseId,
            "scopeApprovalId": intent.scopeApprovalId,
            "scopeDigest": intent.scopeDigest,
            "expectedHead": intent.expectedHead,
            "requestedPaths": intent.requestedPaths,
            "action": intent.action,
            "operationClass": intent.operationClass,
            "executionRequest": [
                "goal": intent.executionRequest.goal,
                "action": intent.executionRequest.action,
                "scope": intent.executionRequest.scope,
                "source": intent.executionRequest.source,
                "authority": [
                    "kind": intent.executionRequest.authority.kind,
                    "authorityRef": intent.executionRequest.authority.authorityRef,
                    "verified": intent.executionRequest.authority.verified,
                ],
            ],
        ]
    }

    private static func jsonObject<Value: Encodable>(_ value: Value) throws -> [String: Any] {
        let data = try JSONEncoder().encode(value)
        guard let object = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw DesktopExecutionOwnerCallbackError("OWNER_NOT_READY")
        }
        return object
    }

    private static func callbackPayloadData(_ value: [String: Any]) throws -> Data {
        guard JSONSerialization.isValidJSONObject(value) else {
            throw DesktopExecutionOwnerCallbackError("OWNER_NOT_READY")
        }
        return try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
    }

    nonisolated static func isCanonicalRepositoryAlias(_ alias: String) -> Bool {
        guard !alias.isEmpty, alias.utf8.count <= 64,
              let first = alias.utf8.first,
              (first >= 97 && first <= 122) || (first >= 48 && first <= 57) else { return false }
        return alias.utf8.allSatisfy { byte in
            (byte >= 97 && byte <= 122) || (byte >= 48 && byte <= 57) || byte == 46 || byte == 95 || byte == 45
        }
    }

    static func currentCheckoutBranch(for path: String) throws -> String? {
        let output = try runGit(
            arguments: ["symbolic-ref", "--quiet", "--short", "HEAD"],
            in: URL(fileURLWithPath: path),
            allowFailure: true,
        )
        return normalizedBranch(output)
    }

    private func saveConfiguration() {
        do {
            try persistConfiguration(configuration)
        } catch {
            notice = "無法保存本機設定：\(error.localizedDescription)"
        }
    }

    private func persistConfiguration(_ value: DesktopConfiguration) throws {
        let directory = configurationURL.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let data = try JSONEncoder().encode(value)
        try data.write(to: configurationURL, options: .atomic)
    }

    private func applyIdentityAuthority(_ authority: DesktopIdentityAuthority?) {
        dispatchedRunReviewMessage = nil
        clearOwnerCapabilityProductPath(clearPendingBinding: true)
        authorityBrokerService.stop()
        if let authority {
            var updatedConfiguration = configuration
            if let pendingPlanloopRebindRoot {
                guard configuration.roots.filter({ $0.alias == "planloop" }).count == 1,
                      Self.rebindAuthorityMatches(
                          expectedPlanloopRoot: pendingPlanloopRebindRoot,
                          authorityRepositoryId: authority.repositoryId,
                          repositoryBindings: authority.repositoryBindings,
                      ) else {
                    let cloudConfirmed = pendingPlanloopRebindCloudLocationConfirmed
                    let locationWasPersisted = pendingPlanloopRebindLocationWasPersisted
                    clearPendingPlanloopRebind()
                    managedEndpointIdentity = nil
                    runtimeService.stop()
                    tunnelService.stop()
                    notice = locationWasPersisted
                        ? "Cloud Repo 位置已讀回並保存，但 active Control Session Repo 綁定不符；8888 與 tunnel 維持關閉。"
                        : cloudConfirmed
                            ? "Cloud Repo 位置讀回已確認，但本機設定保存失敗；8888 與 tunnel 維持關閉。"
                            : "Cloud Rebind authority readback 與確認的本機 planloop Repo 不符；本機設定未變更，受管服務維持關閉。"
                    refreshProductReadiness()
                    return
                }
                updatedConfiguration.roots = updatedConfiguration.roots.map { root in
                    root.alias == "planloop" ? pendingPlanloopRebindRoot : root
                }
                let reboundPath = URL(fileURLWithPath: pendingPlanloopRebindRoot.path).standardizedFileURL.path
                pendingRepositorySelections.removeAll {
                    URL(fileURLWithPath: $0.path).standardizedFileURL.path == reboundPath
                }
                clearPendingPlanloopRebind()
            } else if let root = authority.repositoryBindings.first(where: { $0.root.alias == "planloop" })?.root {
                if let index = updatedConfiguration.roots.firstIndex(where: { $0.alias == root.alias }) {
                    let previousID = updatedConfiguration.roots[index].id
                    updatedConfiguration.roots[index] = root
                    if selectedRootID == previousID { selectedRootID = root.id }
                } else {
                    updatedConfiguration.roots.append(root)
                    if selectedRootID == nil { selectedRootID = root.id }
                }
            }
            updatedConfiguration.organizationId = authority.organizationId
            updatedConfiguration.workspaceId = authority.workspaceId
            updatedConfiguration.membershipId = authority.membershipId
            if let projectRef = authority.projectRef, !projectRef.isEmpty {
                updatedConfiguration.projectRef = projectRef
            }
            updatedConfiguration.enrolledDeviceId = authority.deviceId
            updatedConfiguration.activeSessionId = authority.sessionId
            configuration = updatedConfiguration
            if runtimeLaunchMode.allowsWriterPolling {
                authorityBrokerService.start(configuration: configuration)
                schedulePendingGoalGitCustodyPmReadback()
            }
            guard let managedRuntime = authority.managedRuntime else {
                managedEndpointIdentity = nil
                notice = "Cloud authority 缺少 managed MCP binding，已 fail closed"
                refreshProductReadiness()
                return
            }
            guard let endpointIdentity = authority.endpointIdentity else {
                managedEndpointIdentity = nil
                notice = "Cloud authority 缺少 endpoint identity，已 fail closed"
                refreshProductReadiness()
                return
            }
            managedEndpointIdentity = endpointIdentity
            refreshMCPCompatibility()
            guard mcpCompatibilityState.compatibilityStatus == .compatible else {
                runtimeService.stop()
                notice = "MCP runtime compatibility 未通過（\(mcpCompatibilityState.compatibilityStatus.rawValue)），已阻止 managed runtime auto-start。"
                refreshProductReadiness()
                return
            }
            notice = "Cloud repository authority 已 materialize；Desktop 正式 runtime 使用 managed transport / local 8888。Descriptor：\(managedRuntime.descriptorURL.lastPathComponent)"
            if runtimeLaunchMode.allowsWriterPolling {
                chatGPTReadbackIngress.beginSession()
                chatGPTReadbackIngress.start()
            } else {
                chatGPTReadbackIngress.stop()
            }
            runtimeService.startManaged(
                configuration: configuration,
                managedRuntime: managedRuntime,
                readbackTraceURL: chatGPTReadbackIngress.evidenceStore.fileURL,
                onReady: { [weak self] in
                    guard let self else { return }
                    if self.runtimeLaunchMode.suppressesCompanion {
                        self.tunnelService.start(configuration: self.configuration)
                        self.notice = "M2-C identity validation: 8888 ready; Companion/Writer are suppressed, managed transport initialization proceeds."
                        self.refreshProductReadiness()
                        return
                    }
                    // The Companion is a sibling execution child, not part of
                    // the 8888 authority surface. Starting it here proves the
                    // real Desktop lifecycle callsite while the child remains
                    // construction-only until a complete Cloud owner binding
                    // and explicit directive arrive.
                    guard self.runtimeService.startCompanion(
                        canonicalRepositoryPath: self.configuration.roots.first?.path,
                        ownerCapabilitySocketPath: self.ownerCapabilitySocketPath,
                        onMessage: { [weak self] data in
                            guard let self,
                                  let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                                  let messageType = value["messageType"] as? String else { return }
                            switch messageType {
                            case "capability.hello":
                                self.notice = "Companion bridge 已啟動，等待 Cloud execution authority。"
                            case "owner.binding.accepted":
                                self.notice = "Companion 已接受 Cloud owner binding；execution 仍受 Cloud lease / material gate 約束。"
                                self.scheduleAutomaticExecutionJobPoll()
                            case "execution.admission.binding.accepted":
                                self.receiveCompanionExecutionAdmissionAccepted(data)
                            case "execution.event":
                                switch value["status"] as? String {
                                case "SUCCEEDED":
                                    self.trustedExecutionIntentStatus = "Companion 回報 V2 Execute 終止成功；Repo containment／Evidence 尚須獨立驗證。"
                                case "FAILED":
                                    self.trustedExecutionIntentStatus = "Companion 回報 V2 Execute 失敗；未將失敗回報升格為 Goal 證據。"
                                case "PAUSED":
                                    self.trustedExecutionIntentStatus = "Companion 回報 V2 Execute 暫停；需要重新檢視目前權限與工作狀態。"
                                default:
                                    self.trustedExecutionIntentStatus = "收到 Companion execution event；等待終止結果。"
                                }
                            default:
                                break
                            }
                        },
                        onErrorOutput: { [weak self] _ in
                            // Do not project child stderr into UI or persisted
                            // state; the bridge owns bounded, secret-free
                            // diagnostics and the lifecycle remains closed.
                            self?.notice = "Companion bridge 保持 fail closed；等待有效 Cloud authority。"
                        },
                        onExit: { [weak self] _ in
                            self?.companionProcessDidExit()
                        },
                    ) else {
                        self.notice = "Companion artifact 尚未可用；8888 維持獨立，execution 保持 fail closed。"
                        return
                    }
                    self.bindCompanionOwnerIfAvailable()
                    self.tunnelService.start(configuration: self.configuration)
                },
                onExit: { [weak self] in
                    self?.clearOwnerCapabilityProductPath(clearPendingBinding: true)
                    self?.chatGPTReadbackIngress.stop()
                    self?.tunnelService.stop()
                },
            )
        } else {
            if pendingPlanloopRebindRoot != nil, !isStartingConfirmedRepositoryRebind {
                let cloudConfirmed = pendingPlanloopRebindCloudLocationConfirmed
                let locationWasPersisted = pendingPlanloopRebindLocationWasPersisted
                clearPendingPlanloopRebind()
                notice = locationWasPersisted
                    ? "Cloud Repo 位置已讀回並保存，但 Control Session 未建立；8888 與 tunnel 維持關閉。"
                    : cloudConfirmed
                        ? "Cloud Repo 位置讀回已確認，但本機設定保存失敗；原本機路徑保留，受管服務維持關閉。"
                        : "Cloud Rebind 未通過 Cloud 位置讀回；本機設定保持不變，受管服務維持關閉。"
            }
            googleAccountAuthorizationService.clearRuntimeBinding()
            attemptedAutomaticHandoffGoalID = nil
            configuration.enrolledDeviceId = ""
            configuration.activeSessionId = ""
            managedEndpointIdentity = nil
            chatGPTReadbackIngress.stop()
            tunnelService.stop()
            clearOwnerCapabilityProductPath(clearPendingBinding: true)
            runtimeService.stop()
        }
        refreshProductReadiness()
    }

    private func observeReadinessDependencies() {
        runtimeService.$snapshot
            .sink { [weak self] _ in self?.refreshProductReadiness() }
            .store(in: &readinessCancellables)
        tunnelService.$snapshot
            .sink { [weak self] _ in self?.refreshProductReadiness() }
            .store(in: &readinessCancellables)
        identityLifecycleService.$snapshot
            .sink { [weak self] identity in self?.refreshProductReadiness(identity: identity) }
            .store(in: &readinessCancellables)
    }

    private static func loadConfiguration(from url: URL) -> DesktopConfiguration {
        guard let data = try? Data(contentsOf: url),
              var value = try? JSONDecoder().decode(DesktopConfiguration.self, from: data) else {
            // A clean install has no user-controlled Cloud binding yet. Use
            // only the public Cloud bootstrap surface so OAuth can start;
            // organization/workspace/membership/project values remain empty
            // until Cloud returns an authoritative fresh-session readback.
            return DesktopConfiguration.cleanInstallBootstrap()
        }
        var bootstrapChanged = false
        if value.cloudBaseURL.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            value.cloudBaseURL = DesktopConfiguration.defaultCloudBaseURL
            bootstrapChanged = true
        }
        if value.organizationSlug.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            value.organizationSlug = DesktopConfiguration.defaultOrganizationSlug
            bootstrapChanged = true
        }
        let migratedRoots = value.roots.filter { $0.alias != "desktop_control" }
        guard migratedRoots.count != value.roots.count else { return value }
        value.roots = migratedRoots
        persistMigratedConfiguration(value, to: url)
        return value
    }

    /// Removes only the retired product binding from an existing local
    /// configuration. The physical checkout is intentionally never inspected,
    /// moved, deleted, or passed to Git; this is a bounded JSON migration.
    private static func persistMigratedConfiguration(_ configuration: DesktopConfiguration, to url: URL) {
        let fileManager = FileManager.default
        guard url.path != "/",
              url.path == url.standardizedFileURL.path,
              url.path == url.resolvingSymlinksInPath().path else { return }
        do {
            let parent = url.deletingLastPathComponent()
            try fileManager.createDirectory(at: parent, withIntermediateDirectories: true)
            let data = try JSONEncoder().encode(configuration)
            try data.write(to: url, options: .atomic)
        } catch {
            // Keep the migrated value in memory even if a local persistence
            // failure occurs; the next normal configuration save retries it.
        }
    }

    static func loadPendingGoalGitCustodyReadbacks(
        from url: URL,
        now: Date = Date(),
    ) -> [DesktopPendingGoalGitCustodyReadback] {
        guard let attributes = try? FileManager.default.attributesOfItem(atPath: url.path),
              let size = attributes[.size] as? NSNumber,
              size.intValue > 0, size.intValue <= 1_000_000,
              let data = try? Data(contentsOf: url),
              let decoded = try? JSONDecoder().decode([DesktopPendingGoalGitCustodyReadback].self, from: data),
              decoded.count <= 32 else { return [] }
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let cutoff = now.addingTimeInterval(-30 * 24 * 60 * 60)
        return decoded.filter { record in
            guard record.terminalContext.isValid,
                  let retainedAt = formatter.date(from: record.terminalContext.retainedAt),
                  retainedAt >= cutoff else { return false }
            return true
        }
    }
}
