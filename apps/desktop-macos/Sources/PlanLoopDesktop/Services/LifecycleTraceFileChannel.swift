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
        "planLoopHumanAuth.ready",
        "planLoopHumanAuth.failed",
        "oauthClient.created",
        "oauthAuthorization.started",
        "oauth.authenticationSession.created",
        "oauth.authenticationSession.start.called",
        "oauth.authenticationSession.start.returned_true",
        "oauth.authenticationSession.start.returned_false",
        "oauth.callback.received",
        "oauth.callback.failed",
        "oauth.token.exchange.rejected.invalid_grant",
        "oauth.token.exchange.rejected.invalid_request",
        "oauth.token.exchange.rejected.temporarily_unavailable",
        "oauth.token.exchange.rejected.other",
        "oauth.token.exchange.response.invalid",
        "oauth.refresh.rejected.invalid_grant",
        "oauth.refresh.rejected.invalid_request",
        "oauth.refresh.rejected.temporarily_unavailable",
        "oauth.refresh.rejected.other",
        "oauth.refresh.response.invalid",
        "oauthCredential.refresh.failed",
        "oauthCredential.refresh.rejected",
        "oauthCredential.revocation.completed",
        "oauthCredential.revocation.failed",
        "oauth.revoke.rejected",
        "oauth.revoke.completed",
        "oauth.session.cancelled",
        "oauthAuthorization.completed",
        "freshSessionWorkContext.request.started",
        "freshSessionWorkContext.response.received",
        "freshSessionWorkContext.decode.failed",
        "freshSessionWorkContext.request.failed",
        "cloud.request.rejected",
        "freshSessionWorkContext.failed",
        "freshSessionWorkContext.readback.received",
        "freshSessionWorkContext.selection.failed",
        "freshSessionWorkContext.intent.missing",
        "freshSessionWorkContext.awaitingFirstWork",
        "freshSessionWorkContext.configuration.ready",
        "deviceEnrollment.challenge.started",
        "deviceEnrollment.challenge.rejected",
        "deviceEnrollment.challenge.accepted",
        "deviceEnrollment.activeDeviceRecovery.started",
        "deviceEnrollment.submission.started",
        "deviceEnrollment.submission.rejected",
        "deviceEnrollment.submission.accepted",
        "deviceEnrollment.status.started",
        "deviceEnrollment.status.rejected",
        "deviceEnrollment.status.accepted",
        "deviceEnrollment.firstWork.confirmed",
        "desktopLease.acquire.started",
        "desktopLease.acquire.rejected",
        "desktopLease.acquire.accepted",
        "desktopLease.acquire.skipped",
        "desktopLease.acquire.unavailable",
        "controlAuthority.establish.started",
        "controlAuthority.establish.rejected",
        "controlAuthority.establish.accepted",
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
