import Foundation
import CryptoKit
import Testing
@testable import PlanLoopDesktop

@MainActor
@Suite
struct DesktopStoreTests {
    @Test
    func materializesRemoteIdentityAndDefaultBranchBeforeSavingRoot() throws {
        let repository = try makeRepository(remote: "https://github.com/SaiHoninbo/PlanLoop.git")
        defer { try? FileManager.default.removeItem(at: repository) }

        let root = try DesktopStore.materializeRepositoryRoot(alias: "planloop", path: repository.path)

        #expect(root.alias == "planloop")
        #expect(root.path == repository.resolvingSymlinksInPath().path)
        #expect(root.normalizedRemoteIdentity == "https://github.com/saihoninbo/planloop")
        #expect(root.defaultBranch == "main")
        #expect(root.observedStatusDigest?.count == 64)
    }

    @Test
    func inheritedStatusDigestIsRawByteStableAcrossCleanDirtyAndUnicodeStates() throws {
        let repository = try makeRepository(remote: "https://github.com/SaiHoninbo/PlanLoop.git")
        defer { try? FileManager.default.removeItem(at: repository) }

        let clean = try DesktopStore.inheritedStatusDigest(for: repository.path)
        #expect(clean == (try DesktopStore.inheritedStatusDigest(for: repository.path)))

        try Data("modified\n".utf8).write(to: repository.appendingPathComponent("README.md"))
        let dirty = try DesktopStore.inheritedStatusDigest(for: repository.path)
        #expect(dirty != clean)

        try Data("unicode\n".utf8).write(to: repository.appendingPathComponent("未追蹤.txt"))
        let untracked = try DesktopStore.inheritedStatusDigest(for: repository.path)
        #expect(untracked != dirty)

        try FileManager.default.removeItem(at: repository.appendingPathComponent("未追蹤.txt"))
        let dirtyAgain = try DesktopStore.inheritedStatusDigest(for: repository.path)
        #expect(dirtyAgain == dirty)
    }

