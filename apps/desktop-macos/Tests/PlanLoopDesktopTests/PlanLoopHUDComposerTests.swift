import AppKit
import XCTest
@testable import PlanLoopDesktop

final class PlanLoopHUDComposerTests: XCTestCase {
    func testPermissionAndFocusGate() {
        typealias Availability = PlanLoopHUDComposerAvailability
        XCTAssertEqual(Availability.resolve(enabled: false, codexFocused: true, trusted: true, busy: false), .isolated)
        XCTAssertEqual(Availability.resolve(enabled: true, codexFocused: false, trusted: true, busy: false), .needsCodex)
        XCTAssertEqual(Availability.resolve(enabled: true, codexFocused: true, trusted: false, busy: false), .needsAccessibility)
        XCTAssertEqual(Availability.resolve(enabled: true, codexFocused: true, trusted: true, busy: true), .busy)
        XCTAssertEqual(Availability.resolve(enabled: true, codexFocused: true, trusted: true, busy: false), .ready)
    }

    @MainActor
    func testSixActionsRouteToTheSuppliedPIDWithOnlyTwoSubmitActions() async {
        let board = NSPasteboard.withUniqueName()
        defer { board.releaseGlobally() }
        board.setString("clipboard fixture", forType: .string)
        var calls: [PlanLoopHUDKeyAction] = []
        let router = PlanLoopHUDComposerRouter(pasteboard: board) { action, pid, complete in
            XCTAssertEqual(pid, 314)
            calls.append(action)
            if calls.count == 6 {
                XCTAssertEqual(action, .paste)
                XCTAssertEqual(board.string(forType: .string), PlanLoopHUDComposerAction.commitAndPushPrompt)
                XCTAssertTrue(PlanLoopHUDComposerAction.commitAndPushPrompt.contains("推送前須取得"))
            }
            if calls.count == 3 {
                XCTAssertEqual(action, .pasteAndSubmit)
                XCTAssertEqual(board.string(forType: .string), "go on")
            }
            if calls.count == 4 {
                XCTAssertEqual(action, .paste)
                XCTAssertEqual(board.string(forType: .string), PlanLoopHUDComposerAction.fixUntilDonePrompt)
            }
            if calls.count == 5 {
                XCTAssertEqual(action, .paste)
                XCTAssertEqual(board.string(forType: .string), PlanLoopHUDComposerAction.fullVerificationPrompt)
            }
            complete(true)
        }
        for action in PlanLoopHUDComposerAction.allCases {
            let result = await withCheckedContinuation { continuation in
                router.perform(action, processID: 314) { continuation.resume(returning: $0) }
            }
            XCTAssertTrue(result)
        }
        XCTAssertEqual(calls, [.paste, .pasteAndSubmit, .pasteAndSubmit, .paste, .paste, .paste])
        XCTAssertEqual(PlanLoopHUDComposerAction.allCases.filter(\.submits), [.pasteAndSubmit, .continueExecution])
        XCTAssertEqual(board.string(forType: .string), "clipboard fixture")
    }

    @MainActor
    func testCommitPromptRestoresRichClipboardOnRejectionAndDoesNotOverwriteNewCopy() async {
        let board = NSPasteboard.withUniqueName()
        defer { board.releaseGlobally() }
        let item = NSPasteboardItem()
        let html = Data("<b>fixture</b>".utf8)
        item.setString("fixture", forType: .string)
        item.setData(html, forType: .html)
        XCTAssertTrue(board.writeObjects([item]))
        let rejectedContinue = PlanLoopHUDComposerRouter(pasteboard: board) { action, _, complete in
            XCTAssertEqual(action, .pasteAndSubmit)
            XCTAssertEqual(board.string(forType: .string), "go on")
            complete(false)
        }
        let continueResult = await withCheckedContinuation { continuation in
            rejectedContinue.perform(.continueExecution, processID: 314) { continuation.resume(returning: $0) }
        }
        XCTAssertFalse(continueResult)
        XCTAssertEqual(board.string(forType: .string), "fixture")
        XCTAssertEqual(board.data(forType: .html), html)

        let reject = PlanLoopHUDComposerRouter(pasteboard: board) { _, _, complete in complete(false) }
        let rejected = await withCheckedContinuation { continuation in
            reject.perform(.commitAndPush, processID: 314) { continuation.resume(returning: $0) }
        }
        XCTAssertFalse(rejected)
        XCTAssertEqual(board.string(forType: .string), "fixture")
        XCTAssertEqual(board.data(forType: .html), html)

        let newCopy = PlanLoopHUDComposerRouter(pasteboard: board) { _, _, complete in
            board.clearContents()
            board.setString("new copy", forType: .string)
            complete(true)
        }
        let restored = await withCheckedContinuation { continuation in
            newCopy.perform(.commitAndPush, processID: 314) { continuation.resume(returning: $0) }
        }
        XCTAssertFalse(restored)
        XCTAssertEqual(board.string(forType: .string), "new copy")
    }
}
