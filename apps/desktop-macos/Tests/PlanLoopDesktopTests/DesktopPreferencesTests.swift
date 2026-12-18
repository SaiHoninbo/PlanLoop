import AppKit
import Foundation
import Testing
@testable import PlanLoopDesktop

@MainActor
@Suite
struct DesktopPreferencesTests {
    @Test
    func newInstallDefaultsToDarkWithoutWritingAUserPreference() {
        let storage = MemoryPreferenceStorage()
        let preferences = DesktopPreferences(storage: storage, loginItemManager: FakeLoginItemManager(status: .disabled))
        #expect(preferences.appearance == .dark)
        #expect(storage.writes.isEmpty)
    }

    @Test
    func defaultsDoNotWriteAndInvalidAppearanceFallsBackToSystem() {
        let storage = MemoryPreferenceStorage(values: [
            "planloop.desktop.preference.appearance": "unknown-value",
        ])
        let login = FakeLoginItemManager(status: .disabled)
        let preferences = DesktopPreferences(storage: storage, loginItemManager: login)

        #expect(preferences.appearance == .system)
        #expect(!preferences.reduceMotion)
        #expect(preferences.loginItemStatus == .disabled)
        #expect(storage.writes.isEmpty)
        #expect(login.requests.isEmpty)
    }

    @Test
    func userChoicesPersistAndAreRestored() {
        let storage = MemoryPreferenceStorage()
        let login = FakeLoginItemManager(status: .disabled)
        let preferences = DesktopPreferences(storage: storage, loginItemManager: login)

        preferences.setAppearance(.light)
        preferences.setReduceMotion(true)
        let restored = DesktopPreferences(storage: storage, loginItemManager: login)

        #expect(restored.appearance == .light)
        #expect(restored.reduceMotion)
        #expect(storage.writes.count == 2)
        #expect(DesktopAppearance.resolvedSystemAppearance(isDark: true) == .dark)
        #expect(DesktopAppearance.resolvedSystemAppearance(isDark: false) == .light)
    }

    @Test
    func launchAtLoginUsesReadbackAndDoesNotInventSuccess() {
        let storage = MemoryPreferenceStorage()
        let login = FakeLoginItemManager(status: .disabled)
        let preferences = DesktopPreferences(storage: storage, loginItemManager: login)

        login.nextStatus = .requiresApproval
        preferences.setLaunchAtLogin(true)
        #expect(login.requests == [true])
        #expect(preferences.loginItemStatus == .requiresApproval)
        #expect(preferences.loginItemError == nil)

        login.shouldFail = true
        preferences.setLaunchAtLogin(false)
        #expect(login.requests == [true, false])
        #expect(preferences.loginItemStatus == .requiresApproval)
        #expect(preferences.loginItemError != nil)
    }

    @Test
    func systemSettingsAreOpenedOnlyOnAnExplicitCall() {
        let login = FakeLoginItemManager(status: .requiresApproval)
        let preferences = DesktopPreferences(storage: MemoryPreferenceStorage(), loginItemManager: login)

        #expect(login.settingsOpenCount == 0)
        preferences.openLoginItemSettings()
        #expect(login.settingsOpenCount == 1)

        login.status = .enabled
        preferences.refreshLoginItemStatus()
        #expect(preferences.loginItemStatus == .enabled)
    }

    @Test
    func appActivationRefreshesTheReadOnlyLoginItemStatus() {
        let login = FakeLoginItemManager(status: .requiresApproval)
        let preferences = DesktopPreferences(storage: MemoryPreferenceStorage(), loginItemManager: login)
        let appDelegate = AppDelegate()
        appDelegate.onDidBecomeActive = { preferences.refreshLoginItemStatus() }

        login.status = .enabled
        appDelegate.applicationDidBecomeActive(Notification(name: NSApplication.didBecomeActiveNotification))

        #expect(preferences.loginItemStatus == .enabled)
        #expect(login.requests.isEmpty)
    }
}

private final class MemoryPreferenceStorage: DesktopPreferenceStorage {
    private var values: [String: Any]
    private(set) var writes: [String] = []

    init(values: [String: Any] = [:]) {
        self.values = values
    }

    func object(forKey key: String) -> Any? { values[key] }

    func set(_ value: Any?, forKey key: String) {
        values[key] = value
        writes.append(key)
    }
}

@MainActor
private final class FakeLoginItemManager: DesktopLoginItemManaging {
    enum Failure: Error { case denied }

    var status: DesktopLoginItemStatus
    var nextStatus: DesktopLoginItemStatus?
    var shouldFail = false
    private(set) var requests: [Bool] = []
    private(set) var settingsOpenCount = 0

    init(status: DesktopLoginItemStatus) { self.status = status }

    func setEnabled(_ enabled: Bool) throws {
        requests.append(enabled)
        if shouldFail { throw Failure.denied }
        status = nextStatus ?? (enabled ? .enabled : .disabled)
    }

    func openSystemSettings() { settingsOpenCount += 1 }
}
