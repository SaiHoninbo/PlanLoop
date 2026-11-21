import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite
struct LocalRepositoryCatalogTests {
    @Test
    func worktreeMetadataCountRejectsTruncatedAndMissingRecords() {
        let valid = Data("worktree /one\0HEAD abc\0branch refs/heads/main\0\0worktree /two\0HEAD def\0detached\0\0".utf8)
        #expect(LocalRepositoryInspector.worktreeCount(from: valid) == 2)
        #expect(LocalRepositoryInspector.worktreeCount(from: Data("worktree /one".utf8)) == nil)
        #expect(LocalRepositoryInspector.worktreeCount(from: Data("worktree /one\0HEAD abc\0".utf8)) == nil)
        #expect(LocalRepositoryInspector.worktreeCount(from: Data("worktree /one\0\0".utf8)) == nil)
        #expect(LocalRepositoryInspector.worktreeCount(from: Data("HEAD abc\0".utf8)) == nil)
        #expect(LocalRepositoryInspector.worktreeCount(from: Data()) == nil)
    }

    @MainActor
    @Test
    func catalogDeduplicatesPathsWithoutChangingAuthorityAlias() {
        let item = LocalRepositoryEntry(path: "/tmp/catalog-repo", displayAlias: "My Label")
        let root = RepoRoot(alias: "planloop", path: "/tmp/catalog-repo/")
        let otherRoot = RepoRoot(alias: "idin_pm", path: "/tmp/other-repo")
        let merged = LocalRepositoryCatalog.merging(stored: [item], authorityRoots: [root, otherRoot])
        #expect(merged.count == 2)
        #expect(merged.first?.displayAlias == "My Label")
        #expect(merged.last?.displayAlias == "idin_pm")
        #expect(root.alias == "planloop")
    }

    @Test
    func realLocalRepositoryIsInspectedWithoutStatusScan() throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("planloop-local-repo-catalog-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }

        func git(_ arguments: [String]) throws {
            let process = Process()
            process.executableURL = URL(fileURLWithPath: "/usr/bin/git")
            process.arguments = ["-C", directory.path] + arguments
            process.environment = ["PATH": "/usr/bin:/bin", "GIT_CONFIG_NOSYSTEM": "1"]
            process.standardOutput = FileHandle.nullDevice
            process.standardError = FileHandle.nullDevice
            try process.run()
            process.waitUntilExit()
            #expect(process.terminationStatus == 0)
        }
        try git(["init", "--quiet"])
        try git(["remote", "add", "origin", "https://example.invalid/company/planloop.git"])

        let result = LocalRepositoryInspector.inspect(path: directory.path)
        #expect(result.status == .verified)
        #expect(result.worktreeCount == 1)
        #expect(result.verifiedAt != nil)
        #expect(result.remoteIdentity == "https://example.invalid/company/planloop")

        try git(["remote", "set-url", "origin", "https://user:example@example.invalid/company/planloop.git"])
        #expect(LocalRepositoryInspector.inspect(path: directory.path).remoteIdentity == nil)

        let absent = LocalRepositoryInspector.inspect(path: directory.appendingPathComponent("absent").path)
        #expect(absent.status == .pathUnavailable)
        #expect(absent.worktreeCount == nil)
    }

    @Test
    func hungMetadataProbeReturnsPendingWithinTimeLimit() throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("planloop-local-repo-timeout-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let fakeGit = directory.appendingPathComponent("fake-git")
        try Data("#!/bin/sh\nexec /bin/sleep 30\n".utf8).write(to: fakeGit)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: fakeGit.path)

        let start = Date()
        let result = LocalRepositoryInspector.inspect(path: directory.path, timeout: 0.1, gitExecutableURL: fakeGit)
        #expect(result.status == .pending)
        #expect(result.worktreeCount == nil)
        #expect(Date().timeIntervalSince(start) < 2)
    }

    @MainActor
    @Test
    func corruptCatalogIsPreservedAndCannotBeOverwritten() throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("planloop-local-repo-corrupt-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let file = directory.appendingPathComponent("catalog.json")
        let original = Data("{incomplete".utf8)
        try original.write(to: file)
        let catalog = LocalRepositoryCatalog(authorityRoots: [], fileURL: file)
        catalog.add(paths: ["/tmp/should-not-be-saved"])
        #expect(try Data(contentsOf: file) == original)
        #expect(catalog.items.isEmpty)
    }

    @MainActor
    @Test
    func symlinkedCatalogIsNotReadOrOverwritten() throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("planloop-local-repo-symlink-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let target = directory.appendingPathComponent("target.json")
        let link = directory.appendingPathComponent("catalog.json")
        let original = Data("[]".utf8)
        try original.write(to: target)
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: target)

        let catalog = LocalRepositoryCatalog(authorityRoots: [], fileURL: link)
        catalog.add(paths: ["/tmp/should-not-be-saved"])

        #expect(try Data(contentsOf: target) == original)
        #expect(catalog.items.isEmpty)
    }
}
