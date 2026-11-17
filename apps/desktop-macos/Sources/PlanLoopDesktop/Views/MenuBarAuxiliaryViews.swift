import AppKit
import SwiftUI

enum DesktopMenuTab: String, CaseIterable {
    case overview
    case history
    case account
    case settings

    var title: String {
        switch self {
        case .overview: return "概覽"
        case .history: return "歷史"
        case .account: return "帳號"
        case .settings: return "設定"
        }
    }

    var systemImage: String {
        switch self {
        case .overview: return "square.grid.2x2"
        case .history: return "clock.arrow.circlepath"
        case .account: return "person.crop.circle"
        case .settings: return "gearshape"
        }
    }
}

struct HistoryTabView: View {
    @ObservedObject var store: DesktopStore
    let showFloatingHUD: () -> Void

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                HStack {
                    VStack(alignment: .leading, spacing: 3) {
                        Text("歷史")
                            .font(.headline)
                        Text("此工作階段中，由目前受管 Runtime 驗證的唯讀工具活動。")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    Button(action: showFloatingHUD) {
                        Image(systemName: "rectangle.topthird.inset.filled")
                    }
                    .buttonStyle(.borderless)
                    .help("開啟浮動 HUD")
                }

                if store.chatGPTReadbackHistory.isEmpty {
                    ContentUnavailableView(
                        "尚無已驗證的對話活動",
                        systemImage: "bubble.left.and.bubble.right",
                        description: Text("完成一次受管 Runtime 的已認證唯讀工具呼叫後，活動會顯示在這裡。"),
                    )
                } else {
                    ForEach(Array(store.chatGPTReadbackHistory.reversed()), id: \.id) { observation in
                        StatusCard(title: observation.toolName, systemImage: "checkmark.shield") {
                            HistoryValueRow(label: "Call", value: observation.callId)
                            HistoryValueRow(label: "Request", value: observation.requestId)
                            HistoryValueRow(
                                label: "讀回時間",
                                value: observation.observedAt.formatted(date: .omitted, time: .shortened),
                            )
                            Text("此來源目前未提供對話標題或 Chat ID；畫面只顯示實際讀回的工具呼叫識別。")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
            }
            .padding(14)
        }
        .accessibilityIdentifier("planloop.history-tab")
    }
}

private struct HistoryValueRow: View {
    let label: String
    let value: String

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(label).foregroundStyle(.secondary)
            Spacer()
            Text(value)
                .font(.caption.monospaced())
                .textSelection(.enabled)
                .multilineTextAlignment(.trailing)
        }
    }
}

struct SettingsTabView: View {
    @ObservedObject var store: DesktopStore

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text("設定")
                    .font(.headline)
                ProjectManagementView(store: store)
                AdvancedDiagnosticsView(store: store)
            }
            .padding(14)
        }
        .accessibilityIdentifier("planloop.settings-tab")
    }
}

@MainActor
final class FloatingHUDController: ObservableObject {
    private let store: DesktopStore
    private var panel: FloatingHUDPanel?

    init(store: DesktopStore) {
        self.store = store
    }

    func show() {
        if panel == nil {
            let panel = FloatingHUDPanel(
                contentRect: NSRect(x: 0, y: 0, width: 340, height: 230),
                styleMask: [.titled, .closable, .utilityWindow, .nonactivatingPanel],
                backing: .buffered,
                defer: false,
            )
            panel.title = "PlanLoop · 對話詳情"
            panel.titleVisibility = .hidden
            panel.titlebarAppearsTransparent = true
            panel.isFloatingPanel = true
            panel.level = .floating
            panel.hidesOnDeactivate = false
            panel.isReleasedWhenClosed = false
            panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
            panel.contentView = NSHostingView(rootView: FloatingHUDView(store: store))
            panel.center()
            self.panel = panel
        }
        panel?.orderFrontRegardless()
    }

    func toggle() {
        guard let panel, panel.isVisible else {
            show()
            return
        }
        panel.orderOut(nil)
    }
}

private final class FloatingHUDPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
}

private struct FloatingHUDView: View {
    @ObservedObject var store: DesktopStore

    private var latestObservation: ChatGPTReadbackObservation? {
        store.chatGPTReadbackHistory.last
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                Image(systemName: "bubble.left.and.bubble.right.fill")
                    .foregroundStyle(.tint)
                Text("對話詳情")
                    .font(.headline)
                Spacer()
                Text(store.identityLifecycleService.snapshot.state == .active ? "已連線" : "未連線")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(store.identityLifecycleService.snapshot.state == .active ? .green : .secondary)
            }

            if let observation = latestObservation {
                StatusCard(title: observation.toolName, systemImage: "checkmark.shield") {
                    HistoryValueRow(label: "Call", value: observation.callId)
                    HistoryValueRow(label: "Request", value: observation.requestId)
                    HistoryValueRow(
                        label: "讀回時間",
                        value: observation.observedAt.formatted(date: .omitted, time: .shortened),
                    )
                }
            } else {
                Text("目前工作階段尚無已驗證的唯讀工具活動。")
                    .font(.callout)
                    .foregroundStyle(.secondary)
                Text("此面板會顯示最新的工具呼叫詳情；對話標題與 Chat ID 尚未由來源提供。")
                    .font(.caption)
                    .foregroundStyle(.tertiary)
            }
        }
        .padding(16)
        .frame(width: 340, height: 230, alignment: .topLeading)
        .background(.regularMaterial)
        .accessibilityIdentifier("planloop.floating-chat-hud")
    }
}
