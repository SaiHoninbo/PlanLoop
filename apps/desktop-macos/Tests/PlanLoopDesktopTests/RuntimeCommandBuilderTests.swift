import Foundation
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
    func buildsControlledHumanBearerSingleRootArguments() {
        let builder = RuntimeCommandBuilder(port: DesktopConfiguration.managedMCPPort, host: "127.0.0.1", allowedHost: "mcp.foodiebro.tech")
        let arguments = builder.managedArguments(
            root: RepoRoot(alias: "planloop", path: "/Users/test/PlanLoop"),
            endpointIdentity: "endpoint_identity_123456",
            controlPlaneURL: URL(string: "https://planloop.foodiebro.tech")!,
            mappingsURL: URL(fileURLWithPath: "/tmp/device-repo-mappings.json"),
            approvalsURL: URL(fileURLWithPath: "/tmp/local-root-approvals.json"),
        )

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
    func requiresBundledRipgrepAlongsideOtherRuntimeResources() throws {
        let root = FileManager.default.temporaryDirectory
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
    }
}

@Suite
struct TunnelCommandBuilderTests {
    @Test
    func usesEphemeralTokenFileAndNotRawTokenArgument() {
        let builder = TunnelCommandBuilder()
        let arguments = builder.arguments(tokenFileURL: URL(fileURLWithPath: "/tmp/planloop-token"))

        #expect(arguments == ["tunnel", "run", "--token-file", "/tmp/planloop-token"])
        #expect(!arguments.contains("raw-token"))
    }
}
