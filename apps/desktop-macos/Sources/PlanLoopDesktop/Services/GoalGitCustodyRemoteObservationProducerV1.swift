import Foundation

enum GoalGitCustodyRemoteObservationProducerV1Error: Error, Equatable {
    case incompleteRepositoryRegistration
    case repositoryRootMismatch
    case remoteIdentityMismatch
    case credentialBearingRemoteRejected
    case rewrittenRemoteConfiguration
    case remoteConfigurationChangedDuringObservation
    case invalidRegisteredRef
    case invalidCommitIdentity
    case remoteRefUnavailable
    case remoteChangedDuringObservation
    case canonicalRepositoryChangedDuringObservation
    case baselineNotInCanonicalHistory
    case candidateNotInCanonicalHistory
    case ancestryLimitExceeded
    case scratchRepositoryUnavailable
    case gitCommandFailed(GoalGitCustodyRemoteGitStageV1)
}

enum GoalGitCustodyRemoteGitStageV1: Equatable {
    case validateRepository
    case readRemoteConfiguration
    case validateRef
    case readCanonicalIdentity
    case readRemoteHead
    case createScratchRepository
    case fetchRemoteRef
    case readRemoteAncestry
}

enum GoalGitCustodyContainmentV1: String, Equatable, Sendable {
    case proven = "PROVEN"
    case notProven = "NOT_PROVEN"
}

/// Read-only observation of the registered repository's exact default-branch
/// remote. Ancestor arrays are the most recent bounded Git identities, not
/// caller-supplied claims. The producer has no push, signing, or persistence
/// capability.
struct GoalGitCustodyRemoteObservationV1: Equatable, Sendable {
    let registeredRemoteIdentity: String
    let registeredBranch: String
    let registeredRef: String
    let canonicalHead: String
    let remoteHead: String
    let remoteObservedAt: String
    let canonicalAncestors: [String]
    let remoteAncestors: [String]
    let uniqueCommits: [String]
    let remoteContainment: GoalGitCustodyContainmentV1
    let integrationContainment: GoalGitCustodyContainmentV1

    func applying(
        to facts: GoalGitCustodyObservationV1Facts,
        requestId: String? = nil,
        nonce: String? = nil,
        issuedAt: String? = nil,
    ) throws -> GoalGitCustodyObservationV1Facts {
        guard facts.branch == registeredBranch,
              facts.observation.currentHead?.caseInsensitiveCompare(canonicalHead) == .orderedSame,
              facts.observation.committedSha != nil,
              facts.observation.committedSha?.caseInsensitiveCompare(canonicalHead) == .orderedSame,
              facts.observation.branchRef != nil else {
            throw GoalGitCustodyRemoteObservationProducerV1Error.candidateNotInCanonicalHistory
        }
        let previous = facts.observation
        let observation = GoalGitCustodyObservationV1Observation(
            branchRef: previous.branchRef,
            worktreeStatusDigest: previous.worktreeStatusDigest,
            worktreeState: previous.worktreeState,
            indexState: previous.indexState,
            currentHead: previous.currentHead,
            canonicalHead: canonicalHead,
            remoteHead: remoteHead,
            committedSha: previous.committedSha,
            commitTree: previous.commitTree,
            expectedParent: previous.expectedParent,
            canonicalAncestors: canonicalAncestors,
            remoteAncestors: remoteAncestors,
            uniqueCommits: uniqueCommits,
            changedPaths: previous.changedPaths,
            changedPathsDigest: previous.changedPathsDigest,
            currentCandidateBytesDigest: previous.currentCandidateBytesDigest,
            escrowBytesDigest: previous.escrowBytesDigest,
            escrowStorageClass: previous.escrowStorageClass,
            escrowManifestDigest: previous.escrowManifestDigest,
            remoteObservedAt: remoteObservedAt,
            integrationContainment: integrationContainment.rawValue,
            remoteContainment: remoteContainment.rawValue,
            retirementObservedAt: previous.retirementObservedAt,
            retirementReferenceDigest: previous.retirementReferenceDigest,
        )
        return GoalGitCustodyObservationV1Facts(
            organizationId: facts.organizationId,
            workspaceId: facts.workspaceId,
            sessionId: facts.sessionId,
            deviceId: facts.deviceId,
            intentId: facts.intentId,
            repositoryId: facts.repositoryId,
            goalId: facts.goalId,
            goalVersionId: facts.goalVersionId,
            repositoryBindingId: facts.repositoryBindingId,
            branch: facts.branch,
            head: facts.head,
            statusDigest: facts.statusDigest,
            worktreeIdentity: facts.worktreeIdentity,
            requestId: requestId ?? facts.requestId,
            nonce: nonce ?? facts.nonce,
            issuedAt: issuedAt ?? facts.issuedAt,
            engineeringExecutionJobId: facts.engineeringExecutionJobId,
            executionRunId: facts.executionRunId,
            writerLeaseId: facts.writerLeaseId,
            terminalProofDigest: facts.terminalProofDigest,
            custodyRevision: facts.custodyRevision,
            baselineCommit: facts.baselineCommit,
            expectedCommitTreeOid: facts.expectedCommitTreeOid,
            escrowDigest: facts.escrowDigest,
            diffSha256: facts.diffSha256,
            changedPathsDigest: facts.changedPathsDigest,
            observation: observation,
        )
    }
}

