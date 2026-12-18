import Foundation
import CryptoKit
import Testing
@testable import PlanLoopDesktop

@Suite
struct RuntimeCommandBuilderTests {
    @Test
    func buildsReadOnlyMultiRootArguments() {
        let builder = RuntimeCommandBuilder(port: 8787, host: "127.0.0.1", allowedHost: "mcp.example.com")
        let roots = [
            RepoRoot(alias: "planloop", path: "/Users/test/PlanLoop"),
            RepoRoot(alias: "workspace", path: "/Users/test/Workspace"),
        ]

        #expect(
            builder.arguments(for: roots) == [
                "dist/index.js",
                "--port", "8787",
                "--host", "127.0.0.1",
                "--allowed-host", "mcp.example.com",
                "--root-map", "planloop=/Users/test/PlanLoop",
                "--root-map", "workspace=/Users/test/Workspace",
            ]
        )
    }

    @Test
    func buildsControlledHumanBearerArgumentsForBoundTransportHost() throws {
        let publicHost = "pl-device.mcp.example.com"
        let runtime = ManagedMCPRuntimeConfiguration(
            endpointIdentity: "endpoint_identity_123456",
            endpointIdentityURL: URL(fileURLWithPath: "/tmp/endpoint-identity"),
            mappingsURL: URL(fileURLWithPath: "/tmp/device-repo-mappings.json"),
            approvalsURL: URL(fileURLWithPath: "/tmp/local-root-approvals.json"),
            descriptorURL: URL(fileURLWithPath: "/tmp/managed-mcp-runtime.json"),
            rootAlias: "planloop",
            rootPath: "/Users/test/PlanLoop",
            port: DesktopConfiguration.managedMCPPort,
            controlPlaneURL: URL(string: "https://planloop.foodiebro.tech")!,
            pluginAuthMode: "human_bearer",
            pluginPublicOrigin: "https://\(publicHost)",
            pluginOAuthIssuer: "https://accounts.example.com",
            pluginOAuthScopes: ["openid", "profile"],
        )
        let arguments = try #require(RuntimeCommandBuilder.managedArguments(
            root: RepoRoot(alias: "planloop", path: "/Users/test/PlanLoop"),
            runtime: runtime,
        ))

        #expect(Array(arguments.prefix(7)) == [
            "dist/index.js", "--port", "8888", "--host", "127.0.0.1", "--allowed-host", publicHost,
        ])
        #expect(arguments.filter { $0 == "--allowed-host" }.count == 1)
        #expect(arguments.contains("--controlled"))
        #expect(!arguments.contains("--cloudflare-access-exchange"))
        #expect(arguments.contains("--endpoint-identity"))
        #expect(arguments.contains("endpoint_identity_123456"))
        #expect(arguments.contains("--control-plane-url"))
        #expect(arguments.contains("https://planloop.foodiebro.tech"))
        #expect(arguments.contains("--device-repo-mappings-file"))
        #expect(arguments.contains("--local-root-approvals-file"))
        #expect(arguments.contains("--root-map"))
        #expect(arguments.contains("planloop=/Users/test/PlanLoop"))
        #expect(arguments.contains(String(DesktopConfiguration.managedMCPPort)))
    }
}

@Suite
struct RuntimeEnvironmentBuilderTests {
    @Test
    func bindsMcpToBundledRipgrep() {
        let environment = RuntimeEnvironmentBuilder().environment(
            runtimeDirectory: URL(fileURLWithPath: "/Applications/PlanLoop.app/Contents/Resources/Runtime/planloop-mcp"),
            ripgrepURL: URL(fileURLWithPath: "/Applications/PlanLoop.app/Contents/Resources/Runtime/rg"),
        )

        #expect(environment["PATH"] == "/Applications/PlanLoop.app/Contents/Resources/Runtime/planloop-mcp")
        #expect(environment["MCP_RG_BIN"] == "/Applications/PlanLoop.app/Contents/Resources/Runtime/rg")
    }

