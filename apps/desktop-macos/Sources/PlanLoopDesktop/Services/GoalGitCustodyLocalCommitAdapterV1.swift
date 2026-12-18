import CryptoKit
import Darwin
import Foundation

/// Minimal process-memory projection accepted by the local commit adapter.
/// Production callers pass the value returned by the authenticated Cloud
/// current-readback router; tests use a fixed fixture implementation.
protocol GoalGitCustodyLocalCommitPermitV1: Sendable {
    var terminalContextKey: String { get }
    var state: String { get }
    var baselineCommit: String { get }
    var expectedCommitTreeOid: String { get }
    var candidateContentDigest: String { get }
    var changedPathsDigest: String { get }
    var jobId: String { get }
    var executionRunId: String { get }
    var writerLeaseId: String { get }
    var writerEpoch: Int { get }
    var writerFencingToken: Int { get }
    func isFresh(at now: Date) -> Bool
}

extension GoalGitCustodyCommitActionAdmissionV1: GoalGitCustodyLocalCommitPermitV1 {}

enum GoalGitCustodyLocalCommitAdapterV1Error: Error, Equatable {
    case admissionUnavailable
    case identityMismatch
    case worktreeUnavailable
    case worktreeIdentityMismatch
    case worktreeNotCleanlyScoped
    case candidateBytesMismatch
    case expectedCommitTreeMismatch
    case gitCommandFailed
    case commitReadbackMismatch
}

protocol GoalGitCustodyLocalGitCommandRunningV1: Sendable {
    func run(arguments: [String]) throws -> GoalGitCustodyLocalGitCommandResultV1
    func run(arguments: [String], indexFilePath: String?) throws -> GoalGitCustodyLocalGitCommandResultV1
}

extension GoalGitCustodyLocalGitCommandRunningV1 {
    func run(arguments: [String], indexFilePath: String?) throws -> GoalGitCustodyLocalGitCommandResultV1 {
        guard indexFilePath == nil else { throw GoalGitCustodyLocalCommitAdapterV1Error.gitCommandFailed }
        return try run(arguments: arguments)
    }
}

struct GoalGitCustodyLocalGitCommandResultV1: Sendable {
    let exitStatus: Int32
    let standardOutput: Data
}

struct GoalGitCustodyLocalGitProcessRunnerV1: GoalGitCustodyLocalGitCommandRunningV1 {
    func run(arguments: [String]) throws -> GoalGitCustodyLocalGitCommandResultV1 {
        try run(arguments: arguments, indexFilePath: nil)
    }

    func run(arguments: [String], indexFilePath: String?) throws -> GoalGitCustodyLocalGitCommandResultV1 {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/git")
        process.arguments = [
            "-c", "credential.helper=",
            "-c", "core.askPass=/usr/bin/false",
            "-c", "core.fsmonitor=false",
        ] + arguments

        var environment = ProcessInfo.processInfo.environment
        environment["GIT_OPTIONAL_LOCKS"] = "0"
        environment["GIT_TERMINAL_PROMPT"] = "0"
        environment["GIT_CONFIG_NOSYSTEM"] = "1"
        environment["GIT_CONFIG_GLOBAL"] = "/dev/null"
        environment["GIT_ASKPASS"] = "/usr/bin/false"
        environment["SSH_ASKPASS"] = "/usr/bin/false"
        environment["GIT_SSH_COMMAND"] = "/usr/bin/ssh -F /dev/null -o BatchMode=yes -o IdentityAgent=none -o IdentitiesOnly=yes -o PubkeyAuthentication=no -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no -o GSSAPIAuthentication=no"
        for key in Array(environment.keys) where key.hasPrefix("GIT_CONFIG_") && key != "GIT_CONFIG_NOSYSTEM" && key != "GIT_CONFIG_GLOBAL" {
            environment.removeValue(forKey: key)
        }
        for key in ["GIT_TRACE", "GIT_TRACE_SETUP", "GIT_TRACE_PACKET", "GIT_CURL_VERBOSE"] {
            environment.removeValue(forKey: key)
        }
        for key in ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"] {
            environment.removeValue(forKey: key)
        }
        if let indexFilePath {
            environment["GIT_INDEX_FILE"] = indexFilePath
        }
        process.environment = environment

        let output = Pipe()
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        let buffer = GoalGitCustodyLocalOutputBufferV1()
        let readFinished = DispatchGroup()
        readFinished.enter()
        DispatchQueue.global(qos: .utility).async {
            buffer.set(output.fileHandleForReading.readDataToEndOfFile())
            readFinished.leave()
        }
        do {
            try process.run()
        } catch {
            output.fileHandleForWriting.closeFile()
            readFinished.wait()
            throw GoalGitCustodyLocalCommitAdapterV1Error.gitCommandFailed
        }
        process.waitUntilExit()
        output.fileHandleForWriting.closeFile()
        readFinished.wait()
        return GoalGitCustodyLocalGitCommandResultV1(
            exitStatus: process.terminationStatus,
            standardOutput: buffer.get(),
        )
    }
}

private final class GoalGitCustodyLocalOutputBufferV1: @unchecked Sendable {
    private let lock = NSLock()
    private var value = Data()

    func set(_ data: Data) {
        lock.lock()
        value = data
        lock.unlock()
    }

    func get() -> Data {
        lock.lock()
        defer { lock.unlock() }
        return value
    }
}

