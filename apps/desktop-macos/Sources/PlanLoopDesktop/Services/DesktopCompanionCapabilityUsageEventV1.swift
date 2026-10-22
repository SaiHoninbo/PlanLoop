import Foundation

struct DesktopCompanionCapabilityUsageEventBindingV1: Equatable, Sendable {
    let requestId: String
    let correlationId: String
    let executionRunId: String
    let leaseId: String
    let fencingToken: Int
    let idempotencyKey: String
    let expiresAt: String
}

enum DesktopCompanionCapabilityUsageEventV1 {
    /// Projects only a terminal event correlated to the exact V2 directive
    /// and WriterLease sent by Desktop. Companion status remains telemetry;
    /// the optional test/build event is unverified usage telemetry and never
    /// creates Goal evidence or PM acceptance.
    static func project(
        _ message: [String: Any],
        binding: DesktopCompanionCapabilityUsageEventBindingV1,
    ) -> [DesktopPlatformCapabilityUsageEventV1] {
        guard UUID(uuidString: binding.requestId) != nil,
              UUID(uuidString: binding.correlationId) != nil,
              UUID(uuidString: binding.executionRunId) != nil,
              UUID(uuidString: binding.leaseId) != nil,
              binding.fencingToken > 0,
              message["contractVersion"] as? Int == 1,
              message["messageType"] as? String == "execution.event",
              message["parentRequestId"] as? String == binding.requestId,
              message["correlationId"] as? String == binding.correlationId,
              message["executionRunId"] as? String == binding.executionRunId,
              message["leaseId"] as? String == binding.leaseId,
              message["fencingToken"] as? Int == binding.fencingToken,
              message["expiresAt"] as? String == binding.expiresAt,
              let sequence = message["sequence"] as? Int,
              sequence > 0,
              message["eventId"] as? String == "companion-event-\(sequence)-\(binding.requestId)",
              message["idempotencyKey"] as? String == "companion-event-key-\(sequence)-\(binding.idempotencyKey)",
              let payloadDigest = message["payloadDigest"] as? String,
              payloadDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              let eventType = message["eventType"] as? String,
              let status = message["status"] as? String else {
            return []
        }

        let result: DesktopCapabilityUsageResultV1
        let expectedTerminalSummary: String
        switch (eventType, status) {
        case ("COMPLETED", "SUCCEEDED"):
            result = .succeeded
            expectedTerminalSummary = "Codex turn reached a completed terminal state."
        case ("FAILED", "FAILED"), ("FAILED", "PAUSED"), ("CANCELLED", "CANCELLED"):
            result = .failed
            expectedTerminalSummary = status == "FAILED"
                ? "Codex turn failed and requires reconciliation."
                : "Codex turn ended without a successful terminal result."
        default:
            return []
        }

        let sourceMutationEvent = DesktopPlatformCapabilityUsageEventV1(
            requestId: binding.requestId,
            capabilityId: "LOCAL_SOURCE_WRITE",
            operationId: "runtime.source_mutation",
            runtimeId: "codex-companion",
            eventType: .used,
            result: result,
        )
        var events = [sourceMutationEvent]
        if let testBuildResult = testBuildResult(
            message["summary"] as? String,
            expectedTerminalSummary: expectedTerminalSummary,
        ) {
            events.append(DesktopPlatformCapabilityUsageEventV1(
                requestId: binding.requestId,
                capabilityId: "TEST_BUILD",
                operationId: "runtime.test_build",
                runtimeId: "codex-companion",
                eventType: .used,
                result: testBuildResult,
            ))
        }
        return events
    }

    private struct CommandSummary {
        let kind: String
        let total: Int
        let succeeded: Int
        let failed: Int
        let unknown: Int
        let truncated: Bool
    }

    private static func testBuildResult(
        _ summary: String?,
        expectedTerminalSummary: String,
    ) -> DesktopCapabilityUsageResultV1? {
        guard let summary,
              summary.utf8.count <= 512 else {
            return nil
        }
        let parts = summary.components(separatedBy: " | ")
        guard (2...3).contains(parts.count),
              parts.first == expectedTerminalSummary else {
            return nil
        }

        var kinds = Set<String>()
        var sawFailure = false
        var allOutcomesCompleteAndSuccessful = true
        for part in parts.dropFirst() {
            guard let counts = parseCommandSummary(part),
                  kinds.insert(counts.kind).inserted else {
                return nil
            }
            sawFailure = sawFailure || counts.failed > 0
            if counts.truncated || counts.unknown > 0 || counts.succeeded != counts.total {
                allOutcomesCompleteAndSuccessful = false
            }
        }

        if sawFailure { return .failed }
        return allOutcomesCompleteAndSuccessful ? .succeeded : nil
    }

    private static func parseCommandSummary(_ value: String) -> CommandSummary? {
        let pattern = #"\AObserved (at least )?([1-9][0-9]?) (test|build) command completion\(s\): (0|[1-9][0-9]?) exit 0, (0|[1-9][0-9]?) non-zero or failed, (0|[1-9][0-9]?) without an exit code\.\z"#
        guard value.utf8.count <= 180,
              let expression = try? NSRegularExpression(pattern: pattern),
              let match = expression.firstMatch(in: value, range: NSRange(value.startIndex..., in: value)),
              match.range == NSRange(value.startIndex..., in: value) else {
            return nil
        }
        func integer(_ capture: Int) -> Int? {
            guard let range = Range(match.range(at: capture), in: value) else { return nil }
            return Int(value[range])
        }
        guard let total = integer(2),
              let kindRange = Range(match.range(at: 3), in: value),
              let succeeded = integer(4),
              let failed = integer(5),
              let unknown = integer(6) else {
            return nil
        }
        let truncated = match.range(at: 1).location != NSNotFound
        guard (1...64).contains(total),
              succeeded <= 64,
              failed <= 64,
              unknown <= 64,
              succeeded + failed + unknown == total,
              !truncated || total == 64 else {
            return nil
        }
        return CommandSummary(
            kind: String(value[kindRange]),
            total: total,
            succeeded: succeeded,
            failed: failed,
            unknown: unknown,
            truncated: truncated,
        )
    }
}
