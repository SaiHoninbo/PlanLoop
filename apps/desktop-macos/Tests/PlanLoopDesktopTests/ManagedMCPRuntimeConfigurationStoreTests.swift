import Foundation
import CryptoKit
import Testing
@testable import PlanLoopDesktop

private func testPluginProvider(
    issuer: String = "https://accounts.example.com",
    scopes: [String] = ["openid", "profile"],
) -> OAuthProviderMetadata {
    OAuthProviderMetadata(
        providerBindingId: "provider-1",
        authorizationIssuer: issuer,
        canonicalAudience: "planloop-cloud",
        authorizationEndpoint: URL(string: "https://accounts.example.com/authorize")!,
        tokenEndpoint: URL(string: "https://accounts.example.com/token")!,
        clientId: "desktop-client",
        scopes: scopes,
        pkceMethod: "S256",
        redirectUri: "planloop://oauth/callback",
    )
}

@Suite
struct ManagedMCPRuntimeConfigurationStoreTests {
    @Test
    @MainActor
    func materializesStableOpaqueIdentityAnd0600RepositoryFiles() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("PlanLoopManagedRoot-\(UUID().uuidString)", isDirectory: true)
        let runtime = FileManager.default.temporaryDirectory.appendingPathComponent("PlanLoopManagedRuntime-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer {
            try? FileManager.default.removeItem(at: root)
            try? FileManager.default.removeItem(at: runtime)
        }

        let configuration = DesktopConfiguration(
            roots: [RepoRoot(alias: "planloop", path: root.path)],
            cloudBaseURL: "https://planloop-cloud-beta.foodiebro.tech",
            organizationSlug: "foodiebro",
            organizationId: "00000000-0000-0000-0000-000000000001",
            workspaceId: "00000000-0000-0000-0000-000000000002",
            membershipId: "00000000-0000-0000-0000-000000000003",
            projectRef: "g1-controlled-authority",
        )
        let store = ManagedMCPRuntimeConfigurationStore(runtimeDirectory: runtime)
        let rootHash = SHA256.hash(data: Data(root.standardizedFileURL.resolvingSymlinksInPath().path.utf8)).map { String(format: "%02x", $0) }.joined()
        let bindings = [
            ManagedMCPRepositoryBinding(
                root: configuration.roots[0],
                repositoryId: "repository-1",
                deviceRepositoryLocationId: "00000000-0000-4000-8000-000000000005",
                deviceRepositoryObservedAt: "2026-08-09T00:00:00.000Z",
                canonicalRepoPathHash: rootHash,
                locationRevision: 1,
                registryRevision: 1,
            ),
        ]
        let first = try store.materialize(
            configuration: configuration,
            deviceId: "00000000-0000-0000-0000-000000000004",
            workspaceId: configuration.workspaceId,
            repositoryId: "repository-1",
            activeGoalRef: "goal-1",
            authorityRevision: 1,
            repositoryBindings: bindings,
            provider: testPluginProvider(),
            now: Date(timeIntervalSince1970: 1_700_000_000),
        )
        let second = try store.materialize(
            configuration: configuration,
            deviceId: "00000000-0000-0000-0000-000000000004",
            workspaceId: configuration.workspaceId,
            repositoryId: "repository-1",
            activeGoalRef: "goal-1",
            authorityRevision: 1,
            repositoryBindings: bindings,
            provider: testPluginProvider(),
            now: Date(timeIntervalSince1970: 1_800_000_000),
        )

        #expect(first.endpointIdentity == second.endpointIdentity)
        #expect(first.port == DesktopConfiguration.managedMCPPort)
        #expect(first.rootPath == root.path)
        #expect((try FileManager.default.attributesOfItem(atPath: first.endpointIdentityURL.path)[.posixPermissions] as? NSNumber)?.intValue == 0o600)
        #expect((try FileManager.default.attributesOfItem(atPath: first.mappingsURL.path)[.posixPermissions] as? NSNumber)?.intValue == 0o600)
        #expect((try FileManager.default.attributesOfItem(atPath: first.approvalsURL.path)[.posixPermissions] as? NSNumber)?.intValue == 0o600)
        #expect((try FileManager.default.attributesOfItem(atPath: first.descriptorURL.path)[.posixPermissions] as? NSNumber)?.intValue == 0o600)

