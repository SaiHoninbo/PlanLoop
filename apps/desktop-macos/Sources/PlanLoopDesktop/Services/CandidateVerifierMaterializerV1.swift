import Foundation

/// The only candidate entry kinds understood by the V1 materializer.  A
/// deleted entry remains part of the content identity, but is intentionally
/// absent from the materialized read-only tree.
enum CandidateVerifierEntryKindV1: String, Codable, Equatable, Sendable {
    case regularFile
    case deletedFile
    case renamedFile

    // These cases make unsupported source shapes explicit at the boundary.
    // They are never materialized by V1.
    case symlink
    case directory
    case submodule
    case unsupportedMode
}

struct CandidateVerifierEntryV1: Codable, Equatable, Sendable {
    let path: String
    let bytes: Data
    let kind: CandidateVerifierEntryKindV1
    let renamedFrom: String?

    init(
        path: String,
        bytes: Data,
        kind: CandidateVerifierEntryKindV1 = .regularFile,
        renamedFrom: String? = nil,
    ) {
        self.path = path
        self.bytes = bytes
        self.kind = kind
        self.renamedFrom = renamedFrom
    }
}

struct CandidateVerifierMaterialInputV1: Sendable {
    let baselineCommit: String
    let binaryPatch: Data
    let files: [CandidateVerifierEntryV1]
    let candidateContentDigest: String
}

struct MaterializedCandidateV1: Sendable {
    let rootURL: URL
    let candidateContentDigest: String
    let materializedPaths: [String]

    /// Callers must dispose the tree before releasing the short-lived
    /// candidate byte readback.  The method is idempotent for retry cleanup.
    func dispose() throws {
        try CandidateVerifierMaterializerV1.disposeMaterializedTree(rootURL)
    }
}

enum CandidateVerifierMaterializerV1Error: Error, Equatable {
    case invalidBaseline
    case emptyPatch
    case invalidCandidateDigest
    case invalidPath
    case duplicatePath
    case normalizationCollision
    case unsupportedEntry
    case invalidRename
    case repositoryUnavailable
    case repositoryPathMismatch
    case repositoryRemoteMismatch
    case repositoryCloneFailed
    case baselineUnavailable
    case patchScopeMismatch
    case patchFileSetMismatch
    case patchApplyRejected
    case materializedDiffMismatch
    case baselineTreeUnsupported
    case outputTreeMismatch
    case candidateIdentityMismatch
    case materializationFailed
}

/// Rebuilds one candidate in a disposable directory without creating a new
/// authority.  The digest is recomputed from the exact patch and file bytes
/// before any verifier is allowed to run.
enum CandidateVerifierMaterializerV1 {
    private static let maxFiles = 2_048
    private static let maxPatchBytes = 32 * 1024 * 1024
    private static let maxFileBytes = 32 * 1024 * 1024
    private static let maxTotalFileBytes = 32 * 1024 * 1024
    private static let maxBaselineTreeBytes = 2 * 1024 * 1024 * 1024
    private static let digestPattern = "^[a-f0-9]{64}$"
    private static let commitPattern = "^(?:[a-f0-9]{40}|[a-f0-9]{64})$"

