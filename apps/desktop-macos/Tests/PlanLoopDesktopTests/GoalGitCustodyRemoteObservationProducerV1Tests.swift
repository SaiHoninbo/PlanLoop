import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite(.serialized)
struct GoalGitCustodyRemoteObservationProducerV1Tests {
    @Test
    func observesOnlyRegisteredDefaultRefAndDerivesContainmentFromGitIdentities() throws {
        let fixture = try Fixture()
        defer { try? FileManager.default.removeItem(at: fixture.directory) }

        let before = try fixture.canonicalState()
        let notYetPushed = try GoalGitCustodyRemoteObservationProducerV1.observe(
            registeredRepository: fixture.registeredRepository,
            candidateCommit: fixture.candidateCommit,
            baselineCommit: fixture.baselineCommit,
            scratchRoot: fixture.directory,
            commandRunner: fixture.runner,
        )

        #expect(notYetPushed.registeredRemoteIdentity == "https://fixture.invalid/planloop")
        #expect(notYetPushed.registeredBranch == "main")
        #expect(notYetPushed.registeredRef == "refs/heads/main")
        #expect(notYetPushed.canonicalHead == fixture.candidateCommit)
        #expect(notYetPushed.remoteHead == fixture.baselineCommit)
        #expect(notYetPushed.canonicalAncestors.prefix(2).elementsEqual([fixture.candidateCommit, fixture.baselineCommit]))
        #expect(notYetPushed.remoteAncestors.first == fixture.baselineCommit)
        #expect(notYetPushed.uniqueCommits == [fixture.candidateCommit])
        #expect(notYetPushed.remoteContainment == .notProven)
        #expect(notYetPushed.integrationContainment == .notProven)
        #expect(Self.isISO8601(notYetPushed.remoteObservedAt))
        #expect(try fixture.canonicalState() == before)

        // This push is fixture setup only. The production adapter has no push
        // method; the second observation proves it sees the new remote object.
        _ = try fixture.git(["-C", fixture.canonicalRepository.path, "push", "--quiet", fixture.bareRepository.path, "HEAD:refs/heads/main"])
        let afterPush = try GoalGitCustodyRemoteObservationProducerV1.observe(
            registeredRepository: fixture.registeredRepository,
            candidateCommit: fixture.candidateCommit,
            baselineCommit: fixture.baselineCommit,
            scratchRoot: fixture.directory,
            commandRunner: fixture.runner,
        )

        #expect(afterPush.remoteHead == fixture.candidateCommit)
        #expect(afterPush.remoteAncestors.contains(fixture.candidateCommit))
        #expect(afterPush.remoteContainment == .proven)
        #expect(afterPush.integrationContainment == .proven)
        #expect(try fixture.canonicalState() == before)
    }

    @Test
    func rejectsRemoteIdentityDriftAndDoesNotResolveAnUnregisteredRef() throws {
        let fixture = try Fixture()
        defer { try? FileManager.default.removeItem(at: fixture.directory) }

        let wrongRemote = RepoRoot(
            id: fixture.registeredRepository.id,
            alias: fixture.registeredRepository.alias,
            path: fixture.registeredRepository.path,
            normalizedRemoteIdentity: "git@other.invalid:planloop",
            defaultBranch: "main",
        )
        do {
            _ = try GoalGitCustodyRemoteObservationProducerV1.observe(
                registeredRepository: wrongRemote,
                candidateCommit: fixture.candidateCommit,
                baselineCommit: fixture.baselineCommit,
                scratchRoot: fixture.directory,
                commandRunner: fixture.runner,
            )
            Issue.record("Remote identity drift unexpectedly produced an observation.")
        } catch let error as GoalGitCustodyRemoteObservationProducerV1Error {
            #expect(error == .remoteIdentityMismatch)
        }

        var missingRef = fixture.registeredRepository
        missingRef.defaultBranch = "release/does-not-exist"
        do {
            _ = try GoalGitCustodyRemoteObservationProducerV1.observe(
                registeredRepository: missingRef,
                candidateCommit: fixture.candidateCommit,
                baselineCommit: fixture.baselineCommit,
                scratchRoot: fixture.directory,
                commandRunner: fixture.runner,
            )
            Issue.record("A remote ref outside the registered repository state unexpectedly resolved.")
        } catch let error as GoalGitCustodyRemoteObservationProducerV1Error {
            #expect(error == .remoteRefUnavailable)
        }
    }

