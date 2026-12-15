import Foundation
import CryptoKit
import Testing
@testable import PlanLoopDesktop

struct WriterLeaseNoChangeObservationV1Tests {
    @Test
    func sourceStatusAcceptsCleanTrackedTreeAndEnumeratesIgnoredArtifacts() throws {
        let root = try Self.makeRepository()
        defer { try? FileManager.default.removeItem(at: root.url) }
        try Data(".local-cache\n".utf8).write(to: root.url.appendingPathComponent(".gitignore"))
        try Self.git(["add", ".gitignore"], in: root.url)
        try Self.git(["commit", "-m", "add ignored artifact rule"], in: root.url)
        try Data("generated\n".utf8).write(to: root.url.appendingPathComponent(".local-cache"))

        let status = try WriterLeaseNoChangeObservationV1Producer.sourceStatus(root: root.repoRoot)

        #expect(status.policyVersion == "PLANLOOP_WRITER_LEASE_NO_CHANGE_SOURCE_STATUS_V1")
        #expect(status.indexState == "EMPTY")
        #expect(status.worktreeState == "CLEAN")
        #expect(status.changedPaths.isEmpty)
        #expect(status.generatedMetadataPaths.allSatisfy { ($0 as NSString).lastPathComponent.hasPrefix("._") })
        #expect(status.generatedMetadataPathsDigest == (try WriterLeaseNoChangeObservationV1Producer.pathDigest(field: "generatedMetadataPaths", paths: status.generatedMetadataPaths)))
        #expect(status.untrackedState == "NONE")
        #expect(status.untrackedPaths.isEmpty)
        #expect(status.ignoredPaths == [".local-cache"])
        #expect(status.submoduleState == "CLEAN")
        #expect(try WriterLeaseNoChangeObservationV1Producer.statusDigest(status).count == 64)
    }

    @Test
    func sourceStatusSeparatesVerifiedAppleDoubleSidecarsFromUntrackedSource() throws {
        let root = try Self.makeRepository()
        defer { try? FileManager.default.removeItem(at: root.url) }
        var appleDouble = Data([0x00, 0x05, 0x16, 0x07, 0x00, 0x02, 0x00, 0x00])
        appleDouble.append(Data(repeating: 0, count: 18))
        try appleDouble.write(to: root.url.appendingPathComponent("._tracked.txt"))

        let status = try WriterLeaseNoChangeObservationV1Producer.sourceStatus(root: root.repoRoot)

        #expect(status.worktreeState == "CLEAN")
        #expect(status.generatedMetadataPaths.contains("._tracked.txt"))
        #expect(status.untrackedState == "NONE")
        #expect(status.untrackedPaths.isEmpty)
        #expect(status.generatedMetadataPathsDigest == (try WriterLeaseNoChangeObservationV1Producer.pathDigest(field: "generatedMetadataPaths", paths: status.generatedMetadataPaths)))
    }

    @Test
    func sourceStatusRejectsUntrackedAndStagedFiles() throws {
        let root = try Self.makeRepository()
        defer { try? FileManager.default.removeItem(at: root.url) }
        try Data("untracked\n".utf8).write(to: root.url.appendingPathComponent("new-source.txt"))
        #expect(throws: WriterLeaseNoChangeObservationV1Error.self) {
            try WriterLeaseNoChangeObservationV1Producer.sourceStatus(root: root.repoRoot)
        }

