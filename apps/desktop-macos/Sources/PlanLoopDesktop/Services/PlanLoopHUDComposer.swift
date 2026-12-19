import AppKit
import ApplicationServices

enum PlanLoopHUDComposerAction: String, CaseIterable {
    case paste
    case pasteAndSubmit
    case continueExecution
    case fixUntilDone
    case fullVerification
    case commitAndPush

    var coreAction: PlanLoopHUDKeyAction? {
        switch self {
        case .paste: .paste
        case .pasteAndSubmit: .pasteAndSubmit
        case .continueExecution: nil
        case .fixUntilDone, .fullVerification: nil
        case .commitAndPush: nil
        }
    }

    var title: String {
        switch self {
        case .continueExecution: "繼續執行"
        case .commitAndPush: "提交並推送"
        case .fixUntilDone: "修復至完成"
        case .fullVerification: "完整驗證"
        default: coreAction?.title ?? rawValue
        }
    }

    var systemImage: String {
        switch self {
        case .continueExecution: "arrow.clockwise"
        case .commitAndPush: "arrow.up.circle.fill"
        case .fixUntilDone: "checkmark.circle"
        case .fullVerification: "checkmark.shield"
        default: coreAction?.systemImage ?? "arrow.up.circle.fill"
        }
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

    static let fixUntilDonePrompt = """
        請沿用目前 Goal 與驗收契約，完成所有合法且已就緒的工作。從第一個失敗邊界修復，只重驗受影響範圍並重用仍有效的證據；局部阻塞時繼續其他已就緒工作。不得降低安全或授權要求。
        """
    static let fullVerificationPrompt = """
        請依目前 Repo 的正式驗收契約完成完整驗證。重用來源未變的有效證據，只重驗變更影響；每項結果須有實際執行證據，未執行項目不得標記為通過。回報完整驗收狀態與第一個剩餘阻塞。
        """
    static let commitAndPushPrompt = """
        請檢查目前 Repo、分支、working tree、diff、驗證狀態與敏感內容風險。若變更安全、驗證充分，且符合此工作線的授權，建立適當的 commit。推送前須取得此工作線要求的明確授權，且只推送到既有 upstream。若 Repo、分支、遠端或範圍不符，或涉及秘密外洩或破壞性 Git 操作，請停止並回報。
        """
    static let continuePrompt = "go on"
}

@MainActor
struct PlanLoopHUDComposerRouter {
    typealias CoreRoute = (PlanLoopHUDKeyAction, pid_t, @escaping (Bool) -> Void) -> Void

    private let pasteboard: NSPasteboard
    private let route: CoreRoute

    init(
        pasteboard: NSPasteboard = .general,
        route: @escaping CoreRoute = { action, pid, completion in
            PlanLoopHUDKeyRouter.perform(action, processID: pid, completion: completion)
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
        if action == .continueExecution {
            performTemporaryText(
                PlanLoopHUDComposerAction.continuePrompt,
                through: .pasteAndSubmit,
                processID: processID,
                // Wait for the paste before restoring the user's pasteboard.
                settle: 0.03,
                completion: completion,
            )
            return
        }
        if action == .commitAndPush {
            performTemporaryText(
                PlanLoopHUDComposerAction.commitAndPushPrompt,
                through: .paste,
                processID: processID,
                settle: 0.18,
                completion: completion,
            )
            return
        }
        if action == .fixUntilDone {
            performTemporaryText(
                PlanLoopHUDComposerAction.fixUntilDonePrompt,
                through: .paste,
                processID: processID,
                settle: 0.18,
                completion: completion,
            )
            return
        }
        if action == .fullVerification {
            performTemporaryText(
                PlanLoopHUDComposerAction.fullVerificationPrompt,
                through: .paste,
                processID: processID,
                settle: 0.18,
                completion: completion,
            )
            return
        }
        guard let coreAction = action.coreAction else {
            completion(false)
            return
        }
        route(coreAction, processID, completion)
    }

    private func performTemporaryText(
        _ text: String,
        through coreAction: PlanLoopHUDKeyAction,
        processID: pid_t,
        settle: TimeInterval,
        completion: @escaping (Bool) -> Void
    ) {
        // Keep the user's clipboard contents and every representation while
        // seeding a guarded PlanLoop paste operation with known text.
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
        guard pasteboard.setString(text, forType: .string) else {
            if pasteboard.changeCount == clearedChangeCount, !originalItems.isEmpty {
                _ = pasteboard.writeObjects(originalItems)
            }
            completion(false)
            return
        }

        let preparedChangeCount = pasteboard.changeCount
        route(coreAction, processID) { succeeded in
            DispatchQueue.main.asyncAfter(deadline: .now() + (succeeded ? settle : 0)) {
                guard pasteboard.changeCount == preparedChangeCount,
                      pasteboard.string(forType: .string) == text else {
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
