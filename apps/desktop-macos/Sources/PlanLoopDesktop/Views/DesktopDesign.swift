import AppKit
import SwiftUI

/// The restrained blue surface used by the menu-bar console.
enum DesktopPalette {
    private static func adaptive(dark: NSColor, light: NSColor) -> Color {
        Color(nsColor: NSColor(name: nil) { appearance in
            appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? dark : light
        })
    }

    static let background = adaptive(dark: NSColor(red: 0.028, green: 0.055, blue: 0.12, alpha: 1), light: NSColor(red: 0.94, green: 0.96, blue: 0.99, alpha: 1))
    static let sidebar = adaptive(dark: NSColor(red: 0.035, green: 0.065, blue: 0.135, alpha: 1), light: NSColor(red: 0.89, green: 0.92, blue: 0.97, alpha: 1))
    static let card = adaptive(dark: NSColor(red: 0.075, green: 0.105, blue: 0.17, alpha: 1), light: NSColor(red: 0.98, green: 0.985, blue: 1, alpha: 1))
    static let cardHighlight = adaptive(dark: NSColor(red: 0.09, green: 0.14, blue: 0.25, alpha: 1), light: NSColor(red: 0.94, green: 0.96, blue: 1, alpha: 1))
    static let stroke = adaptive(dark: NSColor(red: 0.25, green: 0.32, blue: 0.44, alpha: 1), light: NSColor(red: 0.69, green: 0.75, blue: 0.84, alpha: 1))
    static let accent = Color(red: 0.04, green: 0.43, blue: 0.96)
    static let muted = adaptive(dark: NSColor(red: 0.61, green: 0.66, blue: 0.75, alpha: 1), light: NSColor(red: 0.31, green: 0.36, blue: 0.45, alpha: 1))
    static let success = Color(red: 0.28, green: 0.88, blue: 0.53)
    static let warning = Color(red: 1.0, green: 0.72, blue: 0.22)
    static let danger = Color(red: 1.0, green: 0.37, blue: 0.39)
}

struct DesktopCard<Content: View>: View {
    let content: Content

    init(@ViewBuilder content: () -> Content) {
        self.content = content()
    }

    var body: some View {
        content
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                LinearGradient(
                    colors: [DesktopPalette.cardHighlight.opacity(0.95), DesktopPalette.card.opacity(0.96)],
                    startPoint: .topLeading,
                    endPoint: .bottomTrailing,
                ),
                in: RoundedRectangle(cornerRadius: 13),
            )
            .overlay {
                RoundedRectangle(cornerRadius: 13)
                    .stroke(DesktopPalette.stroke.opacity(0.8), lineWidth: 0.8)
                    .allowsHitTesting(false)
            }
    }
}

struct DesktopPageHeading: View {
    let title: String
    let english: String
    let subtitle: String
    var symbol: String? = nil

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            if let symbol {
                Image(systemName: symbol)
                    .font(.system(size: 25, weight: .regular))
                    .frame(width: 32)
                    .padding(.top, 2)
            }
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Text(title).font(.system(size: 24, weight: .bold))
                    Text(english).font(.system(size: 14)).foregroundStyle(DesktopPalette.muted)
                }
                Text(subtitle)
                    .font(.system(size: 12))
                    .foregroundStyle(DesktopPalette.muted)
            }
            Spacer(minLength: 0)
        }
    }
}

struct DesktopStatusPill: View {
    let title: String
    let color: Color

    var body: some View {
        HStack(spacing: 6) {
            Circle().fill(color).frame(width: 7, height: 7)
            Text(title).font(.system(size: 11, weight: .semibold))
        }
        .foregroundStyle(color)
        .padding(.horizontal, 10)
        .padding(.vertical, 5)
        .background(color.opacity(0.13), in: Capsule())
        .overlay(Capsule().stroke(color.opacity(0.25), lineWidth: 0.6))
    }
}

struct DesktopLogo: View {
    var size: CGFloat = 38

    var body: some View {
        Text("P")
            .font(.system(size: size * 0.62, weight: .bold, design: .rounded))
            .foregroundStyle(.white)
            .frame(width: size, height: size)
            .background(
                LinearGradient(colors: [.cyan, DesktopPalette.accent], startPoint: .topLeading, endPoint: .bottomTrailing),
                in: RoundedRectangle(cornerRadius: size * 0.25),
            )
            .accessibilityHidden(true)
    }
}
