import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite
struct PlanLoopRuntimeServiceTests {
    @Test
    func managedReadinessRequiresTheFormal8888Port() {
        #expect(PlanLoopRuntimeService.isFormalManagedPort(DesktopConfiguration.managedMCPPort))
        #expect(!PlanLoopRuntimeService.isFormalManagedPort(8787))
        #expect(!PlanLoopRuntimeService.isFormalManagedPort(18787))
    }

    @Test
    @MainActor
    func companionEnvironmentIsAnExplicitNonCredentialAllowlist() {
        let environment = PlanLoopRuntimeService.companionChildEnvironment(
            homeDirectory: "/Users/tester",
            temporaryDirectory: "/tmp/planloop",
        )

        #expect(environment == [
            "HOME": "/Users/tester",
            "LANG": "en_US.UTF-8",
            "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
            "TMPDIR": "/tmp/planloop",
        ])
        #expect(!environment.keys.contains("OPENAI_API_KEY"))
        #expect(!environment.keys.contains("CLOUD_ACCESS_TOKEN"))
    }

    @Test
    func selectsPlanLoopBootstrapRootFromMultiRootConfiguration() throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopDesktopBootstrapFixture-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }

        let roots = [
            RepoRoot(alias: "idin_pm", path: "/tmp/idin_pm"),
            RepoRoot(alias: "planloop", path: root.path),
            RepoRoot(alias: "desktop_control", path: "/tmp/desktop_control"),
        ]

        let selected = PlanLoopRuntimeService.managedBootstrapRoot(from: roots)

        #expect(selected?.alias == "planloop")
        #expect(selected?.path == root.path)
    }

    @Test
    func rejectsMissingOrAmbiguousPlanLoopBootstrapRoot() throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopDesktopBootstrapFixture-\(UUID().uuidString)", isDirectory: true)
        let secondRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopDesktopBootstrapFixture-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: secondRoot, withIntermediateDirectories: true)
        defer {
            try? FileManager.default.removeItem(at: root)
            try? FileManager.default.removeItem(at: secondRoot)
        }

        #expect(
            PlanLoopRuntimeService.managedBootstrapRoot(from: [
                RepoRoot(alias: "idin_pm", path: root.path),
            ]) == nil
        )
        #expect(
            PlanLoopRuntimeService.managedBootstrapRoot(from: [
                RepoRoot(alias: "planloop", path: root.appendingPathComponent("missing").path),
            ]) == nil
        )
        #expect(
            PlanLoopRuntimeService.managedBootstrapRoot(from: [
                RepoRoot(alias: "planloop", path: root.path),
                RepoRoot(alias: "planloop", path: secondRoot.path),
            ]) == nil
        )
    }

    @Test
    func decodesManagedStatusPayloadWithSnakeCaseActiveProfile() throws {
        let payload = Data("""
        {
          "status": "ok",
          "mode": "controlled_readonly",
          "server": { "name": "readonly-filesystem-mcp", "version": "0.1.0" },
          "active_profile": { "name": "default", "root_label": "BOUND_REPOSITORY", "root_count": 1 },
          "transport": { "host": "127.0.0.1", "port": 8888, "mcp_path": "/mcp" }
        }
        """.utf8)

        let decoded = try JSONDecoder().decode(ManagedRuntimeStatusResponse.self, from: payload)

        #expect(decoded.status == "ok")
        #expect(decoded.mode == "controlled_readonly")
        #expect(decoded.activeProfile.rootLabel == "BOUND_REPOSITORY")
        #expect(decoded.activeProfile.rootCount == 1)
        #expect(decoded.transport.port == DesktopConfiguration.managedMCPPort)
        #expect(decoded.transport.host == "127.0.0.1")
        #expect(decoded.transport.mcpPath == "/mcp")
    }
}