    @Test
    func observesCandidateFromLinkedGoalWorktreeWithoutMovingCanonicalBranch() throws {
        let fixture = try Fixture()
        defer { try? FileManager.default.removeItem(at: fixture.directory) }
        let goalWorktree = try fixture.createLinkedCandidateWorktree()
        let canonicalStateBefore = try fixture.canonicalState()

        let observation = try GoalGitCustodyRemoteObservationProducerV1.observe(
            registeredRepository: fixture.registeredRepository,
            candidateCommit: fixture.candidateCommit,
            baselineCommit: fixture.baselineCommit,
            candidateWorktree: goalWorktree,
            scratchRoot: fixture.directory,
            commandRunner: fixture.runner,
        )

        #expect(observation.canonicalHead == fixture.candidateCommit)
        #expect(observation.remoteHead == fixture.baselineCommit)
        #expect(observation.uniqueCommits == [fixture.candidateCommit])
        #expect(observation.remoteContainment == .notProven)
        #expect(try fixture.canonicalState() == canonicalStateBefore)
        #expect(try fixture.git(["-C", fixture.canonicalRepository.path, "rev-parse", "HEAD"]) == fixture.baselineCommit)
    }

    @Test
    func rejectsCredentialBearingRemoteAndScratchInsideCanonicalRepository() throws {
        let fixture = try Fixture()
        defer { try? FileManager.default.removeItem(at: fixture.directory) }

        var credentialBearing = fixture.registeredRepository
        credentialBearing.normalizedRemoteIdentity = "https://user:secret@fixture.invalid/planloop"
        do {
            _ = try GoalGitCustodyRemoteObservationProducerV1.observe(
                registeredRepository: credentialBearing,
                candidateCommit: fixture.candidateCommit,
                baselineCommit: fixture.baselineCommit,
                scratchRoot: fixture.directory,
                commandRunner: fixture.runner,
            )
            Issue.record("A credential-bearing URL unexpectedly reached Git observation.")
        } catch let error as GoalGitCustodyRemoteObservationProducerV1Error {
            #expect(error == .credentialBearingRemoteRejected)
        }

        do {
            _ = try GoalGitCustodyRemoteObservationProducerV1.observe(
                registeredRepository: fixture.registeredRepository,
                candidateCommit: fixture.candidateCommit,
                baselineCommit: fixture.baselineCommit,
                scratchRoot: fixture.canonicalRepository,
                commandRunner: fixture.runner,
            )
            Issue.record("Scratch storage inside the canonical repository unexpectedly succeeded.")
        } catch let error as GoalGitCustodyRemoteObservationProducerV1Error {
            #expect(error == .scratchRepositoryUnavailable)
        }
    }

    private static func isISO8601(_ value: String) -> Bool {
        let parser = ISO8601DateFormatter()
        parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return parser.date(from: value) != nil
    }

    private struct Fixture {
        let directory: URL
        let canonicalRepository: URL
        let bareRepository: URL
        let remoteIdentity: String
        let runner: LocalBareRemoteMappingRunner
        let baselineCommit: String
        let candidateCommit: String

        var registeredRepository: RepoRoot {
            RepoRoot(
                alias: "planloop",
                path: canonicalRepository.path,
                normalizedRemoteIdentity: DesktopStore.normalizeRemoteIdentity(remoteIdentity),
                defaultBranch: "main",
            )
        }

        init() throws {
            // Foundation canonicalizes macOS' /private/tmp alias to /tmp.
            // Keep RepoRoot.path canonical so the production root verifier
            // sees the same path Git reports from --show-toplevel.
            let base = URL(fileURLWithPath: "/private/tmp", isDirectory: true).standardizedFileURL
            let directory = base.appendingPathComponent("PlanLoopRemoteObservationV1Tests-\(UUID().uuidString.lowercased())", isDirectory: true)
            let canonicalRepository = directory.appendingPathComponent("canonical", isDirectory: true)
            let bareRepository = directory.appendingPathComponent("origin.git", isDirectory: true)
            let remoteIdentity = "https://fixture.invalid/planloop.git"
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)

            let bareURL = URL(fileURLWithPath: bareRepository.path, isDirectory: true).absoluteString
            let runner = LocalBareRemoteMappingRunner(
                configuredRemote: remoteIdentity,
                localBareRemote: bareURL,
                processRunner: GoalGitCustodyRemoteGitProcessRunnerV1(),
            )

