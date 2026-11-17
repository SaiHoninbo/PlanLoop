import CodexUsageStatusCore
import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite
struct DesktopUsagePresentationTests {
    @Test
    func missingQuotaNeverAppearsAsZeroOrHealthy() {
        let presentation = DesktopUsagePresentation(snapshot: .notProven)
        #expect(presentation.remaining == "尚未取得")
        #expect(presentation.resetCredits == "尚未取得")
        #expect(presentation.remainingFraction == nil)
        #expect(!presentation.isCurrent)
        #expect(presentation.accountHeading == "Codex 帳號")
    }

    @Test
    func observedZeroAndActualWindowArePreserved() {
        let snapshot = CodexUsageAccountQuotaSnapshot(
            availability: .available,
            observedAt: Date(timeIntervalSince1970: 1_800_000_000),
            rollingQuotaPercent: 0,
            quotaWindowLabel: "5 小時",
            resetCredits: 0,
        )
        let presentation = DesktopUsagePresentation(snapshot: snapshot)
        #expect(presentation.window == "5 小時")
        #expect(presentation.remaining == "0%")
        #expect(presentation.remainingFraction == 0)
        #expect(presentation.resetCredits == "0 張")
        #expect(presentation.isCurrent)
        #expect(presentation.accountHeading == "Codex 帳號")
    }

    @Test
    func onlyAnObservedIdentityIsDescribedAsTheCurrentAccount() {
        let snapshot = CodexUsageAccountQuotaSnapshot(
            availability: .available,
            observedAt: Date(timeIntervalSince1970: 1_800_000_000),
            accountDisplayIdentity: "user@example.test",
        )
        #expect(DesktopUsagePresentation(snapshot: snapshot).accountHeading == "Codex 帳號（目前使用中）")
    }

    @Test
    func staleQuotaIsClearlyMarkedAndNotUsedForProgress() {
        let snapshot = CodexUsageAccountQuotaSnapshot(
            availability: .unavailable,
            observedAt: Date(timeIntervalSince1970: 1_800_000_000),
            rollingQuotaPercent: 61,
            quotaWindowLabel: "7 天",
        )
        let presentation = DesktopUsagePresentation(snapshot: snapshot)
        #expect(presentation.remaining == "61%（最後資料）")
        #expect(presentation.window == "7 天（最後資料）")
        #expect(presentation.remainingFraction == nil)
        #expect(!presentation.isCurrent)
    }
}
