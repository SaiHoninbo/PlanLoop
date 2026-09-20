import Foundation

struct BundleRuntimeLocator {
    let bundle: Bundle

    var runtimeDirectory: URL? {
        bundle.resourceURL?.appendingPathComponent("Runtime", isDirectory: true)
    }

    var nodeURL: URL? {
        runtimeDirectory?.appendingPathComponent("node", isDirectory: false)
    }

    var cloudflaredURL: URL? {
        runtimeDirectory?.appendingPathComponent("cloudflared", isDirectory: false)
    }

    var ripgrepURL: URL? {
        runtimeDirectory?.appendingPathComponent("rg", isDirectory: false)
    }

    var mcpRuntimeDirectory: URL? {
        runtimeDirectory?.appendingPathComponent("planloop-mcp", isDirectory: true)
    }

    var mcpToolSurfaceURL: URL? {
        runtimeDirectory?.appendingPathComponent("mcp-tool-surface.json", isDirectory: false)
    }

    /// Source-materialized Companion artifact.  It is intentionally separate
    /// from MCP readiness; 8888 being healthy does not authorize execution.
    var companionRuntimeDirectory: URL? {
        runtimeDirectory?.appendingPathComponent("codex-companion", isDirectory: true)
    }

    var companionEntrypointURL: URL? {
        companionRuntimeDirectory?.appendingPathComponent("dist/src/companionProcess.js", isDirectory: false)
    }

    func missingMCPResources() -> [String] {
        let executableResources: [(URL?, String)] = [
            (nodeURL, "bundled Node runtime"),
            (cloudflaredURL, "bundled cloudflared"),
            (ripgrepURL, "bundled ripgrep runtime"),
        ]
        let fileResources: [(URL?, String)] = [
            (mcpRuntimeDirectory?.appendingPathComponent("dist/index.js"), "bundled PlanLoopMCP build"),
            (mcpToolSurfaceURL, "bundled MCP tool surface descriptor"),
            (runtimeDirectory?.appendingPathComponent("runtime-manifest.json"), "runtime manifest"),
        ]

        return executableResources.compactMap { url, label in
            guard let url, FileManager.default.isExecutableFile(atPath: url.path) else { return label }
            return nil
        } + fileResources.compactMap { url, label in
            guard let url, FileManager.default.fileExists(atPath: url.path) else { return label }
            return nil
        }
    }

    func missingCompanionResources() -> [String] {
        guard let entrypoint = companionEntrypointURL,
              FileManager.default.fileExists(atPath: entrypoint.path) else {
            return ["bundled PlanLoop Companion build"]
        }
        return []
    }

    func missingResources() -> [String] {
        missingMCPResources()
    }
}
