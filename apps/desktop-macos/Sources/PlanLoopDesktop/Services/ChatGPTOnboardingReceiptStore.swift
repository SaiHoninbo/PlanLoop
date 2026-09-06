import CryptoKit
import Darwin
import Foundation

struct ChatGPTOnboardingReceipt: Codable, Equatable, Sendable {
    static let currentSchemaVersion = 1
    static let presentationOnlySource = "PRESENTATION_ONLY"
    static let authenticatedReadbackSource = "AUTHENTICATED_READONLY_READBACK"

    let schemaVersion: Int
    let endpoint: String
    let acknowledgedAt: Date
    let source: String

    init(
        endpoint: String,
        acknowledgedAt: Date = Date(),
        source: String = ChatGPTOnboardingReceipt.presentationOnlySource,
    ) throws {
        guard let normalized = Self.normalizeEndpoint(endpoint) else {
            throw ChatGPTOnboardingReceiptError.invalidEndpoint
        }
        guard source == Self.presentationOnlySource || source == Self.authenticatedReadbackSource else {
            throw ChatGPTOnboardingReceiptError.invalidReceipt
        }
        self.schemaVersion = Self.currentSchemaVersion
        self.endpoint = normalized
        self.acknowledgedAt = acknowledgedAt
        self.source = source
    }

    private enum CodingKeys: String, CodingKey {
        case schemaVersion = "schema_version"
        case endpoint
        case acknowledgedAt = "acknowledged_at"
        case source
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        self.schemaVersion = try values.decode(Int.self, forKey: .schemaVersion)
        self.endpoint = try values.decode(String.self, forKey: .endpoint)
        self.acknowledgedAt = try values.decode(Date.self, forKey: .acknowledgedAt)
        self.source = try values.decode(String.self, forKey: .source)
        guard try validated() else { throw ChatGPTOnboardingReceiptError.invalidReceipt }
    }

    func validated() throws -> Bool {
        guard schemaVersion == Self.currentSchemaVersion,
              source == Self.presentationOnlySource || source == Self.authenticatedReadbackSource,
              Self.normalizeEndpoint(endpoint) == endpoint else {
            throw ChatGPTOnboardingReceiptError.invalidReceipt
        }
        return true
    }

    func matches(endpoint: String) -> Bool {
        guard let normalized = Self.normalizeEndpoint(endpoint) else { return false }
        return normalized == self.endpoint
    }

    static func normalizeEndpoint(_ endpoint: String) -> String? {
        let trimmed = endpoint.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.utf8.count <= 512,
              let components = URLComponents(string: trimmed),
              components.scheme?.lowercased() == "https",
              let host = components.host?.lowercased(), !host.isEmpty,
              components.user == nil,
              components.password == nil,
              components.query == nil,
              components.fragment == nil else { return nil }
        var normalized = URLComponents()
        normalized.scheme = "https"
        normalized.host = host
        normalized.port = components.port
        normalized.path = components.path.isEmpty ? "/mcp" : components.path
        guard normalized.path.hasPrefix("/"), normalized.path.count <= 256 else { return nil }
        return normalized.string
    }
}

final class ChatGPTOnboardingReceiptStore {
    let fileURL: URL
    private let fileManager: FileManager
    private(set) var malformedReceiptURL: URL?
    private(set) var malformedReceiptDigest: String?
    private(set) var isMalformed = false

    init(fileURL: URL? = nil, fileManager: FileManager = .default) {
        self.fileManager = fileManager
        if let fileURL {
            self.fileURL = fileURL
        } else {
            let directory = fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
                .appendingPathComponent("PlanLoop Desktop", isDirectory: true)
            self.fileURL = directory.appendingPathComponent("chatgpt-onboarding-receipt.json")
        }
    }

    func load(matching endpoint: String? = nil) -> ChatGPTOnboardingReceipt? {
        do {
            try prepareDirectory()
            guard fileManager.fileExists(atPath: fileURL.path) else { return nil }
            try ensureRegularPrivateFile(fileURL)
            let attributes = try fileManager.attributesOfItem(atPath: fileURL.path)
            guard (attributes[.size] as? NSNumber)?.intValue ?? 0 <= 64 * 1024 else {
                throw ChatGPTOnboardingReceiptStoreError.invalidReceipt
            }
            let data = try Data(contentsOf: fileURL)
            let decoder = JSONDecoder()
            decoder.dateDecodingStrategy = .iso8601
            let receipt = try decoder.decode(ChatGPTOnboardingReceipt.self, from: data)
            _ = try receipt.validated()
            guard endpoint == nil || receipt.matches(endpoint: endpoint!) else { return nil }
            return receipt
        } catch {
            preserveMalformedIfPossible()
            isMalformed = true
            return nil
        }
    }

    @discardableResult
    func save(endpoint: String, acknowledgedAt: Date = Date()) throws -> ChatGPTOnboardingReceipt {
        try saveReceipt(endpoint: endpoint, acknowledgedAt: acknowledgedAt, source: ChatGPTOnboardingReceipt.presentationOnlySource)
    }

