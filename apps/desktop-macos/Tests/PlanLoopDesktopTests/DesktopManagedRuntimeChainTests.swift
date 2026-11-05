import CryptoKit
import Darwin
import Foundation
import Testing
@testable import PlanLoopDesktop

/// Product-path coverage with a controlled MCP readiness fixture. The
/// Companion entrypoint is built from the candidate source. No Codex process,
/// Cloud credential, tunnel, or production service is used by these tests.
@Suite(.serialized)
@MainActor
struct DesktopManagedRuntimeChainTests {
    @Test(.enabled(
        if: ProcessInfo.processInfo.environment["PLANLOOP_ISOLATED_8888_TEST"] == "1",
        "Requires a dedicated isolated macOS runner because managed startup guards can bind loopback 8888 if regressed."
    ))
    func missingManagedAuthorityDoesNotStartEitherChild() async throws {
        traceDesktopManagedRuntimeTest("missing-authority.fixture.begin")
        let fixture = try DesktopManagedRuntimeFixture.make(
            statusMode: "controlled_readonly",
            includeRealCompanion: false,
        )
        traceDesktopManagedRuntimeTest("missing-authority.fixture.ready")
        defer {
            traceDesktopManagedRuntimeTest("missing-authority.cleanup.begin")
            fixture.close()
            traceDesktopManagedRuntimeTest("missing-authority.cleanup.end")
        }

        #expect(fixture.runtime.runtimeBundle.bundleURL == fixture.bundle.bundleURL)
        #expect(PlanLoopRuntimeService().runtimeBundle.bundleURL == Bundle.main.bundleURL)
        #expect(fixture.store.mcpCompatibilityState.compatibilityStatus == .compatible)

        traceDesktopManagedRuntimeTest("missing-authority.callback.begin")
        fixture.lifecycle.onAuthorityChanged?(fixture.authority(includeManagedRuntime: false))
        traceDesktopManagedRuntimeTest("missing-authority.callback.returned")

        #expect(fixture.store.notice.contains("缺少 managed MCP binding"))
        let managedStarted = await waitUntil(ticks: 5) {
            FileManager.default.fileExists(atPath: fixture.managedStartMarker.path)
        }
        let companionStarted = await waitUntil(ticks: 5) {
            FileManager.default.fileExists(atPath: fixture.companionStartMarker.path)
        }
        traceDesktopManagedRuntimeTest("missing-authority.marker-checks.completed")
        #expect(!managedStarted)
        #expect(!companionStarted)
        #expect(!fixture.runtime.isCompanionRunning)
        #expect(fixture.runtime.snapshot.state != .starting)
        #expect(fixture.runtime.snapshot.state != .running)
        #expect(fixture.store.acceptedExecutionAdmission == nil)
        #expect(!fixture.store.isExecutingTrustedDirective)
        #expect(!fixture.store.canExecuteTrustedDirective)
        traceDesktopManagedRuntimeTest("missing-authority.execute-guard.begin")
        await fixture.store.executeTrustedDirectiveForActiveCompanion()
        traceDesktopManagedRuntimeTest("missing-authority.execute-guard.returned")
        #expect(fixture.store.trustedExecutionIntentStatus.contains("未送出 Execute"))
    }

    @Test(.enabled(
        if: ProcessInfo.processInfo.environment["PLANLOOP_ISOLATED_8888_TEST"] == "1",
        "Requires a dedicated isolated macOS runner because managed startup guards can bind loopback 8888 if regressed."
    ))
    func mismatchedCompatibilityBytesFailClosedBeforeManagedStartup() async throws {
        traceDesktopManagedRuntimeTest("mismatched-compatibility.test.begin")
        let fixture = try DesktopManagedRuntimeFixture.make(
            statusMode: "controlled_readonly",
            includeRealCompanion: false,
        )
        traceDesktopManagedRuntimeTest("mismatched-compatibility.fixture.ready")
        defer { fixture.close() }

        try #require(fixture.store.mcpCompatibilityState.compatibilityStatus == .compatible)
        let resourceURL = try #require(fixture.bundle.resourceURL)
        let packageLock = resourceURL.appendingPathComponent("Runtime/planloop-mcp/package-lock.json")
        try Data("{\"tampered\":true}\n".utf8).write(to: packageLock)
        fixture.store.refreshMCPCompatibility()
        #expect(fixture.store.mcpCompatibilityState.compatibilityStatus == .unknown)
        #expect(fixture.store.notice.contains("MCP bundled runtime provenance 與 compatibility artifact 不一致"))
        traceDesktopManagedRuntimeTest("mismatched-compatibility.callback.begin")
        fixture.lifecycle.onAuthorityChanged?(fixture.authority(includeManagedRuntime: true))
        traceDesktopManagedRuntimeTest("mismatched-compatibility.callback.returned")

        #expect(fixture.store.mcpCompatibilityState.compatibilityStatus == .unknown)
        #expect(fixture.store.notice.contains("MCP runtime compatibility 未通過"))
        let managedStarted = await waitUntil(ticks: 5) {
            FileManager.default.fileExists(atPath: fixture.managedStartMarker.path)
        }
        let companionStarted = await waitUntil(ticks: 5) {
            FileManager.default.fileExists(atPath: fixture.companionStartMarker.path)
        }
        #expect(!managedStarted)
        #expect(!companionStarted)
        #expect(!fixture.runtime.isCompanionRunning)
        #expect(fixture.runtime.snapshot.state != .starting)
        #expect(fixture.runtime.snapshot.state != .running)
        #expect(fixture.store.acceptedExecutionAdmission == nil)
    }

