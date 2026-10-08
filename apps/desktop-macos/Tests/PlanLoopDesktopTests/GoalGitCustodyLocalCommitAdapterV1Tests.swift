import CryptoKit
import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite(.serialized)
struct GoalGitCustodyLocalCommitAdapterV1Tests {
    @Test
    func commitsOnlyTheAcceptedCandidateInTheExactLinkedGoalWorktree() throws {
        let fixture = try Fixture()
        defer { try? FileManager.default.removeItem(at: fixture.directory) }
        let canonicalMainBefore = try fixture.git(["-C", fixture.canonicalRepository.path, "rev-parse", "refs/heads/main"])

        let readback = try GoalGitCustodyLocalCommitAdapterV1.commitExactCandidate(
            registeredRepository: fixture.registeredRepository,
            managedWorkspacesRoot: fixture.managedWorkspacesRoot,
            terminalContext: fixture.terminalContext,
            permit: fixture.permit,
            acceptedCandidate: fixture.candidate,
            commandRunner: GoalGitCustodyLocalGitProcessRunnerV1(),
        )

        #expect(readback.committedSha != fixture.baselineCommit)
        #expect(readback.currentHead == readback.committedSha)
        #expect(readback.canonicalHead == readback.committedSha)
        #expect(readback.commitTree == (try fixture.git(["-C", fixture.goalWorktree.path, "rev-parse", "HEAD^{tree}"])))
        #expect(readback.expectedParent == fixture.baselineCommit)
        #expect(readback.canonicalAncestors.prefix(2).elementsEqual([readback.committedSha, fixture.baselineCommit]))
        #expect(readback.uniqueCommits == [readback.committedSha])
        #expect(readback.changedPaths == [fixture.path])
        #expect(readback.candidateContentDigest == fixture.candidate.candidateContentDigest)
        #expect(readback.commitTree == fixture.permit.expectedCommitTreeOid)
        #expect(readback.indexState == "EMPTY")
        #expect(readback.worktreeState == "CLEAN")
        #expect(try fixture.git(["-C", fixture.goalWorktree.path, "status", "--porcelain"]).isEmpty)
        #expect(try fixture.git(["-C", fixture.canonicalRepository.path, "rev-parse", "refs/heads/main"]) == canonicalMainBefore)
        #expect(try fixture.git(["-C", fixture.canonicalRepository.path, "remote", "get-url", "origin"]) == fixture.remoteIdentity)

        // Simulate Desktop restarting after Git commit but before its post-commit
        // request/receipt was persisted. A repeated call must only read back the
        // exact existing commit and must not create a second one.
        let recovered = try GoalGitCustodyLocalCommitAdapterV1.commitExactCandidate(
            registeredRepository: fixture.registeredRepository,
            managedWorkspacesRoot: fixture.managedWorkspacesRoot,
            terminalContext: fixture.terminalContext,
            permit: fixture.permit,
            acceptedCandidate: fixture.candidate,
            commandRunner: GoalGitCustodyLocalGitProcessRunnerV1(),
        )
        #expect(recovered == readback)
        #expect(try fixture.git(["-C", fixture.goalWorktree.path, "rev-list", "--count", "HEAD", "^\(fixture.baselineCommit)"]) == "1")
    }

