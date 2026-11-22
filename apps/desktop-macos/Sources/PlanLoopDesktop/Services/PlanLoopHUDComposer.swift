import AppKit
import ApplicationServices
import CodexUsageStatusCore

enum PlanLoopHUDComposerAction: String, CaseIterable {
    case paste
    case pasteAndSubmit
    case continueExecution
    case fixUntilDone
    case fullVerification
    case commitAndPush

    var coreAction: CodexUsageHUDAction? {
        switch self {
        case .paste: .paste
        case .pasteAndSubmit: .pasteAndSubmit
        case .continueExecution: .continueExecution
        case .fixUntilDone: .fixUntilDone
        case .fullVerification: .fullVerification
        case .commitAndPush: nil
        }
    }

    var title: String {
        coreAction?.title ?? "提交並推送"
    }

    var systemImage: String {
        coreAction?.systemImage ?? "arrow.up.circle.fill"
    }

    var submits: Bool {
        self == .pasteAndSubmit || self == .continueExecution
    }

    var help: String {
        switch self {
        case .paste: "將剪貼簿內容貼到前景 Codex 輸入框"
        case .pasteAndSubmit: "貼上剪貼簿內容並按一次 Return"
        case .continueExecution: "送出「go on」以繼續目前對話"
        case .fixUntilDone, .fullVerification: "貼上工作提示，供檢查後送出"
        case .commitAndPush: "貼上 Git 工作提示，供檢查後送出"
        }
    }

    static let commitAndPushPrompt = """
        請檢查目前 Repo、分支、working tree、diff、驗證狀態與敏感內容風險。若變更安全、驗證充分，且符合此工作線的授權，建立適當的 commit。推送前須取得此工作線要求的明確授權，且只推送到既有 upstream。若 Repo、分支、遠端或範圍不符，或涉及秘密外洩或破壞性 Git 操作，請停止並回報。
        """
}

@MainActor
struct PlanLoopHUDComposerRouter {
    typealias CoreRoute = (CodexUsageHUDAction, pid_t, @escaping (Bool) -> Void) -> Void

    private let pasteboard: NSPasteboard
    private let route: CoreRoute

    init(
        pasteboard: NSPasteboard = .general,
        route: @escaping CoreRoute = { action, pid, completion in
            CodexUsageHUDActionRouter.perform(action, processID: pid, completion: completion)
        }
    ) {
        self.pasteboard = pasteboard
        self.route = route
    }

    func perform(
        _ action: PlanLoopHUDComposerAction,
        processID: pid_t,
        completion: @escaping (Bool) -> Void
    ) {
        if let coreAction = action.coreAction {
            route(coreAction, processID, completion)
            return
        }
        // The pinned Core exposes the guarded paste-only route. Keep a copy
        // of every clipboard representation, including images and rich text.
        let originalChangeCount = pasteboard.changeCount
        var originalItems: [NSPasteboardItem] = []
        for item in pasteboard.pasteboardItems ?? [] {
            let copy = NSPasteboardItem()
            for type in item.types {
                guard let data = item.data(forType: type), copy.setData(data, forType: type) else {
                    completion(false)
                    return
                }
            }
            originalItems.append(copy)
        }
        guard pasteboard.changeCount == originalChangeCount else {
            completion(false)
            return
        }

        let clearedChangeCount = pasteboard.clearContents()
        guard pasteboard.setString(PlanLoopHUDComposerAction.commitAndPushPrompt, forType: .string) else {
            if pasteboard.changeCount == clearedChangeCount, !originalItems.isEmpty {
                _ = pasteboard.writeObjects(originalItems)
            }
            completion(false)
            return
        }

        let preparedChangeCount = pasteboard.changeCount
        route(.paste, processID) { succeeded in
            // Core reports the key dispatch. Give Codex time to consume the
            // clipboard before restoring it, and preserve any newer copy.
            DispatchQueue.main.asyncAfter(deadline: .now() + (succeeded ? 0.18 : 0)) {
                guard pasteboard.changeCount == preparedChangeCount,
                      pasteboard.string(forType: .string) == PlanLoopHUDComposerAction.commitAndPushPrompt else {
                    completion(false)
                    return
                }
                pasteboard.clearContents()
                let restored = originalItems.isEmpty || pasteboard.writeObjects(originalItems)
                completion(succeeded && restored)
            }
        }
    }
}

enum PlanLoopHUDComposerAvailability: Equatable {
    case isolated
    case needsCodex
    case needsAccessibility
    case busy
    case ready

    static func resolve(enabled: Bool, codexFocused: Bool, trusted: Bool, busy: Bool) -> Self {
        guard enabled else { return .isolated }
        if busy { return .busy }
        guard codexFocused else { return .needsCodex }
        return trusted ? .ready : .needsAccessibility
    }
}
