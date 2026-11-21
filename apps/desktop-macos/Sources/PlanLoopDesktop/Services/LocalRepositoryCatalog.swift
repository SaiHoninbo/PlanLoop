import AppKit
import Darwin
import Foundation

/// A local presentation catalog. It never changes `DesktopConfiguration.roots`
/// or grants a repository Cloud or Writer authority.
struct LocalRepositoryEntry: Codable, Equatable, Identifiable, Sendable {
    let id: UUID
    var path: String
    var displayAlias: String
    var isDefault: Bool
    var lastVerifiedAt: Date?
    var worktreeCount: Int?

    init(
        id: UUID = UUID(),
        path: String,
        displayAlias: String,
        isDefault: Bool = false,
        lastVerifiedAt: Date? = nil,
        worktreeCount: Int? = nil,
    ) {
        self.id = id
        self.path = path
        self.displayAlias = displayAlias
        self.isDefault = isDefault
        self.lastVerifiedAt = lastVerifiedAt
        self.worktreeCount = worktreeCount
    }

    var name: String { URL(fileURLWithPath: path).lastPathComponent }
}

enum LocalRepositoryStatus: Equatable, Sendable {
    case pending
    case verified
    case pathUnavailable

    var title: String {
        switch self {
        case .pending: return "待確認"
        case .verified: return "已確認"
        case .pathUnavailable: return "路徑失效"
        }
    }
}

struct LocalRepositoryInspection: Equatable, Sendable {
    let status: LocalRepositoryStatus
    let worktreeCount: Int?
    let verifiedAt: Date?
    var remoteIdentity: String? = nil
}

enum LocalRepositoryInspector {
    /// Probes only the repository's registered worktrees and local origin.
    /// Never opens worktree contents or runs `git status`.
    static func inspect(
        path: String,
        timeout: TimeInterval = 3,
        gitExecutableURL: URL = URL(fileURLWithPath: "/usr/bin/git"),
        scratchDirectory: URL = FileManager.default.temporaryDirectory,
    ) -> LocalRepositoryInspection {
        let outputURL = scratchDirectory
            .appendingPathComponent("planloop-repo-probe-\(UUID().uuidString)", isDirectory: false)
        let errorURL = outputURL.appendingPathExtension("error")
        guard FileManager.default.createFile(atPath: outputURL.path, contents: nil, attributes: [.posixPermissions: 0o600]),
              FileManager.default.createFile(atPath: errorURL.path, contents: nil, attributes: [.posixPermissions: 0o600]),
              let output = try? FileHandle(forWritingTo: outputURL),
              let errors = try? FileHandle(forWritingTo: errorURL) else {
            try? FileManager.default.removeItem(at: outputURL)
            try? FileManager.default.removeItem(at: errorURL)
            return LocalRepositoryInspection(status: .pending, worktreeCount: nil, verifiedAt: nil)
        }
        defer {
            try? output.close()
            try? errors.close()
            try? FileManager.default.removeItem(at: outputURL)
            try? FileManager.default.removeItem(at: errorURL)
        }

        let deadline = Date().addingTimeInterval(max(0.1, timeout))
        func run(_ arguments: [String]) -> Int32? {
            guard Date() < deadline else { return nil }
            let process = Process()
            process.executableURL = gitExecutableURL
            process.arguments = ["-C", path] + arguments
            process.environment = [
                "PATH": "/usr/bin:/bin", "GIT_OPTIONAL_LOCKS": "0", "GIT_TERMINAL_PROMPT": "0",
                "GIT_CONFIG_NOSYSTEM": "1", "LC_ALL": "C",
            ]
            process.standardOutput = output
            process.standardError = errors
            do {
                try output.truncate(atOffset: 0)
                try output.seek(toOffset: 0)
                try errors.truncate(atOffset: 0)
                try errors.seek(toOffset: 0)
                try process.run()
            } catch { return nil }

            while process.isRunning && Date() < deadline { Thread.sleep(forTimeInterval: 0.02) }
            if process.isRunning {
                process.terminate()
                let exitDeadline = Date().addingTimeInterval(0.1)
                while process.isRunning && Date() < exitDeadline { Thread.sleep(forTimeInterval: 0.01) }
                if process.isRunning { _ = Darwin.kill(process.processIdentifier, SIGKILL) }
                return nil
            }
            return process.terminationStatus
        }

        guard let status = run(["worktree", "list", "--porcelain", "-z"]) else {
            return LocalRepositoryInspection(status: .pending, worktreeCount: nil, verifiedAt: nil)
        }
        guard status == 0 else {
            let errorReader = try? FileHandle(forReadingFrom: errorURL)
            let errorBytes = (try? errorReader?.read(upToCount: 8_192)) ?? Data()
            try? errorReader?.close()
            let errorText = String(decoding: errorBytes, as: UTF8.self)
            let isMissingPath = errorText.contains("cannot change to") &&
                (errorText.contains("No such file or directory") || errorText.contains("Not a directory"))
            return LocalRepositoryInspection(status: isMissingPath ? .pathUnavailable : .pending, worktreeCount: nil, verifiedAt: nil)
        }
        guard
              let attributes = try? FileManager.default.attributesOfItem(atPath: outputURL.path),
              let size = attributes[.size] as? NSNumber, size.intValue <= 1_048_576,
              let data = try? Data(contentsOf: outputURL),
              let count = worktreeCount(from: data) else {
            return LocalRepositoryInspection(status: .pending, worktreeCount: nil, verifiedAt: nil)
        }
        var remoteIdentity: String?
        if run(["config", "--local", "--no-includes", "--get", "remote.origin.url"]) == 0,
           let reader = try? FileHandle(forReadingFrom: outputURL) {
            defer { try? reader.close() }
            if let bytes = try? reader.read(upToCount: 1_024), bytes.count < 1_024,
               let value = String(data: bytes, encoding: .utf8) {
                remoteIdentity = DesktopStore.normalizeRemoteIdentity(value)
            }
        }
        return LocalRepositoryInspection(status: .verified, worktreeCount: count, verifiedAt: Date(), remoteIdentity: remoteIdentity)
    }