protocol GoalGitCustodyRemoteGitCommandRunningV1: Sendable {
    func run(
        arguments: [String],
        currentDirectory: URL?,
        environmentOverrides: [String: String],
    ) throws -> GoalGitCustodyRemoteGitCommandResultV1
}

struct GoalGitCustodyRemoteGitCommandResultV1: Sendable {
    let exitStatus: Int32
    let standardOutput: Data
}

struct GoalGitCustodyRemoteGitProcessRunnerV1: GoalGitCustodyRemoteGitCommandRunningV1 {
    init() {}

    func run(
        arguments: [String],
        currentDirectory: URL?,
        environmentOverrides: [String: String] = [:],
    ) throws -> GoalGitCustodyRemoteGitCommandResultV1 {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/git")
        process.arguments = arguments
        process.currentDirectoryURL = currentDirectory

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
        process.environment = environment
        process.arguments = ["-c", "credential.helper=", "-c", "core.askPass=/usr/bin/false"] + arguments

        let output = Pipe()
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        do {
            try process.run()
        } catch {
            return GoalGitCustodyRemoteGitCommandResultV1(exitStatus: -1, standardOutput: Data())
        }
        process.waitUntilExit()
        return GoalGitCustodyRemoteGitCommandResultV1(
            exitStatus: process.terminationStatus,
            standardOutput: output.fileHandleForReading.readDataToEndOfFile(),
        )
    }
}

enum GoalGitCustodyRemoteObservationProducerV1 {
    static let maximumAncestryCount = 256
    private static let commitPattern = "^(?:[a-f0-9]{40}|[a-f0-9]{64})$"

