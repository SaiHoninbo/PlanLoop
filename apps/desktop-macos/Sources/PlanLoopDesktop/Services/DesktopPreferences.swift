import Combine
import Foundation
import ServiceManagement

enum DesktopAppearance: String, CaseIterable, Identifiable {
    case system
    case dark
    case light

    var id: String { rawValue }

    var title: String {
        switch self {
        case .system: return "跟隨系統"
        case .dark: return "深色"
        case .light: return "淺色"
        }
    }

    static func resolvedSystemAppearance(isDark: Bool) -> Self {
        isDark ? .dark : .light
    }
}

protocol DesktopPreferenceStorage {
    func object(forKey key: String) -> Any?
    func set(_ value: Any?, forKey key: String)
}

extension UserDefaults: DesktopPreferenceStorage {}

enum DesktopLoginItemStatus: Equatable {
    case enabled
    case disabled
    case requiresApproval
    case unavailable

    var isRegistered: Bool {
        self == .enabled || self == .requiresApproval
    }
}

@MainActor
protocol DesktopLoginItemManaging {
    var status: DesktopLoginItemStatus { get }
    func setEnabled(_ enabled: Bool) throws
    func openSystemSettings()
}

/// ServiceManagement controls only the Desktop app's own login item.
/// A disposable app bundle cannot become a persistent login target.
@MainActor
struct SystemDesktopLoginItemManager: DesktopLoginItemManaging {
    private var isPersistentAppBundle: Bool {
        let bundleURL = Bundle.main.bundleURL.standardizedFileURL.resolvingSymlinksInPath()
        let path = bundleURL.path
        return bundleURL.pathExtension == "app"
            && !path.hasPrefix("/private/tmp/")
            && !path.hasPrefix("/tmp/")
            && !path.hasPrefix("/private/var/folders/")
    }

    var status: DesktopLoginItemStatus {
        guard isPersistentAppBundle else { return .unavailable }
        switch SMAppService.mainApp.status {
        case .enabled: return .enabled
        case .notRegistered: return .disabled
        case .requiresApproval: return .requiresApproval
        case .notFound: return .unavailable
        @unknown default: return .unavailable
        }
    }

    func setEnabled(_ enabled: Bool) throws {
        guard isPersistentAppBundle else { throw DesktopLoginItemError.temporaryBundle }
        let service = SMAppService.mainApp
        switch (enabled, service.status) {
        case (true, .enabled), (true, .requiresApproval), (false, .notRegistered):
            return
        case (true, _):
            try service.register()
        case (false, _):
            try service.unregister()
        }
    }

    func openSystemSettings() {
        SMAppService.openSystemSettingsLoginItems()
    }
}

enum DesktopLoginItemError: LocalizedError {
    case temporaryBundle

    var errorDescription: String? {
        switch self {
        case .temporaryBundle: return "安裝 PlanLoop 後才能設定開機自動啟動。"
        }
    }
}

@MainActor
final class DesktopPreferences: ObservableObject {
    private enum Key {
        static let appearance = "planloop.desktop.preference.appearance"
        static let reduceMotion = "planloop.desktop.preference.reduce-motion"
        static let notifications = "planloop.desktop.preference.notifications"
    }

    @Published private(set) var appearance: DesktopAppearance
    @Published private(set) var reduceMotion: Bool
    @Published private(set) var loginItemStatus: DesktopLoginItemStatus
    @Published private(set) var loginItemError: String?
    @Published private(set) var notificationsEnabled: Bool
    @Published private(set) var notificationAuthorization: DesktopNotificationAuthorization = .notChecked
    @Published private(set) var notificationError: String?
    @Published private(set) var isUpdatingNotifications = false

    private let storage: any DesktopPreferenceStorage
    private let loginItemManager: any DesktopLoginItemManaging
    private let notificationCenter: any DesktopNotificationCenterManaging
    private var notificationRequestGeneration = 0

