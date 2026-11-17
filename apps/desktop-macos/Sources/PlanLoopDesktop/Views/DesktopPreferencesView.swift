import SwiftUI

extension DesktopAppearance {
    var preferredColorScheme: ColorScheme? {
        switch self {
        case .system: return nil
        case .dark: return .dark
        case .light: return .light
        }
    }
}

struct DesktopPreferencesView: View {
    @ObservedObject private var preferences: DesktopPreferences
    @ObservedObject private var localRepositories: LocalRepositoryCatalog
    @State private var localConnectionExpanded = false
    let hudEnabled: Bool
    let hudPosition: DesktopHUDPosition
    let onSetHUDEnabled: (Bool) -> Void
    let onSetHUDPosition: (DesktopHUDPosition) -> Void
    let onOpenCloud: () -> Void
    let versionText: String

    init(
        preferences: DesktopPreferences,
        hudEnabled: Bool,
        hudPosition: DesktopHUDPosition,
        onSetHUDEnabled: @escaping (Bool) -> Void,
        onSetHUDPosition: @escaping (DesktopHUDPosition) -> Void,
        onOpenCloud: @escaping () -> Void,
        localRepositories: LocalRepositoryCatalog,
        versionText: String = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "未提供",
    ) {
        _preferences = ObservedObject(wrappedValue: preferences)
        _localRepositories = ObservedObject(wrappedValue: localRepositories)
        self.hudEnabled = hudEnabled
        self.hudPosition = hudPosition
        self.onSetHUDEnabled = onSetHUDEnabled
        self.onSetHUDPosition = onSetHUDPosition
        self.onOpenCloud = onOpenCloud
        self.versionText = versionText
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 13) {
                HStack(alignment: .top, spacing: 14) {
                    Image(systemName: "gearshape")
                        .font(.system(size: 27, weight: .medium))
                        .frame(width: 34)
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(alignment: .firstTextBaseline, spacing: 10) {
                            Text("設定").font(.title2.bold())
                            Text("Settings").foregroundStyle(.secondary)
                        }
                        Text("管理 PlanLoop 的日常偏好設定")
                            .font(.callout)
                            .foregroundStyle(.secondary)
                    }
                }
                .padding(.bottom, 5)

                DesktopPreferenceCard(
                    icon: "rectangle.inset.filled",
                    title: "HUD 懸浮面板",
                    subtitle: "Heads-Up Display",
                ) {
                    VStack(alignment: .leading, spacing: 12) {
                        DesktopPreferenceToggle(
                            title: "啟用 HUD",
                            detail: "在 Codex 工作時顯示浮動資訊面板",
                            isOn: Binding(get: { hudEnabled }, set: onSetHUDEnabled),
                        )
                        Divider()
                        HStack(alignment: .center, spacing: 16) {
                            DesktopPreferenceDetail(title: "HUD 顯示位置", detail: "設定 HUD 在螢幕上的預設位置")
                            Spacer(minLength: 10)
                            Picker("HUD 顯示位置", selection: Binding(get: { hudPosition }, set: onSetHUDPosition)) {
                                ForEach(DesktopHUDPosition.allCases, id: \.self) { position in
                                    Text(positionTitle(position)).tag(position)
                                }
                            }
                            .labelsHidden()
                            .frame(minWidth: 160, maxWidth: 220)
                            .disabled(!hudEnabled)
                            .accessibilityIdentifier("planloop.settings.hud-position")
                        }
                    }
                }

