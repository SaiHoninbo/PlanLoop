import AppKit
import CodexUsageStatusCore
import SwiftUI

enum DesktopMenuTab: String, CaseIterable, Identifiable {
    case overview
    case repository
    case account
    case settings

    var id: String { rawValue }

    var title: String {
        switch self {
        case .overview: return "概覽"
        case .repository: return "儲存庫"
        case .account: return "帳號"
        case .settings: return "設定"
        }
    }

    var english: String {
        switch self {
        case .overview: return "Overview"
        case .repository: return "Repository"
        case .account: return "Account"
        case .settings: return "Settings"
        }
    }

    var icon: String {
        switch self {
        case .overview: return "house"
        case .repository: return "externaldrive"
        case .account: return "person.crop.circle"
        case .settings: return "gearshape"
        }
    }
}

struct MenuBarView: View {
    @Environment(\.colorScheme) private var colorScheme
    @ObservedObject var store: DesktopStore
    @ObservedObject private var hudController: PlanLoopFloatingHUDController
    @ObservedObject private var usageProjection: CodexUsageProjectionProvider
    @ObservedObject private var quotaSource: DesktopCodexQuotaBridgeClient
    @ObservedObject private var preferences: DesktopPreferences
    @ObservedObject private var localRepositories: LocalRepositoryCatalog
    private let isIsolatedUIValidation: Bool
    @State private var selectedTab: DesktopMenuTab

    init(
        store: DesktopStore,
        hudController: PlanLoopFloatingHUDController,
        usageProjection: CodexUsageProjectionProvider,
        quotaSource: DesktopCodexQuotaBridgeClient,
        preferences: DesktopPreferences,
        localRepositories: LocalRepositoryCatalog,
        isIsolatedUIValidation: Bool = false,
        initialTab: DesktopMenuTab = .overview,
    ) {
        self.store = store
        _hudController = ObservedObject(wrappedValue: hudController)
        _usageProjection = ObservedObject(wrappedValue: usageProjection)
        _quotaSource = ObservedObject(wrappedValue: quotaSource)
        _preferences = ObservedObject(wrappedValue: preferences)
        _localRepositories = ObservedObject(wrappedValue: localRepositories)
        self.isIsolatedUIValidation = isIsolatedUIValidation
        _selectedTab = State(initialValue: initialTab)
    }