    static func materialize(
        input: CandidateVerifierMaterialInputV1,
        registeredRepository: RepoRoot,
        under parentURL: URL,
        fileManager: FileManager = .default,
    ) throws -> MaterializedCandidateV1 {
        guard parentURL.isFileURL,
              parentURL.path.hasPrefix("/"),
              parentURL.resolvingSymlinksInPath().standardizedFileURL.path == parentURL.standardizedFileURL.path,
              fileManager.fileExists(atPath: parentURL.path),
              (try? fileManager.attributesOfItem(atPath: parentURL.path)[.type] as? FileAttributeType) == .typeDirectory,
              (try? fileManager.destinationOfSymbolicLink(atPath: parentURL.path)) == nil else {
            throw CandidateVerifierMaterializerV1Error.materializationFailed
        }
        guard input.baselineCommit.range(of: commitPattern, options: .regularExpression) != nil else {
            throw CandidateVerifierMaterializerV1Error.invalidBaseline
        }
        guard !input.binaryPatch.isEmpty, input.binaryPatch.count <= maxPatchBytes else {
            throw CandidateVerifierMaterializerV1Error.emptyPatch
        }
        guard input.candidateContentDigest.range(of: digestPattern, options: .regularExpression) != nil else {
            throw CandidateVerifierMaterializerV1Error.invalidCandidateDigest
        }
        guard !input.files.isEmpty, input.files.count <= maxFiles else {
            throw CandidateVerifierMaterializerV1Error.invalidPath
        }

        var seenPaths = Set<String>()
        var normalizedPaths = Set<String>()
        var totalBytes = 0
        var deletedPaths = Set<String>()
        var renameSources = Set<String>()
        var candidateFiles: [(path: String, bytes: Data)] = []
        var entriesByPath: [String: CandidateVerifierEntryV1] = [:]

        for entry in input.files {
            guard isSafeRelativePath(entry.path) else {
                throw CandidateVerifierMaterializerV1Error.invalidPath
            }
            guard entry.path == entry.path.precomposedStringWithCanonicalMapping else {
                throw CandidateVerifierMaterializerV1Error.invalidPath
            }
            guard seenPaths.insert(entry.path).inserted else {
                throw CandidateVerifierMaterializerV1Error.duplicatePath
            }
            let normalized = entry.path.precomposedStringWithCanonicalMapping
            guard normalizedPaths.insert(normalized).inserted else {
                throw CandidateVerifierMaterializerV1Error.normalizationCollision
            }

            switch entry.kind {
            case .regularFile:
                guard entry.renamedFrom == nil,
                      entry.bytes.count <= maxFileBytes,
                      entry.bytes.count <= maxTotalFileBytes - totalBytes else {
                    throw CandidateVerifierMaterializerV1Error.unsupportedEntry
                }
                totalBytes += entry.bytes.count
                candidateFiles.append((entry.path, entry.bytes))
                entriesByPath[entry.path] = entry
            case .deletedFile:
                guard entry.bytes.isEmpty, entry.renamedFrom == nil else {
                    throw CandidateVerifierMaterializerV1Error.invalidRename
                }
                deletedPaths.insert(entry.path)
                candidateFiles.append((entry.path, Data()))
            case .renamedFile:
                guard let source = entry.renamedFrom,
                      isSafeRelativePath(source),
                      source == source.precomposedStringWithCanonicalMapping,
                      source != entry.path,
                      entry.bytes.count <= maxFileBytes,
                      entry.bytes.count <= maxTotalFileBytes - totalBytes,
                      renameSources.insert(source).inserted else {
                    throw CandidateVerifierMaterializerV1Error.invalidRename
                }
                totalBytes += entry.bytes.count
                candidateFiles.append((entry.path, entry.bytes))
                entriesByPath[entry.path] = entry
            case .symlink, .directory, .submodule, .unsupportedMode:
                throw CandidateVerifierMaterializerV1Error.unsupportedEntry
            }
        }

        guard renameSources.isSubset(of: deletedPaths) else {
            throw CandidateVerifierMaterializerV1Error.invalidRename
        }

        let actualDigest: String
        do {
            actualDigest = try ProviderContractV11.candidateContentIdentityV1Digest(
                baselineCommit: input.baselineCommit,
                binaryPatch: input.binaryPatch,
                files: candidateFiles,
            )
        } catch {
            throw CandidateVerifierMaterializerV1Error.candidateIdentityMismatch
        }
        guard actualDigest.caseInsensitiveCompare(input.candidateContentDigest) == .orderedSame else {
            throw CandidateVerifierMaterializerV1Error.candidateIdentityMismatch
        }

        let rootURL = parentURL.resolvingSymlinksInPath().standardizedFileURL
            .appendingPathComponent("candidate-verifier-\(UUID().uuidString.lowercased())", isDirectory: true)
            .standardizedFileURL
        let patchURL = parentURL.appendingPathComponent("candidate-patch-\(UUID().uuidString.lowercased())")
        do {
            try input.binaryPatch.write(to: patchURL, options: .atomic)
            try fileManager.setAttributes([.posixPermissions: 0o600], ofItemAtPath: patchURL.path)
            defer { try? fileManager.removeItem(at: patchURL) }
            try materializeFullTree(
                rootURL: rootURL,
                registeredRepository: registeredRepository,
                baselineCommit: input.baselineCommit,
                patchURL: patchURL,
                entriesByPath: entriesByPath,
                deletedPaths: deletedPaths,
                fileManager: fileManager,
            )
            let materializedRootURL = rootURL.resolvingSymlinksInPath().standardizedFileURL
            return MaterializedCandidateV1(
                rootURL: materializedRootURL,
                candidateContentDigest: actualDigest,
                materializedPaths: try listRegularFiles(materializedRootURL, fileManager: fileManager).sorted(),
            )
        } catch let error as CandidateVerifierMaterializerV1Error {
            try? disposeMaterializedTree(rootURL, fileManager: fileManager)
            throw error
        } catch {
            try? disposeMaterializedTree(rootURL, fileManager: fileManager)
            throw CandidateVerifierMaterializerV1Error.materializationFailed
        }
    }

