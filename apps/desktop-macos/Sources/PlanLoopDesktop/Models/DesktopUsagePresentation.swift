import CodexUsageStatusCore
import Foundation

/// A live socket is not evidence that its last observation is still current.
/// The donor uses the same two-minute threshold for its stale indicator. Its
/// v1 bridge timestamp is an aggregate, so passing this check does not prove
/// an individual quota's timestamp or bind the source to the active account.
enum DesktopQuotaFreshness {
    static let maximumObservationAge: TimeInterval = 120

    static func isFresh(_ snapshot: CodexUsageAccountQuotaSnapshot, now: Date) -> Bool {
        guard snapshot.availability == .available, let observedAt = snapshot.observedAt else { return false }
        let age = now.timeIntervalSince(observedAt)
        return age >= 0 && age <= maximumObservationAge
    }
}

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

    init(snapshot: CodexUsageAccountQuotaSnapshot, locale: Locale = .current, now: Date = Date()) {
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.dateStyle = .medium
        formatter.timeStyle = .short

        let observed = DesktopQuotaFreshness.isFresh(snapshot, now: now)
        let unavailable = snapshot.observedAt == nil ? "尚未取得" : "無法確認"
        func value(_ raw: String?) -> String {
            guard observed else { return unavailable }
            guard let raw, !raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                return "尚未取得"
            }
            return raw
        }

        account = value(snapshot.accountDisplayIdentity)
        let hasSourceIdentity = observed && !(snapshot.accountDisplayIdentity ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        // The v1 bridge contains a display identity but no independently
        // verifiable binding to the active Codex account.
        accountHeading = hasSourceIdentity ? "Codex 來源帳號（未核對）" : "Codex 帳號"
        plan = value(snapshot.plan)
        window = value(snapshot.quotaWindowLabel)
        let quotaBeforeReset = snapshot.resetAt.map { $0 > now } ?? true
        if observed, quotaBeforeReset, let percentage = snapshot.rollingQuotaPercent, (0...100).contains(percentage) {
            remaining = "\(percentage)%"
            remainingFraction = Double(percentage) / 100
        } else {
            remaining = observed && quotaBeforeReset ? "尚未取得" : unavailable
            remainingFraction = nil
        }
        reset = observed && quotaBeforeReset ? snapshot.resetAt.map { formatter.string(from: $0) } ?? "尚未取得" : unavailable
        let creditsBeforeExpiry = snapshot.resetCreditExpiry.map { $0 > now } ?? true
        resetCredits = observed && creditsBeforeExpiry ? snapshot.resetCredits.map { "\($0) 張" } ?? "尚未取得" : unavailable
        lastSync = snapshot.observedAt.map { formatter.string(from: $0) } ?? "尚未同步"
        switch snapshot.availability {
        case .available: health = observed ? "帳號未核對" : snapshot.observedAt == nil ? "尚未確認" : "資料時間無法確認"
        case .checking: health = "同步中"
        case .unavailable: health = "來源離線"
        case .notProven: health = "尚未連線"
        }
        // No independent identity comparison is available in the v1 bridge.
        isCurrent = false
    }
}
