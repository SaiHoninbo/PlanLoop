import Darwin
import Foundation

struct ChatGPTReadbackObservation: Equatable, Sendable, Identifiable {
    let requestId: String
    let callId: String
    let toolName: String
    let observedAt: Date

    var id: String { "\(requestId):\(callId)" }
}

/// The only evidence that can move the product surface from
/// READY_CHATGPT_UNVERIFIED to READY is a successful readonly MCP call that
/// crossed the managed authority boundary.  The MCP runtime already emits a
/// bounded JSONL trace for that transport exchange; this reader turns the
/// correlated trace records into a typed, endpoint/runtime-bound receipt.
struct ChatGPTReadbackEvidence: Codable, Equatable, Sendable {
    static let currentSchemaVersion = 1
    static let authority = MCPCompatibilityService.chatGPTReadbackAuthority

    let schemaVersion: Int
    let requestId: String
    let callId: String
    let toolName: String
    let digest: String
    let releaseKey: String
    let endpointIdentity: String
    let evidenceId: String
    let observedAt: Date
    let authenticatedReadonly: Bool
    let resultKind: String

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case schemaVersion = "schema_version"
        case requestId = "request_id"
        case callId = "call_id"
        case toolName = "tool_name"
        case digest
        case releaseKey = "release_key"
        case endpointIdentity = "endpoint_identity"
        case evidenceId = "evidence_id"
        case observedAt = "observed_at"
        case authenticatedReadonly = "authenticated_readonly"
        case resultKind = "result_kind"
    }

    init(
        requestId: String,
        callId: String,
        toolName: String,
        digest: String,
        releaseKey: String,
        endpointIdentity: String,
        evidenceId: String,
        observedAt: Date = Date(),
        authenticatedReadonly: Bool = true,
        resultKind: String = "success",
    ) {
        self.schemaVersion = Self.currentSchemaVersion
        self.requestId = requestId
        self.callId = callId
        self.toolName = toolName
        self.digest = digest
        self.releaseKey = releaseKey
        self.endpointIdentity = endpointIdentity
        self.evidenceId = evidenceId
        self.observedAt = observedAt
        self.authenticatedReadonly = authenticatedReadonly
        self.resultKind = resultKind
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        let allowed = Set(CodingKeys.allCases.map(\.stringValue))
        guard Set(values.allKeys.map(\.stringValue)).isSubset(of: allowed) else {
            throw ChatGPTReadbackEvidenceError.invalidEvidence
        }
        self.schemaVersion = try values.decode(Int.self, forKey: .schemaVersion)
        self.requestId = try values.decode(String.self, forKey: .requestId)
        self.callId = try values.decode(String.self, forKey: .callId)
        self.toolName = try values.decode(String.self, forKey: .toolName)
        self.digest = try values.decode(String.self, forKey: .digest)
        self.releaseKey = try values.decode(String.self, forKey: .releaseKey)
        self.endpointIdentity = try values.decode(String.self, forKey: .endpointIdentity)
        self.evidenceId = try values.decode(String.self, forKey: .evidenceId)
        self.observedAt = try values.decode(Date.self, forKey: .observedAt)
        self.authenticatedReadonly = try values.decode(Bool.self, forKey: .authenticatedReadonly)
        self.resultKind = try values.decode(String.self, forKey: .resultKind)
        try validate()
    }

    func validate() throws {
        guard schemaVersion == Self.currentSchemaVersion,
              requestId.range(of: "^[0-9a-fA-F-]{36}$", options: .regularExpression) != nil,
              callId.range(of: "^[A-Za-z0-9._:-]{1,128}$", options: .regularExpression) != nil,
              MCPCompatibilityArtifact.frozenToolNames.contains(toolName),
              digest.range(of: "^[0-9a-fA-F]{64}$", options: .regularExpression) != nil,
              releaseKey.range(of: "^[0-9a-fA-F]{64}$", options: .regularExpression) != nil,
              endpointIdentity.range(of: "^[A-Za-z0-9_-]{16,256}$", options: .regularExpression) != nil,
              evidenceId.range(of: "^[A-Za-z0-9._:-]{1,256}$", options: .regularExpression) != nil,
              authenticatedReadonly,
              resultKind == "success" else {
            throw ChatGPTReadbackEvidenceError.invalidEvidence
        }
    }
}

enum ChatGPTReadbackEvidenceError: LocalizedError, Equatable {
    case invalidEvidence
    case insecureTrace

    var errorDescription: String? {
        switch self {
        case .invalidEvidence: return "ChatGPT readonly readback evidence 無效"
        case .insecureTrace: return "ChatGPT readonly readback trace 不是安全的私有檔案"
        }
    }
}

/// Reads only the append-only runtime trace.  It deliberately does not expose
/// arbitrary trace payloads to SwiftUI and never writes credentials or source
/// data.  A session offset prevents stale evidence from a previous runtime
/// process from being replayed after restart.
final class ChatGPTReadbackEvidenceStore {
    static let defaultFileURL: URL = {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library", isDirectory: true)
            .appendingPathComponent("Application Support", isDirectory: true)
            .appendingPathComponent("PlanLoop Desktop", isDirectory: true)
            .appendingPathComponent("diagnostics", isDirectory: true)
            .appendingPathComponent("mcp-trace.jsonl")
    }()