    @Test(.enabled(
        if: ProcessInfo.processInfo.environment["PLANLOOP_ISOLATED_8888_TEST"] == "1",
        "Requires a dedicated isolated macOS runner because managed startup guards can bind loopback 8888 if regressed."
    ))
    func ambiguousBootstrapRootFailsClosedBeforeManagedStartup() async throws {
        traceDesktopManagedRuntimeTest("ambiguous-root.test.begin")
        let fixture = try DesktopManagedRuntimeFixture.make(
            statusMode: "controlled_readonly",
            includeRealCompanion: false,
        )
        traceDesktopManagedRuntimeTest("ambiguous-root.fixture.ready")
        defer { fixture.close() }

        try #require(fixture.store.mcpCompatibilityState.compatibilityStatus == .compatible)
        var configuration = fixture.store.configuration
        configuration.roots.append(fixture.repositoryBinding.root)
        fixture.store.configuration = configuration
        traceDesktopManagedRuntimeTest("ambiguous-root.callback.begin")
        fixture.lifecycle.onAuthorityChanged?(fixture.authority(includeManagedRuntime: true))
        traceDesktopManagedRuntimeTest("ambiguous-root.callback.returned")

        #expect(fixture.runtime.snapshot.state == .failed)
        #expect(fixture.runtime.snapshot.message.contains("managed MCP 必須綁定唯一且存在的 planloop bootstrap repo"))
        let managedStarted = await waitUntil(ticks: 5) {
            FileManager.default.fileExists(atPath: fixture.managedStartMarker.path)
        }
        let companionStarted = await waitUntil(ticks: 5) {
            FileManager.default.fileExists(atPath: fixture.companionStartMarker.path)
        }
        #expect(!managedStarted)
        #expect(!companionStarted)
        #expect(!fixture.runtime.isCompanionRunning)
        #expect(fixture.store.acceptedExecutionAdmission == nil)
    }

    @Test(.enabled(
        if: ProcessInfo.processInfo.environment["PLANLOOP_ISOLATED_8888_TEST"] == "1",
        "Requires a dedicated isolated macOS runner because managed startup guards can bind loopback 8888 if regressed."
    ))
    func identityCallbackReadinessStartsRealCompanionAndUpdatesStore() async throws {
        traceDesktopManagedRuntimeTest("ready-chain.test.begin")
        let fixture = try DesktopManagedRuntimeFixture.make(
            statusMode: "controlled_readonly",
            includeRealCompanion: true,
        )
        traceDesktopManagedRuntimeTest("ready-chain.fixture.ready")
        defer { fixture.close() }

        #expect(fixture.store.mcpCompatibilityState.compatibilityStatus == .compatible)
        traceDesktopManagedRuntimeTest("ready-chain.callback.begin")
        fixture.lifecycle.onAuthorityChanged?(fixture.authority(includeManagedRuntime: true))
        traceDesktopManagedRuntimeTest("ready-chain.callback.returned")

        traceDesktopManagedRuntimeTest("ready-chain.wait-for-hello.begin")
        let receivedHello = await waitUntil(ticks: 150) {
            fixture.store.notice == "Companion bridge 已啟動，等待 Cloud execution authority。"
        }
        traceDesktopManagedRuntimeTest("ready-chain.wait-for-hello.completed result=\(receivedHello)")

        #expect(receivedHello)
        #expect(fixture.runtime.snapshot.state == .running)
        #expect(fixture.runtime.snapshot.protocolReady)
        #expect(fixture.runtime.isCompanionRunning)
        #expect(FileManager.default.fileExists(atPath: fixture.managedStartMarker.path))
        #expect(FileManager.default.fileExists(atPath: fixture.companionStartMarker.path))
        #expect(fixture.store.activeCompanionOwnerBinding == nil)
        #expect(fixture.store.acceptedExecutionAdmission == nil)
        #expect(!fixture.store.isExecutingTrustedDirective)
        #expect(!fixture.store.canExecuteTrustedDirective)
        await fixture.store.executeTrustedDirectiveForActiveCompanion()
        #expect(fixture.store.trustedExecutionIntentStatus.contains("未送出 Execute"))
    }

