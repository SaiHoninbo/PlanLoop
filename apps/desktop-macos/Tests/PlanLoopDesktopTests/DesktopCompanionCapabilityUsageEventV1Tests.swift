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
        summary: String? = nil,
    ) -> [String: Any] {
        let terminalSummary = summary ?? {
            switch (eventType, status) {
            case ("COMPLETED", "SUCCEEDED"):
                return "Codex turn reached a completed terminal state."
            case ("FAILED", "FAILED"):
                return "Codex turn failed and requires reconciliation."
            default:
                return "Codex turn ended without a successful terminal result."
            }
        }()
        return [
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
            "summary": terminalSummary,
            "leaseId": binding.leaseId,
            "fencingToken": binding.fencingToken,
            "payloadDigest": String(repeating: "a", count: 64),
        ]
    }

    @Test
    func projectsOnlyMatchingSuccessfulTerminalCompanionEvent() {
        let events = DesktopCompanionCapabilityUsageEventV1.project(message(), binding: binding)

        #expect(events == [DesktopPlatformCapabilityUsageEventV1(
            requestId: binding.requestId,
            capabilityId: "LOCAL_SOURCE_WRITE",
            operationId: "runtime.source_mutation",
            runtimeId: "codex-companion",
            eventType: .used,
            result: .succeeded,
        )])
    }

    @Test
    func projectsFailedTerminalEventAsFailedUsageWithoutEvidenceSemantics() {
        let events = DesktopCompanionCapabilityUsageEventV1.project(
            message(eventType: "FAILED", status: "PAUSED"),
            binding: binding,
        )

        #expect(events.count == 1)
        #expect(events.first?.eventType == .used)
        #expect(events.first?.result == .failed)
    }

    @Test
    func projectsOneTestBuildUsageEventFromBoundedCompleteSummaries() {
        let events = DesktopCompanionCapabilityUsageEventV1.project(
            message(summary: "Codex turn reached a completed terminal state. | Observed 2 test command completion(s): 2 exit 0, 0 non-zero or failed, 0 without an exit code. | Observed 1 build command completion(s): 1 exit 0, 0 non-zero or failed, 0 without an exit code."),
            binding: binding,
        )

        #expect(events.count == 2)
        #expect(events[1] == DesktopPlatformCapabilityUsageEventV1(
            requestId: binding.requestId,
            capabilityId: "TEST_BUILD",
            operationId: "runtime.test_build",
            runtimeId: "codex-companion",
            eventType: .used,
            result: .succeeded,
        ))
        #expect(events[1].isAllowlistedRuntimeProjection)
    }

    @Test
    func projectsTestBuildFailureWithoutPromotingTerminalTurnSuccess() {
        let events = DesktopCompanionCapabilityUsageEventV1.project(
            message(summary: "Codex turn reached a completed terminal state. | Observed 2 test command completion(s): 1 exit 0, 1 non-zero or failed, 0 without an exit code. | Observed 1 build command completion(s): 1 exit 0, 0 non-zero or failed, 0 without an exit code."),
            binding: binding,
        )

        #expect(events.count == 2)
        #expect(events[0].result == .succeeded)
        #expect(events[1].capabilityId == "TEST_BUILD")
        #expect(events[1].result == .failed)
    }

    @Test
    func suppressesUnknownMalformedTruncatedAndCommandTextSummaries() {
        let invalidSummaries = [
            "Codex turn reached a completed terminal state. | Observed 1 test command completion(s): 2 exit 0, 0 non-zero or failed, 0 without an exit code.",
            "Codex turn reached a completed terminal state. | Observed at least 1 test command completion(s): 1 exit 0, 0 non-zero or failed, 0 without an exit code.",
            "Codex turn reached a completed terminal state. | Observed 1 test command completion(s): 0 exit 0, 0 non-zero or failed, 1 without an exit code.",
            "Codex turn reached a completed terminal state. | npm test --token do-not-forward",
        ]

        for summary in invalidSummaries {
            let events = DesktopCompanionCapabilityUsageEventV1.project(
                message(summary: summary),
                binding: binding,
            )
            #expect(events.count == 1)
            #expect(events.first?.capabilityId == "LOCAL_SOURCE_WRITE")
        }
    }

    @Test
    func rejectsEventsOutsideTheExactDirectiveAndLeaseBinding() {
        var wrongParent = message()
        wrongParent["parentRequestId"] = "00000000-0000-4000-8000-000000000099"
        var wrongLease = message()
        wrongLease["leaseId"] = "00000000-0000-4000-8000-000000000099"
        var wrongFencingToken = message()
        wrongFencingToken["fencingToken"] = 8

        #expect(DesktopCompanionCapabilityUsageEventV1.project(wrongParent, binding: binding).isEmpty)
        #expect(DesktopCompanionCapabilityUsageEventV1.project(wrongLease, binding: binding).isEmpty)
        #expect(DesktopCompanionCapabilityUsageEventV1.project(wrongFencingToken, binding: binding).isEmpty)
    }

    @Test
    func ignoresProgressAndInconsistentTerminalStatus() {
        #expect(DesktopCompanionCapabilityUsageEventV1.project(
            message(eventType: "PROGRESS", status: "RUNNING"),
            binding: binding,
        ).isEmpty)
        #expect(DesktopCompanionCapabilityUsageEventV1.project(
            message(eventType: "FAILED", status: "SUCCEEDED"),
            binding: binding,
        ).isEmpty)
    }
}
