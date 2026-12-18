import Foundation

/// A bounded, Desktop-owned stdio child transport for the sibling Companion.
/// It carries existing JSON bridge envelopes only; it is not an authority
/// broker, lease store, RPC server, or credential container.
@MainActor
final class CompanionChildProcess {
    private(set) var process: Process?
    private var inputPipe: Pipe?
    private var outputPipe: Pipe?
    private var errorPipe: Pipe?
    private var outputBuffer = Data()

    var isRunning: Bool { process?.isRunning == true }

    func start(
        executableURL: URL,
        arguments: [String] = [],
        environment: [String: String] = [:],
        currentDirectoryURL: URL? = nil,
        onMessage: (@MainActor @Sendable (Data) -> Void)? = nil,
        onErrorOutput: (@MainActor @Sendable (String) -> Void)? = nil,
        onExit: (@MainActor @Sendable (Int32) -> Void)? = nil,
    ) throws {
        guard !isRunning else { return }
        reset()

        let process = Process()
        process.executableURL = executableURL
        process.arguments = arguments
        process.environment = environment.isEmpty ? nil : environment
        process.currentDirectoryURL = currentDirectoryURL
        let childIdentity = ObjectIdentifier(process)

        let inputPipe = Pipe()
        let outputPipe = Pipe()
        let errorPipe = Pipe()
        process.standardInput = inputPipe
        process.standardOutput = outputPipe
        process.standardError = errorPipe
        outputPipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            guard !data.isEmpty else { return }
            Task { @MainActor [weak self] in
                guard let self, self.process.map(ObjectIdentifier.init) == childIdentity else { return }
                self.outputBuffer.append(data)
                self.drainFrames(onMessage: onMessage)
            }
        }
        errorPipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            guard !data.isEmpty, let text = String(data: data, encoding: .utf8) else { return }
            Task { @MainActor [weak self] in
                guard self?.process.map(ObjectIdentifier.init) == childIdentity else { return }
                onErrorOutput?(text)
            }
        }
        process.terminationHandler = { [weak self] process in
            let status = process.terminationStatus
            Task { @MainActor [weak self] in
                guard let self, self.process.map(ObjectIdentifier.init) == childIdentity else { return }
                self.reset()
                onExit?(status)
            }
        }

        try process.run()
        self.process = process
        self.inputPipe = inputPipe
        self.outputPipe = outputPipe
        self.errorPipe = errorPipe
    }

    func writeEnvelope(_ value: Any) throws {
        guard isRunning, let inputPipe else { throw CompanionChildProcessError.notRunning }
        guard JSONSerialization.isValidJSONObject(value) else { throw CompanionChildProcessError.invalidJSON }
        let data = try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
        guard data.count <= 1_048_576 else { throw CompanionChildProcessError.frameTooLarge }
        var framed = data
        framed.append(0x0A)
        try inputPipe.fileHandleForWriting.write(contentsOf: framed)
    }

    /// EOF lets the Companion drain its active request before it exits.
    func finishInput() throws {
        if let inputPipe {
            try inputPipe.fileHandleForWriting.close()
            self.inputPipe = nil
        }
    }

    func stop(timeout: TimeInterval = 3) {
        guard let process, process.isRunning else { return }
        process.terminate()
        let processID = process.processIdentifier
        let deadline = Date().addingTimeInterval(timeout)
        while process.isRunning && Date() < deadline {
            RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.05))
        }
        if process.isRunning {
            kill(processID, SIGKILL)
            process.waitUntilExit()
        }
    }

    func reset() {
        clearHandlers()
        inputPipe = nil
        outputPipe = nil
        errorPipe = nil
        process = nil
        outputBuffer.removeAll(keepingCapacity: false)
    }

    private func drainFrames(onMessage: (@MainActor @Sendable (Data) -> Void)?) {
        while let newline = outputBuffer.firstIndex(of: 0x0A) {
            let frame = outputBuffer.prefix(upTo: newline)
            outputBuffer.removeSubrange(...newline)
            guard !frame.isEmpty else { continue }
            guard frame.count <= 1_048_576 else { continue }
            onMessage?(Data(frame))
        }
        if outputBuffer.count > 1_048_576 { outputBuffer.removeAll(keepingCapacity: false) }
    }

    private func clearHandlers() {
        outputPipe?.fileHandleForReading.readabilityHandler = nil
        errorPipe?.fileHandleForReading.readabilityHandler = nil
    }
}

enum CompanionChildProcessError: Error, Equatable {
    case notRunning
    case invalidJSON
    case frameTooLarge
    case admissionMismatch
}
