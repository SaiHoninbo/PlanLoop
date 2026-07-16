import XCTest
@testable import PlanLoopDesktop

@MainActor
final class ManagedProcessTests: XCTestCase {
    func testStopIsBoundedAndIdempotent() throws {
        let managedProcess = ManagedProcess()
        try managedProcess.start(
            executableURL: URL(fileURLWithPath: "/bin/sh"),
            arguments: ["-c", "trap '' TERM; sleep 10"],
        )
        XCTAssertTrue(managedProcess.isRunning)

        let startedAt = Date()
        managedProcess.stop(timeout: 0.2)
        let elapsed = Date().timeIntervalSince(startedAt)

        XCTAssertFalse(managedProcess.isRunning)
        XCTAssertLessThan(elapsed, 2)
        managedProcess.stop(timeout: 0.2)
        XCTAssertFalse(managedProcess.isRunning)
    }
}