    @Test
    func enablesRepositoryProvenanceOnlyForManagedRuntime() {
        let environment = RuntimeEnvironmentBuilder().environment(
            runtimeDirectory: URL(fileURLWithPath: "/Applications/PlanLoop.app/Contents/Resources/Runtime/planloop-mcp"),
            ripgrepURL: URL(fileURLWithPath: "/Applications/PlanLoop.app/Contents/Resources/Runtime/rg"),
            requireRepositoryProvenance: true,
        )

        #expect(environment["MCP_REQUIRE_REPO_PROVENANCE"] == "true")
    }

    @Test
    func managedRuntimeCanReceivePrivateReadbackTraceDestination() {
        let environment = RuntimeEnvironmentBuilder().environment(
            runtimeDirectory: URL(fileURLWithPath: "/Applications/PlanLoop.app/Contents/Resources/Runtime/planloop-mcp"),
            ripgrepURL: URL(fileURLWithPath: "/Applications/PlanLoop.app/Contents/Resources/Runtime/rg"),
            requireRepositoryProvenance: true,
            readbackTraceURL: URL(fileURLWithPath: "/Users/test/Library/Application Support/PlanLoop Desktop/diagnostics/mcp-trace.jsonl"),
        )

        #expect(environment["PLANLOOP_MCP_TRACE_PATH"]?.hasSuffix("mcp-trace.jsonl") == true)
    }

    @Test
    func managedRuntimeReceivesOnlyPublicHumanBearerMetadata() throws {
        let runtime = ManagedMCPRuntimeConfiguration(
            endpointIdentity: "endpoint_identity_123456",
            endpointIdentityURL: URL(fileURLWithPath: "/tmp/endpoint-identity"),
            mappingsURL: URL(fileURLWithPath: "/tmp/device-repo-mappings.json"),
            approvalsURL: URL(fileURLWithPath: "/tmp/local-root-approvals.json"),
            descriptorURL: URL(fileURLWithPath: "/tmp/managed-mcp-runtime.json"),
            rootAlias: "planloop",
            rootPath: "/Users/test/PlanLoop",
            port: DesktopConfiguration.managedMCPPort,
            controlPlaneURL: URL(string: "https://planloop.foodiebro.tech")!,
            pluginAuthMode: "human_bearer",
            pluginPublicOrigin: "https://mcp.example.com",
            pluginOAuthIssuer: "https://accounts.example.com",
            pluginOAuthScopes: ["openid", "profile"],
        )
        let environment = RuntimeEnvironmentBuilder().environment(
            runtimeDirectory: URL(fileURLWithPath: "/Applications/PlanLoop.app/Contents/Resources/Runtime/planloop-mcp"),
            ripgrepURL: URL(fileURLWithPath: "/Applications/PlanLoop.app/Contents/Resources/Runtime/rg"),
            requireRepositoryProvenance: true,
            managedRuntime: runtime,
        )

        #expect(environment["MCP_PLUGIN_AUTH_MODE"] == "human_bearer")
        #expect(environment["MCP_PUBLIC_ORIGIN"] == "https://mcp.example.com")
        #expect(environment["MCP_PLUGIN_OAUTH_ISSUER"] == "https://accounts.example.com")
        #expect(environment["MCP_PLUGIN_OAUTH_SCOPES"] == "openid profile")
        #expect(environment.values.allSatisfy { !$0.contains("Bearer") && !$0.contains("token") })
    }
}

@Suite
struct BundleRuntimeLocatorTests {
    @Test
    func readsCompatibilityResourcesAcrossMacOSSystemPathAliases() throws {
        let fixture = try runtimeReadFixture()
        defer { try? FileManager.default.removeItem(at: fixture.root) }
        let expected = Data("bundled runtime resource".utf8)
        let resources = [
            "mcp-tool-surface.json", "runtime-manifest.json",
            "planloop-mcp/dist/index.js", "planloop-mcp/package-lock.json", "planloop-mcp/package.json",
        ]
        for relativePath in resources {
            let file = fixture.runtime.appendingPathComponent(relativePath)
            try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try expected.write(to: file)
        }
        // Bundle.main retains the executable's /private/tmp spelling, while
        // Bundle(url:) and Foundation URL normalization may use /tmp.
        for path in [fixture.root.path, fixture.root.path.replacingOccurrences(of: "/private/tmp/", with: "/tmp/")] {
            let bundle = try #require(Bundle(path: path))
            let locator = BundleRuntimeLocator(bundle: bundle)
            for relativePath in resources {
                #expect(locator.readRuntimeResource(relativePath: relativePath, maximumBytes: 1024) == expected)
            }
        }
    }

