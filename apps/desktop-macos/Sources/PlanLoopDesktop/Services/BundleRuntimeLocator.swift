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

    var mcpRuntimeDirectory: URL? {
        runtimeDirectory?.appendingPathComponent("planloop-mcp", isDirectory: true)
    }

    func missingResources() -> [String] {
        [
            (nodeURL, "bundled Node runtime"),
            (cloudflaredURL, "bundled cloudflared"),
            (mcpRuntimeDirectory?.appendingPathComponent("dist/index.js"), "bundled PlanLoopMCP build"),
            (runtimeDirectory?.appendingPathComponent("runtime-manifest.json"), "runtime manifest"),
        ].compactMap { url, label in
            guard let url, FileManager.default.isExecutableFile(atPath: url.path) || FileManager.default.fileExists(atPath: url.path) else {
                return label
            }
            return nil
        }
    }
}