    static func observe(
        registeredRepository: RepoRoot,
        candidateCommit: String,
        baselineCommit: String,
        candidateWorktree: URL? = nil,
        scratchRoot: URL = FileManager.default.temporaryDirectory,
        commandRunner: any GoalGitCustodyRemoteGitCommandRunningV1 = GoalGitCustodyRemoteGitProcessRunnerV1(),
    ) throws -> GoalGitCustodyRemoteObservationV1 {
        guard let storedIdentity = registeredRepository.normalizedRemoteIdentity else {
            throw GoalGitCustodyRemoteObservationProducerV1Error.incompleteRepositoryRegistration
        }
        guard isCredentialFreeRemote(storedIdentity) else {
            throw GoalGitCustodyRemoteObservationProducerV1Error.credentialBearingRemoteRejected
        }
        guard let registeredIdentity = DesktopStore.normalizeRemoteIdentity(storedIdentity),
              registeredIdentity == storedIdentity,
              let defaultBranch = registeredRepository.defaultBranch,
              !defaultBranch.isEmpty,
              candidateCommit.range(of: commitPattern, options: .regularExpression) != nil,
              baselineCommit.range(of: commitPattern, options: .regularExpression) != nil else {
            throw GoalGitCustodyRemoteObservationProducerV1Error.incompleteRepositoryRegistration
        }

        let requestedRoot = URL(fileURLWithPath: registeredRepository.path).standardizedFileURL
        guard requestedRoot.path == registeredRepository.path,
              FileManager.default.fileExists(atPath: requestedRoot.path) else {
            throw GoalGitCustodyRemoteObservationProducerV1Error.repositoryRootMismatch
        }

        let rootPath = try successfulOutput(
            ["-C", requestedRoot.path, "rev-parse", "--show-toplevel"],
            stage: .validateRepository,
            runner: commandRunner,
        )
        let resolvedRoot = URL(fileURLWithPath: rootPath).standardizedFileURL.resolvingSymlinksInPath()
        guard resolvedRoot.path == requestedRoot.resolvingSymlinksInPath().path else {
            throw GoalGitCustodyRemoteObservationProducerV1Error.repositoryRootMismatch
        }

        let remoteURL = try validateRemoteConfiguration(
            root: requestedRoot,
            expectedIdentity: registeredIdentity,
            runner: commandRunner,
        )
        let observationRoot = try validatedCandidateWorktree(
            candidateWorktree,
            registeredRoot: requestedRoot,
            runner: commandRunner,
        )

        let remoteRef = "refs/heads/\(defaultBranch)"
        let validRef = try commandRunner.run(
            arguments: ["-C", requestedRoot.path, "check-ref-format", remoteRef],
            currentDirectory: nil,
            environmentOverrides: [:],
        )
        guard validRef.exitStatus == 0 else {
            throw GoalGitCustodyRemoteObservationProducerV1Error.invalidRegisteredRef
        }

        let canonicalRepositoryHeadBefore = try commitIdentity(
            ["-C", requestedRoot.path, "rev-parse", "--verify", "HEAD^{commit}"],
            stage: .readCanonicalIdentity,
            runner: commandRunner,
        )
        let canonicalHeadBefore = try commitIdentity(
            ["-C", observationRoot.path, "rev-parse", "--verify", "HEAD^{commit}"],
            stage: .readCanonicalIdentity,
            runner: commandRunner,
        )
        let canonicalAncestors = try commitList(
            ["-C", observationRoot.path, "rev-list", "--max-count=\(maximumAncestryCount)", canonicalHeadBefore],
            maximumCount: maximumAncestryCount,
            stage: .readCanonicalIdentity,
            runner: commandRunner,
        )
        let baselineAncestor = try commandRunner.run(
            arguments: ["-C", observationRoot.path, "merge-base", "--is-ancestor", baselineCommit.lowercased(), canonicalHeadBefore],
            currentDirectory: nil,
            environmentOverrides: [:],
        )
        guard baselineAncestor.exitStatus == 0 else {
            throw GoalGitCustodyRemoteObservationProducerV1Error.baselineNotInCanonicalHistory
        }
        let uniqueCommits = try commitList(
            ["-C", observationRoot.path, "rev-list", "--max-count=\(maximumAncestryCount + 1)", canonicalHeadBefore, "^\(baselineCommit.lowercased())"],
            maximumCount: maximumAncestryCount,
            stage: .readCanonicalIdentity,
            runner: commandRunner,
        )
        guard canonicalAncestors.contains(candidateCommit.lowercased()),
              uniqueCommits.contains(candidateCommit.lowercased()) else {
            throw GoalGitCustodyRemoteObservationProducerV1Error.candidateNotInCanonicalHistory
        }

        let remoteHeadBefore = try readRemoteHead(
            remoteURL: remoteURL,
            remoteRef: remoteRef,
            root: requestedRoot,
            runner: commandRunner,
        )

        let scratchBase = scratchRoot.standardizedFileURL
        var isDirectory: ObjCBool = false
        guard FileManager.default.fileExists(atPath: scratchBase.path, isDirectory: &isDirectory), isDirectory.boolValue else {
            throw GoalGitCustodyRemoteObservationProducerV1Error.scratchRepositoryUnavailable
        }
        let resolvedScratchBase = scratchBase.resolvingSymlinksInPath()
        let resolvedRepositoryRoot = requestedRoot.resolvingSymlinksInPath()
        let resolvedObservationRoot = observationRoot.resolvingSymlinksInPath()
        guard !isSameOrDescendant(resolvedScratchBase.path, of: resolvedRepositoryRoot.path),
              !isSameOrDescendant(resolvedScratchBase.path, of: resolvedObservationRoot.path) else {
            throw GoalGitCustodyRemoteObservationProducerV1Error.scratchRepositoryUnavailable
        }
        let scratchDirectory = scratchBase.appendingPathComponent("PlanLoopRemoteObservationV1-\(UUID().uuidString.lowercased())", isDirectory: true)
        let scratchRepository = scratchDirectory.appendingPathComponent("remote.git", isDirectory: true)
        do {
            try FileManager.default.createDirectory(
                at: scratchDirectory,
                withIntermediateDirectories: false,
                attributes: [.posixPermissions: 0o700],
            )
        } catch {
            throw GoalGitCustodyRemoteObservationProducerV1Error.scratchRepositoryUnavailable
        }
        defer { try? FileManager.default.removeItem(at: scratchDirectory) }
        guard let scratchAttributes = try? FileManager.default.attributesOfItem(atPath: scratchDirectory.path),
              let scratchPermissions = scratchAttributes[.posixPermissions] as? NSNumber,
              scratchPermissions.intValue & 0o777 == 0o700 else {
            throw GoalGitCustodyRemoteObservationProducerV1Error.scratchRepositoryUnavailable
        }

        try requireSuccess(
            ["init", "--quiet", "--bare", "--template=/dev/null", scratchRepository.path],
            stage: .createScratchRepository,
            runner: commandRunner,
        )
        try requireSuccess(
            ["-C", scratchRepository.path, "fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--refmap=", remoteURL,
             "\(remoteRef):refs/planloop/remote-observation"],
            stage: .fetchRemoteRef,
            runner: commandRunner,
        )
        let fetchedRemoteHead = try commitIdentity(
            ["-C", scratchRepository.path, "rev-parse", "--verify", "refs/planloop/remote-observation^{commit}"],
            stage: .fetchRemoteRef,
            runner: commandRunner,
        )
        let remoteAncestors = try commitList(
            ["-C", scratchRepository.path, "rev-list", "--max-count=\(maximumAncestryCount)", fetchedRemoteHead],
            maximumCount: maximumAncestryCount,
            stage: .readRemoteAncestry,
            runner: commandRunner,
        )

        let remoteHeadAfter = try readRemoteHead(
            remoteURL: remoteURL,
            remoteRef: remoteRef,
            root: requestedRoot,
            runner: commandRunner,
        )
        let remoteURLAfter = try validateRemoteConfiguration(
            root: requestedRoot,
            expectedIdentity: registeredIdentity,
            runner: commandRunner,
        )
        guard remoteURLAfter == remoteURL else {
            throw GoalGitCustodyRemoteObservationProducerV1Error.remoteConfigurationChangedDuringObservation
        }
        guard remoteHeadBefore == fetchedRemoteHead,
              remoteHeadAfter == fetchedRemoteHead else {
            throw GoalGitCustodyRemoteObservationProducerV1Error.remoteChangedDuringObservation
        }
        let canonicalHeadAfter = try commitIdentity(
            ["-C", observationRoot.path, "rev-parse", "--verify", "HEAD^{commit}"],
            stage: .readCanonicalIdentity,
            runner: commandRunner,
        )
        let canonicalRepositoryHeadAfter = try commitIdentity(
            ["-C", requestedRoot.path, "rev-parse", "--verify", "HEAD^{commit}"],
            stage: .readCanonicalIdentity,
            runner: commandRunner,
        )
        guard canonicalHeadAfter == canonicalHeadBefore,
              canonicalRepositoryHeadAfter == canonicalRepositoryHeadBefore else {
            throw GoalGitCustodyRemoteObservationProducerV1Error.canonicalRepositoryChangedDuringObservation
        }

        let candidate = candidateCommit.lowercased()
        let localContainsCandidate = canonicalAncestors.contains(candidate)
        let remoteContainsCandidate = remoteAncestors.contains(candidate)
        let remoteContainment: GoalGitCustodyContainmentV1 = remoteContainsCandidate ? .proven : .notProven
        let integrationContainment: GoalGitCustodyContainmentV1 = localContainsCandidate && remoteContainsCandidate
            ? .proven
            : .notProven
        let timestamp = ISO8601DateFormatter()
        timestamp.timeZone = TimeZone(secondsFromGMT: 0)
        timestamp.formatOptions = [.withInternetDateTime, .withFractionalSeconds]

        return GoalGitCustodyRemoteObservationV1(
            registeredRemoteIdentity: registeredIdentity,
            registeredBranch: defaultBranch,
            registeredRef: remoteRef,
            canonicalHead: canonicalHeadBefore,
            remoteHead: fetchedRemoteHead,
            remoteObservedAt: timestamp.string(from: Date()),
            canonicalAncestors: canonicalAncestors,
            remoteAncestors: remoteAncestors,
            uniqueCommits: uniqueCommits,
            remoteContainment: remoteContainment,
            integrationContainment: integrationContainment,
        )
    }

