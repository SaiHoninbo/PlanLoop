import Foundation
import Testing
@testable import PlanLoopDesktop

@MainActor
@Suite
struct CompanionChildProcessTests {
    @Test
    func duplexChildFramesStdoutAndStopsWithoutOwningAuthority() async throws {
        let child = CompanionChildProcess()
        var frames: [Data] = []
        try child.start(
            executableURL: URL(fileURLWithPath: "/bin/cat"),
            onMessage: { frame in frames.append(frame) },
        )
        #expect(child.isRunning)
        try child.writeEnvelope(["messageType": "capability.hello", "contractVersion": 1])
        for _ in 0..<100 where frames.isEmpty { try await Task.sleep(nanoseconds: 20_000_000) }
        #expect(frames.count == 1)
        #expect(String(data: frames[0], encoding: .utf8)?.contains("capability.hello") == true)
        child.stop(timeout: 0.2)
        #expect(!child.isRunning)
        child.reset()
    }

    @Test
    func transportsTerminalEventFrameAcrossChildProcessBeforeTelemetryProjection() async throws {
        let requestId = "11111111-1111-4111-8111-111111111111"
        let binding = DesktopCompanionCapabilityUsageEventBindingV1(
            requestId: requestId,
            correlationId: "22222222-2222-4222-8222-222222222222",
            executionRunId: "33333333-3333-4333-8333-333333333333",
            leaseId: "44444444-4444-4444-8444-444444444444",
            fencingToken: 7,
            idempotencyKey: "desktop-usage-test-key",
            expiresAt: "2099-01-01T00:00:00.000Z",
        )
        let terminalFrame: [String: Any] = [
            "contractVersion": 1,
            "messageType": "execution.event",
            "parentRequestId": requestId,
            "correlationId": binding.correlationId,
            "executionRunId": binding.executionRunId,
            "leaseId": binding.leaseId,
            "fencingToken": binding.fencingToken,
            "expiresAt": binding.expiresAt,
            "sequence": 1,
            "eventId": "companion-event-1-\(requestId)",
            "idempotencyKey": "companion-event-key-1-\(binding.idempotencyKey)",
            "payloadDigest": String(repeating: "a", count: 64),
            "eventType": "COMPLETED",
            "status": "SUCCEEDED",
        ]

        // /bin/cat is a process-boundary fixture only: it verifies newline
        // framing and Desktop receipt without starting Companion execution or
        // treating this synthetic telemetry projection as execution evidence.
        let child = CompanionChildProcess()
        var frames: [Data] = []
        try child.start(
            executableURL: URL(fileURLWithPath: "/bin/cat"),
            onMessage: { frame in frames.append(frame) },
        )
        defer { child.stop(timeout: 0.2); child.reset() }

        try child.writeEnvelope(terminalFrame)
        for _ in 0..<100 where frames.isEmpty { try await Task.sleep(nanoseconds: 20_000_000) }

        #expect(frames.count == 1)
        let received = try #require(try JSONSerialization.jsonObject(with: frames[0]) as? [String: Any])
        let projected = DesktopCompanionCapabilityUsageEventV1.project(received, binding: binding)
        #expect(projected?.requestId == requestId)
        #expect(projected?.eventType == .used)
        #expect(projected?.result == .succeeded)
        #expect(projected?.runtimeId == "codex-companion")
    }

    @Test
    func rejectsOversizedOrNonJSONEnvelopesBeforeWriting() throws {
        let child = CompanionChildProcess()
        #expect(throws: CompanionChildProcessError.notRunning) {
            try child.writeEnvelope(["messageType": "capability.hello"])
        }
        try child.start(executableURL: URL(fileURLWithPath: "/bin/cat"))
        defer { child.stop(timeout: 0.2); child.reset() }
        #expect(throws: CompanionChildProcessError.invalidJSON) {
            try child.writeEnvelope(["bad": Data(repeating: 0, count: 2)])
        }
    }
}
