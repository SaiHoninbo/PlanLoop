import AppKit
import Combine
import CryptoKit
import Foundation

@MainActor
final class DesktopStore: ObservableObject {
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
    @Published private(set) var productReadiness: DesktopProductReadinessSnapshot = .empty
    @Published private(set) var engineeringWorkStatus: EngineeringWorkStatusReadback = .empty
    @Published private(set) var pendingGenesisAdmission: PendingGenesisAdmission? = nil
    @Published private(set) var pendingMaterialOperation: PendingMaterialOperationEvent? = nil
    @Published private(set) var materialApprovalState: MaterialApprovalUIState = .idle
    @Published private(set) var materialAuthorizationReadback: MaterialAuthorizationReadback? = nil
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
    private let ownerCapabilitySocketPath: URL
    let onboardingReceiptStore: ChatGPTOnboardingReceiptStore
    private(set) var onboardingReceipt: ChatGPTOnboardingReceipt?
    private var readinessCancellables = Set<AnyCancellable>()
    private let genesisDeepLinkReceiver = GenesisAdmissionDeepLinkReceiver()
    private var managedEndpointIdentity: String?
    private var pendingCompanionOwnerBinding: DesktopCompanionOwnerBinding?
    private(set) var activeCompanionOwnerBinding: DesktopCompanionOwnerBinding?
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
        let directory = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("PlanLoop Desktop", isDirectory: true)
        let resolvedConfigurationURL = configurationURL ?? directory.appendingPathComponent("configuration.json")
        self.configurationURL = resolvedConfigurationURL
        self.ownerCapabilitySocketPath = ownerCapabilitySocketPath ?? OwnerCapabilitySocketAdapter.defaultSocketPath()
        self.onboardingReceiptStore = onboardingReceiptStore ?? ChatGPTOnboardingReceiptStore()
        self.configuration = Self.loadConfiguration(from: resolvedConfigurationURL)
        self.selectedRootID = configuration.roots.first?.id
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

    func startEverything() {
        do {
            let refreshedRoots = try configuration.roots.map {
                try Self.materializeRepositoryRoot(alias: $0.alias, path: $0.path)
            }
            configuration.roots = refreshedRoots
            identityLifecycleService.start(
                configuration: configuration,
                repositoryOperation: .declareOrRebindConfiguredRepositories
            )
        } catch {
            notice = "登入前的本機 identity revalidation 失敗：\(error.localizedDescription)"
        }
        refreshProductReadiness()
    }

    func autoStartIfConfigured() {
        // Managed MCP is started only after Cloud authority and the local
        // controlled-readonly readiness gate have both succeeded.
    }

    func refreshMCPCompatibility() {
        let locator = BundleRuntimeLocator(bundle: .main)
        guard let artifactURL = locator.mcpToolSurfaceURL,
              let runtimeDirectory = locator.runtimeDirectory,
              artifactURL.path.hasPrefix(runtimeDirectory.path + "/"),
              let stagedRuntimeDirectory = locator.mcpRuntimeDirectory,
              let stagedArtifact = readBundledRuntimeFile(stagedRuntimeDirectory.appendingPathComponent("dist/index.js"), maxBytes: 128 * 1024 * 1024),
              let stagedLock = readBundledRuntimeFile(stagedRuntimeDirectory.appendingPathComponent("package-lock.json"), maxBytes: 8 * 1024 * 1024),
              let stagedPackage = readBundledRuntimeFile(stagedRuntimeDirectory.appendingPathComponent("package.json"), maxBytes: 1_048_576),
              let manifestData = readBundledRuntimeFile(runtimeDirectory.appendingPathComponent("runtime-manifest.json"), maxBytes: 1_048_576),
              FileManager.default.fileExists(atPath: artifactURL.path),
              (try? FileManager.default.attributesOfItem(atPath: artifactURL.path)[.size] as? NSNumber)?.intValue ?? 0 <= 1_048_576,
              (try? FileManager.default.attributesOfItem(atPath: artifactURL.path)[.type] as? FileAttributeType) == .typeRegular,
              (try? FileManager.default.destinationOfSymbolicLink(atPath: artifactURL.path)) == nil,
              let data = try? Data(contentsOf: artifactURL) else {
            failMCPCompatibility("MCP bundled compatibility artifact 缺失或無法安全讀取，已 fail closed。")
            return
        }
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

    private func readBundledRuntimeFile(_ url: URL, maxBytes: Int) -> Data? {
        guard url.path == url.resolvingSymlinksInPath().path,
              FileManager.default.fileExists(atPath: url.path),
              let attributes = try? FileManager.default.attributesOfItem(atPath: url.path),
              (attributes[.type] as? FileAttributeType) == .typeRegular,
              ((attributes[.size] as? NSNumber)?.intValue ?? 0) <= maxBytes else { return nil }
        return try? Data(contentsOf: url)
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
            writerLeaseCustodyReadback = nil
            return
        }
        activeCompanionOwnerBinding = binding
        pendingCompanionOwnerBinding = nil
        startOwnerCapabilitySocketIfReady()
        refreshWriterLeaseCustodyReadback(
            for: binding,
            localObservation: currentEngineeringRepositoryObservation(),
        )
    }

    func companionProcessDidExit() {
        clearOwnerCapabilityProductPath(clearPendingBinding: true)
    }

    private func clearOwnerCapabilityProductPath(clearPendingBinding: Bool) {
        stopOwnerCapabilitySocket()
        activeCompanionOwnerBinding = nil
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
        let adapter = OwnerCapabilitySocketAdapter(path: ownerCapabilitySocketPath, service: service)
        do {
            try adapter.start()
            ownerCapabilitySocketAdapter = adapter
        } catch {
            adapter.stop()
            notice = "Owner Capability 本機通訊端無法安全啟動；重大授權回呼保持關閉。"
        }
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
                        onMessage: { [weak self] data in
                            guard let self,
                                  let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                                  let messageType = value["messageType"] as? String else { return }
                            switch messageType {
                            case "capability.hello":
                                self.notice = "Companion bridge 已啟動，等待 Cloud execution authority。"
                            case "owner.binding.accepted":
                                self.notice = "Companion 已接受 Cloud owner binding；execution 仍受 Cloud lease / material gate 約束。"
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
}