    @Test
    func rejectsStaleAdmissionBeforeChangingHeadOrIndex() throws {
        let fixture = try Fixture()
        defer { try? FileManager.default.removeItem(at: fixture.directory) }
        let before = try fixture.goalWorktreeState()
        let stalePermit = fixture.permit.replacing(isFresh: false)

        #expect(throws: (any Error).self) {
            try GoalGitCustodyLocalCommitAdapterV1.commitExactCandidate(
                registeredRepository: fixture.registeredRepository,
                managedWorkspacesRoot: fixture.managedWorkspacesRoot,
                terminalContext: fixture.terminalContext,
                permit: stalePermit,
                acceptedCandidate: fixture.candidate,
                commandRunner: GoalGitCustodyLocalGitProcessRunnerV1(),
            )
        }
        #expect(try fixture.goalWorktreeState() == before)
    }

    @Test
    func refusesAnyChangedPathOutsideTheAcceptedCandidate() throws {
        let fixture = try Fixture()
        defer { try? FileManager.default.removeItem(at: fixture.directory) }
        try Data("out of scope\n".utf8).write(to: fixture.goalWorktree.appendingPathComponent("unaccepted.txt"))
        let before = try fixture.goalWorktreeState()
        #expect(throws: (any Error).self) {
            try GoalGitCustodyLocalCommitAdapterV1.commitExactCandidate(
                registeredRepository: fixture.registeredRepository,
                managedWorkspacesRoot: fixture.managedWorkspacesRoot,
                terminalContext: fixture.terminalContext,
                permit: fixture.permit,
                acceptedCandidate: fixture.candidate,
                commandRunner: GoalGitCustodyLocalGitProcessRunnerV1(),
            )
        }
        #expect(try fixture.goalWorktreeState() == before)
        #expect(FileManager.default.fileExists(atPath: fixture.goalWorktree.appendingPathComponent("unaccepted.txt").path))
    }

    @Test
    func rejectsACommitTreeThatDiffersFromTheCloudExpectedTreeBeforeCommit() throws {
        let fixture = try Fixture()
        defer { try? FileManager.default.removeItem(at: fixture.directory) }
        let before = try fixture.goalWorktreeState()
        let mismatchedPermit = fixture.permit.replacing(expectedCommitTreeOid: String(repeating: "f", count: 40))

        #expect(throws: GoalGitCustodyLocalCommitAdapterV1Error.expectedCommitTreeMismatch) {
            try GoalGitCustodyLocalCommitAdapterV1.commitExactCandidate(
                registeredRepository: fixture.registeredRepository,
                managedWorkspacesRoot: fixture.managedWorkspacesRoot,
                terminalContext: fixture.terminalContext,
                permit: mismatchedPermit,
                acceptedCandidate: fixture.candidate,
                commandRunner: GoalGitCustodyLocalGitProcessRunnerV1(),
            )
        }
        #expect(try fixture.goalWorktreeState() == before)
    }

    @Test
    func commitsAnAcceptedDeletionUsingGitEvidenceAndEmptyBytes() throws {
        let fixture = try Fixture(change: .deletion)
        defer { try? FileManager.default.removeItem(at: fixture.directory) }

        let readback = try GoalGitCustodyLocalCommitAdapterV1.commitExactCandidate(
            registeredRepository: fixture.registeredRepository,
            managedWorkspacesRoot: fixture.managedWorkspacesRoot,
            terminalContext: fixture.terminalContext,
            permit: fixture.permit,
            acceptedCandidate: fixture.candidate,
            commandRunner: GoalGitCustodyLocalGitProcessRunnerV1(),
        )

        #expect(readback.expectedParent == fixture.baselineCommit)
        #expect(readback.changedPaths == [fixture.path])
        #expect(readback.candidateContentDigest == fixture.candidate.candidateContentDigest)
        #expect(!FileManager.default.fileExists(atPath: fixture.goalWorktree.appendingPathComponent("README.md").path))
    }

    @Test
    func rejectsSymlinkCandidateWithoutCreatingACommit() throws {
        let fixture = try Fixture(change: .symlink)
        defer { try? FileManager.default.removeItem(at: fixture.directory) }
        let before = try fixture.goalWorktreeState()

        #expect(throws: (any Error).self) {
            try GoalGitCustodyLocalCommitAdapterV1.commitExactCandidate(
                registeredRepository: fixture.registeredRepository,
                managedWorkspacesRoot: fixture.managedWorkspacesRoot,
                terminalContext: fixture.terminalContext,
                permit: fixture.permit,
                acceptedCandidate: fixture.candidate,
                commandRunner: GoalGitCustodyLocalGitProcessRunnerV1(),
            )
        }
        #expect(try fixture.goalWorktreeState() == before)
    }

    private struct Permit: GoalGitCustodyLocalCommitPermitV1 {
        let terminalContextKey: String
        let state = "COMMIT_ELIGIBLE"
        let baselineCommit: String
        let expectedCommitTreeOid: String
        let candidateContentDigest: String
        let changedPathsDigest: String
        let jobId: String
        let executionRunId: String
        let writerLeaseId: String
        let writerEpoch = 2
        let writerFencingToken = 3
        let freshness: Bool

        func isFresh(at _: Date) -> Bool { freshness }

        func replacing(isFresh: Bool? = nil, expectedCommitTreeOid: String? = nil) -> Permit {
            Permit(
                terminalContextKey: terminalContextKey,
                baselineCommit: baselineCommit,
                expectedCommitTreeOid: expectedCommitTreeOid ?? self.expectedCommitTreeOid,
                candidateContentDigest: candidateContentDigest,
                changedPathsDigest: changedPathsDigest,
                jobId: jobId,
                executionRunId: executionRunId,
                writerLeaseId: writerLeaseId,
                freshness: isFresh ?? freshness,
            )
        }
    }

    private struct Fixture {
        enum Change: Equatable {
            case modification
            case deletion
            case symlink
        }

        let directory: URL
        let canonicalRepository: URL
        let managedWorkspacesRoot: URL
        let goalWorktree: URL
        let remoteIdentity = "https://github.com/saihoninbo/planloop"
        let path = "README.md"
        let baselineCommit: String
        let registeredRepository: RepoRoot
        let candidate: AcceptedCandidateEscrowLocalCandidateV1
        let terminalContext: DesktopVerifiedTerminalExecutionContext
        let permit: Permit

        init(change: Change = .modification) throws {
            let tempRoot = URL(fileURLWithPath: "/private/tmp", isDirectory: true).standardizedFileURL
            let directory = tempRoot.appendingPathComponent("PlanLoopLocalCommitAdapterV1Tests-\(UUID().uuidString.lowercased())", isDirectory: true)
            let canonicalRepository = directory.appendingPathComponent("canonical", isDirectory: true)
            let managedWorkspacesRoot = directory.appendingPathComponent("managed-workspaces", isDirectory: true)
            let goalWorktree = managedWorkspacesRoot.appendingPathComponent("goal-run", isDirectory: true)
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
            try FileManager.default.createDirectory(at: managedWorkspacesRoot, withIntermediateDirectories: false)

            _ = try Self.runGit(["init", "--quiet", "--initial-branch=main", canonicalRepository.path])
            _ = try Self.runGit(["-C", canonicalRepository.path, "config", "user.name", "PlanLoop Fixture"])
            _ = try Self.runGit(["-C", canonicalRepository.path, "config", "user.email", "fixture@invalid.test"])
            _ = try Self.runGit(["-C", canonicalRepository.path, "remote", "add", "origin", remoteIdentity])
            try Data("baseline\n".utf8).write(to: canonicalRepository.appendingPathComponent("README.md"))
            _ = try Self.runGit(["-C", canonicalRepository.path, "add", "README.md"])
            _ = try Self.runGit(["-C", canonicalRepository.path, "commit", "--quiet", "-m", "baseline"])
            let baselineCommit = try Self.runGit(["-C", canonicalRepository.path, "rev-parse", "HEAD"])
            _ = try Self.runGit(["-C", canonicalRepository.path, "worktree", "add", "--quiet", "-b", "codex/goal-run", goalWorktree.path, baselineCommit])

            switch change {
            case .modification:
                try Data("accepted candidate\n".utf8).write(to: goalWorktree.appendingPathComponent("README.md"))
            case .deletion:
                try FileManager.default.removeItem(at: goalWorktree.appendingPathComponent("README.md"))
            case .symlink:
                try FileManager.default.removeItem(at: goalWorktree.appendingPathComponent("README.md"))
                try FileManager.default.createSymbolicLink(atPath: goalWorktree.appendingPathComponent("README.md").path, withDestinationPath: "../outside")
            }

            let paths = ["README.md"]
            let patch = try Self.gitData([
                "-C", goalWorktree.path,
                "-c", "core.fsmonitor=false", "-c", "diff.external=",
                "diff", "--binary", "--no-ext-diff", "--no-renames", baselineCommit, "--", ":(literal)README.md",
            ])
            let fileBytes: Data
            switch change {
            case .deletion:
                fileBytes = Data()
            case .symlink:
                fileBytes = Data("../outside".utf8)
            case .modification:
                fileBytes = try Data(contentsOf: goalWorktree.appendingPathComponent("README.md"))
            }
            let candidateDigest = try ProviderContractV11.candidateContentIdentityV1Digest(
                baselineCommit: baselineCommit,
                binaryPatch: patch,
                files: [(path, fileBytes)],
            )
            let changedPathsDigest = try AcceptedCandidateEscrowLocalReadbackV1.changedPathsPayloadDigest(paths)
            let candidate = AcceptedCandidateEscrowLocalCandidateV1(
                candidateContentDigest: candidateDigest,
                acceptedDiffSha256: Self.sha256(patch),
                changedPathsDigest: changedPathsDigest,
                changedPaths: paths,
                files: [AcceptedCandidateEscrowFileIdentityV1(
                    path: path,
                    byteLength: fileBytes.count,
                    sha256: Self.sha256(fileBytes),
                )],
            )
            let attributes = try FileManager.default.attributesOfItem(atPath: goalWorktree.path)
            let device = (attributes[.systemNumber] as? NSNumber)?.stringValue ?? ""
            let inode = (attributes[.systemFileNumber] as? NSNumber)?.stringValue ?? ""
            let identity = DesktopExecutionOwnerProtocolV2.WorkspaceIdentity(
                pathDigest: Self.sha256(Data(goalWorktree.standardizedFileURL.path.utf8)),
                device: device,
                inode: inode,
            )
            let status = try Self.gitData(["-C", goalWorktree.path, "status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames"])
            let formatter = ISO8601DateFormatter()
            formatter.timeZone = TimeZone(secondsFromGMT: 0)
            formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            let jobId = "00000000-0000-4000-8000-000000000101"
            let executionRunId = "00000000-0000-4000-8000-000000000102"
            let writerLeaseId = "writer-lease-101"
            let terminalContext = DesktopVerifiedTerminalExecutionContext(
                organizationId: "00000000-0000-4000-8000-000000000001",
                workspaceId: "00000000-0000-4000-8000-000000000002",
                sessionId: "00000000-0000-4000-8000-000000000003",
                membershipId: "00000000-0000-4000-8000-000000000004",
                deviceId: "00000000-0000-4000-8000-000000000005",
                intentId: "intent-101",
                repositoryId: "00000000-0000-4000-8000-000000000006",
                goalId: "00000000-0000-4000-8000-000000000007",
                goalVersionId: "00000000-0000-4000-8000-000000000008",
                repositoryBindingId: "00000000-0000-4000-8000-000000000009",
                authorityRevision: 1,
                engineeringExecutionJobId: jobId,
                executionRunId: executionRunId,
                writerLeaseId: writerLeaseId,
                writerEpoch: 2,
                writerFencingToken: 3,
                expectedHead: baselineCommit,
                terminalProofDigest: String(repeating: "a", count: 64),
                terminalStatus: "COMPLETED",
                canonicalHead: baselineCommit,
                changedPathsDigest: changedPathsDigest,
                candidateContentDigest: candidateDigest,
                workspaceObservation: DesktopExecutionOwnerProtocolV2.WorkspaceObservation(
                    branchRef: "refs/heads/codex/goal-run",
                    worktreeStatusDigest: Self.sha256(status),
                    worktreeState: "DIRTY",
                    indexState: "EMPTY",
                    currentHead: baselineCommit,
                    workspaceIdentity: identity,
                ),
                retainedAt: formatter.string(from: Date()),
            )
            let registeredRepository = RepoRoot(
                alias: "planloop",
                path: canonicalRepository.standardizedFileURL.path,
                normalizedRemoteIdentity: DesktopStore.normalizeRemoteIdentity(remoteIdentity),
                defaultBranch: "main",
            )
            // The symlink fixture exists to verify fail-closed behavior. Its
            // expected tree is intentionally unavailable because the producer
            // must reject symlink candidate bytes before deriving an OID.
            let expectedCommitTreeOid: String
            if change == .symlink {
                expectedCommitTreeOid = String(repeating: "c", count: 40)
            } else {
                expectedCommitTreeOid = try GoalGitCustodyLocalCommitAdapterV1.deriveExpectedCommitTreeOid(
                    registeredRepository: registeredRepository,
                    managedWorkspacesRoot: managedWorkspacesRoot,
                    terminalContext: terminalContext,
                    acceptedCandidate: candidate,
                )
            }
            let permit = Permit(
                terminalContextKey: terminalContext.key,
                baselineCommit: baselineCommit,
                expectedCommitTreeOid: expectedCommitTreeOid,
                candidateContentDigest: candidateDigest,
                changedPathsDigest: changedPathsDigest,
                jobId: jobId,
                executionRunId: executionRunId,
                writerLeaseId: writerLeaseId,
                freshness: true,
            )

            self.directory = directory
            self.canonicalRepository = canonicalRepository
            self.managedWorkspacesRoot = managedWorkspacesRoot
            self.goalWorktree = goalWorktree
            self.baselineCommit = baselineCommit
            self.registeredRepository = registeredRepository
            self.candidate = candidate
            self.terminalContext = terminalContext
            self.permit = permit
        }

        func goalWorktreeState() throws -> [String] {
            [
                try git(["-C", goalWorktree.path, "rev-parse", "HEAD"]),
                try git(["-C", goalWorktree.path, "diff", "--cached", "--name-only", "-z"]).isEmpty ? "INDEX_EMPTY" : "INDEX_NONEMPTY",
                try git(["-C", goalWorktree.path, "status", "--porcelain=v1", "-z", "--untracked-files=all"]).data(using: .utf8)?.base64EncodedString() ?? "",
            ]
        }

        func git(_ arguments: [String]) throws -> String { try Self.runGit(arguments) }

        private static func runGit(_ arguments: [String]) throws -> String {
            let data = try gitData(arguments)
            guard let value = String(data: data, encoding: .utf8) else { throw FixtureError.git }
            return value.trimmingCharacters(in: .whitespacesAndNewlines)
        }

        private static func gitData(_ arguments: [String]) throws -> Data {
            let process = Process()
            process.executableURL = URL(fileURLWithPath: "/usr/bin/git")
            process.arguments = ["-c", "credential.helper=", "-c", "core.fsmonitor=false"] + arguments
            var environment = ProcessInfo.processInfo.environment
            environment["GIT_CONFIG_NOSYSTEM"] = "1"
            environment["GIT_CONFIG_GLOBAL"] = "/dev/null"
            environment["GIT_TERMINAL_PROMPT"] = "0"
            process.environment = environment
            process.standardError = FileHandle.nullDevice
            let output = Pipe()
            process.standardOutput = output
            try process.run()
            process.waitUntilExit()
            let data = output.fileHandleForReading.readDataToEndOfFile()
            guard process.terminationStatus == 0 else { throw FixtureError.git }
            return data
        }

        private static func sha256(_ data: Data) -> String {
            SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        }
    }

    private enum FixtureError: Error {
        case git
    }
}
