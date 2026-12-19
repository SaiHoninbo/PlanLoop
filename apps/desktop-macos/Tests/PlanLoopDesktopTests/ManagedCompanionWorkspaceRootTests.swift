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
    func preparesPersistentPrivateCodexHomeSeparateFromDisposableWorkspaces() throws {
        let appSupport = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopCodexHomeFixture-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: appSupport) }

        let store = ManagedCompanionWorkspaceRoot(applicationSupportDirectory: appSupport)
        let workspaceRoot = try store.prepare()
        let codexHome = try store.prepareCodexHome()
        let managedParentAttributes = try FileManager.default.attributesOfItem(atPath: codexHome.deletingLastPathComponent().path)
        let codexHomeAttributes = try FileManager.default.attributesOfItem(atPath: codexHome.path)

        #expect(workspaceRoot.path.hasSuffix("PlanLoop Desktop/Managed Companion/workspaces"))
        #expect(codexHome.path.hasSuffix("PlanLoop Desktop/Managed Companion/codex-home"))
        #expect(workspaceRoot != codexHome)
        #expect((managedParentAttributes[.type] as? FileAttributeType) == .typeDirectory)
        #expect(((managedParentAttributes[.posixPermissions] as? NSNumber)?.intValue ?? 0) & 0o777 == 0o700)
        #expect((codexHomeAttributes[.type] as? FileAttributeType) == .typeDirectory)
        #expect(((codexHomeAttributes[.posixPermissions] as? NSNumber)?.intValue ?? 0) & 0o777 == 0o700)
        #expect(try store.prepareCodexHome() == codexHome)
    }

    @Test
    func preparesPrivateContinuationCheckpointRootSeparateFromCodexHomeAndCandidateBytes() throws {
        let appSupport = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopContinuationCheckpointFixture-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: appSupport) }

        let store = ManagedCompanionWorkspaceRoot(applicationSupportDirectory: appSupport)
        let codexHome = try store.prepareCodexHome()
        let candidateBytes = try store.prepareCandidateBytesRoot()
        let checkpoints = try store.prepareContinuationCheckpointRoot()
        let attributes = try FileManager.default.attributesOfItem(atPath: checkpoints.path)

        #expect(checkpoints.path.hasSuffix("PlanLoop Desktop/Managed Companion/continuation-checkpoints-v1"))
        #expect(checkpoints != codexHome)
        #expect(checkpoints != candidateBytes)
        #expect((attributes[.type] as? FileAttributeType) == .typeDirectory)
        #expect(((attributes[.posixPermissions] as? NSNumber)?.intValue ?? 0) & 0o777 == 0o700)
        #expect(try store.prepareContinuationCheckpointRoot() == checkpoints)
    }

    @Test
    func reconciliationRequiresExistingPrivateCandidateStorage() throws {
        let appSupport = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopReconciliationFixture-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: appSupport) }
        let store = ManagedCompanionWorkspaceRoot(applicationSupportDirectory: appSupport)
        let workspace = try store.prepare()
        let codexHome = try store.prepareCodexHome()
        let expectedEscrow = try #require(store.candidateBytesURL)
        #expect(throws: ManagedCompanionWorkspaceRootError.insecurePath) {
            try store.existingReconciliationDirectories()
        }
        #expect(!FileManager.default.fileExists(atPath: expectedEscrow.path))
        let escrow = try store.prepareCandidateBytesRoot()
        let retained = try store.existingReconciliationDirectories()
        #expect(retained.workspace.path == BundleRuntimeLocator.canonicalFilesystemPath(workspace.path))
        #expect(retained.codexHome == BundleRuntimeLocator.canonicalFilesystemPath(codexHome.path))
        #expect(retained.candidateBytes == BundleRuntimeLocator.canonicalFilesystemPath(escrow.path))
    }

    @Test
    func rejectsSymlinkedCodexHome() throws {
        let appSupport = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopCodexHomeFixture-\(UUID().uuidString)", isDirectory: true)
        let target = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopCodexHomeTarget-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: target, withIntermediateDirectories: true)
        defer {
            try? FileManager.default.removeItem(at: appSupport)
            try? FileManager.default.removeItem(at: target)
        }

        let codexHome = appSupport
            .appendingPathComponent("PlanLoop Desktop/Managed Companion/codex-home", isDirectory: true)
        try FileManager.default.createDirectory(at: codexHome.deletingLastPathComponent(), withIntermediateDirectories: true)
        try FileManager.default.createSymbolicLink(at: codexHome, withDestinationURL: target)

        #expect(throws: ManagedCompanionWorkspaceRootError.insecurePath) {
            try ManagedCompanionWorkspaceRoot(applicationSupportDirectory: appSupport).prepareCodexHome()
        }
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