/// Performs one exact local commit in the retained linked Goal worktree.
/// It stages only PM/E1 accepted paths, never touches the canonical branch,
/// never pushes, and returns a fresh bounded Git readback for the existing
/// post-commit facts producer. The caller must acquire this permit immediately
/// before invoking the adapter and then sign/submit only the returned facts.
enum GoalGitCustodyLocalCommitAdapterV1 {
    /// Companion reports a short branch name. Compare its exact canonical
    /// heads ref against Git's full symbolic-ref output.
    private static func canonicalBranchRef(_ value: String?) -> String? {
        guard let value, !value.hasPrefix("refs/") || value.hasPrefix("refs/heads/") else { return nil }
        let ref = value.hasPrefix("refs/heads/") ? value : "refs/heads/" + value
        guard ref.range(of: "^refs/heads/[A-Za-z0-9._/-]{1,240}$", options: .regularExpression) != nil,
              !ref.contains(".."), !ref.contains("//"), !ref.hasSuffix("/"), !ref.hasSuffix(".lock") else { return nil }
        return ref
    }

    private static let maximumFiles = 2_048
    private static let maximumBytes = 32 * 1024 * 1024
    private static let maximumPatchBytes = 32 * 1024 * 1024
    private static let commitPattern = "^(?:[a-f0-9]{40}|[a-f0-9]{64})$"
    private static let digestPattern = "^[a-f0-9]{64}$"

    static func terminalWorktreeRef(_ context: DesktopVerifiedTerminalExecutionContext) -> String? {
        guard let branch = context.workspaceObservation?.branchRef else { return nil }
        if branch == "codex/planloop-run-\(context.executionRunId)" {
            return "refs/heads/\(branch)"
        }
        guard branch.range(of: "^refs/heads/[A-Za-z0-9._/-]{1,240}$", options: .regularExpression) != nil,
              !branch.contains("..") else { return nil }
        return branch
    }

    /// Replays the exact accepted candidate into a private temporary Git index
    /// based on the accepted baseline tree. The repository's real index is
    /// only observed and must remain empty; no commit or network command runs.
    static func deriveExpectedCommitTreeOid(
        registeredRepository: RepoRoot,
        managedWorkspacesRoot: URL,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
        acceptedCandidate: AcceptedCandidateEscrowLocalCandidateV1,
        commandRunner: any GoalGitCustodyLocalGitCommandRunningV1 = GoalGitCustodyLocalGitProcessRunnerV1(),
    ) throws -> String {
        guard terminalContext.isValid,
              let workspaceIdentity = terminalContext.workspaceObservation?.workspaceIdentity,
               let expectedBranchRef = canonicalBranchRef(terminalContext.workspaceObservation?.branchRef),
               let exactWorktreeBranchRef = terminalWorktreeRef(terminalContext),
               expectedBranchRef == exactWorktreeBranchRef,
              terminalContext.workspaceObservation?.worktreeState == "DIRTY",
              terminalContext.workspaceObservation?.indexState == "EMPTY",
              terminalContext.candidateContentDigest?.caseInsensitiveCompare(acceptedCandidate.candidateContentDigest) == .orderedSame,
              acceptedCandidate.candidateContentDigest.range(of: digestPattern, options: .regularExpression) != nil,
              acceptedCandidate.acceptedDiffSha256.range(of: digestPattern, options: .regularExpression) != nil,
              acceptedCandidate.changedPathsDigest.caseInsensitiveCompare(terminalContext.changedPathsDigest) == .orderedSame,
              acceptedCandidate.changedPaths.count > 0,
              acceptedCandidate.changedPaths.count <= maximumFiles,
              acceptedCandidate.changedPaths == acceptedCandidate.files.map(\.path),
              Set(acceptedCandidate.changedPaths).count == acceptedCandidate.changedPaths.count,
              acceptedCandidate.changedPaths.allSatisfy(isSafeRelativePath) else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.identityMismatch
        }

