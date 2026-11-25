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
        #expect(card.target == "僅針對指定容器")
        #expect(card.scope == "只新增 migration 0036 所需的綁定欄位")
        #expect(card.plan == "套用本機候選 migration")
        #expect(card.reversibility.contains("自動移除"))
        #expect(card.technicalDetails.operation == "TRUSTED_OPERATOR_RUNTIME_PROVISIONING")
        #expect(card.technicalDetails.scopeDigest == String(repeating: "a", count: 64))
    }

    @Test
    func pendingEventRejectsNonAuthoritativeOrMalformedInput() {
        #expect(throws: MaterialApprovalContractError.self) {
            _ = try PendingMaterialOperationEvent(
                eventId: "event-1",
                organizationId: "11111111-1111-4111-8111-111111111111",
                workspaceId: "22222222-2222-4222-8222-222222222222",
                sessionId: "33333333-3333-4333-8333-333333333333",
                deviceId: "44444444-4444-4444-8444-444444444444",
                repositoryId: "55555555-5555-4555-8555-555555555555",
                goalId: "66666666-6666-4666-8666-666666666666",
                operation: .deploy,
                scopeDigest: String(repeating: "a", count: 63),
                targetDigest: String(repeating: "b", count: 64),
                planDigest: String(repeating: "c", count: 64),
                authorityRevision: 1,
                targetDescription: "正式服務",
                scopeDescription: "部署指定版本",
                planDescription: "使用既有候選",
                createdAt: "2026-11-25T00:00:00.000Z",
                expiresAt: "2026-11-25T00:05:00.000Z",
            )
        }

        #expect(throws: MaterialApprovalContractError.self) {
            _ = try PendingMaterialOperationEvent(
                eventId: "event-1",
                organizationId: "11111111-1111-4111-8111-111111111111",
                workspaceId: "22222222-2222-4222-8222-222222222222",
                sessionId: "33333333-3333-4333-8333-333333333333",
                deviceId: "44444444-4444-4444-8444-444444444444",
                repositoryId: "55555555-5555-4555-8555-555555555555",
                goalId: "66666666-6666-4666-8666-666666666666",
                operation: .deploy,
                scopeDigest: String(repeating: "a", count: 64),
                targetDigest: String(repeating: "b", count: 64),
                planDigest: String(repeating: "c", count: 64),
                authorityRevision: 0,
                targetDescription: "正式服務",
                scopeDescription: "部署指定版本",
                planDescription: "使用既有候選",
                createdAt: "2026-11-25T00:00:00.000Z",
                expiresAt: "2026-11-25T00:05:00.000Z",
            )
        }
    }

    @Test
    func materialReadbackMustMatchTheCloudEventExpiryExactly() throws {
        let pending = try event()
        let readback = MaterialAuthorizationReadback(
            contractVersion: 1,
            approvalRef: pending.eventId,
            goalId: pending.goalId,
            operation: pending.operation,
            scopeDigest: pending.scopeDigest,
            targetDigest: pending.targetDigest,
            planDigest: pending.planDigest,
            authorityRevision: pending.authorityRevision,
            approvedAt: pending.createdAt,
            expiresAt: pending.expiresAt,
            status: .active,
            replayPolicy: .singleUse,
        )
        #expect(readback.matches(pending))
        #expect(readback.isReusable())
        let replayable = MaterialAuthorizationReadback(
            contractVersion: 1,
            approvalRef: pending.eventId,
            goalId: pending.goalId,
            operation: pending.operation,
            scopeDigest: pending.scopeDigest,
            targetDigest: pending.targetDigest,
            planDigest: pending.planDigest,
            authorityRevision: pending.authorityRevision,
            approvedAt: pending.createdAt,
            expiresAt: pending.expiresAt,
            status: .active,
            replayPolicy: .replayableUntilConsumed,
        )
        #expect(!replayable.matches(pending))
        #expect(!replayable.isReusable())
        let drifted = MaterialAuthorizationReadback(
            contractVersion: 1,
            approvalRef: pending.eventId,
            goalId: pending.goalId,
            operation: pending.operation,
            scopeDigest: pending.scopeDigest,
            targetDigest: pending.targetDigest,
            planDigest: pending.planDigest,
            authorityRevision: pending.authorityRevision,
            approvedAt: pending.createdAt,
            expiresAt: "2099-01-01T00:00:00Z",
            status: .active,
            replayPolicy: .singleUse,
        )
        #expect(!drifted.matches(pending))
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
        #expect(store.materialAuthorizationReadback?.approvalRef == pending.eventId)
    }

    @Test
    func cancelUsesCloudAndDoesNotIssueAuthorization() async throws {
        let adapter = StubMaterialApprovalAdapter()
        let store = DesktopStore(
            materialApprovalAdapter: adapter,
            configurationURL: temporaryConfigurationURL(),
        )
        let pending = try event()
        store.receivePendingMaterialOperation(pending)
        await store.cancelPendingMaterialOperation()

        #expect(adapter.approveCalls.isEmpty)
        #expect(adapter.readCalls.isEmpty)
        #expect(adapter.cancelCalls == ["event-1"])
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
    func refreshRestoresAnActiveCloudApprovalWithoutShowingARequestCard() async throws {
        let adapter = StubMaterialApprovalAdapter()
        let pending = try event()
        adapter.pendingEvents = [pending]
        let store = DesktopStore(
            materialApprovalAdapter: adapter,
            configurationURL: temporaryConfigurationURL(),
        )

        await store.refreshPendingMaterialOperations()

        #expect(adapter.listCalls == 1)
        #expect(adapter.readCalls == [pending.eventId])
        #expect(store.pendingMaterialOperation == nil)
        #expect(store.materialAuthorizationEvent == pending)
        #expect(store.materialApprovalState == .approved)
        #expect(store.materialAuthorizationReadback?.approvalRef == pending.eventId)
    }

    @Test
    func refreshClearsAnApprovalThatIsNoLongerActiveInCloud() async throws {
        let adapter = StubMaterialApprovalAdapter()
        let pending = try event()
        adapter.pendingEvents = [pending]
        let store = DesktopStore(
            materialApprovalAdapter: adapter,
            configurationURL: temporaryConfigurationURL(),
        )
        await store.refreshPendingMaterialOperations()
        #expect(store.materialAuthorizationReadback?.status == .active)

        adapter.pendingEvents = []
        await store.refreshPendingMaterialOperations()

        #expect(store.materialAuthorizationEvent == nil)
        #expect(store.materialAuthorizationReadback == nil)
        #expect(store.materialApprovalState == .idle)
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
        let created = Date()
        let expiry = created.addingTimeInterval(300)
        return try PendingMaterialOperationEvent(
            eventId: "event-1",
            organizationId: "11111111-1111-4111-8111-111111111111",
            workspaceId: "22222222-2222-4222-8222-222222222222",
            sessionId: "33333333-3333-4333-8333-333333333333",
            deviceId: "44444444-4444-4444-8444-444444444444",
            repositoryId: "55555555-5555-4555-8555-555555555555",
            goalId: "66666666-6666-4666-8666-666666666666",
            operation: .trustedOperatorRuntimeProvisioning,
            scopeDigest: String(repeating: "a", count: 64),
            targetDigest: String(repeating: "b", count: 64),
            planDigest: String(repeating: "c", count: 64),
            authorityRevision: 3,
            targetDescription: "僅針對指定容器",
            scopeDescription: "只新增 migration 0036 所需的綁定欄位",
            planDescription: "套用本機候選 migration",
            createdAt: OwnerCapabilityProtocolV1DateFormatter.make().string(from: created),
            expiresAt: OwnerCapabilityProtocolV1DateFormatter.make().string(from: expiry),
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
    var cancelCalls: [String] = []
    var listCalls = 0
    var pendingEvents: [PendingMaterialOperationEvent] = []

    func approveMaterialOperation(_ event: PendingMaterialOperationEvent) async throws -> MaterialAuthorizationReadback {
        approveCalls.append(event.eventId)
        return readback(for: event)
    }

    func listPendingMaterialOperations() async throws -> [PendingMaterialOperationEvent] {
        listCalls += 1
        return pendingEvents
    }

    func readMaterialAuthorization(for event: PendingMaterialOperationEvent) async throws -> MaterialAuthorizationReadback? {
        readCalls.append(event.eventId)
        return readback(for: event)
    }

    func cancelMaterialOperation(_ event: PendingMaterialOperationEvent) async throws {
        cancelCalls.append(event.eventId)
    }

    private func readback(for event: PendingMaterialOperationEvent) -> MaterialAuthorizationReadback {
        MaterialAuthorizationReadback(
            contractVersion: 1,
            approvalRef: event.eventId,
            goalId: event.goalId,
            operation: event.operation,
            scopeDigest: event.scopeDigest,
            targetDigest: event.targetDigest,
            planDigest: event.planDigest,
            authorityRevision: event.authorityRevision,
            approvedAt: event.createdAt,
            expiresAt: event.expiresAt,
            status: .active,
            replayPolicy: .singleUse,
        )
    }
}
