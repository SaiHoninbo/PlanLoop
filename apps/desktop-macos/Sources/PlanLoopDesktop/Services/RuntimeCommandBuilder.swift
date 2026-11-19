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
        googleAccountBindingURL: URL = URL(fileURLWithPath: "/private/tmp/google-account-binding.json"),
    ) -> [String] {
        [
            "dist/index.js",
            "--port", String(port),
            "--host", host,
            "--allowed-host", allowedHost,
            "--controlled",
            "--endpoint-identity", endpointIdentity,
            "--control-plane-url", controlPlaneURL.absoluteString,
            "--device-repo-mappings-file", mappingsURL.path,
            "--local-root-approvals-file", approvalsURL.path,
            "--google-account-binding-file", googleAccountBindingURL.path,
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
        managedRuntime: ManagedMCPRuntimeConfiguration? = nil,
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
        if let managedRuntime {
            // Plugin authentication is an external OIDC bearer carried in the
            // request Authorization header.  Only public, credential-free
            // metadata is passed to the child; tokens never enter argv,
            // environment, or the managed descriptor.
            environment["MCP_PLUGIN_AUTH_MODE"] = managedRuntime.pluginAuthMode
            environment["MCP_PUBLIC_ORIGIN"] = managedRuntime.pluginPublicOrigin
            environment["MCP_PLUGIN_OAUTH_ISSUER"] = managedRuntime.pluginOAuthIssuer
            environment["MCP_PLUGIN_OAUTH_SCOPES"] = managedRuntime.pluginOAuthScopes.joined(separator: " ")
            if let policy = managedRuntime.capabilityPolicyV2,
               let data = try? JSONEncoder().encode(policy),
               let json = String(data: data, encoding: .utf8) {
                environment["MCP_CAPABILITY_POLICY_V2_JSON"] = json
            }
        }
        return environment
    }
}

struct TunnelCommandBuilder {
    func arguments(tokenFileURL: URL) -> [String] {
        ["tunnel", "--no-autoupdate", "run", "--token-file", tokenFileURL.path]
    }
}
