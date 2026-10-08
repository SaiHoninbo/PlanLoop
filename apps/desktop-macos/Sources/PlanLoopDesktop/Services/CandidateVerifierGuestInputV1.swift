import CryptoKit
import Foundation
import Darwin

/// Short-lived verifier input derived from an already materialized candidate.
/// It contains identities, not source bytes, permissions, or persisted truth.
/// The content digest retains the existing Candidate Content Identity V1.
struct CandidateVerifierGuestInputV1 {
    let rootURL: URL
    let descriptorDigest: String
    let treeDigest: String

    static func prepare(candidate: MaterializedCandidateV1, input: CandidateVerifierMaterialInputV1, under parent: URL) throws -> Self {
        let digest = try ProviderContractV11.candidateContentIdentityV1Digest(
            baselineCommit: input.baselineCommit, binaryPatch: input.binaryPatch, files: input.files.map { ($0.path, $0.bytes) }
        )
        guard digest == input.candidateContentDigest, digest == candidate.candidateContentDigest else {
            throw QemuReadonlyVerifierRunnerV1Error.candidateIdentityMismatch
        }
        let files = input.files.sorted { $0.path.utf8.lexicographicallyPrecedes($1.path.utf8) }
        var identity = Data("\(input.baselineCommit.lowercased())\n\(sha256(input.binaryPatch))\n\(files.count)\n".utf8)
        for entry in files {
            guard safePath(entry.path) else { throw QemuReadonlyVerifierRunnerV1Error.candidateVerificationInputRejected }
            let url = candidate.rootURL.appendingPathComponent(entry.path)
            let kind: String
            switch entry.kind {
            case .deletedFile:
                guard entry.bytes.isEmpty, !FileManager.default.fileExists(atPath: url.path),
                      (try? FileManager.default.destinationOfSymbolicLink(atPath: url.path)) == nil else {
                    throw QemuReadonlyVerifierRunnerV1Error.candidateVerificationInputRejected
                }
                kind = "absent"
            case .regularFile, .renamedFile:
                guard try hashRegularFile(url, root: candidate.rootURL) == (entry.bytes.count, sha256(entry.bytes)) else {
                    throw QemuReadonlyVerifierRunnerV1Error.candidateVerificationInputRejected
                }
                kind = "regular"
            default: throw QemuReadonlyVerifierRunnerV1Error.candidateVerificationInputRejected
            }
            identity.append(Data("\(Data(entry.path.utf8).base64EncodedString())\t\(kind)\t\(entry.bytes.count)\t\(sha256(entry.bytes))\n".utf8))
        }
        let tree = try treeManifest(candidate)
        guard identity.count <= 2_097_152, tree.count <= 32 * 1_048_576 else {
            throw QemuReadonlyVerifierRunnerV1Error.candidateVerificationInputRejected
        }
        let root = parent.appendingPathComponent("planloop-verifier-input-\(UUID().uuidString.lowercased())")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        do {
            for (name, bytes) in [("identity.tsv", identity), ("tree.tsv", tree)] {
                let url = root.appendingPathComponent(name)
                try bytes.write(to: url, options: .withoutOverwriting)
                try FileManager.default.setAttributes([.posixPermissions: 0o400], ofItemAtPath: url.path)
            }
            let descriptorDigest = sha256(Data("\(sha256(identity))\n\(sha256(tree))\n".utf8))
            return Self(rootURL: root, descriptorDigest: descriptorDigest, treeDigest: sha256(tree))
        } catch {
            try? FileManager.default.removeItem(at: root)
            throw error
        }
    }

    func dispose() { try? FileManager.default.removeItem(at: rootURL) }