            _ = try Self.runGit(["init", "--quiet", "--bare", bareRepository.path], runner: runner)
            _ = try Self.runGit(["init", "--quiet", "--initial-branch=main", canonicalRepository.path], runner: runner)
            _ = try Self.runGit(["-C", canonicalRepository.path, "config", "user.name", "PlanLoop Fixture"], runner: runner)
            _ = try Self.runGit(["-C", canonicalRepository.path, "config", "user.email", "fixture@invalid.test"], runner: runner)
            try Data("baseline\n".utf8).write(to: canonicalRepository.appendingPathComponent("README.md"))
            _ = try Self.runGit(["-C", canonicalRepository.path, "add", "README.md"], runner: runner)
            _ = try Self.runGit(["-C", canonicalRepository.path, "commit", "--quiet", "-m", "baseline"], runner: runner)
            let baselineCommit = try Self.runGit(["-C", canonicalRepository.path, "rev-parse", "HEAD"], runner: runner)
            _ = try Self.runGit(["-C", canonicalRepository.path, "remote", "add", "origin", remoteIdentity], runner: runner)
            _ = try Self.runGit(["-C", canonicalRepository.path, "push", "--quiet", bareRepository.path, "HEAD:refs/heads/main"], runner: runner)

            try Data("candidate\n".utf8).write(to: canonicalRepository.appendingPathComponent("README.md"))
            _ = try Self.runGit(["-C", canonicalRepository.path, "commit", "--quiet", "-am", "candidate"], runner: runner)
            let candidateCommit = try Self.runGit(["-C", canonicalRepository.path, "rev-parse", "HEAD"], runner: runner)

            self.directory = directory
            self.canonicalRepository = canonicalRepository
            self.bareRepository = bareRepository
            self.remoteIdentity = remoteIdentity
            self.runner = runner
            self.baselineCommit = baselineCommit
            self.candidateCommit = candidateCommit
        }

        func canonicalState() throws -> CanonicalState {
            let head = try git(["-C", canonicalRepository.path, "rev-parse", "HEAD"])
            let branch = try git(["-C", canonicalRepository.path, "symbolic-ref", "--short", "HEAD"])
            let refs = try git(["-C", canonicalRepository.path, "show-ref", "--head"])
            let indexPath = try git(["-C", canonicalRepository.path, "rev-parse", "--git-path", "index"])
            let indexURL = indexPath.hasPrefix("/")
                ? URL(fileURLWithPath: indexPath)
                : canonicalRepository.appendingPathComponent(indexPath)
            return CanonicalState(head: head, branch: branch, refs: refs, index: try Data(contentsOf: indexURL))
        }

        func git(_ arguments: [String]) throws -> String {
            try Self.runGit(arguments, runner: runner)
        }

        func createLinkedCandidateWorktree() throws -> URL {
            let managedRoot = directory.appendingPathComponent("managed-workspaces", isDirectory: true)
            try FileManager.default.createDirectory(at: managedRoot, withIntermediateDirectories: false)
            let worktree = managedRoot.appendingPathComponent("goal-run", isDirectory: true)
            _ = try git(["-C", canonicalRepository.path, "worktree", "add", "--quiet", "-b", "planloop/goal-candidate", worktree.path, candidateCommit])
            _ = try git(["-C", canonicalRepository.path, "reset", "--quiet", "--hard", baselineCommit])
            return worktree.standardizedFileURL
        }

        private static func runGit(
            _ arguments: [String],
            runner: any GoalGitCustodyRemoteGitCommandRunningV1,
        ) throws -> String {
            let result = try runner.run(arguments: arguments, currentDirectory: nil, environmentOverrides: [:])
            guard result.exitStatus == 0,
                  let output = String(data: result.standardOutput, encoding: .utf8) else {
                throw FixtureError.gitCommandFailed
            }
            return output.trimmingCharacters(in: .whitespacesAndNewlines)
        }
    }

    private struct LocalBareRemoteMappingRunner: GoalGitCustodyRemoteGitCommandRunningV1 {
        let configuredRemote: String
        let localBareRemote: String
        let processRunner: GoalGitCustodyRemoteGitProcessRunnerV1

        func run(
            arguments: [String],
            currentDirectory: URL?,
            environmentOverrides: [String: String],
        ) throws -> GoalGitCustodyRemoteGitCommandResultV1 {
            let isRemoteRead = arguments.contains("ls-remote") || arguments.contains("fetch")
            let mappedArguments = isRemoteRead
                ? arguments.map { $0 == configuredRemote ? localBareRemote : $0 }
                : arguments
            return try processRunner.run(
                arguments: mappedArguments,
                currentDirectory: currentDirectory,
                environmentOverrides: [:],
            )
        }
    }

    private struct CanonicalState: Equatable {
        let head: String
        let branch: String
        let refs: String
        let index: Data
    }

    private enum FixtureError: Error {
        case gitCommandFailed
    }
}
