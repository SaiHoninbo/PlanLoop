import Foundation

enum GoalGitCustodyFastForwardPushAdapterV1Error: Error, Equatable {
    case authorityExpired
    case authorityConsumed
    case identityMismatch
    case repositoryMismatch
    case localCommitChanged
    case remoteHeadChanged
    case remoteObservationStale
    case gitCommandFailed
}

/// Narrow projection implemented only by Cloud-verified, process-memory push
/// authority. Production callers must pass CloudVerifiedGoalGitCustodyPushAuthorityV1;
/// the protocol exists so tests can use non-authoritative fixtures.
protocol GoalGitCustodyPushGrantV1: Sendable {
    var authorityId: String { get }
    var remoteIdentity: String { get }
    var ref: String { get }
    var expectedRemoteHead: String { get }
    var commitSha: String { get }
    var commitTree: String { get }
    var expiresAt: String { get }
    func matches(
        receipt: GoalGitCustodyObservationCloudReadback,
        preparedRequest: PreparedGoalGitCustodyObservationRequest,
        facts: GoalGitCustodyObservationV1Facts,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
        now: Date,
    ) -> Bool
}

extension CloudVerifiedGoalGitCustodyPushAuthorityV1: GoalGitCustodyPushGrantV1 {}

struct GoalGitCustodyPushContextV1: Sendable {
    let receipt: GoalGitCustodyObservationCloudReadback
    let preparedRequest: PreparedGoalGitCustodyObservationRequest
    let facts: GoalGitCustodyObservationV1Facts
    let acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback
    let terminalContext: DesktopVerifiedTerminalExecutionContext
}

struct GoalGitCustodyPushResultV1: Equatable, Sendable {
    let authorityId: String
    let remoteIdentity: String
    let ref: String
    let expectedRemoteHead: String
    let pushedCommit: String
    let observedRemoteHeadBeforePush: String
    let completedAt: Date
}

protocol GoalGitCustodyPushGitCommandRunningV1: Sendable {
    func run(arguments: [String], workingDirectory: URL) throws -> GoalGitCustodyLocalGitCommandResultV1
}

struct GoalGitCustodyPushGitProcessRunnerV1: GoalGitCustodyPushGitCommandRunningV1 {
    func run(arguments: [String], workingDirectory: URL) throws -> GoalGitCustodyLocalGitCommandResultV1 {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/git")
        process.currentDirectoryURL = workingDirectory
        process.arguments = arguments
        process.standardOutput = Pipe()
        process.standardError = FileHandle.nullDevice
        var environment = ProcessInfo.processInfo.environment
        for key in Array(environment.keys) where key.hasPrefix("GIT_CONFIG_") || [
            "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR",
            "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES",
            "GIT_TRACE", "GIT_TRACE_SETUP", "GIT_TRACE_PACKET", "GIT_CURL_VERBOSE",
        ].contains(key) {
            environment.removeValue(forKey: key)
        }
        environment["GIT_CONFIG_NOSYSTEM"] = "1"
        environment["GIT_CONFIG_GLOBAL"] = "/dev/null"
        environment["GIT_TERMINAL_PROMPT"] = "0"
        environment["GIT_ASKPASS"] = "/usr/bin/false"
        environment["SSH_ASKPASS"] = "/usr/bin/false"
        process.environment = environment
        do {
            try process.run()
            let output = process.standardOutput as? Pipe
            let data = output?.fileHandleForReading.readDataToEndOfFile() ?? Data()
            process.waitUntilExit()
            return GoalGitCustodyLocalGitCommandResultV1(
                exitStatus: process.terminationStatus,
                standardOutput: data,
            )
        } catch {
            throw GoalGitCustodyFastForwardPushAdapterV1Error.gitCommandFailed
        }
    }
}

/// One-shot process-memory consumption prevents reuse of the same Cloud grant
/// even if a caller retries after an ambiguous Git result. Nothing is persisted.
final class GoalGitCustodyPushAuthorityConsumptionV1: @unchecked Sendable {
    private let lock = NSLock()
    private var consumed = Set<String>()