    var body: some View {
        VStack(spacing: 0) {
            header
            Rectangle().fill(DesktopPalette.stroke.opacity(0.65)).frame(height: 0.7)
            HStack(spacing: 0) {
                sidebar
                Rectangle().fill(DesktopPalette.stroke.opacity(0.55)).frame(width: 0.7)
                Group {
                    switch selectedTab {
                    case .overview:
                        DesktopOverviewView(
                            store: store,
                            usageProjection: usageProjection,
                            quotaSource: quotaSource,
                            hudController: hudController,
                        )
                    case .repository:
                        LocalRepositoriesView(
                            store: store, catalog: localRepositories, isIsolatedUIValidation: isIsolatedUIValidation,
                        )
                    case .account:
                        AccountTabView(
                            store: store, usageProjection: usageProjection,
                            onOpenCloud: openCloud, onOpenRepository: { selectedTab = .repository },
                            isIsolatedUIValidation: isIsolatedUIValidation,
                        )
                    case .settings:
                        DesktopPreferencesView(
                            preferences: preferences,
                            hudEnabled: hudController.trackingEnabled,
                            hudPosition: hudController.placement,
                            onSetHUDEnabled: hudController.setTrackingEnabled,
                            onSetHUDPosition: hudController.setPlacement,
                        )
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            }
        }
        .frame(width: popoverWidth, height: popoverHeight)
        .background(DesktopPalette.background)
        .preferredColorScheme(preferences.appearance.preferredColorScheme)
        .transaction { if preferences.reduceMotion { $0.animation = nil } }
        .accessibilityIdentifier("planloop.menu-bar-popover")
        .onAppear {
            store.refreshProductReadiness()
            localRepositories.syncAuthorityRoots(store.configuration.roots)
            applyHUDAppearance(preferences.appearance)
        }
        .onChange(of: store.configuration.roots) { _, roots in
            localRepositories.syncAuthorityRoots(roots)
        }
        .onChange(of: preferences.appearance) { _, appearance in
            applyHUDAppearance(appearance)
        }
        .onChange(of: colorScheme) { _, _ in
            guard preferences.appearance == .system else { return }
            applyHUDAppearance(.system)
        }
    }

    private var header: some View {
        HStack(spacing: 13) {
            DesktopLogo(size: 42)
            VStack(alignment: .leading, spacing: 3) {
                Text("PlanLoop").font(.system(size: 21, weight: .bold))
                Text("Menu Bar 控制台 · Codex 協作 · 輕量管理")
                    .font(.caption).foregroundStyle(DesktopPalette.muted)
            }
            DesktopStatusPill(
                title: isIsolatedUIValidation ? "隔離畫面驗收" : "運行中",
                color: isIsolatedUIValidation ? DesktopPalette.warning : DesktopPalette.success,
            )
                .padding(.leading, 4)
            Spacer()
            Menu {
                Button(hudController.isHUDVisible ? "隱藏 HUD" : "顯示 HUD", action: hudController.toggleVisibility)
                    .disabled(!hudController.trackingEnabled)
                Button("離開 PlanLoop") { NSApp.terminate(nil) }
            } label: {
                Image(systemName: "ellipsis")
                    .font(.headline)
                    .frame(width: 34, height: 34)
                    .background(DesktopPalette.card, in: Circle())
            }
            .menuStyle(.borderlessButton)
            .fixedSize()
            .accessibilityLabel("更多選項")
        }
        .padding(.horizontal, 21)
        .padding(.vertical, 14)
        .background(DesktopPalette.sidebar)
    }

    private var sidebar: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(DesktopMenuTab.allCases) { tab in
                Button {
                    selectedTab = tab
                } label: {
                    HStack(spacing: 12) {
                        Image(systemName: tab.icon).font(.system(size: 20)).frame(width: 25)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(tab.title).font(.system(size: 14, weight: .semibold))
                            Text(tab.english).font(.system(size: 10)).opacity(0.75)
                        }
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 13)
                    .padding(.vertical, 12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background {
                        if selectedTab == tab {
                            RoundedRectangle(cornerRadius: 10)
                                .fill(LinearGradient(colors: [Color.cyan.opacity(0.85), DesktopPalette.accent], startPoint: .topLeading, endPoint: .bottomTrailing))
                        }
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .foregroundStyle(selectedTab == tab ? Color.white : Color.primary)
                .accessibilityIdentifier("planloop.tab.\(tab.rawValue)")
                .accessibilityAddTraits(selectedTab == tab ? .isSelected : [])
            }
            Spacer(minLength: 20)
            VStack(alignment: .leading, spacing: 3) {
                Label("PlanLoop v\(versionText)", systemImage: "info.circle")
                    .font(.caption)
                    .foregroundStyle(DesktopPalette.muted)
                Text(store.desktopBuildIdentity?.buildTimestampLabel ?? "建置時間未知")
                    .font(.system(size: 9, design: .monospaced))
                    .foregroundStyle(DesktopPalette.muted)
                    .accessibilityIdentifier("planloop.build-date")
            }
            .padding(.horizontal, 12)
            .padding(.bottom, 8)
        }
        .padding(10)
        .frame(width: 185)
        .frame(maxHeight: .infinity, alignment: .top)
        .background(DesktopPalette.sidebar.opacity(0.75))
    }

    private var popoverWidth: CGFloat {
        min(1080, max(820, (NSScreen.main?.visibleFrame.width ?? 1128) - 48))
    }

    private var popoverHeight: CGFloat {
        min(740, max(580, (NSScreen.main?.visibleFrame.height ?? 788) - 48))
    }

    private var versionText: String {
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "未提供"
        guard let sourceIdentityLabel = store.desktopBuildIdentity?.sourceIdentityLabel else { return version }
        return "\(version) (\(sourceIdentityLabel))"
    }

    private func openCloud() {
        guard !isIsolatedUIValidation else { return }
        guard let url = URL(string: DesktopConfiguration.defaultCloudBaseURL),
              url.scheme == "https", url.host != nil else { return }
        NSWorkspace.shared.open(url)
    }

    private func applyHUDAppearance(_ appearance: DesktopAppearance) {
        switch appearance {
        case .system:
            let systemAppearance = DesktopAppearance.resolvedSystemAppearance(isDark: colorScheme == .dark)
            hudController.setAppearance(NSAppearance(named: systemAppearance == .dark ? .darkAqua : .aqua))
        case .dark: hudController.setAppearance(NSAppearance(named: .darkAqua))
        case .light: hudController.setAppearance(NSAppearance(named: .aqua))
        }
    }
}
