import AppKit
@_spi(CodexUsageStatusPlanLoopIntegration) import CodexUsageStatusCore
import SwiftUI

/// PlanLoop owns the native layout; the existing donor host continues to own
/// all usage data, history, account actions, preferences and safety checks.
@MainActor
struct CodexUsageCenterView: View {
    @ObservedObject var projection: CodexUsageProjectionProvider
    let integrationHost: CodexUsageStatusPlanLoopIntegrationHost?
    @ObservedObject var hudController: PlanLoopFloatingHUDController
    var openAccountSettings: (() -> Void)? = nil
    var openPreferences: (() -> Void)? = nil
    @State private var selectedSection: CodexUsageStatusPlanLoopSection = .overview
    @State private var visitedSections: Set<CodexUsageStatusPlanLoopSection> = [.overview]

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            HStack(alignment: .top) {
                PlanLoopPageHeading(title: "Codex 用量", subtitle: "檢視觀測到的用量與歷史；資料尚未取得時不會顯示為零。")
                Spacer()
                Button("Codex 帳號") { navigate(.accounts) }.buttonStyle(PlanLoopSecondaryButtonStyle())
                    .accessibilityIdentifier("menubar.usage.accounts")
            }
            HStack(spacing: 4) {
                sectionButton("概覽", section: .overview)
                sectionButton("歷史", section: .history)
                Spacer()
                Button("資料來源與偏好") { navigate(.preferences) }.buttonStyle(.plain)
                    .font(.callout).foregroundStyle(PlanLoopPanelStyle.blue)
            }
            Divider()
            if let integrationHost {
                CodexUsageCenterSectionStackView(
                    host: integrationHost,
                    projection: projection.snapshot,
                    selectedSection: selectedSection,
                    visitedSections: visitedSections,
                    navigate: navigate,
                )
            } else {
                ContentUnavailableView("尚無可用的用量資料", systemImage: "chart.bar.xaxis",
                                       description: Text("用量服務尚未與此工作階段連接。請至設定檢查資料來源。"))
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
    private func sectionButton(_ label: String, section: CodexUsageStatusPlanLoopSection) -> some View {
        Button { navigate(section) } label: {
            Text(label).font(.callout.weight(.semibold)).padding(.horizontal, 18).padding(.vertical, 9)
                .foregroundStyle(selectedSection == section ? PlanLoopPanelStyle.blue : PlanLoopPanelStyle.secondary)
                .background(selectedSection == section ? PlanLoopPanelStyle.paleBlue : .clear,
                            in: RoundedRectangle(cornerRadius: 9))
        }
        .buttonStyle(.plain)
        .accessibilityValue(selectedSection == section ? "已選取" : "")
        .accessibilityIdentifier("menubar.usage.\(section.rawValue)")
    }
    private func navigate(_ section: CodexUsageStatusPlanLoopSection) {
        switch section {
        case .overview, .history:
            selectedSection = section
            visitedSections.insert(section)
        case .accounts:
            if let openAccountSettings { openAccountSettings() }
            else { selectedSection = section; visitedSections.insert(section) }
        case .preferences:
            if let openPreferences { openPreferences() }
            else { selectedSection = section; visitedSections.insert(section) }
        }
    }
}

@MainActor
private struct CodexUsageCenterSectionStackView: View {
    let host: CodexUsageStatusPlanLoopIntegrationHost
    let projection: CodexUsageProjectionSnapshot
    let selectedSection: CodexUsageStatusPlanLoopSection
    let visitedSections: Set<CodexUsageStatusPlanLoopSection>
    let navigate: (CodexUsageStatusPlanLoopSection) -> Void

    var body: some View {
        ZStack(alignment: .topLeading) {
            ForEach(CodexUsageStatusPlanLoopSection.allCases, id: \.rawValue) { section in
                if visitedSections.contains(section) {
                    CodexUsageCenterSectionView(
                        host: host,
                        projection: projection,
                        section: section,
                        isActive: selectedSection == section,
                        navigate: navigate,
                    )
                    .opacity(selectedSection == section ? 1 : 0)
                    .allowsHitTesting(selectedSection == section)
                    .accessibilityHidden(selectedSection != section)
                    .zIndex(selectedSection == section ? 1 : 0)
                }
            }
        }
    }
}

@MainActor
private struct CodexUsageCenterSectionView: View {
    let host: CodexUsageStatusPlanLoopIntegrationHost
    let projection: CodexUsageProjectionSnapshot
    let section: CodexUsageStatusPlanLoopSection
    let isActive: Bool
    let navigate: (CodexUsageStatusPlanLoopSection) -> Void

