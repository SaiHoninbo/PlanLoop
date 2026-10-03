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
    @Published private(set) var pendingGenesisAdmission: PendingGenesisAdmission? = nil
    @Published private(set) var pendingMaterialOperation: PendingMaterialOperationEvent? = nil
    @Published private(set) var materialApprovalState: MaterialApprovalUIState = .idle
    @Published private(set) var materialAuthorizationReadback: MaterialAuthorizationReadback? = nil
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
    let onboardingReceiptStore: ChatGPTOnboardingReceiptStore
    private(set) var onboardingReceipt: ChatGPTOnboardingReceipt?
    private var readinessCancellables = Set<AnyCancellable>()
    private let genesisDeepLinkReceiver = GenesisAdmissionDeepLinkReceiver()
    private var managedEndpointIdentity: String?
    private var pendingCompanionOwnerBinding: DesktopCompanionOwnerBinding?
    private(set) var activeCompanionOwnerBinding: DesktopCompanionOwnerBinding?
    private var pendingCompanionExecutionAdmission: DesktopExecutionAdmissionBinding?
    private var automaticExecutionDispatchInProgress = false
    private var automaticExecutionJobId: String?
    private var automaticExecutionRequestedPaths: [String]?
    private var automaticallyDispatchedExecutionJobIds = Set<String>()
    /// Cloud-authenticated projection is process-memory only. It is not yet
    /// sent to the construction-only child or treated as an executed directive.
    private var trustedExecutionIntent: DesktopTrustedExecutionIntentReadback?
    private var executionAdmissionExpiryTask: Task<Void, Never>?
    private var pendingGoalGitCustodyReadbacks: [DesktopPendingGoalGitCustodyReadback] = []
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
    /// context. No signing or submission consumes this projection yet.
    private var validatedExternalDurableCustodyCompositions: [String: ValidatedExternalDurableCustodyComposition] = [:]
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
    ) {
        self.runtimeService = runtimeService ?? PlanLoopRuntimeService()
        self.tunnelService = tunnelService ?? CloudflareTunnelService()
        self.authorityBrokerService = authorityBrokerService ?? AuthorityBrokerService()
        self.identityLifecycleService = identityLifecycleService ?? DesktopIdentityLifecycleService(
            managedRuntimeStore: ManagedMCPRuntimeConfigurationStore(),
        )
        self.googleAccountAuthorizationService = googleAccountAuthorizationService ?? GoogleAccountAuthorizationService()
        self.mcpCompatibilityService = mcpCompatibilityService ?? MCPCompatibilityService()
        self.chatGPTReadbackIngress = chatGPTReadbackIngress ?? ChatGPTReadbackIngress()
        self.materialApprovalAdapter = materialApprovalAdapter ?? UnavailableMaterialApprovalAuthoritativeAdapter()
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
        self.identityLifecycleService.onManagedTransportBootstrapReady = { [weak self] bootstrap in
            self?.tunnelService.prepareManagedTransportBootstrap(bootstrap)
        }
        self.identityLifecycleService.onReadonlyCapabilityGrantAvailable = { [weak self] in
            self?.startOwnerCapabilitySocketIfReady()
        }
        self.identityLifecycleService.onHeartbeat = { [weak self] in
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
        pendingMaterialOperation = event
        materialApprovalState = .pending
        materialAuthorizationReadback = nil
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

    func cancelPendingMaterialOperation() {
        pendingMaterialOperation = nil
        materialApprovalState = .idle
        notice = "已取消這次 material operation；未修改 authorization。"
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
            pendingMaterialOperation = nil
            materialApprovalState = .approved
            notice = "已批准並取得 exact durable approval；同一 operation 不會重複詢問。"
        } catch {
            materialApprovalState = .failed(error.localizedDescription)
            notice = "Material approval 維持 fail closed：\(error.localizedDescription)"
        }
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

    static func materializeRepositoryRoot(alias: String, path: String) throws -> RepoRoot {
        guard isCanonicalRepositoryAlias(alias) else {
            throw RepositoryIdentityError.invalidRepositoryAlias
        }
        let requestedURL = URL(fileURLWithPath: path).standardizedFileURL
        let candidateURL = requestedURL.resolvingSymlinksInPath()
        guard candidateURL.path == requestedURL.path else {
            throw RepositoryIdentityError.repositoryPathIsSymlink
        }
        var isDirectory: ObjCBool = false
        guard FileManager.default.fileExists(atPath: candidateURL.path, isDirectory: &isDirectory), isDirectory.boolValue else {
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
        let attributes = try FileManager.default.attributesOfItem(atPath: candidateURL.path)
        guard let device = attributes[.systemNumber] as? NSNumber,
              let inode = attributes[.systemFileNumber] as? NSNumber,
              device.uint64Value > 0,
              inode.uint64Value > 0 else {
            throw RepositoryIdentityError.pathIsNotDirectory(candidateURL.path)
        }
        let statusDigest = try inheritedStatusDigest(for: candidateURL.path)

        return RepoRoot(
            alias: alias,
            path: candidateURL.path,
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
        do {
            let refreshedRoots = try configuration.roots.map {
                try Self.materializeRepositoryRoot(alias: $0.alias, path: $0.path)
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

    /// Runs the separate, user-confirmed repository location rebind action.
    /// Ordinary readiness/login actions always use `establishExistingAuthority`.
    func explicitlyRebindConfiguredRepositories() {
        guard configuration.roots.filter({ $0.alias == "planloop" }).count == 1 else {
            notice = "需要唯一的本機 planloop Repo 設定；未呼叫 Cloud declaration。"
            return
        }
        do {
            configuration.roots = try configuration.roots.map {
                try Self.materializeRepositoryRoot(alias: $0.alias, path: $0.path)
            }
            identityLifecycleService.start(
                configuration: configuration,
                repositoryOperation: .declareOrRebindConfiguredRepositories
            )
            notice = "已開始明確的 Repository rebind；Cloud discovery、lease 與 revision preflight 通過後才會更新位置。"
        } catch {
            notice = "重新驗證本機 Repository 失敗；未呼叫 Cloud declaration：\(error.localizedDescription)"
        }
        refreshProductReadiness()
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
    /// this method additionally compares claims with the configured local Repo.
    /// It never calls Cloud or creates a Goal.
    func receiveGenesisDeepLink(_ url: URL) {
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
            pendingGenesisAdmission = pending
            notice = "已收到 Genesis intent；請確認後由 Desktop 重新取得 status/location evidence。"
        } catch {
            pendingGenesisAdmission = nil
            notice = "Genesis handoff 已 fail closed：\(error.localizedDescription)"
        }
        refreshProductReadiness()
    }

    func cancelPendingGenesisAdmission() {
        pendingGenesisAdmission = nil
        notice = "已取消 Genesis handoff；未呼叫 Cloud。"
        refreshProductReadiness()
    }

    /// Re-materializes local Git evidence and delegates the only mutating
    /// operation to the lifecycle-owned credential boundary. The button in
    /// the confirmation sheet is the sole caller of this method.
    func confirmPendingGenesisAdmission() {
        guard let pending = pendingGenesisAdmission else {
            notice = "沒有待確認的 Genesis intent。"
            return
        }

        guard let configuredRoot = configuration.roots.first(where: {
            $0.alias == pending.intent.repositoryClaim.repositoryAlias
        }) else {
            notice = "Genesis confirmation 已 fail closed：找不到已設定的 Repo。"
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
            notice = "Repo evidence 已重新確認；等待 Cloud authority 與可重用 credential，未接受任何 intent 權威欄位。"
            let lifecycle = identityLifecycleService
            Task { [weak self] in
                do {
                    let response = try await lifecycle.admitInitialGenesis(
                        intent: pending.intent,
                        repositoryRoot: freshRoot,
                    )
                    guard let self else { return }
                    self.pendingGenesisAdmission = nil
                    self.notice = response.created
                        ? "Genesis 已由使用者確認並建立 ACTIVE Goal。"
                        : "Genesis intent 已安全重播；Cloud 回傳既有 ACTIVE Goal。"
                    self.refreshProductReadiness()
                } catch {
                    guard let self else { return }
                    // Keep the pending intent visible so a failed or stale
                    // authority cannot be mistaken for successful admission.
                    self.notice = "Genesis admission 已 fail closed：\(error.localizedDescription)"
                    self.refreshProductReadiness()
                }
            }
        } catch {
            notice = "Genesis confirmation 已 fail closed：\(error.localizedDescription)"
        }
        refreshProductReadiness()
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

    func refreshProductReadiness() {
        productReadiness = DesktopProductReadinessResolver.resolve(
            roots: configuration.roots,
            identity: identityLifecycleService.snapshot,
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

    private func currentEngineeringRepositoryObservation() -> EngineeringRepositoryObservation? {
        guard let configuredRoot = configuration.roots.first else {
            return nil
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
    private func currentFreshExecutionAdmissionObservation() throws -> EngineeringRepositoryObservation {
        let selectedRoot = selectedRootID.flatMap { selectedID in
            configuration.roots.first { $0.id == selectedID }
        } ?? configuration.roots.first
        guard let configuredRoot = selectedRoot else {
            throw RepositoryIdentityError.gitCommandFailed("selected repository")
        }
        let root = try Self.materializeRepositoryRoot(alias: configuredRoot.alias, path: configuredRoot.path)
        guard root.path == URL(fileURLWithPath: configuredRoot.path).standardizedFileURL.path,
              configuredRoot.normalizedRemoteIdentity == nil
                || root.normalizedRemoteIdentity == configuredRoot.normalizedRemoteIdentity,
              configuredRoot.filesystemDeviceId == nil
                || root.filesystemDeviceId == configuredRoot.filesystemDeviceId,
              configuredRoot.filesystemInode == nil
                || root.filesystemInode == configuredRoot.filesystemInode,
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
        if let jobId = acceptedExecutionAdmission?.engineeringExecutionJobId,
           jobId == automaticExecutionJobId {
            _ = await executeTrustedDirectiveForActiveCompanion(automaticJobId: jobId)
        } else {
            _ = await executeTrustedDirectiveForActiveCompanion(automaticJobId: nil)
        }
    }

    private func executeTrustedDirectiveForActiveCompanion(automaticJobId: String?) async -> Bool {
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
        guard !automaticExecutionDispatchInProgress else { return }
        _ = await requestExecutionAdmission(claimedJob: nil, automatic: false)
    }

    private func requestExecutionAdmission(
        claimedJob suppliedJob: EngineeringExecutionJobClaim?,
        automatic: Bool,
    ) async -> Bool {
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
        guard !isRequestingExecutionAdmission,
              let ownerBinding = activeCompanionOwnerBinding,
              ownerBinding.expiresAt > Date(),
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
                      let authority = identityLifecycleService.currentAuthority,
                      DesktopAutomaticExecutionDispatchPolicy.matches(
                        job: claimedJob,
                        ownerBinding: ownerBinding,
                        authority: authority,
                        intentId: configuration.projectRef,
                      ) else {
                    executionAdmissionStatus = "自動派工的 Job 未與目前 session、device、intent、repository、requested paths 精確相符；fail closed。"
                    return false
                }
            }
            let before = try currentFreshExecutionAdmissionObservation()
            let admissionReceipt = try await identityLifecycleService.admitCurrentExecution(
                for: ownerBinding,
                localObservation: before,
            )
            let readback = admissionReceipt.cloudReadback
            let after = try currentFreshExecutionAdmissionObservation()
            guard activeCompanionOwnerBinding == ownerBinding,
                  runtimeService.isCompanionRunning,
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
                  readback.writerLease.expectedHead.caseInsensitiveCompare(afterHead) == .orderedSame,
                  let binding = DesktopExecutionAdmissionBinding(
                    ownerBinding: ownerBinding,
                    readback: readback,
                    repositoryObservation: admissionReceipt.repositoryObservation,
                    intentId: claimedJob?.intentId,
                ) else {
                executionAdmissionStatus = "准入結果回來時 Repo、Owner binding 或 Companion 已改變；權限沒有送入子程序。"
                return false
            }

            guard activeCompanionOwnerBinding == ownerBinding,
                  !automatic || binding.engineeringExecutionJobId == claimedJob?.jobId else {
                executionAdmissionStatus = "Cloud admission 未沿用同一個 Execution Job identity；fail closed。"
                return false
            }
            pendingCompanionExecutionAdmission = binding
            guard runtimeService.bindCompanionExecutionAdmission(binding) else {
                pendingCompanionExecutionAdmission = nil
                executionAdmissionStatus = "Companion 無法接收本次 Cloud lease；未確認執行准入交接。"
                return false
            }
            executionAdmissionStatus = "Cloud 已簽發本次 lease；等待 construction-only Companion 嚴格解析獨立 execution.admission.binding。"
            return true
        } catch {
            executionAdmissionStatus = "執行准入 fail closed；沒有把權限送給 Companion。"
            return false
        }
    }

    func makeVerifiedTerminalExecutionContext(
        ownerBinding: DesktopCompanionOwnerBinding,
        admission: DesktopExecutionAdmissionBinding,
        terminalProof: DesktopExecutionOwnerProtocolV2.TerminalProof,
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
    }

    private func schedulePendingGoalGitCustodyPmReadback() {
        Task { @MainActor [weak self] in
            await self?.refreshPendingGoalGitCustodyPmReadbacks()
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
                let validatedUnsignedFacts = try GoalGitCustodyObservationV1FactsProducer.produce(
                    terminalContext: context,
                    pmAcceptance: readback,
                    localCandidate: localCandidate,
                    acceptedAuthority: escrowReadback,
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
            guard record.custodyObservationReceipt == nil,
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
        guard !automaticExecutionDispatchInProgress else { return }
        automaticExecutionDispatchInProgress = true
        defer { automaticExecutionDispatchInProgress = false }

        if let pending = pendingCompanionExecutionAdmission {
            guard pending.engineeringExecutionJobId == automaticExecutionJobId,
                  automaticExecutionJobId != nil,
                  let expiry = Self.parseExecutionAdmissionExpiry(pending.writerLease.expiresAt),
                  expiry > Date(),
                  activeCompanionOwnerBinding?.bindingId == pending.ownerBindingId,
                  runtimeService.isCompanionRunning else { return }
            // Re-send the same token-free binding. Never claim another Job or
            // create another admission while this handoff awaits Companion.
            _ = runtimeService.bindCompanionExecutionAdmission(pending)
            return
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
                    trustedExecutionIntentStatus = "此 Job 的 immutable requested paths 不在目前 Cloud WriterLease 範圍內；未送出 Execute。"
                }
                return
            }
            selectedTrustedExecutionPaths = Set(requestedPaths)
            _ = await executeTrustedDirectiveForActiveCompanion(automaticJobId: jobId)
            return
        }

        guard let ownerBinding = activeCompanionOwnerBinding,
              ownerBinding.expiresAt > Date(),
              runtimeService.isCompanionRunning,
              !isRequestingExecutionAdmission,
              !isResolvingTrustedExecutionIntent,
              !isExecutingTrustedDirective,
              pendingCompanionExecutionAdmission == nil,
              acceptedExecutionAdmission == nil,
              trustedExecutionIntent == nil,
              !(writerLeaseCustodyReadback?.resolutionStatus == .active
                    && writerLeaseCustodyReadback?.writerAuthority == .active),
              let authority = identityLifecycleService.currentAuthority,
              DesktopAutomaticExecutionDispatchPolicy.matchesAuthority(
                authority,
                ownerBinding: ownerBinding,
                intentId: configuration.projectRef,
              ) else { return }

        do {
            guard let job = try await identityLifecycleService.claimPendingEngineeringExecutionJob(),
                  DesktopAutomaticExecutionDispatchPolicy.matches(
                    job: job,
                    ownerBinding: ownerBinding,
                    authority: authority,
                    intentId: configuration.projectRef,
                  ),
                  !automaticallyDispatchedExecutionJobIds.contains(job.jobId),
                  activeCompanionOwnerBinding == ownerBinding,
                  runtimeService.isCompanionRunning else { return }

            automaticExecutionJobId = job.jobId
            automaticExecutionRequestedPaths = job.requestedPaths
            let admissionWasSent = await requestExecutionAdmission(claimedJob: job, automatic: true)
            if !admissionWasSent, pendingCompanionExecutionAdmission == nil {
                automaticExecutionJobId = nil
                automaticExecutionRequestedPaths = nil
            }
        } catch {
            automaticExecutionJobId = nil
            automaticExecutionRequestedPaths = nil
        }
    }

    private func receiveCompanionExecutionAdmissionAccepted(_ data: Data) {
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
            if acceptedExecutionAdmission == nil, pendingCompanionExecutionAdmission == nil {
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
            let observation = try currentFreshExecutionAdmissionObservation()
            let recorded = try await identityLifecycleService.recordVerifiedTerminalResultWhileLeaseActive(
                for: owner,
                admission: admission,
                localObservation: observation,
                terminalProof: terminalProof,
            )
            guard activeCompanionOwnerBinding == owner,
                  acceptedExecutionAdmission == admission,
                  recorded.resolutionStatus == .active,
                  recorded.writerAuthority == .active,
                  let lease = recorded.lease else {
                throw DesktopExecutionOwnerCallbackError("TERMINAL_REJECTED")
            }
            writerLeaseCustodyReadback = recorded
            if let terminalContext = makeVerifiedTerminalExecutionContext(
                ownerBinding: owner,
                admission: admission,
                terminalProof: terminalProof,
            ) {
                retainVerifiedTerminalExecutionContext(terminalContext)
                schedulePendingGoalGitCustodyPmReadback()
            }
            return try Self.callbackPayloadData([
                "terminalRecorded": true,
                "released": false,
                "leaseId": lease.leaseId,
                "epoch": lease.epoch,
                "fencingToken": lease.fencingToken,
            ])

        case "execution.authority.release":
            guard let terminalProof = request.terminalProof,
                  let integrationRevision = terminalProof.integrationCustodyRevision,
                  trustedExecutionIntent?.directiveIntent.planVersionId == request.identity.planVersionId else {
                throw DesktopExecutionOwnerCallbackError("BINDING_MISMATCH")
            }
            let observation = try currentFreshExecutionAdmissionObservation()
            let released = try await identityLifecycleService.releaseWriterLeaseAfterVerifiedTerminal(
                for: owner,
                admission: admission,
                localObservation: observation,
                terminalProof: terminalProof,
                integrationCustodyRevision: integrationRevision,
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
            let directory = configurationURL.deletingLastPathComponent()
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            let data = try JSONEncoder().encode(configuration)
            try data.write(to: configurationURL, options: .atomic)
        } catch {
            notice = "無法保存本機設定：\(error.localizedDescription)"
        }
    }

    private func applyIdentityAuthority(_ authority: DesktopIdentityAuthority?) {
        clearOwnerCapabilityProductPath(clearPendingBinding: true)
        authorityBrokerService.stop()
        if let authority {
            var updatedConfiguration = configuration
            updatedConfiguration.organizationId = authority.organizationId
            updatedConfiguration.workspaceId = authority.workspaceId
            updatedConfiguration.membershipId = authority.membershipId
            if let projectRef = authority.projectRef, !projectRef.isEmpty {
                updatedConfiguration.projectRef = projectRef
            }
            updatedConfiguration.enrolledDeviceId = authority.deviceId
            updatedConfiguration.activeSessionId = authority.sessionId
            configuration = updatedConfiguration
            authorityBrokerService.start(configuration: configuration)
            schedulePendingGoalGitCustodyPmReadback()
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
            chatGPTReadbackIngress.beginSession()
            chatGPTReadbackIngress.start()
            runtimeService.startManaged(
                configuration: configuration,
                managedRuntime: managedRuntime,
                readbackTraceURL: chatGPTReadbackIngress.evidenceStore.fileURL,
                onReady: { [weak self] in
                    guard let self else { return }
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
            googleAccountAuthorizationService.clearRuntimeBinding()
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
            .sink { [weak self] _ in self?.refreshProductReadiness() }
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