    static func worktreeCount(from data: Data) -> Int? {
        guard data.count >= 2, data.suffix(2) == Data([0, 0]) else { return nil }
        let fields = data.split(separator: 0, omittingEmptySubsequences: false)
        var count = 0
        var inRecord = false
        var hasHeadOrBare = false
        for field in fields {
            if field.isEmpty {
                if inRecord {
                    guard hasHeadOrBare else { return nil }
                    count += 1
                    inRecord = false
                    hasHeadOrBare = false
                }
            } else if !inRecord {
                guard field.starts(with: Data("worktree ".utf8)), field.count > 9 else { return nil }
                inRecord = true
            } else if field.starts(with: Data("worktree ".utf8)) {
                return nil
            } else if (field.starts(with: Data("HEAD ".utf8)) && field.count > 5) || field == Data("bare".utf8) {
                hasHeadOrBare = true
            }
        }
        return !inRecord && count > 0 ? count : nil
    }
}

@MainActor
final class LocalRepositoryCatalog: ObservableObject {
    @Published private(set) var items: [LocalRepositoryEntry]
    @Published private(set) var inspections: [UUID: LocalRepositoryInspection] = [:]
    @Published private(set) var isScanning = false
    @Published private(set) var notice: String = ""
    @Published var selectedID: UUID?

    private let fileURL: URL
    private let scratchDirectory: URL
    private var scanGeneration = UUID()
    private var initialScanRequested = false
    private var authorityRootPaths: Set<String>
    private let canPersist: Bool