    @ViewBuilder
    var body: some View {
        if section == .overview && host.isReadOnlyPreview {
            ScrollView { CodexUsageReadOnlyOverview(snapshot: projection) }
        } else {
            CodexUsageStatusPlanLoopSectionView(
                host: host,
                section: section,
                projection: projection,
                isActive: isActive,
                navigate: navigate,
            )
        }
    }
}

@MainActor
struct CodexUsageSettingsSectionView: View {
    @ObservedObject var projection: CodexUsageProjectionProvider
    let integrationHost: CodexUsageStatusPlanLoopIntegrationHost?
    @ObservedObject var hudController: PlanLoopFloatingHUDController
    let section: CodexUsageStatusPlanLoopSection
    let navigate: (CodexUsageStatusPlanLoopSection) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            PlanLoopPageHeading(title: section == .accounts ? "Codex 帳號" : "通知、HUD 與用量偏好",
                                subtitle: "設定沿用既有服務；隔離預覽會停用需要真實帳號的操作。")
            if let integrationHost {
                CodexUsageStatusPlanLoopSectionView(host: integrationHost, section: section,
                                                    projection: projection.snapshot, navigate: navigate)
            } else {
                ContentUnavailableView("用量服務尚未就緒", systemImage: "chart.bar.xaxis",
                                       description: Text("目前沒有與此工作階段綁定的用量服務。"))
                Toggle("追蹤 Codex 焦點", isOn: Binding(
                    get: { hudController.trackingEnabled },
                    set: { isEnabled in hudController.setTrackingEnabled(isEnabled) },
                ))
                Button(hudController.isHUDVisible ? "隱藏 HUD" : "顯示 HUD") { hudController.toggleVisibility() }
                    .buttonStyle(PlanLoopSecondaryButtonStyle())
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}


/// Snapshot formatting is deliberately conservative: a populated field cannot
/// turn an unavailable source into an available quota claim.
enum MenuBarUsagePresentation {
    static func quotaText(_ quota: CodexUsageAccountQuotaSnapshot) -> String? {
        guard quota.availability == .available, let percent = quota.rollingQuotaPercent else { return nil }
        return "\(min(100, max(0, percent)))%"
    }
    static func statusTitle(_ quota: CodexUsageAccountQuotaSnapshot) -> String {
        switch quota.availability {
        case .checking: "正在讀取用量"
        case .available: "已取得帳號用量資料"
        case .unavailable, .notProven: "尚無可用的用量資料"
        }
    }
}

/// The isolated host never starts a donor account client. Its native overview
/// therefore renders the real profile-bound projection directly, rather than
/// showing the dormant client's initial “connecting” state as live progress.
private struct CodexUsageReadOnlyOverview: View {
    let snapshot: CodexUsageProjectionSnapshot
    private var quota: CodexUsageAccountQuotaSnapshot { snapshot.accountQuotaSnapshot }
    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            PlanLoopPanelCard {
                HStack(spacing: 16) {
                    Image(systemName: "chart.bar.xaxis")
                        .font(.system(size: 24, weight: .semibold)).foregroundStyle(PlanLoopPanelStyle.blue)
                        .frame(width: 52, height: 52)
                        .background(PlanLoopPanelStyle.paleBlue, in: RoundedRectangle(cornerRadius: 14))
                    VStack(alignment: .leading, spacing: 8) {
                        Text(MenuBarUsagePresentation.statusTitle(quota)).font(.headline)
                        Text(statusDetail).font(.callout).foregroundStyle(PlanLoopPanelStyle.secondary)
                    }
                    Spacer()
                }
            }
            HStack(spacing: 16) {
                metric("剩餘額度", value: MenuBarUsagePresentation.quotaText(quota) ?? "—", detail: quota.quotaWindowLabel ?? "配額窗口尚未提供")
                metric("重置時間", value: quota.availability == .available ? quota.resetAt?.formatted(date: .omitted, time: .shortened) ?? "—" : "—",
                       detail: quota.availability == .available ? quota.quotaRemainingDuration ?? "尚無重置時間" : "等待有效資料")
                metric("追蹤中的工作階段", value: snapshot.availability == .available ? String(snapshot.trackedSessions.count) : "—",
                       detail: snapshot.lastObservedAt.map { "最近觀測 \($0.formatted(date: .omitted, time: .shortened))" } ?? "尚無成功觀測")
            }
            PlanLoopPanelCard {
                Label("目前工作階段", systemImage: "bubble.left.and.bubble.right").font(.headline)
                if snapshot.trackedSessions.isEmpty {
                    Text(snapshot.availability == .available ? "目前沒有追蹤中的工作階段。" : "尚未取得工作階段資料。")
                        .font(.callout).foregroundStyle(PlanLoopPanelStyle.secondary)
                } else {
                    ForEach(snapshot.trackedSessions, id: \.id) { session in
                        HStack {
                            VStack(alignment: .leading, spacing: 5) {
                                Text(session.displayName ?? session.workspaceName ?? "Codex 工作階段").font(.callout.weight(.semibold))
                                Text(session.model ?? "模型資訊尚未提供").font(.caption).foregroundStyle(PlanLoopPanelStyle.secondary)
                            }
                            Spacer()
                            if let tokens = session.currentTurnTokens { Text("\(tokens) tokens").font(.callout.monospacedDigit()) }
                        }
                    }
                }
            }
        }
    }
    private var statusDetail: String {
        switch quota.availability {
        case .checking: "正在等待指定資料來源的觀測結果。"
        case .available:
            quota.observedAt.map { "最近觀測 \($0.formatted(date: .abbreviated, time: .shortened))" } ?? "資料來源已回報；未提供的欄位仍顯示 —。"
        case .unavailable: "目前無法讀取指定的用量來源。可至設定查看資料來源與偏好。"
        case .notProven: "帳號配額尚未完成觀測，目前不顯示估算數字。"
        }
    }
    private func metric(_ title: String, value: String, detail: String) -> some View {
        PlanLoopPanelCard {
            Text(title).font(.caption).foregroundStyle(PlanLoopPanelStyle.secondary)
            Text(value).font(.system(size: 24, weight: .semibold)).monospacedDigit()
            Text(detail).font(.caption).foregroundStyle(PlanLoopPanelStyle.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}
