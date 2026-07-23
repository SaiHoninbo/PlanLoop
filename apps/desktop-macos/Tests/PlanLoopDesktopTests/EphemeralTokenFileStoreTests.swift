import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite
struct EphemeralTokenFileStoreTests {
    private func makeTemporaryDirectory() throws -> URL {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("planloop-token-tests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        return directory
    }

    @Test
    func staleFileIsRemovedBeforeNextWrite() throws {
        let temporaryDirectory = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: temporaryDirectory) }
        let store = EphemeralTokenFileStore(applicationSupportDirectory: temporaryDirectory)
        try FileManager.default.createDirectory(at: store.directoryURL, withIntermediateDirectories: true)
        try Data("stale-token".utf8).write(to: store.fileURL)

        store.recoverStaleFile()
        #expect(!FileManager.default.fileExists(atPath: store.fileURL.path))

        try store.write("current-token")
        #expect(try String(contentsOf: store.fileURL, encoding: .utf8) == "current-token")
        let attributes = try FileManager.default.attributesOfItem(atPath: store.fileURL.path)
        #expect((attributes[.posixPermissions] as? NSNumber) == 0o600)
    }

    @Test
    func removeIsIdempotent() throws {
        let temporaryDirectory = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: temporaryDirectory) }
        let store = EphemeralTokenFileStore(applicationSupportDirectory: temporaryDirectory)
        try store.write("token")

        store.remove()
        store.remove()

        #expect(!FileManager.default.fileExists(atPath: store.fileURL.path))
    }
}