    @Test(.enabled(
        if: ProcessInfo.processInfo.environment["PLANLOOP_ISOLATED_8888_TEST"] == "1",
        "Requires a dedicated isolated macOS runner because managed startup guards can bind loopback 8888 if regressed."
    ))
    func incorrectManagedStatusNeverStartsCompanion() async throws {
        traceDesktopManagedRuntimeTest("incorrect-status.test.begin")
        let fixture = try DesktopManagedRuntimeFixture.make(
            statusMode: "readonly",
            includeRealCompanion: true,
        )
        traceDesktopManagedRuntimeTest("incorrect-status.fixture.ready")
        defer { fixture.close() }

        #expect(fixture.store.mcpCompatibilityState.compatibilityStatus == .compatible)
        traceDesktopManagedRuntimeTest("incorrect-status.callback.begin")
        fixture.lifecycle.onAuthorityChanged?(fixture.authority(includeManagedRuntime: true))
        traceDesktopManagedRuntimeTest("incorrect-status.callback.returned")

        traceDesktopManagedRuntimeTest("incorrect-status.wait-for-liveness.begin")
        let sawLiveness = await waitUntil(ticks: 150) { fixture.runtime.snapshot.liveness }
        traceDesktopManagedRuntimeTest("incorrect-status.wait-for-liveness.completed result=\(sawLiveness)")
        traceDesktopManagedRuntimeTest("incorrect-status.wait-for-failed.begin")
        let readinessFailed = await waitUntil(ticks: 240) { fixture.runtime.snapshot.state == .failed }
        traceDesktopManagedRuntimeTest("incorrect-status.wait-for-failed.completed result=\(readinessFailed)")

        #expect(sawLiveness)
        #expect(readinessFailed)
        #expect(!fixture.runtime.snapshot.protocolReady)
        #expect(FileManager.default.fileExists(atPath: fixture.managedStartMarker.path))
        #expect(!FileManager.default.fileExists(atPath: fixture.companionStartMarker.path))
        #expect(!fixture.runtime.isCompanionRunning)
        #expect(fixture.store.acceptedExecutionAdmission == nil)
        #expect(!fixture.store.isExecutingTrustedDirective)
    }

    private func waitUntil(ticks: Int, condition: @MainActor () -> Bool) async -> Bool {
        for _ in 0..<ticks {
            if condition() { return true }
            try? await Task.sleep(for: .milliseconds(100))
        }
        return condition()
    }
}

@MainActor
private struct DesktopManagedRuntimeFixture {
    let root: URL
    let bundle: Bundle
    let runtime: PlanLoopRuntimeService
    let lifecycle: DesktopIdentityLifecycleService
    let store: DesktopStore
    let managedRuntime: ManagedMCPRuntimeConfiguration
    let repositoryBinding: ManagedMCPRepositoryBinding
    let managedStartMarker: URL
    let companionStartMarker: URL

    private static let organizationID = "00000000-0000-4000-8000-000000000001"
    private static let workspaceID = "00000000-0000-4000-8000-000000000002"
    private static let membershipID = "00000000-0000-4000-8000-000000000003"
    private static let deviceID = "00000000-0000-4000-8000-000000000004"
    private static let sessionID = "00000000-0000-4000-8000-000000000006"

