import Foundation

struct PreparedDesktopCodexGoal: Codable, Equatable, Sendable {
    let providerGoalId: String
    let providerThreadId: String
    let objective: String

    func matches(objective expectedObjective: String) -> Bool {
        guard let goal = UUID(uuidString: providerGoalId),
              let thread = UUID(uuidString: providerThreadId) else { return false }
        return goal != thread && objective == expectedObjective
    }
}

struct DesktopCodexGoalReadback: Decodable, Equatable, Sendable {
    let providerGoalId: String
    let providerThreadId: String
    let objective: String
    let observedState: String
    let observedAt: String
    let providerEvidenceDigest: String

    func matchesActiveProviderGoal(_ expectedGoalId: String) -> Bool {
        guard let goal = UUID(uuidString: providerGoalId),
              let thread = UUID(uuidString: providerThreadId) else { return false }
        return providerGoalId == expectedGoalId && goal != thread && observedState == "ACTIVE" &&
            !objective.isEmpty && objective.utf16.count <= 4_096 &&
            providerEvidenceDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil
    }

    func matches(_ prepared: PreparedDesktopCodexGoal) -> Bool {
        providerGoalId == prepared.providerGoalId && providerThreadId == prepared.providerThreadId &&
        objective == prepared.objective && observedState == "ACTIVE" &&
        providerEvidenceDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil
    }
}

enum DesktopCodexGoalAdoptionError: LocalizedError {
    case runtimeUnavailable
    case commandFailed
    case invalidReadback

    var errorDescription: String? {
        switch self {
        case .runtimeUnavailable: "找不到已封裝的 Codex 或 Companion。"
        case .commandFailed: "Companion 無法完成 Codex Goal 讀回。"
        case .invalidReadback: "Codex Goal 與確認的工作不一致。"
        }
    }
}

/// One-shot metadata command. The execution Companion remains managed by
/// its existing owner and Writer admission channel.
enum DesktopCodexGoalAdoptionCommand {
    static func run<Reply: Decodable & Sendable>(
        node: URL,
        entrypointPath: String,
        mode: String,
        workingDirectory: URL,
        environment: [String: String],
        input: Data,
    ) async throws -> Reply {
        try await withCheckedThrowingContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                continuation.resume(with: Result {
                    let directory = workingDirectory.appendingPathComponent("goal-command-\(UUID().uuidString)", isDirectory: true)
                    let files = FileManager.default
                    try files.createDirectory(at: directory, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
                    defer { try? files.removeItem(at: directory) }
                    let inputURL = directory.appendingPathComponent("request.json")
                    let outputURL = directory.appendingPathComponent("response.json")
                    try input.write(to: inputURL)
                    guard files.createFile(atPath: outputURL.path, contents: nil) else { throw DesktopCodexGoalAdoptionError.commandFailed }
                    let stdin = try FileHandle(forReadingFrom: inputURL)
                    let stdout = try FileHandle(forWritingTo: outputURL)
                    defer {
                        try? stdin.close()
                        try? stdout.close()
                    }

                    let process = Process()
                    let finished = DispatchSemaphore(value: 0)
                    process.executableURL = node
                    process.arguments = [entrypointPath, mode]
                    process.currentDirectoryURL = workingDirectory
                    process.environment = environment
                    process.standardInput = stdin
                    process.standardOutput = stdout
                    process.standardError = FileHandle.nullDevice
                    process.terminationHandler = { _ in finished.signal() }
                    try process.run()
                    guard finished.wait(timeout: .now() + 55) == .success else {
                        if process.isRunning { process.terminate() }
                        throw DesktopCodexGoalAdoptionError.commandFailed
                    }
                    guard process.terminationStatus == 0 else { throw DesktopCodexGoalAdoptionError.commandFailed }
                    let output = try FileHandle(forReadingFrom: outputURL)
                    defer { try? output.close() }
                    guard let data = try output.read(upToCount: 16_385), !data.isEmpty, data.count <= 16_384 else {
                        throw DesktopCodexGoalAdoptionError.invalidReadback
                    }
                    return try JSONDecoder().decode(Reply.self, from: data)
                })
            }
        }
    }
}
