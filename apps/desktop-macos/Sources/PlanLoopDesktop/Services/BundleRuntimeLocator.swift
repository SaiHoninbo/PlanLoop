import Foundation
import CryptoKit
import Darwin

struct BundleRuntimeLocator {
    static let codexBinaryRelativePath = "codex/bin/codex"
    private static let codexRuntimeHelpers: Set<String> = ["codex-code-mode-host", "codex-responses-api-proxy"]
    private static let companionEntrypointRelativePath = "codex-companion/dist/src/companionProcess.js"
    static let codexRuntimeVersion = "0.157.1"
    static let codexRuntimeSourceReleaseURL = "https://github.com/openai/codex/releases/download/rust-v0.157.1/codex-aarch64-apple-darwin.tar.gz"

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

    /// Anchor reads to the physical bundle Runtime directory. Foundation
    /// rewrites macOS system aliases such as /private/tmp to /tmp, so comparing
    /// URL path strings would reject a valid Bundle.main resource. POSIX
    /// canonical paths still reject links within Runtime and path escapes.
    func readRuntimeResource(relativePath: String, maximumBytes: Int) -> Data? {
        let components = relativePath.split(separator: "/", omittingEmptySubsequences: false)
        guard maximumBytes > 0,
              !components.isEmpty,
              components.allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." }),
              let resourceURL = bundle.resourceURL,
              let runtimeDirectory,
              let resolvedResourcePath = Self.canonicalFilesystemPath(resourceURL.path),
              let resolvedRuntimePath = Self.canonicalFilesystemPath(runtimeDirectory.path),
              resolvedRuntimePath == resolvedResourcePath + "/Runtime",
              isDirectoryWithoutFollowingLinks(runtimeDirectory.path) else {
            return nil
        }
        return readRegularResource(
            atPath: resolvedRuntimePath + "/" + relativePath,
            maximumBytes: maximumBytes,
        )
    }

    var companionEntrypointURL: URL? {
        runtimeDirectory?.appendingPathComponent(Self.companionEntrypointRelativePath, isDirectory: false)
    }

    /// Pass physical paths to Node. Its ES module URL resolves macOS aliases
    /// such as /tmp even when the command-line argument has kept the alias.
    var companionLaunchPaths: (node: URL, entrypoint: String, runtime: String)? {
        guard let resources = bundle.resourceURL,
              let runtime = runtimeDirectory,
              let entrypoint = companionEntrypointURL,
              let node = nodeURL,
              let resourcesPath = Self.canonicalFilesystemPath(resources.path),
              let runtimePath = Self.canonicalFilesystemPath(runtime.path),
              let entrypointPath = Self.canonicalFilesystemPath(entrypoint.path),
              let nodePath = Self.canonicalFilesystemPath(node.path),
              runtimePath == resourcesPath + "/Runtime",
              entrypointPath == runtimePath + "/" + Self.companionEntrypointRelativePath,
              nodePath == runtimePath + "/node",
              let entrypointInfo = fileInfoWithoutFollowingLinks(atPath: entrypointPath),
              entrypointInfo.st_mode & mode_t(S_IFMT) == mode_t(S_IFREG),
              let nodeInfo = fileInfoWithoutFollowingLinks(atPath: nodePath),
              nodeInfo.st_mode & mode_t(S_IFMT) == mode_t(S_IFREG),
              FileManager.default.isExecutableFile(atPath: nodePath) else { return nil }
        return (node: URL(fileURLWithPath: nodePath), entrypoint: entrypointPath, runtime: runtimePath)
    }