    static func make(
        statusMode: String,
        includeRealCompanion: Bool,
    ) throws -> Self {
        let fileManager = FileManager.default
        guard let parentPath = ProcessInfo.processInfo.environment["PLANLOOP_TEST_FIXTURE_PARENT"],
              parentPath.hasPrefix("/private/tmp/pl-dpc-case-"),
              !parentPath.dropFirst("/private/tmp/".count).contains("/") else {
            throw FixtureError.invalidFixtureParent
        }
        let parentURL = URL(fileURLWithPath: parentPath, isDirectory: true)
        let parentValues = try parentURL.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
        let parentAttributes = try fileManager.attributesOfItem(atPath: parentPath)
        guard parentValues.isDirectory == true,
              parentValues.isSymbolicLink != true,
              let owner = parentAttributes[.ownerAccountID] as? NSNumber,
              owner.uint32Value == getuid(),
              let permissions = parentAttributes[.posixPermissions] as? NSNumber,
              permissions.uint16Value & 0o077 == 0 else {
            throw FixtureError.invalidFixtureParent
        }
        let root = parentURL
            .appendingPathComponent("pl-dpc-\(UUID().uuidString.prefix(8))", isDirectory: true)
        try fileManager.createDirectory(at: root, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        traceDesktopManagedRuntimeTest("fixture.root-created")
        do {
            let repository = root.appendingPathComponent("repo", isDirectory: true)
            traceDesktopManagedRuntimeTest("fixture.git-init.begin")
            try makeGitRepository(at: repository, home: root)
            traceDesktopManagedRuntimeTest("fixture.git-init.completed")
            traceDesktopManagedRuntimeTest("fixture.repository-identity.begin")
            let repoRoot = try DesktopStore.materializeRepositoryRoot(alias: "planloop", path: repository.path)
            traceDesktopManagedRuntimeTest("fixture.repository-identity.completed")
            let configuration = DesktopConfiguration(
                roots: [repoRoot],
                tunnelHostname: "mcp.example.com",
                cloudBaseURL: "https://cloud.example.com",
                organizationSlug: "fixture",
                organizationId: organizationID,
                workspaceId: workspaceID,
                membershipId: membershipID,
                projectRef: "fixture",
            )
            let repositoryBinding = ManagedMCPRepositoryBinding(
                root: repoRoot,
                repositoryId: "fixture-repository",
                deviceRepositoryLocationId: "00000000-0000-4000-8000-000000000005",
                deviceRepositoryObservedAt: "2026-08-09T00:00:00.000Z",
                canonicalRepoPathHash: sha256(Data(repoRoot.path.utf8)),
                locationRevision: 1,
                registryRevision: 1,
            )
            let controlStore = ManagedMCPRuntimeConfigurationStore(
                runtimeDirectory: root.appendingPathComponent("control", isDirectory: true)
            )
            traceDesktopManagedRuntimeTest("fixture.managed-binding.materialize.begin")
            let managedRuntime = try controlStore.materialize(
                configuration: configuration,
                deviceId: deviceID,
                workspaceId: workspaceID,
                repositoryId: repositoryBinding.repositoryId,
                activeGoalRef: nil,
                authorityRevision: 1,
                repositoryBindings: [repositoryBinding],
                provider: fixtureProvider(),
            )
            traceDesktopManagedRuntimeTest("fixture.managed-binding.materialize.completed")
            let managedStartMarker = root.appendingPathComponent("managed-start.json")
            let companionStartMarker = root.appendingPathComponent("companion-started")
            let bundle = try makeRuntimeBundle(
                root: root,
                repoPath: repoRoot.path,
                statusMode: statusMode,
                includeRealCompanion: includeRealCompanion,
                managedStartMarker: managedStartMarker,
                companionStartMarker: companionStartMarker,
            )
            traceDesktopManagedRuntimeTest("fixture.bundle.created")
            let workspaceRoot = ManagedCompanionWorkspaceRoot(applicationSupportDirectory: root)
            let runtime = PlanLoopRuntimeService(bundle: bundle, companionWorkspaceRoot: workspaceRoot)
            let lifecycle = DesktopIdentityLifecycleService(lifecycleTraceFileChannel: nil)
            let compatibility = MCPCompatibilityService(
                store: MCPCompatibilityStore(fileURL: root.appendingPathComponent("compatibility.json"))
            )
            let ingress = ChatGPTReadbackIngress(
                evidenceStore: ChatGPTReadbackEvidenceStore(fileURL: root.appendingPathComponent("trace.jsonl"))
            )
            let tunnel = CloudflareTunnelService(
                bundle: bundle,
                tokenFileStore: EphemeralTokenFileStore(applicationSupportDirectory: root)
            )
            let store = DesktopStore(
                runtimeService: runtime,
                tunnelService: tunnel,
                authorityBrokerService: AuthorityBrokerService(socketPath: root.appendingPathComponent("broker.sock")),
                identityLifecycleService: lifecycle,
                googleAccountAuthorizationService: GoogleAccountAuthorizationService(
                    bindingStore: GoogleAccountBindingFileStore(fileURL: root.appendingPathComponent("google-account-binding.json"))
                ),
                mcpCompatibilityService: compatibility,
                chatGPTReadbackIngress: ingress,
                configurationURL: root.appendingPathComponent("configuration.json"),
                onboardingReceiptStore: ChatGPTOnboardingReceiptStore(fileURL: root.appendingPathComponent("receipt.json")),
                ownerCapabilitySocketPath: root.appendingPathComponent("owner.sock"),
                managedCompanionWorkspaceRoot: workspaceRoot,
            )
            traceDesktopManagedRuntimeTest("fixture.desktop-store.created")
            store.configuration = configuration
            traceDesktopManagedRuntimeTest("fixture.desktop-store.configured")
            return Self(
                root: root,
                bundle: bundle,
                runtime: runtime,
                lifecycle: lifecycle,
                store: store,
                managedRuntime: managedRuntime,
                repositoryBinding: repositoryBinding,
                managedStartMarker: managedStartMarker,
                companionStartMarker: companionStartMarker,
            )
        } catch {
            try? fileManager.removeItem(at: root)
            throw error
        }
    }

    func authority(includeManagedRuntime: Bool) -> DesktopIdentityAuthority {
        DesktopIdentityAuthority(
            deviceId: Self.deviceID,
            sessionId: Self.sessionID,
            organizationId: Self.organizationID,
            workspaceId: Self.workspaceID,
            membershipId: Self.membershipID,
            deviceStatus: "ACTIVE",
            sessionStatus: "ACTIVE",
            repositoryId: repositoryBinding.repositoryId,
            activeGoalRef: nil,
            authorityRevision: 1,
            endpointIdentity: includeManagedRuntime ? managedRuntime.endpointIdentity : nil,
            managedRuntime: includeManagedRuntime ? managedRuntime : nil,
            repositoryBindings: [repositoryBinding],
        )
    }

    func close() {
        traceDesktopManagedRuntimeTest("fixture.stop-everything.begin")
        store.stopEverything()
        traceDesktopManagedRuntimeTest("fixture.stop-everything.completed")
        try? FileManager.default.removeItem(at: root)
        traceDesktopManagedRuntimeTest("fixture.root-removed")
    }

    private static func makeRuntimeBundle(
        root: URL,
        repoPath: String,
        statusMode: String,
        includeRealCompanion: Bool,
        managedStartMarker: URL,
        companionStartMarker: URL,
    ) throws -> Bundle {
        let fileManager = FileManager.default
        let bundleURL = root.appendingPathComponent("Fixture.bundle", isDirectory: true)
        let contents = bundleURL.appendingPathComponent("Contents", isDirectory: true)
        let resources = contents.appendingPathComponent("Resources/Runtime", isDirectory: true)
        let mcp = resources.appendingPathComponent("planloop-mcp", isDirectory: true)
        try fileManager.createDirectory(at: mcp.appendingPathComponent("dist", isDirectory: true), withIntermediateDirectories: true)
        let info: [String: Any] = [
            "CFBundleIdentifier": "com.planloop.desktop.test-fixture",
            "CFBundleName": "PlanLoop Test Fixture",
            "CFBundlePackageType": "BNDL",
            "CFBundleVersion": "1",
            "CFBundleShortVersionString": "0.1.0",
        ]
        try PropertyListSerialization.data(fromPropertyList: info, format: .xml, options: 0)
            .write(to: contents.appendingPathComponent("Info.plist"))

        let nodePath: String
        if includeRealCompanion {
            guard let configured = ProcessInfo.processInfo.environment["PLANLOOP_TEST_NODE_BINARY"],
                  let expectedNodeHash = ProcessInfo.processInfo.environment["PLANLOOP_TEST_NODE_SHA256"],
                  configured.hasPrefix("/"),
                  expectedNodeHash.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
                  fileManager.isExecutableFile(atPath: configured),
                  sha256(try Data(contentsOf: URL(fileURLWithPath: configured).resolvingSymlinksInPath(), options: .mappedIfSafe)) == expectedNodeHash else {
                throw FixtureError.missingNodeBinary
            }
            nodePath = URL(fileURLWithPath: configured).resolvingSymlinksInPath().path
        } else {
            nodePath = "/usr/bin/true"
        }
        let wrapper = """
        #!/bin/sh
        case "$1" in
          dist/index.js|*/dist/index.js) : > \(shellQuote(managedStartMarker.path));;
          */companionProcess.js) : > \(shellQuote(companionStartMarker.path));;
        esac
        exec \(shellQuote(nodePath)) "$@"
        """
        try writeExecutable(Data(wrapper.utf8), to: resources.appendingPathComponent("node"))
        let unusedExecutable = Data("#!/bin/sh\nexit 1\n".utf8)
        try writeExecutable(unusedExecutable, to: resources.appendingPathComponent("rg"))
        try writeExecutable(unusedExecutable, to: resources.appendingPathComponent("cloudflared"))

        let mcpIndex = try managedMCPFixtureScript(
            repoPath: repoPath,
            statusMode: statusMode,
            managedStartMarker: managedStartMarker
        )
        let packageObject: [String: Any] = [
            "name": "readonly-filesystem-mcp",
            "version": "0.1.0",
            "type": "module",
        ]
        let packageData = try JSONSerialization.data(
            withJSONObject: packageObject,
            options: [.sortedKeys, .withoutEscapingSlashes]
        )
        let packageLockData = Data("{\"fixture\":true}\n".utf8)
        try packageData.write(to: mcp.appendingPathComponent("package.json"))
        try packageLockData.write(to: mcp.appendingPathComponent("package-lock.json"))
        try mcpIndex.write(to: mcp.appendingPathComponent("dist/index.js"))

        let head = String(repeating: "1", count: 40)
        let commit = String(repeating: "2", count: 40)
        let tree = String(repeating: "3", count: 40)
        let surface = try compatibilityArtifact(
            packageData: packageData,
            packageLockData: packageLockData,
            artifactData: mcpIndex,
            head: head,
            commit: commit,
            tree: tree
        )
        try surface.write(to: resources.appendingPathComponent("mcp-tool-surface.json"))
        let manifest: [String: Any] = [
            "manifest_version": 1,
            "desktop": ["source_commit": head, "source_tree": tree],
            "codex_runtime": ["status": "NOT_INCLUDED"],
            "planloop_mcp": [
                "source_head_context": head,
                "source_commit": commit,
                "source_tree": tree,
            ],
        ]
        try JSONSerialization.data(withJSONObject: manifest, options: [.sortedKeys, .withoutEscapingSlashes])
            .write(to: resources.appendingPathComponent("runtime-manifest.json"))
        let companion = resources.appendingPathComponent("codex-companion", isDirectory: true)
        try fileManager.createDirectory(at: companion.appendingPathComponent("dist/src", isDirectory: true), withIntermediateDirectories: true)
        if includeRealCompanion {
            try copyBuiltCompanion(into: companion)
        } else {
            try Data("process.exit(1);\n".utf8).write(to: companion.appendingPathComponent("dist/src/companionProcess.js"))
        }
        return try #require(Bundle(url: bundleURL))
    }

    private static func copyBuiltCompanion(into destination: URL) throws {
        let fileManager = FileManager.default
        guard let configuredRoot = ProcessInfo.processInfo.environment["PLANLOOP_TEST_SOURCE_ROOT"],
              configuredRoot.hasPrefix("/") else {
            throw FixtureError.sourceRootMissingOrMismatched
        }
        let repositoryRoot = URL(fileURLWithPath: configuredRoot).standardizedFileURL.resolvingSymlinksInPath()
        let testSource = repositoryRoot.appendingPathComponent("apps/desktop-macos/Tests/PlanLoopDesktopTests/DesktopManagedRuntimeChainTests.swift")
        guard fileManager.contentsEqual(atPath: #filePath, andPath: testSource.path) else {
            throw FixtureError.sourceRootMissingOrMismatched
        }
        let companion = repositoryRoot.appendingPathComponent("runtimes/codex-companion", isDirectory: true)
        let shared = repositoryRoot.appendingPathComponent("packages/shared-contracts", isDirectory: true)
        let entrypoint = companion.appendingPathComponent("dist/src/companionProcess.js")
        guard let expected = ProcessInfo.processInfo.environment["PLANLOOP_TEST_COMPANION_SHA256"],
              let expectedCompanionTree = ProcessInfo.processInfo.environment["PLANLOOP_TEST_COMPANION_DIST_SHA256"],
              let expectedSharedTree = ProcessInfo.processInfo.environment["PLANLOOP_TEST_SHARED_DIST_SHA256"],
              let expectedCompanionPackage = ProcessInfo.processInfo.environment["PLANLOOP_TEST_COMPANION_PACKAGE_SHA256"],
              let expectedSharedPackage = ProcessInfo.processInfo.environment["PLANLOOP_TEST_SHARED_PACKAGE_SHA256"],
              expected.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              expectedCompanionTree.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              expectedSharedTree.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              expectedCompanionPackage.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              expectedSharedPackage.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              fileManager.fileExists(atPath: entrypoint.path),
              sha256(try Data(contentsOf: entrypoint)) == expected,
              sha256(try Data(contentsOf: companion.appendingPathComponent("package.json"))) == expectedCompanionPackage,
              sha256(try Data(contentsOf: shared.appendingPathComponent("package.json"))) == expectedSharedPackage,
              try treeDigest(companion.appendingPathComponent("dist/src", isDirectory: true)) == expectedCompanionTree,
              try treeDigest(shared.appendingPathComponent("dist", isDirectory: true)) == expectedSharedTree else {
            throw FixtureError.companionArtifactMissingOrMismatched
        }
        let targetSource = destination.appendingPathComponent("dist/src", isDirectory: true)
        try fileManager.removeItem(at: targetSource)
        try fileManager.copyItem(at: companion.appendingPathComponent("dist/src", isDirectory: true), to: targetSource)
        try fileManager.copyItem(at: companion.appendingPathComponent("package.json"), to: destination.appendingPathComponent("package.json"))
        let sharedTarget = destination.appendingPathComponent("node_modules/@planloop/shared-contracts", isDirectory: true)
        try fileManager.createDirectory(at: sharedTarget, withIntermediateDirectories: true)
        try fileManager.copyItem(at: shared.appendingPathComponent("package.json"), to: sharedTarget.appendingPathComponent("package.json"))
        try fileManager.copyItem(at: shared.appendingPathComponent("dist", isDirectory: true), to: sharedTarget.appendingPathComponent("dist", isDirectory: true))
    }

    private static func compatibilityArtifact(
        packageData: Data,
        packageLockData: Data,
        artifactData: Data,
        head: String,
        commit: String,
        tree: String,
    ) throws -> Data {
        let tools = MCPCompatibilityArtifact.frozenToolNames.map {
            ["name": $0, "inputSchema": ["type": "object"]] as [String: Any]
        }
        let toolsData = try JSONSerialization.data(withJSONObject: ["tools": tools], options: [.sortedKeys, .withoutEscapingSlashes])
        let surface = try MCPToolSurfaceFingerprint.make(from: toolsData)
        let perTool = try surface.toolNames.map { name in
            ["name": name, "digest": try #require(surface.perToolDigest[name])]
        }
        var sourceBytes = packageData
        sourceBytes.append(Data([0x0a]))
        sourceBytes.append(packageLockData)
        sourceBytes.append(Data([0x0a]))
        sourceBytes.append(artifactData)
        let sourceIdentity = sha256(sourceBytes)
        let artifactHash = sha256(artifactData)
        let runtimeIdentity = "readonly-filesystem-mcp@0.1.0:\(artifactHash)"
        let releaseInput = "0.1.0|\(runtimeIdentity)|\(sourceIdentity)|\(MCPCompatibilityArtifact.canonicalizationVersion)|\(surface.digest)"
        let payload: [String: Any] = [
            "schema_version": 1,
            "algorithm": "PLANLOOP_MCP_TOOL_SURFACE_V1",
            "canonicalization": MCPCompatibilityArtifact.canonicalizationVersion,
            "app_version": "0.1.0",
            "server_name": "readonly-filesystem-mcp",
            "server_version": "0.1.0",
            "minimum_supported_runtime": "0.1.0",
            "maximum_tested_runtime": "0.1.0",
            "source_identity": sourceIdentity,
            "source_head_context": head,
            "source_commit": commit,
            "source_tree": tree,
            "built_artifact_sha256": artifactHash,
            "package_lock_sha256": sha256(packageLockData),
            "runtime_identity": runtimeIdentity,
            "release_key": sha256(Data(releaseInput.utf8)),
            "protocol_parity": ["legacy_modern_exact": true],
            "tool_count": surface.toolCount,
            "tool_names": surface.toolNames,
            "per_tool_digests": perTool,
            "tool_surface_digest": surface.digest,
            "tools": tools,
        ]
        return try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys, .withoutEscapingSlashes])
    }

