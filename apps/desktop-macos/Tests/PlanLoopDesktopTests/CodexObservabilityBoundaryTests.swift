import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite
struct CodexObservabilityBoundaryTests {
    @Test
    func storageUsesPlanLoopNamespaceAndSeparateDirectories() {
        let support = URL(fileURLWithPath: "/tmp/PlanLoopSupport", isDirectory: true)
        let storage = CodexObservabilityStorage(applicationSupportDirectory: support)

        #expect(storage.root.path == "/tmp/PlanLoopSupport/PlanLoop Desktop/codex-observability")
        #expect(storage.cursors != storage.history)
        #expect(storage.tokenLedger != storage.recovery)
        #expect(!storage.root.path.contains("com.openai.codex-usage-status"))
    }

    @Test
    func personalAndManagedCodexRootsRetainDistinctIdentity() {
        let profileID = UUID()
        let personal = CodexObservationRoot(
            kind: .personal,
            profileID: nil,
            url: URL(fileURLWithPath: "/Users/test/.codex", isDirectory: true)
        )
        let managed = CodexObservationRoot(
            kind: .planLoopManaged,
            profileID: profileID,
            url: URL(fileURLWithPath: "/Users/test/Library/Application Support/PlanLoop Desktop/Managed Companion/codex-home", isDirectory: true)
        )

        #expect(personal.id != managed.id)
        #expect(personal.kind != managed.kind)
    }
}
