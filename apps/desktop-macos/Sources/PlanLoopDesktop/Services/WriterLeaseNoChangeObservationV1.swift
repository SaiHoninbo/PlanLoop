import CryptoKit
import Foundation

struct WriterLeaseNoChangeWorktreeIdentityV1: Codable, Equatable, Sendable {
    let pathDigest: String
    let device: String
    let inode: String
    let locationRevision: Int
}

struct WriterLeaseNoChangeSourceStatusV1: Codable, Equatable, Sendable {
    let policyVersion: String
    let gitStatusOutputDigest: String
    let indexState: String
    let worktreeState: String
    let changedPaths: [String]
    let changedPathsDigest: String
    let generatedMetadataPaths: [String]
    let generatedMetadataPathsDigest: String
    let untrackedState: String
    let untrackedPaths: [String]
    let untrackedPathsDigest: String
    let ignoredPaths: [String]
    let ignoredPathsDigest: String
    let submoduleState: String
    let submoduleStatusDigest: String
}

struct WriterLeaseNoChangeObservationFactsV1: Codable, Equatable, Sendable {
    let organizationId: String
    let workspaceId: String
    let sessionId: String
    let deviceId: String
    let intentId: String
    let repositoryId: String
    let goalId: String
    let goalVersionId: String
    let repositoryBindingId: String
    let branch: String
    let head: String
    let statusDigest: String
    let worktreeIdentity: WriterLeaseNoChangeWorktreeIdentityV1
    let requestId: String
    let nonce: String
    let issuedAt: String
    let engineeringExecutionJobId: String
    let executionRunId: String
    let writerLeaseId: String
    let writerEpoch: Int
    let writerFencingToken: Int
    let writerLeaseDigest: String
    let expectedHead: String
    let terminalProofDigest: String
    let terminalStatus: String
    let terminalChangedPathsDigest: String
    let terminalWorkspaceObservationDigest: String
    let sourceStatus: WriterLeaseNoChangeSourceStatusV1
}

struct WriterLeaseNoChangeObservationEnvelopeV1: Codable, Equatable, Sendable {
    let requestVersion: Int
    let purpose: String
    let facts: WriterLeaseNoChangeObservationFactsV1
    let signature: String
}

enum WriterLeaseNoChangeObservationV1Error: Error {
    case invalidIdentity
    case repositoryDirty(indexState: String, worktreeState: String, untrackedState: String, untrackedCount: Int, generatedMetadataCount: Int, statusRecordCount: Int, submoduleState: String)
    case invalidRepositoryStatus
    case gitCommandFailed(String)
}

