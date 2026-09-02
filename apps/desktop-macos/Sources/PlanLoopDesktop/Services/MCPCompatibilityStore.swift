import CryptoKit
import Darwin
import Foundation

/// Desktop-owned persistence for compatibility observations.  This store is
/// deliberately separate from configuration and never treats malformed data
/// as evidence of a compatible connector.
final class MCPCompatibilityStore {
    let fileURL: URL
    private let fileManager: FileManager
    private(set) var malformedStateURL: URL?
    private(set) var malformedStateDigest: String?
    private(set) var isMalformed = false

    init(fileURL: URL? = nil, fileManager: FileManager = .default) {
        self.fileManager = fileManager
        if let fileURL {
            self.fileURL = fileURL
        } else {
            let directory = fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
                .appendingPathComponent("PlanLoop Desktop", isDirectory: true)
            self.fileURL = directory.appendingPathComponent("mcp-compatibility.json")
        }
    }

    func load() -> MCPCompatibilityDocument {
        var directoryPrepared = false
        do {
            try prepareDirectory()
            directoryPrepared = true
            guard fileManager.fileExists(atPath: fileURL.path) else { return MCPCompatibilityDocument() }
            try ensureRegularPrivateFile(fileURL)
            let attributes = try fileManager.attributesOfItem(atPath: fileURL.path)
            guard (attributes[.size] as? NSNumber)?.intValue ?? 0 <= 1_048_576 else {
                throw MCPCompatibilityStoreError.invalidDocument
            }
            let data = try Data(contentsOf: fileURL)
            let decoder = JSONDecoder()
            decoder.dateDecodingStrategy = .iso8601
            let document = try decoder.decode(MCPCompatibilityDocument.self, from: data)
            guard document.schemaVersion == MCPCompatibilityDocument.currentSchemaVersion,
                  (try? document.validated()) != nil else {
                preserveMalformed(data)
                isMalformed = true
                return MCPCompatibilityDocument()
            }
            return document
        } catch {
            // Only read bytes after a regular-file check.  In particular, a
            // symlink or directory at this path must never be followed.
            if directoryPrepared, fileManager.fileExists(atPath: fileURL.path), !isSymlink(fileURL),
               let attributes = try? fileManager.attributesOfItem(atPath: fileURL.path),
               (attributes[.type] as? FileAttributeType) == .typeRegular,
               let data = try? Data(contentsOf: fileURL), data.count <= 1_048_576 {
                preserveMalformed(data)
            }
            isMalformed = true
            return MCPCompatibilityDocument()
        }
    }

    func save(_ document: MCPCompatibilityDocument) throws {
        guard !isMalformed, document.schemaVersion == MCPCompatibilityDocument.currentSchemaVersion,
              (try? document.validated()) != nil else {
            throw MCPCompatibilityStoreError.invalidDocument
        }
        try prepareDirectory()
        if fileManager.fileExists(atPath: fileURL.path) { try ensureRegularPrivateFile(fileURL) }
        if fileManager.fileExists(atPath: fileURL.path),
           let data = try? Data(contentsOf: fileURL),
           (try? decode(data)) == nil {
            preserveMalformed(data)
            isMalformed = true
            throw MCPCompatibilityStoreError.invalidDocument
        }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        encoder.dateEncodingStrategy = .iso8601
        let data = try encoder.encode(document)
        guard data.count <= 1_048_576 else { throw MCPCompatibilityStoreError.invalidDocument }
        let temporaryURL = fileURL.deletingLastPathComponent()
            .appendingPathComponent(".mcp-compatibility.\(UUID().uuidString).tmp")
        guard !fileManager.fileExists(atPath: temporaryURL.path) else { throw MCPCompatibilityStoreError.atomicWriteFailed }
        try data.write(to: temporaryURL, options: [.atomic])
        try fileManager.setAttributes([.posixPermissions: 0o600], ofItemAtPath: temporaryURL.path)
        if let handle = try? FileHandle(forWritingTo: temporaryURL) {
            try? handle.synchronize()
            try? handle.close()
        }
        do {
            if fileManager.fileExists(atPath: fileURL.path) {
                _ = try fileManager.replaceItemAt(fileURL, withItemAt: temporaryURL)
            } else {
                try fileManager.moveItem(at: temporaryURL, to: fileURL)
            }
            try fileManager.setAttributes([.posixPermissions: 0o600], ofItemAtPath: fileURL.path)
        } catch {
            try? fileManager.removeItem(at: temporaryURL)
            throw MCPCompatibilityStoreError.atomicWriteFailed
        }
    }

