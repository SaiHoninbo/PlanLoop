import Foundation

enum PlanLoopOwnedStorage {
    static func rootURL(fileManager: FileManager = .default) -> URL {
        let applicationSupport = fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? fileManager.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support")
        return applicationSupport
            .appendingPathComponent("PlanLoop", isDirectory: true)
            .appendingPathComponent("codex-observability", isDirectory: true)
    }

    static func fileURL(in root: URL, directory: String, name: String) -> URL {
        root.appendingPathComponent(directory, isDirectory: true)
            .appendingPathComponent(name, isDirectory: false)
    }
}
