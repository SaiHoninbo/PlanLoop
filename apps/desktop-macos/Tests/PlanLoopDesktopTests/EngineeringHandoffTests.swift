import Foundation
import Testing
@testable import PlanLoopDesktop

struct EngineeringHandoffTests {
    @Test
    func handoffDoesNotInventChatTurnOrProgressData() {
        let snapshot = EngineeringHandoffSnapshot.from(
            readback: .empty,
            observedAt: nil,
        )

        #expect(snapshot.execution.status == .notProven)
        #expect(snapshot.execution.chats.isEmpty)
        #expect(snapshot.execution.activeChatID == nil)
        #expect(snapshot.provenance.freshness == .notProven)
        #expect(snapshot.provenance.observedAtLabel == "未證明 observed_at")
        #expect(snapshot.observationActor == "Desktop 唯讀投影")
        #expect(snapshot.engineeringActor == "NOT_PROVEN")
        #expect(snapshot.nextActor == "NOT_PROVEN")
    }

    @Test
    func handoffCarriesExistingReadbackIdentityAndObservationTime() {
        let observedAt = Date(timeIntervalSince1970: 1_756_000_000)
        let snapshot = EngineeringHandoffSnapshot.from(
            readback: .empty,
            observedAt: observedAt,
            authoritativeGoal: "goal-123",
            repositoryAlias: "planloop",
        )

        #expect(snapshot.goalIdentity == "goal-123")
        #expect(snapshot.execution.repositoryAlias == "planloop")
        #expect(snapshot.provenance.observedAt == observedAt)
        #expect(snapshot.provenance.freshnessBasis.contains("observed_at"))
        #expect(snapshot.provenance.observedAtLabel.contains(":") == true)
        #expect(snapshot.summary.contains("未證明"))
        #expect(snapshot.engineeringActor == "NOT_PROVEN")
        #expect(snapshot.nextActor == "NOT_PROVEN")
    }

    @Test
    func progressProjectionHasExplicitUnknownState() {
        #expect(EngineeringExecutionProgress.notProven.label == "未證明")
        #expect(EngineeringExecutionProgress.indeterminate.label.contains("執行中"))
        #expect(EngineeringExecutionProgress.determinate(completed: 2, total: 5).label == "2/5")
    }

    @Test
    func providerThreadReadbackIsProjectedWithoutInventingChatTitleOrProgress() {
        let observedAt = Date(timeIntervalSince1970: 1_756_000_000)
        let snapshot = EngineeringHandoffSnapshot.from(
            readback: .empty,
            observedAt: observedAt,
            providerThread: EngineeringProviderThreadReadback(
                providerGoalID: "provider-goal-1",
                providerThreadID: "provider-thread-1",
                lifecycleState: "ACTIVE_ATTESTED",
                reusable: true,
                objective: "Validate handoff",
                observedAt: observedAt,
                expiresAt: observedAt.addingTimeInterval(600),
                terminalDisposition: nil,
                terminalAt: nil,
                status: .fresh,
            ),
        )

        #expect(snapshot.execution.providerThread?.providerThreadID == "provider-thread-1")
        #expect(snapshot.execution.providerThread?.lifecycleState == "ACTIVE_ATTESTED")
        #expect(snapshot.execution.chats.isEmpty)
        #expect(snapshot.execution.status == .fresh)
    }
}
