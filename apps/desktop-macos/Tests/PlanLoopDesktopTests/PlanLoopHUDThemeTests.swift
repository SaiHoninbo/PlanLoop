import XCTest
import SwiftUI
@testable import PlanLoopDesktop

final class PlanLoopHUDThemeTests: XCTestCase {
    func testOriginalThreeThemesRotateInOrderAndRetainDistinctPalette() {
        XCTAssertEqual(PlanLoopHUDTheme.allCases.map(\.title), ["霓虹紫光", "亮色天空", "瑪利歐風"])
        XCTAssertEqual(PlanLoopHUDTheme.neonPurple.next, .lightSky)
        XCTAssertEqual(PlanLoopHUDTheme.lightSky.next, .mario)
        XCTAssertEqual(PlanLoopHUDTheme.mario.next, .neonPurple)
        XCTAssertEqual(Set(PlanLoopHUDTheme.allCases.map(\.appearance)).count, 2)
        XCTAssertEqual(Set(PlanLoopHUDTheme.allCases.map(\.border)).count, 3)
        XCTAssertTrue(PlanLoopHUDTheme.allCases.allSatisfy { $0.palette.actionColors.count == PlanLoopHUDComposerAction.allCases.count })
    }

    func testLightSkyContinueActionUsesTheOriginalGreenSemanticColor() {
        XCTAssertEqual(
            PlanLoopHUDTheme.lightSky.actionColors[2],
            Color(red: 0.10, green: 0.70, blue: 0.48),
        )
    }

    func testMarioTokenHeroUsesHighContrastForeground() {
        XCTAssertEqual(PlanLoopHUDTheme.mario.palette.tokenHeroSurface, Color(red: 0.98, green: 0.18, blue: 0.08).opacity(0.94))
        XCTAssertEqual(PlanLoopHUDTheme.mario.palette.tokenHeroLabel, Color.white.opacity(0.96))
    }

    func testValidationThemePreviewOverridesOnlyRecognizedThemeAndDisablesRotation() {
        let storage = VolatileDesktopPreferences()

        XCTAssertNil(PlanLoopHUDValidationThemePreview.seed(
            environment: [PlanLoopHUDValidationThemePreview.environmentKey: "invalid"],
            storage: storage,
        ))
        XCTAssertNil(storage.object(forKey: "planloop.desktop.hud.theme"))

        XCTAssertEqual(
            PlanLoopHUDValidationThemePreview.seed(
                environment: [PlanLoopHUDValidationThemePreview.environmentKey: "lightSky"],
                storage: storage,
            ),
            .lightSky,
        )
        XCTAssertEqual(storage.object(forKey: "planloop.desktop.hud.theme") as? String, "lightSky")
        XCTAssertEqual(storage.object(forKey: "planloop.desktop.hud.follows-desktop-theme") as? Bool, false)
        XCTAssertEqual(storage.object(forKey: "planloop.desktop.hud.theme-rotation-enabled") as? Bool, false)
    }

    func testOriginalSixRotationIntervalsAndSevenScalesAreAvailable() {
        XCTAssertEqual(
            PlanLoopHUDThemeRotationInterval.allCases.map(\.rawValue),
            [1_800, 3_600, 10_800, 21_600, 43_200, 86_400],
        )
        XCTAssertEqual(PlanLoopHUDScale.allCases.map(\.rawValue), [64, 72, 80, 90, 100, 115, 130])
    }

    func testSimplifyAnimationsDisablesHUDMotionAndHonorsSystemReduceMotion() {
        XCTAssertFalse(PlanLoopHUDMotionPolicy.shouldReduceMotion(systemPreference: false, appPreference: false))
        XCTAssertTrue(PlanLoopHUDMotionPolicy.shouldReduceMotion(systemPreference: false, appPreference: true))
        XCTAssertTrue(PlanLoopHUDMotionPolicy.shouldReduceMotion(systemPreference: true, appPreference: false))
        XCTAssertTrue(PlanLoopHUDMotionPolicy.shouldReduceMotion(systemPreference: true, appPreference: true))
    }
}
