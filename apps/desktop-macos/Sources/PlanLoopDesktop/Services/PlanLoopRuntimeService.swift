import Darwin
import Foundation

@MainActor
final class PlanLoopRuntimeService: ObservableObject {
    @Published private(set) var snapshot = RuntimeSnapshot()
    @Published private(set) var logs: String = ""

    private let process = ManagedProcess()
    private let companionProcess = CompanionChildProcess()
    private var companionAdmission: DesktopExecutionAdmissionBinding?
    private let locator: BundleRuntimeLocator
    private let companionWorkspaceRoot: ManagedCompanionWorkspaceRoot
    private let environmentBuilder = RuntimeEnvironmentBuilder()
    private var healthTask: Task<Void, Never>?
    /// Process-memory only token for the single managed read-only anchor route.
    private var desktopObservationBridgeBearer: String?
    private var managedObservationBridgeRootAlias: String?

    init(
        bundle: Bundle = .main,
        companionWorkspaceRoot: ManagedCompanionWorkspaceRoot = ManagedCompanionWorkspaceRoot(),
    ) {
        locator = BundleRuntimeLocator(bundle: bundle)
        self.companionWorkspaceRoot = companionWorkspaceRoot
        if locator.missingResources().isEmpty {
            snapshot.state = .installed
            snapshot.message = "bundled runtime 可用"
        } else {
            snapshot.state = .notInstalled
            snapshot.message = "缺少：" + locator.missingResources().joined(separator: "、")
        }
    }

    func start(configuration: DesktopConfiguration) {
        guard !Self.isFormalManagedPort(configuration.localPort) else {
            fail("formal managed MCP port 8888 requires Cloud-authorized startManaged; diagnostic startup cannot use the formal lane.")
            return
        }
        guard !configuration.roots.isEmpty else {
            fail("請先選擇至少一個本地 repo")
            return
        }
        guard locator.missingResources().isEmpty,
              let nodeURL = locator.nodeURL,
              let ripgrepURL = locator.ripgrepURL,
              let runtimeDirectory = locator.mcpRuntimeDirectory else {
            snapshot.state = .notInstalled
            snapshot.message = "bundled runtime 尚未準備完成"
            return
        }
        guard configuration.roots.allSatisfy({ FileManager.default.fileExists(atPath: $0.path) }) else {
            fail("至少一個本地 repo 路徑已不存在")
            return
        }

        guard !process.isRunning else {
            snapshot.message = "runtime 已在執行中"
            return
        }
        guard Self.isPortAvailable(configuration.localPort) else {
            fail("MCP port \(configuration.localPort) 已被其他本機程序占用；已阻止啟動。")
            return
        }
        snapshot = RuntimeSnapshot(state: .starting, message: "正在啟動 readonly MCP runtime…")
        logs = ""

        let builder = RuntimeCommandBuilder(
            port: configuration.localPort,
            host: "127.0.0.1",
            allowedHost: configuration.tunnelHostname,
        )
        do {
            try process.start(
                executableURL: nodeURL,
                arguments: builder.arguments(for: configuration.roots),
                environment: environmentBuilder.environment(
                    runtimeDirectory: runtimeDirectory,
                    ripgrepURL: ripgrepURL,
                ),
                currentDirectoryURL: runtimeDirectory,
                onOutput: { [weak self] output in
                    self?.logs.append(output)
                    if let self, self.logs.count > 20_000 {
                        self.logs = String(self.logs.suffix(20_000))
                    }
                },
                onExit: { [weak self] status in
                    guard let self else { return }
                    self.healthTask?.cancel()
                    if self.snapshot.state == .stopping {
                        self.snapshot = RuntimeSnapshot(state: .stopped, message: "readonly MCP runtime 已停止")
                    } else {
                        self.snapshot = RuntimeSnapshot(state: .failed, message: "runtime 已結束，exit code \(status)")
                    }
                },
            )
            beginReadinessChecks(port: configuration.localPort)
        } catch {
            fail("runtime 啟動失敗：\(error.localizedDescription)")
        }
    }