        let canonicalRoot = try canonicalDirectory(registeredRepository.path)
        guard let expectedRemote = registeredRepository.normalizedRemoteIdentity,
              DesktopStore.normalizeRemoteIdentity(expectedRemote) == expectedRemote,
              let defaultBranch = registeredRepository.defaultBranch,
              !defaultBranch.isEmpty,
              let canonicalRemote = try? outputString(
                ["-C", canonicalRoot.path, "config", "--local", "--get", "remote.origin.url"],
                runner: commandRunner,
            ),
              DesktopStore.normalizeRemoteIdentity(canonicalRemote) == expectedRemote else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.identityMismatch
        }
        let worktree = try resolveExactManagedWorktree(
            root: managedWorkspacesRoot,
            identity: workspaceIdentity,
            registeredRepository: canonicalRoot,
            commandRunner: commandRunner,
        )
        let baseline = terminalContext.expectedHead.lowercased()
        guard try commitID(["-C", worktree.path, "rev-parse", "--verify", "HEAD^{commit}"], runner: commandRunner)
                .caseInsensitiveCompare(baseline) == .orderedSame,
              try outputString(["-C", worktree.path, "symbolic-ref", "--quiet", "HEAD"], runner: commandRunner) == expectedBranchRef,
              try emptyIndex(worktree, runner: commandRunner),
              try statusPaths(worktree, runner: commandRunner) == Set(acceptedCandidate.changedPaths) else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.worktreeNotCleanlyScoped
        }

        let paths = acceptedCandidate.changedPaths
        let pathspecs = paths.map { ":(literal)\($0)" }
        var binaryPatch = try run(
            ["-C", worktree.path, "-c", "core.fsmonitor=false", "-c", "diff.external=",
             "diff", "--binary", "--no-ext-diff", "--no-renames", baseline, "--"] + pathspecs,
            runner: commandRunner,
        )
        defer { binaryPatch.resetBytes(in: 0..<binaryPatch.count) }
        guard !binaryPatch.isEmpty,
              binaryPatch.count <= maximumPatchBytes,
              sha256(binaryPatch).caseInsensitiveCompare(acceptedCandidate.acceptedDiffSha256) == .orderedSame else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.candidateBytesMismatch
        }

        var files = try readCandidateFiles(
            root: worktree,
            baselineCommit: baseline,
            candidate: acceptedCandidate,
            commandRunner: commandRunner,
        )
        defer { for index in files.indices { files[index].bytes.resetBytes(in: 0..<files[index].bytes.count) } }
        let digest = try ProviderContractV11.candidateContentIdentityV1Digest(
            baselineCommit: baseline,
            binaryPatch: binaryPatch,
            files: files.map { ($0.path, $0.bytes) },
        )
        guard digest.caseInsensitiveCompare(acceptedCandidate.candidateContentDigest) == .orderedSame,
              try AcceptedCandidateEscrowLocalReadbackV1.changedPathsPayloadDigest(paths)
                .caseInsensitiveCompare(acceptedCandidate.changedPathsDigest) == .orderedSame else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.candidateBytesMismatch
        }

        let scratchRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("planloop-expected-tree-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: scratchRoot, withIntermediateDirectories: false)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: scratchRoot.path)
        defer { try? FileManager.default.removeItem(at: scratchRoot) }
        let scratchIndex = scratchRoot.appendingPathComponent("index", isDirectory: false)
        let scratchIndexPath = scratchIndex.path
        try requireSuccess(["-C", worktree.path, "read-tree", baseline], runner: commandRunner, indexFilePath: scratchIndexPath)
        try requireSuccess(["-C", worktree.path, "add", "--all", "--"] + pathspecs, runner: commandRunner, indexFilePath: scratchIndexPath)
        let stagedPaths = try outputPaths(
            ["-C", worktree.path, "diff", "--cached", "--name-only", "-z", "--no-renames", baseline, "--"] + pathspecs,
            runner: commandRunner,
            indexFilePath: scratchIndexPath,
        )
        var stagedPatch = try run(
            ["-C", worktree.path, "-c", "core.fsmonitor=false", "-c", "diff.external=",
             "diff", "--cached", "--binary", "--no-ext-diff", "--no-renames", baseline, "--"] + pathspecs,
            runner: commandRunner,
            indexFilePath: scratchIndexPath,
        )
        defer { stagedPatch.resetBytes(in: 0..<stagedPatch.count) }
        guard Set(stagedPaths) == Set(paths), stagedPaths.count == paths.count,
              stagedPatch == binaryPatch,
              try run(["-C", worktree.path, "diff", "--quiet"], runner: commandRunner, indexFilePath: scratchIndexPath).isEmpty else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.candidateBytesMismatch
        }
        let treeData = try run(["-C", worktree.path, "write-tree"], runner: commandRunner, indexFilePath: scratchIndexPath)
        guard let treeText = String(data: treeData, encoding: .utf8) else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.gitCommandFailed
        }
        let tree = treeText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard tree.range(of: commitPattern, options: .regularExpression) != nil,
              try emptyIndex(worktree, runner: commandRunner),
              try statusPaths(worktree, runner: commandRunner) == Set(paths) else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.worktreeNotCleanlyScoped
        }
        return tree
    }

    static func commitExactCandidate(
        registeredRepository: RepoRoot,
        managedWorkspacesRoot: URL,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
        permit: any GoalGitCustodyLocalCommitPermitV1,
        acceptedCandidate: AcceptedCandidateEscrowLocalCandidateV1,
        now: @Sendable () -> Date = { Date() },
        commandRunner: any GoalGitCustodyLocalGitCommandRunningV1 = GoalGitCustodyLocalGitProcessRunnerV1(),
    ) throws -> GoalGitCustodyPostCommitReadbackV1 {
        guard terminalContext.isValid,
              let workspaceIdentity = terminalContext.workspaceObservation?.workspaceIdentity,
               let expectedBranchRef = canonicalBranchRef(terminalContext.workspaceObservation?.branchRef),
               let exactWorktreeBranchRef = terminalWorktreeRef(terminalContext),
               expectedBranchRef == exactWorktreeBranchRef,
              terminalContext.workspaceObservation?.worktreeState == "DIRTY",
              terminalContext.workspaceObservation?.indexState == "EMPTY",
              permit.isFresh(at: now()),
              permit.state == "COMMIT_ELIGIBLE",
              permit.terminalContextKey == terminalContext.key,
              permit.jobId.caseInsensitiveCompare(terminalContext.engineeringExecutionJobId) == .orderedSame,
              permit.executionRunId.caseInsensitiveCompare(terminalContext.executionRunId) == .orderedSame,
              permit.writerLeaseId == terminalContext.writerLeaseId,
              permit.writerEpoch == terminalContext.writerEpoch,
              permit.writerFencingToken == terminalContext.writerFencingToken,
              permit.baselineCommit.caseInsensitiveCompare(terminalContext.expectedHead) == .orderedSame,
              permit.expectedCommitTreeOid.range(of: commitPattern, options: .regularExpression) != nil,
              permit.candidateContentDigest.caseInsensitiveCompare(acceptedCandidate.candidateContentDigest) == .orderedSame,
              permit.candidateContentDigest.caseInsensitiveCompare(terminalContext.candidateContentDigest ?? "") == .orderedSame,
              permit.changedPathsDigest.caseInsensitiveCompare(terminalContext.changedPathsDigest) == .orderedSame,
              acceptedCandidate.changedPathsDigest.caseInsensitiveCompare(terminalContext.changedPathsDigest) == .orderedSame,
              acceptedCandidate.candidateContentDigest.range(of: digestPattern, options: .regularExpression) != nil,
              acceptedCandidate.acceptedDiffSha256.range(of: digestPattern, options: .regularExpression) != nil,
              acceptedCandidate.changedPaths.count > 0,
              acceptedCandidate.changedPaths.count <= maximumFiles,
              acceptedCandidate.changedPaths == acceptedCandidate.files.map(\.path),
              Set(acceptedCandidate.changedPaths).count == acceptedCandidate.changedPaths.count,
              acceptedCandidate.changedPaths.allSatisfy(isSafeRelativePath) else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.identityMismatch
        }

        let canonicalRoot = try canonicalDirectory(registeredRepository.path)
        guard let expectedRemote = registeredRepository.normalizedRemoteIdentity,
              DesktopStore.normalizeRemoteIdentity(expectedRemote) == expectedRemote,
              let defaultBranch = registeredRepository.defaultBranch,
              !defaultBranch.isEmpty,
              let canonicalRemote = try? outputString(
                ["-C", canonicalRoot.path, "config", "--local", "--get", "remote.origin.url"],
                runner: commandRunner,
            ),
              DesktopStore.normalizeRemoteIdentity(canonicalRemote) == expectedRemote else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.identityMismatch
        }
        let worktree = try resolveExactManagedWorktree(
            root: managedWorkspacesRoot,
            identity: workspaceIdentity,
            registeredRepository: canonicalRoot,
            commandRunner: commandRunner,
        )
        let currentHead = try commitID(["-C", worktree.path, "rev-parse", "--verify", "HEAD^{commit}"], runner: commandRunner)
        guard try outputString(["-C", worktree.path, "symbolic-ref", "--quiet", "HEAD"], runner: commandRunner) == expectedBranchRef else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.worktreeNotCleanlyScoped
        }
        if currentHead.caseInsensitiveCompare(permit.baselineCommit) != .orderedSame {
            // Recover the narrow crash window after Git advanced HEAD but
            // before Desktop persisted the post-commit receipt. This path is
            // read-only and succeeds only for the exact one-commit candidate.
            return try readbackExistingCandidateCommit(
                worktree: worktree,
                baselineCommit: permit.baselineCommit,
                expectedCommitTreeOid: permit.expectedCommitTreeOid,
                expectedBranchRef: expectedBranchRef,
                candidate: acceptedCandidate,
                commandRunner: commandRunner,
            )
        }
        guard currentHead.caseInsensitiveCompare(terminalContext.expectedHead) == .orderedSame,
              try emptyIndex(worktree, runner: commandRunner),
              try statusPaths(worktree, runner: commandRunner) == Set(acceptedCandidate.changedPaths) else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.worktreeNotCleanlyScoped
        }

        let paths = acceptedCandidate.changedPaths
        let pathspecs = paths.map { ":(literal)\($0)" }
        var binaryPatch = try run(
            ["-C", worktree.path, "-c", "core.fsmonitor=false", "-c", "diff.external=",
             "diff", "--binary", "--no-ext-diff", "--no-renames", permit.baselineCommit, "--"] + pathspecs,
            runner: commandRunner,
        )
        defer { binaryPatch.resetBytes(in: 0..<binaryPatch.count) }
        guard binaryPatch.count > 0,
              binaryPatch.count <= maximumPatchBytes,
              sha256(binaryPatch).caseInsensitiveCompare(acceptedCandidate.acceptedDiffSha256) == .orderedSame else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.candidateBytesMismatch
        }

        var files = try readCandidateFiles(
            root: worktree,
            baselineCommit: permit.baselineCommit,
            candidate: acceptedCandidate,
            commandRunner: commandRunner,
        )
        defer {
            for index in files.indices {
                // Data is local to this synchronous operation and is zeroed
                // after identity verification; it is never persisted.
                files[index].bytes.resetBytes(in: 0..<files[index].bytes.count)
            }
        }
        let candidateDigest: String
        do {
            candidateDigest = try ProviderContractV11.candidateContentIdentityV1Digest(
                baselineCommit: permit.baselineCommit,
                binaryPatch: binaryPatch,
                files: files.map { ($0.path, $0.bytes) },
            )
        } catch {
            throw GoalGitCustodyLocalCommitAdapterV1Error.candidateBytesMismatch
        }
        guard candidateDigest.caseInsensitiveCompare(acceptedCandidate.candidateContentDigest) == .orderedSame,
              try AcceptedCandidateEscrowLocalReadbackV1.changedPathsPayloadDigest(paths)
                .caseInsensitiveCompare(acceptedCandidate.changedPathsDigest) == .orderedSame else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.candidateBytesMismatch
        }

        // The current index was proven empty. Stage only accepted literal
        // paths, then prove the cached patch is still exactly the accepted
        // candidate before consulting the 15-second Cloud permit again.
        try requireSuccess(["-C", worktree.path, "add", "--all", "--"] + pathspecs, runner: commandRunner)
        var staged = true
        defer {
            if staged {
                _ = try? commandRunner.run(arguments: ["-C", worktree.path, "reset", "--mixed", permit.baselineCommit, "--"] + pathspecs)
            }
        }
        let stagedPaths = try outputPaths(
            ["-C", worktree.path, "diff", "--cached", "--name-only", "-z", "--no-renames", permit.baselineCommit, "--"] + pathspecs,
            runner: commandRunner,
        )
        var stagedPatch = try run(
            ["-C", worktree.path, "-c", "core.fsmonitor=false", "-c", "diff.external=",
             "diff", "--cached", "--binary", "--no-ext-diff", "--no-renames", permit.baselineCommit, "--"] + pathspecs,
            runner: commandRunner,
        )
        defer { stagedPatch.resetBytes(in: 0..<stagedPatch.count) }
        guard Set(stagedPaths) == Set(paths),
              stagedPaths.count == paths.count,
              stagedPatch == binaryPatch,
              try run(["-C", worktree.path, "diff", "--quiet"], runner: commandRunner).isEmpty,
              try statusPaths(worktree, runner: commandRunner) == Set(paths),
              permit.isFresh(at: now()) else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.admissionUnavailable
        }
        let actualTreeOid = try commitID(["-C", worktree.path, "write-tree"], runner: commandRunner)
        guard actualTreeOid.caseInsensitiveCompare(permit.expectedCommitTreeOid) == .orderedSame else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.expectedCommitTreeMismatch
        }

        let authorName = try outputString(["-C", worktree.path, "config", "--get", "user.name"], runner: commandRunner)
        let authorEmail = try outputString(["-C", worktree.path, "config", "--get", "user.email"], runner: commandRunner)
        guard isSafeGitIdentity(authorName), isSafeGitIdentity(authorEmail), permit.isFresh(at: now()) else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.admissionUnavailable
        }
        _ = try commandRunner.run(arguments: [
            "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false",
            "-c", "user.name=\(authorName)", "-c", "user.email=\(authorEmail)",
            "-C", worktree.path, "commit", "--no-verify", "-m", "PlanLoop accepted candidate",
        ])
        let committedHead = try commitID(["-C", worktree.path, "rev-parse", "--verify", "HEAD^{commit}"], runner: commandRunner)
        // Once HEAD moves, never run the pre-commit cleanup path: resetting the
        // index to the baseline after a successful commit would create a new
        // staged delta. Freshness is checked immediately before commit; after
        // invocation the authoritative decision is the exact Git readback.
        guard committedHead.caseInsensitiveCompare(permit.baselineCommit) != .orderedSame else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.gitCommandFailed
        }
        staged = false
        return try makePostCommitReadback(
            worktree: worktree,
            baselineCommit: permit.baselineCommit,
            expectedCommitTreeOid: permit.expectedCommitTreeOid,
            expectedBranchRef: expectedBranchRef,
            expectedPaths: paths,
            changedPathsDigest: acceptedCandidate.changedPathsDigest,
            candidateContentDigest: candidateDigest,
            commandRunner: commandRunner,
        )
    }

    /// Reads the registered default-branch remote for the exact linked Goal
    /// worktree that produced this post-commit receipt. This is read-only and
    /// uses the remote producer's credential-free scratch-repository path.
    static func observeExactPostCommitRemote(
        registeredRepository: RepoRoot,
        managedWorkspacesRoot: URL,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
        readback: GoalGitCustodyPostCommitReadbackV1,
        scratchRoot: URL = FileManager.default.temporaryDirectory,
        commandRunner: any GoalGitCustodyLocalGitCommandRunningV1 = GoalGitCustodyLocalGitProcessRunnerV1(),
    ) throws -> GoalGitCustodyRemoteObservationV1 {
        guard terminalContext.isValid,
              let identity = terminalContext.workspaceObservation?.workspaceIdentity,
               let expectedBranchRef = canonicalBranchRef(terminalContext.workspaceObservation?.branchRef),
               let exactWorktreeBranchRef = terminalWorktreeRef(terminalContext),
               expectedBranchRef == exactWorktreeBranchRef,
              readback.currentHead.caseInsensitiveCompare(readback.committedSha) == .orderedSame,
              readback.canonicalHead.caseInsensitiveCompare(readback.committedSha) == .orderedSame,
              readback.expectedParent.caseInsensitiveCompare(terminalContext.expectedHead) == .orderedSame,
              readback.candidateContentDigest.caseInsensitiveCompare(terminalContext.candidateContentDigest ?? "") == .orderedSame,
              readback.changedPathsDigest.caseInsensitiveCompare(terminalContext.changedPathsDigest) == .orderedSame,
              readback.uniqueCommits == [readback.committedSha.lowercased()],
              readback.indexState == "EMPTY",
              readback.worktreeState == "CLEAN" else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.commitReadbackMismatch
        }

        let canonicalRoot = try canonicalDirectory(registeredRepository.path)
        let worktree = try resolveExactManagedWorktree(
            root: managedWorkspacesRoot,
            identity: identity,
            registeredRepository: canonicalRoot,
            commandRunner: commandRunner,
        )
        guard try outputString(["-C", worktree.path, "symbolic-ref", "--quiet", "HEAD"], runner: commandRunner)
                == expectedBranchRef,
              try commitID(["-C", worktree.path, "rev-parse", "--verify", "HEAD^{commit}"], runner: commandRunner)
                .caseInsensitiveCompare(readback.committedSha) == .orderedSame,
              try emptyIndex(worktree, runner: commandRunner),
              try statusPaths(worktree, runner: commandRunner).isEmpty else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.commitReadbackMismatch
        }

        return try GoalGitCustodyRemoteObservationProducerV1.observe(
            registeredRepository: registeredRepository,
            candidateCommit: readback.committedSha,
            baselineCommit: readback.expectedParent,
            candidateWorktree: worktree,
            scratchRoot: scratchRoot,
        )
    }

    static func resolveExactManagedWorktree(
        root: URL,
        identity: DesktopExecutionOwnerProtocolV2.WorkspaceIdentity,
        registeredRepository: URL,
        commandRunner: any GoalGitCustodyLocalGitCommandRunningV1,
    ) throws -> URL {
        let managedRoot = try canonicalDirectory(root.path)
        let candidates = try FileManager.default.contentsOfDirectory(
            at: managedRoot,
            includingPropertiesForKeys: [.isDirectoryKey, .isSymbolicLinkKey],
            options: [.skipsHiddenFiles],
        ).filter { url in
            guard let values = try? url.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey]),
                  values.isDirectory == true,
                  values.isSymbolicLink != true,
                  url.resolvingSymlinksInPath().standardizedFileURL.path == url.standardizedFileURL.path,
                  pathDigest(url.standardizedFileURL.path) == identity.pathDigest.lowercased(),
                  let attributes = try? FileManager.default.attributesOfItem(atPath: url.path),
                  let device = attributes[.systemNumber] as? NSNumber,
                  let inode = attributes[.systemFileNumber] as? NSNumber,
                  device.stringValue == identity.device,
                  inode.stringValue == identity.inode else { return false }
            return true
        }
        guard candidates.count == 1, let candidate = candidates.first else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.worktreeIdentityMismatch
        }
        let common = try outputString(["-C", registeredRepository.path, "rev-parse", "--path-format=absolute", "--git-common-dir"], runner: commandRunner)
        let candidateCommon = try outputString(["-C", candidate.path, "rev-parse", "--path-format=absolute", "--git-common-dir"], runner: commandRunner)
        guard URL(fileURLWithPath: common).standardizedFileURL.resolvingSymlinksInPath().path
                == URL(fileURLWithPath: candidateCommon).standardizedFileURL.resolvingSymlinksInPath().path else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.worktreeIdentityMismatch
        }
        let list = try outputString(["-C", registeredRepository.path, "worktree", "list", "--porcelain"], runner: commandRunner)
        let canonicalCandidatePath = candidate.resolvingSymlinksInPath().standardizedFileURL.path
        let paths = list.split(whereSeparator: \.isNewline).compactMap { line -> String? in
            guard line.hasPrefix("worktree ") else { return nil }
            return String(line.dropFirst("worktree ".count))
        }
        guard paths.filter({ URL(fileURLWithPath: $0).resolvingSymlinksInPath().standardizedFileURL.path == canonicalCandidatePath }).count == 1 else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.worktreeIdentityMismatch
        }
        return candidate
    }

    private static func readCandidateFiles(
        root: URL,
        baselineCommit: String,
        candidate: AcceptedCandidateEscrowLocalCandidateV1,
        commandRunner: any GoalGitCustodyLocalGitCommandRunningV1,
    ) throws -> [(path: String, bytes: Data)] {
        let rootFD = Darwin.open(root.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard rootFD >= 0 else { throw GoalGitCustodyLocalCommitAdapterV1Error.worktreeUnavailable }
        defer { _ = Darwin.close(rootFD) }
        var result: [(path: String, bytes: Data)] = []
        var totalBytes = 0
        for identity in candidate.files {
            let bytes: Data
            if let localBytes = try readRegularFile(rootFD: rootFD, relativePath: identity.path) {
                bytes = localBytes
            } else {
                guard identity.byteLength == 0,
                      try baselineContainsPath(identity.path, baselineCommit: baselineCommit, root: root, runner: commandRunner) else {
                    throw GoalGitCustodyLocalCommitAdapterV1Error.candidateBytesMismatch
                }
                bytes = Data()
            }
            guard bytes.count == identity.byteLength,
                  bytes.count <= maximumBytes - totalBytes,
                  sha256(bytes).caseInsensitiveCompare(identity.sha256) == .orderedSame else {
                throw GoalGitCustodyLocalCommitAdapterV1Error.candidateBytesMismatch
            }
            totalBytes += bytes.count
            result.append((identity.path, bytes))
        }
        return result
    }

    private static func readRegularFile(rootFD: Int32, relativePath: String) throws -> Data? {
        let components = relativePath.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        guard !components.isEmpty, components.allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." }) else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.candidateBytesMismatch
        }
        var directoryFD = rootFD
        var ownedFDs: [Int32] = []
        defer { ownedFDs.forEach { _ = Darwin.close($0) } }
        for component in components.dropLast() {
            let next = Darwin.openat(directoryFD, component, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
            guard next >= 0 else {
                if errno == ENOENT { return nil }
                throw GoalGitCustodyLocalCommitAdapterV1Error.candidateBytesMismatch
            }
            var info = stat()
            guard fstat(next, &info) == 0, (info.st_mode & S_IFMT) == S_IFDIR, info.st_uid == getuid() else {
                _ = Darwin.close(next)
                throw GoalGitCustodyLocalCommitAdapterV1Error.candidateBytesMismatch
            }
            ownedFDs.append(next)
            directoryFD = next
        }
        let descriptor = Darwin.openat(directoryFD, components.last!, O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
        guard descriptor >= 0 else {
            if errno == ENOENT { return nil }
            throw GoalGitCustodyLocalCommitAdapterV1Error.candidateBytesMismatch
        }
        defer { _ = Darwin.close(descriptor) }
        var before = stat()
        guard fstat(descriptor, &before) == 0,
              (before.st_mode & S_IFMT) == S_IFREG,
              before.st_uid == getuid(),
              before.st_size >= 0,
              before.st_size <= maximumBytes else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.candidateBytesMismatch
        }
        let size = Int(before.st_size)
        var data = Data(count: size)
        var offset = 0
        while offset < size {
            let count = data.withUnsafeMutableBytes { buffer -> Int in
                guard let base = buffer.baseAddress else { return -1 }
                return Darwin.read(descriptor, base.advanced(by: offset), size - offset)
            }
            guard count > 0 else { throw GoalGitCustodyLocalCommitAdapterV1Error.candidateBytesMismatch }
            offset += count
        }
        var after = stat()
        guard fstat(descriptor, &after) == 0,
              before.st_dev == after.st_dev,
              before.st_ino == after.st_ino,
              before.st_size == after.st_size,
              before.st_mtimespec.tv_sec == after.st_mtimespec.tv_sec,
              before.st_mtimespec.tv_nsec == after.st_mtimespec.tv_nsec,
              before.st_ctimespec.tv_sec == after.st_ctimespec.tv_sec,
              before.st_ctimespec.tv_nsec == after.st_ctimespec.tv_nsec else {
            data.resetBytes(in: 0..<data.count)
            throw GoalGitCustodyLocalCommitAdapterV1Error.candidateBytesMismatch
        }
        return data
    }

    private static func baselineContainsPath(
        _ path: String,
        baselineCommit: String,
        root: URL,
        runner: any GoalGitCustodyLocalGitCommandRunningV1,
    ) throws -> Bool {
        let result = try runner.run(arguments: [
            "-C", root.path, "ls-tree", "-r", "-z", baselineCommit, "--", ":(literal)\(path)",
        ])
        guard result.exitStatus == 0 else { throw GoalGitCustodyLocalCommitAdapterV1Error.gitCommandFailed }
        return result.standardOutput.split(separator: 0, omittingEmptySubsequences: true).contains { record in
            guard let separator = record.firstIndex(of: 9) else { return false }
            return String(decoding: record[(separator + 1)...], as: UTF8.self) == path
        }
    }

    private static func makePostCommitReadback(
        worktree: URL,
        baselineCommit: String,
        expectedCommitTreeOid: String,
        expectedBranchRef: String,
        expectedPaths: [String],
        changedPathsDigest: String,
        candidateContentDigest: String,
        commandRunner: any GoalGitCustodyLocalGitCommandRunningV1,
    ) throws -> GoalGitCustodyPostCommitReadbackV1 {
        let head = try commitID(["-C", worktree.path, "rev-parse", "--verify", "HEAD^{commit}"], runner: commandRunner)
        let branchRef = try outputString(["-C", worktree.path, "symbolic-ref", "--quiet", "HEAD"], runner: commandRunner)
        let parentOutput = try outputString(["-C", worktree.path, "show", "-s", "--format=%P", "HEAD"], runner: commandRunner)
        let parents = parentOutput.split(whereSeparator: \.isWhitespace).map(String.init)
        let tree = try commitID(["-C", worktree.path, "rev-parse", "--verify", "HEAD^{tree}"], runner: commandRunner)
        let canonicalAncestors = try commitList(
            ["-C", worktree.path, "rev-list", "--max-count=256", "HEAD"],
            runner: commandRunner,
        )
        let uniqueCommits = try commitList(
            ["-C", worktree.path, "rev-list", "--max-count=2", "HEAD", "^\(baselineCommit)"],
            runner: commandRunner,
        )
        let status = try run(["-C", worktree.path, "status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames"], runner: commandRunner)
        guard tree.caseInsensitiveCompare(expectedCommitTreeOid) == .orderedSame,
              branchRef == expectedBranchRef,
              canonicalAncestors.first == head,
              canonicalAncestors.contains(where: { $0.caseInsensitiveCompare(baselineCommit) == .orderedSame }),
              parents == [baselineCommit.lowercased()],
              uniqueCommits == [head],
              try outputPaths(["-C", worktree.path, "diff-tree", "--no-commit-id", "--name-only", "-r", "-z", "--no-renames", "HEAD"], runner: commandRunner).sorted()
                == expectedPaths.sorted(),
              status.isEmpty,
              try emptyIndex(worktree, runner: commandRunner) else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.commitReadbackMismatch
        }
        return GoalGitCustodyPostCommitReadbackV1(
            currentHead: head,
            canonicalHead: head,
            committedSha: head,
            commitTree: tree,
            expectedParent: baselineCommit.lowercased(),
            canonicalAncestors: canonicalAncestors,
            uniqueCommits: uniqueCommits,
            indexState: "EMPTY",
            worktreeState: "CLEAN",
            worktreeStatusDigest: sha256(status),
            changedPaths: expectedPaths,
            changedPathsDigest: changedPathsDigest.lowercased(),
            candidateContentDigest: candidateContentDigest.lowercased(),
        )
    }

    private static func readbackExistingCandidateCommit(
        worktree: URL,
        baselineCommit: String,
        expectedCommitTreeOid: String,
        expectedBranchRef: String,
        candidate: AcceptedCandidateEscrowLocalCandidateV1,
        commandRunner: any GoalGitCustodyLocalGitCommandRunningV1,
    ) throws -> GoalGitCustodyPostCommitReadbackV1 {
        guard try emptyIndex(worktree, runner: commandRunner),
              try statusPaths(worktree, runner: commandRunner).isEmpty else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.worktreeNotCleanlyScoped
        }
        var binaryPatch = try run(
            ["-C", worktree.path, "-c", "core.fsmonitor=false", "-c", "diff.external=",
             "diff", "--binary", "--no-ext-diff", "--no-renames", baselineCommit, "HEAD", "--"]
                + candidate.changedPaths.map { ":(literal)\($0)" },
            runner: commandRunner,
        )
        defer { binaryPatch.resetBytes(in: 0..<binaryPatch.count) }
        guard binaryPatch.count > 0,
              sha256(binaryPatch).caseInsensitiveCompare(candidate.acceptedDiffSha256) == .orderedSame else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.candidateBytesMismatch
        }
        var files = try readCandidateFiles(
            root: worktree,
            baselineCommit: baselineCommit,
            candidate: candidate,
            commandRunner: commandRunner,
        )
        defer {
            for index in files.indices {
                files[index].bytes.resetBytes(in: 0..<files[index].bytes.count)
            }
        }
        let candidateDigest: String
        do {
            candidateDigest = try ProviderContractV11.candidateContentIdentityV1Digest(
                baselineCommit: baselineCommit,
                binaryPatch: binaryPatch,
                files: files.map { ($0.path, $0.bytes) },
            )
        } catch {
            throw GoalGitCustodyLocalCommitAdapterV1Error.candidateBytesMismatch
        }
        guard candidateDigest.caseInsensitiveCompare(candidate.candidateContentDigest) == .orderedSame,
              try AcceptedCandidateEscrowLocalReadbackV1.changedPathsPayloadDigest(candidate.changedPaths)
                .caseInsensitiveCompare(candidate.changedPathsDigest) == .orderedSame else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.candidateBytesMismatch
        }
        return try makePostCommitReadback(
            worktree: worktree,
            baselineCommit: baselineCommit,
            expectedCommitTreeOid: expectedCommitTreeOid,
            expectedBranchRef: expectedBranchRef,
            expectedPaths: candidate.changedPaths,
            changedPathsDigest: candidate.changedPathsDigest,
            candidateContentDigest: candidateDigest,
            commandRunner: commandRunner,
        )
    }

    static func canonicalDirectory(_ path: String) throws -> URL {
        let url = URL(fileURLWithPath: path).standardizedFileURL
        var isDirectory: ObjCBool = false
        guard url.path == path,
              FileManager.default.fileExists(atPath: url.path, isDirectory: &isDirectory), isDirectory.boolValue,
              url.resolvingSymlinksInPath().standardizedFileURL.path == url.path else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.worktreeUnavailable
        }
        return url
    }

    private static func emptyIndex(_ root: URL, runner: any GoalGitCustodyLocalGitCommandRunningV1) throws -> Bool {
        let result = try runner.run(arguments: ["-C", root.path, "diff", "--cached", "--quiet"])
        return result.exitStatus == 0
    }

    private static func statusPaths(_ root: URL, runner: any GoalGitCustodyLocalGitCommandRunningV1) throws -> Set<String> {
        let status = try run(["-C", root.path, "status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames"], runner: runner)
        var paths = Set<String>()
        for record in status.split(separator: 0, omittingEmptySubsequences: true) {
            let bytes = Array(record)
            guard bytes.count > 3, bytes[2] == 0x20,
                  bytes[0] != 0x52, bytes[1] != 0x52, bytes[0] != 0x43, bytes[1] != 0x43 else {
                throw GoalGitCustodyLocalCommitAdapterV1Error.worktreeNotCleanlyScoped
            }
            let path = String(decoding: bytes.dropFirst(3), as: UTF8.self)
            guard isSafeRelativePath(path), paths.insert(path).inserted else {
                throw GoalGitCustodyLocalCommitAdapterV1Error.worktreeNotCleanlyScoped
            }
        }
        return paths
    }

    private static func outputPaths(
        _ arguments: [String],
        runner: any GoalGitCustodyLocalGitCommandRunningV1,
        indexFilePath: String? = nil,
    ) throws -> [String] {
        let data = try run(arguments, runner: runner, indexFilePath: indexFilePath)
        let paths = data.split(separator: 0, omittingEmptySubsequences: true).map { String(decoding: $0, as: UTF8.self) }
        guard paths.allSatisfy(isSafeRelativePath), Set(paths).count == paths.count else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.gitCommandFailed
        }
        return paths
    }

    private static func commitList(
        _ arguments: [String],
        runner: any GoalGitCustodyLocalGitCommandRunningV1,
    ) throws -> [String] {
        let output = try outputString(arguments, runner: runner)
        let values = output.split(whereSeparator: \.isWhitespace).map { $0.lowercased() }
        guard values.count <= 2, Set(values).count == values.count,
              values.allSatisfy({ $0.range(of: commitPattern, options: .regularExpression) != nil }) else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.commitReadbackMismatch
        }
        return values
    }

    static func commitID(
        _ arguments: [String],
        runner: any GoalGitCustodyLocalGitCommandRunningV1,
    ) throws -> String {
        let value = try outputString(arguments, runner: runner).lowercased()
        guard value.range(of: commitPattern, options: .regularExpression) != nil else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.commitReadbackMismatch
        }
        return value
    }

    static func outputString(
        _ arguments: [String],
        runner: any GoalGitCustodyLocalGitCommandRunningV1,
    ) throws -> String {
        guard let value = String(data: try run(arguments, runner: runner), encoding: .utf8) else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.gitCommandFailed
        }
        return value.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static func rawCommand(
        _ arguments: [String],
        runner: any GoalGitCustodyLocalGitCommandRunningV1,
    ) throws -> GoalGitCustodyLocalGitCommandResultV1 {
        try runner.run(arguments: arguments)
    }

    private static func run(
        _ arguments: [String],
        runner: any GoalGitCustodyLocalGitCommandRunningV1,
        indexFilePath: String? = nil,
    ) throws -> Data {
        let result = try runner.run(arguments: arguments, indexFilePath: indexFilePath)
        guard result.exitStatus == 0 else { throw GoalGitCustodyLocalCommitAdapterV1Error.gitCommandFailed }
        return result.standardOutput
    }

    private static func requireSuccess(
        _ arguments: [String],
        runner: any GoalGitCustodyLocalGitCommandRunningV1,
        indexFilePath: String? = nil,
    ) throws {
        _ = try run(arguments, runner: runner, indexFilePath: indexFilePath)
    }

    private static func pathDigest(_ path: String) -> String {
        SHA256.hash(data: Data(path.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    private static func sha256(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    private static func isSafeGitIdentity(_ value: String) -> Bool {
        !value.isEmpty && value.utf8.count <= 320
            && !value.unicodeScalars.contains(where: { $0.value < 32 || $0.value == 127 })
    }

    private static func isSafeRelativePath(_ path: String) -> Bool {
        guard !path.isEmpty,
              path == path.precomposedStringWithCanonicalMapping,
              path == path.trimmingCharacters(in: .whitespacesAndNewlines),
              path.utf8.count <= 512,
              !path.hasPrefix("/"),
              !path.contains("\\"),
              !path.contains("\0"),
              !path.unicodeScalars.contains(where: { $0.value < 32 || $0.value == 127 }),
              path != ".git",
              !path.hasPrefix(".git/") else { return false }
        return path.split(separator: "/", omittingEmptySubsequences: false).allSatisfy { !$0.isEmpty && $0 != "." && $0 != ".." }
    }
}
