import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite
struct ManagedCompanionWorkspaceRootTests {
    @Test
    func preparesPrivateDesktopOwnedApplicationSupportRoot() throws {
        let appSupport = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopWorkspaceRootFixture-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: appSupport) }

        let store = ManagedCompanionWorkspaceRoot(applicationSupportDirectory: appSupport)
        let root = try store.prepare()
        let attributes = try FileManager.default.attributesOfItem(atPath: root.path)

        #expect(root.path.hasSuffix("PlanLoop Desktop/Managed Companion/workspaces"))
        #expect((attributes[.type] as? FileAttributeType) == .typeDirectory)
        #expect(((attributes[.posixPermissions] as? NSNumber)?.intValue ?? 0) & 0o777 == 0o700)
    }

    @Test
    func rejectsSymlinkedManagedWorkspaceRoot() throws {
        let appSupport = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopWorkspaceRootFixture-\(UUID().uuidString)", isDirectory: true)
        let target = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopWorkspaceTarget-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: target, withIntermediateDirectories: true)
        defer {
            try? FileManager.default.removeItem(at: appSupport)
            try? FileManager.default.removeItem(at: target)
        }

        let root = appSupport
            .appendingPathComponent("PlanLoop Desktop/Managed Companion/workspaces", isDirectory: true)
        try FileManager.default.createDirectory(at: root.deletingLastPathComponent(), withIntermediateDirectories: true)
        try FileManager.default.createSymbolicLink(at: root, withDestinationURL: target)

        #expect(throws: ManagedCompanionWorkspaceRootError.insecurePath) {
            try ManagedCompanionWorkspaceRoot(applicationSupportDirectory: appSupport).prepare()
        }
    }
}