    func consume(_ authorityId: String, now: Date) throws {
        guard UUID(uuidString: authorityId) != nil else {
            throw GoalGitCustodyFastForwardPushAdapterV1Error.identityMismatch
        }
        lock.lock()
        defer { lock.unlock() }
        guard consumed.insert(authorityId.lowercased()).inserted else {
            throw GoalGitCustodyFastForwardPushAdapterV1Error.authorityConsumed
        }
        _ = now
    }
}

enum GoalGitCustodyFastForwardPushAdapterV1 {
    private static let commitPattern = "^(?:[a-f0-9]{40}|[a-f0-9]{64})$"

    /// Pushes one verified fast-forward commit with an exact expected remote
    /// ref value. The registered repository and Cloud grant bind the destination.
    static func pushExactCommit(
        registeredRepository: RepoRoot,
        managedWorkspacesRoot: URL,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
        postCommit: GoalGitCustodyPostCommitReadbackV1,
        context: GoalGitCustodyPushContextV1,
        grant: any GoalGitCustodyPushGrantV1,
        materialAuthorization: CloudConsumedGoalGitCustodyPushMaterialAuthorizationV1,
        consumption: GoalGitCustodyPushAuthorityConsumptionV1,
        now: @Sendable () -> Date = { Date() },
        remoteObservation: @Sendable () throws -> GoalGitCustodyRemoteObservationV1,
        commandRunner: any GoalGitCustodyPushGitCommandRunningV1 = GoalGitCustodyPushGitProcessRunnerV1(),
    ) throws -> GoalGitCustodyPushResultV1 {
        let instant = now()
        let authorizationIdentity = try GoalGitCustodyPushAuthorizationIdentityV1.derive(
            context: context,
            grant: grant,
            now: instant,
        )
        guard materialAuthorization.authorizes(
            identity: authorizationIdentity,
            goalId: terminalContext.goalId,
            authorityRevision: terminalContext.authorityRevision,
            grant: grant,
            now: instant,
        ) else {
            throw GoalGitCustodyFastForwardPushAdapterV1Error.identityMismatch
        }
        try consumption.consume(grant.authorityId, now: instant)
        try validateExpiry(grant.expiresAt, now: instant)
        guard terminalContext.isValid,
              context.terminalContext == terminalContext,
              context.receipt.state == "COMMITTED",
              context.facts.observation.committedSha?.caseInsensitiveCompare(postCommit.committedSha) == .orderedSame,
              context.facts.observation.currentHead?.caseInsensitiveCompare(postCommit.committedSha) == .orderedSame,
              context.facts.observation.canonicalHead?.caseInsensitiveCompare(postCommit.committedSha) == .orderedSame,
              context.facts.observation.commitTree?.caseInsensitiveCompare(postCommit.commitTree) == .orderedSame,
              postCommit.committedSha.range(of: commitPattern, options: .regularExpression) != nil,
              postCommit.commitTree.range(of: commitPattern, options: .regularExpression) != nil,
              postCommit.expectedParent.caseInsensitiveCompare(terminalContext.expectedHead) == .orderedSame,
              postCommit.expectedParent.caseInsensitiveCompare(terminalContext.canonicalHead) == .orderedSame,
              postCommit.uniqueCommits == [postCommit.committedSha],
              postCommit.indexState == "EMPTY",
              postCommit.worktreeState == "CLEAN",
              grant.matches(
                  receipt: context.receipt,
                  preparedRequest: context.preparedRequest,
                  facts: context.facts,
                  acceptedAuthority: context.acceptedAuthority,
                  terminalContext: terminalContext,
                  now: instant,
              ) else {
            throw GoalGitCustodyFastForwardPushAdapterV1Error.identityMismatch
        }

        try validateRepositoryBinding(
            remoteIdentity: registeredRepository.normalizedRemoteIdentity,
            registeredBranch: registeredRepository.defaultBranch,
            grantRemoteIdentity: grant.remoteIdentity,
            grantRef: grant.ref,
            expectedRemoteHead: grant.expectedRemoteHead,
        )
        try validateLocalCommit(
            actualSha: postCommit.committedSha,
            actualTree: postCommit.commitTree,
            expectedSha: grant.commitSha,
            expectedTree: grant.commitTree,
        )

        guard let workspaceIdentity = terminalContext.workspaceObservation?.workspaceIdentity,
              let expectedBranchRef = GoalGitCustodyLocalCommitAdapterV1.terminalWorktreeRef(terminalContext) else {
            throw GoalGitCustodyFastForwardPushAdapterV1Error.identityMismatch
        }
        let canonicalRoot = try GoalGitCustodyLocalCommitAdapterV1.canonicalDirectory(registeredRepository.path)
        let configuredRemotes = try GoalGitCustodyLocalCommitAdapterV1.outputString(
            ["-C", canonicalRoot.path, "config", "--local", "--get-all", "remote.origin.url"],
            runner: GoalGitCustodyLocalGitProcessRunnerV1(),
        ).split(whereSeparator: \.isNewline).map(String.init)
        let rewriteRules = try GoalGitCustodyLocalCommitAdapterV1.rawCommand(
            ["-C", canonicalRoot.path, "config", "--local", "--get-regexp", #"^url\..*\.insteadof$"#],
            runner: GoalGitCustodyLocalGitProcessRunnerV1(),
        )
        guard configuredRemotes.count == 1,
              GoalGitCustodyRemoteObservationProducerV1.isCredentialFreeRemote(configuredRemotes[0]),
              DesktopStore.normalizeRemoteIdentity(configuredRemotes[0]) == grant.remoteIdentity,
              rewriteRules.exitStatus == 1,
              rewriteRules.standardOutput.isEmpty else {
            throw GoalGitCustodyFastForwardPushAdapterV1Error.repositoryMismatch
        }
        let refCheck = try GoalGitCustodyLocalCommitAdapterV1.rawCommand(
            ["-C", canonicalRoot.path, "check-ref-format", grant.ref],
            runner: GoalGitCustodyLocalGitProcessRunnerV1(),
        )
        guard refCheck.exitStatus == 0 else {
            throw GoalGitCustodyFastForwardPushAdapterV1Error.repositoryMismatch
        }
        let worktree = try GoalGitCustodyLocalCommitAdapterV1.resolveExactManagedWorktree(
            root: managedWorkspacesRoot,
            identity: workspaceIdentity,
            registeredRepository: canonicalRoot,
            commandRunner: GoalGitCustodyLocalGitProcessRunnerV1(),
        )
        guard try GoalGitCustodyLocalCommitAdapterV1.outputString(
            ["-C", worktree.path, "symbolic-ref", "--quiet", "HEAD"],
            runner: GoalGitCustodyLocalGitProcessRunnerV1(),
        ) == expectedBranchRef else {
            throw GoalGitCustodyFastForwardPushAdapterV1Error.identityMismatch
        }
        let worktreeRemoteURLs = try GoalGitCustodyLocalCommitAdapterV1.outputString(
            ["-C", worktree.path, "config", "--local", "--get-all", "remote.origin.url"],
            runner: GoalGitCustodyLocalGitProcessRunnerV1(),
        ).split(whereSeparator: \.isNewline).map(String.init)
        let worktreePushURLs = try GoalGitCustodyLocalCommitAdapterV1.rawCommand(
            ["-C", worktree.path, "config", "--local", "--get-all", "remote.origin.pushurl"],
            runner: GoalGitCustodyLocalGitProcessRunnerV1(),
        )
        let worktreeRewriteRules = try GoalGitCustodyLocalCommitAdapterV1.rawCommand(
            ["-C", worktree.path, "config", "--local", "--get-regexp", #"^url\..*\.insteadof$"#],
            runner: GoalGitCustodyLocalGitProcessRunnerV1(),
        )
        guard worktreeRemoteURLs.count == 1,
              GoalGitCustodyRemoteObservationProducerV1.isCredentialFreeRemote(worktreeRemoteURLs[0]),
              DesktopStore.normalizeRemoteIdentity(worktreeRemoteURLs[0]) == grant.remoteIdentity,
              worktreePushURLs.exitStatus == 1,
              worktreePushURLs.standardOutput.isEmpty,
              worktreeRewriteRules.exitStatus == 1,
              worktreeRewriteRules.standardOutput.isEmpty else {
            throw GoalGitCustodyFastForwardPushAdapterV1Error.repositoryMismatch
        }
        let localHead = try GoalGitCustodyLocalCommitAdapterV1.commitID(
            ["-C", worktree.path, "rev-parse", "--verify", "HEAD^{commit}"],
            runner: GoalGitCustodyLocalGitProcessRunnerV1(),
        )
        let localTree = try GoalGitCustodyLocalCommitAdapterV1.commitID(
            ["-C", worktree.path, "rev-parse", "--verify", "HEAD^{tree}"],
            runner: GoalGitCustodyLocalGitProcessRunnerV1(),
        )
        try validateLocalCommit(actualSha: localHead, actualTree: localTree, expectedSha: grant.commitSha, expectedTree: grant.commitTree)

        // Re-sample authority time after the awaited remote observation. A
        // grant that expires during local checks or observation must never
        // reach the Git process.
        let observed = try executeAuthorizedPushAfterFreshRemoteObservation(
            grant: grant,
            now: now,
            remoteObservation: remoteObservation,
            executePush: { _, pushInstant in
                guard materialAuthorization.authorizes(
                    identity: authorizationIdentity,
                    goalId: terminalContext.goalId,
                    authorityRevision: terminalContext.authorityRevision,
                    grant: grant,
                    now: pushInstant,
                ) else {
                    throw GoalGitCustodyFastForwardPushAdapterV1Error.authorityExpired
                }
                try executeExactPush(
                    commitSha: grant.commitSha,
                    ref: grant.ref,
                    expectedRemoteHead: grant.expectedRemoteHead,
                    workingDirectory: worktree,
                    commandRunner: commandRunner,
                )
            },
        )
        return GoalGitCustodyPushResultV1(
            authorityId: grant.authorityId,
            remoteIdentity: grant.remoteIdentity,
            ref: grant.ref,
            expectedRemoteHead: grant.expectedRemoteHead,
            pushedCommit: grant.commitSha,
            observedRemoteHeadBeforePush: observed.remoteHead,
            completedAt: now(),
        )
    }

    static func exactPushArguments(commitSha: String, ref: String, expectedRemoteHead: String) throws -> [String] {
        guard commitSha.range(of: commitPattern, options: .regularExpression) != nil,
              expectedRemoteHead.range(of: commitPattern, options: .regularExpression) != nil,
              commitSha.count == expectedRemoteHead.count,
              ref.range(of: "^refs/heads/[A-Za-z0-9._/-]{1,240}$", options: .regularExpression) != nil,
              !ref.contains(".."), !ref.contains("@{") else {
            throw GoalGitCustodyFastForwardPushAdapterV1Error.repositoryMismatch
        }
        // The caller proves the fast-forward ancestry before the exact remote
        // preimage is enforced by Git at ref update time.
        return ["push", "--porcelain", "--no-follow-tags", "--recurse-submodules=no",
                "--force-with-lease=\(ref):\(expectedRemoteHead.lowercased())", "origin", "\(commitSha.lowercased()):\(ref)"]
    }

    static func executeAuthorizedPushAfterFreshRemoteObservation(
        grant: any GoalGitCustodyPushGrantV1,
        now: () -> Date,
        remoteObservation: () throws -> GoalGitCustodyRemoteObservationV1,
        executePush: (GoalGitCustodyRemoteObservationV1, Date) throws -> Void,
    ) throws -> GoalGitCustodyRemoteObservationV1 {
        let observed = try remoteObservation()
        let pushInstant = now()
        try validateExpiry(grant.expiresAt, now: pushInstant)
        try validateRemoteObservation(observed, grant: grant, now: pushInstant)
        try executePush(observed, pushInstant)
        return observed
    }

    static func executeExactPush(
        commitSha: String,
        ref: String,
        expectedRemoteHead: String,
        workingDirectory: URL,
        commandRunner: any GoalGitCustodyPushGitCommandRunningV1,
    ) throws {
        let result = try commandRunner.run(
            arguments: try exactPushArguments(commitSha: commitSha, ref: ref, expectedRemoteHead: expectedRemoteHead),
            workingDirectory: workingDirectory,
        )
        guard result.exitStatus == 0 else { throw GoalGitCustodyFastForwardPushAdapterV1Error.gitCommandFailed }
    }

    static func isAncestor(_ expectedRemoteHead: String, in canonicalAncestors: [String]) -> Bool {
        canonicalAncestors.contains(where: { $0.caseInsensitiveCompare(expectedRemoteHead) == .orderedSame })
    }

    static func validateExpiry(_ expiresAt: String, now: Date) throws {
        guard let expiry = parseTimestamp(expiresAt), expiry > now else {
            throw GoalGitCustodyFastForwardPushAdapterV1Error.authorityExpired
        }
    }

    static func validateRepositoryBinding(
        remoteIdentity: String?,
        registeredBranch: String?,
        grantRemoteIdentity: String,
        grantRef: String,
        expectedRemoteHead: String,
    ) throws {
        guard let remoteIdentity,
              GoalGitCustodyRemoteObservationProducerV1.isCredentialFreeRemote(remoteIdentity),
              DesktopStore.normalizeRemoteIdentity(remoteIdentity) == grantRemoteIdentity,
              let registeredBranch,
              grantRef == "refs/heads/\(registeredBranch)",
              grantRef.range(of: "^refs/heads/[A-Za-z0-9._/-]{1,240}$", options: .regularExpression) != nil,
              !grantRef.contains(".."),
              expectedRemoteHead.range(of: commitPattern, options: .regularExpression) != nil else {
            throw GoalGitCustodyFastForwardPushAdapterV1Error.repositoryMismatch
        }
    }

    static func validateLocalCommit(actualSha: String, actualTree: String, expectedSha: String, expectedTree: String) throws {
        guard actualSha.caseInsensitiveCompare(expectedSha) == .orderedSame,
              actualTree.caseInsensitiveCompare(expectedTree) == .orderedSame else {
            throw GoalGitCustodyFastForwardPushAdapterV1Error.localCommitChanged
        }
    }

    static func validateRemoteObservation(
        _ observed: GoalGitCustodyRemoteObservationV1,
        grant: any GoalGitCustodyPushGrantV1,
        now: Date,
    ) throws {
        guard parseTimestamp(observed.remoteObservedAt).map({ now.timeIntervalSince($0) >= 0 && now.timeIntervalSince($0) <= 5 }) == true else {
            throw GoalGitCustodyFastForwardPushAdapterV1Error.remoteObservationStale
        }
        guard observed.registeredRemoteIdentity == grant.remoteIdentity,
              observed.registeredRef == grant.ref,
              observed.canonicalHead.caseInsensitiveCompare(grant.commitSha) == .orderedSame,
              observed.remoteHead.caseInsensitiveCompare(grant.expectedRemoteHead) == .orderedSame,
              isAncestor(grant.expectedRemoteHead, in: observed.canonicalAncestors) else {
            throw GoalGitCustodyFastForwardPushAdapterV1Error.remoteHeadChanged
        }
    }

    private static func parseTimestamp(_ value: String) -> Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = formatter.date(from: value) { return date }
        formatter.formatOptions = [.withInternetDateTime]
        return formatter.date(from: value)
    }
}
