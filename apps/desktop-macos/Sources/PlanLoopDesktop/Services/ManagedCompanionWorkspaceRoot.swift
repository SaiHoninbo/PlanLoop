import Darwin
import Foundation

enum ManagedCompanionWorkspaceRootError: Error, Equatable {
    case applicationSupportDirectoryUnavailable
    case insecurePath
}

/// Desktop-owned private roots for disposable Companion worktrees and the
/// persistent, isolated Codex home. `GitIsolatedWorkspaceProvider` remains the
/// owner of each worktree's create and retire operations.
final class ManagedCompanionWorkspaceRoot {
    private let fileManager: FileManager
    private let applicationSupportDirectory: URL?

    init(
        applicationSupportDirectory: URL? = nil,
        fileManager: FileManager = .default,
    ) {
        self.applicationSupportDirectory = applicationSupportDirectory
            ?? fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
        self.fileManager = fileManager
    }

    var rootURL: URL? {
        managedCompanionDirectoryURL?
            .appendingPathComponent("workspaces", isDirectory: true)
    }

    var codexHomeURL: URL? {
        managedCompanionDirectoryURL?
            .appendingPathComponent("codex-home", isDirectory: true)
    }

    var candidateBytesURL: URL? {
        managedCompanionDirectoryURL?
            .appendingPathComponent("candidate-bytes-v1", isDirectory: true)
    }

    var continuationCheckpointURL: URL? {
        managedCompanionDirectoryURL?
            .appendingPathComponent("continuation-checkpoints-v1", isDirectory: true)
    }

    private var managedCompanionDirectoryURL: URL? {
        applicationSupportDirectory?
            .appendingPathComponent("PlanLoop Desktop", isDirectory: true)
            .appendingPathComponent("Managed Companion", isDirectory: true)
    }

    /// Creates or validates the Desktop-owned root before a child is launched.
    /// The path is local configuration only; it carries no Cloud authority.
    @discardableResult
    func prepare() throws -> URL {
        guard let managedCompanionDirectoryURL else {
            throw ManagedCompanionWorkspaceRootError.applicationSupportDirectoryUnavailable
        }
        _ = try preparePrivateDirectory(managedCompanionDirectoryURL)
        return try preparePrivateDirectory(rootURL)
    }

    /// Prepares a persistent, app-owned home for Codex-native login state.
    /// It is deliberately a sibling of disposable workspaces and never copies
    /// credentials from the user's personal home.
    @discardableResult
    func prepareCodexHome() throws -> URL {
        guard let managedCompanionDirectoryURL else {
            throw ManagedCompanionWorkspaceRootError.applicationSupportDirectoryUnavailable
        }
        _ = try preparePrivateDirectory(managedCompanionDirectoryURL)
        return try preparePrivateDirectory(codexHomeURL)
    }

    /// Persistent private local storage for content-addressed candidate bytes.
    /// This is local persistence only and is not an external-durability claim.
    @discardableResult
    func prepareCandidateBytesRoot() throws -> URL {
        guard let managedCompanionDirectoryURL else {
            throw ManagedCompanionWorkspaceRootError.applicationSupportDirectoryUnavailable
        }
        _ = try preparePrivateDirectory(managedCompanionDirectoryURL)
        return try preparePrivateDirectory(candidateBytesURL)
    }

    /// Persistent private cursor storage for same-Job/Run closeout resume.
    /// Checkpoints are separate from Codex credentials and candidate bytes.
    @discardableResult
    func prepareContinuationCheckpointRoot() throws -> URL {
        guard let managedCompanionDirectoryURL else {
            throw ManagedCompanionWorkspaceRootError.applicationSupportDirectoryUnavailable
        }
        _ = try preparePrivateDirectory(managedCompanionDirectoryURL)
        return try preparePrivateDirectory(continuationCheckpointURL)
    }

    /// Reconciliation reads existing records from all three managed roots.
    func existingReconciliationDirectories() throws -> (workspace: URL, codexHome: String, candidateBytes: String) {
        func validate(_ directory: URL?) throws -> URL {
            guard let directory,
                  let attributes = try? fileManager.attributesOfItem(atPath: directory.path),
                  (attributes[.type] as? FileAttributeType) == .typeDirectory,
                  !isSymlink(directory), isOwnedByCurrentUser(attributes),
                  let permissions = attributes[.posixPermissions] as? NSNumber,
                  permissions.intValue & 0o077 == 0,
                  let path = BundleRuntimeLocator.canonicalFilesystemPath(directory.path) else {
                throw ManagedCompanionWorkspaceRootError.insecurePath
            }
            return URL(fileURLWithPath: path, isDirectory: true)
        }
        _ = try validate(managedCompanionDirectoryURL)
        return (try validate(rootURL), try validate(codexHomeURL).path, try validate(candidateBytesURL).path)
    }

    private func preparePrivateDirectory(_ directory: URL?) throws -> URL {
        guard let directory,
              directory.isFileURL,
              directory.path.hasPrefix("/"),
              directory.path != "/",
              !directory.path.contains("\0") else {
            throw ManagedCompanionWorkspaceRootError.applicationSupportDirectoryUnavailable
        }

        try createDirectoryRejectingSymlink(directory)
        let attributes = try fileManager.attributesOfItem(atPath: directory.path)
        guard (attributes[.type] as? FileAttributeType) == .typeDirectory,
              !isSymlink(directory),
              isOwnedByCurrentUser(attributes) else {
            throw ManagedCompanionWorkspaceRootError.insecurePath
        }
        try fileManager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: directory.path)
        return directory.standardizedFileURL
    }

    private func createDirectoryRejectingSymlink(_ directory: URL) throws {
        if fileManager.fileExists(atPath: directory.path) {
            guard !isSymlink(directory) else { throw ManagedCompanionWorkspaceRootError.insecurePath }
            return
        }
        let parent = directory.deletingLastPathComponent()
        guard parent.path != directory.path else { throw ManagedCompanionWorkspaceRootError.insecurePath }
        try createDirectoryRejectingSymlink(parent)
        try fileManager.createDirectory(at: directory, withIntermediateDirectories: false)
    }

    private func isOwnedByCurrentUser(_ attributes: [FileAttributeKey: Any]) -> Bool {
        guard let owner = attributes[.ownerAccountID] as? NSNumber else { return false }
        return owner.uint32Value == getuid()
    }

    private func isSymlink(_ url: URL) -> Bool {
        (try? fileManager.destinationOfSymbolicLink(atPath: url.path)) != nil
    }
}
