import CryptoKit
import Foundation
import Darwin

enum VerifierExecutionDispositionV1: String, Codable, Equatable, Sendable {
    case passed = "PASS"
    case failed = "FAIL"
}

struct VerifierRuntimeIdentityV1: Codable, Equatable, Sendable {
    let qemuExecutablePath: String
    let qemuExecutableSha256: String
    let guestKernelSha256: String
    let guestInitrdSha256: String
    let qemuDependencyManifestSha256: String
    let verificationInputDigest: String
    let candidateTreeSha256: String
    let candidateMountMode: String
    let scratchMountMode: String
}

struct VerifierResultV1: Codable, Equatable, Sendable {
    let schemaVersion: Int
    let candidateContentDigest: String
    let verifierId: String
    let verifierVersion: String
    let verifierPolicyVersion: String
    let executionResult: VerifierExecutionDispositionV1
    let runtimeIdentity: VerifierRuntimeIdentityV1
    let startedAt: String
    let completedAt: String
    let exitStatus: Int32
    let boundedReferences: [String]
}

enum QemuReadonlyVerifierRunnerV1Error: Error, Equatable {
    case runtimeApprovalMismatch
    case executableUnavailable
    case executableIdentityMismatch
    case guestKernelUnavailable
    case guestKernelIdentityMismatch
    case guestInitrdUnavailable
    case guestInitrdIdentityMismatch
    case dependencyIdentityMismatch
    case candidateVerificationInputRejected
    case verificationInputIdentityMismatch
    case networkNotAbsent
    case candidateRootUnavailable
    case processStartFailed
    case cancelled
    case timedOut
    case abnormalExit(Int32)
    case outputTooLarge
    case malformedResult
    case candidateIdentityMismatch
    case candidateMountNotReadonly
    case scratchMountNotWritable
    case mutationDetected
}

@MainActor
protocol CandidateVerifierManagedProcessV1: AnyObject {
    var isRunning: Bool { get }
    var latestOutput: String { get }

    func start(
        executableURL: URL,
        arguments: [String],
        environment: [String: String],
        currentDirectoryURL: URL?,
        onOutput: (@MainActor @Sendable (String) -> Void)?,
        onExit: (@MainActor @Sendable (Int32) -> Void)?,
    ) throws
    func stop(timeout: TimeInterval)
    func reset()
}

extension ManagedProcess: CandidateVerifierManagedProcessV1 {}

/// The fixed QEMU guest surface used by the proven platform mode.  QEMU and
/// the direct-kernel boot assets come from the product Bundle registry; this
/// type does not download, install, or distribute either one.
@MainActor
final class QemuReadonlyVerifierRunnerV1 {
    private final class ExitBox {
        var status: Int32?
    }

    private struct GuestResultPayload: Decodable {
        let schemaVersion: Int
        let candidateContentDigest: String
        let status: String
        let candidateMount: String
        let scratchMount: String
        let observedCandidateContentDigest: String
        let verificationInputDigest: String
        let candidateTreeSha256: String
        let candidateTreeUnchanged: Bool
        let mutationSucceeded: Bool
        let isolationProbePassed: Bool
        let networkAbsent: Bool
        let references: [String]

        private enum CodingKeys: String, CodingKey, CaseIterable {
            case schemaVersion, candidateContentDigest, status, candidateMount, scratchMount, references
            case observedCandidateContentDigest, verificationInputDigest, candidateTreeSha256, candidateTreeUnchanged
            case mutationSucceeded, isolationProbePassed, networkAbsent
        }