    /// Returns Codex only when the fixed PlanLoop-managed bundle location and
    /// its executable and helper digests agree with the runtime manifest.
    var codexBinaryURL: URL? {
        guard let runtimeDirectory,
              let resourceURL = bundle.resourceURL,
              let resolvedResourcePath = Self.canonicalFilesystemPath(resourceURL.path),
              let resolvedRuntimePath = Self.canonicalFilesystemPath(runtimeDirectory.path),
              resolvedRuntimePath == resolvedResourcePath + "/Runtime",
              isDirectoryWithoutFollowingLinks(runtimeDirectory.path) else {
            return nil
        }
        let manifestPath = resolvedRuntimePath + "/runtime-manifest.json"
        guard let manifestData = readRegularResource(atPath: manifestPath, maximumBytes: 1_048_576) else {
            return nil
        }
        guard let manifest = (try? JSONSerialization.jsonObject(with: manifestData)) as? [String: Any],
              (manifest["manifest_version"] as? Int) == 1,
              let codex = manifest["codex_runtime"] as? [String: Any],
              codex["status"] as? String == "INCLUDED",
              Set(codex.keys) == Set(["status", "relative_path", "version", "source_release_url", "artifact_sha256", "helper_sha256"]),
              codex["relative_path"] as? String == Self.codexBinaryRelativePath,
              codex["version"] as? String == Self.codexRuntimeVersion,
              let sourceReleaseURL = codex["source_release_url"] as? String,
              sourceReleaseURL == Self.codexRuntimeSourceReleaseURL,
              let sourceComponents = URLComponents(string: sourceReleaseURL),
              sourceComponents.scheme == "https",
              sourceComponents.host?.isEmpty == false,
              sourceComponents.user == nil,
              sourceComponents.password == nil,
              let expectedDigest = codex["artifact_sha256"] as? String,
              let helperDigests = codex["helper_sha256"] as? [String: String],
              Set(helperDigests.keys) == Self.codexRuntimeHelpers,
              isCanonicalDirectory(resolvedRuntimePath) else {
            return nil
        }

        let binaryPath = resolvedRuntimePath + "/" + Self.codexBinaryRelativePath
        let binDirectory = resolvedRuntimePath + "/codex/bin"
        guard isCanonicalDirectory(resolvedRuntimePath + "/codex"),
              isCanonicalDirectory(binDirectory),
              isVerifiedExecutable(binaryPath, expectedDigest: expectedDigest),
              helperDigests.allSatisfy({
                  isVerifiedExecutable(binDirectory + "/" + $0.key, expectedDigest: $0.value)
              }) else {
            return nil
        }
        return URL(fileURLWithPath: binaryPath, isDirectory: false)
    }

    func missingCodexRuntimeResources() -> [String] {
        codexBinaryURL == nil ? ["PlanLoop-managed Codex app-server with verified runtime manifest"] : []
    }

    private func readRegularResource(atPath path: String, maximumBytes: Int) -> Data? {
        guard let info = fileInfoWithoutFollowingLinks(atPath: path),
              info.st_mode & mode_t(S_IFMT) == mode_t(S_IFREG),
              info.st_size > 0,
              info.st_size <= maximumBytes,
              Self.canonicalFilesystemPath(path) == path else {
            return nil
        }
        return try? Data(contentsOf: URL(fileURLWithPath: path), options: .mappedIfSafe)
    }

    private func isCanonicalDirectory(_ path: String) -> Bool {
        guard let info = fileInfoWithoutFollowingLinks(atPath: path),
              info.st_mode & mode_t(S_IFMT) == mode_t(S_IFDIR) else {
            return false
        }
        return Self.canonicalFilesystemPath(path) == path
    }

    private func isVerifiedExecutable(_ path: String, expectedDigest: String) -> Bool {
        guard expectedDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              let info = fileInfoWithoutFollowingLinks(atPath: path),
              info.st_mode & mode_t(S_IFMT) == mode_t(S_IFREG),
              info.st_size > 0,
              Self.canonicalFilesystemPath(path) == path,
              FileManager.default.isExecutableFile(atPath: path) else {
            return false
        }
        return sha256File(atPath: path) == expectedDigest
    }

    private func isDirectoryWithoutFollowingLinks(_ path: String) -> Bool {
        guard let info = fileInfoWithoutFollowingLinks(atPath: path) else { return false }
        return info.st_mode & mode_t(S_IFMT) == mode_t(S_IFDIR)
    }

    private func fileInfoWithoutFollowingLinks(atPath path: String) -> stat? {
        var info = stat()
        let result = path.withCString { pointer in
            lstat(pointer, &info)
        }
        guard result == 0 else { return nil }
        return info
    }

    static func canonicalFilesystemPath(_ path: String) -> String? {
        var resolved = [CChar](repeating: 0, count: Int(PATH_MAX))
        let result = path.withCString { pathPointer in
            resolved.withUnsafeMutableBufferPointer { buffer in
                realpath(pathPointer, buffer.baseAddress)
            }
        }
        guard result != nil else { return nil }
        guard let terminator = resolved.firstIndex(of: 0) else { return nil }
        return String(decoding: resolved[..<terminator].map { UInt8(bitPattern: $0) }, as: UTF8.self)
    }

    private func sha256File(atPath path: String) -> String? {
        guard let handle = try? FileHandle(forReadingFrom: URL(fileURLWithPath: path)) else { return nil }
        defer { try? handle.close() }
        var digest = SHA256()
        while true {
            let chunk: Data
            do {
                chunk = try handle.read(upToCount: 1_048_576) ?? Data()
            } catch {
                return nil
            }
            if chunk.isEmpty { break }
            digest.update(data: chunk)
        }
        return digest.finalize().map { String(format: "%02x", $0) }.joined()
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