    private static func managedMCPFixtureScript(
        repoPath: String,
        statusMode: String,
        managedStartMarker: URL,
    ) throws -> Data {
        let rootLiteral = try jsonLiteral("planloop=\(repoPath)")
        let markerLiteral = try jsonLiteral(managedStartMarker.path)
        let modeLiteral = try jsonLiteral(statusMode)
        let script = """
        import http from "node:http";
        import fs from "node:fs";
        const args = process.argv.slice(2);
        const pair = (key, value) => {
          const index = args.indexOf(key);
          return index >= 0 && args[index + 1] === value;
        };
        const hasValue = key => {
          const index = args.indexOf(key);
          return index >= 0 && Boolean(args[index + 1]);
        };
        if (!args.includes("--controlled") ||
            !pair("--port", "8888") ||
            !pair("--host", "127.0.0.1") ||
            !pair("--root-map", \(rootLiteral)) ||
            !hasValue("--endpoint-identity") ||
            !hasValue("--control-plane-url") ||
            !hasValue("--device-repo-mappings-file") ||
            !hasValue("--local-root-approvals-file")) {
          process.stderr.write("managed fixture rejected arguments");
          process.exit(2);
        }
        fs.writeFileSync(\(markerLiteral), JSON.stringify(args));
        const server = http.createServer((request, response) => {
          response.setHeader("content-type", "application/json");
          if (request.url === "/health") {
            response.writeHead(200);
            response.end(JSON.stringify({ status: "ok" }));
          } else if (request.url === "/status") {
            response.writeHead(200);
            response.end(JSON.stringify({
              status: "ok",
              mode: \(modeLiteral),
              active_profile: { root_label: "PLANLOOP", root_count: 1 },
              transport: { host: "127.0.0.1", port: 8888, mcp_path: "/mcp" }
            }));
          } else {
            response.writeHead(404);
            response.end("{}");
          }
        });
        server.listen(8888, "127.0.0.1");
        """
        return Data(script.utf8)
    }

