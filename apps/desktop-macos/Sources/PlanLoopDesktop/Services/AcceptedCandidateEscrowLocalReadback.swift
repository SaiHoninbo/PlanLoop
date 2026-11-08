import CryptoKit
import Darwin
import Foundation

struct AcceptedCandidateEscrowLocalCandidateV1: Sendable {
    let candidateContentDigest: String
    let acceptedDiffSha256: String
    let changedPathsDigest: String
    let changedPaths: [String]
    let files: [AcceptedCandidateEscrowFileIdentityV1]
}

enum AcceptedCandidateEscrowLocalReadbackError: Error {
    case invalidBinding
    case unavailable
    case insecureStorage
    case invalidManifest
    case identityMismatch
}

/// Rehydrates only one exact E1 object and returns a metadata-only projection.
/// Candidate bytes remain local and are never encoded into the Cloud request.
struct AcceptedCandidateEscrowLocalReadbackV1 {
    private struct VerifiedBytes {
        let metadata: AcceptedCandidateEscrowLocalCandidateV1
        var patch: Data
        var files: [(path: String, bytes: Data)]

        mutating func clear() {
            patch.resetBytes(in: 0..<patch.count)
            for index in files.indices { files[index].bytes.resetBytes(in: 0..<files[index].bytes.count) }
        }
    }
    private struct Manifest: Decodable {
        struct File: Decodable {
            let path: String
            let byteLength: Int
            let storageName: String
        }

        let schemaVersion: Int
        let jobId: String
        let executionRunId: String
        let writerLeaseId: String
        let writerEpoch: Int
        let writerFencingToken: Int
        let baselineCommit: String
        let candidateContentDigest: String
        let binaryPatchByteLength: Int
        let files: [File]
    }

    private static let maxFiles = 2_048
    private static let maxPatchBytes = 32 * 1024 * 1024
    private static let maxFileBytes = 32 * 1024 * 1024
    private static let maxTotalFileBytes = 32 * 1024 * 1024
    private static let maxManifestBytes = 2 * 1024 * 1024

    static func read(
        rootURL: URL,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
        expectedCandidateContentDigest: String,
        expectedChangedPathsDigest: String,
    ) throws -> AcceptedCandidateEscrowLocalCandidateV1 {
        var bytes = try readBytes(rootURL: rootURL, terminalContext: terminalContext, expectedCandidateContentDigest: expectedCandidateContentDigest, expectedChangedPathsDigest: expectedChangedPathsDigest)
        defer { bytes.clear() }
        return bytes.metadata
    }

    /// Local verifier-only callback. Reuses every E1 admission/readback check;
    /// raw candidate material is not added to a context, DTO, or persistence.
    @MainActor
    static func withVerifiedBytes<T>(
        rootURL: URL,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
        expectedCandidateContentDigest: String,
        expectedChangedPathsDigest: String,
        consume: @MainActor (AcceptedCandidateEscrowLocalCandidateV1, Data, [(path: String, bytes: Data)]) async throws -> T,
    ) async throws -> T {
        var bytes = try readBytes(rootURL: rootURL, terminalContext: terminalContext, expectedCandidateContentDigest: expectedCandidateContentDigest, expectedChangedPathsDigest: expectedChangedPathsDigest)
        defer { bytes.clear() }
        return try await consume(bytes.metadata, bytes.patch, bytes.files)
    }

