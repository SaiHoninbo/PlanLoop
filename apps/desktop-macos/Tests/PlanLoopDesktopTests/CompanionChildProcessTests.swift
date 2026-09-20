import Foundation
import Testing
@testable import PlanLoopDesktop

@MainActor
@Suite
struct CompanionChildProcessTests {
    @Test
    func duplexChildFramesStdoutAndStopsWithoutOwningAuthority() async throws {
        let child = CompanionChildProcess()
        var frames: [Data] = []
        try child.start(
            executableURL: URL(fileURLWithPath: "/bin/cat"),
            onMessage: { frame in frames.append(frame) },
        )
        #expect(child.isRunning)
        try child.writeEnvelope(["messageType": "capability.hello", "contractVersion": 1])
        for _ in 0..<100 where frames.isEmpty { try await Task.sleep(nanoseconds: 20_000_000) }
        #expect(frames.count == 1)
        #expect(String(data: frames[0], encoding: .utf8)?.contains("capability.hello") == true)
        child.stop(timeout: 0.2)
        #expect(!child.isRunning)
        child.reset()
    }

    @Test
    func rejectsOversizedOrNonJSONEnvelopesBeforeWriting() throws {
        let child = CompanionChildProcess()
        #expect(throws: CompanionChildProcessError.notRunning) {
            try child.writeEnvelope(["messageType": "capability.hello"])
        }
        try child.start(executableURL: URL(fileURLWithPath: "/bin/cat"))
        defer { child.stop(timeout: 0.2); child.reset() }
        #expect(throws: CompanionChildProcessError.invalidJSON) {
            try child.writeEnvelope(["bad": Data(repeating: 0, count: 2)])
        }
    }
}
