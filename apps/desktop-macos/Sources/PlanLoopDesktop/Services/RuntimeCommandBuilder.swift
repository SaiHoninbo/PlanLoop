import Foundation

struct RuntimeCommandBuilder {
    let port: Int
    let host: String
    let allowedHost: String

    func arguments(for roots: [RepoRoot]) -> [String] {
        var arguments = [
            "dist/index.js",
            "--port", String(port),
            "--host", host,
            "--allowed-host", allowedHost,
        ]
        for root in roots {
            arguments.append(contentsOf: ["--root-map", "\(root.alias)=\(root.path)"])
        }
        return arguments
    }

    func managedArguments(
        root: RepoRoot,
        endpointIdentity: String,
        controlPlaneURL: URL,
        mappingsURL: URL,
        approvalsURL: URL,
    ) -> [String] {
        [
            "dist/index.js",
            "--port", String(port),
            "--host", host,
            "--allowed-host", allowedHost,
            "--controlled",
            "--cloudflare-access-exchange",
            "--endpoint-identity", endpointIdentity,
            "--control-plane-url", controlPlaneURL.absoluteString,
            "--device-repo-mappings-file", mappingsURL.path,
            "--local-root-approvals-file", approvalsURL.path,
            // The managed mapping/approval files provide request-scoped
            // authority. This single bootstrap mapping is still required so
            // the 8888 process has a stable PLANLOOP runtime identity.
            "--root-map", "\(root.alias)=\(root.path)",
        ]
    }
}

struct RuntimeEnvironmentBuilder {
    func environment(
        runtimeDirectory: URL,
        ripgrepURL: URL,
        requireRepositoryProvenance: Bool = false,
        readbackTraceURL: URL? = nil,
    ) -> [String: String] {
        var environment = [
            "PATH": runtimeDirectory.path,
            "MCP_RG_BIN": ripgrepURL.path,
        ]
        if requireRepositoryProvenance {
            environment["MCP_REQUIRE_REPO_PROVENANCE"] = "true"
        }
        if let readbackTraceURL, readbackTraceURL.path.hasPrefix("/") {
            environment["PLANLOOP_MCP_TRACE_PATH"] = readbackTraceURL.path
        }
        return environment
    }
}

struct TunnelCommandBuilder {
    func arguments(tokenFileURL: URL) -> [String] {
        ["tunnel", "run", "--token-file", tokenFileURL.path]
    }
}