    @Test
    func rejectsRuntimeResourceLinksAndPathEscapes() throws {
        let fixture = try runtimeReadFixture()
        defer { try? FileManager.default.removeItem(at: fixture.root) }
        let data = Data("bundled".utf8)
        let target = fixture.runtime.appendingPathComponent("target.json")
        try data.write(to: target)
        try FileManager.default.createSymbolicLink(
            atPath: fixture.runtime.appendingPathComponent("linked.json").path,
            withDestinationPath: target.path,
        )
        let outside = fixture.root.appendingPathComponent("outside", isDirectory: true)
        try FileManager.default.createDirectory(at: outside, withIntermediateDirectories: true)
        try data.write(to: outside.appendingPathComponent("resource.json"))
        try FileManager.default.createSymbolicLink(
            atPath: fixture.runtime.appendingPathComponent("linked-parent").path,
            withDestinationPath: outside.path,
        )
        #expect(fixture.locator.readRuntimeResource(relativePath: "linked.json", maximumBytes: 1024) == nil)
        #expect(fixture.locator.readRuntimeResource(relativePath: "linked-parent/resource.json", maximumBytes: 1024) == nil)
        for path in ["", "/target.json", "../outside/resource.json", "./target.json", "x/../target.json", "x//target.json"] {
            #expect(fixture.locator.readRuntimeResource(relativePath: path, maximumBytes: 1024) == nil)
        }
    }

    @Test
    func rejectsLinkedRuntimeRoot() throws {
        let fixture = try runtimeReadFixture()
        defer { try? FileManager.default.removeItem(at: fixture.root) }
        let moved = fixture.root.appendingPathComponent("moved-runtime", isDirectory: true)
        try Data("bundled".utf8).write(to: fixture.runtime.appendingPathComponent("resource.json"))
        try FileManager.default.moveItem(at: fixture.runtime, to: moved)
        try FileManager.default.createSymbolicLink(atPath: fixture.runtime.path, withDestinationPath: moved.path)
        #expect(fixture.locator.readRuntimeResource(relativePath: "resource.json", maximumBytes: 1024) == nil)
    }

    @Test
    func rejectsMissingEmptyOversizeAndNonRegularRuntimeResources() throws {
        let fixture = try runtimeReadFixture()
        defer { try? FileManager.default.removeItem(at: fixture.root) }
        try Data().write(to: fixture.runtime.appendingPathComponent("empty.json"))
        try Data("oversize".utf8).write(to: fixture.runtime.appendingPathComponent("large.json"))
        try FileManager.default.createDirectory(at: fixture.runtime.appendingPathComponent("directory.json"), withIntermediateDirectories: true)
        #expect(fixture.locator.readRuntimeResource(relativePath: "missing.json", maximumBytes: 1024) == nil)
        #expect(fixture.locator.readRuntimeResource(relativePath: "empty.json", maximumBytes: 1024) == nil)
        #expect(fixture.locator.readRuntimeResource(relativePath: "large.json", maximumBytes: 1) == nil)
        #expect(fixture.locator.readRuntimeResource(relativePath: "large.json", maximumBytes: 0) == nil)
        #expect(fixture.locator.readRuntimeResource(relativePath: "directory.json", maximumBytes: 1024) == nil)
    }

    private func runtimeReadFixture() throws -> (root: URL, runtime: URL, locator: BundleRuntimeLocator) {
        let root = URL(fileURLWithPath: "/private/tmp", isDirectory: true)
            .appendingPathComponent("PlanLoopRuntimeReadFixture-\(UUID().uuidString).bundle", isDirectory: true)
        let runtime = root.appendingPathComponent("Contents/Resources/Runtime", isDirectory: true)
        try FileManager.default.createDirectory(at: runtime, withIntermediateDirectories: true)
        try Data("{}".utf8).write(to: root.appendingPathComponent("Contents/Info.plist"))
        let bundle = try #require(Bundle(url: root))
        return (root, runtime, BundleRuntimeLocator(bundle: bundle))
    }

