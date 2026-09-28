import Darwin
import Foundation

enum ManagedCompanionWorkspaceRootError: Error, Equatable {
    case applicationSupportDirectoryUnavailable
    case insecurePath
}

/// Desktop-owned parent directory for disposable Companion worktrees.
/// `GitIsolatedWorkspaceProvider` remains the owner of each worktree's create
/// and retire operations; this store only prepares the private managed root.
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
        applicationSupportDirectory?
            .appendingPathComponent("PlanLoop Desktop", isDirectory: true)
            .appendingPathComponent("Managed Companion", isDirectory: true)
            .appendingPathComponent("workspaces", isDirectory: true)
    }

    /// Creates or validates the Desktop-owned root before a child is launched.
    /// The path is local configuration only; it carries no Cloud authority.
    @discardableResult
    func prepare() throws -> URL {
        guard let rootURL,
              rootURL.isFileURL,
              rootURL.path.hasPrefix("/"),
              rootURL.path != "/",
              !rootURL.path.contains("\0") else {
            throw ManagedCompanionWorkspaceRootError.applicationSupportDirectoryUnavailable
        }

        try createDirectoryRejectingSymlink(rootURL)
        let attributes = try fileManager.attributesOfItem(atPath: rootURL.path)
        guard (attributes[.type] as? FileAttributeType) == .typeDirectory,
              !isSymlink(rootURL),
              isOwnedByCurrentUser(attributes) else {
            throw ManagedCompanionWorkspaceRootError.insecurePath
        }
        try fileManager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: rootURL.path)
        return rootURL.standardizedFileURL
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
