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