    @Test
    func requiresBundledRipgrepAlongsideOtherRuntimeResources() throws {
        let root = FileManager.default.temporaryDirectory.resolvingSymlinksInPath()
            .appendingPathComponent("PlanLoopDesktopRuntimeFixture-\(UUID().uuidString).bundle", isDirectory: true)
        let runtime = root.appendingPathComponent("Contents/Resources/Runtime", isDirectory: true)
        let mcp = runtime.appendingPathComponent("planloop-mcp/dist", isDirectory: true)

        try FileManager.default.createDirectory(at: mcp, withIntermediateDirectories: true)
        try Data("{}".utf8).write(to: root.appendingPathComponent("Contents/Info.plist"))
        for resource in [
            runtime.appendingPathComponent("node"),
            runtime.appendingPathComponent("cloudflared"),
            runtime.appendingPathComponent("rg"),
            mcp.appendingPathComponent("index.js"),
            runtime.appendingPathComponent("runtime-manifest.json"),
        ] {
            try Data().write(to: resource)
        }
        for executable in [
            runtime.appendingPathComponent("node"),
            runtime.appendingPathComponent("cloudflared"),
            runtime.appendingPathComponent("rg"),
        ] {
            try FileManager.default.setAttributes(
                [.posixPermissions: 0o755],
                ofItemAtPath: executable.path,
            )
        }

        defer { try? FileManager.default.removeItem(at: root) }
        guard let bundle = Bundle(url: root) else {
            Issue.record("Could not load runtime fixture bundle")
            return
        }

        let locator = BundleRuntimeLocator(bundle: bundle)
        #expect(locator.ripgrepURL?.path.hasSuffix("Contents/Resources/Runtime/rg") == true)
        #expect(locator.missingResources().contains("bundled ripgrep runtime") == false)
        #expect(locator.companionEntrypointURL?.path.hasSuffix("Runtime/codex-companion/dist/src/companionProcess.js") == true)
        #expect(locator.missingCompanionResources() == ["bundled PlanLoop Companion build"])
        #expect(locator.codexBinaryURL == nil)
        #expect(locator.missingCodexRuntimeResources() == ["PlanLoop-managed Codex app-server with verified runtime manifest"])
    }

    @Test
    func resolvesOnlyCanonicalCodexArtifactMatchingRuntimeManifestDigest() throws {
        let root = URL(fileURLWithPath: "/private/tmp", isDirectory: true)
            .appendingPathComponent("PlanLoopCodexRuntimeFixture-\(UUID().uuidString).bundle", isDirectory: true)
        let runtime = root.appendingPathComponent("Contents/Resources/Runtime", isDirectory: true)
        let binary = runtime.appendingPathComponent(BundleRuntimeLocator.codexBinaryRelativePath, isDirectory: false)
        try FileManager.default.createDirectory(at: binary.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("#!/bin/sh\nexit 0\n".utf8).write(to: binary)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: binary.path)
        try Data("{}".utf8).write(to: root.appendingPathComponent("Contents/Info.plist"))

        let bytes = try Data(contentsOf: binary)
        let digest = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
        let runtimeBin = binary.deletingLastPathComponent()
        var helperDigests: [String: String] = [:]
        for name in ["codex-code-mode-host", "codex-responses-api-proxy"] {
            let helper = runtimeBin.appendingPathComponent(name)
            let payload = Data("#!/bin/sh\n# \(name)\nexit 0\n".utf8)
            try payload.write(to: helper)
            try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: helper.path)
            helperDigests[name] = SHA256.hash(data: payload).map { String(format: "%02x", $0) }.joined()
        }
        let manifest: [String: Any] = [
            "manifest_version": 1,
            "codex_runtime": [
                "status": "INCLUDED",
                "relative_path": BundleRuntimeLocator.codexBinaryRelativePath,
                "version": BundleRuntimeLocator.codexRuntimeVersion,
                "source_release_url": BundleRuntimeLocator.codexRuntimeSourceReleaseURL,
                "artifact_sha256": digest,
                "helper_sha256": helperDigests,
            ],
        ]
        let data = try JSONSerialization.data(withJSONObject: manifest, options: [.sortedKeys])
        try data.write(to: runtime.appendingPathComponent("runtime-manifest.json"))

