import Foundation

enum PlanLoopHUDQuotaStatus: Equatable {
    case fresh
    case checking
    case missing
    case stale
    case expired
    case offline
    case invalid

    var title: String {
        switch self {
        case .fresh: "已更新"
        case .checking: "同步中"
        case .missing: "尚無觀測"
        case .stale: "資料過期"
        case .expired: "等待重讀"
        case .offline: "來源離線"
        case .invalid: "讀取錯誤"
        }
    }
}

struct PlanLoopHUDQuotaField<Value> {
    let status: PlanLoopHUDQuotaStatus
    let value: Value?
    let observedAt: Date?
    let deadline: Date?
}

struct PlanLoopHUDQuotaPresentation {
    let account: PlanLoopHUDQuotaField<DesktopCodexQuotaV2.Account>
    let fiveHour: PlanLoopHUDQuotaField<DesktopCodexQuotaV2.Window>
    let sevenDay: PlanLoopHUDQuotaField<DesktopCodexQuotaV2.Window>
    let credits: PlanLoopHUDQuotaField<DesktopCodexQuotaV2.ResetCredits>

    init(_ state: DesktopCodexQuotaBridgeClient.State, now: Date) {
        let snapshot: DesktopCodexQuotaV2?
        let sourceStatus: PlanLoopHUDQuotaStatus
        switch state {
        case .checking: (snapshot, sourceStatus) = (nil, .checking)
        case .offline: (snapshot, sourceStatus) = (nil, .offline)
        case .invalidResponse: (snapshot, sourceStatus) = (nil, .invalid)
        case let .received(value):
            snapshot = value
            switch value.availability {
            case .available: sourceStatus = .fresh
            case .checking: sourceStatus = .checking
            case .notProven: sourceStatus = .missing
            case .unavailable: sourceStatus = .offline
            @unknown default: sourceStatus = .invalid
            }
        }

        func field<Value>(
            _ value: Value?,
            observedAt: Date?,
            deadline: Date? = nil,
            sourceStatus: PlanLoopHUDQuotaStatus
        ) -> PlanLoopHUDQuotaField<Value> {
            let status: PlanLoopHUDQuotaStatus
            if sourceStatus != .fresh {
                status = sourceStatus
            } else if let observedAt {
                if observedAt > now {
                    status = .invalid
                } else if let deadline, deadline <= now {
                    status = .expired
                } else if !DesktopQuotaV2Presentation.fresh(observedAt, now: now) {
                    status = .stale
                } else {
                    status = value == nil ? .missing : .fresh
                }
            } else {
                status = .missing
            }
            return .init(
                status: status, value: status == .fresh ? value : nil,
                observedAt: observedAt, deadline: deadline,
            )
        }

        let accountField = field(
            DesktopQuotaV2Presentation.account(snapshot, now: now),
            observedAt: snapshot?.account?.observedAt,
            sourceStatus: sourceStatus,
        )
        account = accountField
        let fiveHour = snapshot?.fiveHour
        let sevenDay = snapshot?.sevenDay
        let credits = snapshot?.resetCredits
        self.fiveHour = field(
            DesktopQuotaV2Presentation.window(fiveHour, in: snapshot, now: now),
            observedAt: fiveHour?.observedAt, deadline: fiveHour?.resetsAt, sourceStatus: accountField.status,
        )
        self.sevenDay = field(
            DesktopQuotaV2Presentation.window(sevenDay, in: snapshot, now: now),
            observedAt: sevenDay?.observedAt, deadline: sevenDay?.resetsAt, sourceStatus: accountField.status,
        )
        self.credits = field(
            DesktopQuotaV2Presentation.credits(snapshot, now: now),
            observedAt: credits?.observedAt, deadline: credits?.earliestExpiry, sourceStatus: accountField.status,
        )
    }

    static func countdown(to deadline: Date, now: Date) -> String? {
        let duration = deadline.timeIntervalSince(now)
        guard duration.isFinite, duration > 0 else { return nil }
        let seconds = Int(min(duration.rounded(.up), Double(Int32.max)))
        if seconds >= 86_400 { return "\(seconds / 86_400) 天 \(seconds % 86_400 / 3_600) 小時" }
        if seconds >= 3_600 { return "\(seconds / 3_600) 小時 \(seconds % 3_600 / 60) 分" }
        if seconds >= 60 { return "\(seconds / 60) 分 \(seconds % 60) 秒" }
        return "\(seconds) 秒"
    }
}