    /// Saves a receipt only after the runtime readback ingress has validated a
    /// successful authenticated readonly exchange. Presentation code cannot
    /// select this source through the public `save` API.
    @discardableResult
    func saveAuthenticatedReadback(endpoint: String, acknowledgedAt: Date = Date()) throws -> ChatGPTOnboardingReceipt {
        try saveReceipt(endpoint: endpoint, acknowledgedAt: acknowledgedAt, source: ChatGPTOnboardingReceipt.authenticatedReadbackSource)
    }

    private func saveReceipt(endpoint: String, acknowledgedAt: Date, source: String) throws -> ChatGPTOnboardingReceipt {
        guard !isMalformed else { throw ChatGPTOnboardingReceiptStoreError.invalidReceipt }
        let receipt = try ChatGPTOnboardingReceipt(endpoint: endpoint, acknowledgedAt: acknowledgedAt, source: source)
        try prepareDirectory()
        if fileManager.fileExists(atPath: fileURL.path) {
            // Revalidate an existing file before replacing it.  This keeps a
            // caller that has not explicitly called `load()` from overwriting
            // malformed or symlinked presentation state.
            guard load() != nil, !isMalformed else {
                throw ChatGPTOnboardingReceiptStoreError.invalidReceipt
            }
        }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        encoder.dateEncodingStrategy = .iso8601
        let data = try encoder.encode(receipt)
        let temporaryURL = fileURL.deletingLastPathComponent()
            .appendingPathComponent(".chatgpt-onboarding-\(UUID().uuidString).tmp")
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
            throw ChatGPTOnboardingReceiptStoreError.atomicWriteFailed
        }
        return receipt
    }

    private func prepareDirectory() throws {
        let directory = fileURL.deletingLastPathComponent()
        guard directory.path != "/" else { throw ChatGPTOnboardingReceiptStoreError.insecurePath }
        try createDirectoryRejectingSymlink(directory)
        let attributes = try fileManager.attributesOfItem(atPath: directory.path)
        guard (attributes[.type] as? FileAttributeType) == .typeDirectory,
              !isSymlink(directory), isOwnedByCurrentUser(attributes) else {
            throw ChatGPTOnboardingReceiptStoreError.insecurePath
        }
        try fileManager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: directory.path)
    }

    private func createDirectoryRejectingSymlink(_ directory: URL) throws {
        if fileManager.fileExists(atPath: directory.path) {
            guard !isSymlink(directory) else { throw ChatGPTOnboardingReceiptStoreError.insecurePath }
            return
        }
        let parent = directory.deletingLastPathComponent()
        if parent.path != directory.path { try createDirectoryRejectingSymlink(parent) }
        try fileManager.createDirectory(at: directory, withIntermediateDirectories: false)
    }

    private func ensureRegularPrivateFile(_ url: URL) throws {
        let attributes = try fileManager.attributesOfItem(atPath: url.path)
        guard !isSymlink(url), (attributes[.type] as? FileAttributeType) == .typeRegular,
              isOwnedByCurrentUser(attributes) else {
            throw ChatGPTOnboardingReceiptStoreError.insecurePath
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

    private func preserveMalformedIfPossible() {
        guard fileManager.fileExists(atPath: fileURL.path), !isSymlink(fileURL),
              let data = try? Data(contentsOf: fileURL), data.count <= 64 * 1024 else { return }
        let digest = SHA256Digest.hex(data)
        malformedReceiptDigest = digest
        let backup = fileURL.deletingLastPathComponent()
            .appendingPathComponent("chatgpt-onboarding-receipt.malformed-\(digest).json")
        malformedReceiptURL = backup
        guard !fileManager.fileExists(atPath: backup.path) else { return }
        try? data.write(to: backup, options: [.atomic])
        try? fileManager.setAttributes([.posixPermissions: 0o600], ofItemAtPath: backup.path)
    }
}

private enum SHA256Digest {
    static func hex(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }
}

enum ChatGPTOnboardingReceiptError: LocalizedError, Equatable {
    case invalidEndpoint
    case invalidReceipt

    var errorDescription: String? {
        switch self {
        case .invalidEndpoint: return "ChatGPT onboarding endpoint 必須是沒有 credential、query 或 fragment 的 HTTPS endpoint"
        case .invalidReceipt: return "ChatGPT onboarding receipt 無法安全驗證"
        }
    }
}

enum ChatGPTOnboardingReceiptStoreError: LocalizedError, Equatable {
    case insecurePath
    case invalidReceipt
    case atomicWriteFailed

    var errorDescription: String? {
        switch self {
        case .insecurePath: return "ChatGPT onboarding receipt 路徑不是私有安全檔案"
        case .invalidReceipt: return "ChatGPT onboarding receipt 無效"
        case .atomicWriteFailed: return "ChatGPT onboarding receipt 無法原子保存"
        }
    }
}
