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

    static let requiredRepositoryAliases = ["planloop", "desktop_control", "idin_pm"]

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
                return "Repo alias 必須從 planloop、desktop_control、idin_pm 中明確選擇"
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
    @Published var gptWebAuthorizationState: GPTWebAuthorizationState = .manualSetupRequired
    @Published private(set) var mcpCompatibilityState: MCPCompatibilityState = .unknown
    @Published private(set) var productReadiness: DesktopProductReadinessSnapshot = .empty
    @Published var notice: String = ""

    let runtimeService: PlanLoopRuntimeService
    let tunnelService: CloudflareTunnelService
    let authorityBrokerService: AuthorityBrokerService
    let identityLifecycleService: DesktopIdentityLifecycleService
    let mcpCompatibilityService: MCPCompatibilityService

    private let configurationURL: URL
    let onboardingReceiptStore: ChatGPTOnboardingReceiptStore
    private(set) var onboardingReceipt: ChatGPTOnboardingReceipt?
    private var readinessCancellables = Set<AnyCancellable>()

    init(
        runtimeService: PlanLoopRuntimeService? = nil,
        tunnelService: CloudflareTunnelService? = nil,
        authorityBrokerService: AuthorityBrokerService? = nil,
        identityLifecycleService: DesktopIdentityLifecycleService? = nil,
        mcpCompatibilityService: MCPCompatibilityService? = nil,
        configurationURL: URL? = nil,
        onboardingReceiptStore: ChatGPTOnboardingReceiptStore? = nil,
    ) {
        self.runtimeService = runtimeService ?? PlanLoopRuntimeService()
        self.tunnelService = tunnelService ?? CloudflareTunnelService()
        self.authorityBrokerService = authorityBrokerService ?? AuthorityBrokerService()
        self.identityLifecycleService = identityLifecycleService ?? DesktopIdentityLifecycleService(
            managedRuntimeStore: ManagedMCPRuntimeConfigurationStore(),
        )
        self.mcpCompatibilityService = mcpCompatibilityService ?? MCPCompatibilityService()
        let directory = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("PlanLoop Desktop", isDirectory: true)
        let resolvedConfigurationURL = configurationURL ?? directory.appendingPathComponent("configuration.json")
        self.configurationURL = resolvedConfigurationURL
        self.onboardingReceiptStore = onboardingReceiptStore ?? ChatGPTOnboardingReceiptStore()
        self.configuration = Self.loadConfiguration(from: resolvedConfigurationURL)
        self.selectedRootID = configuration.roots.first?.id
        self.onboardingReceipt = self.onboardingReceiptStore.load()
        self.gptWebAuthorizationState = self.onboardingReceipt == nil ? .manualSetupRequired : .configuredUnknown
        refreshMCPCompatibility()
        self.identityLifecycleService.onAuthorityChanged = { [weak self] authority in
            self?.applyIdentityAuthority(authority)
        }
        observeReadinessDependencies()
        refreshProductReadiness()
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

        return RepoRoot(
            alias: alias,
            path: candidateURL.path,
            normalizedRemoteIdentity: remote,
            defaultBranch: branch,
            observedHead: head,
            filesystemDeviceId: device.stringValue,
            filesystemInode: inode.stringValue,
        )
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
            notice = "建立 Repo authority 前的本機 identity revalidation 失敗：\(error.localizedDescription)"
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
        identityLifecycleService.stop()
        authorityBrokerService.stop()
        tunnelService.stop()
        runtimeService.stop()
        refreshProductReadiness()
    }

    func startIdentityLifecycle() {
        identityLifecycleService.start(
            configuration: configuration,
            repositoryOperation: .establishExistingAuthority
        )
        refreshProductReadiness()
    }

    func approvePendingEnrollment() {
        Task { await identityLifecycleService.approvePendingEnrollment() }
    }

    func signOutIdentity() {
        identityLifecycleService.signOut()
        authorityBrokerService.stop()
        refreshProductReadiness()
    }

    func openGPTWebSettings() {
        guard let url = URL(string: "https://chatgpt.com/") else { return }
        NSWorkspace.shared.open(url)
        notice = "請在 GPT Web 的 Settings → Apps 中連接／授權 PlanLoop MCP app；Desktop 不會偽造授權成功。"
    }

    func markGPTWebConfigured() {
        let endpoint = tunnelService.snapshot.endpoint.isEmpty
            ? "https://\(configuration.tunnelHostname)/mcp"
            : tunnelService.snapshot.endpoint
        do {
            onboardingReceipt = try onboardingReceiptStore.save(endpoint: endpoint)
            gptWebAuthorizationState = .configuredUnknown
            notice = "已記錄人工設定完成；仍須以 GPT Web 實際 Scan Tools／呼叫測試驗證。"
        } catch {
            gptWebAuthorizationState = .manualSetupRequired
            notice = "GPT Web 設定 receipt 已 fail closed：\(error.localizedDescription)"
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

    func saveCloudflareToken(_ token: String) {
        do {
            try tunnelService.saveToken(token)
            notice = "Cloudflare token 已保存至 Keychain。"
        } catch {
            notice = error.localizedDescription
        }
    }

    func removeCloudflareToken() {
        do {
            try tunnelService.removeToken()
            notice = "Cloudflare token 已從 Keychain 移除。"
        } catch {
            notice = error.localizedDescription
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
        authorityBrokerService.stop()
        if let authority {
            configuration.enrolledDeviceId = authority.deviceId
            configuration.activeSessionId = authority.sessionId
            authorityBrokerService.start(configuration: configuration)
            guard let managedRuntime = authority.managedRuntime else {
                notice = "Cloud authority 缺少 managed MCP binding，已 fail closed"
                refreshProductReadiness()
                return
            }
            refreshMCPCompatibility()
            guard mcpCompatibilityState.compatibilityStatus == .compatible else {
                runtimeService.stop()
                notice = "MCP runtime compatibility 未通過（\(mcpCompatibilityState.compatibilityStatus.rawValue)），已阻止 managed runtime auto-start。"
                refreshProductReadiness()
                return
            }
            notice = "Cloud repository authority 已 materialize；Desktop 正式 runtime 使用 planloop-tunnel / local 8788。Descriptor：\(managedRuntime.descriptorURL.lastPathComponent)"
            runtimeService.startManaged(
                configuration: configuration,
                managedRuntime: managedRuntime,
                onReady: { [weak self] in
                    guard let self else { return }
                    self.tunnelService.start(configuration: self.configuration)
                },
                onExit: { [weak self] in
                    self?.tunnelService.stop()
                },
            )
        } else {
            configuration.enrolledDeviceId = ""
            configuration.activeSessionId = ""
            tunnelService.stop()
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
              let value = try? JSONDecoder().decode(DesktopConfiguration.self, from: data) else {
            return DesktopConfiguration()
        }
        return value
    }
}
