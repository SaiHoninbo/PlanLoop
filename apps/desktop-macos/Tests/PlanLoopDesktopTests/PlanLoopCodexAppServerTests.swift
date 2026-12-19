import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite
@MainActor
struct PlanLoopCodexUsageProjectionTests {
    @Test
    func providerProjectsNativeReadbackAndKeepsDismissedChatsHidden() async throws {
        let observedAt = Date(timeIntervalSince1970: 1_800_000_000)
        let quota = PlanLoopCodexQuotaSnapshot(
            availability: .available,
            observedAt: observedAt,
            accountDisplayIdentity: nil,
            plan: "Plus",
            rollingQuotaPercent: 75,
            quotaWindowLabel: "7 天",
            resetCredits: 0,
        )
        let sessions = [
            PlanLoopCodexSessionProjection(
                id: "thread-one", displayName: "Task one", workspaceName: nil,
                state: "執行中", model: nil, startedAt: observedAt.addingTimeInterval(-30),
                lastObservedAt: observedAt, currentTurnTokens: nil, tokenRate: nil, eta: nil,
            ),
            PlanLoopCodexSessionProjection(
                id: "thread-two", displayName: "Task two", workspaceName: nil,
                state: "執行中", model: nil, startedAt: observedAt.addingTimeInterval(-60),
                lastObservedAt: observedAt, currentTurnTokens: nil, tokenRate: nil, eta: nil,
            ),
        ]
        let source = FakePlanLoopCodexUsageDataSource(
            quota: quota,
            snapshot: PlanLoopCodexUsageSnapshot(
                availability: .available,
                trackedSessions: sessions,
                lastObservedAt: observedAt,
                tokenRateRetentionSeconds: 180,
                localTokenMetrics: [.init(label: "今日累積 token", value: "0")],
                localTokenMetricsLastObservedAt: observedAt,
                accountQuotaSnapshot: quota,
            ),
        )
        let provider = PlanLoopCodexUsageProjectionProvider(
            source: source,
            refreshInterval: 60,
            startsAutomatically: false,
        )
        provider.start()
        try await Task.sleep(nanoseconds: 30_000_000)
        #expect(provider.snapshot.trackedSessions.count == 2)
        #expect(provider.snapshot.accountQuotaSnapshot.rollingQuotaPercent == 75)
        provider.dismissTrackedSession(id: "thread-one")
        #expect(provider.snapshot.trackedSessions.map(\.id) == ["thread-two"])
        provider.stop()
        #expect(source.startCount == 1)
        #expect(source.stopCount == 1)
    }

    @Test
    func observationRootUsesExistingCodexHomeWithoutCopyingCredentials() throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("planloop-native-codex-home-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let customHome = directory.appendingPathComponent("codex", isDirectory: true)
        try FileManager.default.createDirectory(at: customHome, withIntermediateDirectories: true)
        #expect(PlanLoopCodexUsageProjectionProvider.resolvedObservationRoot(environment: ["CODEX_HOME": customHome.path])
            == customHome.standardizedFileURL.resolvingSymlinksInPath())
    }
}

@MainActor
private final class FakePlanLoopCodexUsageDataSource: PlanLoopCodexUsageDataSource {
    private(set) var startCount = 0
    private(set) var stopCount = 0
    let accountQuotaSnapshot: PlanLoopCodexQuotaSnapshot
    let usageProjectionSnapshot: PlanLoopCodexUsageSnapshot

    init(quota: PlanLoopCodexQuotaSnapshot, snapshot: PlanLoopCodexUsageSnapshot) {
        accountQuotaSnapshot = quota
        usageProjectionSnapshot = snapshot
    }

    func start() { startCount += 1 }
    func stop() { stopCount += 1 }
}
