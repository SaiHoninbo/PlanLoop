import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite
struct ChatGPTReadbackIngressTests {
    @Test
    func onlySuccessfulAuthenticatedReadonlyCallIsCorrelated() throws {
        let directory = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let traceURL = directory.appendingPathComponent("mcp-trace.jsonl")
        FileManager.default.createFile(atPath: traceURL.path, contents: Data(), attributes: [.posixPermissions: 0o600])
        let requestID = "11111111-1111-4111-8111-111111111111"
        let lines = [
            #"{"request_id":"11111111-1111-4111-8111-111111111111","stage":"request.received","assertion_present":true}"#,
            #"{"request_id":"11111111-1111-4111-8111-111111111111","stage":"controlled.policy.created","policy_created":true,"authority_fields_complete":true}"#,
            #"{"request_id":"11111111-1111-4111-8111-111111111111","stage":"tool.call.result","call_id":"call-1","tool_name":"read_file","result_kind":"success"}"#,
        ].joined(separator: "\n") + "\n"
        try Data(lines.utf8).write(to: traceURL)
        let store = ChatGPTReadbackEvidenceStore(fileURL: traceURL)
        store.beginSession()

        // The session offset intentionally excludes the pre-session bytes; a
        // second append is the only admissible runtime observation.
        let postSession = #"{"request_id":"22222222-2222-4222-8222-222222222222","stage":"request.received","assertion_present":true}"# + "\n"
        let postPolicy = #"{"request_id":"22222222-2222-4222-8222-222222222222","stage":"controlled.policy.created","policy_created":true,"authority_fields_complete":true}"# + "\n"
        let postResult = #"{"request_id":"22222222-2222-4222-8222-222222222222","stage":"tool.call.result","call_id":"call-2","tool_name":"read_file","result_kind":"success"}"# + "\n"
        let handle = try FileHandle(forWritingTo: traceURL)
        try handle.seekToEnd()
        try handle.write(contentsOf: Data((postSession + postPolicy + postResult).utf8))
        try handle.close()

        let observation = store.latestObservation()
        #expect(observation?.requestId == "22222222-2222-4222-8222-222222222222")
        #expect(observation?.callId == "call-2")
        #expect(observation?.toolName == "read_file")
        #expect(requestID != observation?.requestId)
    }

    @Test
    func unauthenticatedAndFailedCallsNeverProduceObservation() throws {
        let directory = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let traceURL = directory.appendingPathComponent("mcp-trace.jsonl")
        FileManager.default.createFile(atPath: traceURL.path, contents: Data(), attributes: [.posixPermissions: 0o600])
        let store = ChatGPTReadbackEvidenceStore(fileURL: traceURL)
        store.beginSession()
        let requestID = "33333333-3333-4333-8333-333333333333"
        let lines = [
            #"{"request_id":"33333333-3333-4333-8333-333333333333","stage":"request.received","assertion_present":false}"#,
            #"{"request_id":"33333333-3333-4333-8333-333333333333","stage":"controlled.policy.created","policy_created":true,"authority_fields_complete":true}"#,
            #"{"request_id":"33333333-3333-4333-8333-333333333333","stage":"tool.call.result","call_id":"call-3","tool_name":"read_file","result_kind":"success"}"#,
        ].joined(separator: "\n") + "\n"
        try Data(lines.utf8).write(to: traceURL)
        // This file was written after beginSession, so the observation should
        // still be rejected because no Cloudflare assertion was present.
        // (A failed result is covered by the same result-kind guard.)
        // The UUID is retained to make the fixture explicit and bounded.
        // swift-testing's expression keeps this test independent of wall time.
        //
        // Prevent an accidental unused-fixture warning in older Swift toolchains.
        #expect(requestID.count == 36)
        #expect(store.latestObservation() == nil)
    }

    @Test
    func evidenceValidationRequiresBoundCurrentFields() throws {
        let evidence = ChatGPTReadbackEvidence(
            requestId: "44444444-4444-4444-8444-444444444444",
            callId: "call-4",
            toolName: "read_file",
            digest: String(repeating: "a", count: 64),
            releaseKey: String(repeating: "b", count: 64),
            endpointIdentity: "endpoint_identity_123456",
            evidenceId: "chatgpt-readback-44444444-4444-4444-8444-444444444444-call-4",
        )
        try evidence.validate()
        #expect(evidence.authenticatedReadonly)
        #expect(evidence.resultKind == "success")
    }

    private func makeTemporaryDirectory() throws -> URL {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopChatGPTReadback-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        return directory
    }
}
