import CodexUsageStatusCore
import Foundation
import Testing
@testable import PlanLoopDesktop

@MainActor
@Suite
struct DesktopSessionNotificationsTests {
    @Test
    func permissionIsRequestedOnlyByExplicitEnableAndDeniedIsNotShownAsEnabled() async {
        let center = FakeDesktopNotificationCenter(status: .notDetermined)
        center.statusAfterRequest = .denied
        let preferences = DesktopPreferences(
            storage: NotificationTestStorage(),
            loginItemManager: NotificationTestLoginItemManager(),
            notificationCenter: center,
        )

        #expect(center.requestCount == 0)
        await preferences.refreshNotificationAuthorization()
        #expect(center.requestCount == 0)
        #expect(preferences.notificationAuthorization == .notDetermined)

        await preferences.setNotificationsEnabled(true)
        #expect(center.requestCount == 1)
        #expect(preferences.notificationAuthorization == .denied)
        #expect(!preferences.notificationsEnabled)
        #expect(preferences.notificationError != nil)
    }

    @Test
    func requestFailureDoesNotEnableNotifications() async {
        let center = FakeDesktopNotificationCenter(status: .notDetermined)
        center.requestFailure = true
        let preferences = DesktopPreferences(
            storage: NotificationTestStorage(),
            loginItemManager: NotificationTestLoginItemManager(),
            notificationCenter: center,
        )

        await preferences.setNotificationsEnabled(true)
        #expect(center.requestCount == 1)
        #expect(!preferences.notificationsEnabled)
        #expect(preferences.notificationError != nil)
    }

    @Test
    func onlyObservedActiveToCompletedNotifiesOnce() async {
        let center = FakeDesktopNotificationCenter(status: .authorized)
        let preferences = makePreferences(center: center)
        await preferences.setNotificationsEnabled(true)
        let notifications = DesktopSessionNotifications(preferences: preferences)

        // Existing completed records are a baseline, not new events.
        notifications.consume(snapshot([
            session(id: "old|turn", state: "已完成", completed: true),
            session(id: "current|turn", name: "目前工作", state: "執行中"),
        ]))
        notifications.consume(snapshot([
            session(id: "old|turn", state: "已完成", completed: true),
            session(id: "current|turn", name: "目前工作", state: "已完成", completed: true),
        ]))
        await settleTasks()
        #expect(center.notices == [DesktopCompletedSessionNotice(sessionID: "current|turn", displayName: "目前工作")])

        notifications.consume(snapshot([
            session(id: "current|turn", name: "目前工作", state: "已完成", completed: true),
        ]))
        await settleTasks()
        #expect(center.notices.count == 1)
    }

    @Test
    func offlineAndFailedStatesNeverBecomeCompletionAlerts() async {
        let center = FakeDesktopNotificationCenter(status: .authorized)
        let preferences = makePreferences(center: center)
        await preferences.setNotificationsEnabled(true)
        let notifications = DesktopSessionNotifications(preferences: preferences)

        notifications.consume(snapshot([session(id: "first", state: "等待中")]))
        notifications.consume(snapshot([], availability: .unavailable))
        notifications.consume(snapshot([session(id: "first", state: "已完成", completed: true)]))
        notifications.consume(snapshot([session(id: "second", state: "工具執行中")]))
        notifications.consume(snapshot([session(id: "second", state: "失敗", completed: true)]))
        notifications.consume(snapshot([session(id: "third", state: "執行中")]))
        // A completion string without terminal time is not sufficient proof.
        notifications.consume(snapshot([session(id: "third", state: "已完成", completed: false)]))
        await settleTasks()
        #expect(center.notices.isEmpty)
    }

    @Test
    func disablingAndRevokedPermissionKeepNotificationsClosed() async {
        let center = FakeDesktopNotificationCenter(status: .authorized)
        let preferences = makePreferences(center: center)
        await preferences.setNotificationsEnabled(true)
        let notifications = DesktopSessionNotifications(preferences: preferences)
        notifications.consume(snapshot([session(id: "off", state: "執行中")]))
        await preferences.setNotificationsEnabled(false)
        notifications.consume(snapshot([session(id: "off", state: "已完成", completed: true)]))
        await preferences.setNotificationsEnabled(true)
        notifications.consume(snapshot([session(id: "off", state: "已完成", completed: true)]))
        await settleTasks()
        #expect(center.notices.isEmpty)

        notifications.consume(snapshot([session(id: "revoked", state: "執行中")]))
        center.status = .denied
        notifications.consume(snapshot([session(id: "revoked", state: "已完成", completed: true)]))
        await settleTasks()
        #expect(center.notices.isEmpty)
        #expect(preferences.notificationAuthorization == .denied)
    }

