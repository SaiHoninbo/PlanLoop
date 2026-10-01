import Foundation
import CryptoKit
import Testing
@testable import PlanLoopDesktop

@Suite
@MainActor
struct MCPCompatibilityTests {
    @Test
    func packagingProducerAndDesktopConsumerUseSameFrozenNames() throws {
        let producerNames = try packagingProducerToolNames()
        #expect(producerNames.count == 20)
        #expect(producerNames == MCPToolSurfaceFingerprint.frozenToolNames)
        #expect(producerNames == MCPCompatibilityArtifact.frozenToolNames)
    }

    @Test
    func acceptsCompletePackagingProducerArtifactWithoutClaimingConnectorVerification() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("PlanLoopMCPArtifact-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let file = directory.appendingPathComponent("compatibility.json")
        let data = try packagingArtifact(toolNames: packagingProducerToolNames())
        let service = MCPCompatibilityService(store: MCPCompatibilityStore(fileURL: file))
        let state = try service.observeRuntimeToolsList(data, appVersion: "0.1.0")
        #expect(state.compatibilityStatus == .compatible)
        #expect(state.currentRuntime?.toolCount == 20)
        #expect(state.currentRuntime?.toolNames.contains("planloop_engineering_work_status_get") == true)
        #expect(state.connectorSync == .unknown)
        #expect(MCPCompatibilityStore(fileURL: file).load().compatibilityStatus == .compatible)
    }

    @Test
    func rejectsPackagingArtifactWithMissingOrSubstitutedWorkStatusTool() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("PlanLoopMCPArtifact-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let service = MCPCompatibilityService(store: MCPCompatibilityStore(fileURL: directory.appendingPathComponent("compatibility.json")))
        let names = try packagingProducerToolNames()
        let missing = names.filter { $0 != "planloop_engineering_work_status_get" }
        let substituted = (missing + ["unapproved_tool"]).sorted()
        for rejectedNames in [missing, substituted] {
            let data = try packagingArtifact(toolNames: rejectedNames)
            #expect(throws: MCPCompatibilityServiceError.invalidArtifact) {
                try service.observeRuntimeToolsList(data, appVersion: "0.1.0")
            }
        }
        #expect(service.state.compatibilityStatus == .unknown)
    }

    private func packagingProducerToolNames() throws -> [String] {
        let packageRoot = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let producer = try String(contentsOf: packageRoot.appendingPathComponent("script/generate_mcp_tool_surface.mjs"), encoding: .utf8)
        let start = try #require(producer.range(of: "const NAMES = "))
        let end = try #require(producer.range(of: ".sort();", range: start.upperBound..<producer.endIndex))
        return try JSONDecoder().decode([String].self, from: Data(producer[start.upperBound..<end.lowerBound].utf8)).sorted()
    }

    private func packagingArtifact(toolNames: [String]) throws -> Data {
        let tools = toolNames.map { ["name": $0, "inputSchema": ["type": "object"]] as [String: Any] }
        let surfaceDigest = try artifactDigest(tools)
        let perTool = try zip(toolNames, tools).map { name, descriptor in
            ["name": name, "digest": try artifactDigest(descriptor)]
        }
        let sourceIdentity = String(repeating: "a", count: 64)
        let binaryDigest = String(repeating: "b", count: 64)
        let runtimeIdentity = "readonly-filesystem-mcp@0.1.0:\(binaryDigest)"
        let releaseInput = "0.1.0|\(runtimeIdentity)|\(sourceIdentity)|\(MCPCompatibilityArtifact.canonicalizationVersion)|\(surfaceDigest)"
        let releaseKey = SHA256.hash(data: Data(releaseInput.utf8)).map { String(format: "%02x", $0) }.joined()
        return try JSONSerialization.data(withJSONObject: [
            "schema_version": 1, "algorithm": "PLANLOOP_MCP_TOOL_SURFACE_V1",
            "canonicalization": MCPCompatibilityArtifact.canonicalizationVersion,
            "app_version": "0.1.0", "server_name": "readonly-filesystem-mcp", "server_version": "0.1.0",
            "minimum_supported_runtime": "0.1.0", "maximum_tested_runtime": "0.1.0",
            "source_identity": sourceIdentity, "source_head_context": String(repeating: "1", count: 40),
            "source_commit": String(repeating: "2", count: 40), "source_tree": String(repeating: "3", count: 40),
            "built_artifact_sha256": binaryDigest, "package_lock_sha256": String(repeating: "c", count: 64),
            "runtime_identity": runtimeIdentity, "release_key": releaseKey,
            "protocol_parity": ["legacy_modern_exact": true], "tool_count": toolNames.count,
            "tool_names": toolNames, "per_tool_digests": perTool,
            "tool_surface_digest": surfaceDigest, "tools": tools,
        ], options: [.sortedKeys])
    }

    private func artifactDigest(_ value: Any) throws -> String {
        let bytes = try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .withoutEscapingSlashes])
        return SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    }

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