    init(authorityRoots: [RepoRoot], fileURL: URL? = nil, scratchDirectory: URL? = nil) {
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent("Library/Application Support")
        let resolvedURL = fileURL ?? support.appendingPathComponent("PlanLoop Desktop/local-repositories.json")
        let readResult = Self.readCatalog(at: resolvedURL)
        let stored: [LocalRepositoryEntry]?
        let mayPersist: Bool
        switch readResult {
        case .missing: stored = []; mayPersist = true
        case let .valid(entries): stored = entries; mayPersist = true
        case .invalid: stored = nil; mayPersist = false
        }
        let merged = Self.merging(stored: stored ?? [], authorityRoots: authorityRoots)
        self.fileURL = resolvedURL
        self.scratchDirectory = scratchDirectory ?? FileManager.default.temporaryDirectory
        self.items = merged
        self.selectedID = merged.first?.id
        self.authorityRootPaths = Set(authorityRoots.map { Self.normalized($0.path) })
        self.canPersist = mayPersist
        if !canPersist { self.notice = "本機 Repo 清單無法讀取，已保留原檔。" }
    }

    var attentionCount: Int {
        items.filter { inspections[$0.id]?.status != .verified }.count
    }

    var selected: LocalRepositoryEntry? { items.first(where: { $0.id == selectedID }) }

    func status(for item: LocalRepositoryEntry) -> LocalRepositoryStatus {
        inspections[item.id]?.status ?? .pending
    }

    func isAuthorityRoot(_ item: LocalRepositoryEntry) -> Bool {
        authorityRootPaths.contains(Self.normalized(item.path))
    }

    func syncAuthorityRoots(_ roots: [RepoRoot]) {
        authorityRootPaths = Set(roots.map { Self.normalized($0.path) })
        items = Self.merging(stored: items, authorityRoots: roots)
        if selectedID == nil { selectedID = items.first?.id }
    }

    func addFolders() {
        let panel = NSOpenPanel()
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.allowsMultipleSelection = true
        panel.prompt = "新增 Repo"
        guard panel.runModal() == .OK else { return }
        add(paths: panel.urls.map(\.path))
    }

    func add(paths: [String]) {
        var next = items
        var seen = Set(next.map { Self.normalized($0.path) })
        for path in paths {
            let normalized = Self.normalized(path)
            guard !normalized.isEmpty, normalized != "/", seen.insert(normalized).inserted else { continue }
            let name = URL(fileURLWithPath: normalized).lastPathComponent
            next.append(LocalRepositoryEntry(path: normalized, displayAlias: name))
        }
        guard next != items else { notice = "沒有新的 Repo 可加入。"; return }
        if save(next) {
            if selectedID == nil { selectedID = next.first?.id }
            notice = "已加入本機清單。"
            rescan()
        }
    }