    @Test
    func duplicateIdentityAndUntrustedNotificationTextAreBounded() async {
        let center = FakeDesktopNotificationCenter(status: .authorized)
        let preferences = makePreferences(center: center)
        await preferences.setNotificationsEnabled(true)
        let notifications = DesktopSessionNotifications(preferences: preferences)

        notifications.consume(snapshot([session(id: "duplicate", state: "執行中")]))
        notifications.consume(snapshot([
            session(id: "duplicate", state: "已完成", completed: true),
            session(id: "duplicate", state: "已完成", completed: true),
        ]))
        await settleTasks()
        #expect(center.notices.isEmpty)

        let notice = DesktopCompletedSessionNotice(
            sessionID: "thread|turn",
            displayName: "  first\n\u{0000}second  ",
        )
        #expect(notice.body == "firstsecond 已完成。")
        #expect(DesktopCompletedSessionNotice(sessionID: "x", displayName: String(repeating: "a", count: 200)).body.count <= 105)
    }

    private func makePreferences(center: FakeDesktopNotificationCenter) -> DesktopPreferences {
        DesktopPreferences(
            storage: NotificationTestStorage(),
            loginItemManager: NotificationTestLoginItemManager(),
            notificationCenter: center,
        )
    }

    private func snapshot(
        _ sessions: [CodexUsageSessionProjection],
        availability: CodexUsageProjectionAvailability = .available,
    ) -> CodexUsageProjectionSnapshot {
        CodexUsageProjectionSnapshot(
            availability: availability,
            trackedSessions: sessions,
            lastObservedAt: Date(timeIntervalSince1970: 1_000),
            tokenRateRetentionSeconds: 180,
        )
    }

    private func session(
        id: String,
        name: String? = nil,
        state: String,
        completed: Bool = false,
    ) -> CodexUsageSessionProjection {
        CodexUsageSessionProjection(
            id: id,
            displayName: name,
            workspaceName: nil,
            state: state,
            model: nil,
            startedAt: Date(timeIntervalSince1970: 900),
            completedAt: completed ? Date(timeIntervalSince1970: 1_000) : nil,
            lastObservedAt: Date(timeIntervalSince1970: 1_000),
            currentTurnTokens: nil,
            tokenRate: nil,
            eta: nil,
        )
    }

    private func settleTasks() async {
        for _ in 0..<30 { await Task.yield() }
    }
}

@MainActor
private final class FakeDesktopNotificationCenter: DesktopNotificationCenterManaging {
    enum Failure: Error { case denied }
    var status: DesktopNotificationAuthorization
    var statusAfterRequest: DesktopNotificationAuthorization = .authorized
    var requestFailure = false
    private(set) var requestCount = 0
    private(set) var notices: [DesktopCompletedSessionNotice] = []

    init(status: DesktopNotificationAuthorization) { self.status = status }
    func authorizationStatus() async -> DesktopNotificationAuthorization { status }
    func requestAuthorization() async throws {
        requestCount += 1
        if requestFailure { throw Failure.denied }
        status = statusAfterRequest
    }
    func postSessionCompletion(_ session: DesktopCompletedSessionNotice) async throws { notices.append(session) }
}

@MainActor
private final class NotificationTestLoginItemManager: DesktopLoginItemManaging {
    var status: DesktopLoginItemStatus { .disabled }
    func setEnabled(_ enabled: Bool) throws {}
    func openSystemSettings() {}
}

private final class NotificationTestStorage: DesktopPreferenceStorage {
    private var values: [String: Any] = [:]
    func object(forKey key: String) -> Any? { values[key] }
    func set(_ value: Any?, forKey key: String) { values[key] = value }
}