    private static func readBytes(
        rootURL: URL,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
        expectedCandidateContentDigest: String,
        expectedChangedPathsDigest: String,
    ) throws -> VerifiedBytes {
        guard terminalContext.isValid,
              let terminalCandidateDigest = terminalContext.candidateContentDigest,
              terminalCandidateDigest.caseInsensitiveCompare(expectedCandidateContentDigest) == .orderedSame,
              expectedCandidateContentDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              expectedChangedPathsDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              rootURL.isFileURL,
              rootURL.path.hasPrefix("/"),
              rootURL.standardizedFileURL.path == rootURL.path else {
            throw AcceptedCandidateEscrowLocalReadbackError.invalidBinding
        }

        let expectedBindingName = try bindingDirectoryName(for: terminalContext)
        let rootFD = try openPrivateDirectory(path: rootURL.path)
        defer { _ = Darwin.close(rootFD) }
        let digestFD = try openPrivateDirectory(parentFD: rootFD, name: expectedCandidateContentDigest.lowercased())
        defer { _ = Darwin.close(digestFD) }
        let bindingFD = try openPrivateDirectory(parentFD: digestFD, name: expectedBindingName)
        defer { _ = Darwin.close(bindingFD) }

        let manifestBytes = try readPrivateFile(parentFD: bindingFD, name: "manifest.json", maximumBytes: maxManifestBytes)
        let manifestObject = try JSONSerialization.jsonObject(with: manifestBytes)
        guard let object = manifestObject as? [String: Any],
              Set(object.keys) == Set([
                  "schemaVersion", "jobId", "executionRunId", "writerLeaseId", "writerEpoch",
                  "writerFencingToken", "baselineCommit", "candidateContentDigest", "binaryPatchByteLength", "files",
              ]),
              let rawFiles = object["files"] as? [[String: Any]],
              rawFiles.allSatisfy({ Set($0.keys) == Set(["path", "byteLength", "storageName"]) }) else {
            throw AcceptedCandidateEscrowLocalReadbackError.invalidManifest
        }
        let manifest: Manifest
        do {
            manifest = try JSONDecoder().decode(Manifest.self, from: manifestBytes)
        } catch {
            throw AcceptedCandidateEscrowLocalReadbackError.invalidManifest
        }
        guard manifest.schemaVersion == 1,
              manifest.jobId.lowercased() == terminalContext.engineeringExecutionJobId.lowercased(),
              manifest.executionRunId.lowercased() == terminalContext.executionRunId.lowercased(),
              manifest.writerLeaseId == terminalContext.writerLeaseId,
              manifest.writerEpoch == terminalContext.writerEpoch,
              manifest.writerFencingToken == terminalContext.writerFencingToken,
              manifest.baselineCommit.caseInsensitiveCompare(terminalContext.expectedHead) == .orderedSame,
              manifest.candidateContentDigest.caseInsensitiveCompare(expectedCandidateContentDigest) == .orderedSame,
              manifest.binaryPatchByteLength > 0,
              manifest.binaryPatchByteLength <= maxPatchBytes,
              !manifest.files.isEmpty,
              manifest.files.count <= maxFiles,
              manifest.files.count == rawFiles.count else {
            throw AcceptedCandidateEscrowLocalReadbackError.identityMismatch
        }

        var binaryPatch = try readPrivateFile(
            parentFD: bindingFD,
            name: "binary-patch.bin",
            maximumBytes: maxPatchBytes,
        )
        defer { binaryPatch.resetBytes(in: 0..<binaryPatch.count) }
        guard binaryPatch.count == manifest.binaryPatchByteLength else {
            throw AcceptedCandidateEscrowLocalReadbackError.identityMismatch
        }

        var fileBytes: [(path: String, bytes: Data)] = []
        var identities: [AcceptedCandidateEscrowFileIdentityV1] = []
        var totalFileBytes = 0
        defer {
            for index in fileBytes.indices {
                fileBytes[index].bytes.resetBytes(in: 0..<fileBytes[index].bytes.count)
            }
        }
        var seen = Set<String>()
        for (index, file) in manifest.files.enumerated() {
            let storageName = "file-\(String(format: "%04d", index)).bin"
            guard file.storageName == storageName,
                  Self.isSafeRelativePath(file.path),
                  file.byteLength >= 0,
                  file.byteLength <= maxFileBytes,
                  file.byteLength <= maxTotalFileBytes - totalFileBytes,
                  seen.insert(file.path).inserted else {
                throw AcceptedCandidateEscrowLocalReadbackError.invalidManifest
            }
            var bytes = try readPrivateFile(parentFD: bindingFD, name: storageName, maximumBytes: maxFileBytes)
            defer { bytes.resetBytes(in: 0..<bytes.count) }
            guard bytes.count == file.byteLength else {
                throw AcceptedCandidateEscrowLocalReadbackError.identityMismatch
            }
            totalFileBytes += bytes.count
            let digest = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
            identities.append(AcceptedCandidateEscrowFileIdentityV1(path: file.path, byteLength: bytes.count, sha256: digest))
            fileBytes.append((file.path, bytes))
        }

        let actualCandidateDigest: String
        do {
            actualCandidateDigest = try ProviderContractV11.candidateContentIdentityV1Digest(
                baselineCommit: manifest.baselineCommit,
                binaryPatch: binaryPatch,
                files: fileBytes,
            )
        } catch {
            throw AcceptedCandidateEscrowLocalReadbackError.identityMismatch
        }
        guard actualCandidateDigest.caseInsensitiveCompare(expectedCandidateContentDigest) == .orderedSame else {
            throw AcceptedCandidateEscrowLocalReadbackError.identityMismatch
        }
        let changedPaths = manifest.files.map(\.path)
        guard try Self.changedPathsPayloadDigest(changedPaths) == expectedChangedPathsDigest.lowercased() else {
            throw AcceptedCandidateEscrowLocalReadbackError.identityMismatch
        }
        let patchDigest = SHA256.hash(data: binaryPatch).map { String(format: "%02x", $0) }.joined()
        let metadata = AcceptedCandidateEscrowLocalCandidateV1(
            candidateContentDigest: actualCandidateDigest,
            acceptedDiffSha256: patchDigest,
            changedPathsDigest: expectedChangedPathsDigest.lowercased(),
            changedPaths: changedPaths,
            files: identities,
        )
        return VerifiedBytes(metadata: metadata, patch: binaryPatch, files: fileBytes)
    }