    private static func materializeFullTree(
        rootURL: URL,
        registeredRepository: RepoRoot,
        baselineCommit: String,
        patchURL: URL,
        entriesByPath: [String: CandidateVerifierEntryV1],
        deletedPaths: Set<String>,
        fileManager: FileManager,
    ) throws {
        guard let registeredRemote = registeredRepository.normalizedRemoteIdentity,
              !registeredRemote.isEmpty,
              registeredRepository.defaultBranch?.isEmpty == false else {
            throw CandidateVerifierMaterializerV1Error.repositoryUnavailable
        }
        let sourceURL = URL(fileURLWithPath: registeredRepository.path).resolvingSymlinksInPath().standardizedFileURL
        guard sourceURL.path.hasPrefix("/"),
              (try? fileManager.attributesOfItem(atPath: sourceURL.path)[.type] as? FileAttributeType) == .typeDirectory,
              (try? fileManager.destinationOfSymbolicLink(atPath: sourceURL.path)) == nil else {
            throw CandidateVerifierMaterializerV1Error.repositoryUnavailable
        }

        do {
            let rootReadback = try runGit(["-C", sourceURL.path, "rev-parse", "--show-toplevel"])
            let reportedRoot = String(data: rootReadback.standardOutput, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines)
            guard rootReadback.exitStatus == 0,
                  let reportedRoot,
                  URL(fileURLWithPath: reportedRoot).resolvingSymlinksInPath().standardizedFileURL.path == sourceURL.path else {
                throw CandidateVerifierMaterializerV1Error.repositoryPathMismatch
            }
            let remoteReadback = try runGit(["-C", sourceURL.path, "config", "--local", "--get", "remote.origin.url"])
            guard remoteReadback.exitStatus == 0,
                  let actualRemote = String(data: remoteReadback.standardOutput, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
                  DesktopStore.normalizeRemoteIdentity(actualRemote) == registeredRemote else {
                throw CandidateVerifierMaterializerV1Error.repositoryRemoteMismatch
            }
            let baselineExists = try runGit(["-C", sourceURL.path, "cat-file", "-e", "\(baselineCommit)^{commit}"])
            guard baselineExists.exitStatus == 0 else { throw CandidateVerifierMaterializerV1Error.baselineUnavailable }

            try fileManager.createDirectory(at: rootURL, withIntermediateDirectories: false)
            try fileManager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: rootURL.path)
            let clone = try runGit(["clone", "--local", "--no-hardlinks", "--no-checkout", "--", sourceURL.path, rootURL.path])
            guard clone.exitStatus == 0 else { throw CandidateVerifierMaterializerV1Error.repositoryCloneFailed }
            let baselineTree = try readTree(["-C", rootURL.path, "ls-tree", "-r", "-l", "-z", "--full-tree", baselineCommit])
            try validateTree(baselineTree)
            let checkout = try runGit(["-C", rootURL.path, "-c", "core.autocrlf=false", "checkout", "--detach", baselineCommit])
            guard checkout.exitStatus == 0 else { throw CandidateVerifierMaterializerV1Error.baselineUnavailable }
            try verifyCheckoutFiles(rootURL, tree: baselineTree)

            let patchPaths = try readPatchPaths(patchURL, repositoryURL: rootURL)
            let expectedChangedPaths = Set(entriesByPath.keys).union(deletedPaths)
            guard patchPaths == expectedChangedPaths else { throw CandidateVerifierMaterializerV1Error.patchFileSetMismatch }
            let checked = try runGit(["-C", rootURL.path, "apply", "--check", "--index", "--binary", patchURL.path])
            guard checked.exitStatus == 0 else { throw CandidateVerifierMaterializerV1Error.patchApplyRejected }
            let applied = try runGit(["-C", rootURL.path, "apply", "--index", "--binary", patchURL.path])
            guard applied.exitStatus == 0 else { throw CandidateVerifierMaterializerV1Error.patchApplyRejected }

            let stagedPaths = try readStagedPaths(rootURL, baselineCommit: baselineCommit)
            let unstaged = try runGit(["-C", rootURL.path, "diff", "--name-only", "-z", "--no-renames"])
            let untracked = try runGit(["-C", rootURL.path, "ls-files", "--others", "--exclude-standard", "-z"])
            guard stagedPaths == expectedChangedPaths,
                  unstaged.exitStatus == 0, unstaged.standardOutput.isEmpty,
                  untracked.exitStatus == 0, untracked.standardOutput.isEmpty else {
                throw CandidateVerifierMaterializerV1Error.materializedDiffMismatch
            }
            let candidateTree = try readIndexTree(rootURL)
            try validateTree(candidateTree)
            guard Set(candidateTree.keys) == Set(baselineTree.keys).subtracting(deletedPaths).union(entriesByPath.keys) else {
                throw CandidateVerifierMaterializerV1Error.outputTreeMismatch
            }
            for path in baselineTree.keys where !expectedChangedPaths.contains(path) {
                guard candidateTree[path] == baselineTree[path] else { throw CandidateVerifierMaterializerV1Error.outputTreeMismatch }
            }

            for path in deletedPaths {
                let destination = try safeDestination(path, under: rootURL)
                guard !fileManager.fileExists(atPath: destination.path), candidateTree[path] == nil else {
                    throw CandidateVerifierMaterializerV1Error.outputTreeMismatch
                }
            }
            for (path, entry) in entriesByPath {
                let destination = try safeDestination(path, under: rootURL)
                guard let treeEntry = candidateTree[path],
                      treeEntry.mode == "100644" || treeEntry.mode == "100755",
                      !isSymlink(destination, fileManager: fileManager),
                      let attributes = try? fileManager.attributesOfItem(atPath: destination.path),
                      attributes[.type] as? FileAttributeType == .typeRegular,
                      let bytes = try? Data(contentsOf: destination),
                      bytes == entry.bytes else {
                    throw CandidateVerifierMaterializerV1Error.outputTreeMismatch
                }
            }
            for (path, treeEntry) in candidateTree {
                let destination = try safeDestination(path, under: rootURL)
                guard treeEntry.mode == "100644" || treeEntry.mode == "100755",
                      !isSymlink(destination, fileManager: fileManager) else {
                    throw CandidateVerifierMaterializerV1Error.outputTreeMismatch
                }
                try fileManager.setAttributes([.posixPermissions: treeEntry.mode == "100755" ? 0o500 : 0o400], ofItemAtPath: destination.path)
            }
            try verifyCheckoutFiles(rootURL, tree: candidateTree)
            let gitMetadata = rootURL.appendingPathComponent(".git", isDirectory: true)
            guard fileManager.fileExists(atPath: gitMetadata.path) else { throw CandidateVerifierMaterializerV1Error.materializationFailed }
            try fileManager.removeItem(at: gitMetadata)
            try setTreeReadonly(rootURL, fileManager: fileManager)
        } catch let error as CandidateVerifierMaterializerV1Error {
            try? disposeMaterializedTree(rootURL, fileManager: fileManager)
            throw error
        } catch {
            try? disposeMaterializedTree(rootURL, fileManager: fileManager)
            throw CandidateVerifierMaterializerV1Error.materializationFailed
        }
    }