    let fileURL: URL
    private let fileManager: FileManager
    private(set) var sessionOffset: UInt64 = 0
    private(set) var malformedTrace = false

    init(fileURL: URL? = nil, fileManager: FileManager = .default) {
        self.fileURL = (fileURL ?? Self.defaultFileURL).standardizedFileURL
        self.fileManager = fileManager
    }

    /// Starts a new runtime session at the current file end. Existing records
    /// are intentionally not deleted: preserving diagnostics is useful, while
    /// the offset prevents old authenticated calls from being replayed.
    func beginSession() {
        guard let attributes = try? fileManager.attributesOfItem(atPath: fileURL.path),
              let size = attributes[.size] as? NSNumber else {
            sessionOffset = 0
            return
        }
        sessionOffset = UInt64(max(0, size.int64Value))
    }

    func latestObservation() -> ChatGPTReadbackObservation? {
        guard secureReadableTrace() else { return nil }
        guard let handle = try? FileHandle(forReadingFrom: fileURL) else { return nil }
        defer { try? handle.close() }
        do {
            try handle.seek(toOffset: sessionOffset)
            let data = handle.readDataToEndOfFile()
            guard data.count <= 4 * 1024 * 1024 else { throw ChatGPTReadbackEvidenceError.insecureTrace }
            var latest: ChatGPTReadbackObservation?
            for lineData in data.split(separator: 0x0A, omittingEmptySubsequences: true) {
                guard lineData.count <= 16 * 1024 else { continue }
                guard let object = try? JSONSerialization.jsonObject(with: Data(lineData)) as? [String: Any],
                      object["stage"] as? String == "tool.call.result",
                      object["result_kind"] as? String == "success",
                      let requestId = object["request_id"] as? String,
                      let callId = object["call_id"] as? String,
                      let toolName = object["tool_name"] as? String,
                      requestId.range(of: "^[0-9a-fA-F-]{36}$", options: .regularExpression) != nil,
                      callId.range(of: "^[A-Za-z0-9._:-]{1,128}$", options: .regularExpression) != nil,
                      MCPCompatibilityArtifact.frozenToolNames.contains(toolName) else { continue }

                // The runtime's existing bounded trace has separate records
                // for request reception and controlled policy creation.  A
                // result is admissible only when both records for this exact
                // request prove an authenticated readonly exchange.
                let priorRecords = data.split(separator: 0x0A, omittingEmptySubsequences: true)
                    .compactMap { try? JSONSerialization.jsonObject(with: Data($0)) as? [String: Any] }
                    .filter { ($0["request_id"] as? String) == requestId }
                let received = priorRecords.contains {
                    ($0["stage"] as? String) == "request.received" &&
                    ($0["assertion_present"] as? Bool) == true
                }
                let authorized = priorRecords.contains {
                    ($0["stage"] as? String) == "controlled.policy.created" &&
                    ($0["policy_created"] as? Bool) == true &&
                    ($0["authority_fields_complete"] as? Bool) == true
                }
                guard received && authorized else { continue }

                // The endpoint/release/tool-surface binding is supplied by
                // Desktop from its current authority and compatibility state,
                // never trusted from the untrusted trace payload.
                latest = ChatGPTReadbackObservation(
                    requestId: requestId,
                    callId: callId,
                    toolName: toolName,
                    observedAt: Date(),
                )
            }
            return latest
        } catch {
            malformedTrace = true
            return nil
        }
    }

    private func secureReadableTrace() -> Bool {
        guard fileURL.path != "/",
              fileManager.fileExists(atPath: fileURL.path),
              (try? fileManager.destinationOfSymbolicLink(atPath: fileURL.path)) == nil,
              let attributes = try? fileManager.attributesOfItem(atPath: fileURL.path),
              (attributes[.type] as? FileAttributeType) == .typeRegular,
              (attributes[.ownerAccountID] as? NSNumber)?.uint32Value == getuid(),
              (attributes[.size] as? NSNumber)?.intValue ?? 0 <= 4 * 1024 * 1024 else {
            return false
        }
        return true
    }
}

/// Polling is intentionally bounded and quiet.  It does not open ChatGPT or
/// synthesize a receipt; it only hands a correlated runtime observation to the
/// DesktopStore callback.
@MainActor
final class ChatGPTReadbackIngress: ObservableObject {
    let evidenceStore: ChatGPTReadbackEvidenceStore
    private var task: Task<Void, Never>?
    private var lastEvidenceId: String?
    var onObservation: ((ChatGPTReadbackObservation) -> Void)?

    init(evidenceStore: ChatGPTReadbackEvidenceStore = ChatGPTReadbackEvidenceStore()) {
        self.evidenceStore = evidenceStore
    }

    func beginSession() {
        evidenceStore.beginSession()
        lastEvidenceId = nil
    }

    func start() {
        stop()
        task = Task { [weak self] in
            while !Task.isCancelled {
                await MainActor.run { self?.poll() }
                try? await Task.sleep(for: .milliseconds(500))
            }
        }
    }

    func stop() {
        task?.cancel()
        task = nil
    }

    func poll() {
        guard let observation = evidenceStore.latestObservation() else { return }
        let observationId = "\(observation.requestId):\(observation.callId)"
        guard observationId != lastEvidenceId else { return }
        lastEvidenceId = observationId
        onObservation?(observation)
    }
}