    /// Resolves an optional managed Goal worktree only when Git reports it as
    /// a linked worktree of the registered canonical repository. Remote
    /// identity remains sourced from the registered repository; local
    /// candidate ancestry is read from this exact worktree.
    private static func validatedCandidateWorktree(
        _ candidateWorktree: URL?,
        registeredRoot: URL,
        runner: any GoalGitCustodyRemoteGitCommandRunningV1,
    ) throws -> URL {
        guard let candidateWorktree else { return registeredRoot }
        let requested = URL(fileURLWithPath: candidateWorktree.path).standardizedFileURL
        guard candidateWorktree.isFileURL,
              requested.path == candidateWorktree.path,
              FileManager.default.fileExists(atPath: requested.path),
              requested.resolvingSymlinksInPath().path == requested.path else {
            throw GoalGitCustodyRemoteObservationProducerV1Error.repositoryRootMismatch
        }

        let registeredCommonDirectory = try successfulOutput(
            ["-C", registeredRoot.path, "rev-parse", "--path-format=absolute", "--git-common-dir"],
            stage: .validateRepository,
            runner: runner,
        )
        let candidateCommonDirectory = try successfulOutput(
            ["-C", requested.path, "rev-parse", "--path-format=absolute", "--git-common-dir"],
            stage: .validateRepository,
            runner: runner,
        )
        let registeredCommon = URL(fileURLWithPath: registeredCommonDirectory).standardizedFileURL.resolvingSymlinksInPath().path
        let candidateCommon = URL(fileURLWithPath: candidateCommonDirectory).standardizedFileURL.resolvingSymlinksInPath().path
        guard registeredCommon == candidateCommon else {
            throw GoalGitCustodyRemoteObservationProducerV1Error.repositoryRootMismatch
        }

        let worktreeOutput = try successfulOutput(
            ["-C", registeredRoot.path, "worktree", "list", "--porcelain"],
            stage: .validateRepository,
            runner: runner,
        )
        let registeredWorktreePaths = worktreeOutput
            .split(whereSeparator: \.isNewline)
            .compactMap { line -> String? in
                guard line.hasPrefix("worktree ") else { return nil }
                return String(line.dropFirst("worktree ".count))
            }
            .map { URL(fileURLWithPath: $0).standardizedFileURL.resolvingSymlinksInPath().path }
        guard registeredWorktreePaths.filter({ $0 == requested.path }).count == 1 else {
            throw GoalGitCustodyRemoteObservationProducerV1Error.repositoryRootMismatch
        }
        return requested
    }

