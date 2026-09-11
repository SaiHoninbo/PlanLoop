import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite
@MainActor
struct MCPCompatibilityTests {
    @Test
    func fingerprintIsRecursiveAndOrderIndependent() throws {
        let first = #"{"result":{"tools":[{"name":"z","inputSchema":{"properties":{"b":1,"a":2}}},{"name":"a","description":"A"}]}}"#.data(using: .utf8)!
        let second = #"{"tools":[{"description":"A","name":"a"},{"inputSchema":{"properties":{"a":2,"b":1}},"name":"z"}]}"#.data(using: .utf8)!
        let left = try MCPToolSurfaceFingerprint.make(from: first)
        let right = try MCPToolSurfaceFingerprint.make(from: second)
        #expect(left.digest == right.digest)
        #expect(left.toolNames == ["a", "z"])
    }

    @Test
    func frozenReadonlyToolSurfaceMustUseFrozenNames() throws {
        let tools = (0..<MCPToolSurfaceFingerprint.frozenToolNames.count).map { ["name": "fake_\($0)"] }
        let data = try JSONSerialization.data(withJSONObject: ["tools": tools])
        #expect(throws: MCPToolSurfaceFingerprintError.frozenToolContractMismatch) {
            try MCPToolSurfaceFingerprint.make(from: data)
        }
    }

    @Test
    func frozenReadonlyToolSurfaceHasExactlyTheCanonicalTwentyNames() {
        let expected = [
            "list_dir", "list_repositories", "planloop_context_get", "planloop_engineering_work_status_get", "planloop_genesis_admission_intent_prepare", "planloop_goal_state_get",
            "planloop_implementation_gap_get", "planloop_project_state_get", "planloop_review_packet_get",
            "planloop_run_get", "planloop_runs_list", "planloop_source_change_summary_get", "read_file",
            "read_files", "repo_git_snapshot_get", "resolve_repository", "review_skills_list", "review_skills_resolve",
            "review_skills_validate", "search_text",
        ]
        #expect(MCPToolSurfaceFingerprint.frozenToolNames.count == 20)
        #expect(MCPToolSurfaceFingerprint.frozenToolNames == expected)
        #expect(Set(MCPToolSurfaceFingerprint.frozenToolNames).count == 20)
        #expect(MCPCompatibilityArtifact.frozenToolNames == expected)
    }

    @Test
    func resolverSeparatesReleaseChangeRefreshAdviceAndConnectorSync() {
        let old = MCPToolSurfaceSnapshot(digest: String(repeating: "a", count: 64), toolCount: 1, toolNames: ["read_file"], perToolDigest: ["read_file": String(repeating: "b", count: 64)], releaseKey: String(repeating: "1", count: 64))
        let changed = MCPToolSurfaceSnapshot(digest: String(repeating: "c", count: 64), toolCount: 1, toolNames: ["read_file"], perToolDigest: ["read_file": String(repeating: "d", count: 64)], releaseKey: String(repeating: "2", count: 64))
        #expect(MCPCompatibilityResolver.releaseChange(previous: old, current: changed) == .schemaChanged)
        #expect(MCPCompatibilityResolver.refreshAdvice(for: .schemaChanged) == .recommended)
        #expect(MCPCompatibilityResolver.refreshAdvice(for: .schemaChanged, hasPreviousRelease: true) == .required)
        #expect(MCPCompatibilityResolver.refreshAdvice(for: .toolAddedRemoved, hasPreviousRelease: false) == .recommended)
        #expect(MCPCompatibilityResolver.refreshAdvice(for: .toolAddedRemoved) == .recommended)
        #expect(MCPCompatibilityResolver.refreshAdvice(for: .toolAddedRemoved, hasPreviousRelease: true) == .required)
        #expect(MCPCompatibilityResolver.syncStatus(current: MCPObservedRuntime(surface: changed, observedAt: Date()), verification: nil) == .unknown)
    }

    @Test
    func connectorSyncRequiresAuthoritativeEndpointAndExactDigest() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("PlanLoopMCPCompatibility-\(UUID().uuidString)", isDirectory: true)
        let file = directory.appendingPathComponent("mcp-compatibility.json")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let service = MCPCompatibilityService(store: MCPCompatibilityStore(fileURL: file))
        let key = String(repeating: "a", count: 64)
        let payload = #"{"tools":[{"name":"read_file"}]}"#.data(using: .utf8)!
        _ = try service.observeRuntimeToolsList(payload, releaseKey: key)
        #expect(service.state.connectorSync == .unknown)
        #expect(throws: MCPCompatibilityServiceError.invalidVerificationEvidence) {
            try service.recordChatGPTVerification(digest: service.state.currentRuntime!.digest, evidenceId: "evidence", endpointIdentity: "UNKNOWN")
        }
    }

    @Test
    func invalidArtifactNeverProducesCompatibleState() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("PlanLoopMCPCompatibility-\(UUID().uuidString)", isDirectory: true)
        let file = directory.appendingPathComponent("mcp-compatibility.json")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let service = MCPCompatibilityService(store: MCPCompatibilityStore(fileURL: file))
        let malformed = #"{"schema_version":1,"tool_count":17,"tool_names":[]}"#.data(using: .utf8)!
        #expect(throws: MCPCompatibilityServiceError.invalidArtifact) {
            try service.observeRuntimeToolsList(malformed)
        }
        #expect(service.state.compatibilityStatus == .unknown)
    }

    @Test
    func distinctReleaseRotatesPreviousDescriptorExactlyOnce() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("PlanLoopMCPCompatibility-\(UUID().uuidString)", isDirectory: true)
        let file = directory.appendingPathComponent("mcp-compatibility.json")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let firstKey = String(repeating: "1", count: 64)
        let secondKey = String(repeating: "2", count: 64)
        let firstPayload = #"{"tools":[{"name":"read_file","description":"one"}]}"#.data(using: .utf8)!
        let secondPayload = #"{"tools":[{"name":"read_file","description":"two"}]}"#.data(using: .utf8)!
        let service = MCPCompatibilityService(store: MCPCompatibilityStore(fileURL: file))
        _ = try service.observeRuntimeToolsList(firstPayload, releaseKey: firstKey)
        _ = try service.observeRuntimeToolsList(secondPayload, releaseKey: secondKey)
        #expect(service.document.previousRelease?.releaseKey == firstKey)
        let restarted = MCPCompatibilityService(store: MCPCompatibilityStore(fileURL: file))
        _ = try restarted.observeRuntimeToolsList(secondPayload, releaseKey: secondKey)
        #expect(restarted.document.previousRelease?.releaseKey == firstKey)
    }

    @Test
    func malformedStateIsPreservedAndCannotBeOverwritten() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("PlanLoopMCPCompatibility-\(UUID().uuidString)", isDirectory: true)
        let file = directory.appendingPathComponent("mcp-compatibility.json")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let bytes = Data("{malformed".utf8)
        try bytes.write(to: file)
        defer { try? FileManager.default.removeItem(at: directory) }

        let store = MCPCompatibilityStore(fileURL: file)
        _ = store.load()
        #expect(store.isMalformed)
        #expect(try Data(contentsOf: file) == bytes)
        #expect(throws: MCPCompatibilityStoreError.invalidDocument) {
            try store.save(MCPCompatibilityDocument())
        }
    }

    @Test
    func sameReleaseDescriptorInstabilityFailsClosed() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("PlanLoopMCPCompatibility-\(UUID().uuidString)", isDirectory: true)
        let file = directory.appendingPathComponent("mcp-compatibility.json")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let key = String(repeating: "a", count: 64)
        let service = MCPCompatibilityService(store: MCPCompatibilityStore(fileURL: file))
        let first = #"{"tools":[{"name":"read_file","description":"one"}]}"#.data(using: .utf8)!
        let second = #"{"tools":[{"name":"read_file","description":"two"}]}"#.data(using: .utf8)!
        _ = try service.observeRuntimeToolsList(first, releaseKey: key)
        #expect(throws: MCPCompatibilityServiceError.artifactInstability) {
            try service.observeRuntimeToolsList(second, releaseKey: key)
        }
        let persisted = MCPCompatibilityStore(fileURL: file).load()
        #expect(persisted.currentRuntime?.digest != nil)
        #expect(persisted.currentRuntime?.releaseKey == key)
    }

    @Test
    func startupReobservationPreservesDurableReleaseClassification() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("PlanLoopMCPCompatibility-\(UUID().uuidString)", isDirectory: true)
        let file = directory.appendingPathComponent("mcp-compatibility.json")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let firstKey = String(repeating: "1", count: 64)
        let secondKey = String(repeating: "2", count: 64)
        let first = MCPCompatibilityService(store: MCPCompatibilityStore(fileURL: file))
        _ = try first.observeRuntimeToolsList(#"{"tools":[{"name":"read_file","description":"one"}]}"#.data(using: .utf8)!, releaseKey: firstKey)
        _ = try first.observeRuntimeToolsList(#"{"tools":[{"name":"read_file","description":"two"}]}"#.data(using: .utf8)!, releaseKey: secondKey)
        #expect(first.state.releaseChange == .schemaChanged)

        let restarted = MCPCompatibilityService(store: MCPCompatibilityStore(fileURL: file))
        _ = try restarted.observeRuntimeToolsList(#"{"tools":[{"name":"read_file","description":"two"}]}"#.data(using: .utf8)!, releaseKey: secondKey)
        #expect(restarted.state.releaseChange == .schemaChanged)
        #expect(restarted.document.previousRelease?.releaseKey == firstKey)
    }
}