    /// Independent readback after guest completion detects host-side races as
    /// well as mutations. Modes are reduced only to the executable bit because
    /// the materializer intentionally removes write permission.
    static func treeManifest(_ candidate: MaterializedCandidateV1) throws -> Data {
        let root = candidate.rootURL.resolvingSymlinksInPath().standardizedFileURL
        guard let enumerator = FileManager.default.enumerator(at: root, includingPropertiesForKeys: [.isDirectoryKey, .isRegularFileKey, .isSymbolicLinkKey]) else {
            throw QemuReadonlyVerifierRunnerV1Error.candidateVerificationInputRejected
        }
        var paths = Set<String>()
        var rows: [(String, String)] = []
        var total = 0
        for case let url as URL in enumerator {
            let values = try url.resourceValues(forKeys: [.isDirectoryKey, .isRegularFileKey, .isSymbolicLinkKey])
            let canonicalURL = url.resolvingSymlinksInPath().standardizedFileURL
            guard values.isSymbolicLink != true, canonicalURL.path.hasPrefix(root.path + "/") else {
                throw QemuReadonlyVerifierRunnerV1Error.candidateVerificationInputRejected
            }
            if values.isDirectory == true { continue }
            guard canonicalURL.path == url.standardizedFileURL.path else { throw QemuReadonlyVerifierRunnerV1Error.candidateVerificationInputRejected }
            guard values.isRegularFile == true else { throw QemuReadonlyVerifierRunnerV1Error.candidateVerificationInputRejected }
            let path = String(canonicalURL.path.dropFirst(root.path.count + 1))
            guard safePath(path), paths.insert(path).inserted, paths.count <= 100_000 else {
                throw QemuReadonlyVerifierRunnerV1Error.candidateVerificationInputRejected
            }
            let (length, digest) = try hashRegularFile(canonicalURL, root: root)
            total += length
            guard total <= 2 * 1024 * 1024 * 1024 else { throw QemuReadonlyVerifierRunnerV1Error.candidateVerificationInputRejected }
            let mode = (try FileManager.default.attributesOfItem(atPath: url.path)[.posixPermissions] as? NSNumber)?.intValue ?? 0
            let encoded = Data(path.utf8).base64EncodedString()
            rows.append((encoded, "\(encoded)\t\(mode & 0o111 == 0 ? 0 : 1)\t\(length)\t\(digest)\n"))
        }
        guard paths == Set(candidate.materializedPaths) else { throw QemuReadonlyVerifierRunnerV1Error.candidateVerificationInputRejected }
        return Data(rows.sorted { $0.0.utf8.lexicographicallyPrecedes($1.0.utf8) }.map(\.1).joined().utf8)
    }

    static func sha256(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }
    private static func safePath(_ path: String) -> Bool {
        !path.isEmpty && path.utf8.count <= 4_096 && !path.hasPrefix("/") && !path.contains("\\") &&
        !path.unicodeScalars.contains(where: { $0.value < 32 || $0.value == 127 }) &&
        !path.split(separator: "/", omittingEmptySubsequences: false).contains(where: { $0.isEmpty || $0 == "." || $0 == ".." })
    }
    private static func hashRegularFile(_ url: URL, root: URL) throws -> (Int, String) {
        guard url.path.hasPrefix(root.path + "/"), url.resolvingSymlinksInPath().standardizedFileURL.path == url.path else {
            throw QemuReadonlyVerifierRunnerV1Error.candidateVerificationInputRejected
        }
        let fd = open(url.path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
        guard fd >= 0 else { throw QemuReadonlyVerifierRunnerV1Error.candidateVerificationInputRejected }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        defer { try? handle.close() }
        var before = stat(), after = stat(), pathAfter = stat()
        guard fstat(fd, &before) == 0, before.st_mode & S_IFMT == S_IFREG,
              before.st_size >= 0, before.st_size <= 2 * 1024 * 1024 * 1024 else {
            throw QemuReadonlyVerifierRunnerV1Error.candidateVerificationInputRejected
        }
        var hasher = SHA256()
        var count = 0
        while let bytes = try handle.read(upToCount: 1_048_576), !bytes.isEmpty { count += bytes.count; hasher.update(data: bytes) }
        guard fstat(fd, &after) == 0, lstat(url.path, &pathAfter) == 0,
              before.st_dev == after.st_dev, before.st_ino == after.st_ino, before.st_size == after.st_size,
              before.st_mode == after.st_mode, before.st_nlink == after.st_nlink,
              before.st_mtimespec.tv_sec == after.st_mtimespec.tv_sec, before.st_mtimespec.tv_nsec == after.st_mtimespec.tv_nsec,
              before.st_ctimespec.tv_sec == after.st_ctimespec.tv_sec, before.st_ctimespec.tv_nsec == after.st_ctimespec.tv_nsec,
              pathAfter.st_dev == after.st_dev, pathAfter.st_ino == after.st_ino, pathAfter.st_mode == after.st_mode,
              count == before.st_size, url.resolvingSymlinksInPath().standardizedFileURL.path == url.path else {
            throw QemuReadonlyVerifierRunnerV1Error.candidateVerificationInputRejected
        }
        return (count, hasher.finalize().map { String(format: "%02x", $0) }.joined())
    }
}
