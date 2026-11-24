import XCTest
import CodexUsageStatusCore
@testable import PlanLoopDesktop

final class PlanLoopHUDTokenOdometerTests: XCTestCase {
    func testStaticValueUsesOriginalTenDigitBudgetWithoutTruncatingLedger() {
        XCTAssertEqual(PlanLoopHUDTokenOdometerPolicy.maximumNumericValue, 9_999_999_999)
        XCTAssertEqual(
            PlanLoopHUDTokenOdometerPolicy.displayText(for: 10_000_000_000),
            "9,999,999,999+",
        )
        XCTAssertEqual(PlanLoopHUDTokenOdometerPolicy.displayText(for: nil), "—")
    }

    func testOdometerSlotsAlignFromRightWhenNumberOfDigitsChanges() {
        let slots = PlanLoopHUDTokenOdometerPolicy.slots(previous: 999, current: 1_000)
        XCTAssertEqual(slots.map(\.currentCharacter), Array("1,000"))
        XCTAssertEqual(slots.count, 5)
        XCTAssertFalse(slots[0].isChangedDigit)
        XCTAssertFalse(slots[1].isChangedDigit)
        XCTAssertEqual(slots.filter(\.isChangedDigit).map(\.offset), [2, 3, 4])
    }

    func testReelMakesOneForwardRevolutionAndStaggerIsBounded() {
        let plan = PlanLoopHUDTokenReelPlan.make(
            previousCharacter: "9",
            currentCharacter: "0",
            startDelay: 0.1,
        )
        XCTAssertEqual(plan?.forwardSequence, [9, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0])
        XCTAssertEqual(plan?.finalLandingIndex, 11)
        XCTAssertEqual(plan?.startDelay, PlanLoopHUDTokenReelPlan.maximumStaggerDelay)
        XCTAssertNil(PlanLoopHUDTokenReelPlan.make(previousCharacter: "4", currentCharacter: "4"))
        XCTAssertNil(PlanLoopHUDTokenReelPlan.make(previousCharacter: ",", currentCharacter: "5"))
    }

    func testFeedbackOnlyAnimatesARealSameDayAvailableIncrease() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        let start = Date(timeIntervalSince1970: 1_800_000_000)
        let previous = PlanLoopHUDDailyTokenObservation(
            sourceIsAvailable: true,
            observedAt: start,
            value: 123_456,
        )
        let current = PlanLoopHUDDailyTokenObservation(
            sourceIsAvailable: true,
            observedAt: start.addingTimeInterval(3),
            value: 124_456,
        )

        let feedback = PlanLoopHUDTokenOdometerPolicy.feedback(
            from: previous,
            to: current,
            generation: 7,
            calendar: calendar,
        )
        XCTAssertEqual(feedback, .init(generation: 7, previousTokens: 123_456, tokens: 124_456))

        let sameSnapshotTime = PlanLoopHUDDailyTokenObservation(
            sourceIsAvailable: true,
            observedAt: start,
            value: 124_456,
        )
        XCTAssertNil(PlanLoopHUDTokenOdometerPolicy.feedback(
            from: previous, to: sameSnapshotTime, generation: 8, calendar: calendar,
        ))
        let restoredSource = PlanLoopHUDDailyTokenObservation(
            sourceIsAvailable: false,
            observedAt: start.addingTimeInterval(4),
            value: 124_456,
        )
        XCTAssertNil(PlanLoopHUDTokenOdometerPolicy.feedback(
            from: previous, to: restoredSource, generation: 9, calendar: calendar,
        ))
    }

    func testDailyResetAndSnapshotRecoveryDoNotAnimate() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        let dayOne = Date(timeIntervalSince1970: 1_800_000_000)
        let previous = PlanLoopHUDDailyTokenObservation(
            sourceIsAvailable: true, observedAt: dayOne, value: 99_000,
        )
        let nextDay = PlanLoopHUDDailyTokenObservation(
            sourceIsAvailable: true,
            observedAt: dayOne.addingTimeInterval(86_400),
            value: 0,
        )
        XCTAssertNil(PlanLoopHUDTokenOdometerPolicy.feedback(
            from: previous, to: nextDay, generation: 1, calendar: calendar,
        ))
        let decrease = PlanLoopHUDDailyTokenObservation(
            sourceIsAvailable: true,
            observedAt: dayOne.addingTimeInterval(2),
            value: 500,
        )
        XCTAssertNil(PlanLoopHUDTokenOdometerPolicy.feedback(
            from: previous, to: decrease, generation: 2, calendar: calendar,
        ))
        XCTAssertNil(PlanLoopHUDTokenOdometerPolicy.feedback(
            from: previous, to: previous, generation: 3, calendar: calendar,
        ))
    }
}
