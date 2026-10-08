import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite(.serialized)
struct ProductVerifierRuntimeRegistryV1Tests {
    @Test
    func goalSelectsVerifierAndTimeoutButCannotSelectArtifactsOrPolicy() throws {
        let parent = try temporaryRoot()
        defer { try? FileManager.default.removeItem(at: parent) }
        let fixture = try ProductVerifierRuntimeRegistryFixture(parent: parent)
        let registry = try fixture.load()
        let result = try RegisteredVerifierResolverV1.resolve(contract(), registry: registry)
        #expect(result.qemuExecutableURL.path == fixture.contentsRoot.appendingPathComponent(ProductVerifierRuntimeRegistryV1.qemuRelativePath).path)
        #expect(result.timeout == 2)
        for key in ["qemuExecutablePath", "qemuExecutableSha256", "guestImagePath", "guestImageSha256", "command", "network", "scratch", "workingDirectory"] {
            #expect(throws: RegisteredVerifierResolverV1Error.invalidParameters) {
                try RegisteredVerifierResolverV1.resolve(contract(extra: [key: .string("caller-selected")]), registry: registry)
            }
        }
        for value in [GenesisJSONValue.string("2000"), .number(99), .number(300_001), .number(100.5), .number(.infinity), .number(.nan)] {
            #expect(throws: RegisteredVerifierResolverV1Error.invalidParameters) { try RegisteredVerifierResolverV1.resolve(contract(timeout: value), registry: registry) }
        }
        for (id, version, policy) in [("other", RegisteredVerifierV1.version, RegisteredVerifierV1.policyVersion), (RegisteredVerifierV1.qemuReadonlyCandidateId, "other", RegisteredVerifierV1.policyVersion), (RegisteredVerifierV1.qemuReadonlyCandidateId, RegisteredVerifierV1.version, "other")] {
            let changed = GoalVerificationContract(verifierId: id, verifierVersion: version, verifierPolicyVersion: policy, typedParameters: ["timeoutMs": .number(2_000)], expectedResult: ["status": .string("PASS")])
            #expect(throws: RegisteredVerifierResolverV1Error.unsupportedVerifier) { try RegisteredVerifierResolverV1.resolve(changed, registry: registry) }
        }
    }

    @Test
    func rejectsAbsentMalformedOrExpandedPackagingAuthority() throws {
        let parent = try temporaryRoot()
        defer { try? FileManager.default.removeItem(at: parent) }
        let fixture = try ProductVerifierRuntimeRegistryFixture(parent: parent)
        let original = try Data(contentsOf: fixture.manifestURL)
        let base = try #require(JSONSerialization.jsonObject(with: original) as? [String: Any])
        for (key, value) in [("schemaVersion", true as Any), ("verifierVersion", "other"), ("runtimeProfile", "other"), ("guestInitrdSha256", "bad"), ("qemuExecutablePath", "/usr/bin/other")] {
            var changed = base; changed[key] = value
            try JSONSerialization.data(withJSONObject: changed).write(to: fixture.manifestURL)
            #expect(throws: ProductVerifierRuntimeRegistryV1Error.invalidManifest) { try fixture.load() }
        }
        try Data(repeating: 0, count: 8_193).write(to: fixture.manifestURL)
        #expect(throws: ProductVerifierRuntimeRegistryV1Error.artifactAuthorityUnavailable) { try fixture.load() }
        try FileManager.default.removeItem(at: fixture.manifestURL)
        #expect(throws: ProductVerifierRuntimeRegistryV1Error.artifactAuthorityUnavailable) { try fixture.load() }
    }

    @Test
    func rejectsNonExecutableNonRegularAndLinkedRuntimeArtifacts() throws {
        let parent = try temporaryRoot()
        defer { try? FileManager.default.removeItem(at: parent) }
        let fixture = try ProductVerifierRuntimeRegistryFixture(parent: parent)
        let qemu = fixture.contentsRoot.appendingPathComponent(ProductVerifierRuntimeRegistryV1.qemuRelativePath)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: qemu.path)
        #expect(throws: ProductVerifierRuntimeRegistryV1Error.artifactPathRejected) { try fixture.load() }
        try FileManager.default.removeItem(at: qemu)
        try FileManager.default.createDirectory(at: qemu, withIntermediateDirectories: false)
        #expect(throws: ProductVerifierRuntimeRegistryV1Error.artifactPathRejected) { try fixture.load() }
        try FileManager.default.removeItem(at: qemu)
        let external = parent.appendingPathComponent("external-qemu")
        try Data("fixture".utf8).write(to: external)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: external.path)
        try FileManager.default.createSymbolicLink(at: qemu, withDestinationURL: external)
        #expect(throws: ProductVerifierRuntimeRegistryV1Error.artifactPathRejected) { try fixture.load() }
        try FileManager.default.removeItem(at: qemu)
        let bin = qemu.deletingLastPathComponent()
        try FileManager.default.removeItem(at: bin)
        let externalDirectory = parent.appendingPathComponent("external-bin")
        try FileManager.default.createDirectory(at: externalDirectory, withIntermediateDirectories: false)
        try Data("fixture".utf8).write(to: externalDirectory.appendingPathComponent(qemu.lastPathComponent))
        try FileManager.default.createSymbolicLink(at: bin, withDestinationURL: externalDirectory)
        #expect(throws: ProductVerifierRuntimeRegistryV1Error.artifactPathRejected) { try fixture.load() }
    }

    @Test @MainActor
    func missingProductArtifactStopsBeforeMaterializer() async throws {
        var materializationCount = 0
        let service = CandidateBoundVerifierExecutionV1(
            materializer: { _, _, _ in materializationCount += 1; throw CandidateVerifierMaterializerV1Error.materializationFailed },
            runner: QemuReadonlyVerifierRunnerV1(runtimeRegistry: { throw ProductVerifierRuntimeRegistryV1Error.artifactAuthorityUnavailable }),
        )
        do {
            _ = try await service.execute(candidate: CandidateVerifierMaterialInputV1(baselineCommit: String(repeating: "a", count: 40), binaryPatch: Data("patch".utf8), files: [], candidateContentDigest: String(repeating: "b", count: 64)), registeredRepository: RepoRoot(alias: "fixture", path: "/private/tmp"), scratchRoot: URL(fileURLWithPath: "/private/tmp"), verification: contract())
            Issue.record("Missing registry must fail closed")
        } catch let error as ProductVerifierRuntimeRegistryV1Error { #expect(error == .artifactAuthorityUnavailable) }
        #expect(materializationCount == 0)
    }

    @Test
    func privateLibraryClosureRejectsManifestDriftExtrasAndSymlinks() throws {
        let parent = try temporaryRoot()
        defer { try? FileManager.default.removeItem(at: parent) }
        let fixture = try ProductVerifierRuntimeRegistryFixture(parent: parent, libraries: ["libfixture.1.dylib": Data("library".utf8)])
        #expect(try fixture.load().resolve(timeout: 1).qemuDependencies.count == 1)
        let dependencyManifest = fixture.runtimeRoot.appendingPathComponent(ProductVerifierRuntimeRegistryV1.dependencyManifestRelativePath)
        let original = try Data(contentsOf: dependencyManifest)
        try Data("tampered".utf8).write(to: dependencyManifest)
        #expect(throws: ProductVerifierRuntimeRegistryV1Error.dependencyManifestIdentityMismatch) { try fixture.load() }
        try original.write(to: dependencyManifest)
        let libraryRoot = fixture.contentsRoot.appendingPathComponent(ProductVerifierRuntimeRegistryV1.libraryRelativePath)
        let extra = libraryRoot.appendingPathComponent("libextra.dylib")
        try Data().write(to: extra)
        #expect(throws: ProductVerifierRuntimeRegistryV1Error.artifactPathRejected) { try fixture.load() }
        try FileManager.default.removeItem(at: extra)
        let library = libraryRoot.appendingPathComponent("libfixture.1.dylib")
        try FileManager.default.removeItem(at: library)
        #expect(throws: ProductVerifierRuntimeRegistryV1Error.artifactPathRejected) { try fixture.load() }
        let external = parent.appendingPathComponent("external-library")
        try Data("library".utf8).write(to: external)
        try FileManager.default.createSymbolicLink(at: library, withDestinationURL: external)
        #expect(throws: ProductVerifierRuntimeRegistryV1Error.artifactPathRejected) { try fixture.load() }
    }

    private func contract(timeout: GenesisJSONValue = .number(2_000), extra: [String: GenesisJSONValue] = [:]) -> GoalVerificationContract {
        var parameters = extra; parameters["timeoutMs"] = timeout
        return GoalVerificationContract(verifierId: RegisteredVerifierV1.qemuReadonlyCandidateId, verifierVersion: RegisteredVerifierV1.version, verifierPolicyVersion: RegisteredVerifierV1.policyVersion, typedParameters: parameters, expectedResult: ["status": .string("PASS")])
    }
    private func temporaryRoot() throws -> URL {
        let root = FileManager.default.temporaryDirectory.resolvingSymlinksInPath().appendingPathComponent("product-verifier-registry-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        return root
    }
}
