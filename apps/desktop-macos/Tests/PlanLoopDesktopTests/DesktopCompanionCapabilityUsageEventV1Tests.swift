import Foundation
import Testing
@testable import PlanLoopDesktop

struct DesktopCompanionCapabilityUsageEventV1Tests {
    private let binding = DesktopCompanionCapabilityUsageEventBindingV1(
        requestId: "00000000-0000-4000-8000-000000000001",
        correlationId: "00000000-0000-4000-8000-000000000002",
        executionRunId: "00000000-0000-4000-8000-000000000003",
        leaseId: "00000000-0000-4000-8000-000000000004",
        fencingToken: 7,
        idempotencyKey: "directive-00000000-0000-4000-8000-000000000002",
        expiresAt: "2026-10-21T12:01:00.000Z",
    )

    private func message(
        eventType: String = "COMPLETED",
        status: String = "SUCCEEDED",
    ) -> [String: Any] {
        [
            "contractVersion": 1,
            "messageType": "execution.event",
            "eventId": "companion-event-1-\(binding.requestId)",
            "parentRequestId": binding.requestId,
            "correlationId": binding.correlationId,
            "idempotencyKey": "companion-event-key-1-\(binding.idempotencyKey)",
            "expiresAt": binding.expiresAt,
            "executionRunId": binding.executionRunId,
            "sequence": 1,
            "eventType": eventType,
            "status": status,
            "leaseId": binding.leaseId,
            "fencingToken": binding.fencingToken,
            "payloadDigest": String(repeating: "a", count: 64),
        ]
    }

    @Test
    func projectsOnlyMatchingSuccessfulTerminalCompanionEvent() {
        let event = DesktopCompanionCapabilityUsageEventV1.project(message(), binding: binding)

        #expect(event == DesktopPlatformCapabilityUsageEventV1(
            requestId: binding.requestId,
            capabilityId: "LOCAL_SOURCE_WRITE",
            operationId: "runtime.source_mutation",
            runtimeId: "codex-companion",
            eventType: .used,
            result: .succeeded,
        ))
    }

    @Test
    func projectsFailedTerminalEventAsFailedUsageWithoutEvidenceSemantics() {
        let event = DesktopCompanionCapabilityUsageEventV1.project(
            message(eventType: "FAILED", status: "PAUSED"),
            binding: binding,
        )

        #expect(event?.eventType == .used)
        #expect(event?.result == .failed)
    }

    @Test
    func rejectsEventsOutsideTheExactDirectiveAndLeaseBinding() {
        var wrongParent = message()
        wrongParent["parentRequestId"] = "00000000-0000-4000-8000-000000000099"
        var wrongLease = message()
        wrongLease["leaseId"] = "00000000-0000-4000-8000-000000000099"
        var wrongFencingToken = message()
        wrongFencingToken["fencingToken"] = 8

        #expect(DesktopCompanionCapabilityUsageEventV1.project(wrongParent, binding: binding) == nil)
        #expect(DesktopCompanionCapabilityUsageEventV1.project(wrongLease, binding: binding) == nil)
        #expect(DesktopCompanionCapabilityUsageEventV1.project(wrongFencingToken, binding: binding) == nil)
    }

    @Test
    func ignoresProgressAndInconsistentTerminalStatus() {
        #expect(DesktopCompanionCapabilityUsageEventV1.project(
            message(eventType: "PROGRESS", status: "RUNNING"),
            binding: binding,
        ) == nil)
        #expect(DesktopCompanionCapabilityUsageEventV1.project(
            message(eventType: "FAILED", status: "SUCCEEDED"),
            binding: binding,
        ) == nil)
    }
}