        init(from decoder: Decoder) throws {
            let untyped = try decoder.container(keyedBy: AnyCodingKey.self)
            let container = try decoder.container(keyedBy: CodingKeys.self)
            let actual = Set(untyped.allKeys.map(\.stringValue))
            let expected = Set(CodingKeys.allCases.map(\.rawValue))
            guard actual == expected else { throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "VERIFIER_RESULT_KEYS")) }
            schemaVersion = try container.decode(Int.self, forKey: .schemaVersion)
            candidateContentDigest = try container.decode(String.self, forKey: .candidateContentDigest)
            status = try container.decode(String.self, forKey: .status)
            candidateMount = try container.decode(String.self, forKey: .candidateMount)
            scratchMount = try container.decode(String.self, forKey: .scratchMount)
            observedCandidateContentDigest = try container.decode(String.self, forKey: .observedCandidateContentDigest)
            verificationInputDigest = try container.decode(String.self, forKey: .verificationInputDigest)
            candidateTreeSha256 = try container.decode(String.self, forKey: .candidateTreeSha256)
            candidateTreeUnchanged = try container.decode(Bool.self, forKey: .candidateTreeUnchanged)
            mutationSucceeded = try container.decode(Bool.self, forKey: .mutationSucceeded)
            isolationProbePassed = try container.decode(Bool.self, forKey: .isolationProbePassed)
            networkAbsent = try container.decode(Bool.self, forKey: .networkAbsent)
            references = try container.decode([String].self, forKey: .references)
        }
    }

    private struct AnyCodingKey: CodingKey {
        let stringValue: String
        let intValue: Int? = nil

        init?(stringValue: String) { self.stringValue = stringValue }
        init?(intValue: Int) { return nil }
    }

    private let processFactory: @MainActor () -> any CandidateVerifierManagedProcessV1
    private let runtimeRegistry: () throws -> ProductVerifierRuntimeRegistryV1
    private let fileManager: FileManager
    private let outputLimit = 20_000

    private static func isSafeMountPath(_ path: String) -> Bool {
        !path.contains(",") && !path.contains("\n") && !path.contains("\r")
    }

    init(
        processFactory: @escaping @MainActor () -> any CandidateVerifierManagedProcessV1 = { QemuVerifierManagedProcessV1() },
        runtimeRegistry: @escaping () throws -> ProductVerifierRuntimeRegistryV1 = { try .load() },
        fileManager: FileManager = .default,
    ) {
        self.processFactory = processFactory
        self.runtimeRegistry = runtimeRegistry
        self.fileManager = fileManager
    }

    func run(
        materializedCandidate: MaterializedCandidateV1,
        candidateInput: CandidateVerifierMaterialInputV1,
        contract: GoalVerificationContract,
        runtimeApproval: CandidateVerifierRuntimeApprovalV1? = nil,
        /// Called only after the managed OS process has started successfully.
        onProcessStarted: (() -> Void)? = nil,
        now: () -> Date = { Date() },
    ) async throws -> VerifierResultV1 {
        let verifier = try validateContract(contract, runtimeApproval: runtimeApproval)
        guard isRegularFileWithoutSymlink(verifier.qemuExecutableURL, requireExecutable: true) else {
            throw QemuReadonlyVerifierRunnerV1Error.executableUnavailable
        }
        guard isRegularFileWithoutSymlink(verifier.guestKernelURL, requireExecutable: false) else {
            throw QemuReadonlyVerifierRunnerV1Error.guestKernelUnavailable
        }
        guard isRegularFileWithoutSymlink(verifier.guestInitrdURL, requireExecutable: false) else {
            throw QemuReadonlyVerifierRunnerV1Error.guestInitrdUnavailable
        }
        guard isPrivateDirectory(materializedCandidate.rootURL),
              Self.isSafeMountPath(materializedCandidate.rootURL.path),
              materializedCandidate.candidateContentDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
            throw QemuReadonlyVerifierRunnerV1Error.candidateRootUnavailable
        }
        let kernelDigest = try sha256File(verifier.guestKernelURL)
        guard kernelDigest == verifier.guestKernelSha256 else {
            throw QemuReadonlyVerifierRunnerV1Error.guestKernelIdentityMismatch
        }
        let initrdDigest = try sha256File(verifier.guestInitrdURL)
        guard initrdDigest == verifier.guestInitrdSha256 else {
            throw QemuReadonlyVerifierRunnerV1Error.guestInitrdIdentityMismatch
        }
        for dependency in verifier.qemuDependencies {
            guard isRegularFileWithoutSymlink(dependency.url, requireExecutable: false),
                  try sha256File(dependency.url) == dependency.sha256 else {
                throw QemuReadonlyVerifierRunnerV1Error.dependencyIdentityMismatch
            }
        }
        let qemuDigest = try sha256File(verifier.qemuExecutableURL)
        guard qemuDigest.caseInsensitiveCompare(verifier.qemuExecutableSha256) == .orderedSame else {
            throw QemuReadonlyVerifierRunnerV1Error.executableIdentityMismatch
        }
        let started = now()
        let scratchURL = fileManager.temporaryDirectory
            .appendingPathComponent("planloop-verifier-scratch-\(UUID().uuidString.lowercased())", isDirectory: true)
        guard Self.isSafeMountPath(scratchURL.path) else {
            throw QemuReadonlyVerifierRunnerV1Error.candidateRootUnavailable
        }
        try fileManager.createDirectory(at: scratchURL, withIntermediateDirectories: false)
        try fileManager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: scratchURL.path)
        defer { try? fileManager.removeItem(at: scratchURL) }
        let guestInput = try CandidateVerifierGuestInputV1.prepare(candidate: materializedCandidate, input: candidateInput, under: scratchURL.deletingLastPathComponent())
        defer { guestInput.dispose() }

        let arguments = fixedArguments(
            verifier: verifier,
            materializedCandidate: materializedCandidate,
            scratchURL: scratchURL,
            guestInput: guestInput,
        )
        let process = processFactory()
        let exitBox = ExitBox()
        do {
            try process.start(
                executableURL: verifier.qemuExecutableURL,
                arguments: arguments,
                environment: ["LC_ALL": "C", "LANG": "C"],
                currentDirectoryURL: scratchURL,
                onOutput: nil,
                onExit: { status in exitBox.status = status },
            )
        } catch {
            process.reset()
            throw QemuReadonlyVerifierRunnerV1Error.processStartFailed
        }
        onProcessStarted?()
        defer { if process.isRunning { process.stop(timeout: 0.2) }; process.reset() }

        let deadline = Date().addingTimeInterval(verifier.timeout)
        while exitBox.status == nil {
            if Task.isCancelled {
                process.stop(timeout: 0.2)
                throw QemuReadonlyVerifierRunnerV1Error.cancelled
            }
            if Date() >= deadline {
                process.stop(timeout: 0.5)
                throw QemuReadonlyVerifierRunnerV1Error.timedOut
            }
            do { try await Task.sleep(for: .milliseconds(10)) } catch is CancellationError {
                throw QemuReadonlyVerifierRunnerV1Error.cancelled
            }
        }
        let exitStatus = exitBox.status ?? -1
        guard exitStatus == 0 else {
            throw QemuReadonlyVerifierRunnerV1Error.abnormalExit(exitStatus)
        }
        let output = process.latestOutput
        guard output.utf8.count <= outputLimit else {
            throw QemuReadonlyVerifierRunnerV1Error.outputTooLarge
        }
        let payload = try parse(output: output)
        guard payload.schemaVersion == 2,
              payload.candidateContentDigest.caseInsensitiveCompare(materializedCandidate.candidateContentDigest) == .orderedSame else {
            throw QemuReadonlyVerifierRunnerV1Error.candidateIdentityMismatch
        }
        guard payload.candidateMount == "ro" else {
            throw QemuReadonlyVerifierRunnerV1Error.candidateMountNotReadonly
        }
        guard payload.scratchMount == "rw" else {
            throw QemuReadonlyVerifierRunnerV1Error.scratchMountNotWritable
        }
        guard payload.verificationInputDigest == guestInput.descriptorDigest else {
            throw QemuReadonlyVerifierRunnerV1Error.verificationInputIdentityMismatch
        }
        guard !payload.mutationSucceeded, payload.candidateTreeUnchanged, payload.isolationProbePassed,
              try CandidateVerifierGuestInputV1.sha256(CandidateVerifierGuestInputV1.treeManifest(materializedCandidate)) == guestInput.treeDigest else {
            throw QemuReadonlyVerifierRunnerV1Error.mutationDetected
        }
        guard payload.networkAbsent else { throw QemuReadonlyVerifierRunnerV1Error.networkNotAbsent }
        guard payload.observedCandidateContentDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              payload.candidateTreeSha256.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
            throw QemuReadonlyVerifierRunnerV1Error.malformedResult
        }
        if payload.status == "PASS" {
            guard payload.observedCandidateContentDigest == materializedCandidate.candidateContentDigest,
                  payload.candidateTreeSha256 == guestInput.treeDigest else {
                throw QemuReadonlyVerifierRunnerV1Error.candidateIdentityMismatch
            }
        }
        guard payload.status == "PASS" || payload.status == "FAIL" else {
            throw QemuReadonlyVerifierRunnerV1Error.malformedResult
        }
        guard payload.references.count <= 16,
              payload.references.allSatisfy({ !$0.isEmpty && $0.utf8.count <= 256 }) else {
            throw QemuReadonlyVerifierRunnerV1Error.malformedResult
        }

        return VerifierResultV1(
            schemaVersion: 1,
            candidateContentDigest: materializedCandidate.candidateContentDigest,
            verifierId: verifier.verifierId,
            verifierVersion: verifier.verifierVersion,
            verifierPolicyVersion: verifier.verifierPolicyVersion,
            executionResult: payload.status == "PASS" ? .passed : .failed,
            runtimeIdentity: VerifierRuntimeIdentityV1(
                qemuExecutablePath: verifier.qemuExecutableURL.path,
                qemuExecutableSha256: qemuDigest,
                guestKernelSha256: kernelDigest,
                guestInitrdSha256: initrdDigest,
                qemuDependencyManifestSha256: verifier.qemuDependencyManifestSha256,
                verificationInputDigest: guestInput.descriptorDigest,
                candidateTreeSha256: payload.candidateTreeSha256,
                candidateMountMode: "ro",
                scratchMountMode: "rw",
            ),
            startedAt: ISO8601DateFormatter.verifierTimestamp(started),
            completedAt: ISO8601DateFormatter.verifierTimestamp(now()),
            exitStatus: exitStatus,
            boundedReferences: payload.references,
        )
    }

    /// Recompute every path-free runtime and candidate-input identity needed
    /// for exact evidence reuse, without constructing or starting a QEMU
    /// process. Any unavailable or changed artifact throws so the product
    /// caller can retain the normal verifier path.
    func currentCandidateIntegrityRuntimeIdentity(
        materializedCandidate: MaterializedCandidateV1,
        candidateInput: CandidateVerifierMaterialInputV1,
        contract: GoalVerificationContract,
        runtimeApproval: CandidateVerifierRuntimeApprovalV1? = nil,
    ) throws -> CandidateIntegrityRuntimeIdentityV1 {
        let verifier = try validateContract(contract, runtimeApproval: runtimeApproval)
        guard isRegularFileWithoutSymlink(verifier.qemuExecutableURL, requireExecutable: true) else {
            throw QemuReadonlyVerifierRunnerV1Error.executableUnavailable
        }
        guard isRegularFileWithoutSymlink(verifier.guestKernelURL, requireExecutable: false) else {
            throw QemuReadonlyVerifierRunnerV1Error.guestKernelUnavailable
        }
        guard isRegularFileWithoutSymlink(verifier.guestInitrdURL, requireExecutable: false) else {
            throw QemuReadonlyVerifierRunnerV1Error.guestInitrdUnavailable
        }
        guard isPrivateDirectory(materializedCandidate.rootURL),
              Self.isSafeMountPath(materializedCandidate.rootURL.path),
              materializedCandidate.candidateContentDigest == candidateInput.candidateContentDigest else {
            throw QemuReadonlyVerifierRunnerV1Error.candidateRootUnavailable
        }
        let kernelDigest = try sha256File(verifier.guestKernelURL)
        guard kernelDigest == verifier.guestKernelSha256 else {
            throw QemuReadonlyVerifierRunnerV1Error.guestKernelIdentityMismatch
        }
        let initrdDigest = try sha256File(verifier.guestInitrdURL)
        guard initrdDigest == verifier.guestInitrdSha256 else {
            throw QemuReadonlyVerifierRunnerV1Error.guestInitrdIdentityMismatch
        }
        for dependency in verifier.qemuDependencies {
            guard isRegularFileWithoutSymlink(dependency.url, requireExecutable: false),
                  try sha256File(dependency.url) == dependency.sha256 else {
                throw QemuReadonlyVerifierRunnerV1Error.dependencyIdentityMismatch
            }
        }
        let qemuDigest = try sha256File(verifier.qemuExecutableURL)
        guard qemuDigest.caseInsensitiveCompare(verifier.qemuExecutableSha256) == .orderedSame else {
            throw QemuReadonlyVerifierRunnerV1Error.executableIdentityMismatch
        }

        let guestInput = try CandidateVerifierGuestInputV1.prepare(
            candidate: materializedCandidate,
            input: candidateInput,
            under: fileManager.temporaryDirectory,
        )
        defer { guestInput.dispose() }
        return CandidateIntegrityRuntimeIdentityV1(
            qemuExecutableSha256: qemuDigest,
            qemuDependencyManifestSha256: verifier.qemuDependencyManifestSha256,
            guestKernelSha256: kernelDigest,
            guestInitrdSha256: initrdDigest,
            verificationInputDigest: guestInput.descriptorDigest,
            candidateTreeSha256: guestInput.treeDigest,
        )
    }

    private func fixedArguments(
        verifier: RegisteredVerifierV1,
        materializedCandidate: MaterializedCandidateV1,
        scratchURL: URL,
        guestInput: CandidateVerifierGuestInputV1,
    ) -> [String] {
        [
            "-machine", "virt",
            "-cpu", "cortex-a72",
            "-accel", "tcg,thread=single",
            "-m", "256M",
            "-nographic",
            "-no-reboot",
            "-nic", "none",
            "-monitor", "none",
            "-kernel", verifier.guestKernelURL.path,
            "-initrd", verifier.guestInitrdURL.path,
            "-append", "console=ttyAMA0 rdinit=/init panic=-1 quiet loglevel=3",
            "-virtfs", "local,path=\(materializedCandidate.rootURL.path),mount_tag=planloop-candidate,security_model=none,readonly=on",
            "-virtfs", "local,path=\(scratchURL.path),mount_tag=planloop-scratch,security_model=none,readonly=off",
            "-virtfs", "local,path=\(guestInput.rootURL.path),mount_tag=planloop-verifier-input,security_model=none,readonly=on",
            "-fw_cfg", "name=opt/planloop/verifier/input-digest,string=\(guestInput.descriptorDigest)",
            "-fw_cfg", "name=opt/planloop/verifier/id,string=\(verifier.verifierId)",
            "-fw_cfg", "name=opt/planloop/verifier/version,string=\(verifier.verifierVersion)",
            "-fw_cfg", "name=opt/planloop/verifier/candidate-digest,string=\(materializedCandidate.candidateContentDigest)",
        ]
    }

    func validateContract(
        _ contract: GoalVerificationContract,
        runtimeApproval: CandidateVerifierRuntimeApprovalV1? = nil,
    ) throws -> RegisteredVerifierV1 {
        if let runtimeApproval, !runtimeApproval.isApproved { throw QemuReadonlyVerifierRunnerV1Error.runtimeApprovalMismatch }
        let verifier = try RegisteredVerifierResolverV1.resolve(contract, registry: runtimeRegistry())
        if let runtimeApproval, !runtimeApproval.matches(verifier) { throw QemuReadonlyVerifierRunnerV1Error.runtimeApprovalMismatch }
        return verifier
    }

    private func parse(output: String) throws -> GuestResultPayload {
        let prefix = "PLANLOOP_VERIFIER_RESULT_V1 "
        // Serial output uses CRLF. Swift treats that pair as one Character;
        // splitting on individual Character values would retain trailing boot
        // output inside the JSON. Foundation splits newline scalars correctly.
        let lines = output.components(separatedBy: .newlines).filter { $0.hasPrefix(prefix) }
        guard lines.count == 1, let line = lines.first else {
            throw QemuReadonlyVerifierRunnerV1Error.malformedResult
        }
        let json = String(line.dropFirst(prefix.count))
        guard let data = json.data(using: .utf8) else { throw QemuReadonlyVerifierRunnerV1Error.malformedResult }
        do {
            return try JSONDecoder().decode(GuestResultPayload.self, from: data)
        } catch {
            throw QemuReadonlyVerifierRunnerV1Error.malformedResult
        }
    }

    private func isRegularFileWithoutSymlink(_ url: URL, requireExecutable: Bool) -> Bool {
        guard fileManager.fileExists(atPath: url.path),
              url.resolvingSymlinksInPath().standardizedFileURL.path == url.standardizedFileURL.path,
              (try? fileManager.attributesOfItem(atPath: url.path)[.type] as? FileAttributeType) == .typeRegular else {
            return false
        }
        guard (try? fileManager.destinationOfSymbolicLink(atPath: url.path)) == nil else { return false }
        let attributes = try? fileManager.attributesOfItem(atPath: url.path)
        let mode = (attributes?[.posixPermissions] as? NSNumber)?.intValue ?? 0
        return !requireExecutable || mode & 0o111 != 0
    }

    private func isPrivateDirectory(_ url: URL) -> Bool {
        guard fileManager.fileExists(atPath: url.path),
              url.resolvingSymlinksInPath().standardizedFileURL.path == url.standardizedFileURL.path,
              (try? fileManager.attributesOfItem(atPath: url.path)[.type] as? FileAttributeType) == .typeDirectory,
              (try? fileManager.destinationOfSymbolicLink(atPath: url.path)) == nil else { return false }
        let attributes = try? fileManager.attributesOfItem(atPath: url.path)
        return ((attributes?[.posixPermissions] as? NSNumber)?.intValue ?? 0) & 0o077 == 0
    }

    private func sha256File(_ url: URL) throws -> String {
        guard let handle = try? FileHandle(forReadingFrom: url) else { throw QemuReadonlyVerifierRunnerV1Error.guestInitrdUnavailable }
        defer { try? handle.close() }
        var hasher = SHA256()
        while true {
            let chunk = try handle.read(upToCount: 1024 * 1024) ?? Data()
            if chunk.isEmpty { break }
            hasher.update(data: chunk)
        }
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }
}