    private struct TreeEntry: Equatable {
        let mode: String
        let objectId: String
        var byteLength: Int? = nil

        static func == (lhs: Self, rhs: Self) -> Bool {
            lhs.mode == rhs.mode && lhs.objectId == rhs.objectId
        }
    }

    private static func readTree(_ arguments: [String]) throws -> [String: TreeEntry] {
        let result = try runGit(arguments)
        guard result.exitStatus == 0 else { throw CandidateVerifierMaterializerV1Error.baselineUnavailable }
        var tree: [String: TreeEntry] = [:]
        var totalBytes = 0
        for record in result.standardOutput.split(separator: 0, omittingEmptySubsequences: true) {
            guard let tab = record.firstIndex(of: 9),
                  let metadata = String(data: record[..<tab], encoding: .utf8),
                  let path = String(data: record[record.index(after: tab)...], encoding: .utf8) else {
                throw CandidateVerifierMaterializerV1Error.baselineTreeUnsupported
            }
            let fields = metadata.split(separator: " ")
            guard fields.count == 4,
                  fields[3] != "-",
                  let byteLength = Int(fields[3]), byteLength >= 0,
                  byteLength <= maxBaselineTreeBytes - totalBytes,
                  tree[path] == nil else { throw CandidateVerifierMaterializerV1Error.baselineTreeUnsupported }
            totalBytes += byteLength
            tree[path] = TreeEntry(mode: String(fields[0]), objectId: String(fields[2]), byteLength: byteLength)
        }
        return tree
    }

