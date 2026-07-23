import Foundation

@MainActor
final class ManagedProcess {
    private(set) var process: Process?
    private var outputPipe: Pipe?
    private(set) var latestOutput: String = ""

    var isRunning: Bool {
        process?.isRunning == true
    }

    func start(
        executableURL: URL,
        arguments: [String],
        environment: [String: String] = [:],
        currentDirectoryURL: URL? = nil,
        onOutput: (@MainActor @Sendable (String) -> Void)? = nil,
        onExit: (@MainActor @Sendable (Int32) -> Void)? = nil,
    ) throws {
        guard !isRunning else { return }

        let process = Process()
        process.executableURL = executableURL
        process.arguments = arguments
        process.environment = environment.isEmpty ? nil : environment
        process.currentDirectoryURL = currentDirectoryURL

        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = pipe
        pipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            guard !data.isEmpty, let text = String(data: data, encoding: .utf8) else { return }
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.latestOutput.append(text)
                if self.latestOutput.count > 20_000 {
                    self.latestOutput = String(self.latestOutput.suffix(20_000))
                }
                onOutput?(text)
            }
        }

        process.terminationHandler = { [weak self] process in
            let terminationStatus = process.terminationStatus
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.outputPipe?.fileHandleForReading.readabilityHandler = nil
                onExit?(terminationStatus)
            }
        }

        try process.run()
        self.process = process
        self.outputPipe = pipe
    }

    func stop(timeout: TimeInterval = 3) {
        guard let process, process.isRunning else { return }
        process.terminate()
        let processID = process.processIdentifier

        let deadline = Date().addingTimeInterval(timeout)
        while process.isRunning && Date() < deadline {
            RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.05))
        }

        guard process.isRunning else { return }
        kill(processID, SIGKILL)
        process.waitUntilExit()
    }

    private func clearPipeHandler() {
        outputPipe?.fileHandleForReading.readabilityHandler = nil
    }

    func reset() {
        clearPipeHandler()
        outputPipe = nil
        process = nil
        latestOutput = ""
    }
}