    @Test
    func rejectsRepositoryWithoutOriginRemote() throws {
        let repository = try makeRepository(remote: nil)
        defer { try? FileManager.default.removeItem(at: repository) }

        #expect(throws: DesktopStore.RepositoryIdentityError.self) {
            _ = try DesktopStore.materializeRepositoryRoot(alias: "missing-remote", path: repository.path)
        }
    }

    @Test
    func rejectsDetachedRepositoryWithoutDefaultBranch() throws {
        let repository = try makeRepository(remote: "git@github.com:SaiHoninbo/PlanLoop.git")
        defer { try? FileManager.default.removeItem(at: repository) }
        try runGit(["checkout", "--detach", "HEAD"], in: repository)

        #expect(throws: DesktopStore.RepositoryIdentityError.self) {
            _ = try DesktopStore.materializeRepositoryRoot(alias: "detached", path: repository.path)
        }
    }

    @Test
    func rejectsRepositoryWhenOriginHeadIsMissingEvenIfCheckoutBranchExists() throws {
        let repository = try makeRepository(remote: "https://github.com/SaiHoninbo/PlanLoop.git")
        defer { try? FileManager.default.removeItem(at: repository) }
        try runGit(["symbolic-ref", "--delete", "refs/remotes/origin/HEAD"], in: repository)

        #expect(throws: DesktopStore.RepositoryIdentityError.self) {
            _ = try DesktopStore.materializeRepositoryRoot(alias: "missing-origin-head", path: repository.path)
        }
    }

    @Test
    func authorityAliasesAreExplicitAndNeverDerivedFromFolderNames() {
        #expect(DesktopStore.requiredRepositoryAliases == ["planloop", "idin_pm"])
        #expect(DesktopStore.requiredRepositoryAliases.contains("desktop_control") == false)
        #expect(DesktopStore.requiredRepositoryAliases.contains("點了沒 Old-idin-PM(連線adminboss後台版本)") == false)
        #expect(DesktopStore.isCanonicalRepositoryAlias("planloop"))
        #expect(DesktopStore.isCanonicalRepositoryAlias("desktop_control"))
        #expect(DesktopStore.isCanonicalRepositoryAlias("idin_pm"))
    }

    @Test
    func migratesPersistedLegacyDesktopControlBindingWithoutTouchingPhysicalFolder() throws {
        let legacyRepository = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopLegacyDesktopControl-\(UUID().uuidString)", isDirectory: true)
        let marker = legacyRepository.appendingPathComponent("must-remain.txt")
        let configurationURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopDesktopMigration-\(UUID().uuidString).json")
        let planLoopPath = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopMigrationPlanLoop-\(UUID().uuidString)")
        let idinPMPath = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopMigrationIdinPM-\(UUID().uuidString)")
        defer {
            try? FileManager.default.removeItem(at: legacyRepository)
            try? FileManager.default.removeItem(at: configurationURL)
            try? FileManager.default.removeItem(at: planLoopPath)
            try? FileManager.default.removeItem(at: idinPMPath)
        }
        try FileManager.default.createDirectory(at: legacyRepository, withIntermediateDirectories: true)
        try Data("keep this checkout\n".utf8).write(to: marker)
        let legacyConfiguration = DesktopConfiguration(roots: [
            RepoRoot(alias: "desktop_control", path: legacyRepository.path),
            RepoRoot(alias: "planloop", path: planLoopPath.path),
            RepoRoot(alias: "idin_pm", path: idinPMPath.path),
        ])
        try JSONEncoder().encode(legacyConfiguration).write(to: configurationURL)

        let store = DesktopStore(configurationURL: configurationURL)

        #expect(store.configuration.roots.map(\.alias) == ["planloop", "idin_pm"])
        let persisted = try JSONDecoder().decode(DesktopConfiguration.self, from: Data(contentsOf: configurationURL))
        #expect(persisted.roots.map(\.alias) == ["planloop", "idin_pm"])
        #expect(FileManager.default.fileExists(atPath: legacyRepository.path))
        #expect(try Data(contentsOf: marker) == Data("keep this checkout\n".utf8))
    }

    @Test
    func migratesPersistedTemporaryLaneToManagedHostnameAndPort() throws {
        let configurationURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopDesktopLegacyLane-\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: configurationURL) }

        var legacyConfiguration = DesktopConfiguration(
            tunnelHostname: DesktopConfiguration.legacyTemporaryMCPHostname,
            localPort: DesktopConfiguration.legacyTemporaryMCPPort,
            cloudBaseURL: "https://cloud.example.test",
        )
        legacyConfiguration.activeSessionId = "session-preserved"
        try JSONEncoder().encode(legacyConfiguration).write(to: configurationURL)

        let store = DesktopStore(configurationURL: configurationURL)

        #expect(store.configuration.tunnelHostname == DesktopConfiguration.managedMCPHostname)
        #expect(store.configuration.localPort == DesktopConfiguration.managedMCPPort)
        #expect(store.configuration.cloudBaseURL == "https://cloud.example.test")
        #expect(store.configuration.activeSessionId == "session-preserved")

        let persisted = try JSONDecoder().decode(
            DesktopConfiguration.self,
            from: Data(contentsOf: configurationURL),
        )
        #expect(persisted.tunnelHostname == DesktopConfiguration.managedMCPHostname)
        #expect(persisted.localPort == DesktopConfiguration.managedMCPPort)
    }

    @Test
    func preservesCurrentAndUnrelatedConfigurationValuesDuringLoad() throws {
        let currentURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopDesktopCurrentConfig-\(UUID().uuidString).json")
        let customURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopDesktopCustomConfig-\(UUID().uuidString).json")
        defer {
            try? FileManager.default.removeItem(at: currentURL)
            try? FileManager.default.removeItem(at: customURL)
        }

        let currentConfiguration = DesktopConfiguration(
            tunnelHostname: DesktopConfiguration.managedMCPHostname,
            localPort: DesktopConfiguration.managedMCPPort,
            cloudBaseURL: "https://current.example.test",
        )
        let currentData = try JSONEncoder().encode(currentConfiguration)
        try currentData.write(to: currentURL)
        let currentStore = DesktopStore(configurationURL: currentURL)
        #expect(currentStore.configuration.tunnelHostname == DesktopConfiguration.managedMCPHostname)
        #expect(currentStore.configuration.localPort == DesktopConfiguration.managedMCPPort)
        #expect(try Data(contentsOf: currentURL) == currentData)

        let customConfiguration = DesktopConfiguration(
            tunnelHostname: "custom.example.test",
            localPort: DesktopConfiguration.legacyTemporaryMCPPort,
            cloudBaseURL: "https://custom.example.test",
        )
        let customData = try JSONEncoder().encode(customConfiguration)
        try customData.write(to: customURL)
        let customStore = DesktopStore(configurationURL: customURL)
        #expect(customStore.configuration.tunnelHostname == "custom.example.test")
        #expect(customStore.configuration.localPort == DesktopConfiguration.legacyTemporaryMCPPort)
        #expect(customStore.configuration.cloudBaseURL == "https://custom.example.test")
        #expect(try Data(contentsOf: customURL) == customData)
    }

    @Test
    func migratesLegacyHostnameWithoutOverwritingAnUnrelatedPort() throws {
        let configurationURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopDesktopLegacyHostname-\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: configurationURL) }

        let legacyConfiguration = DesktopConfiguration(
            tunnelHostname: DesktopConfiguration.legacyTemporaryMCPHostname,
            localPort: 8999,
        )
        try JSONEncoder().encode(legacyConfiguration).write(to: configurationURL)

        let store = DesktopStore(configurationURL: configurationURL)

        #expect(store.configuration.tunnelHostname == DesktopConfiguration.managedMCPHostname)
        #expect(store.configuration.localPort == 8999)
    }

    @Test
    func explicitAliasConfirmationPersistsOnlySelectedCanonicalAlias() throws {
        let repository = try makeRepository(remote: "https://github.com/SaiHoninbo/PlanLoop.git")
        let configuration = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopDesktopStoreConfig-\(UUID().uuidString).json")
        defer {
            try? FileManager.default.removeItem(at: repository)
            try? FileManager.default.removeItem(at: configuration)
        }
        let store = DesktopStore(configurationURL: configuration)

        store.queueRepositoryPathsForConfirmation([repository.path])
        #expect(store.configuration.roots.isEmpty)
        #expect(store.currentPendingRepositorySelection?.displayName == repository.lastPathComponent)

        store.confirmCurrentRepositorySelection(alias: "planloop")
        #expect(store.configuration.roots.map(\.alias) == ["planloop"])
        #expect(store.currentPendingRepositorySelection == nil)
    }

    @Test
    func productReadinessTransitionsFromRepoToAuthorityAndPersistsChatGPTReceipt() throws {
        let repository = try makeRepository(remote: "https://github.com/SaiHoninbo/PlanLoop.git")
        let configuration = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopDesktopStoreConfig-\(UUID().uuidString).json")
        let receiptDirectory = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopDesktopReceipt-\(UUID().uuidString)", isDirectory: true)
        let receiptURL = receiptDirectory.appendingPathComponent("receipt.json")
        defer {
            try? FileManager.default.removeItem(at: repository)
            try? FileManager.default.removeItem(at: configuration)
            try? FileManager.default.removeItem(at: receiptDirectory)
        }
        let receiptStore = ChatGPTOnboardingReceiptStore(fileURL: receiptURL)
        _ = try receiptStore.save(endpoint: "https://mcp.example.test/mcp")
        let store = DesktopStore(configurationURL: configuration, onboardingReceiptStore: receiptStore)

        #expect(store.productReadiness.state == .needsRepo)
        store.queueRepositoryPathsForConfirmation([repository.path])
        store.confirmCurrentRepositorySelection(alias: "planloop")
        #expect(store.productReadiness.state == .needsAuthority)

        #expect(store.onboardingReceipt != nil)
        #expect(store.productReadiness.state == .needsAuthority)
        #expect(FileManager.default.fileExists(atPath: receiptURL.path))
    }

    @Test
    func everyRequiredAuthorityAliasRequiresAndPersistsExplicitConfirmation() throws {
        for (index, alias) in DesktopStore.requiredRepositoryAliases.enumerated() {
            let repository = try makeRepository(remote: "https://github.com/planloop-test/repository-\(index).git")
            let configuration = FileManager.default.temporaryDirectory
                .appendingPathComponent("PlanLoopDesktopStoreConfig-\(UUID().uuidString).json")
            defer {
                try? FileManager.default.removeItem(at: repository)
                try? FileManager.default.removeItem(at: configuration)
            }
            let store = DesktopStore(configurationURL: configuration)

            store.queueRepositoryPathsForConfirmation([repository.path])
            #expect(store.configuration.roots.isEmpty)
            store.confirmCurrentRepositorySelection(alias: alias)

            #expect(store.configuration.roots.map(\.alias) == [alias])
            #expect(store.currentPendingRepositorySelection == nil)
        }
    }

    @Test
    func repeatedPathInOnePickerResultQueuesOnlyOneConfirmation() throws {
        let repository = try makeRepository(remote: "https://github.com/planloop-test/repeated-selection.git")
        let configuration = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopDesktopStoreConfig-\(UUID().uuidString).json")
        defer {
            try? FileManager.default.removeItem(at: repository)
            try? FileManager.default.removeItem(at: configuration)
        }
        let store = DesktopStore(configurationURL: configuration)

        store.queueRepositoryPathsForConfirmation([repository.path, repository.path])

        #expect(store.pendingRepositorySelections.count == 1)
        #expect(store.configuration.roots.isEmpty)
    }

    @Test
    func cancellationAndUnknownAliasPersistNothing() throws {
        let repository = try makeRepository(remote: "https://github.com/SaiHoninbo/PlanLoop.git")
        let configuration = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopDesktopStoreConfig-\(UUID().uuidString).json")
        defer {
            try? FileManager.default.removeItem(at: repository)
            try? FileManager.default.removeItem(at: configuration)
        }
        let store = DesktopStore(configurationURL: configuration)

        store.queueRepositoryPathsForConfirmation([repository.path])
        store.confirmCurrentRepositorySelection(alias: "folder-derived-name")
        #expect(store.configuration.roots.isEmpty)
        #expect(store.currentPendingRepositorySelection != nil)

        store.cancelCurrentRepositorySelection()
        #expect(store.configuration.roots.isEmpty)
        #expect(store.currentPendingRepositorySelection == nil)
    }

    @Test
    func duplicateAliasPathPhysicalIdentityAndRemoteFailClosed() throws {
        let first = try makeRepository(remote: "https://github.com/SaiHoninbo/PlanLoop.git")
        let second = try makeRepository(remote: "https://github.com/SaiHoninbo/PlanLoop.git")
        defer {
            try? FileManager.default.removeItem(at: first)
            try? FileManager.default.removeItem(at: second)
        }
        let existing = try DesktopStore.materializeConfirmedRepositoryRoot(
            alias: "planloop",
            path: first.path,
            existingRoots: []
        )

        #expect(throws: DesktopStore.RepositoryIdentityError.duplicateRepositoryAlias) {
            _ = try DesktopStore.materializeConfirmedRepositoryRoot(alias: "planloop", path: second.path, existingRoots: [existing])
        }
        #expect(throws: DesktopStore.RepositoryIdentityError.duplicateRepositoryPath) {
            _ = try DesktopStore.materializeConfirmedRepositoryRoot(alias: "idin_pm", path: first.path, existingRoots: [existing])
        }
        #expect(throws: DesktopStore.RepositoryIdentityError.duplicateRepositoryRemote) {
            _ = try DesktopStore.materializeConfirmedRepositoryRoot(alias: "idin_pm", path: second.path, existingRoots: [existing])
        }
    }

    @Test
    func symlinkCheckoutFailsClosed() throws {
        let repository = try makeRepository(remote: "https://github.com/SaiHoninbo/PlanLoop.git")
        let link = repository.deletingLastPathComponent().appendingPathComponent("PlanLoopDesktopStoreLink-\(UUID().uuidString)")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: repository)
        defer {
            try? FileManager.default.removeItem(at: link)
            try? FileManager.default.removeItem(at: repository)
        }

        #expect(throws: DesktopStore.RepositoryIdentityError.repositoryPathIsSymlink) {
            _ = try DesktopStore.materializeRepositoryRoot(alias: "planloop", path: link.path)
        }
    }

    @Test
    func rejectsPreexistingNoncanonicalAliasBeforeRepositoryMaterialization() throws {
        let repository = try makeRepository(remote: "https://github.com/SaiHoninbo/PlanLoop.git")
        defer { try? FileManager.default.removeItem(at: repository) }
        #expect(throws: DesktopStore.RepositoryIdentityError.invalidRepositoryAlias) {
            _ = try DesktopStore.materializeRepositoryRoot(alias: "PlanLoop", path: repository.path)
        }
    }

    @Test
    func rejectsCredentialBearingOrDecoratedRemoteWithoutEchoingIt() throws {
        for remote in [
            "https://token@github.com/example/repo.git",
            "https://user:password@github.com/example/repo.git",
            "https://github.com/example/repo.git?token=secret",
            "https://github.com/example/repo.git#secret",
        ] {
            let repository = try makeRepository(remote: remote)
            defer { try? FileManager.default.removeItem(at: repository) }
            do {
                _ = try DesktopStore.materializeRepositoryRoot(alias: "secure-repo", path: repository.path)
                Issue.record("credential-bearing remote unexpectedly accepted")
            } catch let error as DesktopStore.RepositoryIdentityError {
                #expect(error.errorDescription?.contains("token@") == false)
                #expect(error.errorDescription?.contains("password") == false)
                #expect(error.errorDescription?.contains("secret") == false)
            }
        }
    }

    private func makeRepository(remote: String?) throws -> URL {
        let repository = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopDesktopStore-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: repository, withIntermediateDirectories: true)
        try runGit(["init", "-b", "main", repository.path], in: repository.deletingLastPathComponent())
        try runGit(["config", "user.email", "codex@example.invalid"], in: repository)
        try runGit(["config", "user.name", "Codex Test"], in: repository)
        try Data("fixture\n".utf8).write(to: repository.appendingPathComponent("README.md"))
        try runGit(["add", "README.md"], in: repository)
        try runGit(["commit", "-m", "initial"], in: repository)
        if let remote {
            try runGit(["config", "remote.origin.url", remote], in: repository)
            try runGit(["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"], in: repository)
        }
        return repository
    }

    private func runGit(_ arguments: [String], in directory: URL) throws {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/git")
        process.arguments = ["-C", directory.path] + arguments
        process.standardOutput = Pipe()
        process.standardError = Pipe()
        try process.run()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else {
            throw NSError(domain: "DesktopStoreTests", code: Int(process.terminationStatus))
        }
    }
}
