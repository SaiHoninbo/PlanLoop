/*
MIT License

Copyright (c) 2026 SaiHoninbo

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
import AppKit
import SwiftUI

struct PlanLoopHUDPalette {
    let appearance: NSAppearance.Name
    let panelSurface: Color
    let panelTint: Color
    let panelBorder: Color
    let surface: Color
    let elevatedSurface: Color
    let controlSurface: Color
    let tokenHeroSurface: Color
    let tokenHeroBorder: Color
    let fiveHourSurface: Color
    let sevenDaySurface: Color
    let accountInfoSurface: Color
    let neutralActionSurface: Color
    let primaryText: Color
    let secondaryText: Color
    let tertiaryText: Color
    let border: Color
    let divider: Color
    let disabled: Color
    let shadow: Color
    let fiveHour: Color
    let sevenDay: Color
    let credits: Color
    let token: Color
    let tokenHeroLabel: Color
    let tokenHeroSecondaryText: Color
    let tokenHeroSecondaryValue: Color
    let warning: Color
    let error: Color
    let actionColors: [Color]
    let filledActionForeground: Color
    let commitPushForeground: Color
    let disabledActionOpacity: Double
    let filledActionOpacity: Double
    let actionHoverOpacity: Double
    let actionPressedOpacity: Double

    static let neonPurple = Self(
        appearance: .darkAqua,
        panelSurface: Color(red: 0.067, green: 0.075, blue: 0.090).opacity(0.82),
        panelTint: Color(red: 0.067, green: 0.075, blue: 0.090).opacity(0.16),
        panelBorder: Color(red: 0.68, green: 0.38, blue: 1.0).opacity(0.62),
        surface: Color.white.opacity(0.075),
        elevatedSurface: Color(red: 0.098, green: 0.114, blue: 0.133).opacity(0.92),
        controlSurface: Color(red: 0.137, green: 0.157, blue: 0.188).opacity(0.92),
        tokenHeroSurface: Color(red: 0.098, green: 0.114, blue: 0.133).opacity(0.96),
        tokenHeroBorder: Color(red: 0.68, green: 0.38, blue: 1.0).opacity(0.72),
        fiveHourSurface: Color(red: 0.20, green: 0.11, blue: 0.10).opacity(0.82),
        sevenDaySurface: Color(red: 0.08, green: 0.13, blue: 0.25).opacity(0.82),
        accountInfoSurface: Color(red: 0.13, green: 0.11, blue: 0.20).opacity(0.86),
        neutralActionSurface: Color(red: 0.137, green: 0.157, blue: 0.188).opacity(0.94),
        primaryText: Color.white.opacity(0.96),
        secondaryText: Color.white.opacity(0.72),
        tertiaryText: Color.white.opacity(0.48),
        border: Color(red: 0.68, green: 0.38, blue: 1.0).opacity(0.52),
        divider: Color.white.opacity(0.16),
        disabled: Color.white.opacity(0.32),
        shadow: Color.black.opacity(0.48),
        fiveHour: Color(red: 1.0, green: 0.43, blue: 0.20),
        sevenDay: Color(red: 0.24, green: 0.53, blue: 1.0),
        credits: Color(red: 0.64, green: 0.43, blue: 1.0),
        token: Color(red: 0.72, green: 0.43, blue: 1.0),
        tokenHeroLabel: Color(red: 0.72, green: 0.43, blue: 1.0),
        tokenHeroSecondaryText: Color.white.opacity(0.82),
        tokenHeroSecondaryValue: Color.white.opacity(0.96),
        warning: Color(red: 1.0, green: 0.43, blue: 0.20),
        error: Color(red: 1.0, green: 0.27, blue: 0.36),
        actionColors: [
            Color(red: 0.137, green: 0.157, blue: 0.188),
            Color(red: 0.17, green: 0.31, blue: 0.92),
            Color(red: 0.40, green: 0.17, blue: 0.82),
            Color(red: 0.82, green: 0.25, blue: 0.10),
            Color(red: 0.48, green: 0.18, blue: 0.94),
            Color(red: 0.28, green: 0.16, blue: 0.72)
        ],
        filledActionForeground: .white,
        commitPushForeground: .white,
        disabledActionOpacity: 0.48,
        filledActionOpacity: 0.36,
        actionHoverOpacity: 0.52,
        actionPressedOpacity: 0.64
    )

    static let lightSky = Self(
        appearance: .aqua,
        panelSurface: Color.white.opacity(0.84),
        panelTint: Color(red: 0.82, green: 0.93, blue: 1.0).opacity(0.10),
        panelBorder: Color(red: 0.35, green: 0.65, blue: 0.95).opacity(0.58),
        surface: Color.white.opacity(0.54),
        elevatedSurface: Color.white.opacity(0.76),
        controlSurface: Color(red: 0.84, green: 0.93, blue: 1.0).opacity(0.80),
        tokenHeroSurface: Color.white.opacity(0.82),
        tokenHeroBorder: Color(red: 0.10, green: 0.48, blue: 0.90).opacity(0.55),
        fiveHourSurface: Color(red: 1.0, green: 0.93, blue: 0.86).opacity(0.88),
        sevenDaySurface: Color(red: 0.86, green: 0.94, blue: 1.0).opacity(0.90),
        accountInfoSurface: Color.white.opacity(0.88),
        neutralActionSurface: Color.white.opacity(0.88),
        primaryText: Color(red: 0.04, green: 0.10, blue: 0.23),
        secondaryText: Color(red: 0.12, green: 0.25, blue: 0.43).opacity(0.86),
        tertiaryText: Color(red: 0.19, green: 0.32, blue: 0.48).opacity(0.68),
        border: Color(red: 0.35, green: 0.65, blue: 0.95).opacity(0.48),
        divider: Color(red: 0.30, green: 0.50, blue: 0.70).opacity(0.20),
        disabled: Color(red: 0.20, green: 0.32, blue: 0.46).opacity(0.38),
        shadow: Color(red: 0.08, green: 0.24, blue: 0.42).opacity(0.20),
        fiveHour: Color(red: 0.92, green: 0.30, blue: 0.12),
        sevenDay: Color(red: 0.08, green: 0.40, blue: 0.90),
        credits: Color(red: 0.02, green: 0.55, blue: 0.42),
        token: Color(red: 0.03, green: 0.48, blue: 0.86),
        tokenHeroLabel: Color(red: 0.03, green: 0.48, blue: 0.86),
        tokenHeroSecondaryText: Color(red: 0.12, green: 0.25, blue: 0.43).opacity(0.92),
        tokenHeroSecondaryValue: Color(red: 0.04, green: 0.10, blue: 0.23),
        warning: Color(red: 0.95, green: 0.40, blue: 0.13),
        error: Color(red: 0.84, green: 0.12, blue: 0.18),
        actionColors: [
            Color(red: 0.88, green: 0.95, blue: 1.0),
            Color(red: 0.12, green: 0.52, blue: 0.94),
            Color(red: 0.10, green: 0.70, blue: 0.48),
            Color(red: 1.0, green: 0.47, blue: 0.14),
            Color(red: 0.48, green: 0.30, blue: 0.92),
            Color(red: 0.04, green: 0.63, blue: 0.72)
        ],
        filledActionForeground: .white,
        commitPushForeground: .white,
        disabledActionOpacity: 0.48,
        filledActionOpacity: 0.76,
        actionHoverOpacity: 0.88,
        actionPressedOpacity: 0.96
    )

    static let mario = Self(
        appearance: .aqua,
        panelSurface: Color(red: 1.0, green: 0.97, blue: 0.88).opacity(0.90),
        panelTint: Color(red: 0.98, green: 0.83, blue: 0.48).opacity(0.08),
        panelBorder: Color(red: 0.88, green: 0.18, blue: 0.06).opacity(0.62),
        surface: Color.white.opacity(0.68),
        elevatedSurface: Color(red: 1.0, green: 0.95, blue: 0.78).opacity(0.86),
        controlSurface: Color(red: 1.0, green: 0.82, blue: 0.20).opacity(0.82),
        tokenHeroSurface: Color(red: 0.98, green: 0.18, blue: 0.08).opacity(0.94),
        tokenHeroBorder: Color(red: 1.0, green: 0.72, blue: 0.02).opacity(0.88),
        fiveHourSurface: Color(red: 1.0, green: 0.90, blue: 0.84).opacity(0.92),
        sevenDaySurface: Color(red: 0.87, green: 0.94, blue: 1.0).opacity(0.92),
        accountInfoSurface: Color(red: 1.0, green: 0.96, blue: 0.79).opacity(0.94),
        neutralActionSurface: Color.white.opacity(0.90),
        primaryText: Color(red: 0.13, green: 0.07, blue: 0.05),
        secondaryText: Color(red: 0.25, green: 0.12, blue: 0.08).opacity(0.82),
        tertiaryText: Color(red: 0.33, green: 0.18, blue: 0.10).opacity(0.64),
        border: Color(red: 0.92, green: 0.18, blue: 0.08).opacity(0.55),
        divider: Color(red: 0.50, green: 0.18, blue: 0.08).opacity(0.20),
        disabled: Color(red: 0.35, green: 0.18, blue: 0.08).opacity(0.35),
        shadow: Color(red: 0.40, green: 0.08, blue: 0.02).opacity(0.25),
        fiveHour: Color(red: 0.90, green: 0.14, blue: 0.06),
        sevenDay: Color(red: 0.04, green: 0.35, blue: 0.92),
        credits: Color(red: 0.02, green: 0.54, blue: 0.22),
        token: Color(red: 0.96, green: 0.48, blue: 0.02),
        tokenHeroLabel: Color.white.opacity(0.96),
        tokenHeroSecondaryText: Color.white.opacity(0.90),
        tokenHeroSecondaryValue: Color.white.opacity(0.98),
        warning: Color(red: 0.96, green: 0.48, blue: 0.02),
        error: Color(red: 0.92, green: 0.08, blue: 0.05),
        actionColors: [
            Color.white,
            Color(red: 0.03, green: 0.40, blue: 0.95),
            Color(red: 0.02, green: 0.65, blue: 0.20),
            Color(red: 0.94, green: 0.12, blue: 0.08),
            Color(red: 0.44, green: 0.18, blue: 0.90),
            Color(red: 1.0, green: 0.72, blue: 0.02)
        ],
        filledActionForeground: .white,
        commitPushForeground: Color(red: 0.12, green: 0.08, blue: 0.02),
        disabledActionOpacity: 0.48,
        filledActionOpacity: 0.90,
        actionHoverOpacity: 1.0,
        actionPressedOpacity: 1.0
    )
}

enum PlanLoopHUDTheme: String, CaseIterable, Identifiable {
    case neonPurple
    case lightSky
    case mario

    var id: String { rawValue }

    var title: String {
        switch self {
        case .neonPurple: "霓虹紫光"
        case .lightSky: "亮色天空"
        case .mario: "瑪利歐風"
        }
    }

    var next: Self {
        switch self {
        case .neonPurple: .lightSky
        case .lightSky: .mario
        case .mario: .neonPurple
        }
    }

    var palette: PlanLoopHUDPalette {
        switch self {
        case .neonPurple: .neonPurple
        case .lightSky: .lightSky
        case .mario: .mario
        }
    }

    var appearance: NSAppearance.Name { palette.appearance }
    var panel: Color { palette.panelSurface }
    var tokenHero: Color { palette.tokenHeroSurface }
    var surface: Color { palette.surface }
    var border: Color { palette.border }
    var tokenHeroBorder: Color { palette.tokenHeroBorder }
    var token: Color { palette.token }
    var fiveHour: Color { palette.fiveHour }
    var sevenDay: Color { palette.sevenDay }
    var text: Color { palette.primaryText }
    var secondaryText: Color { palette.secondaryText }
    var actionColors: [Color] { palette.actionColors }
    var actionForeground: Color { palette.filledActionForeground }
}

enum PlanLoopHUDValidationThemePreview {
    static let environmentKey = "PLANLOOP_UI_VALIDATION_HUD_THEME"
    private static let themeKey = "planloop.desktop.hud.theme"
    private static let followsDesktopThemeKey = "planloop.desktop.hud.follows-desktop-theme"
    private static let rotationEnabledKey = "planloop.desktop.hud.theme-rotation-enabled"

    @discardableResult
    static func seed(
        environment: [String: String],
        storage: any DesktopPreferenceStorage
    ) -> PlanLoopHUDTheme? {
        guard let rawValue = environment[environmentKey],
              let theme = PlanLoopHUDTheme(rawValue: rawValue) else {
            return nil
        }
        storage.set(theme.rawValue, forKey: themeKey)
        storage.set(false, forKey: followsDesktopThemeKey)
        storage.set(false, forKey: rotationEnabledKey)
        return theme
    }
}

enum PlanLoopHUDThemeRotationInterval: Int, CaseIterable, Identifiable {
    case thirtyMinutes = 1_800
    case oneHour = 3_600
    case threeHours = 10_800
    case sixHours = 21_600
    case twelveHours = 43_200
    case oneDay = 86_400

    var id: Int { rawValue }

    var title: String {
        switch self {
        case .thirtyMinutes: "每 30 分鐘"
        case .oneHour: "每 60 分鐘"
        case .threeHours: "每 3 小時"
        case .sixHours: "每 6 小時"
        case .twelveHours: "每 12 小時"
        case .oneDay: "每 24 小時"
        }
    }
}
