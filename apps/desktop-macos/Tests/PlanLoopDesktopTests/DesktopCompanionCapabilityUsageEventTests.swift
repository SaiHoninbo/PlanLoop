import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite
struct DesktopCompanionCapabilityUsageEventTests {
    private let context = DesktopCompanionUsageEventContext(
        requestId: "00000000-0000-4000-8000-000000000009",
        correlationId: "00000000-0000-4000-8000-000000000010",
        executionRunId: "run-1",
        sessionId: "00000000-0000-4000-8000-000000000011",
        expiresAt: Date(timeIntervalSinceNow: 60),
    )

    @Test
    func projectsOnlyMatchingTerminalResults() throws {
        let success = try #require(DesktopCompanionUsageEventProjection.project(
            event(status: "SUCCEEDED", eventType: "COMPLETED"),
            matching: context,
        ).terminalEvent)
        #expect(success == DesktopCompanionTerminalUsageEvent(
            requestId: context.requestId,
            sessionId: context.sessionId,
            result: .succeeded,
        ))

        let failure = try #require(DesktopCompanionUsageEventProjection.project(
            event(status: "PAUSED", eventType: "FAILED"),
            matching: context,
        ).terminalEvent)
        #expect(failure.result == .failed)
    }

    @Test
    func rejectsUnmatchedRequestsAndKeepsProgressNonterminal() {
        var unrelated = event(status: "SUCCEEDED", eventType: "COMPLETED")
        unrelated["parentRequestId"] = "00000000-0000-4000-8000-000000000099"
        #expect(DesktopCompanionUsageEventProjection.project(unrelated, matching: context) == .unrelated)

        #expect(DesktopCompanionUsageEventProjection.project(
            event(status: "RUNNING", eventType: "STARTED"),
            matching: context,
        ) == .nonterminal)
    }

    @Test
    func consumesCancellationWithoutCreatingUsageResult() {
        #expect(DesktopCompanionUsageEventProjection.project(
            event(status: "CANCELLED", eventType: "CANCELLED"),
            matching: context,
        ) == .terminal(nil))
    }

    private func event(status: String, eventType: String) -> [String: Any] {
        [
            "contractVersion": 1,
            "messageType": "execution.event",
            "parentRequestId": context.requestId,
            "correlationId": context.correlationId,
            "executionRunId": context.executionRunId,
            "status": status,
            "eventType": eventType,
        ]
    }
}

private extension DesktopCompanionUsageEventProjection {
    var terminalEvent: DesktopCompanionTerminalUsageEvent? {
        guard case .terminal(let event) = self else { return nil }
        return event
    }
}