    private static func bindingDirectoryName(for context: DesktopVerifiedTerminalExecutionContext) throws -> String {
        // The three identifiers are constrained to a JSON-safe alphabet by
        // DesktopVerifiedTerminalExecutionContext.isValid and the E1 producer.
        let value = "[\"\(context.engineeringExecutionJobId.lowercased())\",\"\(context.executionRunId.lowercased())\",\"\(context.writerLeaseId)\",\(context.writerEpoch),\(context.writerFencingToken)]"
        return SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    private static func isSafeRelativePath(_ path: String) -> Bool {
        guard !path.isEmpty,
              path == path.precomposedStringWithCanonicalMapping,
              path == path.trimmingCharacters(in: .whitespacesAndNewlines),
              path.utf8.count <= 512,
              !path.hasPrefix("/"),
              !path.contains("\\"),
              !path.contains("\0"),
              path != ".git",
              !path.hasPrefix(".git/") else { return false }
        let parts = path.split(separator: "/", omittingEmptySubsequences: false)
        return parts.allSatisfy { !$0.isEmpty && $0 != "." && $0 != ".." }
    }

    static func changedPathsPayloadDigest(_ changedPaths: [String]) throws -> String {
        struct Payload: Encodable { let changedPaths: [String] }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        let canonicalJSON = try encoder.encode(Payload(changedPaths: changedPaths.sorted { $0.utf16.lexicographicallyPrecedes($1.utf16) }))
        guard let json = String(data: canonicalJSON, encoding: .utf8) else {
            throw AcceptedCandidateEscrowLocalReadbackError.invalidManifest
        }
        let bytes = ProviderContractV11.canonicalBytes(domain: "EXECUTION_COMPANION_BRIDGE", fields: [("payload", json)])
        return SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    }

    private static func openPrivateDirectory(path: String) throws -> Int32 {
        guard path == URL(fileURLWithPath: path).standardizedFileURL.path,
              URL(fileURLWithPath: path).resolvingSymlinksInPath().standardizedFileURL.path == path else {
            throw AcceptedCandidateEscrowLocalReadbackError.insecureStorage
        }
        let descriptor = Darwin.open(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard descriptor >= 0 else { throw AcceptedCandidateEscrowLocalReadbackError.unavailable }
        do {
            try verifyPrivateDirectory(descriptor)
            return descriptor
        } catch {
            _ = Darwin.close(descriptor)
            throw error
        }
    }

    private static func openPrivateDirectory(parentFD: Int32, name: String) throws -> Int32 {
        guard !name.isEmpty, !name.contains("/"), name != ".", name != ".." else {
            throw AcceptedCandidateEscrowLocalReadbackError.invalidBinding
        }
        let descriptor = Darwin.openat(parentFD, name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard descriptor >= 0 else { throw AcceptedCandidateEscrowLocalReadbackError.unavailable }
        do {
            try verifyPrivateDirectory(descriptor)
            return descriptor
        } catch {
            _ = Darwin.close(descriptor)
            throw error
        }
    }

    private static func verifyPrivateDirectory(_ descriptor: Int32) throws {
        var info = stat()
        guard fstat(descriptor, &info) == 0,
              (info.st_mode & S_IFMT) == S_IFDIR,
              info.st_uid == getuid(),
              (info.st_mode & 0o077) == 0 else {
            throw AcceptedCandidateEscrowLocalReadbackError.insecureStorage
        }
    }

    private static func readPrivateFile(parentFD: Int32, name: String, maximumBytes: Int) throws -> Data {
        guard !name.isEmpty, !name.contains("/"), name != ".", name != ".." else {
            throw AcceptedCandidateEscrowLocalReadbackError.invalidManifest
        }
        let descriptor = Darwin.openat(parentFD, name, O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
        guard descriptor >= 0 else { throw AcceptedCandidateEscrowLocalReadbackError.unavailable }
        defer { _ = Darwin.close(descriptor) }
        var before = stat()
        guard fstat(descriptor, &before) == 0,
              (before.st_mode & S_IFMT) == S_IFREG,
              before.st_uid == getuid(),
              (before.st_mode & 0o077) == 0,
              before.st_size >= 0,
              before.st_size <= maximumBytes else {
            throw AcceptedCandidateEscrowLocalReadbackError.insecureStorage
        }
        let expectedSize = Int(before.st_size)
        var data = Data(count: expectedSize)
        var offset = 0
        while offset < expectedSize {
            let result = data.withUnsafeMutableBytes { buffer -> Int in
                guard let base = buffer.baseAddress else { return -1 }
                return Darwin.read(descriptor, base.advanced(by: offset), expectedSize - offset)
            }
            guard result > 0 else { throw AcceptedCandidateEscrowLocalReadbackError.unavailable }
            offset += result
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
            throw AcceptedCandidateEscrowLocalReadbackError.identityMismatch
        }
        return data
    }
}
