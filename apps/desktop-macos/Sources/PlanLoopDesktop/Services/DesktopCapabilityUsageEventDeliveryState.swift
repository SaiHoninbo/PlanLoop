import Foundation

/// Runtime state for the Desktop -> Cloud capability usage event handoff.
///
/// A terminal Companion result is not a Cloud receipt. The state therefore
/// keeps submission in flight, Cloud acceptance, failure, and a future
/// independently verified durable readback as separate outcomes.
enum DesktopCapabilityUsageEventDeliveryState: Equatable, Sendable {
    case notSubmitted
    case submitting(requestId: String)
    case cloudAccepted(requestId: String)
    case submissionFailed(requestId: String)
    case independentlyReadBack(requestId: String)

    var summary: String {
        switch self {
        case .notSubmitted:
            return "尚未送出"
        case .submitting:
            return "正在送出，尚未取得 Cloud 回執"
        case .cloudAccepted:
            return "Cloud 已接受，尚待獨立持久化讀回"
        case .submissionFailed:
            return "送出失敗，未證明已保存"
        case .independentlyReadBack:
            return "已獨立讀回證明保存"
        }
    }
}