    func startManaged(
        configuration: DesktopConfiguration,
        managedRuntime: ManagedMCPRuntimeConfiguration,
        readbackTraceURL: URL? = nil,
        onReady: @escaping @MainActor () -> Void,
        onExit: @escaping @MainActor () -> Void = {},
    ) {
        guard Self.isFormalManagedPort(managedRuntime.port) else {
            fail("managed MCP runtime must use the formal 8888 port; diagnostic ports cannot satisfy formal readiness.")
            return
        }
        guard let root = Self.managedBootstrapRoot(from: configuration.roots) else {
            fail("managed MCP 必須綁定唯一且存在的 planloop bootstrap repo")
            return
        }
        guard locator.missingResources().isEmpty,
              let nodeURL = locator.nodeURL,
              let ripgrepURL = locator.ripgrepURL,
              let runtimeDirectory = locator.mcpRuntimeDirectory else {
            snapshot.state = .notInstalled
            snapshot.message = "bundled runtime 尚未準備完成"
            return
        }
        guard !process.isRunning else {
            snapshot.message = "managed MCP runtime 已在執行中"
            return
        }
        guard Self.isPortAvailable(managedRuntime.port) else {
            fail("managed MCP port \(managedRuntime.port) 已被其他本機程序占用；已阻止啟動與 tunnel readiness。")
            return
        }

        guard let arguments = RuntimeCommandBuilder.managedArguments(root: root, runtime: managedRuntime) else {
            fail("managed MCP runtime 缺少有效的 HTTPS 公開來源")
            return
        }
        snapshot = RuntimeSnapshot(state: .starting, message: "正在啟動 controlled readonly MCP runtime…", controlledMode: true, port: managedRuntime.port)
        logs = ""
        let observationBridgeBearer = Self.makeObservationBridgeBearer()
        desktopObservationBridgeBearer = observationBridgeBearer
        managedObservationBridgeRootAlias = managedRuntime.rootAlias.isEmpty ? root.alias : managedRuntime.rootAlias
        do {
            var childEnvironment = environmentBuilder.environment(
                runtimeDirectory: runtimeDirectory,
                ripgrepURL: ripgrepURL,
                requireRepositoryProvenance: true,
                readbackTraceURL: readbackTraceURL,
                managedRuntime: managedRuntime,
            )
            childEnvironment["PLANLOOP_MCP_DESKTOP_ANCHOR_BRIDGE_TOKEN"] = observationBridgeBearer
            try process.start(
                executableURL: nodeURL,
                arguments: arguments,
                environment: childEnvironment,
                currentDirectoryURL: runtimeDirectory,
                onOutput: { [weak self] output in
                    self?.logs.append(output)
                    if let self, self.logs.count > 20_000 {
                        self.logs = String(self.logs.suffix(20_000))
                    }
                },
                onExit: { [weak self] status in
                    guard let self else { return }
                    self.healthTask?.cancel()
                    self.desktopObservationBridgeBearer = nil
                    self.managedObservationBridgeRootAlias = nil
                    onExit()
                    if self.snapshot.state == .stopping {
                        self.snapshot = RuntimeSnapshot(state: .stopped, message: "controlled readonly MCP runtime 已停止", controlledMode: true, port: managedRuntime.port)
                    } else {
                        self.snapshot = RuntimeSnapshot(state: .failed, message: "managed runtime 已結束，exit code \(status)", controlledMode: true, port: managedRuntime.port)
                    }
                },
            )
            beginManagedReadinessChecks(port: managedRuntime.port, onReady: onReady)
        } catch {
            desktopObservationBridgeBearer = nil
            managedObservationBridgeRootAlias = nil
            fail("managed runtime 啟動失敗：\(error.localizedDescription)")
        }
    }

