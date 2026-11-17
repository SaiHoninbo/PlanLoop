import CodexUsageStatusCore
import Combine
import CryptoKit
import Foundation
import UserNotifications

enum DesktopNotificationAuthorization: Equatable {
    case notChecked
    case notDetermined
    case authorized
    case denied
    case unavailable
}

struct DesktopCompletedSessionNotice: Equatable, Sendable {
    let sessionID: String
    let displayName: String?

    /// Session names come from observed local data and are display text only.
    /// Keep notification content short and omit paths, IDs and control chars.
    var body: String {
        guard let displayName else { return "Codex 工作階段已完成。" }
        let clean = String(displayName.unicodeScalars.filter {
            !CharacterSet.controlCharacters.contains($0)
        })
        .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return "Codex 工作階段已完成。" }
        return "\(String(clean.prefix(100))) 已完成。"
    }
}

@MainActor
protocol DesktopNotificationCenterManaging {
    func authorizationStatus() async -> DesktopNotificationAuthorization
    func requestAuthorization() async throws
    func postSessionCompletion(_ session: DesktopCompletedSessionNotice) async throws
}

/// A thin adapter. Merely constructing it or reading status never asks for
/// permission; macOS receives a request only after the user enables alerts.
@MainActor
struct SystemDesktopNotificationCenter: DesktopNotificationCenterManaging {
    private var canUseNotifications: Bool {
        Bundle.main.bundleURL.pathExtension == "app" && Bundle.main.bundleIdentifier != nil
    }

    func authorizationStatus() async -> DesktopNotificationAuthorization {
        guard canUseNotifications else { return .unavailable }
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        switch settings.authorizationStatus {
        case .notDetermined: return .notDetermined
        case .denied: return .denied
        case .authorized, .provisional, .ephemeral:
            // macOS can keep general authorization while the user disables
            // alerts for this app. Do not report visible notifications as
            // enabled in that state.
            switch settings.alertSetting {
            case .enabled: return .authorized
            case .disabled: return .denied
            case .notSupported: return .unavailable
            @unknown default: return .unavailable
            }
        @unknown default: return .unavailable
        }
    }

    func requestAuthorization() async throws {
        guard canUseNotifications else { throw DesktopNotificationError.unavailable }
        _ = try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
    }

    func postSessionCompletion(_ session: DesktopCompletedSessionNotice) async throws {
        guard canUseNotifications else { throw DesktopNotificationError.unavailable }
        let content = UNMutableNotificationContent()
        content.title = "Codex 工作已完成"
        content.body = session.body
        let digest = SHA256.hash(data: Data(session.sessionID.utf8))
            .map { String(format: "%02x", $0) }.joined()
        let request = UNNotificationRequest(
            identifier: "planloop.codex.completion.\(digest)",
            content: content,
            trigger: nil,
        )
        try await UNUserNotificationCenter.current().add(request)
    }
}

enum DesktopNotificationError: LocalizedError {
    case unavailable

    var errorDescription: String? {
        switch self {
        case .unavailable: return "此執行環境無法使用系統通知。"
        }
    }
}

/// Observes the existing Codex provider, not MCP tool activity. Each session
/// ID includes its Codex thread and turn. The first available snapshot is a
/// baseline: old completed sessions never generate notifications at startup.
@MainActor
final class DesktopSessionNotifications {
    private enum State: Equatable {
        case active
        case completed
        case other
    }

    private let preferences: DesktopPreferences
    private var subscription: AnyCancellable?
    private var previousStates: [String: State] = [:]
    private var hasBaseline = false
    private var handledCompletedIDs: Set<String> = []
    private var handledOrder: [String] = []
    private let maxRememberedIDs = 1024

    init(preferences: DesktopPreferences) {
        self.preferences = preferences
    }

    func startObserving(_ provider: CodexUsageProjectionProvider) {
        guard subscription == nil else { return }
        subscription = provider.$snapshot.sink { [weak self] snapshot in
            self?.consume(snapshot)
        }
        Task { [weak preferences] in
            await preferences?.refreshNotificationAuthorization()
        }
    }

    func stop() {
        subscription?.cancel()
        subscription = nil
        previousStates.removeAll()
        hasBaseline = false
    }

    func consume(_ snapshot: CodexUsageProjectionSnapshot) {
        guard snapshot.availability == .available else {
            // An offline interval can hide a transition. Require a fresh
            // active observation before reporting a later completion.
            previousStates.removeAll()
            hasBaseline = false
            return
        }

        var current: [String: State] = [:]
        var duplicatedIDs = Set<String>()
        for session in snapshot.trackedSessions {
            guard !session.id.isEmpty else { continue }
            if current[session.id] != nil { duplicatedIDs.insert(session.id) }
            current[session.id] = Self.state(of: session)
        }
        for id in duplicatedIDs { current.removeValue(forKey: id) }

        if hasBaseline {
            for session in snapshot.trackedSessions {
                let id = session.id
                guard current[id] == .completed,
                      previousStates[id] == .active,
                      !handledCompletedIDs.contains(id) else { continue }
                rememberCompletion(id)
                guard preferences.notificationsEnabled,
                      preferences.notificationAuthorization == .authorized else { continue }
                let notice = DesktopCompletedSessionNotice(sessionID: id, displayName: session.displayName)
                Task { [weak preferences] in await preferences?.notifySessionCompleted(notice) }
            }
        }
        previousStates = current
        hasBaseline = true
    }

    private func rememberCompletion(_ id: String) {
        handledCompletedIDs.insert(id)
        handledOrder.append(id)
        if handledOrder.count > maxRememberedIDs {
            handledCompletedIDs.remove(handledOrder.removeFirst())
        }
    }

    private static func state(of session: CodexUsageSessionProjection) -> State {
        switch session.state {
        case "執行中", "等待中", "工具執行中": return .active
        case "已完成" where session.completedAt != nil: return .completed
        default: return .other
        }
    }
}