    private static func makeGitRepository(at repository: URL, home: URL) throws {
        let fileManager = FileManager.default
        try fileManager.createDirectory(at: repository, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        try runGit(["init", "-b", "main", repository.path], home: home)
        try Data("fixture\n".utf8).write(to: repository.appendingPathComponent("README.md"))
        try runGit(["-C", repository.path, "config", "user.name", "PlanLoop Fixture"], home: home)
        try runGit(["-C", repository.path, "config", "user.email", "fixture@example.invalid"], home: home)
        try runGit(["-C", repository.path, "add", "README.md"], home: home)
        try runGit(["-C", repository.path, "-c", "commit.gpgsign=false", "commit", "-m", "fixture"], home: home)
        try runGit(["-C", repository.path, "remote", "add", "origin", "https://example.com/planloop-fixture.git"], home: home)
        try runGit(["-C", repository.path, "update-ref", "refs/remotes/origin/main", "HEAD"], home: home)
        try runGit(["-C", repository.path, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"], home: home)
    }

    private static func runGit(_ arguments: [String], home: URL) throws {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/git")
        process.arguments = arguments
        process.environment = [
            "PATH": "/usr/bin:/bin",
            "HOME": home.path,
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_CONFIG_GLOBAL": "/dev/null",
            "GIT_TERMINAL_PROMPT": "0",
        ]
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        let operation = arguments.first == "-C" && arguments.count > 2 ? arguments[2] : (arguments.first ?? "unknown")
        traceDesktopManagedRuntimeTest("fixture.git-command.begin operation=\(operation)")
        try process.run()
        waitForExit(process, seconds: 10)
        if process.isRunning {
            traceDesktopManagedRuntimeTest("fixture.git-command.timeout operation=\(operation)")
            process.terminate()
            waitForExit(process, seconds: 3)
            if process.isRunning {
                kill(process.processIdentifier, SIGKILL)
                waitForExit(process, seconds: 3)
            }
            guard !process.isRunning else { throw FixtureError.gitCleanupUnconfirmed }
            throw FixtureError.gitTimedOut
        }
        guard process.terminationStatus == 0 else { throw FixtureError.gitFailed }
        traceDesktopManagedRuntimeTest("fixture.git-command.completed operation=\(operation)")
    }

    private static func waitForExit(_ process: Process, seconds: TimeInterval) {
        let deadline = ProcessInfo.processInfo.systemUptime + seconds
        while process.isRunning && ProcessInfo.processInfo.systemUptime < deadline {
            _ = RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.05))
        }
    }

    private static func fixtureProvider() -> OAuthProviderMetadata {
        OAuthProviderMetadata(
            providerBindingId: "fixture-provider",
            authorizationIssuer: "https://accounts.example.com",
            canonicalAudience: "planloop-cloud",
            authorizationEndpoint: URL(string: "https://accounts.example.com/authorize")!,
            tokenEndpoint: URL(string: "https://accounts.example.com/token")!,
            clientId: "fixture-client",
            scopes: ["openid", "profile"],
            pkceMethod: "S256",
            redirectUri: "planloop://oauth/callback",
        )
    }

    private static func writeExecutable(_ data: Data, to url: URL) throws {
        try data.write(to: url)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: url.path)
    }

