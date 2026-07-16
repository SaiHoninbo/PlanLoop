import XCTest
@testable import PlanLoopDesktop

final class EphemeralTokenFileStoreTests: XCTestCase {
    private var temporaryDirectory: URL!

    override func setUpWithError() throws {
        try super.setUpWithError()
        temporaryDirectory = FileManager.default.temporaryDirectory
            .appendingPathComponent("planloop-token-tests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: temporaryDirectory, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: temporaryDirectory)
        try super.tearDownWithError()
    }

    func testStaleFileIsRemovedBeforeNextWrite() throws {
        let store = EphemeralTokenFileStore(applicationSupportDirectory: temporaryDirectory)
        try FileManager.default.createDirectory(at: store.directoryURL, withIntermediateDirectories: true)
        try Data("stale-token".utf8).write(to: store.fileURL)

        store.recoverStaleFile()
        XCTAssertFalse(FileManager.default.fileExists(atPath: store.fileURL.path))

        try store.write("current-token")
        XCTAssertEqual(try String(contentsOf: store.fileURL, encoding: .utf8), "current-token")
        let attributes = try FileManager.default.attributesOfItem(atPath: store.fileURL.path)
        XCTAssertEqual(attributes[.posixPermissions] as? NSNumber, 0o600)
    }

    func testRemoveIsIdempotent() throws {
        let store = EphemeralTokenFileStore(applicationSupportDirectory: temporaryDirectory)
        try store.write("token")

        store.remove()
        store.remove()

        XCTAssertFalse(FileManager.default.fileExists(atPath: store.fileURL.path))
    }
}
