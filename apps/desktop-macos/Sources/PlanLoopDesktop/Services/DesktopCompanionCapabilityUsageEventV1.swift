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
    /// Projects a terminal event only when it matches the exact V2 directive
    /// and WriterLease issued by Desktop. This is telemetry, not Goal evidence.
    static func project(
        _ message: [String: Any],
        binding: DesktopCompanionCapabilityUsageEventBindingV1,
    ) -> DesktopPlatformCapabilityUsageEventV1? {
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
            return nil
        }

        let result: DesktopCapabilityUsageResultV1
        switch (eventType, status) {
        case ("COMPLETED", "SUCCEEDED"):
            result = .succeeded
        case ("FAILED", "FAILED"), ("FAILED", "PAUSED"), ("CANCELLED", "CANCELLED"):
            result = .failed
        default:
            return nil
        }

        return DesktopPlatformCapabilityUsageEventV1(
            requestId: binding.requestId,
            capabilityId: "LOCAL_SOURCE_WRITE",
            operationId: "runtime.source_mutation",
            runtimeId: "codex-companion",
            eventType: .used,
            result: result,
        )
    }
}