        try FileManager.default.removeItem(at: root.url.appendingPathComponent("new-source.txt"))
        try Data("changed\n".utf8).write(to: root.url.appendingPathComponent("tracked.txt"))
        try Self.git(["add", "tracked.txt"], in: root.url)
        #expect(throws: WriterLeaseNoChangeObservationV1Error.self) {
            try WriterLeaseNoChangeObservationV1Producer.sourceStatus(root: root.repoRoot)
        }
    }

    @Test
    func canonicalSignatureBytesArePurposeAndRouteBound() throws {
        let generatedMetadataPaths = ["Sources/._Main.swift"]
        let status = WriterLeaseNoChangeSourceStatusV1(
            policyVersion: "PLANLOOP_WRITER_LEASE_NO_CHANGE_SOURCE_STATUS_V1",
            gitStatusOutputDigest: String(repeating: "a", count: 64),
            indexState: "EMPTY",
            worktreeState: "CLEAN",
            changedPaths: [],
            changedPathsDigest: ProviderContractV11.payloadDigest(canonicalJSON: "{\"changedPaths\":[]}"),
            generatedMetadataPaths: generatedMetadataPaths,
            generatedMetadataPathsDigest: try WriterLeaseNoChangeObservationV1Producer.pathDigest(field: "generatedMetadataPaths", paths: generatedMetadataPaths),
            untrackedState: "NONE",
            untrackedPaths: [],
            untrackedPathsDigest: ProviderContractV11.payloadDigest(canonicalJSON: "{\"untrackedPaths\":[]}"),
            ignoredPaths: [],
            ignoredPathsDigest: ProviderContractV11.payloadDigest(canonicalJSON: "{\"ignoredPaths\":[]}"),
            submoduleState: "CLEAN",
            submoduleStatusDigest: String(repeating: "b", count: 64),
        )
        let terminalWorkspaceObservation = DesktopExecutionOwnerProtocolV2.WorkspaceObservation(
            branchRef: "main",
            worktreeStatusDigest: String(repeating: "b", count: 64),
            worktreeState: "CLEAN",
            indexState: "EMPTY",
            currentHead: String(repeating: "a", count: 40),
            workspaceIdentity: DesktopExecutionOwnerProtocolV2.WorkspaceIdentity(
                pathDigest: String(repeating: "c", count: 64),
                device: "7",
                inode: "42",
            ),
        )
        let facts = WriterLeaseNoChangeObservationFactsV1(
            organizationId: "11111111-1111-4111-8111-111111111111",
            workspaceId: "22222222-2222-4222-8222-222222222222",
            sessionId: "33333333-3333-4333-8333-333333333333",
            deviceId: "44444444-4444-4444-8444-444444444444",
            intentId: "intent-test",
            repositoryId: "55555555-5555-4555-8555-555555555555",
            goalId: "66666666-6666-4666-8666-666666666666",
            goalVersionId: "77777777-7777-4777-8777-777777777777",
            repositoryBindingId: "88888888-8888-4888-8888-888888888888",
            branch: "main",
            head: String(repeating: "a", count: 40),
            statusDigest: try WriterLeaseNoChangeObservationV1Producer.statusDigest(status),
            worktreeIdentity: WriterLeaseNoChangeWorktreeIdentityV1(
                pathDigest: String(repeating: "d", count: 64),
                device: "1", inode: "2", locationRevision: 3,
            ),
            requestId: "99999999-9999-4999-8999-999999999999",
            nonce: "nonce_1234567890",
            issuedAt: "2026-11-04T00:00:00.000Z",
            engineeringExecutionJobId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            executionRunId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            writerLeaseId: "writer-lease-test",
            writerEpoch: 1,
            writerFencingToken: 2,
            writerLeaseDigest: String(repeating: "e", count: 64),
            expectedHead: String(repeating: "a", count: 40),
            terminalProofDigest: String(repeating: "f", count: 64),
            terminalStatus: "completed",
            terminalChangedPathsDigest: status.changedPathsDigest,
            terminalWorkspaceObservationDigest: try WriterLeaseNoChangeObservationV1Producer.terminalWorkspaceObservationDigest(terminalWorkspaceObservation),
            sourceStatus: status,
        )

        let bytes = String(decoding: WriterLeaseNoChangeObservationV1Producer.canonicalBytes(facts: facts), as: UTF8.self)
        #expect(bytes.hasPrefix("PLANLOOP_WRITER_LEASE_NO_CHANGE_OBSERVATION_V1\n"))
        #expect(bytes.contains("WRITER_LEASE_NO_CHANGE_OBSERVATION"))
        #expect(bytes.contains("/v1/goals/66666666-6666-4666-8666-666666666666/writer-lease/no-change-closures"))
        #expect(bytes.contains("Sources/._Main.swift"))
        #expect(!bytes.contains("candidate_content_digest"))
        #expect(bytes.utf8.count == 2_645)
        #expect(SHA256.hash(data: Data(bytes.utf8)).map { String(format: "%02x", Int($0)) }.joined()
            == "12e401e218f9760422e0ead396577955c82e9a13f172d4213ca323a6857a66a7")
    }

    private struct RepositoryFixture {
        let url: URL
        let repoRoot: RepoRoot
    }

    private static func makeRepository() throws -> RepositoryFixture {
        let parent = ProcessInfo.processInfo.environment["PLANLOOP_NOCHANGE_TEST_PARENT"]
            .map { URL(fileURLWithPath: $0, isDirectory: true) }
            ?? FileManager.default.temporaryDirectory
        let url = parent.appendingPathComponent("no-change-observation-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        try git(["init", "-b", "main"], in: url)
        try git(["config", "user.name", "PlanLoop Test"], in: url)
        try git(["config", "user.email", "planloop-test@example.invalid"], in: url)
        try Data("base\n".utf8).write(to: url.appendingPathComponent("tracked.txt"))
        try git(["add", "tracked.txt"], in: url)
        try git(["commit", "-m", "initial"], in: url)
        let attributes = try FileManager.default.attributesOfItem(atPath: url.path)
        guard let device = attributes[.systemNumber] as? NSNumber,
              let inode = attributes[.systemFileNumber] as? NSNumber else {
            throw WriterLeaseNoChangeObservationV1Error.invalidIdentity
        }
        let root = RepoRoot(
            alias: "planloop",
            path: url.standardizedFileURL.path,
            normalizedRemoteIdentity: "https://example.test/planloop",
            defaultBranch: "main",
            observedHead: try String(contentsOf: url.appendingPathComponent(".git/HEAD"), encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines),
            observedStatusDigest: nil,
            filesystemDeviceId: device.stringValue,
            filesystemInode: inode.stringValue,
        )
        return RepositoryFixture(url: url, repoRoot: root)
    }

    private static func git(_ arguments: [String], in directory: URL) throws {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/git")
        process.arguments = ["--no-pager", "--no-optional-locks", "-C", directory.path] + arguments
        process.standardOutput = Pipe()
        process.standardError = Pipe()
        try process.run()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else {
            throw WriterLeaseNoChangeObservationV1Error.gitCommandFailed(arguments.joined(separator: " "))
        }
    }
}
