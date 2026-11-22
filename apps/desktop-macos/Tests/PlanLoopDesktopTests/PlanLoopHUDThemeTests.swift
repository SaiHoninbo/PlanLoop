import XCTest
@testable import PlanLoopDesktop

final class PlanLoopHUDThemeTests: XCTestCase {
    func testOriginalThreeThemesRotateInOrderAndRetainDistinctPalette() {
        XCTAssertEqual(PlanLoopHUDTheme.allCases.map(\.title), ["霓虹紫光", "亮色天空", "瑪利歐風"])
        XCTAssertEqual(PlanLoopHUDTheme.neonPurple.next, .lightSky)
        XCTAssertEqual(PlanLoopHUDTheme.lightSky.next, .mario)
        XCTAssertEqual(PlanLoopHUDTheme.mario.next, .neonPurple)
        XCTAssertEqual(Set(PlanLoopHUDTheme.allCases.map(\.appearance)).count, 2)
        XCTAssertEqual(Set(PlanLoopHUDTheme.allCases.map(\.border)).count, 3)
        XCTAssertTrue(PlanLoopHUDTheme.allCases.allSatisfy { $0.actionColors.count == PlanLoopHUDComposerAction.allCases.count })
    }

    func testOriginalSixRotationIntervalsAndSevenScalesAreAvailable() {
        XCTAssertEqual(
            PlanLoopHUDThemeRotationInterval.allCases.map(\.rawValue),
            [1_800, 3_600, 10_800, 21_600, 43_200, 86_400],
        )
        XCTAssertEqual(PlanLoopHUDScale.allCases.map(\.rawValue), [64, 72, 80, 90, 100, 115, 130])
    }
}