    private func decode(_ data: Data) throws -> MCPCompatibilityDocument {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        let value = try decoder.decode(MCPCompatibilityDocument.self, from: data)
        guard value.schemaVersion == MCPCompatibilityDocument.currentSchemaVersion else { throw MCPCompatibilityStoreError.invalidDocument }
        _ = try value.validated()
        return value
    }

    private func prepareDirectory() throws {
        let directory = fileURL.deletingLastPathComponent()
        guard directory.path != "/" else { throw MCPCompatibilityStoreError.insecurePath }
        try createDirectoryRejectingSymlink(directory)
        try ensureDirectory(directory, requireOwner: true)
        try fileManager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: directory.path)
    }

    private func createDirectoryRejectingSymlink(_ directory: URL) throws {
        if fileManager.fileExists(atPath: directory.path) {
            try ensureDirectory(directory, requireOwner: false)
            return
        }
        let parent = directory.deletingLastPathComponent()
        if parent.path != directory.path { try createDirectoryRejectingSymlink(parent) }
        try fileManager.createDirectory(at: directory, withIntermediateDirectories: false)
    }

    private func ensureDirectory(_ url: URL, requireOwner: Bool) throws {
        let attributes = try fileManager.attributesOfItem(atPath: url.path)
        guard fileManager.fileExists(atPath: url.path),
              (attributes[.type] as? FileAttributeType) == .typeDirectory,
              !isSymlink(url), (!requireOwner || isOwnedByCurrentUser(attributes)) else { throw MCPCompatibilityStoreError.insecurePath }
    }

    private func ensureRegularPrivateFile(_ url: URL) throws {
        let attributes = try fileManager.attributesOfItem(atPath: url.path)
        guard fileManager.fileExists(atPath: url.path), !isSymlink(url),
              (attributes[.type] as? FileAttributeType) == .typeRegular,
              isOwnedByCurrentUser(attributes) else {
            throw MCPCompatibilityStoreError.insecurePath
        }
        try fileManager.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
    }

    private func isOwnedByCurrentUser(_ attributes: [FileAttributeKey: Any]) -> Bool {
        guard let owner = attributes[.ownerAccountID] as? NSNumber else { return false }
        return owner.uint32Value == getuid()
    }

    private func isSymlink(_ url: URL) -> Bool {
        (try? fileManager.destinationOfSymbolicLink(atPath: url.path)) != nil
    }

    private func preserveMalformed(_ data: Data) {
        let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        malformedStateDigest = digest
        let backup = fileURL.deletingLastPathComponent()
            .appendingPathComponent("mcp-compatibility.malformed-\(digest).json")
        malformedStateURL = backup
        guard !fileManager.fileExists(atPath: backup.path) else { return }
        do {
            try data.write(to: backup, options: [.atomic])
            try fileManager.setAttributes([.posixPermissions: 0o600], ofItemAtPath: backup.path)
        } catch {
            // The original bytes remain at fileURL; failure to make a sidecar
            // must never turn malformed state into a positive signal.
        }
    }
}
enum MCPCompatibilityStoreError: LocalizedError, Equatable {
    case insecurePath
    case invalidDocument
    case atomicWriteFailed

    var errorDescription: String? {
        switch self {
        case .insecurePath: return "MCP compatibility state path is not a private regular file"
        case .invalidDocument: return "MCP compatibility document is invalid"
        case .atomicWriteFailed: return "MCP compatibility state atomic write failed"
        }
    }
}