    private static func validateRemoteConfiguration(
        root: URL,
        expectedIdentity: String,
        runner: any GoalGitCustodyRemoteGitCommandRunningV1,
    ) throws -> String {
        let rewriteRules = try runner.run(
            arguments: ["-C", root.path, "config", "--local", "--get-regexp", #"^url\..*\.insteadof$"#],
            currentDirectory: nil,
            environmentOverrides: [:],
        )
        guard rewriteRules.exitStatus == 1,
              rewriteRules.standardOutput.isEmpty else {
            throw GoalGitCustodyRemoteObservationProducerV1Error.rewrittenRemoteConfiguration
        }
        let configuredRemotes = try successfulOutput(
            ["-C", root.path, "config", "--get-all", "remote.origin.url"],
            stage: .readRemoteConfiguration,
            runner: runner,
        ).split(whereSeparator: \.isNewline).map(String.init)
        guard configuredRemotes.count == 1,
              isCredentialFreeRemote(configuredRemotes[0]),
              let observedIdentity = DesktopStore.normalizeRemoteIdentity(configuredRemotes[0]),
              observedIdentity == expectedIdentity else {
            throw GoalGitCustodyRemoteObservationProducerV1Error.remoteIdentityMismatch
        }
        return configuredRemotes[0]
    }

    static func isCredentialFreeRemote(_ value: String) -> Bool {
        guard !value.isEmpty,
              value.utf8.count <= 512,
              !value.unicodeScalars.contains(where: { $0.value < 32 || $0.value == 127 }),
              !value.contains(where: \.isWhitespace) else {
            return false
        }
        if let components = URLComponents(string: value),
           let scheme = components.scheme?.lowercased(),
           scheme == "https" || scheme == "ssh" {
            guard let host = components.host, !host.isEmpty,
                  components.password == nil,
                  components.query == nil,
                  components.fragment == nil,
                  !components.path.isEmpty,
                  components.path != "/" else {
                return false
            }
            if scheme == "https" {
                return components.user == nil && components.percentEncodedUser == nil
            }
            return components.user == nil || components.user == "git"
        }
        return value.range(of: #"^git@[a-z0-9.-]+:[^?#\s]+$"#, options: .regularExpression) != nil
    }

    private static func isSameOrDescendant(_ path: String, of parentPath: String) -> Bool {
        let parent = parentPath.hasSuffix("/") ? String(parentPath.dropLast()) : parentPath
        return path == parent || path.hasPrefix(parent + "/")
    }

    private static func readRemoteHead(
        remoteURL: String,
        remoteRef: String,
        root: URL,
        runner: any GoalGitCustodyRemoteGitCommandRunningV1,
    ) throws -> String {
        let result = try runner.run(
            arguments: ["-C", root.path, "ls-remote", "--exit-code", "--heads", remoteURL, remoteRef],
            currentDirectory: nil,
            environmentOverrides: [:],
        )
        guard result.exitStatus == 0 else {
            if result.exitStatus == 2 {
                throw GoalGitCustodyRemoteObservationProducerV1Error.remoteRefUnavailable
            }
            throw GoalGitCustodyRemoteObservationProducerV1Error.gitCommandFailed(.readRemoteHead)
        }
        guard let output = String(data: result.standardOutput, encoding: .utf8) else {
            throw GoalGitCustodyRemoteObservationProducerV1Error.gitCommandFailed(.readRemoteHead)
        }
        let lines = output.split(whereSeparator: \.isNewline)
        guard lines.count == 1 else {
            throw GoalGitCustodyRemoteObservationProducerV1Error.gitCommandFailed(.readRemoteHead)
        }
        let fields = lines[0].split(separator: "\t", omittingEmptySubsequences: false)
        guard fields.count == 2,
              String(fields[1]) == remoteRef,
              String(fields[0]).range(of: commitPattern, options: .regularExpression) != nil else {
            throw GoalGitCustodyRemoteObservationProducerV1Error.gitCommandFailed(.readRemoteHead)
        }
        return String(fields[0]).lowercased()
    }

    private static func commitIdentity(
        _ arguments: [String],
        stage: GoalGitCustodyRemoteGitStageV1,
        runner: any GoalGitCustodyRemoteGitCommandRunningV1,
    ) throws -> String {
        let value = try successfulOutput(arguments, stage: stage, runner: runner).lowercased()
        guard value.range(of: commitPattern, options: .regularExpression) != nil else {
            throw GoalGitCustodyRemoteObservationProducerV1Error.invalidCommitIdentity
        }
        return value
    }

    private static func commitList(
        _ arguments: [String],
        maximumCount: Int,
        stage: GoalGitCustodyRemoteGitStageV1,
        runner: any GoalGitCustodyRemoteGitCommandRunningV1,
    ) throws -> [String] {
        let output = try successfulOutput(arguments, stage: stage, runner: runner)
        let values = output.split(whereSeparator: \.isNewline).map { $0.lowercased() }
        guard values.count <= maximumCount,
              Set(values).count == values.count,
              values.allSatisfy({ $0.range(of: commitPattern, options: .regularExpression) != nil }) else {
            throw GoalGitCustodyRemoteObservationProducerV1Error.ancestryLimitExceeded
        }
        return values
    }

    private static func successfulOutput(
        _ arguments: [String],
        stage: GoalGitCustodyRemoteGitStageV1,
        runner: any GoalGitCustodyRemoteGitCommandRunningV1,
    ) throws -> String {
        let result = try runner.run(arguments: arguments, currentDirectory: nil, environmentOverrides: [:])
        guard result.exitStatus == 0,
              let output = String(data: result.standardOutput, encoding: .utf8) else {
            throw GoalGitCustodyRemoteObservationProducerV1Error.gitCommandFailed(stage)
        }
        return output.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func requireSuccess(
        _ arguments: [String],
        stage: GoalGitCustodyRemoteGitStageV1,
        runner: any GoalGitCustodyRemoteGitCommandRunningV1,
    ) throws {
        let result = try runner.run(arguments: arguments, currentDirectory: nil, environmentOverrides: [:])
        guard result.exitStatus == 0 else {
            throw GoalGitCustodyRemoteObservationProducerV1Error.gitCommandFailed(stage)
        }
    }
}