/// Collects complete, fresh Git status and worktree identity from one exact
/// registered root immediately before signing. Device/inode are current
/// observation values; Cloud authority remains the enrolled device plus its
/// registered path digest and location revision.
enum WriterLeaseNoChangeObservationV1Producer {
    static func sourceStatus(root: RepoRoot) throws -> WriterLeaseNoChangeSourceStatusV1 {
        guard URL(fileURLWithPath: root.path).standardizedFileURL.path == root.path,
              root.filesystemDeviceId?.range(of: "^[0-9]{1,32}$", options: .regularExpression) != nil,
              root.filesystemInode?.range(of: "^[0-9]{1,32}$", options: .regularExpression) != nil else {
            throw WriterLeaseNoChangeObservationV1Error.invalidIdentity
        }

        let statusBytes = try git(arguments: ["status", "--porcelain=v2", "-z", "--untracked-files=all", "--ignore-submodules=none"], root: root.path)
        let changedBytes = try git(arguments: ["diff", "--name-only", "-z", "HEAD", "--"], root: root.path)
        let stagedBytes = try git(arguments: ["diff", "--cached", "--name-only", "-z", "HEAD", "--"], root: root.path)
        let untrackedBytes = try git(arguments: ["ls-files", "--others", "--exclude-standard", "-z"], root: root.path)
        let ignoredBytes = try git(arguments: ["ls-files", "--others", "--ignored", "--exclude-standard", "-z"], root: root.path)
        let submoduleBytes = try git(arguments: ["submodule", "status", "--recursive"], root: root.path)

        let changedPaths = try paths(changedBytes)
        let rawUntrackedPaths = try paths(untrackedBytes)
        let rawIgnoredPaths = try paths(ignoredBytes)
        var generatedMetadataCandidates: [String] = []
        for path in Set(rawUntrackedPaths) {
            if isAppleDoubleMetadataPath(path, rootPath: root.path, untrackedPaths: rawUntrackedPaths) {
                generatedMetadataCandidates.append(path)
            }
        }
        let generatedMetadataPaths = javascriptSorted(generatedMetadataCandidates)
        let generatedMetadataSet = Set(generatedMetadataPaths)
        let untrackedPaths = rawUntrackedPaths.filter { !generatedMetadataSet.contains($0) }
        let ignoredPaths = rawIgnoredPaths
        let statusRecords = statusBytes.split(separator: 0, omittingEmptySubsequences: true)
            .map { String(decoding: $0, as: UTF8.self) }
        let statusContainsOnlyAppleDoubleMetadata = statusRecords.allSatisfy { record in
            record.hasPrefix("? ") && generatedMetadataSet.contains(String(record.dropFirst(2)))
        }
        let submoduleLines = String(decoding: submoduleBytes, as: UTF8.self)
            .split(whereSeparator: \.isNewline)
        let submodulesClean = submoduleLines.allSatisfy { $0.first == " " }
        let indexState = stagedBytes.isEmpty ? "EMPTY" : "CONTAMINATED"
        let worktreeState = changedPaths.isEmpty && untrackedPaths.isEmpty && statusContainsOnlyAppleDoubleMetadata ? "CLEAN" : "DIRTY"
        let untrackedState = untrackedPaths.isEmpty ? "NONE" : "PRESENT"
        let submoduleState = submodulesClean ? "CLEAN" : "DIRTY"
        let changedPathsDigest = try pathDigest(field: "changedPaths", paths: changedPaths)
        let generatedMetadataPathsDigest = try pathDigest(field: "generatedMetadataPaths", paths: generatedMetadataPaths)
        let untrackedPathsDigest = try pathDigest(field: "untrackedPaths", paths: untrackedPaths)
        let ignoredPathsDigest = try pathDigest(field: "ignoredPaths", paths: ignoredPaths)
        let source = WriterLeaseNoChangeSourceStatusV1(
            policyVersion: "PLANLOOP_WRITER_LEASE_NO_CHANGE_SOURCE_STATUS_V1",
            gitStatusOutputDigest: sha256(statusBytes),
            indexState: indexState,
            worktreeState: worktreeState,
            changedPaths: changedPaths,
            changedPathsDigest: changedPathsDigest,
            generatedMetadataPaths: generatedMetadataPaths,
            generatedMetadataPathsDigest: generatedMetadataPathsDigest,
            untrackedState: untrackedState,
            untrackedPaths: untrackedPaths,
            untrackedPathsDigest: untrackedPathsDigest,
            ignoredPaths: ignoredPaths,
            ignoredPathsDigest: ignoredPathsDigest,
            submoduleState: submoduleState,
            submoduleStatusDigest: sha256(submoduleBytes),
        )
        guard changedPaths.count <= 2_048,
              untrackedPaths.count <= 2_048,
              generatedMetadataPaths.count <= 4_096,
              ignoredPaths.count <= 4_096,
              changedPaths == javascriptSorted(changedPaths),
              generatedMetadataPaths == javascriptSorted(generatedMetadataPaths),
              untrackedPaths == javascriptSorted(untrackedPaths),
              ignoredPaths == javascriptSorted(ignoredPaths) else {
            throw WriterLeaseNoChangeObservationV1Error.invalidRepositoryStatus
        }
        guard indexState == "EMPTY", worktreeState == "CLEAN", untrackedState == "NONE", submoduleState == "CLEAN" else {
            throw WriterLeaseNoChangeObservationV1Error.repositoryDirty(
                indexState: indexState,
                worktreeState: worktreeState,
                untrackedState: untrackedState,
                untrackedCount: untrackedPaths.count,
                generatedMetadataCount: generatedMetadataPaths.count,
                statusRecordCount: statusRecords.count,
                submoduleState: submoduleState,
            )
        }
        return source
    }

    static func statusDigest(_ status: WriterLeaseNoChangeSourceStatusV1) throws -> String {
        let object: [String: Any] = [
            "policyVersion": status.policyVersion,
            "gitStatusOutputDigest": status.gitStatusOutputDigest.lowercased(),
            "indexState": status.indexState,
            "worktreeState": status.worktreeState,
            "changedPaths": status.changedPaths,
            "changedPathsDigest": status.changedPathsDigest.lowercased(),
            "generatedMetadataPaths": status.generatedMetadataPaths,
            "generatedMetadataPathsDigest": status.generatedMetadataPathsDigest.lowercased(),
            "untrackedState": status.untrackedState,
            "untrackedPaths": status.untrackedPaths,
            "untrackedPathsDigest": status.untrackedPathsDigest.lowercased(),
            "ignoredPaths": status.ignoredPaths,
            "ignoredPathsDigest": status.ignoredPathsDigest.lowercased(),
            "submoduleState": status.submoduleState,
            "submoduleStatusDigest": status.submoduleStatusDigest.lowercased(),
        ]
        return try payloadDigest(object)
    }

