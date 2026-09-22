import Foundation
import Testing
@testable import PlanLoopDesktop

@MainActor
@Suite
struct MaterialApprovalUXTests {
    @Test
    func cardProjectsHumanLanguageAndKeepsTechnicalDetailsSeparate() throws {
        let event = try event()
        let card = event.card

        #expect(card.title == "建立一次性安全執行環境")
        #expect(card.purpose.contains("ephemeral trusted operator runtime"))
        #expect(card.impact.contains("不會重啟正式服務"))
        #expect(card.target.contains("exact target"))
        #expect(card.scope.contains("exact scope"))
        #expect(card.reversibility.contains("自動移除"))
        #expect(card.technicalDetails.operation == "TRUSTED_OPERATOR_RUNTIME_PROVISIONING")
        #expect(card.technicalDetails.scopeDigest == String(repeating: "a", count: 64))
    }

    @Test
    func pendingEventRejectsNonAuthoritativeOrMalformedInput() {
        #expect(throws: MaterialApprovalContractError.self) {
            _ = try PendingMaterialOperationEvent(
                eventId: "event-1",
                goalId: "goal-1",
                operation: .deploy,
                scopeDigest: String(repeating: "a", count: 63),
                authorityRevision: 1,
            )
        }

        #expect(throws: MaterialApprovalContractError.self) {
            _ = try PendingMaterialOperationEvent(
                eventId: "event-1",
                goalId: "goal-1",
                operation: .deploy,
                scopeDigest: String(repeating: "a", count: 64),
                authorityRevision: 0,
            )
        }
    }

    @Test
    func approvalButtonUsesAuthoritativeAdapterAndRequiresExactReadback() async throws {
        let adapter = StubMaterialApprovalAdapter()
        let store = DesktopStore(
            materialApprovalAdapter: adapter,
            configurationURL: temporaryConfigurationURL(),
        )
        let pending = try event()

        store.receivePendingMaterialOperation(pending)
        #expect(store.materialApprovalState == .pending)
        #expect(store.pendingMaterialOperation == pending)

        await store.approvePendingMaterialOperation()

        #expect(adapter.approveCalls == [pending.eventId])
        #expect(adapter.readCalls == [pending.eventId])
        #expect(store.pendingMaterialOperation == nil)
        #expect(store.materialApprovalState == .approved)
        #expect(store.materialAuthorizationReadback?.approvalRef == "approval-1")
    }

    @Test
    func cancelDoesNotCallAdapterOrMutateAuthorization() throws {
        let adapter = StubMaterialApprovalAdapter()
        let store = DesktopStore(
            materialApprovalAdapter: adapter,
            configurationURL: temporaryConfigurationURL(),
        )
        let pending = try event()
        store.receivePendingMaterialOperation(pending)
        store.cancelPendingMaterialOperation()

        #expect(adapter.approveCalls.isEmpty)
        #expect(adapter.readCalls.isEmpty)
        #expect(store.pendingMaterialOperation == nil)
        #expect(store.materialAuthorizationReadback == nil)
        #expect(store.materialApprovalState == .idle)
    }

    @Test
    func restartOrHandoffReusesExactActiveGrantWithoutShowingCard() async throws {
        let adapter = StubMaterialApprovalAdapter()
        let store = DesktopStore(
            materialApprovalAdapter: adapter,
            configurationURL: temporaryConfigurationURL(),
        )
        let pending = try event()

        await store.restoreMaterialApproval(for: pending)

        #expect(adapter.approveCalls.isEmpty)
        #expect(adapter.readCalls == [pending.eventId])
        #expect(store.pendingMaterialOperation == nil)
        #expect(store.materialApprovalState == .approved)
    }

    @Test
    func unavailableAuthoritativePathFailsClosedAndLeavesCardPending() async throws {
        let store = DesktopStore(
            materialApprovalAdapter: UnavailableMaterialApprovalAuthoritativeAdapter(),
            configurationURL: temporaryConfigurationURL(),
        )
        let pending = try event()
        store.receivePendingMaterialOperation(pending)

        await store.approvePendingMaterialOperation()

        #expect(store.pendingMaterialOperation == pending)
        #expect(store.materialApprovalState == .failed("目前沒有可用的 authoritative approval path"))
        #expect(store.materialAuthorizationReadback == nil)
    }

    private func event() throws -> PendingMaterialOperationEvent {
        try PendingMaterialOperationEvent(
            eventId: "event-1",
            goalId: "goal-1",
            operation: .trustedOperatorRuntimeProvisioning,
            scopeDigest: String(repeating: "a", count: 64),
            targetDigest: String(repeating: "b", count: 64),
            planDigest: String(repeating: "c", count: 64),
            authorityRevision: 3,
            expiresAt: "2099-01-01T00:00:00Z",
        )
    }

    private func temporaryConfigurationURL() -> URL {
        FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopMaterialApproval-(UUID().uuidString).json")
    }
}

@MainActor
private final class StubMaterialApprovalAdapter: MaterialApprovalAuthoritativeAdapter {
    var approveCalls: [String] = []
    var readCalls: [String] = []

    private let readback = MaterialAuthorizationReadback(
        approvalRef: "approval-1",
        goalId: "goal-1",
        operation: .trustedOperatorRuntimeProvisioning,
        scopeDigest: String(repeating: "a", count: 64),
        targetDigest: String(repeating: "b", count: 64),
        planDigest: String(repeating: "c", count: 64),
        authorityRevision: 3,
        approvedAt: "2026-09-19T00:00:00Z",
        expiresAt: "2099-01-01T00:00:00Z",
        status: .active,
    )

    func approveMaterialOperation(_ event: PendingMaterialOperationEvent) async throws -> MaterialAuthorizationReadback {
        approveCalls.append(event.eventId)
        return readback
    }

    func readMaterialAuthorization(for event: PendingMaterialOperationEvent) async throws -> MaterialAuthorizationReadback? {
        readCalls.append(event.eventId)
        return readback
    }
}
