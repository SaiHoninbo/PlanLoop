import XCTest
@testable import PlanLoopDesktop

final class RuntimeCommandBuilderTests: XCTestCase {
    func testBuildsReadOnlyMultiRootArguments() {
        let builder = RuntimeCommandBuilder(port: 8787, host: "127.0.0.1", allowedHost: "mcp.example.com")
        let roots = [
            RepoRoot(alias: "planloop", path: "/Users/test/PlanLoop"),
            RepoRoot(alias: "workspace", path: "/Users/test/Workspace"),
        ]

        XCTAssertEqual(
            builder.arguments(for: roots),
            [
                "dist/index.js",
                "--port", "8787",
                "--host", "127.0.0.1",
                "--allowed-host", "mcp.example.com",
                "--root-map", "planloop=/Users/test/PlanLoop",
                "--root-map", "workspace=/Users/test/Workspace",
            ],
        )
    }
}

final class TunnelCommandBuilderTests: XCTestCase {
    func testUsesEphemeralTokenFileAndNotRawTokenArgument() {
        let builder = TunnelCommandBuilder()
        let arguments = builder.arguments(tokenFileURL: URL(fileURLWithPath: "/tmp/planloop-token"))

        XCTAssertEqual(arguments, ["tunnel", "run", "--token-file", "/tmp/planloop-token"])
        XCTAssertFalse(arguments.contains("raw-token"))
    }
}