    private static func jsonLiteral(_ value: String) throws -> String {
        let encoded = try JSONEncoder().encode(value)
        return try #require(String(data: encoded, encoding: .utf8))
    }

    private static func shellQuote(_ value: String) -> String {
        "'" + value.replacingOccurrences(of: "'", with: "'\\''") + "'"
    }

    private static func sha256(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    private static func treeDigest(_ directory: URL) throws -> String {
        let keys: [URLResourceKey] = [.isRegularFileKey, .isDirectoryKey, .isSymbolicLinkKey]
        guard let enumerator = FileManager.default.enumerator(at: directory, includingPropertiesForKeys: keys) else {
            throw FixtureError.companionArtifactMissingOrMismatched
        }
        var rows: [(String, String)] = []
        for case let url as URL in enumerator {
            let values = try url.resourceValues(forKeys: Set(keys))
            guard values.isSymbolicLink != true else { throw FixtureError.companionArtifactMissingOrMismatched }
            if values.isDirectory == true { continue }
            guard values.isRegularFile == true,
                  url.path.hasPrefix(directory.path + "/") else {
                throw FixtureError.companionArtifactMissingOrMismatched
            }
            let relativePath = String(url.path.dropFirst(directory.path.count + 1))
            rows.append((relativePath, sha256(try Data(contentsOf: url, options: .mappedIfSafe))))
        }
        guard !rows.isEmpty else { throw FixtureError.companionArtifactMissingOrMismatched }
        let listing = rows.sorted { $0.0 < $1.0 }.map { "\($0.1)  \($0.0)\n" }.joined()
        return sha256(Data(listing.utf8))
    }

    private enum FixtureError: Error {
        case invalidFixtureParent
        case missingNodeBinary
        case companionArtifactMissingOrMismatched
        case sourceRootMissingOrMismatched
        case gitFailed
        case gitTimedOut
        case gitCleanupUnconfirmed
    }
}

private func traceDesktopManagedRuntimeTest(_ stage: String) {
    FileHandle.standardError.write(Data("[DesktopManagedRuntimeChainTests] \(stage)\n".utf8))
}