    private static func validateTree(_ tree: [String: TreeEntry]) throws {
        guard tree.count <= 100_000 else { throw CandidateVerifierMaterializerV1Error.baselineTreeUnsupported }
        for (path, entry) in tree {
            guard isSafeRelativePath(path), (entry.mode == "100644" || entry.mode == "100755") else {
                throw CandidateVerifierMaterializerV1Error.baselineTreeUnsupported
            }
        }
    }

    private static func verifyCheckoutFiles(_ rootURL: URL, tree: [String: TreeEntry]) throws {
        let paths = tree.keys.sorted()
        for start in stride(from: 0, to: paths.count, by: 256) {
            let batch = Array(paths[start..<min(start + 256, paths.count)])
            let result = try runGit(["-C", rootURL.path, "hash-object", "--no-filters", "--"] + batch)
            guard result.exitStatus == 0 else { throw CandidateVerifierMaterializerV1Error.outputTreeMismatch }
            let hashes = String(decoding: result.standardOutput, as: UTF8.self).split(whereSeparator: \.isNewline).map(String.init)
            guard hashes.count == batch.count else { throw CandidateVerifierMaterializerV1Error.outputTreeMismatch }
            for (path, hash) in zip(batch, hashes) {
                guard hash == tree[path]?.objectId else { throw CandidateVerifierMaterializerV1Error.outputTreeMismatch }
            }
        }
    }

    private static func readIndexTree(_ rootURL: URL) throws -> [String: TreeEntry] {
        let result = try runGit(["-C", rootURL.path, "ls-files", "--stage", "-z"])
        guard result.exitStatus == 0 else { throw CandidateVerifierMaterializerV1Error.outputTreeMismatch }
        var tree: [String: TreeEntry] = [:]
        for record in result.standardOutput.split(separator: 0, omittingEmptySubsequences: true) {
            guard let tab = record.firstIndex(of: 9),
                  let metadata = String(data: record[..<tab], encoding: .utf8),
                  let path = String(data: record[record.index(after: tab)...], encoding: .utf8) else {
                throw CandidateVerifierMaterializerV1Error.outputTreeMismatch
            }
            let fields = metadata.split(separator: " ")
            guard fields.count == 3, fields[2] == "0", tree[path] == nil else { throw CandidateVerifierMaterializerV1Error.outputTreeMismatch }
            tree[path] = TreeEntry(mode: String(fields[0]), objectId: String(fields[1]))
        }
        return tree
    }

    private static func readPatchPaths(_ patchURL: URL, repositoryURL: URL) throws -> Set<String> {
        let result = try runGit(["-C", repositoryURL.path, "apply", "--numstat", "-z", "--binary", patchURL.path])
        guard result.exitStatus == 0 else { throw CandidateVerifierMaterializerV1Error.patchScopeMismatch }
        var paths = Set<String>()
        for record in result.standardOutput.split(separator: 0, omittingEmptySubsequences: true) {
            guard let firstTab = record.firstIndex(of: 9),
                  let secondTab = record[record.index(after: firstTab)...].firstIndex(of: 9),
                  let path = String(data: record[record.index(after: secondTab)...], encoding: .utf8),
                  isSafeRelativePath(path), paths.insert(path).inserted else {
                throw CandidateVerifierMaterializerV1Error.patchScopeMismatch
            }
        }
        return paths
    }