    func rename(_ id: UUID, to alias: String) {
        let cleaned = alias.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleaned.isEmpty, cleaned.count <= 80,
              !cleaned.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) }),
              let index = items.firstIndex(where: { $0.id == id }) else {
            notice = "請輸入 1 至 80 個字元的名稱。"
            return
        }
        var next = items
        next[index].displayAlias = cleaned
        if save(next) { notice = "已更新本機顯示名稱。" }
    }

    func setDefault(_ id: UUID) {
        guard items.contains(where: { $0.id == id }) else { return }
        var next = items
        for index in next.indices { next[index].isDefault = next[index].id == id }
        if save(next) { notice = "已更新本機預設 Repo。" }
    }

    func remove(_ id: UUID) {
        guard let item = items.first(where: { $0.id == id }), !isAuthorityRoot(item) else {
            notice = "此 Repo 由既有連線使用，請先保留。"
            return
        }
        let next = items.filter { $0.id != id }
        if save(next) {
            inspections.removeValue(forKey: id)
            if selectedID == id { selectedID = next.first?.id }
            notice = "已從本機清單移除；資料夾未變更。"
        }
    }

    func reveal(_ item: LocalRepositoryEntry) {
        NSWorkspace.shared.open(URL(fileURLWithPath: item.path, isDirectory: true))
    }

    /// Scans only entries in this local catalog. At most four bounded Git
    /// metadata probes run together; a subsequent scan invalidates old results.
    func scanInitiallyIfNeeded() {
        guard !initialScanRequested else { return }
        initialScanRequested = true
        rescan()
    }

    func rescan() {
        let entries = items
        let scratchDirectory = scratchDirectory
        let generation = UUID()
        scanGeneration = generation
        guard !entries.isEmpty else { isScanning = false; return }
        isScanning = true
        notice = "正在檢查已列出的本機 Repo。"
        Task { [weak self] in
            await withTaskGroup(of: (UUID, String, LocalRepositoryInspection).self) { group in
                var iterator = entries.makeIterator()
                for _ in 0..<min(4, entries.count) {
                    guard let entry = iterator.next() else { break }
                    group.addTask { (entry.id, entry.path, LocalRepositoryInspector.inspect(path: entry.path, scratchDirectory: scratchDirectory)) }
                }
                while let (id, path, inspection) = await group.next() {
                    guard let self, self.scanGeneration == generation else { group.cancelAll(); return }
                    if self.items.contains(where: { $0.id == id && $0.path == path }) {
                        self.inspections[id] = inspection
                        if inspection.status == .verified, let index = self.items.firstIndex(where: { $0.id == id }) {
                            self.items[index].lastVerifiedAt = inspection.verifiedAt
                            self.items[index].worktreeCount = inspection.worktreeCount
                        }
                    }
                    if let entry = iterator.next() {
                        group.addTask { (entry.id, entry.path, LocalRepositoryInspector.inspect(path: entry.path, scratchDirectory: scratchDirectory)) }
                    }
                }
                guard let self, self.scanGeneration == generation else { return }
                self.isScanning = false
                self.notice = "本機 Repo 檢查完成。"
                _ = self.save(self.items)
            }
        }
    }

    private func save(_ next: [LocalRepositoryEntry]) -> Bool {
        guard canPersist else {
            notice = "本機 Repo 清單無法讀取，請先處理原檔。"
            return false
        }
        if case .invalid = Self.readCatalog(at: fileURL) {
            notice = "本機 Repo 清單已變更或無法安全讀取，請先處理原檔。"
            return false
        }
        do {
            try FileManager.default.createDirectory(at: fileURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
            try encoder.encode(next).write(to: fileURL, options: .atomic)
            try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: fileURL.path)
            items = next
            return true
        } catch {
            notice = "無法儲存本機 Repo 清單：\(error.localizedDescription)"
            return false
        }
    }

    static func merging(stored: [LocalRepositoryEntry], authorityRoots: [RepoRoot]) -> [LocalRepositoryEntry] {
        var result: [LocalRepositoryEntry] = []
        var seen: Set<String> = []
        for var item in stored {
            item.path = normalized(item.path)
            guard !item.path.isEmpty, item.path != "/", seen.insert(item.path).inserted else { continue }
            result.append(item)
        }
        for root in authorityRoots {
            let path = normalized(root.path)
            guard !path.isEmpty, path != "/", seen.insert(path).inserted else { continue }
            result.append(LocalRepositoryEntry(path: path, displayAlias: root.alias))
        }
        return result
    }

    private static func normalized(_ path: String) -> String {
        guard path.hasPrefix("/") else { return "" }
        return URL(fileURLWithPath: path).standardizedFileURL.path
    }

    private enum CatalogReadResult {
        case missing
        case valid([LocalRepositoryEntry])
        case invalid
    }

    /// Read a bounded, user-owned regular file without following a symlink.
    /// A corrupt or unsafe catalog is preserved and is never overwritten.
    private static func readCatalog(at url: URL) -> CatalogReadResult {
        let descriptor = open(url.path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
        guard descriptor >= 0 else { return errno == ENOENT ? .missing : .invalid }
        let handle = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
        defer { try? handle.close() }
        var info = stat()
        guard fstat(descriptor, &info) == 0,
              info.st_mode & S_IFMT == S_IFREG,
              info.st_uid == getuid(),
              info.st_size > 0, info.st_size <= 1_048_576,
              let data = try? handle.read(upToCount: 1_048_577),
              data.count <= 1_048_576,
              let entries = try? JSONDecoder().decode([LocalRepositoryEntry].self, from: data),
              entries.count <= 1024 else { return .invalid }
        return .valid(entries)
    }
}