    /// Reads Git anchors only through the existing managed MCP child process.
    /// A missing token or a root identity mismatch remains NOT_PROVEN; this
    /// method never starts/reconfigures an MCP service or accepts a path.
    func readDesktopObservationAnchors(
        repositoryAlias: String,
        expectedIdentity: DesktopExecutionOwnerProtocolV2.WorkspaceIdentity,
    ) async -> DesktopMCPReadObservationAnchorsV2? {
        guard process.isRunning,
              snapshot.state == .running,
              Self.isFormalManagedPort(snapshot.port),
              managedObservationBridgeRootAlias?.caseInsensitiveCompare(repositoryAlias) == .orderedSame,
              let bearer = desktopObservationBridgeBearer,
              let url = URL(string: "http://127.0.0.1:\(DesktopConfiguration.managedMCPPort)/internal/readonly-observation-anchors") else {
            return nil
        }
        let body: [String: String] = [
            "repository_alias": repositoryAlias,
            "expected_path_digest": expectedIdentity.pathDigest,
            "expected_device": expectedIdentity.device,
            "expected_inode": expectedIdentity.inode,
        ]
        guard let bodyData = try? JSONSerialization.data(withJSONObject: body), bodyData.count <= 4 * 1024 else { return nil }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.timeoutInterval = 2
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(bearer)", forHTTPHeaderField: "Authorization")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        request.httpBody = bodyData
        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            guard let http = response as? HTTPURLResponse,
                  http.statusCode == 200,
                  data.count <= 8 * 1024,
                  let object = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                  Set(object.keys) == Set(["observedAt", "headAnchor", "statusDigest", "observationId", "observationCoherence", "gitProbeStatus", "worktreeIdentity"]),
                  let identity = object["worktreeIdentity"] as? [String: Any],
                  Set(identity.keys) == Set(["status", "pathDigest", "device", "inode"]) else { return nil }
            let anchors = try JSONDecoder().decode(DesktopMCPReadObservationAnchorsV2.self, from: data)
            guard anchors.isValid else { return nil }
            if anchors.worktreeIdentity.status == "PROVEN" {
                guard anchors.worktreeIdentity.pathDigest?.caseInsensitiveCompare(expectedIdentity.pathDigest) == .orderedSame,
                      anchors.worktreeIdentity.device == expectedIdentity.device,
                      anchors.worktreeIdentity.inode == expectedIdentity.inode else { return nil }
            } else if anchors.worktreeIdentity.pathDigest != nil
                || anchors.worktreeIdentity.device != nil || anchors.worktreeIdentity.inode != nil {
                return nil
            }
            return anchors
        } catch {
            return nil
        }
    }

    func readDesktopWriterObservationAnchors(
        repositoryAlias: String,
        expectedIdentity: DesktopExecutionOwnerProtocolV2.WorkspaceIdentity,
        expectedHead: String,
        lease: DesktopWriterLeaseCustodyReadback.Lease,
    ) async -> DesktopMCPReadObservationAnchorsV2? {
        guard process.isRunning,
              snapshot.state == .running,
              Self.isFormalManagedPort(snapshot.port),
              managedObservationBridgeRootAlias?.caseInsensitiveCompare(repositoryAlias) == .orderedSame,
              let bearer = desktopObservationBridgeBearer,
              let url = URL(string: "http://127.0.0.1:\(DesktopConfiguration.managedMCPPort)/internal/readonly-observation-anchors") else {
            return nil
        }
        guard expectedHead.range(of: "^(?:[a-f0-9]{40}|[a-f0-9]{64})$", options: .regularExpression) != nil,
              lease.epoch > 0, lease.fencingToken > 0, lease.expiresAtDate > Date() else { return nil }
        let body: [String: Any] = [
            "repositoryAlias": repositoryAlias,
            "writerWorktreeIdentity": ["pathDigest": expectedIdentity.pathDigest, "device": expectedIdentity.device, "inode": expectedIdentity.inode],
            "expectedHead": expectedHead,
            "writerLease": ["id": lease.leaseId, "epoch": lease.epoch, "fencingToken": lease.fencingToken] as [String: Any],
        ]
        guard let bodyData = try? JSONSerialization.data(withJSONObject: body), bodyData.count <= 4 * 1024 else { return nil }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.timeoutInterval = 20
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(bearer)", forHTTPHeaderField: "Authorization")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        request.httpBody = bodyData
        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            guard let http = response as? HTTPURLResponse,
                  http.statusCode == 200,
                  data.count <= 8 * 1024,
                  let object = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                  Set(object.keys) == Set(["observedAt", "headAnchor", "statusDigest", "observationId", "observationCoherence", "gitProbeStatus", "worktreeIdentity"]),
                  let identity = object["worktreeIdentity"] as? [String: Any],
                  Set(identity.keys) == Set(["status", "pathDigest", "device", "inode"]) else { return nil }
            let anchors = try JSONDecoder().decode(DesktopMCPReadObservationAnchorsV2.self, from: data)
            guard anchors.isValid else { return nil }
            if anchors.worktreeIdentity.status == "PROVEN" {
                guard anchors.worktreeIdentity.pathDigest?.caseInsensitiveCompare(expectedIdentity.pathDigest) == .orderedSame,
                      anchors.worktreeIdentity.device == expectedIdentity.device,
                      anchors.worktreeIdentity.inode == expectedIdentity.inode else { return nil }
            } else if anchors.worktreeIdentity.pathDigest != nil
                || anchors.worktreeIdentity.device != nil || anchors.worktreeIdentity.inode != nil {
                return nil
            }
            return anchors
        } catch {
            return nil
        }
    }

    nonisolated static func managedBootstrapRoot(from roots: [RepoRoot]) -> RepoRoot? {
        let planloopRoots = roots.filter { $0.alias == "planloop" }
        guard planloopRoots.count == 1,
              let root = planloopRoots.first,
              FileManager.default.fileExists(atPath: root.path) else {
            return nil
        }
        return root
    }

    nonisolated static func isFormalManagedPort(_ port: Int) -> Bool {
        port == DesktopConfiguration.managedMCPPort
    }

    nonisolated private static func makeObservationBridgeBearer() -> String {
        (0..<2).map { _ in UUID().uuidString.lowercased().replacingOccurrences(of: "-", with: "") }.joined()
    }

    /// A preflight collision check prevents a stale local listener from being
    /// mistaken for the child we are about to launch. Readiness remains
    /// bounded and loopback-only; the child still has to pass /health and
    /// controlled /status after this check.
    nonisolated private static func isPortAvailable(_ port: Int) -> Bool {
        guard (1...65535).contains(port) else { return false }
        let descriptor = Darwin.socket(AF_INET, SOCK_STREAM, 0)
        guard descriptor >= 0 else { return false }
        defer { _ = Darwin.close(descriptor) }
        var address = sockaddr_in()
        address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        address.sin_family = sa_family_t(AF_INET)
        address.sin_port = in_port_t(UInt16(port)).bigEndian
        address.sin_addr = in_addr(s_addr: inet_addr("127.0.0.1"))
        return withUnsafePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.bind(descriptor, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) == 0
            }
        }
    }

    func stop() {
        healthTask?.cancel()
        healthTask = nil
        desktopObservationBridgeBearer = nil
        managedObservationBridgeRootAlias = nil
        companionProcess.stop()
        guard process.isRunning else {
            if snapshot.state != .notInstalled { snapshot.state = .stopped }
            return
        }
        snapshot.state = .stopping
        snapshot.message = "正在停止 readonly MCP runtime…"
        process.stop()
    }

    /// Starts only the bundled Companion artifact owned by this Desktop
    /// lifecycle.  Authority/lease/runtime construction remains owner-supplied
    /// by the authenticated Cloud path; this method never creates identity or
    /// starts execution by itself.
    @discardableResult
    func startCompanion(
        canonicalRepositoryPath: String? = nil,
        ownerCapabilitySocketPath: URL? = nil,
        onMessage: (@MainActor @Sendable (Data) -> Void)? = nil,
        onErrorOutput: (@MainActor @Sendable (String) -> Void)? = nil,
        onExit: (@MainActor @Sendable (Int32) -> Void)? = nil,
    ) -> Bool {
        guard companionProcess.isRunning == false, let paths = locator.companionLaunchPaths else {
            return false
        }
        companionAdmission = nil
        let directories: (workspace: URL, workspacePath: String, codexHomePath: String)
        let candidateBytesPath: String
        let continuationCheckpointPath: String
        do {
            directories = try prepareCompanionDirectories()
            let candidateBytesRoot = try companionWorkspaceRoot.prepareCandidateBytesRoot()
            let continuationCheckpointRoot = try companionWorkspaceRoot.prepareContinuationCheckpointRoot()
            guard let canonicalPath = BundleRuntimeLocator.canonicalFilesystemPath(candidateBytesRoot.path) else {
                throw ManagedCompanionWorkspaceRootError.insecurePath
            }
            guard let canonicalCheckpointPath = BundleRuntimeLocator.canonicalFilesystemPath(continuationCheckpointRoot.path) else {
                throw ManagedCompanionWorkspaceRootError.insecurePath
            }
            candidateBytesPath = canonicalPath
            continuationCheckpointPath = canonicalCheckpointPath
        } catch {
            fail("Desktop 管理的 Companion workspace／Codex home／candidate bytes／continuation checkpoint stores 無法安全初始化：\(error.localizedDescription)")
            return false
        }
        do {
            try companionProcess.start(
                // Companion is an ES-module JavaScript artifact. Launch it
                // through the bundled Node runtime; executing the .js file as
                // a native binary would fail before the bridge can remain
                // construction-only and fail closed.
                executableURL: paths.node,
                arguments: [paths.entrypoint],
                environment: Self.companionChildEnvironment(
                    codexHomeDirectory: directories.codexHomePath,
                    canonicalRepositoryPath: canonicalRepositoryPath,
                    isolatedWorkspaceRoot: directories.workspacePath,
                    runtimeDirectory: paths.runtime,
                    candidateBytesRoot: candidateBytesPath,
                    continuationCheckpointRoot: continuationCheckpointPath,
                    ownerCapabilitySocketPath: (ownerCapabilitySocketPath ?? OwnerCapabilitySocketAdapter.defaultSocketPath()).path,
                ),
                currentDirectoryURL: directories.workspace,
                onMessage: onMessage,
                onErrorOutput: onErrorOutput,
                onExit: onExit,
            )
            // Complete the existing bridge-family capability handshake. This
            // is only a versioned, secret-free hello; no authority, lease,
            // grant, or execution is created by startup.
            try companionProcess.writeEnvelope(Self.companionControlPlaneHello())
            return true
        } catch {
            companionProcess.stop()
            fail("Companion 啟動失敗：\(error.localizedDescription)")
            return false
        }
    }

    /// Companion receives a deliberately small process environment. In
    /// particular, Desktop auth tokens, provider credentials, and arbitrary
    /// parent-process secrets are never inherited by the bundled child.
    static func companionChildEnvironment(
        codexHomeDirectory: String,
        temporaryDirectory: String = NSTemporaryDirectory(),
        canonicalRepositoryPath: String? = nil,
        isolatedWorkspaceRoot: String? = nil,
        runtimeDirectory: String? = nil,
        candidateBytesRoot: String? = nil,
        continuationCheckpointRoot: String? = nil,
        ownerCapabilitySocketPath: String? = nil,
    ) -> [String: String] {
        var environment = [
            "HOME": codexHomeDirectory,
            "CODEX_HOME": codexHomeDirectory,
            "LANG": "en_US.UTF-8",
            "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
            "TMPDIR": temporaryDirectory,
        ]
        if let canonicalRepositoryPath { environment["PLANLOOP_CANONICAL_REPOSITORY_PATH"] = canonicalRepositoryPath }
        if let isolatedWorkspaceRoot { environment["PLANLOOP_ISOLATED_WORKSPACE_ROOT"] = isolatedWorkspaceRoot }
        if let runtimeDirectory { environment["PLANLOOP_RUNTIME_DIRECTORY"] = runtimeDirectory }
        if let candidateBytesRoot { environment["PLANLOOP_CANDIDATE_BYTES_ROOT"] = candidateBytesRoot }
        if let continuationCheckpointRoot { environment["PLANLOOP_CONTINUATION_CHECKPOINT_ROOT"] = continuationCheckpointRoot }
        if let ownerCapabilitySocketPath { environment["PLANLOOP_OWNER_CAPABILITY_SOCKET"] = ownerCapabilitySocketPath }
        return environment
    }

    /// Sends one validated Cloud owner binding over the existing strict child
    /// bridge.  The binding is identity/fencing metadata only; it does not
    /// provision a runtime, consume a grant, or execute a directive.
    @discardableResult
    func bindCompanionOwner(_ binding: DesktopCompanionOwnerBinding) -> Bool {
        guard isWaitingForCompanionAdmission else { return false }
        do {
            try companionProcess.writeEnvelope(binding.bridgeEnvelope)
            return true
        } catch {
            fail("Companion Cloud owner binding 失敗：\(error.localizedDescription)")
            return false
        }
    }

    /// Sends a fresh per-run Cloud admission result separately from the
    /// long-lived owner identity binding. Startup never calls this method.
    @discardableResult
    func bindCompanionExecutionAdmission(
        _ binding: DesktopExecutionAdmissionBinding,
        refreshBridgeCapabilities: Bool = false,
    ) -> Bool {
        guard companionProcess.isRunning,
              companionAdmission == nil || companionAdmission == binding else { return false }
        do {
            if refreshBridgeCapabilities {
                try companionProcess.writeEnvelope(Self.companionControlPlaneHello())
            }
            // A partial write may already have delivered the admission.
            companionAdmission = binding
            try companionProcess.writeEnvelope(binding.bridgeEnvelope)
            return true
        } catch {
            fail("Companion execution admission binding 失敗：\(error.localizedDescription)")
            return false
        }
    }

    /// Sends one explicit, already-compiled V2 execution or closeout request.
    /// Starting the child and binding authority never call this method.
    @discardableResult
    func sendCompanionDirectiveRequestV2(_ envelope: [String: Any]) -> Bool {
        guard companionProcess.isRunning,
              envelope["contractVersion"] as? Int == 2,
              envelope["messageType"] as? String == "directive.request",
              let directive = envelope["directive"] as? String,
              ["EXECUTE", "CONTINUE_CLOSEOUT"].contains(directive),
              envelope["operationClass"] as? String == "SOURCE_MUTATION" else { return false }
        do {
            try companionProcess.writeEnvelope(envelope)
            return true
        } catch {
            fail("Companion V2 execution request 傳送失敗；沒有重建權限：\(error.localizedDescription)")
            return false
        }
    }

    /// Returns a bounded, read-only ACC-2 observation to the already-running
    /// Companion over stdio. This path intentionally does not inspect or
    /// require OwnerBinding, WriterLease, or execution admission.
    @discardableResult
    func sendCompanionSemanticProgressReadResponse(_ envelope: [String: Any]) -> Bool {
        guard companionProcess.isRunning,
              Self.isValidSemanticProgressReadResponse(envelope) else { return false }
        do {
            try companionProcess.writeEnvelope(envelope)
            return true
        } catch {
            fail("Companion semantic progress readback 傳送失敗；維持 NOT_PROVEN：\(error.localizedDescription)")
            return false
        }
    }

    static func isValidSemanticProgressReadResponse(_ envelope: [String: Any]) -> Bool {
        var expectedTop: Set<String> = ["contractVersion", "messageType", "requestId", "scope", "attempt", "observedThrough", "gains"]
        let sharedGoalProgress = envelope["sharedGoalProgressV1"]
        if sharedGoalProgress != nil { expectedTop.insert("sharedGoalProgressV1") }
        guard Set(envelope.keys) == expectedTop,
              envelope["contractVersion"] as? Int == 1,
              envelope["messageType"] as? String == "semantic.progress.read.response",
              let requestId = envelope["requestId"] as? String,
              UUID(uuidString: requestId) != nil,
              let scope = envelope["scope"] as? [String: Any],
              Self.isValidSemanticProgressScope(scope),
              let attempt = envelope["attempt"] as? [String: Any],
              Self.isValidSemanticProgressAttempt(attempt),
              scope["goalId"] as? String == attempt["goalId"] as? String,
              scope["repositoryId"] as? String == attempt["repositoryId"] as? String,
              scope["executionRunId"] as? String == attempt["executionRunId"] as? String,
              scope["authorityRevision"] as? Int == attempt["authorityRevision"] as? Int,
              let observedThrough = envelope["observedThrough"] as? String,
              Self.isCanonicalSemanticProgressTimestamp(observedThrough),
              let observedAt = Self.semanticProgressDate(observedThrough),
              let completedAt = (attempt["completedAt"] as? String).flatMap(Self.semanticProgressDate),
              observedAt >= completedAt,
              sharedGoalProgress == nil || Self.isValidSharedGoalProgress(
                sharedGoalProgress!, scope: scope, completedAt: completedAt, observedThrough: observedAt,
              ),
              let gains = envelope["gains"] as? [String: Any] else { return false }
        let keys: Set<String> = ["NEW_EVIDENCE", "NEW_STATE", "NEW_CLAIM", "NEW_ARTIFACT", "NEW_FAILURE_CLASS", "NEW_DEPENDENCY"]
        guard Set(gains.keys) == keys else { return false }
        return gains.values.allSatisfy { raw in
            guard let gain = raw as? [String: Any],
                  Set(gain.keys) == ["value", "sourceRefs", "observedAt"],
                  let value = gain["value"],
                  (value as? Bool != nil || (value as? String) == "NOT_PROVEN"),
                  let observedAt = gain["observedAt"] as? String,
                  Self.isCanonicalSemanticProgressTimestamp(observedAt),
                  let gainObservedAt = Self.semanticProgressDate(observedAt),
                  gainObservedAt >= completedAt, gainObservedAt <= (Self.semanticProgressDate(observedThrough) ?? .distantPast),
                  let sourceRefs = gain["sourceRefs"] as? [String],
                  sourceRefs.count <= 64,
                  sourceRefs.allSatisfy({ $0.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$", options: .regularExpression) != nil }),
                  Set(sourceRefs).count == sourceRefs.count,
                  ((value as? String) == "NOT_PROVEN" || !sourceRefs.isEmpty) else { return false }
            return true
        }
    }

    private static func isValidSharedGoalProgress(
        _ value: Any,
        scope: [String: Any],
        completedAt: Date,
        observedThrough: Date,
    ) -> Bool {
        var expectedKeys: Set<String> = ["contractVersion", "scope", "attemptAttribution", "baselineSemanticRevision", "observedSemanticRevision", "revisionAdvanced", "sourceSnapshotDigest", "observedAt"]
        let reportedAttemptHistory = (value as? [String: Any])?["reportedAttemptHistoryV1"]
        if reportedAttemptHistory != nil { expectedKeys.insert("reportedAttemptHistoryV1") }
        guard let progress = value as? [String: Any],
              Set(progress.keys) == expectedKeys,
              progress["contractVersion"] as? Int == 1,
              progress["scope"] as? String == "GOAL_SHARED",
              progress["attemptAttribution"] as? String == "NOT_PROVEN",
              let baseline = progress["baselineSemanticRevision"] as? Int, baseline >= 0,
              let current = progress["observedSemanticRevision"] as? Int, current >= baseline,
              progress["revisionAdvanced"] as? Bool == (current > baseline),
              let sourceDigest = progress["sourceSnapshotDigest"] as? String,
              sourceDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              let observedAt = progress["observedAt"] as? String,
              isCanonicalSemanticProgressTimestamp(observedAt),
              let observedDate = semanticProgressDate(observedAt),
              observedDate >= completedAt, observedDate <= observedThrough else { return false }
        if let reportedAttemptHistory {
            return isValidReportedAttemptHistory(reportedAttemptHistory, scope: scope)
        }
        return true
    }

    private static func isValidReportedAttemptHistory(_ value: Any, scope: [String: Any]) -> Bool {
        let expectedKeys: Set<String> = ["contractVersion", "source", "attemptAttribution", "observedThrough", "reports", "hasMore", "nextBeforeSequence"]
        guard let history = value as? [String: Any],
              Set(history.keys) == expectedKeys,
              history["contractVersion"] as? Int == 1,
              history["source"] as? String == "CLOUD_DEVICE_SIGNED_SHADOW_REPORTS",
              history["attemptAttribution"] as? String == "NOT_PROVEN",
              let observedThrough = history["observedThrough"] as? String,
              isCanonicalSemanticProgressTimestamp(observedThrough),
              let observedThroughDate = semanticProgressDate(observedThrough),
              let reports = history["reports"] as? [Any], reports.count <= 64,
              let hasMore = history["hasMore"] as? Bool,
              let expectedGoalId = scope["goalId"] as? String,
              let expectedRepositoryId = scope["repositoryId"] as? String,
              let expectedAuthorityRevision = scope["authorityRevision"] as? Int else { return false }

        var previousSequence: Int?
        var reportIds = Set<String>()
        var reportDigests = Set<String>()
        for value in reports {
            guard let report = value as? [String: Any],
                  Set(report.keys) == ["reportId", "sequence", "reportDigest", "acceptedAt", "jobId", "attempt"],
                  let reportId = report["reportId"] as? String, UUID(uuidString: reportId) != nil,
                  let sequence = report["sequence"] as? Int, sequence > 0,
                  let reportDigest = report["reportDigest"] as? String,
                  reportDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
                  let acceptedAt = report["acceptedAt"] as? String,
                  isCanonicalSemanticProgressTimestamp(acceptedAt),
                  let acceptedDate = semanticProgressDate(acceptedAt), acceptedDate <= observedThroughDate,
                  let jobId = report["jobId"] as? String, UUID(uuidString: jobId) != nil,
                  let attempt = report["attempt"] as? [String: Any],
                  Self.isValidSemanticProgressAttempt(attempt),
                  attempt["goalId"] as? String == expectedGoalId,
                  attempt["repositoryId"] as? String == expectedRepositoryId,
                  attempt["authorityRevision"] as? Int == expectedAuthorityRevision,
                  let attemptCompletedAt = (attempt["completedAt"] as? String).flatMap(Self.semanticProgressDate),
                  acceptedDate >= attemptCompletedAt,
                  previousSequence.map({ sequence > $0 }) ?? true,
                  !reportIds.contains(reportId), !reportDigests.contains(reportDigest) else { return false }
            previousSequence = sequence
            reportIds.insert(reportId)
            reportDigests.insert(reportDigest)
        }

        guard let nextBeforeSequence = history["nextBeforeSequence"] else { return false }
        if let nextBeforeSequence = nextBeforeSequence as? Int {
            return hasMore && nextBeforeSequence > 0 && reports.first.flatMap({ ($0 as? [String: Any])?["sequence"] as? Int }) == nextBeforeSequence
        }
        return nextBeforeSequence is NSNull && !hasMore
    }

    private static func isValidSemanticProgressScope(_ scope: [String: Any]) -> Bool {
        let keys: Set<String> = ["organizationId", "workspaceId", "sessionId", "deviceId", "goalId", "goalVersionId", "goalVersionDigest", "repositoryId", "repositoryBindingId", "jobId", "executionRunId", "authorityRevision"]
        return Set(scope.keys) == keys
            && ["organizationId", "workspaceId", "sessionId", "deviceId", "goalId", "goalVersionId", "repositoryId", "repositoryBindingId", "jobId", "executionRunId"].allSatisfy({ (scope[$0] as? String).flatMap(UUID.init(uuidString:)) != nil })
            && (scope["goalVersionDigest"] as? String)?.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil
            && (scope["authorityRevision"] as? Int).map { $0 > 0 } == true
    }

    private static func isValidSemanticProgressAttempt(_ attempt: [String: Any]) -> Bool {
        let keys: Set<String> = ["goalId", "repositoryId", "executionRunId", "authorityRevision", "laneId", "strategyId", "turn", "attemptOrdinal", "completionOrdinal", "startedAt", "completedAt"]
        guard Set(attempt.keys) == keys,
              ["goalId", "repositoryId", "executionRunId"].allSatisfy({ (attempt[$0] as? String).flatMap(UUID.init(uuidString:)) != nil }),
              let authorityRevision = attempt["authorityRevision"] as? Int, authorityRevision > 0,
              let turn = attempt["turn"] as? Int, turn > 0,
              let ordinal = attempt["attemptOrdinal"] as? Int, ordinal > 0,
              let completion = attempt["completionOrdinal"] as? Int, completion > ordinal,
              let laneId = attempt["laneId"] as? String, !laneId.isEmpty, laneId.utf8.count <= 128,
              let strategyId = attempt["strategyId"] as? String,
              strategyId.range(of: "^acc2-v1-[a-f0-9]{64}$", options: .regularExpression) != nil,
              let startedAt = attempt["startedAt"] as? String, isCanonicalSemanticProgressTimestamp(startedAt),
              let completedAt = attempt["completedAt"] as? String, isCanonicalSemanticProgressTimestamp(completedAt),
              let started = semanticProgressDate(startedAt),
              let completed = semanticProgressDate(completedAt),
              started <= completed else { return false }
        return true
    }

    private static func isCanonicalSemanticProgressTimestamp(_ value: String) -> Bool {
        guard let date = semanticProgressDate(value) else { return false }
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.string(from: date) == value
    }

    private static func semanticProgressDate(_ value: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: value) ?? ISO8601DateFormatter().date(from: value)
    }

    /// Relays the exact renewed WriterLease from the already admitted Run to
    /// the bound Companion. This is metadata refresh only: it cannot create a
    /// lease, change scope, or dispatch work; Companion validates the frame
    /// against its current owner binding and active Run.
    @discardableResult
    func sendCompanionWriterLeaseRenewal(_ binding: DesktopExecutionAdmissionBinding) -> Bool {
        let lease = binding.writerLease
        guard companionProcess.isRunning,
              binding.engineeringExecutionJobId != nil,
              lease.contractVersion == 1,
              lease.messageType == "writer.lease",
              lease.ownerId == binding.deviceId,
              lease.repositoryBindingId == binding.repositoryBindingId,
              UUID(uuidString: lease.executionRunId) != nil,
              UUID(uuidString: binding.sessionId) != nil,
              UUID(uuidString: binding.deviceId) != nil else { return false }
        do {
            try companionProcess.writeEnvelope(binding.writerLeaseRenewalEnvelope)
            return true
        } catch {
            fail("Companion WriterLease renewal 傳送失敗；不會建立或重派 Writer 權限：\(error.localizedDescription)")
            return false
        }
    }

    var isCompanionRunning: Bool { companionProcess.isRunning }

    var hasCompanionProcess: Bool { companionProcess.process != nil }

    var isManagedTransportReady: Bool {
        process.isRunning && snapshot.controlledMode && snapshot.protocolReady
    }

    var isWaitingForCompanionAdmission: Bool {
        companionProcess.isRunning && companionAdmission == nil
    }

    /// Close the execution child's stdin after Cloud confirms the release.
    /// The existing exit callback owns starting its replacement.
    func finishReleasedCompanion(admissionRequestId: String) throws {
        guard companionAdmission?.requestId == admissionRequestId else { throw CompanionChildProcessError.admissionMismatch }
        try companionProcess.finishInput()
    }

    func prepareCodexGoal(objective: String, cloudGoalId: String) async throws -> PreparedDesktopCodexGoal {
        let prepared: PreparedDesktopCodexGoal = try await runCodexGoalCommand(
            "--prepare-provider-goal", input: ["objective": objective, "cloudGoalId": cloudGoalId],
        )
        guard prepared.matches(objective: objective) else { throw DesktopCodexGoalAdoptionError.invalidReadback }
        return prepared
    }

    func observeCodexGoal(_ prepared: PreparedDesktopCodexGoal) async throws -> DesktopCodexGoalReadback {
        let readback: DesktopCodexGoalReadback = try await runCodexGoalCommand("--observe-provider-goal", input: prepared)
        guard readback.matches(prepared) else { throw DesktopCodexGoalAdoptionError.invalidReadback }
        return readback
    }

    func readActiveCodexGoal(cloudGoalId: String, providerGoalId: String) async throws -> DesktopCodexGoalReadback {
        let readback: DesktopCodexGoalReadback = try await runCodexGoalCommand(
            "--read-active-provider-goal", input: ["cloudGoalId": cloudGoalId, "providerGoalId": providerGoalId],
        )
        guard readback.matchesActiveProviderGoal(providerGoalId) else { throw DesktopCodexGoalAdoptionError.invalidReadback }
        return readback
    }

    func readUnstartedWriterProof(
        job: EngineeringExecutionJobClaim,
        observation: EngineeringRepositoryObservation,
    ) async throws -> DesktopUnstartedWriterRecoveryProof {
        struct Readback: Decodable, Sendable { let companionObservationDigest: String }
        guard job.isUnstartedRecoveryCandidate, let runId = job.executionRunId, let leaseId = job.unstartedRecoveryLeaseId,
              let head = observation.currentHead else { throw DesktopCodexGoalAdoptionError.invalidReadback }
        let readback: Readback = try await runCodexGoalCommand(
            "--observe-unstarted-run",
            input: ["jobId": job.jobId, "executionRunId": runId, "predecessorLeaseId": leaseId, "goalId": job.goalId, "head": head],
            canonicalRepositoryPath: observation.root.path,
        )
        guard readback.companionObservationDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
            throw DesktopCodexGoalAdoptionError.invalidReadback
        }
        return DesktopUnstartedWriterRecoveryProof(
            jobId: job.jobId, executionRunId: runId, predecessorLeaseId: leaseId,
            companionObservationDigest: readback.companionObservationDigest,
        )
    }

    func observeDispatchedRun(
        _ readback: DesktopDispatchedRunReconciliationReadback,
        canonicalRepositoryPath: String,
    ) async throws -> DesktopDispatchedRunObservation {
        guard readback.isValid else { throw DesktopCodexGoalAdoptionError.invalidReadback }
        guard let paths = locator.companionLaunchPaths else { throw DesktopCodexGoalAdoptionError.runtimeUnavailable }
        let directories = try companionWorkspaceRoot.existingReconciliationDirectories()
        let observation: DesktopDispatchedRunObservation = try await DesktopCodexGoalAdoptionCommand.run(
            node: paths.node, entrypointPath: paths.entrypoint, mode: "--observe-dispatched-run",
            workingDirectory: directories.workspace,
            environment: Self.companionChildEnvironment(
                codexHomeDirectory: directories.codexHome,
                canonicalRepositoryPath: canonicalRepositoryPath,
                isolatedWorkspaceRoot: directories.workspace.path,
                runtimeDirectory: paths.runtime,
                candidateBytesRoot: directories.candidateBytes,
            ),
            input: JSONEncoder().encode(readback),
        )
        guard observation.matches(readback) else { throw DesktopCodexGoalAdoptionError.invalidReadback }
        return observation
    }

    private func runCodexGoalCommand<Input: Encodable, Result: Decodable & Sendable>(
        _ mode: String,
        input: Input,
        canonicalRepositoryPath: String? = nil,
    ) async throws -> Result {
        guard let paths = locator.companionLaunchPaths else { throw DesktopCodexGoalAdoptionError.runtimeUnavailable }
        let directories = try prepareCompanionDirectories()
        return try await DesktopCodexGoalAdoptionCommand.run(
            node: paths.node, entrypointPath: paths.entrypoint, mode: mode, workingDirectory: directories.workspace,
            environment: Self.companionChildEnvironment(
                codexHomeDirectory: directories.codexHomePath, canonicalRepositoryPath: canonicalRepositoryPath,
                isolatedWorkspaceRoot: directories.workspacePath, runtimeDirectory: paths.runtime,
            ),
            input: JSONEncoder().encode(input),
        )
    }

    private func prepareCompanionDirectories() throws -> (workspace: URL, workspacePath: String, codexHomePath: String) {
        let workspace = try companionWorkspaceRoot.prepare()
        let codexHome = try companionWorkspaceRoot.prepareCodexHome()
        guard let workspacePath = BundleRuntimeLocator.canonicalFilesystemPath(workspace.path),
              let codexHomePath = BundleRuntimeLocator.canonicalFilesystemPath(codexHome.path) else {
            throw ManagedCompanionWorkspaceRootError.insecurePath
        }
        return (workspace: workspace, workspacePath: workspacePath, codexHomePath: codexHomePath)
    }

    private static func companionControlPlaneHello(now: Date = Date()) -> [String: Any] {
        let formatter = ISO8601DateFormatter()
        let issuedAt = formatter.string(from: now)
        let expiresAt = formatter.string(from: now.addingTimeInterval(300))
        return [
            "contractVersion": 1,
            "messageType": "capability.hello",
            "nodeId": "planloop-desktop-control-plane",
            "role": "PLANLOOP_CONTROL_PLANE",
            "supportedVersions": [1, 2],
            "features": [
                "directive.execute",
                "event.sequence",
                "evidence.collection",
                "lease.fencing",
                "semantic.progress.read",
                "semantic.progress.attempt.report",
            ],
            "requiredFeatures": [],
            "issuedAt": issuedAt,
            "expiresAt": expiresAt,
        ]
    }

    private func beginReadinessChecks(port: Int) {
        healthTask?.cancel()
        healthTask = Task { [weak self] in
            guard let self else { return }
            for _ in 0..<30 {
                if Task.isCancelled { return }
                let liveness = await Self.probe(url: "http://127.0.0.1:\(port)/health")
                await MainActor.run {
                    self.snapshot.liveness = liveness
                    self.snapshot.message = liveness ? "本機 liveness 已通過，檢查 MCP protocol readiness…" : "等待本機 liveness…"
                }
                if liveness {
                    let protocolReady = await Self.probeMCP(url: "http://127.0.0.1:\(port)/mcp")
                    await MainActor.run {
                        self.snapshot.protocolReady = protocolReady
                        self.snapshot.state = protocolReady ? .running : .degraded
                        self.snapshot.message = protocolReady ? "readonly MCP runtime 已可用" : "runtime 存活，但 MCP protocol readiness 尚未通過"
                    }
                    if protocolReady { return }
                }
                try? await Task.sleep(for: .milliseconds(500))
            }
            await MainActor.run {
                self.snapshot.state = .failed
                self.snapshot.message = "runtime 啟動逾時"
            }
        }
    }

    private func beginManagedReadinessChecks(
        port: Int,
        onReady: @escaping @MainActor () -> Void,
    ) {
        healthTask?.cancel()
        healthTask = Task { [weak self] in
            guard let self else { return }
            for _ in 0..<30 {
                if Task.isCancelled { return }
                let liveness = await Self.probe(url: "http://127.0.0.1:\(port)/health")
                let statusReady: Bool
                if liveness {
                    statusReady = await Self.probeManagedStatus(url: "http://127.0.0.1:\(port)/status", port: port)
                } else {
                    statusReady = false
                }
                await MainActor.run {
                    self.snapshot.liveness = liveness
                    self.snapshot.protocolReady = statusReady
                    self.snapshot.state = statusReady ? .running : (liveness ? .degraded : .starting)
                    self.snapshot.message = statusReady
                        ? "controlled readonly MCP runtime 已通過 managed readiness"
                        : (liveness ? "本機 liveness 已通過，等待 controlled status…" : "等待本機 liveness…")
                    if statusReady { onReady() }
                }
                if statusReady { return }
                try? await Task.sleep(for: .milliseconds(500))
            }
            await MainActor.run {
                self.snapshot.state = .failed
                self.snapshot.message = "managed runtime readiness 逾時"
            }
        }
    }

    nonisolated private static func probe(url: String) async -> Bool {
        guard let endpoint = URL(string: url) else { return false }
        var request = URLRequest(url: endpoint)
        request.timeoutInterval = 2
        do {
            let (_, response) = try await URLSession.shared.data(for: request)
            return (response as? HTTPURLResponse)?.statusCode == 200
        } catch {
            return false
        }
    }

    nonisolated private static func probeMCP(url: String) async -> Bool {
        guard let endpoint = URL(string: url) else { return false }
        var request = URLRequest(url: endpoint)
        request.httpMethod = "POST"
        request.timeoutInterval = 3
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json, text/event-stream", forHTTPHeaderField: "Accept")
        request.httpBody = Data("{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{\"protocolVersion\":\"2025-06-18\",\"capabilities\":{},\"clientInfo\":{\"name\":\"planloop-desktop\",\"version\":\"0.1.0\"}}}".utf8)
        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            guard let http = response as? HTTPURLResponse, http.statusCode == 200 else { return false }
            return String(data: data, encoding: .utf8)?.contains("result") == true
        } catch {
            return false
        }
    }

    nonisolated private static func probeManagedStatus(url: String, port: Int) async -> Bool {
        guard isFormalManagedPort(port) else { return false }
        guard let endpoint = URL(string: url) else { return false }
        var request = URLRequest(url: endpoint)
        request.timeoutInterval = 2
        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            guard let http = response as? HTTPURLResponse, http.statusCode == 200 else { return false }
            let payload = try JSONDecoder().decode(ManagedRuntimeStatusResponse.self, from: data)
            return payload.status == "ok" &&
                payload.mode == "controlled_readonly" &&
                payload.transport.port == port &&
                payload.transport.host == "127.0.0.1" &&
                payload.transport.mcpPath == "/mcp" &&
                payload.activeProfile.rootCount == 1 &&
                payload.activeProfile.rootLabel != "MULTI_ROOT"
        } catch {
            return false
        }
    }

    private func fail(_ message: String) {
        snapshot.state = .failed
        snapshot.message = message
    }
}

struct ManagedRuntimeStatusResponse: Decodable {
    let status: String
    let mode: String
    let activeProfile: ActiveProfile
    let transport: Transport

    enum CodingKeys: String, CodingKey {
        case status
        case mode
        case activeProfile = "active_profile"
        case transport
    }

    struct ActiveProfile: Decodable {
        let rootLabel: String
        let rootCount: Int

        enum CodingKeys: String, CodingKey {
            case rootLabel = "root_label"
            case rootCount = "root_count"
        }
    }

    struct Transport: Decodable {
        let host: String
        let port: Int
        let mcpPath: String

        enum CodingKeys: String, CodingKey {
            case host, port
            case mcpPath = "mcp_path"
        }
    }
}