private extension ISO8601DateFormatter {
    static func verifierTimestamp(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.string(from: date)
    }
}

/// A complete, bounded output drain for this short-lived guest. The generic
/// ManagedProcess retains a rolling UI tail; a verifier must reject oversized
/// output and cannot lose its final protocol line at process termination.
@MainActor
private final class QemuVerifierManagedProcessV1: CandidateVerifierManagedProcessV1 {
    private final class Output: @unchecked Sendable {
        private let lock = NSLock()
        private var bytes = Data()
        func append(_ data: Data) { lock.lock(); defer { lock.unlock() }; if bytes.count <= 20_000 { bytes.append(data.prefix(20_001 - bytes.count)) } }
        func text() -> String { lock.lock(); defer { lock.unlock() }; return String(decoding: bytes, as: UTF8.self) }
    }
    private var process: Process?
    private var pipe: Pipe?
    private(set) var latestOutput = ""
    var isRunning: Bool { process?.isRunning == true }
    func start(executableURL: URL, arguments: [String], environment: [String: String], currentDirectoryURL: URL?, onOutput: (@MainActor @Sendable (String) -> Void)?, onExit: (@MainActor @Sendable (Int32) -> Void)?) throws {
        let process = Process(), pipe = Pipe(), output = Output()
        process.executableURL = executableURL; process.arguments = arguments; process.environment = environment
        process.currentDirectoryURL = currentDirectoryURL
        process.standardInput = FileHandle.nullDevice; process.standardOutput = pipe; process.standardError = pipe
        self.process = process; self.pipe = pipe
        do { try process.run() } catch { reset(); throw error }
        // Exactly one drain owns the pipe from launch through EOF. Completion
        // is published only after it has consumed the final protocol bytes.
        DispatchQueue.global(qos: .utility).async { [weak self] in
            while let bytes = try? pipe.fileHandleForReading.read(upToCount: 8_192), !bytes.isEmpty { output.append(bytes) }
            process.waitUntilExit()
            let text = output.text(), status = process.terminationStatus
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.latestOutput = text
                onOutput?(text); onExit?(status)
            }
        }
    }
    func stop(timeout: TimeInterval) {
        guard let process, process.isRunning else { return }
        process.terminate()
        let deadline = Date().addingTimeInterval(timeout)
        while process.isRunning && Date() < deadline { RunLoop.main.run(until: Date().addingTimeInterval(0.01)) }
        if process.isRunning { kill(process.processIdentifier, SIGKILL); process.waitUntilExit() }
    }
    func reset() { pipe?.fileHandleForReading.readabilityHandler = nil; pipe = nil; process = nil; latestOutput = "" }
}