                DesktopPreferenceCard(icon: "bell", title: "通知", subtitle: "Notifications") {
                    VStack(alignment: .leading, spacing: 8) {
                        HStack {
                            DesktopPreferenceDetail(title: "顯示通知", detail: notificationDescription)
                            Spacer()
                            Toggle("顯示通知", isOn: Binding(
                                get: {
                                    preferences.notificationsEnabled &&
                                    preferences.notificationAuthorization == .authorized
                                },
                                set: { enabled in
                                    Task { await preferences.setNotificationsEnabled(enabled) }
                                },
                            ))
                            .labelsHidden()
                            .disabled(
                                preferences.isUpdatingNotifications ||
                                preferences.notificationAuthorization == .notChecked ||
                                preferences.notificationAuthorization == .unavailable
                            )
                            .accessibilityIdentifier("planloop.settings.notifications")
                        }
                        if let error = preferences.notificationError {
                            Text(error)
                                .font(.caption)
                                .foregroundStyle(.orange)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }

                DesktopPreferenceCard(icon: "paintbrush", title: "外觀", subtitle: "Appearance") {
                    HStack(alignment: .center, spacing: 16) {
                        DesktopPreferenceDetail(title: "外觀模式", detail: "應用程式介面主題")
                        Spacer(minLength: 10)
                        Picker("外觀模式", selection: Binding(
                            get: { preferences.appearance },
                            set: preferences.setAppearance,
                        )) {
                            ForEach(DesktopAppearance.allCases) { appearance in
                                Text(appearance.title).tag(appearance)
                            }
                        }
                        .labelsHidden()
                        .pickerStyle(.segmented)
                        .frame(minWidth: 250, maxWidth: 330)
                        .accessibilityIdentifier("planloop.settings.appearance")
                    }
                }

                DesktopPreferenceCard(icon: "externaldrive", title: "本機連線", subtitle: "Local Connection") {
                    DisclosureGroup("本機目錄", isExpanded: $localConnectionExpanded) {
                        VStack(alignment: .leading, spacing: 8) {
                            Text("目錄僅供本機顯示，雲端綁定及權限不會因此改變。")
                                .font(.caption).foregroundStyle(.secondary)
                            if localRepositories.items.isEmpty {
                                Text("尚未選擇本機目錄").font(.callout).foregroundStyle(.secondary)
                            } else {
                                ForEach(localRepositories.items) { item in
                                    HStack {
                                        Text(item.displayAlias).font(.callout.weight(.medium))
                                        Text(item.path).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                                        Spacer()
                                        Text(localRepositories.status(for: item).title)
                                            .font(.caption).foregroundStyle(.secondary)
                                    }
                                }
                            }
                            HStack {
                                Button("選擇目錄") { localRepositories.addFolders() }
                                Button("重新檢查") { localRepositories.rescan() }
                                    .disabled(localRepositories.isScanning || localRepositories.items.isEmpty)
                            }
                            if !localRepositories.notice.isEmpty {
                                Text(localRepositories.notice).font(.caption).foregroundStyle(.secondary)
                            }
                        }
                        .padding(.top, 8)
                    }
                    .accessibilityIdentifier("planloop.settings.local-connection")
                    .onChange(of: localConnectionExpanded) { _, expanded in
                        if expanded { localRepositories.scanInitiallyIfNeeded() }
                    }
                }

                DesktopPreferenceCard(icon: "power", title: "啟動行為", subtitle: "Launch Behavior") {
                    VStack(alignment: .leading, spacing: 8) {
                        HStack {
                            DesktopPreferenceDetail(title: "開機自動啟動", detail: loginItemDescription)
                            Spacer()
                            Toggle("開機自動啟動", isOn: Binding(
                                get: { preferences.loginItemStatus.isRegistered },
                                set: preferences.setLaunchAtLogin,
                            ))
                            .labelsHidden()
                            .disabled(preferences.loginItemStatus == .unavailable)
                            .accessibilityIdentifier("planloop.settings.launch-at-login")
                        }
                        if preferences.loginItemStatus == .requiresApproval {
                            Button("前往系統設定核准") { preferences.openLoginItemSettings() }
                                .buttonStyle(.link)
                        }
                        if let loginItemError = preferences.loginItemError {
                            Text(loginItemError)
                                .font(.caption)
                                .foregroundStyle(.orange)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }

                DesktopPreferenceCard(icon: "slider.horizontal.3", title: "一般偏好", subtitle: "General") {
                    VStack(alignment: .leading, spacing: 12) {
                        HStack {
                            DesktopPreferenceDetail(title: "語言", detail: "目前提供繁體中文")
                            Spacer()
                            Text("繁體中文")
                                .font(.callout.weight(.medium))
                                .foregroundStyle(.secondary)
                                .accessibilityIdentifier("planloop.settings.language")
                        }
                        Divider()
                        DesktopPreferenceToggle(
                            title: "簡化動畫",
                            detail: "減少介面切換動畫",
                            isOn: Binding(get: { preferences.reduceMotion }, set: preferences.setReduceMotion),
                        )
                    }
                }

                Divider().padding(.top, 5)
                HStack(alignment: .center, spacing: 14) {
                    Image(systemName: "info.circle")
                        .font(.title3)
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 8) {
                            Text("版本資訊").font(.headline)
                            Text("Version").foregroundStyle(.secondary)
                        }
                        Text("PlanLoop v\(versionText)")
                            .font(.callout)
                            .foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 12)
                    Button(action: onOpenCloud) {
                        HStack(spacing: 10) {
                            Image(systemName: "cloud")
                                .font(.title3)
                            VStack(alignment: .leading, spacing: 2) {
                                Text("開啟 PlanLoop Cloud").fontWeight(.semibold)
                                Text("管理帳號、權限與組織")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                            Spacer(minLength: 12)
                            Image(systemName: "arrow.up.right.square")
                        }
                        .padding(.vertical, 6)
                        .frame(minWidth: 240, alignment: .leading)
                    }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier("planloop.settings.open-cloud")
                }
                .padding(.horizontal, 5)
            }
            .padding(22)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityIdentifier("planloop.settings-tab")
        .onAppear { preferences.refreshLoginItemStatus() }
        .task { await preferences.refreshNotificationAuthorization() }
    }

    private var notificationDescription: String {
        switch preferences.notificationAuthorization {
        case .notChecked: return "正在檢查系統通知狀態"
        case .notDetermined, .authorized: return "Codex 工作完成時顯示提醒"
        case .denied: return "系統通知權限已關閉，可在 macOS 設定中調整"
        case .unavailable: return "目前執行環境無法使用系統通知"
        }
    }

    private var loginItemDescription: String {
        switch preferences.loginItemStatus {
        case .enabled: return "登入 macOS 後自動啟動 PlanLoop"
        case .disabled: return "登入 macOS 後自動啟動 PlanLoop"
        case .requiresApproval: return "已註冊，等待系統設定中的使用者核准"
        case .unavailable: return "安裝並簽署 App 後才能設定"
        }
    }

    private func positionTitle(_ position: DesktopHUDPosition) -> String {
        switch position {
        case .bottomRight: return "右下角（建議）"
        case .bottomLeft: return "左下角"
        case .topRight: return "右上角"
        case .topLeft: return "左上角"
        }
    }
}

private struct DesktopPreferenceCard<Content: View>: View {
    @Environment(\.colorScheme) private var colorScheme
    let icon: String
    let title: String
    let subtitle: String
    @ViewBuilder let content: Content

    var body: some View {
        HStack(alignment: .top, spacing: 16) {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: icon)
                    .font(.system(size: 22, weight: .medium))
                    .frame(width: 28, alignment: .center)
                VStack(alignment: .leading, spacing: 4) {
                    Text(title).font(.headline)
                    Text(subtitle).font(.caption).foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
            }
            .frame(width: 198, alignment: .leading)
            content
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(17)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(cardColor, in: RoundedRectangle(cornerRadius: 13, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 13, style: .continuous)
                .strokeBorder(Color.primary.opacity(colorScheme == .dark ? 0.13 : 0.10))
        }
    }

    private var cardColor: Color {
        colorScheme == .dark ? Color.white.opacity(0.045) : Color.black.opacity(0.035)
    }
}

private struct DesktopPreferenceDetail: View {
    let title: String
    let detail: String

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.callout.weight(.semibold))
            Text(detail).font(.caption).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

private struct DesktopPreferenceToggle: View {
    let title: String
    let detail: String
    @Binding var isOn: Bool

    var body: some View {
        HStack {
            DesktopPreferenceDetail(title: title, detail: detail)
            Spacer(minLength: 10)
            Toggle(title, isOn: $isOn)
                .labelsHidden()
                .tint(.blue)
        }
    }
}
