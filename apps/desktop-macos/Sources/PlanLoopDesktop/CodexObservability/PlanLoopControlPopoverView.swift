import AppKit
import SwiftUI

private enum ControlTab: String, CaseIterable, Identifiable {
    case overview = "概覽"
    case history = "歷史"
    case accounts = "帳號"
    case settings = "設定"

    var id: String { rawValue }

    var symbol: String {
        switch self {
        case .overview: "chart.bar.xaxis"
        case .history: "clock.arrow.circlepath"
        case .accounts: "person.crop.circle"
        case .settings: "gearshape"
        }
    }
}

struct PlanLoopControlPopoverView: View {
    @ObservedObject var store: DesktopStore
    @ObservedObject private var identityLifecycleService: DesktopIdentityLifecycleService
    @Environment(\.openWindow) private var openWindow
    @State private var selectedTab: ControlTab = .overview

    init(store: DesktopStore) {
        self.store = store
        _identityLifecycleService = ObservedObject(wrappedValue: store.identityLifecycleService)
    }

    var body: some View {
        VStack(spacing: 0) {
            header
            tabBar
            ScrollView {
                Group {
                    switch selectedTab {
                    case .overview: overview
                    case .history: history
                    case .accounts: accounts
                    case .settings: settings
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(16)
            }
            Divider()
            actions
        }
        .frame(width: 410, height: 620)
        .background(.regularMaterial)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("PlanLoop Desktop 主控台")
    }

    private var header: some View {
        HStack(spacing: 12) {
            Image(systemName: "infinity")
                .font(.system(size: 20, weight: .semibold))
                .foregroundStyle(.tint)
                .frame(width: 38, height: 38)
                .background(.quaternary, in: RoundedRectangle(cornerRadius: 10))
            VStack(alignment: .leading, spacing: 2) {
                Text("PlanLoop Desktop").font(.headline)
                Text("日常主控台").font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            Label(readinessTitle, systemImage: readinessSymbol)
                .font(.caption.weight(.medium))
                .foregroundStyle(readinessTint)
                .accessibilityLabel("PlanLoop 狀態：\(readinessTitle)")
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
    }

    private var tabBar: some View {
        HStack(spacing: 4) {
            ForEach(ControlTab.allCases) { tab in
                Button {
                    selectedTab = tab
                } label: {
                    Label(tab.rawValue, systemImage: tab.symbol)
                        .font(.system(size: 12, weight: selectedTab == tab ? .semibold : .regular))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 8)
                        .contentShape(RoundedRectangle(cornerRadius: 8))
                        .background(selectedTab == tab ? AnyShapeStyle(.quaternary) : AnyShapeStyle(.clear), in: RoundedRectangle(cornerRadius: 8))
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(selectedTab == tab ? .isSelected : [])
            }
        }
        .padding(6)
        .background(.quinary, in: RoundedRectangle(cornerRadius: 11))
        .padding(.horizontal, 12)
        .padding(.bottom, 4)
    }

    private var overview: some View {
        VStack(alignment: .leading, spacing: 14) {
            sectionTitle("Codex 用量", subtitle: "用量觀測尚未整合")
            VStack(alignment: .leading, spacing: 6) {
                Label("尚無可用的用量資料", systemImage: "chart.bar")
                    .font(.subheadline.weight(.medium))
                Text("連接 Codex 用量觀測後，這裡會顯示 5 小時、7 天與額外額度。")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(.quinary, in: RoundedRectangle(cornerRadius: 10))

            sectionTitle("PlanLoop Desktop", subtitle: "目前狀態")
            VStack(spacing: 0) {
                statusRow("PlanLoop Desktop", value: readinessTitle, symbol: readinessSymbol, tint: readinessTint)
                Divider().padding(.leading, 32)
                statusRow("此 Mac", value: identityTitle, symbol: identitySymbol, tint: identityTint)
                Divider().padding(.leading, 32)
                statusRow("Cloud / Companion / Writer", value: "查看執行狀態", symbol: "arrow.up.right", tint: .secondary)
            }
            .padding(.horizontal, 10)
            .background(.quinary, in: RoundedRectangle(cornerRadius: 10))

            if readinessNeedsAction || identityLifecycleService.hasPendingEnrollmentApproval {
                Label(store.productReadiness.detail, systemImage: "exclamationmark.triangle")
                    .font(.caption)
                    .foregroundStyle(.orange)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(.orange.opacity(0.10), in: RoundedRectangle(cornerRadius: 9))
            }
        }
    }

    private var history: some View {
        emptyState(
            title: "尚無歷史紀錄",
            detail: "用量、額度重置與 PlanLoop 執行環境事件會在具備真實資料來源後顯示。",
            symbol: "clock.arrow.circlepath"
        )
    }

    private var accounts: some View {
        VStack(alignment: .leading, spacing: 14) {
            sectionTitle("PlanLoop 帳號", subtitle: "裝置連線")
            VStack(alignment: .leading, spacing: 8) {
                statusRow("此 Mac", value: identityTitle, symbol: identitySymbol, tint: identityTint)
                if !store.googleAccountAuthorizationService.snapshot.accountEmail.isEmpty {
                    Divider()
                    Label(store.googleAccountAuthorizationService.snapshot.accountEmail, systemImage: "person")
                        .font(.caption)
                        .lineLimit(1)
                        .truncationMode(.middle)
                        .textSelection(.enabled)
                }
            }
            .padding(12)
            .background(.quinary, in: RoundedRectangle(cornerRadius: 10))
            Text("Codex 帳號與觀測來源管理尚未接入；此頁不會顯示推測或範例帳號。")
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var settings: some View {
        VStack(alignment: .leading, spacing: 14) {
            sectionTitle("桌面設定", subtitle: "使用目前已支援的 PlanLoop 功能")
            VStack(alignment: .leading, spacing: 8) {
                Label("帳號連線與授權", systemImage: "person.badge.key")
                Text("管理 PlanLoop 裝置登入、Google 帳號與專案設定。")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(.quinary, in: RoundedRectangle(cornerRadius: 10))
            Button("開啟設定") { openWindow(id: "main") }
                .buttonStyle(.bordered)
            Text("HUD 顯示、Codex 觀測與通知控制會在實際支援後提供，不顯示無效開關。")
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var actions: some View {
        HStack(spacing: 8) {
            Button { openWindow(id: "main") } label: {
                Label("開啟 PlanLoop", systemImage: "macwindow")
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            Button { NotificationCenter.default.post(name: .showCodexExecutionHUD, object: nil) } label: {
                Label("HUD", systemImage: "rectangle.inset.filled")
            }
            .buttonStyle(.bordered)
            .help("顯示 Codex 執行追蹤 HUD")
            .accessibilityLabel("顯示 Codex 執行追蹤 HUD")
            Button { store.openGPTWebSettings() } label: {
                Label("ChatGPT", systemImage: "arrow.up.right.square")
            }
            .buttonStyle(.bordered)
            Button { NSApp.terminate(nil) } label: {
                Image(systemName: "power")
            }
            .buttonStyle(.bordered)
            .help("離開 PlanLoop Desktop")
            .accessibilityLabel("離開 PlanLoop Desktop")
        }
        .controlSize(.small)
        .padding(12)
    }

    private func sectionTitle(_ title: String, subtitle: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(title).font(.subheadline.weight(.semibold))
            Text(subtitle).font(.caption).foregroundStyle(.secondary)
        }
    }

    private func statusRow(_ title: String, value: String, symbol: String, tint: Color) -> some View {
        HStack(spacing: 9) {
            Image(systemName: symbol).foregroundStyle(tint).frame(width: 16)
            Text(title).font(.caption)
            Spacer(minLength: 8)
            Text(value).font(.caption.weight(.medium)).foregroundStyle(tint).lineLimit(1)
        }
        .padding(.vertical, 9)
        .accessibilityElement(children: .combine)
    }

    private func emptyState(title: String, detail: String, symbol: String) -> some View {
        VStack(spacing: 9) {
            Image(systemName: symbol).font(.system(size: 26)).foregroundStyle(.secondary)
            Text(title).font(.subheadline.weight(.semibold))
            Text(detail).font(.caption).foregroundStyle(.secondary).multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, minHeight: 250)
        .padding(12)
    }

    private var readinessTitle: String {
        DesktopProductReadinessPresentation.title(
            for: store.productReadiness,
            hasPendingEnrollmentApproval: identityLifecycleService.hasPendingEnrollmentApproval
        )
    }

    private var readinessSymbol: String { readinessNeedsAction ? "exclamationmark.circle" : "checkmark.circle" }
    private var readinessTint: Color { readinessNeedsAction ? .orange : .green }
    private var readinessNeedsAction: Bool {
        identityLifecycleService.hasPendingEnrollmentApproval
            || identityLifecycleService.snapshot.state == .failed
            || identityLifecycleService.snapshot.state == .revoked
            || identityLifecycleService.snapshot.state == .awaitingApproval
    }

    private var identityTitle: String {
        switch identityLifecycleService.snapshot.state {
        case .active: "已連線"
        case .awaitingApproval: "等待核准"
        case .authenticating, .enrolling: "正在連線"
        case .failed, .revoked: "需要重新連線"
        default: "尚未連線"
        }
    }

    private var identitySymbol: String { identityLifecycleService.snapshot.state == .active ? "checkmark.circle" : "person.crop.circle.badge.exclamationmark" }
    private var identityTint: Color { identityLifecycleService.snapshot.state == .active ? .green : .secondary }
}

extension Notification.Name {
    static let showCodexExecutionHUD = Notification.Name("PlanLoop.showCodexExecutionHUD")
}

struct FloatingCodexHUDView: View {
    @ObservedObject var store: DesktopStore

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label("Codex 執行追蹤", systemImage: "terminal")
                    .font(.headline)
                Spacer()
                Text("完成後保留").font(.caption).foregroundStyle(.secondary)
            }
            Divider()
            VStack(spacing: 8) {
                Image(systemName: "bubble.left.and.bubble.right")
                    .font(.system(size: 24))
                    .foregroundStyle(.secondary)
                Text("Chat 觀測尚未連接")
                    .font(.subheadline.weight(.medium))
                Text("此 HUD 目前沒有載入 Codex Chat 執行資料。")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
            }
            .frame(maxWidth: .infinity, minHeight: 100)
            Divider()
            HStack {
                Label(store.productReadiness.detail, systemImage: "info.circle")
                    .font(.caption)
                    .lineLimit(2)
                    .foregroundStyle(.secondary)
                Spacer()
            }
        }
        .padding(14)
        .frame(width: 330)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16))
        .accessibilityLabel("Codex 執行追蹤 HUD，尚未連接 Chat 觀測")
    }
}