    private static func readStagedPaths(_ rootURL: URL, baselineCommit: String) throws -> Set<String> {
        let result = try runGit(["-C", rootURL.path, "-c", "diff.renames=false", "diff", "--cached", "--name-only", "-z", "--no-renames", baselineCommit, "--"])
        guard result.exitStatus == 0 else { throw CandidateVerifierMaterializerV1Error.patchScopeMismatch }
        var paths = Set<String>()
        for record in result.standardOutput.split(separator: 0, omittingEmptySubsequences: true) {
            guard let path = String(data: record, encoding: .utf8), paths.insert(path).inserted else {
                throw CandidateVerifierMaterializerV1Error.patchScopeMismatch
            }
        }
        return paths
    }

    private static func listRegularFiles(_ rootURL: URL, fileManager: FileManager) throws -> [String] {
        guard let enumerator = fileManager.enumerator(at: rootURL, includingPropertiesForKeys: [.isRegularFileKey, .isDirectoryKey, .isSymbolicLinkKey]) else {
            throw CandidateVerifierMaterializerV1Error.outputTreeMismatch
        }
        var paths: [String] = []
        for case let url as URL in enumerator {
            let values = try url.resourceValues(forKeys: [.isRegularFileKey, .isDirectoryKey, .isSymbolicLinkKey])
            guard values.isSymbolicLink != true else { throw CandidateVerifierMaterializerV1Error.outputTreeMismatch }
            if values.isRegularFile == true {
                let canonicalRoot = rootURL.resolvingSymlinksInPath().standardizedFileURL.path
                let canonicalFile = url.resolvingSymlinksInPath().standardizedFileURL.path
                guard canonicalFile.hasPrefix(canonicalRoot + "/") else { throw CandidateVerifierMaterializerV1Error.outputTreeMismatch }
                paths.append(String(canonicalFile.dropFirst(canonicalRoot.count + 1)))
            }
        }
        return paths
    }

    private static func setTreeReadonly(_ rootURL: URL, fileManager: FileManager) throws {
        guard let enumerator = fileManager.enumerator(at: rootURL, includingPropertiesForKeys: [.isRegularFileKey, .isDirectoryKey, .isSymbolicLinkKey]) else {
            throw CandidateVerifierMaterializerV1Error.materializationFailed
        }
        for case let url as URL in enumerator {
            let values = try url.resourceValues(forKeys: [.isRegularFileKey, .isDirectoryKey, .isSymbolicLinkKey])
            guard values.isSymbolicLink != true else { throw CandidateVerifierMaterializerV1Error.outputTreeMismatch }
            if values.isDirectory == true {
                try fileManager.setAttributes([.posixPermissions: 0o500], ofItemAtPath: url.path)
            } else if values.isRegularFile == true {
                let permissions = (try fileManager.attributesOfItem(atPath: url.path)[.posixPermissions] as? NSNumber)?.intValue ?? 0o400
                try fileManager.setAttributes([.posixPermissions: permissions & 0o555], ofItemAtPath: url.path)
            } else {
                throw CandidateVerifierMaterializerV1Error.outputTreeMismatch
            }
        }
    }

    private static func runGit(_ arguments: [String]) throws -> GoalGitCustodyLocalGitCommandResultV1 {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/git")
        process.arguments = ["-c", "credential.helper=", "-c", "core.askPass=/usr/bin/false", "-c", "core.fsmonitor=false", "-c", "core.autocrlf=false"] + arguments
        var environment = ProcessInfo.processInfo.environment
        environment["GIT_OPTIONAL_LOCKS"] = "0"
        environment["GIT_TERMINAL_PROMPT"] = "0"
        environment["GIT_CONFIG_NOSYSTEM"] = "1"
        environment["GIT_CONFIG_GLOBAL"] = "/dev/null"
        environment["GIT_ASKPASS"] = "/usr/bin/false"
        for key in ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_TRACE", "GIT_TRACE_SETUP", "GIT_TRACE_PACKET", "GIT_CURL_VERBOSE"] { environment.removeValue(forKey: key) }
        process.environment = environment
        let output = Pipe()
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        process.standardInput = FileHandle.nullDevice
        try process.run()
        let bytes = output.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        return GoalGitCustodyLocalGitCommandResultV1(exitStatus: process.terminationStatus, standardOutput: bytes)
    }

