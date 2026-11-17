import CodexUsageStatusCore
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
    @ObservedObject var usageProjection: CodexUsageProjectionProvider
    let showFloatingHUD: () -> Void

    private var usage: PlanLoopHUDUsageProjection {
        PlanLoopHUDUsageProjection.project(usageProjection.snapshot)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                HStack {
                    VStack(alignment: .leading, spacing: 3) {
                        Text("歷史")
                            .font(.headline)
                        Text("Codex 原生 Chat 工作階段與完成紀錄。")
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

                if usage.sessions.isEmpty {
                    ContentUnavailableView(
                        historyEmptyTitle,
                        systemImage: "bubble.left.and.bubble.right",
                        description: Text(historyEmptyDescription),
                    )
                } else {
                    ForEach(usage.sessions) { session in
                        StatusCard(title: session.title.displayText, systemImage: "bubble.left.and.bubble.right") {
                            UsageEvidenceRow(label: "Workspace / Repo", value: session.workspace)
                            UsageEvidenceRow(label: "狀態", value: session.state)
                            UsageEvidenceRow(label: "模型", value: session.model)
                            UsageEvidenceRow(label: "執行時間", value: session.elapsed)
                            UsageEvidenceRow(label: "本輪 Tokens", value: session.currentTurnTokens)
                            UsageEvidenceRow(label: "Token 速率", value: session.tokenRate)
                            UsageEvidenceRow(label: "ETA", value: session.eta)
                            Button("在 Floating HUD 查看詳情", action: showFloatingHUD)
                                .buttonStyle(.bordered)
                        }
                    }
                }
                if usage.sourceAvailability == .available, usage.sessions.isEmpty {
                    Text("Codex 使用量來源可用；目前沒有追蹤中或保留的 Chat 卡片。")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                } else if usage.sourceAvailability == .unavailable {
                    Text("Codex 本機來源目前不可用；頁面不會以 MCP 工具呼叫代替 Chat 歷史。")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            .padding(14)
        }
        .accessibilityIdentifier("planloop.history-tab")
    }

    private var historyEmptyTitle: String {
        switch usage.sourceAvailability {
        case .checking: return "正在讀取 Codex Chat 資料"
        case .available: return "目前沒有 Codex Chat 紀錄"
        case .unavailable: return "Codex Chat 資料不可用"
        }
    }

    private var historyEmptyDescription: String {
        switch usage.sourceAvailability {
        case .checking: return "只讀取 CodexUsageStatus 提供的本機工作階段資料。"
        case .available: return "有追蹤或保留的 Chat 時，會列在這裡。"
        case .unavailable: return "本機來源無法讀取；未知資料維持未證明。"
        }
    }
}

struct CodexUsageSummaryCard: View {
    let snapshot: CodexUsageProjectionSnapshot

    private var usage: PlanLoopHUDUsageProjection {
        PlanLoopHUDUsageProjection.project(snapshot)
    }

    var body: some View {
        StatusCard(title: "Codex 使用狀態", systemImage: "chart.bar.xaxis") {
            StatusLine(label: "本機來源", value: sourceTitle, tint: sourceTint)
            UsageEvidenceStatusLine(label: "追蹤中的 Chat", evidence: usage.activeSessions)
            UsageEvidenceStatusLine(label: "帳號", evidence: usage.account)
            UsageEvidenceStatusLine(label: "方案", evidence: usage.plan)
            UsageEvidenceStatusLine(label: "額度視窗", evidence: usage.quotaWindowLabel)
            UsageEvidenceStatusLine(label: "7 天額度", evidence: usage.rollingQuota)
            UsageEvidenceStatusLine(label: "額度剩餘", evidence: usage.quotaRemaining)
            UsageEvidenceStatusLine(label: "額度重置", evidence: usage.quotaReset)
            UsageEvidenceStatusLine(label: "重置券／到期", evidence: usage.resetTickets)
            UsageEvidenceStatusLine(label: "重置券期限", evidence: usage.resetCreditExpiry)
            UsageEvidenceStatusLine(label: "Token 速率保留", evidence: usage.tokenRateRetention)
        }
        .accessibilityIdentifier("planloop.codex-usage-summary")
    }

    private var sourceTitle: String {
        switch snapshot.availability {
        case .checking: return "讀取中"
        case .available: return "可用"
        case .unavailable: return "不可用"
        }
    }

    private var sourceTint: Color {
        switch snapshot.availability {
        case .checking: return .secondary
        case .available: return .green
        case .unavailable: return .orange
        }
    }
}

struct DesktopRuntimeSummaryCard: View {
    @ObservedObject var store: DesktopStore

    var body: some View {
        StatusCard(title: "PlanLoop 執行狀態", systemImage: "point.3.connected.trianglepath.dotted") {
            StatusLine(
                label: "Cloud 身分",
                value: store.identityLifecycleService.snapshot.state.title,
                tint: store.identityLifecycleService.snapshot.state == .active ? .green : .secondary,
            )
            StatusLine(
                label: "裝置",
                value: store.configuration.enrolledDeviceId.isEmpty ? "未註冊" : "已註冊",
                tint: store.configuration.enrolledDeviceId.isEmpty ? .secondary : .green,
            )
            StatusLine(
                label: "Runtime",
                value: "\(store.runtimeService.snapshot.state.title) · :\(store.runtimeService.snapshot.port)",
                tint: store.runtimeService.snapshot.state == .running ? .green : .secondary,
            )
            StatusLine(
                label: "Companion",
                value: store.runtimeService.isCompanionRunning ? "程序執行中" : "未啟動",
                tint: store.runtimeService.isCompanionRunning ? .green : .secondary,
            )
            StatusLine(
                label: "Writer Lease",
                value: store.hasLiveAcceptedExecutionAdmission ? "有效准入" : "無有效准入",
                tint: store.hasLiveAcceptedExecutionAdmission ? .green : .secondary,
            )
            Text(store.executionAdmissionStatus)
                .font(.caption)
                .foregroundStyle(.secondary)
        }
        .accessibilityIdentifier("planloop.runtime-summary")
    }
}

private struct UsageEvidenceStatusLine: View {
    let label: String
    let evidence: PlanLoopHUDEvidence<String>

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(label).foregroundStyle(.secondary)
            Spacer(minLength: 8)
            Text(evidence.displayText)
                .fontWeight(.semibold)
                .multilineTextAlignment(.trailing)
                .foregroundStyle(tint)
                .textSelection(.enabled)
        }
    }

    private var tint: Color {
        switch evidence {
        case .available: return .primary
        case .sourceUnavailable: return .orange
        case .notProven: return .secondary
        }
    }
}

