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
}

struct TunnelCommandBuilder {
    func arguments(tokenFileURL: URL) -> [String] {
        ["tunnel", "run", "--token-file", tokenFileURL.path]
    }
}
