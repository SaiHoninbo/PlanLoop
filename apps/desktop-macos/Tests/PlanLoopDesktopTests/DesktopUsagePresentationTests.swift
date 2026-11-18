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
        let presentation = DesktopUsagePresentation(snapshot: snapshot, now: snapshot.observedAt!)
        #expect(presentation.window == "5 小時")
        #expect(presentation.remaining == "0%")
        #expect(presentation.remainingFraction == 0)
        #expect(presentation.resetCredits == "0 張")
        #expect(!presentation.isCurrent) // The source has no verified active-account binding.
        #expect(presentation.accountHeading == "Codex 帳號")
    }

    @Test
    func aDisplayIdentityAloneIsNotAnActiveAccountBinding() {
        let snapshot = CodexUsageAccountQuotaSnapshot(
            availability: .available,
            observedAt: Date(timeIntervalSince1970: 1_800_000_000),
            accountDisplayIdentity: "user@example.test",
        )
        let presentation = DesktopUsagePresentation(snapshot: snapshot, now: snapshot.observedAt!)
        #expect(presentation.accountHeading == "Codex 來源帳號（未核對）")
        #expect(presentation.health == "帳號未核對")
        #expect(!presentation.isCurrent)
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
        #expect(presentation.remaining == "無法確認")
        #expect(presentation.window == "無法確認")
        #expect(presentation.remainingFraction == nil)
        #expect(!presentation.isCurrent)
    }

    @Test
    func availableSourceCannotMakeAnExpiredOrFutureObservationCurrent() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        for observedAt in [now.addingTimeInterval(-121), now.addingTimeInterval(1)] {
            let snapshot = CodexUsageAccountQuotaSnapshot(
                availability: .available, observedAt: observedAt,
                accountDisplayIdentity: "source@example.test", rollingQuotaPercent: 61, resetCredits: 2,
            )
            let presentation = DesktopUsagePresentation(snapshot: snapshot, now: now)
            #expect(presentation.account == "無法確認")
            #expect(presentation.remaining == "無法確認")
            #expect(presentation.resetCredits == "無法確認")
            #expect(presentation.remainingFraction == nil)
            #expect(presentation.health == "資料時間無法確認")
            #expect(!presentation.isCurrent)
        }
    }

    @Test
    func resetAndCreditExpiryInvalidateOnlyTheAffectedNumbers() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let snapshot = CodexUsageAccountQuotaSnapshot(
            availability: .available, observedAt: now, rollingQuotaPercent: 61,
            resetAt: now, resetCredits: 2, resetCreditExpiry: now,
        )
        let presentation = DesktopUsagePresentation(snapshot: snapshot, now: now)
        #expect(presentation.remaining == "無法確認")
        #expect(presentation.reset == "無法確認")
        #expect(presentation.resetCredits == "無法確認")
        #expect(presentation.remainingFraction == nil)
    }
}
