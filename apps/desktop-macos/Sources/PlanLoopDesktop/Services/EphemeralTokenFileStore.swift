import Foundation

struct EphemeralTokenFileStore {
    let directoryURL: URL
    let fileURL: URL

    init(applicationSupportDirectory: URL? = nil) {
        let baseDirectory = applicationSupportDirectory
            ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        directoryURL = baseDirectory
            .appendingPathComponent("PlanLoop Desktop/.runtime", isDirectory: true)
        fileURL = directoryURL.appendingPathComponent("cloudflare-tunnel-token.txt")
    }

    func recoverStaleFile() {
        try? FileManager.default.removeItem(at: fileURL)
    }

    @discardableResult
    func write(_ token: String) throws -> URL {
        recoverStaleFile()
        try FileManager.default.createDirectory(at: directoryURL, withIntermediateDirectories: true)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: directoryURL.path)
        try Data(token.utf8).write(to: fileURL, options: .atomic)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: fileURL.path)
        return fileURL
    }

    func remove() {
        try? FileManager.default.removeItem(at: fileURL)
    }
}
