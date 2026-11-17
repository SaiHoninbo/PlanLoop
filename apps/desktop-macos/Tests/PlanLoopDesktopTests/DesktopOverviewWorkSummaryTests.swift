import CodexUsageStatusCore
import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite
struct DesktopOverviewWorkSummaryTests {
    private func snapshot(_ availability: CodexUsageProjectionAvailability, _ sessions: [CodexUsageSessionProjection] = []) -> CodexUsageProjectionSnapshot {
        CodexUsageProjectionSnapshot(
            availability: availability, trackedSessions: sessions,
            lastObservedAt: nil, tokenRateRetentionSeconds: 180,
        )
    }

    private func session(_ state: String, completed: Bool = false) -> CodexUsageSessionProjection {
        CodexUsageSessionProjection(
            displayName: nil, workspaceName: nil, state: state, model: nil,
            startedAt: Date(timeIntervalSince1970: 1),
            completedAt: completed ? Date(timeIntervalSince1970: 2) : nil,
            lastObservedAt: Date(timeIntervalSince1970: 2), currentTurnTokens: nil,
            tokenRate: nil, eta: nil,
        )
    }

    @Test
    func sourceAvailabilityAndRealSessionStatesDetermineTheSummary() {
        #expect(DesktopOverviewWorkSummary.text(for: snapshot(.checking)) == "正在讀取 Codex 工作階段")
        #expect(DesktopOverviewWorkSummary.text(for: snapshot(.unavailable)) == "工作階段來源尚未確認")
        #expect(DesktopOverviewWorkSummary.text(for: snapshot(.available)) == "目前沒有進行中的工作")
        #expect(DesktopOverviewWorkSummary.text(for: snapshot(.available, [session("執行中"), session("已完成", completed: true)])) == "1 個工作階段進行中")
        #expect(DesktopOverviewWorkSummary.text(for: snapshot(.available, [session("未知")])) == "部分工作階段的狀態尚未確認")
    }
}