        let mappings = try JSONSerialization.jsonObject(with: Data(contentsOf: first.mappingsURL)) as? [String: Any]
        let mappingRows = mappings?["mappings"] as? [[String: Any]]
        #expect(mappingRows?.count == 1)
        #expect(mappingRows?.first?["status"] as? String == "ACTIVE")
        #expect(mappingRows?.first?["logicalRepoId"] as? String == "repository-1")
        #expect(mappingRows?.first?["locationRevision"] as? Int == 1)
        #expect(mappingRows?.first?["registryRevision"] as? Int == 1)
        #expect((mappingRows?.first?["canonicalRepoPathHash"] as? String)?.count == 64)

        let approvals = try JSONSerialization.jsonObject(with: Data(contentsOf: first.approvalsURL)) as? [String: Any]
        let approvalRows = approvals?["approvals"] as? [[String: Any]]
        #expect(approvalRows?.count == 1)
        #expect(approvalRows?.first?["approvalStatus"] as? String == "APPROVED")
        #expect(approvalRows?.first?["approvalSource"] as? String == "DEVICE_LOCAL_STARTUP_DECLARATION")

        let descriptor = try JSONSerialization.jsonObject(with: Data(contentsOf: first.descriptorURL)) as? [String: Any]
        #expect(descriptor?["schemaVersion"] as? Int == 1)
        #expect(descriptor?["accessExchangeMode"] as? Bool == false)
        #expect(descriptor?["pluginAuthMode"] as? String == "human_bearer")
        #expect(descriptor?["pluginPublicOrigin"] as? String == "https://mcp.foodiebro.tech")
        #expect(descriptor?["pluginOAuthIssuer"] as? String == "https://accounts.example.com")
        #expect(descriptor?["pluginOAuthScopes"] as? [String] == ["openid", "profile"])
        #expect(descriptor?["requireRepoProvenance"] as? Bool == true)
        #expect(descriptor?["controlPlaneURL"] as? String == configuration.cloudBaseURL)
        #expect(descriptor?["endpointIdentityFile"] as? String == first.endpointIdentityURL.path)
        #expect(descriptor?["mappingsFile"] as? String == first.mappingsURL.path)
        #expect(descriptor?["approvalsFile"] as? String == first.approvalsURL.path)
        #expect(descriptor?["port"] as? Int == DesktopConfiguration.managedMCPPort)
    }

    @Test
    @MainActor
    func refusesToMaterializeWithoutCloudDerivedRepositoryBindings() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("PlanLoopManagedRoot-\(UUID().uuidString)", isDirectory: true)
        let runtime = FileManager.default.temporaryDirectory.appendingPathComponent("PlanLoopManagedRuntime-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer {
            try? FileManager.default.removeItem(at: root)
            try? FileManager.default.removeItem(at: runtime)
        }
        let configuration = DesktopConfiguration(
            roots: [RepoRoot(alias: "planloop", path: root.path)],
            cloudBaseURL: "https://cloud.example",
            organizationSlug: "org",
            organizationId: "organization",
            workspaceId: "workspace",
            membershipId: "membership",
            projectRef: "project",
        )
        let store = ManagedMCPRuntimeConfigurationStore(runtimeDirectory: runtime)

        #expect(throws: ManagedMCPRuntimeError.invalidManagedBinding) {
            try store.materialize(
                configuration: configuration,
                deviceId: "device",
                workspaceId: configuration.workspaceId,
                repositoryId: "repository",
                activeGoalRef: "goal",
                authorityRevision: 1,
                repositoryBindings: [],
                provider: testPluginProvider(),
            )
        }
    }

    @Test
    @MainActor
    func rejectsCloudflareIssuerForPluginAuthority() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("PlanLoopManagedCloudflareRoot-\(UUID().uuidString)", isDirectory: true)
        let runtime = FileManager.default.temporaryDirectory.appendingPathComponent("PlanLoopManagedCloudflareRuntime-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer {
            try? FileManager.default.removeItem(at: root)
            try? FileManager.default.removeItem(at: runtime)
        }
        let configuration = DesktopConfiguration(
            roots: [RepoRoot(alias: "planloop", path: root.path)],
            cloudBaseURL: "https://cloud.example",
            organizationSlug: "org",
            organizationId: "00000000-0000-0000-0000-000000000001",
            workspaceId: "00000000-0000-0000-0000-000000000002",
            membershipId: "00000000-0000-0000-0000-000000000003",
            projectRef: "project",
        )
        let rootHash = SHA256.hash(data: Data(root.standardizedFileURL.resolvingSymlinksInPath().path.utf8)).map { String(format: "%02x", $0) }.joined()
        let binding = ManagedMCPRepositoryBinding(
            root: configuration.roots[0],
            repositoryId: "repository-1",
            deviceRepositoryLocationId: "00000000-0000-4000-8000-000000000005",
            deviceRepositoryObservedAt: "2026-08-09T00:00:00.000Z",
            canonicalRepoPathHash: rootHash,
            locationRevision: 1,
            registryRevision: 1,
        )
        let store = ManagedMCPRuntimeConfigurationStore(runtimeDirectory: runtime)

        #expect(throws: ManagedMCPRuntimeError.invalidManagedBinding) {
            try store.materialize(
                configuration: configuration,
                deviceId: "device",
                workspaceId: configuration.workspaceId,
                repositoryId: "repository-1",
                activeGoalRef: "goal",
                authorityRevision: 1,
                repositoryBindings: [binding],
                provider: testPluginProvider(issuer: "https://team.cloudflareaccess.com"),
            )
        }
    }

    @Test
    @MainActor
    func rejectsInvalidPluginScopeAndNeverWritesDescriptor() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("PlanLoopManagedScopeRoot-\(UUID().uuidString)", isDirectory: true)
        let runtime = FileManager.default.temporaryDirectory.appendingPathComponent("PlanLoopManagedScopeRuntime-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer {
            try? FileManager.default.removeItem(at: root)
            try? FileManager.default.removeItem(at: runtime)
        }
        let configuration = DesktopConfiguration(
            roots: [RepoRoot(alias: "planloop", path: root.path)],
            cloudBaseURL: "https://cloud.example",
            organizationSlug: "org",
            organizationId: "00000000-0000-0000-0000-000000000001",
            workspaceId: "00000000-0000-0000-0000-000000000002",
            membershipId: "00000000-0000-0000-0000-000000000003",
            projectRef: "project",
        )
        let rootHash = SHA256.hash(data: Data(root.standardizedFileURL.resolvingSymlinksInPath().path.utf8)).map { String(format: "%02x", $0) }.joined()
        let binding = ManagedMCPRepositoryBinding(
            root: configuration.roots[0],
            repositoryId: "repository-1",
            deviceRepositoryLocationId: "00000000-0000-4000-8000-000000000005",
            deviceRepositoryObservedAt: "2026-08-09T00:00:00.000Z",
            canonicalRepoPathHash: rootHash,
            locationRevision: 1,
            registryRevision: 1,
        )
        let store = ManagedMCPRuntimeConfigurationStore(runtimeDirectory: runtime)

        #expect(throws: ManagedMCPRuntimeError.invalidManagedBinding) {
            try store.materialize(
                configuration: configuration,
                deviceId: "device",
                workspaceId: configuration.workspaceId,
                repositoryId: "repository-1",
                activeGoalRef: "goal",
                authorityRevision: 1,
                repositoryBindings: [binding],
                provider: testPluginProvider(scopes: ["openid", "scope with spaces"]),
            )
        }
        #expect(FileManager.default.fileExists(atPath: runtime.appendingPathComponent("managed-mcp-runtime.json").path) == false)
    }

    @Test
    @MainActor
    func materializesMultipleRepositoryMappingsWithoutChoosingAFirstRoot() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("PlanLoopManagedRoot-\(UUID().uuidString)", isDirectory: true)
        let secondRoot = FileManager.default.temporaryDirectory.appendingPathComponent("PlanLoopManagedSecondRoot-\(UUID().uuidString)", isDirectory: true)
        let runtime = FileManager.default.temporaryDirectory.appendingPathComponent("PlanLoopManagedRuntime-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: secondRoot, withIntermediateDirectories: true)
        defer {
            try? FileManager.default.removeItem(at: root)
            try? FileManager.default.removeItem(at: secondRoot)
            try? FileManager.default.removeItem(at: runtime)
        }
        try FileManager.default.createDirectory(at: runtime, withIntermediateDirectories: true)
        let store = ManagedMCPRuntimeConfigurationStore(runtimeDirectory: runtime)
        let firstRootHash = SHA256.hash(data: Data(root.standardizedFileURL.path.utf8)).map { String(format: "%02x", $0) }.joined()
        let secondRootHash = SHA256.hash(data: Data(secondRoot.standardizedFileURL.resolvingSymlinksInPath().path.utf8)).map { String(format: "%02x", $0) }.joined()
        let configuration = DesktopConfiguration(
            roots: [
                RepoRoot(alias: "planloop", path: root.path),
                RepoRoot(alias: "desktop_control", path: secondRoot.path),
            ],
            cloudBaseURL: "https://cloud.example",
            organizationSlug: "org",
            organizationId: "00000000-0000-0000-0000-000000000001",
            workspaceId: "00000000-0000-0000-0000-000000000002",
            membershipId: "00000000-0000-0000-0000-000000000003",
            projectRef: "project",
        )

        let result = try store.materialize(
            configuration: configuration,
            deviceId: "device",
            workspaceId: configuration.workspaceId,
            repositoryId: nil,
            activeGoalRef: "goal",
            authorityRevision: 1,
            repositoryBindings: [
                ManagedMCPRepositoryBinding(root: configuration.roots[0], repositoryId: "repository-1", deviceRepositoryLocationId: "00000000-0000-4000-8000-000000000005", deviceRepositoryObservedAt: "2026-08-09T00:00:00.000Z", canonicalRepoPathHash: firstRootHash, locationRevision: 2, registryRevision: 3),
                ManagedMCPRepositoryBinding(root: configuration.roots[1], repositoryId: "repository-2", deviceRepositoryLocationId: "00000000-0000-4000-8000-000000000006", deviceRepositoryObservedAt: "2026-08-09T00:00:00.000Z", canonicalRepoPathHash: secondRootHash, locationRevision: 4, registryRevision: 3),
            ],
            provider: testPluginProvider(),
        )
        let mappings = try JSONSerialization.jsonObject(with: Data(contentsOf: result.mappingsURL)) as? [String: Any]
        let rows = mappings?["mappings"] as? [[String: Any]]
        #expect(rows?.count == 2)
        #expect(Set(rows?.compactMap { $0["logicalRepoId"] as? String } ?? []) == ["repository-1", "repository-2"])
        #expect(result.rootAlias.isEmpty)
    }

    @Test
    @MainActor
    func fixedFingerprintVectorMatchesTypeScript() {
        let fingerprint = ManagedMCPRuntimeConfigurationStore.mappingFingerprintVector(
            deviceId: "device-fixed",
            workspaceId: "workspace-fixed",
            logicalRepoId: "repo-fixed",
            alias: "planloop",
            absolutePath: "/private/tmp/planloop-fixed-vector",
            mappingUpdatedAt: "2026-08-09T00:00:00.000Z",
            canonicalRepoPathHash: String(repeating: "a", count: 64),
            locationRevision: 3,
            registryRevision: 7,
            filesystemDeviceId: "16777244",
            filesystemInode: "70941",
        )
        #expect(fingerprint == "c65b980bf41fa9896d34da4a6b812c97b00e6c590206c005d42292d8ac4cba50")
    }

    @Test
    @MainActor
    func rejectsTwoLogicalRepositoriesBoundToTheSamePhysicalRoot() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("PlanLoopManagedDuplicateRoot-\(UUID().uuidString)", isDirectory: true)
        let runtime = FileManager.default.temporaryDirectory.appendingPathComponent("PlanLoopManagedDuplicateRuntime-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer {
            try? FileManager.default.removeItem(at: root)
            try? FileManager.default.removeItem(at: runtime)
        }
        let hash = SHA256.hash(data: Data(root.standardizedFileURL.resolvingSymlinksInPath().path.utf8)).map { String(format: "%02x", $0) }.joined()
        let first = RepoRoot(alias: "planloop", path: root.path)
        let second = RepoRoot(alias: "desktop_control", path: root.path)
        let configuration = DesktopConfiguration(roots: [first, second], cloudBaseURL: "https://cloud.example", organizationSlug: "org", organizationId: "org", workspaceId: "workspace", membershipId: "member", projectRef: "project")
        let store = ManagedMCPRuntimeConfigurationStore(runtimeDirectory: runtime)
        #expect(throws: ManagedMCPRuntimeError.invalidManagedBinding) {
            try store.materialize(
                configuration: configuration,
                deviceId: "device",
                workspaceId: "workspace",
                repositoryId: nil,
                activeGoalRef: "goal",
                authorityRevision: 1,
                repositoryBindings: [
                    ManagedMCPRepositoryBinding(root: first, repositoryId: "repo-1", deviceRepositoryLocationId: "00000000-0000-4000-8000-000000000005", deviceRepositoryObservedAt: "2026-08-09T00:00:00.000Z", canonicalRepoPathHash: hash, locationRevision: 1, registryRevision: 1),
                    ManagedMCPRepositoryBinding(root: second, repositoryId: "repo-2", deviceRepositoryLocationId: "00000000-0000-4000-8000-000000000006", deviceRepositoryObservedAt: "2026-08-09T00:00:00.000Z", canonicalRepoPathHash: hash, locationRevision: 2, registryRevision: 1),
                ],
                provider: testPluginProvider(),
            )
        }
    }

    @Test
    @MainActor
    func rejectsSymlinkAliasesBoundToTheSameFilesystemIdentity() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("PlanLoopManagedSymlinkRoot-\(UUID().uuidString)", isDirectory: true)
        let link = FileManager.default.temporaryDirectory.appendingPathComponent("PlanLoopManagedSymlinkLink-\(UUID().uuidString)")
        let runtime = FileManager.default.temporaryDirectory.appendingPathComponent("PlanLoopManagedSymlinkRuntime-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: root)
        defer {
            try? FileManager.default.removeItem(at: link)
            try? FileManager.default.removeItem(at: root)
            try? FileManager.default.removeItem(at: runtime)
        }
        let hash = SHA256.hash(data: Data(root.standardizedFileURL.resolvingSymlinksInPath().path.utf8)).map { String(format: "%02x", $0) }.joined()
        let planloop = RepoRoot(alias: "planloop", path: root.path)
        let linked = RepoRoot(alias: "desktop_control", path: link.path)
        let configuration = DesktopConfiguration(roots: [planloop, linked], cloudBaseURL: "https://cloud.example", organizationSlug: "org", organizationId: "org", workspaceId: "workspace", membershipId: "member", projectRef: "project")
        let store = ManagedMCPRuntimeConfigurationStore(runtimeDirectory: runtime)

        #expect(throws: ManagedMCPRuntimeError.invalidManagedBinding) {
            try store.materialize(
                configuration: configuration,
                deviceId: "device",
                workspaceId: "workspace",
                repositoryId: nil,
                activeGoalRef: "goal",
                authorityRevision: 1,
                repositoryBindings: [
                    ManagedMCPRepositoryBinding(root: planloop, repositoryId: "repo-1", deviceRepositoryLocationId: "00000000-0000-4000-8000-000000000005", deviceRepositoryObservedAt: "2026-08-09T00:00:00.000Z", canonicalRepoPathHash: hash, locationRevision: 1, registryRevision: 1),
                    ManagedMCPRepositoryBinding(root: linked, repositoryId: "repo-2", deviceRepositoryLocationId: "00000000-0000-4000-8000-000000000006", deviceRepositoryObservedAt: "2026-08-09T00:00:00.000Z", canonicalRepoPathHash: hash, locationRevision: 2, registryRevision: 1),
                ],
                provider: testPluginProvider(),
            )
        }
    }
}
