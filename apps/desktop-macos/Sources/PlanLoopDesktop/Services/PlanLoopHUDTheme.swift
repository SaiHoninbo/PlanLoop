import AppKit
import SwiftUI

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

    var appearance: NSAppearance.Name {
        self == .neonPurple ? .darkAqua : .aqua
    }

    var panel: Color {
        switch self {
        case .neonPurple: Color(red: 0.067, green: 0.075, blue: 0.09)
        case .lightSky: .white
        case .mario: Color(red: 1, green: 0.97, blue: 0.88)
        }
    }

    var tokenHero: Color {
        switch self {
        case .neonPurple: Color(red: 0.098, green: 0.114, blue: 0.133)
        case .lightSky: Color.white.opacity(0.82)
        case .mario: Color(red: 0.98, green: 0.18, blue: 0.08)
        }
    }

    var surface: Color {
        switch self {
        case .neonPurple: Color(red: 0.098, green: 0.114, blue: 0.133)
        case .lightSky: Color(red: 0.86, green: 0.94, blue: 1)
        case .mario: Color(red: 1, green: 0.90, blue: 0.69)
        }
    }

    var border: Color {
        switch self {
        case .neonPurple: Color(red: 0.68, green: 0.38, blue: 1)
        case .lightSky: Color(red: 0.35, green: 0.65, blue: 0.95)
        case .mario: Color(red: 0.88, green: 0.18, blue: 0.06)
        }
    }

    var tokenHeroBorder: Color {
        switch self {
        case .neonPurple: Color(red: 0.68, green: 0.38, blue: 1).opacity(0.72)
        case .lightSky: Color(red: 0.10, green: 0.48, blue: 0.90).opacity(0.55)
        case .mario: Color(red: 1, green: 0.72, blue: 0.02).opacity(0.88)
        }
    }

    var token: Color {
        switch self {
        case .neonPurple: Color(red: 0.72, green: 0.43, blue: 1)
        case .lightSky: Color(red: 0.03, green: 0.48, blue: 0.86)
        case .mario: Color(red: 0.96, green: 0.48, blue: 0.02)
        }
    }

    var fiveHour: Color { Color(red: 0.96, green: 0.34, blue: 0.16) }
    var sevenDay: Color { Color(red: 0.12, green: 0.45, blue: 0.94) }

    var text: Color {
        self == .neonPurple ? Color.white.opacity(0.95) : Color(red: 0.13, green: 0.07, blue: 0.05)
    }

    var secondaryText: Color {
        self == .neonPurple ? Color.white.opacity(0.68) : Color(red: 0.25, green: 0.12, blue: 0.08).opacity(0.78)
    }

    var actionColors: [Color] {
        switch self {
        case .neonPurple:
            [
                Color(red: 0.137, green: 0.157, blue: 0.188),
                Color(red: 0.17, green: 0.31, blue: 0.92),
                Color(red: 0.40, green: 0.17, blue: 0.82),
                Color(red: 0.82, green: 0.25, blue: 0.10),
                Color(red: 0.48, green: 0.18, blue: 0.94),
                Color(red: 0.28, green: 0.16, blue: 0.72)
            ]
        case .lightSky:
            [
                Color(red: 0.88, green: 0.95, blue: 1),
                Color(red: 0.12, green: 0.52, blue: 0.94),
                Color(red: 0.48, green: 0.30, blue: 0.92),
                Color(red: 1, green: 0.47, blue: 0.14),
                Color(red: 0.48, green: 0.30, blue: 0.92),
                Color(red: 0.04, green: 0.63, blue: 0.72)
            ]
        case .mario:
            [
                Color.white,
                Color(red: 0.03, green: 0.40, blue: 0.95),
                Color(red: 0.02, green: 0.65, blue: 0.20),
                Color(red: 0.94, green: 0.12, blue: 0.08),
                Color(red: 0.44, green: 0.18, blue: 0.90),
                Color(red: 1, green: 0.72, blue: 0.02)
            ]
        }
    }

    var actionForeground: Color {
        self == .mario ? Color(red: 0.12, green: 0.08, blue: 0.02) : .white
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