private struct UsageEvidenceRow: View {
    let label: String
    let value: PlanLoopHUDEvidence<String>

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(label).foregroundStyle(.secondary)
            Spacer(minLength: 8)
            Text(value.displayText)
                .font(.caption)
                .multilineTextAlignment(.trailing)
                .foregroundStyle(tint)
                .textSelection(.enabled)
        }
    }

    private var tint: Color {
        switch value {
        case .available: return .primary
        case .sourceUnavailable: return .orange
        case .notProven: return .secondary
        }
    }
}

struct SettingsTabView: View {
    @ObservedObject var store: DesktopStore
    @ObservedObject var hudController: PlanLoopFloatingHUDController

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text("設定")
                    .font(.headline)
                ProjectManagementView(store: store)
                StatusCard(title: "Floating HUD", systemImage: "rectangle.topthird.inset.filled") {
                    Toggle("追蹤 Codex 焦點", isOn: Binding(
                        get: { hudController.trackingEnabled },
                        set: hudController.setTrackingEnabled,
                    ))
                    StatusLine(label: "追蹤狀態", value: hudController.trackingSummary, tint: .secondary)
                    Button(hudController.isHUDVisible ? "隱藏 Floating HUD" : "顯示 Floating HUD") {
                        hudController.toggleVisibility()
                    }
                    .buttonStyle(.bordered)
                }
                AdvancedDiagnosticsView(store: store)
            }
            .padding(14)
        }
        .accessibilityIdentifier("planloop.settings-tab")
    }
}