        defer { try? FileManager.default.removeItem(at: root) }
        guard let bundle = Bundle(url: root) else {
            Issue.record("Could not load Codex runtime fixture bundle")
            return
        }
        let locator = BundleRuntimeLocator(bundle: bundle)
        #expect(locator.codexBinaryURL?.standardizedFileURL == binary.standardizedFileURL)
        #expect(locator.missingCodexRuntimeResources().isEmpty)

        var wrongVersionCodex = manifest["codex_runtime"] as! [String: Any]
        wrongVersionCodex["version"] = "0.157.2"
        let wrongVersionManifest = try JSONSerialization.data(
            withJSONObject: ["manifest_version": 1, "codex_runtime": wrongVersionCodex],
            options: [.sortedKeys],
        )
        try wrongVersionManifest.write(to: runtime.appendingPathComponent("runtime-manifest.json"))
        #expect(locator.codexBinaryURL == nil)

        var wrongSourceCodex = manifest["codex_runtime"] as! [String: Any]
        wrongSourceCodex["source_release_url"] = "https://vendor.example/releases/codex-0.157.1"
        let wrongSourceManifest = try JSONSerialization.data(
            withJSONObject: ["manifest_version": 1, "codex_runtime": wrongSourceCodex],
            options: [.sortedKeys],
        )
        try wrongSourceManifest.write(to: runtime.appendingPathComponent("runtime-manifest.json"))
        #expect(locator.codexBinaryURL == nil)

        try data.write(to: runtime.appendingPathComponent("runtime-manifest.json"))

        try Data("modified".utf8).write(to: binary)
        #expect(locator.codexBinaryURL == nil)
        try bytes.write(to: binary)
        #expect(locator.codexBinaryURL?.standardizedFileURL == binary.standardizedFileURL)

        try FileManager.default.removeItem(at: runtimeBin.appendingPathComponent("codex-code-mode-host"))
        #expect(locator.codexBinaryURL == nil)
        #expect(!locator.missingCodexRuntimeResources().isEmpty)
    }

    @Test(.enabled(
        if: ProcessInfo.processInfo.environment["PLANLOOP_CODEX_RUNTIME_TEST_BUNDLE"] != nil,
        "Requires the already verified Codex 0.157.1 binaries staged in a temporary Desktop app bundle",
    ))
    func resolvesVerifiedCodexRuntimeFromDesktopAppBundleLayout() throws {
        let path = try #require(ProcessInfo.processInfo.environment["PLANLOOP_CODEX_RUNTIME_TEST_BUNDLE"])
        let bundle = try #require(Bundle(url: URL(fileURLWithPath: path)))
        let locator = BundleRuntimeLocator(bundle: bundle)
        let codex = try #require(locator.codexBinaryURL)
        #expect(codex.path.hasSuffix("/Contents/Resources/Runtime/codex/bin/codex"))
        #expect(locator.missingCodexRuntimeResources().isEmpty)
        for name in ["codex-code-mode-host", "codex-responses-api-proxy"] {
            let helper = codex.deletingLastPathComponent().appendingPathComponent(name)
            #expect(FileManager.default.isExecutableFile(atPath: helper.path))
        }
    }
}

@Suite
struct TunnelCommandBuilderTests {
    @Test
    func usesEphemeralTokenFileAndNotRawTokenArgument() {
        let builder = TunnelCommandBuilder()
        let arguments = builder.arguments(tokenFileURL: URL(fileURLWithPath: "/tmp/planloop-token"))

        #expect(arguments == ["tunnel", "--no-autoupdate", "run", "--token-file", "/tmp/planloop-token"])
        #expect(!arguments.contains("raw-token"))
    }
}
