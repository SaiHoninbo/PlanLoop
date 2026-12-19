import Foundation
import CryptoKit
import Testing
@testable import PlanLoopDesktop

@MainActor
@Suite
struct DesktopStoreTests {
    @Test
    func missingConfigurationUsesPublicCloudBootstrapWithoutAuthorityIds() throws {
        let configurationURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopDesktopCleanInstall-\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: configurationURL) }

        let store = DesktopStore(configurationURL: configurationURL)

        #expect(store.configuration.cloudBaseURL == DesktopConfiguration.defaultCloudBaseURL)
        #expect(store.configuration.cloudBaseURL == "https://planloop.foodiebro.tech")
        #expect(store.configuration.organizationSlug == DesktopConfiguration.defaultOrganizationSlug)
        #expect(store.configuration.organizationId.isEmpty)
        #expect(store.configuration.workspaceId.isEmpty)
        #expect(store.configuration.membershipId.isEmpty)
        #expect(store.configuration.projectRef.isEmpty)
        #expect(store.configuration.enrolledDeviceId.isEmpty)
        #expect(store.configuration.activeSessionId.isEmpty)
    }

    @Test(arguments: [true, false])
    func stopEverythingPreservesRestoreLocatorOnlyForApplicationTermination(preservingLocator: Bool) throws {
        let configurationURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopDesktopStopRestoreLocator-\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: configurationURL) }

        var configuration = DesktopConfiguration.cleanInstallBootstrap()
        configuration.organizationId = "10000000-0000-4000-8000-000000000001"
        configuration.workspaceId = "20000000-0000-4000-8000-000000000002"
        configuration.membershipId = "30000000-0000-4000-8000-000000000003"
        configuration.projectRef = "m2c-internal-acceptance-20261119"
        configuration.enrolledDeviceId = "40000000-0000-4000-8000-000000000004"
        configuration.activeSessionId = "50000000-0000-4000-8000-000000000005"
        try JSONEncoder().encode(configuration).write(to: configurationURL)

        let store = DesktopStore(configurationURL: configurationURL)
        store.stopEverything(preservingRecoverableSessionBinding: preservingLocator)

        let persisted = try JSONDecoder().decode(DesktopConfiguration.self, from: Data(contentsOf: configurationURL))
        #expect(store.identityLifecycleService.snapshot.state == .stopped)
        #expect(store.authorityBrokerService.snapshot.state != .ready)
        #expect(store.runtimeService.snapshot.state != .running)
        #expect(store.tunnelService.snapshot.state != .connected)
        #expect(persisted.enrolledDeviceId.isEmpty == !preservingLocator)
        #expect(persisted.activeSessionId.isEmpty == !preservingLocator)
    }

    @Test
    func desktopBuildIdentityRequiresExactCommitAndTree() throws {
        let sourceCommit = String(repeating: "a", count: 40)
        let sourceTree = String(repeating: "b", count: 40)
        let validManifest = try JSONSerialization.data(withJSONObject: [
            "manifest_version": 1,
            "desktop": [
                "source_commit": sourceCommit,
                "source_tree": sourceTree,
            ],
        ])

        let identity = try #require(DesktopBuildIdentity(runtimeManifestData: validManifest))
        #expect(identity.sourceCommit == sourceCommit)
        #expect(identity.sourceTree == sourceTree)

        let malformedManifests: [[String: Any]] = [
            ["manifest_version": 1, "desktop": ["source_commit": sourceCommit]],
            ["manifest_version": 1, "desktop": ["source_commit": sourceCommit.uppercased(), "source_tree": sourceTree]],
            ["manifest_version": 2, "desktop": ["source_commit": sourceCommit, "source_tree": sourceTree]],
            ["manifest_version": 1, "desktop": ["source_commit": sourceCommit, "source_tree": sourceTree, "unexpected": true]],
        ]
        for manifest in malformedManifests {
            #expect(DesktopBuildIdentity(runtimeManifestData: try JSONSerialization.data(withJSONObject: manifest)) == nil)
        }
    }

    @Test
    func materializesRemoteIdentityAndDefaultBranchBeforeSavingRoot() throws {
        let repository = try makeRepository(remote: "https://github.com/SaiHoninbo/PlanLoop.git")
        defer { try? FileManager.default.removeItem(at: repository) }

        let root = try DesktopStore.materializeRepositoryRoot(alias: "planloop", path: repository.path)

        #expect(root.alias == "planloop")
        #expect(root.path == (try #require(BundleRuntimeLocator.canonicalFilesystemPath(repository.path))))
        #expect(root.normalizedRemoteIdentity == "https://github.com/saihoninbo/planloop")
        #expect(root.defaultBranch == "main")
        #expect(root.observedStatusDigest?.count == 64)
    }

    @Test
    func confirmedRebindTargetDoesNotChangePersistedRootBeforeCloudReadback() throws {
        let staleRepository = try makeRepository(remote: "https://github.com/SaiHoninbo/PlanLoop.git")
        let selectedRepository = try makeRepository(remote: "https://github.com/SaiHoninbo/PlanLoop.git")
        let configurationURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopDesktopRebind-\(UUID().uuidString).json")
        defer {
            try? FileManager.default.removeItem(at: staleRepository)
            try? FileManager.default.removeItem(at: selectedRepository)
            try? FileManager.default.removeItem(at: configurationURL)
        }

        let configuredRootID = UUID()
        let staleRoot = try DesktopStore.materializeRepositoryRoot(
            alias: "planloop",
            path: staleRepository.path,
            id: configuredRootID,
        )
        try FileManager.default.removeItem(at: staleRepository)
        var configuration = DesktopConfiguration.cleanInstallBootstrap()
        configuration.roots = [staleRoot]
        try JSONEncoder().encode(configuration).write(to: configurationURL)

        let store = DesktopStore(configurationURL: configurationURL)
        let target = try #require(store.prepareRepositoryRebindConfirmationTarget(at: selectedRepository.path))
        let persisted = try JSONDecoder().decode(DesktopConfiguration.self, from: Data(contentsOf: configurationURL))

        #expect(target.alias == "planloop")
        #expect(target.id == configuredRootID)
        #expect(target.path == (try #require(BundleRuntimeLocator.canonicalFilesystemPath(selectedRepository.path))))
        #expect(target.normalizedRemoteIdentity == staleRoot.normalizedRemoteIdentity)
        #expect(target.defaultBranch == staleRoot.defaultBranch)
        #expect(store.configuration.roots.first?.path == staleRoot.path)
        #expect(persisted.roots.first?.path == staleRoot.path)
    }

    @Test
    func rebindAuthorityMustMatchExactPlanloopLocationAndRepositoryIdentity() throws {
        let repository = try FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopDesktopRebindAuthority-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: repository, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: repository) }
        let expected = RepoRoot(
            id: UUID(),
            alias: "planloop",
            path: repository.path,
            normalizedRemoteIdentity: "https://github.com/saihoninbo/planloop",
            defaultBranch: "main",
        )
        let binding = ManagedMCPRepositoryBinding(
            root: expected,
            repositoryId: "logical-repository-1",
            deviceRepositoryLocationId: "00000000-0000-4000-8000-000000000001",
            deviceRepositoryObservedAt: "2026-11-23T00:00:00Z",
            canonicalRepoPathHash: String(repeating: "a", count: 64),
            locationRevision: 2,
            registryRevision: 3,
        )

        #expect(DesktopStore.rebindAuthorityMatches(
            expectedPlanloopRoot: expected,
            authorityRepositoryId: "logical-repository-1",
            repositoryBindings: [binding],
        ))
        #expect(!DesktopStore.rebindAuthorityMatches(
            expectedPlanloopRoot: expected,
            authorityRepositoryId: "another-repository",
            repositoryBindings: [binding],
        ))
        #expect(!DesktopStore.rebindAuthorityMatches(
            expectedPlanloopRoot: expected,
            authorityRepositoryId: "logical-repository-1",
            repositoryBindings: [binding, binding],
        ))
    }

    @Test
    func showsConfiguredRepositoryAtStartupAndUsesItsPhysicalPathForFreshAdmission() throws {
        let repository = try makeRepository(
            remote: "https://github.com/SaiHoninbo/PlanLoop.git",
            in: URL(fileURLWithPath: "/private/tmp", isDirectory: true),
        )
        let configurationURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopDesktopStartup-\(UUID().uuidString).json")
        defer {
            try? FileManager.default.removeItem(at: repository)
            try? FileManager.default.removeItem(at: configurationURL)
        }
        var configuration = DesktopConfiguration.cleanInstallBootstrap()
        configuration.roots = [RepoRoot(alias: "planloop", path: repository.path)]
        try JSONEncoder().encode(configuration).write(to: configurationURL)

        let store = DesktopStore(configurationURL: configurationURL)

        #expect(store.engineeringWorkStatus.repository.status == .partial)
        #expect(store.engineeringWorkStatus.branch.status == .notProven)
        #expect(store.engineeringWorkStatus.worktree.value == repository.path)
        #expect(!store.engineeringWorkStatus.executionAuthority)

        let observation = try store.currentFreshExecutionAdmissionObservation()
        #expect(observation.root.path == repository.path)
        #expect(observation.currentBranch == "main")
        #expect(observation.status == .fresh)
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

    private func makeRepository(remote: String?, in parent: URL = FileManager.default.temporaryDirectory) throws -> URL {
        let repository = parent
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
