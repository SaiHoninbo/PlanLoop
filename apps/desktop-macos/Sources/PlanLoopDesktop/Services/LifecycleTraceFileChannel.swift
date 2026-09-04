import Foundation

final class LifecycleTraceFileChannel: @unchecked Sendable {
    static let defaultDirectoryURL: URL = {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library", isDirectory: true)
            .appendingPathComponent("Application Support", isDirectory: true)
            .appendingPathComponent("PlanLoop Desktop", isDirectory: true)
            .appendingPathComponent("diagnostics", isDirectory: true)
    }()

    private static let allowedStages: Set<String> = [
        "start.enter",
        "configuration.validated",
        "configuration.invalid",
        "lifecycleTask.created",
        "lifecycleTask.enter",
        "lifecycleTask.cancelled",
        "lifecycleTask.failed",
        "stop.enter",
        "run.enter",
        "cloudClient.created",
        "providerDiscovery.request.created",
        "providerDiscovery.request.started",
        "providerDiscovery.response.received",
        "providerDiscovery.response.status.accepted",
        "providerDiscovery.response.status.rejected",
        "providerDiscovery.response.body.decoded",
        "providerDiscovery.response.decode.failed",
        "providerDiscovery.response.contract.validated",
        "providerDiscovery.response.contract.failed",
        "providerDiscovery.decoded",
        "providerDiscovery.completed",
        "providerDiscovery.failed",
        "oauthClient.created",
        "oauthAuthorization.started",
        "oauthAuthorization.completed",
        "userinfoProbe.started",
        "userinfoProbe.completed",
        "userinfoProbe.failed",
        "lifecycle.failClosed",
    ]

    private struct StageRecord: Encodable {
        let schemaVersion = 1
        let sequence: Int
        let timestamp: String
        let stage: String
    }

    let directoryURL: URL
    let fileURL: URL
    private let lock = NSLock()
    private var sequence = 0
    private let encoder = JSONEncoder()
    private let timestampFormatter = ISO8601DateFormatter()

    init(directoryURL: URL = LifecycleTraceFileChannel.defaultDirectoryURL, fileURL: URL? = nil) throws {
        self.directoryURL = directoryURL.standardizedFileURL
        self.fileURL = (fileURL ?? self.directoryURL.appendingPathComponent("lifecycle-stage-trace.jsonl")).standardizedFileURL

        let fileManager = FileManager.default
        try fileManager.createDirectory(
            at: self.directoryURL,
            withIntermediateDirectories: true,
            attributes: [.posixPermissions: NSNumber(value: 0o700)],
        )
        try fileManager.setAttributes(
            [.posixPermissions: NSNumber(value: 0o700)],
            ofItemAtPath: self.directoryURL.path,
        )

        if !fileManager.fileExists(atPath: self.fileURL.path) {
            guard fileManager.createFile(
                atPath: self.fileURL.path,
                contents: Data(),
                attributes: [.posixPermissions: NSNumber(value: 0o600)],
            ) else {
                throw CocoaError(.fileWriteUnknown)
            }
        }
        try fileManager.setAttributes(
            [.posixPermissions: NSNumber(value: 0o600)],
            ofItemAtPath: self.fileURL.path,
        )

        let handle = try FileHandle(forWritingTo: self.fileURL)
        try handle.truncate(atOffset: 0)
        try handle.close()
    }

    func append(stage: String) {
        guard Self.allowedStages.contains(stage) else { return }
        lock.lock()
        defer { lock.unlock() }

        sequence += 1
        let record = StageRecord(
            sequence: sequence,
            timestamp: timestampFormatter.string(from: Date()),
            stage: stage,
        )
        do {
            var data = try encoder.encode(record)
            data.append(0x0A)
            let handle = try FileHandle(forWritingTo: fileURL)
            try handle.seekToEnd()
            try handle.write(contentsOf: data)
            try handle.close()
        } catch {
            // Trace capture is diagnostic-only and must never alter lifecycle behavior.
        }
    }
}