    fileprivate static func disposeMaterializedTree(_ rootURL: URL, fileManager: FileManager = .default) throws {
        guard rootURL.lastPathComponent.hasPrefix("candidate-verifier-"),
              rootURL.resolvingSymlinksInPath().standardizedFileURL.path == rootURL.standardizedFileURL.path,
              !isSymlink(rootURL, fileManager: fileManager),
              fileManager.fileExists(atPath: rootURL.path) else { return }
        try fileManager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: rootURL.path)
        guard let enumerator = fileManager.enumerator(at: rootURL, includingPropertiesForKeys: [.isRegularFileKey, .isDirectoryKey, .isSymbolicLinkKey]) else {
            throw CandidateVerifierMaterializerV1Error.materializationFailed
        }
        for case let url as URL in enumerator {
            let values = try url.resourceValues(forKeys: [.isRegularFileKey, .isDirectoryKey, .isSymbolicLinkKey])
            if values.isSymbolicLink == true { continue }
            if values.isDirectory == true {
                try fileManager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: url.path)
            } else if values.isRegularFile == true {
                try fileManager.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
            }
        }
        try fileManager.removeItem(at: rootURL)
    }

    private static func isSafeRelativePath(_ path: String) -> Bool {
        guard !path.isEmpty,
              path == path.precomposedStringWithCanonicalMapping,
              path == path.trimmingCharacters(in: .whitespacesAndNewlines),
              path.utf8.count <= 512,
              !path.contains("\n"),
              !path.contains("\r"),
              !path.hasPrefix("/"),
              !path.contains("\\"),
              !path.contains("\0"),
              path != ".git",
              !path.hasPrefix(".git/") else { return false }
        let parts = path.split(separator: "/", omittingEmptySubsequences: false)
        return parts.allSatisfy { !$0.isEmpty && $0 != "." && $0 != ".." }
    }

    private static func safeDestination(_ path: String, under root: URL) throws -> URL {
        guard isSafeRelativePath(path) else { throw CandidateVerifierMaterializerV1Error.invalidPath }
        let destination = root.appendingPathComponent(path).standardizedFileURL
        guard destination.path == root.appendingPathComponent(path).standardizedFileURL.path,
              destination.path.hasPrefix(root.path + "/") else {
            throw CandidateVerifierMaterializerV1Error.invalidPath
        }
        return destination
    }

    private static func createPrivateDirectory(_ url: URL, fileManager: FileManager) throws {
        guard url.isFileURL, url.path.hasPrefix("/"), !url.path.contains("\0") else {
            throw CandidateVerifierMaterializerV1Error.materializationFailed
        }
        try fileManager.createDirectory(at: url, withIntermediateDirectories: false)
        try fileManager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: url.path)
    }

    private static func createPrivateParent(_ url: URL, rootURL: URL, fileManager: FileManager) throws {
        guard url.path.hasPrefix(rootURL.path + "/") || url.path == rootURL.path else {
            throw CandidateVerifierMaterializerV1Error.invalidPath
        }
        if url.path == rootURL.path { return }
        if !fileManager.fileExists(atPath: url.path) {
            let parent = url.deletingLastPathComponent()
            try createPrivateParent(parent, rootURL: rootURL, fileManager: fileManager)
            try fileManager.createDirectory(at: url, withIntermediateDirectories: false)
            try fileManager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: url.path)
        }
        guard !isSymlink(url, fileManager: fileManager),
              (try? fileManager.attributesOfItem(atPath: url.path)[.type] as? FileAttributeType) == .typeDirectory else {
            throw CandidateVerifierMaterializerV1Error.materializationFailed
        }
    }

    private static func isSymlink(_ url: URL, fileManager: FileManager) -> Bool {
        (try? fileManager.destinationOfSymbolicLink(atPath: url.path)) != nil
    }
}
