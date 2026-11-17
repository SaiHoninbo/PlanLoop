import CodexUsageStatusCore
import Foundation

/// A display projection of the credential-free quota snapshot. A missing or
/// stale observation never becomes a fabricated zero or a healthy account.
struct DesktopUsagePresentation: Equatable {
    let account: String
    let accountHeading: String
    let plan: String
    let window: String
    let remaining: String
    let remainingFraction: Double?
    let reset: String
    let resetCredits: String
    let lastSync: String
    let health: String
    let isCurrent: Bool

    init(snapshot: CodexUsageAccountQuotaSnapshot, locale: Locale = .current) {
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.dateStyle = .medium
        formatter.timeStyle = .short

        let observed = snapshot.availability == .available && snapshot.observedAt != nil
        let suffix = snapshot.availability == .unavailable ? "（最後資料）" : ""
        let hasObservation = snapshot.observedAt != nil &&
            (snapshot.availability == .available || snapshot.availability == .unavailable)
        func value(_ raw: String?) -> String {
            guard hasObservation, let raw, !raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                return "尚未取得"
            }
            return raw + suffix
        }

        account = value(snapshot.accountDisplayIdentity)
        let hasCurrentIdentity = observed && !(snapshot.accountDisplayIdentity ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        accountHeading = hasCurrentIdentity ? "Codex 帳號（目前使用中）" : "Codex 帳號"
        plan = value(snapshot.plan)
        window = value(snapshot.quotaWindowLabel)
        if hasObservation, let percentage = snapshot.rollingQuotaPercent, (0...100).contains(percentage) {
            remaining = "\(percentage)%" + suffix
            remainingFraction = observed ? Double(percentage) / 100 : nil
        } else {
            remaining = "尚未取得"
            remainingFraction = nil
        }
        reset = hasObservation ? snapshot.resetAt.map { formatter.string(from: $0) + suffix } ?? "尚未取得" : "尚未取得"
        resetCredits = hasObservation ? snapshot.resetCredits.map { "\($0) 張" + suffix } ?? "尚未取得" : "尚未取得"
        lastSync = snapshot.observedAt.map { formatter.string(from: $0) } ?? "尚未同步"
        switch snapshot.availability {
        case .available: health = observed ? "已同步" : "尚未確認"
        case .checking: health = "同步中"
        case .unavailable: health = "來源離線"
        case .notProven: health = "尚未連線"
        }
        isCurrent = observed
    }
}