    init(
        storage: any DesktopPreferenceStorage = UserDefaults.standard,
        loginItemManager: (any DesktopLoginItemManaging)? = nil,
        notificationCenter: (any DesktopNotificationCenterManaging)? = nil,
    ) {
        let loginItemManager = loginItemManager ?? SystemDesktopLoginItemManager()
        self.storage = storage
        self.loginItemManager = loginItemManager
        self.notificationCenter = notificationCenter ?? SystemDesktopNotificationCenter()
        if let savedAppearance = storage.object(forKey: Key.appearance) as? String {
            self.appearance = DesktopAppearance(rawValue: savedAppearance) ?? .system
        } else {
            // The approved Desktop design is dark by default; an explicit
            // user preference can still follow macOS or select light mode.
            self.appearance = .dark
        }
        self.reduceMotion = (storage.object(forKey: Key.reduceMotion) as? Bool) ?? false
        self.notificationsEnabled = (storage.object(forKey: Key.notifications) as? Bool) ?? false
        self.loginItemStatus = loginItemManager.status
    }

    func setAppearance(_ value: DesktopAppearance) {
        guard appearance != value else { return }
        appearance = value
        storage.set(value.rawValue, forKey: Key.appearance)
    }

    func setReduceMotion(_ value: Bool) {
        guard reduceMotion != value else { return }
        reduceMotion = value
        storage.set(value, forKey: Key.reduceMotion)
    }

    func refreshLoginItemStatus() {
        loginItemStatus = loginItemManager.status
    }

    func setLaunchAtLogin(_ enabled: Bool) {
        loginItemError = nil
        do {
            try loginItemManager.setEnabled(enabled)
        } catch {
            loginItemError = error.localizedDescription
        }
        // Read back the system state. Never show the requested value as a
        // success when registration or user approval did not complete.
        refreshLoginItemStatus()
    }

    func openLoginItemSettings() {
        loginItemManager.openSystemSettings()
    }

    /// Reads the system setting without requesting permission. This is safe
    /// to call on startup or when the app returns from System Settings.
    func refreshNotificationAuthorization() async {
        notificationAuthorization = await notificationCenter.authorizationStatus()
    }

    /// Only this explicit user action may ask macOS for notification access.
    func setNotificationsEnabled(_ enabled: Bool) async {
        notificationRequestGeneration += 1
        let generation = notificationRequestGeneration
        notificationError = nil
        if !enabled {
            notificationsEnabled = false
            storage.set(false, forKey: Key.notifications)
            isUpdatingNotifications = false
            return
        }

        isUpdatingNotifications = true
        defer {
            if generation == notificationRequestGeneration { isUpdatingNotifications = false }
        }
        let current = await notificationCenter.authorizationStatus()
        guard generation == notificationRequestGeneration else { return }
        notificationAuthorization = current
        if current == .notDetermined {
            do {
                try await notificationCenter.requestAuthorization()
            } catch {
                guard generation == notificationRequestGeneration else { return }
                notificationError = error.localizedDescription
                notificationAuthorization = await notificationCenter.authorizationStatus()
                return
            }
            guard generation == notificationRequestGeneration else { return }
            notificationAuthorization = await notificationCenter.authorizationStatus()
            guard generation == notificationRequestGeneration else { return }
        }

        guard notificationAuthorization == .authorized else {
            notificationsEnabled = false
            storage.set(false, forKey: Key.notifications)
            if notificationAuthorization == .denied {
                notificationError = "通知權限已關閉，請在 macOS 系統設定中允許。"
            } else if notificationAuthorization == .unavailable {
                notificationError = "此執行環境無法使用系統通知。"
            }
            return
        }
        notificationsEnabled = true
        storage.set(true, forKey: Key.notifications)
    }

    /// Rechecks the OS permission immediately before publishing. A revoked
    /// permission or a disabled preference always keeps the path closed.
    func notifySessionCompleted(_ session: DesktopCompletedSessionNotice) async {
        guard notificationsEnabled else { return }
        let current = await notificationCenter.authorizationStatus()
        notificationAuthorization = current
        guard notificationsEnabled, current == .authorized else { return }
        do {
            try await notificationCenter.postSessionCompletion(session)
        } catch {
            notificationError = "無法顯示完成通知：\(error.localizedDescription)"
            notificationAuthorization = await notificationCenter.authorizationStatus()
        }
    }
}
