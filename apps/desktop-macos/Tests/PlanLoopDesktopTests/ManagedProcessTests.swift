import Foundation
import Testing
@testable import PlanLoopDesktop

@MainActor
private final class ManagedProcessCallbackRecorder {
    var outputs: [String] = []
    var exitStatuses: [Int32] = []
}

@MainActor
@Suite
struct ManagedProcessTests {
    @Test
    func stopIsBoundedAndIdempotent() throws {
        let managedProcess = ManagedProcess()
        try managedProcess.start(
            executableURL: URL(fileURLWithPath: "/bin/sh"),
            arguments: ["-c", "trap '' TERM; sleep 10"],
        )
        #expect(managedProcess.isRunning)

        let startedAt = Date()
        managedProcess.stop(timeout: 0.2)
        let elapsed = Date().timeIntervalSince(startedAt)

        #expect(!managedProcess.isRunning)
        #expect(elapsed < 2)
        managedProcess.stop(timeout: 0.2)
        #expect(!managedProcess.isRunning)
    }

    @Test
    func outputAndExitCallbacksAreDelivered() async throws {
        let managedProcess = ManagedProcess()
        let recorder = ManagedProcessCallbackRecorder()

        try managedProcess.start(
            executableURL: URL(fileURLWithPath: "/bin/sh"),
            arguments: ["-c", "printf 'managed-process-output'"],
            onOutput: { output in
                recorder.outputs.append(output)
            },
            onExit: { status in
                recorder.exitStatuses.append(status)
            },
        )

        for _ in 0..<100 where recorder.outputs.isEmpty || recorder.exitStatuses.isEmpty {
            try await Task.sleep(nanoseconds: 20_000_000)
        }

        #expect(recorder.outputs.joined().contains("managed-process-output"))
        #expect(recorder.exitStatuses == [0])
        managedProcess.reset()
    }
}
