import SwiftUI

/// Native values from the accepted SwiftUI handoff. Product data never lives here.
enum PlanLoopPanelStyle {
    static let blue = Color(red: 0.102, green: 0.463, blue: 0.863)
    static let canvas = Color(red: 0.969, green: 0.976, blue: 0.988)
    static let surface = Color.white
    static let border = Color(red: 0.890, green: 0.910, blue: 0.937)
    static let text = Color(red: 0.114, green: 0.169, blue: 0.255)
    static let secondary = Color(red: 0.392, green: 0.451, blue: 0.525)
    static let paleBlue = Color(red: 0.922, green: 0.961, blue: 1.0)
}

struct PlanLoopPanelCard<Content: View>: View {
    @ViewBuilder var content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 14) { content }
            .padding(22)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(PlanLoopPanelStyle.surface, in: RoundedRectangle(cornerRadius: 18))
            .overlay { RoundedRectangle(cornerRadius: 18).stroke(PlanLoopPanelStyle.border, lineWidth: 1) }
    }
}

struct PlanLoopPageHeading: View {
    let title: String
    let subtitle: String
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.system(size: 28, weight: .bold))
            Text(subtitle).font(.system(size: 14)).foregroundStyle(PlanLoopPanelStyle.secondary)
        }
    }
}

/// Explicit native button foregrounds keep the light panel readable even when
/// the host app also owns a fixed-dark floating HUD.
struct PlanLoopSecondaryButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.callout.weight(.medium))
            .foregroundStyle(isEnabled ? PlanLoopPanelStyle.blue : PlanLoopPanelStyle.secondary)
            .padding(.horizontal, 12).padding(.vertical, 8)
            .background(PlanLoopPanelStyle.paleBlue.opacity(configuration.isPressed ? 0.6 : 1),
                        in: RoundedRectangle(cornerRadius: 9))
            .contentShape(RoundedRectangle(cornerRadius: 9))
    }
}
