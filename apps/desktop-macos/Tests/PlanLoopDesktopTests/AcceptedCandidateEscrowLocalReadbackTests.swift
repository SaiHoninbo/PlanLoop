import CryptoKit
import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite
struct AcceptedCandidateEscrowLocalReadbackTests {
    @Test
    func readbackReturnsMetadataOnlyForExactCandidateBytes() throws {
        let fixture = try makeFixture()
        defer { try? FileManager.default.removeItem(at: fixture.rootURL) }

        let result = try AcceptedCandidateEscrowLocalReadbackV1.read(
            rootURL: fixture.rootURL,
            terminalContext: fixture.context,
            expectedCandidateContentDigest: fixture.candidateDigest,
            expectedChangedPathsDigest: fixture.changedPathsDigest,
        )
        #expect(result.candidateContentDigest == fixture.candidateDigest)
        #expect(result.acceptedDiffSha256 == fixture.patchDigest)
        #expect(result.changedPathsDigest == fixture.changedPathsDigest)
        #expect(result.changedPaths == [fixture.path])
        #expect(result.files.count == 1)
        #expect(result.files[0].path == fixture.path)
        #expect(result.files[0].byteLength == fixture.fileBytes.count)
        #expect(result.files[0].sha256 == fixture.fileDigest)
    }

    @Test
    func readbackRejectsCandidateByteTampering() throws {
        let fixture = try makeFixture()
        defer { try? FileManager.default.removeItem(at: fixture.rootURL) }
        try Data("tampered".utf8).write(to: fixture.bindingURL.appendingPathComponent("file-0000.bin"))
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: fixture.bindingURL.appendingPathComponent("file-0000.bin").path)

        do {
            _ = try AcceptedCandidateEscrowLocalReadbackV1.read(
                rootURL: fixture.rootURL,
                terminalContext: fixture.context,
                expectedCandidateContentDigest: fixture.candidateDigest,
                expectedChangedPathsDigest: fixture.changedPathsDigest,
            )
            Issue.record("Tampered candidate bytes must not be accepted")
        } catch {
            #expect(error is AcceptedCandidateEscrowLocalReadbackError)
        }
    }

    @Test
    func readbackRejectsCandidateDigestThatDiffersFromTerminalContext() throws {
        let fixture = try makeFixture()
        defer { try? FileManager.default.removeItem(at: fixture.rootURL) }

        do {
            _ = try AcceptedCandidateEscrowLocalReadbackV1.read(
                rootURL: fixture.rootURL,
                terminalContext: fixture.context,
                expectedCandidateContentDigest: String(repeating: "0", count: 64),
                expectedChangedPathsDigest: fixture.changedPathsDigest,
            )
            Issue.record("A different candidate identity must fail closed")
        } catch {
            #expect(error is AcceptedCandidateEscrowLocalReadbackError)
        }
    }

    private struct Fixture {
        let rootURL: URL
        let bindingURL: URL
        let context: DesktopVerifiedTerminalExecutionContext
        let candidateDigest: String
        let patchDigest: String
        let fileDigest: String
        let changedPathsDigest: String
        let path: String
        let fileBytes: Data
    }

    private func makeFixture() throws -> Fixture {
        let jobId = "11111111-1111-4111-8111-111111111111"
        let runId = "22222222-2222-4222-8222-222222222222"
        let leaseId = "lease-1"
        let writerEpoch = 3
        let fencingToken = 9
        let baseline = String(repeating: "a", count: 40)
        let path = "Sources/Example.swift"
        let patch = Data("git binary patch fixture".utf8)
        let fileBytes = Data("let value = 42\n".utf8)
        let candidateDigest = try ProviderContractV11.candidateContentIdentityV1Digest(
            baselineCommit: baseline,
            binaryPatch: patch,
            files: [(path: path, bytes: fileBytes)],
        )
        let changedPathsDigest = try AcceptedCandidateEscrowLocalReadbackV1.changedPathsPayloadDigest([path])
        let patchDigest = Self.sha256(patch)
        let fileDigest = Self.sha256(fileBytes)
        let context = DesktopVerifiedTerminalExecutionContext(
            organizationId: "33333333-3333-4333-8333-333333333333",
            workspaceId: "44444444-4444-4444-8444-444444444444",
            sessionId: "55555555-5555-4555-8555-555555555555",
            membershipId: "66666666-6666-4666-8666-666666666666",
            deviceId: "77777777-7777-4777-8777-777777777777",
            intentId: "intent-1",
            repositoryId: "88888888-8888-4888-8888-888888888888",
            goalId: "99999999-9999-4999-8999-999999999999",
            goalVersionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            repositoryBindingId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            authorityRevision: 1,
            engineeringExecutionJobId: jobId,
            executionRunId: runId,
            writerLeaseId: leaseId,
            writerEpoch: writerEpoch,
            writerFencingToken: fencingToken,
            expectedHead: baseline,
            terminalProofDigest: String(repeating: "c", count: 64),
            terminalStatus: "COMPLETED",
            canonicalHead: baseline,
            changedPathsDigest: changedPathsDigest,
            candidateContentDigest: candidateDigest,
            retainedAt: "2026-10-03T00:00:00.000Z",
        )

        let rootURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("accepted-escrow-local-readback-\(UUID().uuidString)", isDirectory: true)
            .resolvingSymlinksInPath()
        try FileManager.default.createDirectory(at: rootURL, withIntermediateDirectories: true)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: rootURL.path)
        let digestURL = rootURL.appendingPathComponent(candidateDigest, isDirectory: true)
        try FileManager.default.createDirectory(at: digestURL, withIntermediateDirectories: false)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: digestURL.path)
        let bindingMaterial = "[\"\(jobId)\",\"\(runId)\",\"\(leaseId)\",\(writerEpoch),\(fencingToken)]"
        let bindingKey = Self.sha256(Data(bindingMaterial.utf8))
        let bindingURL = digestURL.appendingPathComponent(bindingKey, isDirectory: true)
        try FileManager.default.createDirectory(at: bindingURL, withIntermediateDirectories: false)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: bindingURL.path)

        try patch.write(to: bindingURL.appendingPathComponent("binary-patch.bin"))
        try Data("manifest placeholder".utf8).write(to: bindingURL.appendingPathComponent("manifest.json"))
        try fileBytes.write(to: bindingURL.appendingPathComponent("file-0000.bin"))
        for file in ["binary-patch.bin", "manifest.json", "file-0000.bin"] {
            try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: bindingURL.appendingPathComponent(file).path)
        }
        let manifest: [String: Any] = [
            "schemaVersion": 1,
            "jobId": jobId,
            "executionRunId": runId,
            "writerLeaseId": leaseId,
            "writerEpoch": writerEpoch,
            "writerFencingToken": fencingToken,
            "baselineCommit": baseline,
            "candidateContentDigest": candidateDigest,
            "binaryPatchByteLength": patch.count,
            "files": [["path": path, "byteLength": fileBytes.count, "storageName": "file-0000.bin"]],
        ]
        try JSONSerialization.data(withJSONObject: manifest).write(to: bindingURL.appendingPathComponent("manifest.json"))
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: bindingURL.appendingPathComponent("manifest.json").path)

        return Fixture(
            rootURL: rootURL,
            bindingURL: bindingURL,
            context: context,
            candidateDigest: candidateDigest,
            patchDigest: patchDigest,
            fileDigest: fileDigest,
            changedPathsDigest: changedPathsDigest,
            path: path,
            fileBytes: fileBytes,
        )
    }

    private static func sha256(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }
}