    static func terminalWorkspaceObservationDigest(
        _ workspace: DesktopExecutionOwnerProtocolV2.WorkspaceObservation,
    ) throws -> String {
        guard let branchRef = workspace.branchRef,
              let worktreeStatusDigest = workspace.worktreeStatusDigest,
              let identity = workspace.workspaceIdentity,
              workspace.indexState == "EMPTY",
              workspace.worktreeState == "CLEAN",
              workspace.currentHead.range(of: "^(?:[a-f0-9]{40}|[a-f0-9]{64})$", options: .regularExpression) != nil,
              worktreeStatusDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              identity.pathDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              identity.device.range(of: "^[0-9]{1,32}$", options: .regularExpression) != nil,
              identity.inode.range(of: "^[1-9][0-9]{0,31}$", options: .regularExpression) != nil else {
            throw WriterLeaseNoChangeObservationV1Error.invalidIdentity
        }
        return try payloadDigest([
            "branchRef": branchRef,
            "worktreeStatusDigest": worktreeStatusDigest.lowercased(),
            "worktreeState": workspace.worktreeState,
            "indexState": workspace.indexState,
            "currentHead": workspace.currentHead.lowercased(),
            "workspaceIdentity": [
                "pathDigest": identity.pathDigest.lowercased(),
                "device": identity.device,
                "inode": identity.inode,
            ],
        ])
    }

    static func canonicalBytes(facts: WriterLeaseNoChangeObservationFactsV1) -> Data {
        ProviderContractV11.writerLeaseNoChangeObservationV1Bytes(facts: facts)
    }

    private static func paths(_ data: Data) throws -> [String] {
        if data.isEmpty { return [] }
        var result: [String] = []
        for part in data.split(separator: 0, omittingEmptySubsequences: true) {
            guard let path = String(data: Data(part), encoding: .utf8),
                  !path.isEmpty,
                  path == path.precomposedStringWithCanonicalMapping,
                  !path.hasPrefix("/"), !path.contains("\\"),
                  path.rangeOfCharacter(from: .controlCharacters) == nil,
                  !path.split(separator: "/", omittingEmptySubsequences: false).contains(where: { $0 == "." || $0 == ".." }) else {
                throw WriterLeaseNoChangeObservationV1Error.invalidRepositoryStatus
            }
            result.append(path)
        }
        return javascriptSorted(Array(Set(result)))
    }

    private static func isAppleDoubleMetadataPath(_ path: String, rootPath: String, untrackedPaths: [String]) -> Bool {
        let basename = (path as NSString).lastPathComponent
        guard basename.hasPrefix("._"), basename.count > 2 else { return false }
        let siblingName = String(basename.dropFirst(2))
        guard !siblingName.isEmpty else { return false }
        let parentPath = (path as NSString).deletingLastPathComponent
        let siblingPath = parentPath.isEmpty ? siblingName : "\(parentPath)/\(siblingName)"
        // A sidecar beside a newly untracked source file is not sufficient to
        // classify that source file as metadata.
        guard !untrackedPaths.contains(siblingPath) else { return false }
        let rootURL = URL(fileURLWithPath: rootPath, isDirectory: true)
        let sidecarURL = rootURL.appendingPathComponent(path, isDirectory: false)
        let siblingURL = rootURL.appendingPathComponent(siblingPath, isDirectory: false)
        guard FileManager.default.fileExists(atPath: siblingURL.path),
              let attributes = try? FileManager.default.attributesOfItem(atPath: sidecarURL.path),
              attributes[.type] as? FileAttributeType == .typeRegular,
              let data = try? Data(contentsOf: sidecarURL, options: [.mappedIfSafe]), data.count >= 26 else { return false }
        let magic = Data(data.prefix(4))
        let version = Data(data.dropFirst(4).prefix(4))
        return magic == Data([0x00, 0x05, 0x16, 0x07])
            && (version == Data([0x00, 0x01, 0x00, 0x00]) || version == Data([0x00, 0x02, 0x00, 0x00]))
    }

    private static func git(arguments: [String], root: String) throws -> Data {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/git")
        process.arguments = ["--no-pager", "--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false", "-C", root] + arguments
        let output = Pipe()
        process.standardOutput = output
        process.standardError = Pipe()
        do { try process.run() } catch { throw WriterLeaseNoChangeObservationV1Error.gitCommandFailed(arguments.joined(separator: " ")) }
        let bytes = output.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        guard process.terminationStatus == 0, bytes.count <= 8 * 1024 * 1024 else {
            throw WriterLeaseNoChangeObservationV1Error.gitCommandFailed(arguments.joined(separator: " "))
        }
        return bytes
    }

    static func pathDigest(field: String, paths: [String]) throws -> String {
        try payloadDigest([field: javascriptSorted(paths)])
    }

    private static func javascriptSorted(_ values: [String]) -> [String] {
        values.sorted { left, right in left.utf16.lexicographicallyPrecedes(right.utf16) }
    }

    private static func payloadDigest(_ object: [String: Any]) throws -> String {
        guard let json = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys, .withoutEscapingSlashes]),
              let string = String(data: json, encoding: .utf8) else {
            throw WriterLeaseNoChangeObservationV1Error.invalidRepositoryStatus
        }
        return ProviderContractV11.payloadDigest(canonicalJSON: string)
    }

    private static func sha256(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", Int($0)) }.joined()
    }
}
