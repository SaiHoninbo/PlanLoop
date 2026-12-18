import CryptoKit
import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite(.serialized)
struct CandidateBoundVerifierExecutionV1Tests {
    @Test
    func materializerSupportsRegularDeleteAndRenameEntries() throws {
        let parent = temporaryDirectory("candidate-materializer")
        defer { try? FileManager.default.removeItem(at: parent) }
        let repo = try CandidateRepoFixture(parent: parent)
        let entries = [
            CandidateVerifierEntryV1(path: "Sources/old.swift", bytes: Data(), kind: .deletedFile),
            CandidateVerifierEntryV1(path: "Sources/new.swift", bytes: Data("let renamed = true\n".utf8), kind: .renamedFile, renamedFrom: "Sources/old.swift"),
        ]
        let patch = try repo.makePatch(entries)
        let digest = try ProviderContractV11.candidateContentIdentityV1Digest(
            baselineCommit: repo.baselineCommit,
            binaryPatch: patch,
            files: entries.map { ($0.path, $0.bytes) },
        )
        let materialized = try CandidateVerifierMaterializerV1.materialize(
            input: CandidateVerifierMaterialInputV1(
                baselineCommit: repo.baselineCommit,
                binaryPatch: patch,
                files: entries,
                candidateContentDigest: digest,
            ),
            registeredRepository: repo.registeredRoot,
            under: parent,
        )
        defer { try? materialized.dispose() }

        #expect(materialized.candidateContentDigest == digest)
        #expect(materialized.materializedPaths == ["README.md", "Sources/new.swift", "Sources/untouched.swift"])
        #expect(FileManager.default.fileExists(atPath: materialized.rootURL.appendingPathComponent("README.md").path))
        #expect(try String(contentsOf: materialized.rootURL.appendingPathComponent("README.md"), encoding: .utf8) == "baseline\n")
        #expect(try String(contentsOf: materialized.rootURL.appendingPathComponent("Sources/untouched.swift"), encoding: .utf8) == "untouched baseline\n")
        #expect(FileManager.default.fileExists(atPath: materialized.rootURL.appendingPathComponent("Sources/new.swift").path))
        #expect(!FileManager.default.fileExists(atPath: materialized.rootURL.appendingPathComponent("Sources/old.swift").path))
    }

    @Test
    func materializerRejectsUnsupportedShapesAndIdentityMismatch() throws {
        let parent = temporaryDirectory("candidate-materializer-reject")
        defer { try? FileManager.default.removeItem(at: parent) }
        let repo = try CandidateRepoFixture(parent: parent)
        let validEntries = [CandidateVerifierEntryV1(path: "README.md", bytes: Data("candidate\n".utf8))]
        let patch = try repo.makePatch(validEntries)
        let digest = try ProviderContractV11.candidateContentIdentityV1Digest(
            baselineCommit: repo.baselineCommit,
            binaryPatch: patch,
            files: validEntries.map { ($0.path, $0.bytes) },
        )

        #expect(throws: CandidateVerifierMaterializerV1Error.unsupportedEntry) {
            try CandidateVerifierMaterializerV1.materialize(
                input: CandidateVerifierMaterialInputV1(
                    baselineCommit: repo.baselineCommit,
                    binaryPatch: Data("patch".utf8),
                    files: [CandidateVerifierEntryV1(path: "link", bytes: Data(), kind: .symlink)],
                    candidateContentDigest: digest,
                ),
                registeredRepository: repo.registeredRoot,
                under: parent,
            )
        }
        #expect(throws: CandidateVerifierMaterializerV1Error.candidateIdentityMismatch) {
            try CandidateVerifierMaterializerV1.materialize(
                input: CandidateVerifierMaterialInputV1(
                    baselineCommit: repo.baselineCommit,
                    binaryPatch: patch,
                    files: validEntries,
                    candidateContentDigest: String(repeating: "0", count: 64),
                ),
                registeredRepository: repo.registeredRoot,
                under: parent,
            )
        }
    }

    @Test
    func rejectsPatchChangesOutsideEscrowChangedPaths() throws {
        let parent = temporaryDirectory("candidate-materializer-scope")
        defer { try? FileManager.default.removeItem(at: parent) }
        let repo = try CandidateRepoFixture(parent: parent)
        let entries = [CandidateVerifierEntryV1(path: "README.md", bytes: Data("candidate\n".utf8))]
        try repo.modifyUnrepresentedBaselineFile()
        let patch = try repo.makePatch(entries)
        let digest = try ProviderContractV11.candidateContentIdentityV1Digest(
            baselineCommit: repo.baselineCommit,
            binaryPatch: patch,
            files: entries.map { ($0.path, $0.bytes) },
        )
        #expect(throws: CandidateVerifierMaterializerV1Error.patchFileSetMismatch) {
            try CandidateVerifierMaterializerV1.materialize(
                input: CandidateVerifierMaterialInputV1(
                    baselineCommit: repo.baselineCommit,
                    binaryPatch: patch,
                    files: entries,
                    candidateContentDigest: digest,
                ),
                registeredRepository: repo.registeredRoot,
                under: parent,
            )
        }
    }

    @Test
    func rejectsMissingBaselineCommitAndMismatchedRegisteredRemote() throws {
        let parent = temporaryDirectory("candidate-materializer-authority")
        defer { try? FileManager.default.removeItem(at: parent) }
        let repo = try CandidateRepoFixture(parent: parent)
        let entries = [CandidateVerifierEntryV1(path: "README.md", bytes: Data("candidate\n".utf8))]
        let patch = try repo.makePatch(entries)
        let missingBaseline = String(repeating: "0", count: 40)
        let missingDigest = try ProviderContractV11.candidateContentIdentityV1Digest(
            baselineCommit: missingBaseline,
            binaryPatch: patch,
            files: entries.map { ($0.path, $0.bytes) },
        )
        #expect(throws: CandidateVerifierMaterializerV1Error.baselineUnavailable) {
            try CandidateVerifierMaterializerV1.materialize(
                input: CandidateVerifierMaterialInputV1(
                    baselineCommit: missingBaseline,
                    binaryPatch: patch,
                    files: entries,
                    candidateContentDigest: missingDigest,
                ),
                registeredRepository: repo.registeredRoot,
                under: parent,
            )
        }

        var mismatchedRoot = repo.registeredRoot
        mismatchedRoot.normalizedRemoteIdentity = DesktopStore.normalizeRemoteIdentity("https://example.invalid/other/repository.git")
        let digest = try ProviderContractV11.candidateContentIdentityV1Digest(
            baselineCommit: repo.baselineCommit,
            binaryPatch: patch,
            files: entries.map { ($0.path, $0.bytes) },
        )
        #expect(throws: CandidateVerifierMaterializerV1Error.repositoryRemoteMismatch) {
            try CandidateVerifierMaterializerV1.materialize(
                input: CandidateVerifierMaterialInputV1(
                    baselineCommit: repo.baselineCommit,
                    binaryPatch: patch,
                    files: entries,
                    candidateContentDigest: digest,
                ),
                registeredRepository: mismatchedRoot,
                under: parent,
            )
        }
    }

    @Test
    func resolverRejectsUnknownOrFreeFormVerifier() throws {
        let parent = temporaryDirectory("registry-resolver")
        defer { try? FileManager.default.removeItem(at: parent) }
        let registry = try ProductVerifierRuntimeRegistryFixture(parent: parent).load()
        let parameters: [String: GenesisJSONValue] = ["timeoutMs": .number(1_000)]
        let contract = GoalVerificationContract(
            verifierId: RegisteredVerifierV1.qemuReadonlyCandidateId,
            verifierVersion: RegisteredVerifierV1.version,
            verifierPolicyVersion: RegisteredVerifierV1.policyVersion,
            typedParameters: parameters,
            expectedResult: ["status": .string("PASS")],
        )
        #expect(try RegisteredVerifierResolverV1.resolve(contract, registry: registry).timeout == 1)

        let freeForm = GoalVerificationContract(
            verifierId: RegisteredVerifierV1.qemuReadonlyCandidateId,
            verifierVersion: RegisteredVerifierV1.version,
            verifierPolicyVersion: RegisteredVerifierV1.policyVersion,
            typedParameters: parameters,
            expectedResult: ["status": .string("PASS")],
            freeFormCommand: true,
        )
        #expect(throws: RegisteredVerifierResolverV1Error.freeFormCommandForbidden) {
            try RegisteredVerifierResolverV1.resolve(freeForm, registry: registry)
        }
    }

    @Test
    @MainActor
    func runnerRequiresReadonlyCandidateAndReturnsBoundedResult() async throws {
        let parent = temporaryDirectory("candidate-runner")
        defer { try? FileManager.default.removeItem(at: parent) }
        let repo = try CandidateRepoFixture(parent: parent)
        let fileBytes = Data("candidate\n".utf8)
        let entries = [CandidateVerifierEntryV1(path: "README.md", bytes: fileBytes)]
        let patch = try repo.makePatch(entries)
        let digest = try ProviderContractV11.candidateContentIdentityV1Digest(
            baselineCommit: repo.baselineCommit,
            binaryPatch: patch,
            files: [("README.md", fileBytes)],
        )
        let candidate = try CandidateVerifierMaterializerV1.materialize(
            input: CandidateVerifierMaterialInputV1(
                baselineCommit: repo.baselineCommit,
                binaryPatch: patch,
                files: entries,
                candidateContentDigest: digest,
            ),
            registeredRepository: repo.registeredRoot,
            under: parent,
        )
        defer { try? candidate.dispose() }

        let registry = try ProductVerifierRuntimeRegistryFixture(
            parent: parent, qemu: Data("qemu-binary".utf8), guest: Data("guest-image".utf8)
        ).load()
        let contract = GoalVerificationContract(
            verifierId: RegisteredVerifierV1.qemuReadonlyCandidateId,
            verifierVersion: RegisteredVerifierV1.version,
            verifierPolicyVersion: RegisteredVerifierV1.policyVersion,
            typedParameters: [
                "timeoutMs": .number(2_000),
            ],
            expectedResult: ["status": .string("PASS")],
        )
        let guestPayload: [String: Any] = [
            "schemaVersion": 2,
            "candidateContentDigest": digest,
            "status": "PASS",
            "candidateMount": "ro",
            "scratchMount": "rw",
            "mutationSucceeded": false, "observedCandidateContentDigest": digest, "verificationInputDigest": "$INPUT_DIGEST", "candidateTreeSha256": "$TREE_DIGEST", "candidateTreeUnchanged": true, "isolationProbePassed": true, "networkAbsent": true,
            "references": ["guest-proof-1"],
        ]
        let guestJSON = String(data: try JSONSerialization.data(withJSONObject: guestPayload), encoding: .utf8)!
        let fake = FakeVerifierProcess(output: "PLANLOOP_VERIFIER_RESULT_V1 " + guestJSON)
        let runner = QemuReadonlyVerifierRunnerV1(processFactory: { fake }, runtimeRegistry: { registry })
        let registered = registry.resolve(timeout: 2)
        let approval = CandidateVerifierRuntimeApprovalV1(
            schemaVersion: 1,
            state: "APPROVED",
            approvalDigest: String(repeating: "a", count: 64),
            qemuExecutableSha256: registered.qemuExecutableSha256,
            qemuDependencyManifestSha256: registered.qemuDependencyManifestSha256,
            guestKernelSha256: registered.guestKernelSha256,
            guestInitrdSha256: registered.guestInitrdSha256,
        )
        var verifierProcessStarted = false
        let result = try await runner.run(
            materializedCandidate: candidate,
            candidateInput: CandidateVerifierMaterialInputV1(baselineCommit: repo.baselineCommit, binaryPatch: patch, files: entries, candidateContentDigest: digest),
            contract: contract,
            runtimeApproval: approval,
            onProcessStarted: { verifierProcessStarted = true },
        )

        #expect(verifierProcessStarted)
        #expect(result.executionResult == .passed)
        #expect(result.candidateContentDigest == digest)
        #expect(result.runtimeIdentity.candidateMountMode == "ro")
        #expect(result.runtimeIdentity.scratchMountMode == "rw")
        #expect(approval.matches(CandidateIntegrityRuntimeIdentityV1(result.runtimeIdentity)))
        #expect(fake.arguments.contains(where: { $0.contains("readonly=on") }))

        let productPayload: [String: Any] = [
            "schemaVersion": 2,
            "candidateContentDigest": digest,
            "status": "PASS",
            "candidateMount": "ro",
            "scratchMount": "rw",
            "mutationSucceeded": false, "observedCandidateContentDigest": digest, "verificationInputDigest": "$INPUT_DIGEST", "candidateTreeSha256": "$TREE_DIGEST", "candidateTreeUnchanged": true, "isolationProbePassed": true, "networkAbsent": true,
            "references": [],
        ]
        let productJSON = String(data: try JSONSerialization.data(withJSONObject: productPayload), encoding: .utf8)!
        let productProcess = FakeVerifierProcess(output: "PLANLOOP_VERIFIER_RESULT_V1 " + productJSON)
        let productService = CandidateBoundVerifierExecutionV1(
            runner: QemuReadonlyVerifierRunnerV1(processFactory: { productProcess }, runtimeRegistry: { registry }),
        )
        let productResult = try await productService.execute(
            candidate: CandidateVerifierMaterialInputV1(
                baselineCommit: repo.baselineCommit,
                binaryPatch: patch,
                files: entries,
                candidateContentDigest: digest,
            ),
            registeredRepository: repo.registeredRoot,
            scratchRoot: parent,
            verification: contract,
        )
        #expect(productResult.executionResult == .passed)
    }

    @Test @MainActor
    func productVerifierStopsBeforeMaterializationWhenCloudApprovalIsUnavailableOrMismatched() async throws {
        let fixture = try makeRunnerFixture(status: "PASS", mutationSucceeded: false)
        defer { try? fixture.candidate.dispose(); try? FileManager.default.removeItem(at: fixture.parent) }
        let registered = fixture.registry.resolve(timeout: 2)
        var materializations = 0
        let execution = CandidateBoundVerifierExecutionV1(
            materializer: { _, _, _ in
                materializations += 1
                return fixture.candidate
            },
            runner: QemuReadonlyVerifierRunnerV1(processFactory: { fixture.process }, runtimeRegistry: { fixture.registry }),
        )
        let registeredRepository = RepoRoot(alias: "fixture", path: fixture.parent.path)
        for state in ["UNAVAILABLE", "APPROVED"] {
            let approval = CandidateVerifierRuntimeApprovalV1(
                schemaVersion: 1,
                state: state,
                approvalDigest: String(repeating: "a", count: 64),
                qemuExecutableSha256: registered.qemuExecutableSha256,
                qemuDependencyManifestSha256: registered.qemuDependencyManifestSha256,
                guestKernelSha256: registered.guestKernelSha256,
                guestInitrdSha256: registered.guestInitrdSha256 == String(repeating: "0", count: 64)
                    ? String(repeating: "1", count: 64) : String(repeating: "0", count: 64),
            )
            do {
                _ = try await execution.execute(
                    candidate: fixture.input,
                    registeredRepository: registeredRepository,
                    scratchRoot: fixture.parent,
                    verification: fixture.contract,
                    runtimeApproval: approval,
                )
                Issue.record("Cloud approval must match before materialization")
            } catch let error as QemuReadonlyVerifierRunnerV1Error {
                #expect(error == .runtimeApprovalMismatch)
            }
        }
        #expect(materializations == 0)
        #expect(fixture.process.startCount == 0)
    }

    @Test
    @MainActor
    func runnerRejectsGuestMutationEvidence() async throws {
        let fixture = try makeRunnerFixture(status: "PASS", mutationSucceeded: true)
        defer { try? fixture.candidate.dispose(); try? FileManager.default.removeItem(at: fixture.parent) }
        let runner = QemuReadonlyVerifierRunnerV1(processFactory: { fixture.process }, runtimeRegistry: { fixture.registry })
        var verifierProcessStarted = false
        do {
            _ = try await runner.run(
                materializedCandidate: fixture.candidate,
                candidateInput: fixture.input,
                contract: fixture.contract,
                onProcessStarted: { verifierProcessStarted = true },
            )
            Issue.record("Guest mutation evidence must fail closed")
        } catch let error as QemuReadonlyVerifierRunnerV1Error {
            #expect(error == .mutationDetected)
        }
        #expect(verifierProcessStarted, "post-launch verification failures remain terminal for same-Run retry purposes")
    }

    @Test
    @MainActor
    func runnerDoesNotReportProcessStartedWhenCandidatePreflightFails() async throws {
        let fixture = try makeRunnerFixture(status: "PASS", mutationSucceeded: false)
        defer { try? fixture.candidate.dispose(); try? FileManager.default.removeItem(at: fixture.parent) }
        try fixture.candidate.dispose()
        var verifierProcessStarted = false
        do {
            _ = try await QemuReadonlyVerifierRunnerV1(processFactory: { fixture.process }, runtimeRegistry: { fixture.registry })
                .run(
                    materializedCandidate: fixture.candidate,
                    candidateInput: fixture.input,
                    contract: fixture.contract,
                    onProcessStarted: { verifierProcessStarted = true },
                )
            Issue.record("Missing candidate root must fail before process launch")
        } catch let error as QemuReadonlyVerifierRunnerV1Error {
            #expect(error == .candidateRootUnavailable)
        }
        #expect(!verifierProcessStarted)
    }

    @Test
    @MainActor
    func runnerDoesNotReportProcessStartedWhenOperatingSystemLaunchFails() async throws {
        let fixture = try makeRunnerFixture(status: "PASS", mutationSucceeded: false)
        defer { try? fixture.candidate.dispose(); try? FileManager.default.removeItem(at: fixture.parent) }
        fixture.process.failsToStart = true
        var verifierProcessStarted = false
        do {
            _ = try await QemuReadonlyVerifierRunnerV1(processFactory: { fixture.process }, runtimeRegistry: { fixture.registry })
                .run(
                    materializedCandidate: fixture.candidate,
                    candidateInput: fixture.input,
                    contract: fixture.contract,
                    onProcessStarted: { verifierProcessStarted = true },
                )
            Issue.record("A failed OS process launch must fail closed")
        } catch let error as QemuReadonlyVerifierRunnerV1Error {
            #expect(error == .processStartFailed)
        }
        #expect(!verifierProcessStarted)
        #expect(fixture.process.startCount == 1)
    }

    @Test
    @MainActor
    func runnerRejectsMountPolicyDrift() async throws {
        let candidateMountFixture = try makeRunnerFixture(status: "PASS", mutationSucceeded: false, candidateMount: "rw")
        defer { try? candidateMountFixture.candidate.dispose(); try? FileManager.default.removeItem(at: candidateMountFixture.parent) }
        do {
            _ = try await QemuReadonlyVerifierRunnerV1(processFactory: { candidateMountFixture.process }, runtimeRegistry: { candidateMountFixture.registry })
                .run(materializedCandidate: candidateMountFixture.candidate, candidateInput: candidateMountFixture.input, contract: candidateMountFixture.contract)
            Issue.record("A writable candidate mount must fail closed")
        } catch let error as QemuReadonlyVerifierRunnerV1Error {
            #expect(error == .candidateMountNotReadonly)
        }

        let scratchFixture = try makeRunnerFixture(status: "PASS", mutationSucceeded: false, scratchMount: "ro")
        defer { try? scratchFixture.candidate.dispose(); try? FileManager.default.removeItem(at: scratchFixture.parent) }
        do {
            _ = try await QemuReadonlyVerifierRunnerV1(processFactory: { scratchFixture.process }, runtimeRegistry: { scratchFixture.registry })
                .run(materializedCandidate: scratchFixture.candidate, candidateInput: scratchFixture.input, contract: scratchFixture.contract)
            Issue.record("A non-writable scratch mount must fail closed")
        } catch let error as QemuReadonlyVerifierRunnerV1Error {
            #expect(error == .scratchMountNotWritable)
        }
    }

    @Test
    @MainActor
    func runnerRejectsMalformedAndAbnormalGuestResults() async throws {
        let malformed = try makeRunnerFixture(status: "PASS", mutationSucceeded: false)
        malformed.process.output = "not a verifier result"
        defer { try? malformed.candidate.dispose(); try? FileManager.default.removeItem(at: malformed.parent) }
        do {
            _ = try await QemuReadonlyVerifierRunnerV1(processFactory: { malformed.process }, runtimeRegistry: { malformed.registry })
                .run(materializedCandidate: malformed.candidate, candidateInput: malformed.input, contract: malformed.contract)
            Issue.record("Malformed guest output must fail closed")
        } catch let error as QemuReadonlyVerifierRunnerV1Error {
            #expect(error == .malformedResult)
        }

        let abnormal = try makeRunnerFixture(status: "PASS", mutationSucceeded: false, exitStatus: 9)
        defer { try? abnormal.candidate.dispose(); try? FileManager.default.removeItem(at: abnormal.parent) }
        do {
            _ = try await QemuReadonlyVerifierRunnerV1(processFactory: { abnormal.process }, runtimeRegistry: { abnormal.registry })
                .run(materializedCandidate: abnormal.candidate, candidateInput: abnormal.input, contract: abnormal.contract)
            Issue.record("Abnormal guest exit must fail closed")
        } catch let error as QemuReadonlyVerifierRunnerV1Error {
            #expect(error == .abnormalExit(9))
        }
    }

    @Test
    @MainActor
    func runnerTimesOutWithoutGuestExit() async throws {
        let fixture = try makeRunnerFixture(status: "PASS", mutationSucceeded: false, timeoutMs: 100, completesImmediately: false)
        defer { try? fixture.candidate.dispose(); try? FileManager.default.removeItem(at: fixture.parent) }
        do {
            _ = try await QemuReadonlyVerifierRunnerV1(processFactory: { fixture.process }, runtimeRegistry: { fixture.registry })
                .run(materializedCandidate: fixture.candidate, candidateInput: fixture.input, contract: fixture.contract)
            Issue.record("A guest that never exits must time out")
        } catch let error as QemuReadonlyVerifierRunnerV1Error {
            #expect(error == .timedOut)
        }
    }

    @Test @MainActor
    func runnerParsesSerialCRLFWithoutAbsorbingShutdownOutput() async throws {
        let fixture = try makeRunnerFixture(status: "PASS", mutationSucceeded: false)
        defer { try? fixture.candidate.dispose(); try? FileManager.default.removeItem(at: fixture.parent) }
        fixture.process.output += "\r\n[1.234] reboot: Power down\r\n"
        let result = try await QemuReadonlyVerifierRunnerV1(processFactory: { fixture.process }, runtimeRegistry: { fixture.registry }).run(materializedCandidate: fixture.candidate, candidateInput: fixture.input, contract: fixture.contract)
        #expect(result.executionResult == .passed)
    }

    @Test
    @MainActor
    func runnerRejectsWrongQemuAndGuestIdentities() async throws {
        let qemuFixture = try makeRunnerFixture(status: "PASS", mutationSucceeded: false, qemuDigestOverride: String(repeating: "0", count: 64))
        defer { try? qemuFixture.candidate.dispose(); try? FileManager.default.removeItem(at: qemuFixture.parent) }
        do {
            _ = try await QemuReadonlyVerifierRunnerV1(processFactory: { qemuFixture.process }, runtimeRegistry: { qemuFixture.registry })
                .run(materializedCandidate: qemuFixture.candidate, candidateInput: qemuFixture.input, contract: qemuFixture.contract)
            Issue.record("A changed QEMU identity must fail closed")
        } catch let error as QemuReadonlyVerifierRunnerV1Error {
            #expect(error == .executableIdentityMismatch)
        }

        let guestFixture = try makeRunnerFixture(status: "PASS", mutationSucceeded: false, guestDigestOverride: String(repeating: "1", count: 64))
        defer { try? guestFixture.candidate.dispose(); try? FileManager.default.removeItem(at: guestFixture.parent) }
        do {
            _ = try await QemuReadonlyVerifierRunnerV1(processFactory: { guestFixture.process }, runtimeRegistry: { guestFixture.registry })
                .run(materializedCandidate: guestFixture.candidate, candidateInput: guestFixture.input, contract: guestFixture.contract)
            Issue.record("A changed guest identity must fail closed")
        } catch let error as QemuReadonlyVerifierRunnerV1Error {
            #expect(error == .guestInitrdIdentityMismatch)
        }
    }

    @Test @MainActor
    func runnerRejectsKernelInitrdAndLibraryDriftBeforeProcessStarts() async throws {
        for scenario in ["kernel-missing", "kernel-digest", "initrd-missing", "initrd-linked", "library-digest"] {
            let fixture = try makeRunnerFixture(status: "PASS", mutationSucceeded: false)
            defer { try? fixture.candidate.dispose(); try? FileManager.default.removeItem(at: fixture.parent) }
            let runtime = try ProductVerifierRuntimeRegistryFixture(parent: fixture.parent, libraries: ["libfixture.dylib": Data("library".utf8)]).load()
            let artifacts = runtime.resolve(timeout: 1)
            let expected: QemuReadonlyVerifierRunnerV1Error
            switch scenario {
            case "kernel-missing": try FileManager.default.removeItem(at: artifacts.guestKernelURL); expected = .guestKernelUnavailable
            case "kernel-digest": try Data("tampered".utf8).write(to: artifacts.guestKernelURL); expected = .guestKernelIdentityMismatch
            case "initrd-missing": try FileManager.default.removeItem(at: artifacts.guestInitrdURL); expected = .guestInitrdUnavailable
            case "initrd-linked":
                try FileManager.default.removeItem(at: artifacts.guestInitrdURL)
                try FileManager.default.createSymbolicLink(at: artifacts.guestInitrdURL, withDestinationURL: artifacts.guestKernelURL)
                expected = .guestInitrdUnavailable
            default: try Data("tampered".utf8).write(to: artifacts.qemuDependencies[0].url); expected = .dependencyIdentityMismatch
            }
            do {
                _ = try await QemuReadonlyVerifierRunnerV1(processFactory: { fixture.process }, runtimeRegistry: { runtime }).run(materializedCandidate: fixture.candidate, candidateInput: fixture.input, contract: fixture.contract)
                Issue.record("Changed boot/dependency artifact must reject: \(scenario)")
            } catch let error as QemuReadonlyVerifierRunnerV1Error { #expect(error == expected) }
            #expect(fixture.process.startCount == 0)
        }
    }

    @Test @MainActor
    func runnerRejectsDescriptorObservedIdentityAndNetworkDrift() async throws {
        for (key, value, expected) in [
            ("verificationInputDigest", String(repeating: "0", count: 64) as Any, QemuReadonlyVerifierRunnerV1Error.verificationInputIdentityMismatch),
            ("observedCandidateContentDigest", String(repeating: "0", count: 64), .candidateIdentityMismatch),
            ("candidateTreeSha256", String(repeating: "0", count: 64), .candidateIdentityMismatch),
            ("networkAbsent", false, .networkNotAbsent),
        ] {
            let fixture = try makeRunnerFixture(status: "PASS", mutationSucceeded: false)
            defer { try? fixture.candidate.dispose(); try? FileManager.default.removeItem(at: fixture.parent) }
            let prefix = "PLANLOOP_VERIFIER_RESULT_V1 "
            var payload = try #require(JSONSerialization.jsonObject(with: Data(fixture.process.output.dropFirst(prefix.count).utf8)) as? [String: Any])
            payload[key] = value
            fixture.process.output = prefix + String(decoding: try JSONSerialization.data(withJSONObject: payload), as: UTF8.self)
            do {
                _ = try await QemuReadonlyVerifierRunnerV1(processFactory: { fixture.process }, runtimeRegistry: { fixture.registry }).run(materializedCandidate: fixture.candidate, candidateInput: fixture.input, contract: fixture.contract)
                Issue.record("Changed guest proof must reject: \(key)")
            } catch let error as QemuReadonlyVerifierRunnerV1Error { #expect(error == expected) }
        }
    }

    @Test @MainActor
    func formalProductCallerReadsExactEscrowAndRejoinsCloudAuthority() async throws {
        for entries in [
            [CandidateVerifierEntryV1(path: "README.md", bytes: Data("candidate\n".utf8))],
            [CandidateVerifierEntryV1(path: "added.txt", bytes: Data("added".utf8))],
            [CandidateVerifierEntryV1(path: "README.md", bytes: Data())],
            [CandidateVerifierEntryV1(path: "Sources/old.swift", bytes: Data(), kind: .deletedFile)],
            [CandidateVerifierEntryV1(path: "Sources/old.swift", bytes: Data(), kind: .deletedFile), CandidateVerifierEntryV1(path: "Sources/new.swift", bytes: Data("renamed".utf8), kind: .renamedFile, renamedFrom: "Sources/old.swift")],
        ] {
            let parent = temporaryDirectory("formal-product-verifier")
            defer { try? FileManager.default.removeItem(at: parent) }
            let fixture = try makeProductFixture(parent: parent, entries: entries)
            var reads = 0
            let run = try await fixture.product.verify(context: fixture.context, repository: fixture.repository, candidateBytesRoot: fixture.escrowRoot, scratchRoot: parent, readAuthority: { reads += 1; return fixture.authority })
            #expect(reads == 2)
            #expect(run.executedResults.count == 1 && run.reusedEvidence.isEmpty)
            #expect(run.executedResults.first?.jobId == fixture.context.engineeringExecutionJobId)
            #expect(run.executedResults.first?.executionRunId == fixture.context.executionRunId)
            #expect(run.executedResults.first?.result.candidateContentDigest == fixture.context.candidateContentDigest)
            #expect(run.executedResults.first?.criterionId == "candidate-test")
            #expect(fixture.process.startCount == 1)
            #expect(fixture.process.arguments.contains("none"))
        }
    }

    @Test @MainActor
    func v2ProductCallerRunsOnlyExplicitBindingAndRetainsObligationClaimCorrelation() async throws {
        let parent = temporaryDirectory("formal-product-v2")
        defer { try? FileManager.default.removeItem(at: parent) }
        let fixture = try makeProductFixture(parent: parent, entries: [CandidateVerifierEntryV1(path: "README.md", bytes: Data("candidate".utf8))])
        let object = v2AuthorityObject(fixture.authorityJSON)
        let authority = try JSONDecoder().decode(CandidateVerifierCloudAuthorityV1.self, from: JSONSerialization.data(withJSONObject: object))
        var reads = 0
        let run = try await fixture.product.verify(context: fixture.context, repository: fixture.repository, candidateBytesRoot: fixture.escrowRoot, scratchRoot: parent, readAuthority: { reads += 1; return authority })
        #expect(reads == 2)
        #expect(run.executedResults.count == 1 && run.reusedEvidence.isEmpty)
        #expect(run.executedResults.first?.criterionId == "candidate-obligation")
        #expect(run.executedResults.first?.claimId == "candidate-claim")
        #expect(run.executedResults.first?.result.candidateContentDigest == fixture.context.candidateContentDigest)
        #expect(fixture.process.startCount == 1)
    }

    @Test @MainActor
    func exactCurrentCloudCandidateIntegrityEvidenceRemainsShadowAndRunsNormalQemu() async throws {
        let parent = temporaryDirectory("candidate-integrity-reuse")
        defer { try? FileManager.default.removeItem(at: parent) }
        let fixture = try makeProductFixture(parent: parent, entries: [CandidateVerifierEntryV1(path: "README.md", bytes: Data("candidate".utf8))])
        let normalAuthority = try JSONDecoder().decode(CandidateVerifierCloudAuthorityV1.self,
            from: JSONSerialization.data(withJSONObject: v2AuthorityObject(fixture.authorityJSON)))
        let firstRun = try await fixture.product.verify(context: fixture.context, repository: fixture.repository,
            candidateBytesRoot: fixture.escrowRoot, scratchRoot: parent, readAuthority: { normalAuthority })
        let completed = try #require(firstRun.executedResults.first)
        #expect(firstRun.executedResults.count == 1 && firstRun.reusedEvidence.isEmpty)
        #expect(fixture.process.startCount == 1)

        let expires = try #require(CandidateIntegrityEvidenceFactsV1.date(completed.result.completedAt)).addingTimeInterval(300)
        let runtime = CandidateIntegrityRuntimeIdentityV1(completed.result.runtimeIdentity)
        var authorityObject = v2AuthorityObject(fixture.authorityJSON)
        authorityObject["reusableCandidateIntegrityEvidence"] = [[
            "schemaVersion": 1,
            "evidenceId": UUID().uuidString.lowercased(),
            "obligationId": "candidate-obligation",
            "claimId": "candidate-claim",
            "candidateContentDigest": fixture.context.candidateContentDigest!,
            "contractDigest": normalAuthority.contractDigest,
            "verifierId": RegisteredVerifierV1.qemuReadonlyCandidateId,
            "verifierVersion": RegisteredVerifierV1.version,
            "verifierPolicyVersion": RegisteredVerifierV1.policyVersion,
            "runtimeIdentity": try JSONSerialization.jsonObject(with: JSONEncoder().encode(runtime)),
            "completedAt": completed.result.completedAt,
            "freshnessExpiresAt": CandidateIntegrityEvidenceFactsV1.timestamp(expires),
            "applicabilityDigest": String(repeating: "e", count: 64),
        ]]
        let reuseAuthority = try JSONDecoder().decode(CandidateVerifierCloudAuthorityV1.self,
            from: JSONSerialization.data(withJSONObject: authorityObject))
        var reads = 0
        let shadowRun = try await fixture.product.verify(context: fixture.context, repository: fixture.repository,
            candidateBytesRoot: fixture.escrowRoot, scratchRoot: parent,
            readAuthority: { reads += 1; return reuseAuthority })
        #expect(reads == 3) // Initial, pre-review, and post-Normal authority reads.
        #expect(shadowRun.executedResults.count == 1)
        #expect(shadowRun.proposedReuseEvidence.count == 1)
        #expect(shadowRun.proposedReuseEvidence.first?.obligationId == "candidate-obligation")
        #expect(shadowRun.proposedReuseEvidence.first?.candidateContentDigest == fixture.context.candidateContentDigest)
        #expect(shadowRun.reusedEvidence.isEmpty)
        let shadowResult = try #require(shadowRun.executedResults.first)
        #expect(shadowResult.result.executionResult == completed.result.executionResult)
        #expect(shadowResult.result.candidateContentDigest == completed.result.candidateContentDigest)
        #expect(shadowRun.reuseReviews.count == 1)
        #expect(shadowRun.reuseReviews.first?.semanticEquivalence == "EQUIVALENT")
        #expect(shadowRun.reuseReviews.first?.acc2Participation == "NOT_ACTIVATED")
        #expect(shadowRun.reuseReviews.first?.activationDisposition == .notProven)
        #expect(shadowRun.reuseReviews.first?.latencyDisposition == "NOT_PROVEN")
        #expect(shadowRun.reuseReviews.first?.verificationQuality == "NOT_PROVEN")
        #expect(shadowRun.reuseReviews.first?.regressionEscapeDisposition == "NOT_PROVEN")
        #expect(shadowRun.reuseReviews.first?.falseFastPathAdmissionCount == nil)
        #expect(shadowRun.reuseReviews.first?.falseEvidenceReuseCount == nil)
        #expect(shadowRun.reuseReviews.first?.falseStrategyBlockCount == nil)
        #expect(shadowRun.reuseReviews.first?.executionControl == "NONE")
        #expect(fixture.process.startCount == 2)
    }

    @Test @MainActor
    func missingOrRuntimeMismatchedReuseProjectionFallsBackToQemu() async throws {
        let parent = temporaryDirectory("candidate-integrity-reuse-fallback")
        defer { try? FileManager.default.removeItem(at: parent) }
        let fixture = try makeProductFixture(parent: parent, entries: [CandidateVerifierEntryV1(path: "README.md", bytes: Data("candidate".utf8))])
        var authorityObject = v2AuthorityObject(fixture.authorityJSON)
        let completedAt = CandidateIntegrityEvidenceFactsV1.timestamp(Date().addingTimeInterval(-1))
        let expiresAt = CandidateIntegrityEvidenceFactsV1.timestamp(try #require(CandidateIntegrityEvidenceFactsV1.date(completedAt)).addingTimeInterval(300))
        authorityObject["reusableCandidateIntegrityEvidence"] = [[
            "schemaVersion": 1,
            "evidenceId": UUID().uuidString.lowercased(),
            "obligationId": "candidate-obligation",
            "claimId": "candidate-claim",
            "candidateContentDigest": fixture.context.candidateContentDigest!,
            "contractDigest": fixture.authority.contractDigest,
            "verifierId": RegisteredVerifierV1.qemuReadonlyCandidateId,
            "verifierVersion": RegisteredVerifierV1.version,
            "verifierPolicyVersion": RegisteredVerifierV1.policyVersion,
            "runtimeIdentity": ["qemuExecutableSha256": String(repeating: "0", count: 64),
                "qemuDependencyManifestSha256": String(repeating: "2", count: 64),
                "guestKernelSha256": String(repeating: "3", count: 64), "guestInitrdSha256": String(repeating: "4", count: 64),
                "verificationInputDigest": String(repeating: "5", count: 64), "candidateTreeSha256": String(repeating: "6", count: 64),
                "candidateMountMode": "ro", "scratchMountMode": "rw"],
            "completedAt": completedAt,
            "freshnessExpiresAt": expiresAt,
            "applicabilityDigest": String(repeating: "e", count: 64),
        ]]
        let reuseAuthority = try JSONDecoder().decode(CandidateVerifierCloudAuthorityV1.self,
            from: JSONSerialization.data(withJSONObject: authorityObject))
        let run = try await fixture.product.verify(context: fixture.context, repository: fixture.repository,
            candidateBytesRoot: fixture.escrowRoot, scratchRoot: parent, readAuthority: { reuseAuthority })
        #expect(run.reusedEvidence.isEmpty)
        #expect(run.proposedReuseEvidence.isEmpty)
        #expect(run.executedResults.count == 1)
        #expect(fixture.process.startCount == 1)
    }

    @Test @MainActor
    func reuseProjectionDisappearingOnFreshReadbackRunsNormalVerifier() async throws {
        let parent = temporaryDirectory("candidate-integrity-reuse-refresh")
        defer { try? FileManager.default.removeItem(at: parent) }
        let fixture = try makeProductFixture(parent: parent, entries: [CandidateVerifierEntryV1(path: "README.md", bytes: Data("candidate".utf8))])
        let baseAuthority = try JSONDecoder().decode(CandidateVerifierCloudAuthorityV1.self,
            from: JSONSerialization.data(withJSONObject: v2AuthorityObject(fixture.authorityJSON)))
        let first = try await fixture.product.verify(context: fixture.context, repository: fixture.repository,
            candidateBytesRoot: fixture.escrowRoot, scratchRoot: parent, readAuthority: { baseAuthority })
        let completed = try #require(first.executedResults.first)
        let runtime = CandidateIntegrityRuntimeIdentityV1(completed.result.runtimeIdentity)
        let expires = try #require(CandidateIntegrityEvidenceFactsV1.date(completed.result.completedAt)).addingTimeInterval(300)
        var object = v2AuthorityObject(fixture.authorityJSON)
        object["reusableCandidateIntegrityEvidence"] = [[
            "schemaVersion": 1, "evidenceId": UUID().uuidString.lowercased(), "obligationId": "candidate-obligation", "claimId": "candidate-claim",
            "candidateContentDigest": fixture.context.candidateContentDigest!, "contractDigest": fixture.authority.contractDigest,
            "verifierId": RegisteredVerifierV1.qemuReadonlyCandidateId, "verifierVersion": RegisteredVerifierV1.version,
            "verifierPolicyVersion": RegisteredVerifierV1.policyVersion,
            "runtimeIdentity": try JSONSerialization.jsonObject(with: JSONEncoder().encode(runtime)),
            "completedAt": completed.result.completedAt, "freshnessExpiresAt": CandidateIntegrityEvidenceFactsV1.timestamp(expires),
            "applicabilityDigest": String(repeating: "e", count: 64),
        ]]
        let withReuse = try JSONDecoder().decode(CandidateVerifierCloudAuthorityV1.self, from: JSONSerialization.data(withJSONObject: object))
        var reads = 0
        let run = try await fixture.product.verify(context: fixture.context, repository: fixture.repository,
            candidateBytesRoot: fixture.escrowRoot, scratchRoot: parent, readAuthority: {
                reads += 1
                return reads == 1 ? withReuse : baseAuthority
            })
        #expect(reads == 3)
        #expect(run.reusedEvidence.isEmpty)
        #expect(run.proposedReuseEvidence.isEmpty)
        #expect(run.executedResults.count == 1)
        #expect(fixture.process.startCount == 2)
    }

    @Test @MainActor
    func reuseProjectionRefreshFailureFallsBackToNormalVerifier() async throws {
        let parent = temporaryDirectory("candidate-integrity-reuse-refresh-failure")
        defer { try? FileManager.default.removeItem(at: parent) }
        let fixture = try makeProductFixture(parent: parent, entries: [CandidateVerifierEntryV1(path: "README.md", bytes: Data("candidate".utf8))])
        let baseAuthority = try JSONDecoder().decode(CandidateVerifierCloudAuthorityV1.self,
            from: JSONSerialization.data(withJSONObject: v2AuthorityObject(fixture.authorityJSON)))
        let first = try await fixture.product.verify(context: fixture.context, repository: fixture.repository,
            candidateBytesRoot: fixture.escrowRoot, scratchRoot: parent, readAuthority: { baseAuthority })
        let completed = try #require(first.executedResults.first)
        let runtime = CandidateIntegrityRuntimeIdentityV1(completed.result.runtimeIdentity)
        let expires = try #require(CandidateIntegrityEvidenceFactsV1.date(completed.result.completedAt)).addingTimeInterval(300)
        var object = v2AuthorityObject(fixture.authorityJSON)
        object["reusableCandidateIntegrityEvidence"] = [[
            "schemaVersion": 1, "evidenceId": UUID().uuidString.lowercased(), "obligationId": "candidate-obligation", "claimId": "candidate-claim",
            "candidateContentDigest": fixture.context.candidateContentDigest!, "contractDigest": fixture.authority.contractDigest,
            "verifierId": RegisteredVerifierV1.qemuReadonlyCandidateId, "verifierVersion": RegisteredVerifierV1.version,
            "verifierPolicyVersion": RegisteredVerifierV1.policyVersion,
            "runtimeIdentity": try JSONSerialization.jsonObject(with: JSONEncoder().encode(runtime)),
            "completedAt": completed.result.completedAt, "freshnessExpiresAt": CandidateIntegrityEvidenceFactsV1.timestamp(expires),
            "applicabilityDigest": String(repeating: "e", count: 64),
        ]]
        let withReuse = try JSONDecoder().decode(CandidateVerifierCloudAuthorityV1.self, from: JSONSerialization.data(withJSONObject: object))
        var reads = 0
        let run = try await fixture.product.verify(context: fixture.context, repository: fixture.repository,
            candidateBytesRoot: fixture.escrowRoot, scratchRoot: parent, readAuthority: {
                reads += 1
                if reads == 1 { return withReuse }
                throw URLError(.timedOut)
            })
        #expect(reads == 3)
        #expect(run.reusedEvidence.isEmpty)
        #expect(run.proposedReuseEvidence.isEmpty)
        #expect(run.executedResults.count == 1)
        #expect(fixture.process.startCount == 2)
    }

    @Test @MainActor
    func productRejectsCandidateChangesOutsideTheTerminalWriterLeaseBeforeStartingVerifier() async throws {
        let cases = [
            [
                CandidateVerifierEntryV1(path: "README.md", bytes: Data("candidate".utf8)),
                CandidateVerifierEntryV1(path: "other.txt", bytes: Data("outside scope".utf8)),
            ],
            [
                CandidateVerifierEntryV1(path: "README.md", bytes: Data(), kind: .deletedFile),
                CandidateVerifierEntryV1(path: "README.md/child.txt", bytes: Data("outside scope".utf8)),
            ],
        ]
        for entries in cases {
            let parent = temporaryDirectory("formal-product-scope-deny")
            defer { try? FileManager.default.removeItem(at: parent) }
            let fixture = try makeProductFixture(parent: parent, entries: entries)
            var authorityJSON = fixture.authorityJSON
            authorityJSON["allowedRelativePaths"] = ["README.md"]
            let authority = try JSONDecoder().decode(CandidateVerifierCloudAuthorityV1.self, from: JSONSerialization.data(withJSONObject: authorityJSON))
            await #expect(throws: CandidateBoundVerifierProductV1Error.mutationProjectionRejected) {
                try await fixture.product.verify(
                    context: fixture.context, repository: fixture.repository, candidateBytesRoot: fixture.escrowRoot,
                    scratchRoot: parent, readAuthority: { authority },
                )
            }
            #expect(fixture.process.startCount == 0)
        }
    }

    @Test @MainActor
    func v2ProductCallerRejectsMissingAmbiguousAndUnsupportedExecutableSelections() async throws {
        let parent = temporaryDirectory("formal-product-v2-deny")
        defer { try? FileManager.default.removeItem(at: parent) }
        let fixture = try makeProductFixture(parent: parent, entries: [CandidateVerifierEntryV1(path: "README.md", bytes: Data("candidate".utf8))])
        for variant in ["missing", "duplicate", "unmatched", "unicodeAlias", "emptyClaim", "unsupportedSchema", "unsupportedVerifier", "runtimeOverride", "freeForm"] {
            var object = v2AuthorityObject(fixture.authorityJSON)
            if variant == "missing" { object.removeValue(forKey: "proofObligationBindings") }
            if variant == "duplicate" { object["proofObligationBindings"] = [["obligationId": "candidate-obligation", "claimId": "candidate-claim"], ["obligationId": "candidate-obligation", "claimId": "candidate-claim"]] }
            if variant == "unmatched" { object["proofObligationBindings"] = [["obligationId": "unselected", "claimId": "candidate-claim"]] }
            if variant == "unicodeAlias" {
                var criteria = try #require(object["verificationCriteria"] as? [[String: Any]])
                criteria[0]["criterionId"] = "caf\u{e9}"
                object["verificationCriteria"] = criteria
                object["proofObligationBindings"] = [["obligationId": "cafe\u{301}", "claimId": "candidate-claim"]]
            }
            if variant == "emptyClaim" { object["proofObligationBindings"] = [["obligationId": "candidate-obligation", "claimId": ""]] }
            if variant == "unsupportedSchema" { object["contractSchemaVersion"] = 3 }
            if ["unsupportedVerifier", "runtimeOverride", "freeForm"].contains(variant) {
                var criteria = try #require(object["verificationCriteria"] as? [[String: Any]])
                var verification = try #require(criteria[0]["verification"] as? [String: Any])
                if variant == "unsupportedVerifier" { verification["verifierId"] = "unknown-product-runtime" }
                if variant == "runtimeOverride" { verification["typedParameters"] = ["timeoutMs": 2_000, "qemuExecutablePath": "/tmp/arbitrary"] }
                if variant == "freeForm" { verification["freeFormCommand"] = true }
                criteria[0]["verification"] = verification; object["verificationCriteria"] = criteria
            }
            let authority = try JSONDecoder().decode(CandidateVerifierCloudAuthorityV1.self, from: JSONSerialization.data(withJSONObject: object))
            do {
                _ = try await fixture.product.verify(context: fixture.context, repository: fixture.repository, candidateBytesRoot: fixture.escrowRoot, scratchRoot: parent, readAuthority: { authority })
                Issue.record("V2 invalid explicit binding must reject: \(variant)")
            } catch is CandidateBoundVerifierProductV1Error {
            } catch is RegisteredVerifierResolverV1Error {}
        }
        #expect(fixture.process.startCount == 0)
    }

    @Test @MainActor
    func v2ProductResultCannotSurviveExecutableBindingDriftOnFreshReadback() async throws {
        let parent = temporaryDirectory("formal-product-v2-fresh")
        defer { try? FileManager.default.removeItem(at: parent) }
        let fixture = try makeProductFixture(parent: parent, entries: [CandidateVerifierEntryV1(path: "README.md", bytes: Data("candidate".utf8))])
        var object = v2AuthorityObject(fixture.authorityJSON)
        let before = try JSONDecoder().decode(CandidateVerifierCloudAuthorityV1.self, from: JSONSerialization.data(withJSONObject: object))
        object["proofObligationBindings"] = [["obligationId": "candidate-obligation", "claimId": "different-claim"]]
        let after = try JSONDecoder().decode(CandidateVerifierCloudAuthorityV1.self, from: JSONSerialization.data(withJSONObject: object))
        var reads = 0
        do {
            _ = try await fixture.product.verify(context: fixture.context, repository: fixture.repository, candidateBytesRoot: fixture.escrowRoot, scratchRoot: parent, readAuthority: { reads += 1; return reads == 1 ? before : after })
            Issue.record("V2 result must not survive changed obligation correlation")
        } catch let error as CandidateBoundVerifierProductV1Error { #expect(error == .authorityMismatch) }
        #expect(reads == 2)
        #expect(fixture.process.startCount == 1)
    }

    @Test(.enabled(if: ProcessInfo.processInfo.environment["PLANLOOP_VERIFIER_RUNTIME_TEST_BUNDLE"] != nil, "Requires explicitly staged local runtime artifacts"))
    @MainActor
    func realLocalProductCallerUsesPinnedQemuAndGuestWithFixtureAuthority() async throws {
        let path = try #require(ProcessInfo.processInfo.environment["PLANLOOP_VERIFIER_RUNTIME_TEST_BUNDLE"])
        let bundle = try #require(Bundle(url: URL(fileURLWithPath: path)))
        let registry = try ProductVerifierRuntimeRegistryV1.load(bundle: bundle)
        var evidence: [[String: Any]] = []
        for (label, entries) in [
            ("MODIFY", [CandidateVerifierEntryV1(path: "README.md", bytes: Data("candidate\n".utf8))]),
            ("ADD_UNICODE_BINARY", [CandidateVerifierEntryV1(path: "中文/🙂.txt", bytes: Data([0, 1, 255, 10]))]),
            ("ZERO_BYTE", [CandidateVerifierEntryV1(path: "README.md", bytes: Data())]),
            ("DELETE", [CandidateVerifierEntryV1(path: "Sources/old.swift", bytes: Data(), kind: .deletedFile)]),
            ("RENAME", [CandidateVerifierEntryV1(path: "Sources/old.swift", bytes: Data(), kind: .deletedFile), CandidateVerifierEntryV1(path: "Sources/new.swift", bytes: Data("renamed".utf8), kind: .renamedFile, renamedFrom: "Sources/old.swift")]),
        ] {
            let parent = temporaryDirectory("real-local-product-verifier")
            defer { try? FileManager.default.removeItem(at: parent) }
            let fixture = try makeProductFixture(parent: parent, entries: entries, realRegistry: registry)
            let authority = try JSONDecoder().decode(CandidateVerifierCloudAuthorityV1.self, from: JSONSerialization.data(withJSONObject: v2AuthorityObject(fixture.authorityJSON)))
            var reads = 0
            let run = try await fixture.product.verify(context: fixture.context, repository: fixture.repository, candidateBytesRoot: fixture.escrowRoot, scratchRoot: parent, readAuthority: { reads += 1; return authority })
            let result = try #require(run.executedResults.first)
            #expect(run.executedResults.count == 1 && run.reusedEvidence.isEmpty && reads == 2)
            #expect(result.result.executionResult == .passed)
            #expect(result.criterionId == "candidate-obligation" && result.claimId == "candidate-claim")
            #expect(result.result.candidateContentDigest == fixture.context.candidateContentDigest)
            #expect(fixture.process.startCount == 0) // No fake process participates.
            let facts = try CandidateIntegrityEvidenceFactsV1.produce(result, context: fixture.context, repository: fixture.repository, authority: authority)
            #expect(facts.isValid && facts.runtimeIdentity == CandidateIntegrityRuntimeIdentityV1(result.result.runtimeIdentity))
            evidence.append(["case": label, "authorityReadbacks": reads, "authoritySource": "LOCAL_FIXTURE_NOT_LIVE_CLOUD", "result": try JSONSerialization.jsonObject(with: JSONEncoder().encode(result.result)), "candidateIntegrityProofDigest": facts.requestDigest!])
        }
        if let evidencePath = ProcessInfo.processInfo.environment["PLANLOOP_VERIFIER_RUNTIME_EVIDENCE_PATH"] {
            #expect(evidencePath.hasPrefix("/private/tmp/planloop-verifier-runtime-closure-v1/"))
            try JSONSerialization.data(withJSONObject: ["schemaVersion": 1, "claim": "REAL_LOCAL_PRODUCT_CALLER_WITH_FIXTURE_AUTHORITY", "cases": evidence], options: [.prettyPrinted, .sortedKeys]).write(to: URL(fileURLWithPath: evidencePath))
        }
    }

    @Test @MainActor
    func cancellationStopsQemuAndDuplicateOrOversizedOutputFailsClosed() async throws {
        let cancelled = try makeRunnerFixture(status: "PASS", mutationSucceeded: false, completesImmediately: false)
        defer { try? cancelled.candidate.dispose(); try? FileManager.default.removeItem(at: cancelled.parent) }
        let runner = QemuReadonlyVerifierRunnerV1(processFactory: { cancelled.process }, runtimeRegistry: { cancelled.registry })
        let task = Task { try await runner.run(materializedCandidate: cancelled.candidate, candidateInput: cancelled.input, contract: cancelled.contract) }
        for _ in 0..<100 where cancelled.process.startCount == 0 { try await Task.sleep(for: .milliseconds(10)) }
        task.cancel()
        do { _ = try await task.value; Issue.record("Cancellation must reject") }
        catch let error as QemuReadonlyVerifierRunnerV1Error { #expect(error == .cancelled) }
        #expect(cancelled.process.stopCount == 1)
        for (output, expected) in [(cancelled.process.output + "\n" + cancelled.process.output, QemuReadonlyVerifierRunnerV1Error.malformedResult), (String(repeating: "x", count: 20_001), .outputTooLarge)] {
            let process = FakeVerifierProcess(output: output)
            do { _ = try await QemuReadonlyVerifierRunnerV1(processFactory: { process }, runtimeRegistry: { cancelled.registry }).run(materializedCandidate: cancelled.candidate, candidateInput: cancelled.input, contract: cancelled.contract); Issue.record("Output must reject") }
            catch let error as QemuReadonlyVerifierRunnerV1Error { #expect(error == expected) }
        }
    }

    private func v2AuthorityObject(_ input: [String: Any]) -> [String: Any] {
        var object = input
        object["contractSchemaVersion"] = 2
        var criteria = object["verificationCriteria"] as! [[String: Any]]
        criteria[0]["criterionId"] = "candidate-obligation"
        object["verificationCriteria"] = criteria
        object["proofObligationBindings"] = [["obligationId": "candidate-obligation", "claimId": "candidate-claim", "semanticScope": "CANDIDATE_INTEGRITY_V1"]]
        return object
    }

    private func reusableCandidateIntegrityEvidenceJSON(
        normalResult: CandidateBoundVerifierProductResultV1,
        authority: CandidateVerifierCloudAuthorityV1,
    ) throws -> [String: Any] {
        let runtimeIdentity = CandidateIntegrityRuntimeIdentityV1(normalResult.result.runtimeIdentity)
        let runtime = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(runtimeIdentity)) as? [String: Any])
        let completed = Date().addingTimeInterval(-2)
        let expires = completed.addingTimeInterval(300)
        return [
            "schemaVersion": 1,
            "evidenceId": UUID().uuidString.lowercased(),
            "obligationId": normalResult.criterionId,
            "claimId": try #require(normalResult.claimId),
            "candidateContentDigest": authority.candidateContentDigest,
            "contractDigest": authority.contractDigest,
            "verifierId": RegisteredVerifierV1.qemuReadonlyCandidateId,
            "verifierVersion": RegisteredVerifierV1.version,
            "verifierPolicyVersion": RegisteredVerifierV1.policyVersion,
            "runtimeIdentity": runtime,
            "completedAt": CandidateIntegrityEvidenceFactsV1.timestamp(completed),
            "freshnessExpiresAt": CandidateIntegrityEvidenceFactsV1.timestamp(expires),
            "applicabilityDigest": String(repeating: "a", count: 64),
        ]
    }

    @Test @MainActor
    func productResultProjectsOnlyExactCandidateIntegrityFacts() async throws {
        let parent = temporaryDirectory("product-integrity-proof")
        defer { try? FileManager.default.removeItem(at: parent) }
        let fixture = try makeProductFixture(parent: parent, entries: [CandidateVerifierEntryV1(path: "README.md", bytes: Data("candidate".utf8))])
        let authority = try JSONDecoder().decode(CandidateVerifierCloudAuthorityV1.self, from: JSONSerialization.data(withJSONObject: v2AuthorityObject(fixture.authorityJSON)))
        let run = try await fixture.product.verify(context: fixture.context, repository: fixture.repository, candidateBytesRoot: fixture.escrowRoot, scratchRoot: parent, readAuthority: { authority })
        let product = try #require(run.executedResults.first)
        let completedAt = try #require(CandidateIntegrityEvidenceFactsV1.date(product.result.completedAt))
        // The fake QEMU result is deterministic and can predate this test run.
        // Anchor the producer clock to that result so this test covers the
        // projection contract without pretending to prove live freshness.
        let facts = try CandidateIntegrityEvidenceFactsV1.produce(product, context: fixture.context, repository: fixture.repository, authority: authority, now: completedAt.addingTimeInterval(1))
        #expect(facts.matches(authority) && facts.isValid)
        #expect(facts.runtimeIdentity == CandidateIntegrityRuntimeIdentityV1(product.result.runtimeIdentity))
        let encoded = String(decoding: try JSONEncoder().encode(facts), as: UTF8.self)
        #expect(!encoded.contains("qemuExecutablePath") && !encoded.contains("boundedReferences") && !encoded.contains(parent.path))
        var changed = v2AuthorityObject(fixture.authorityJSON)
        changed["proofObligationBindings"] = [["obligationId": "candidate-obligation", "claimId": "candidate-claim", "semanticScope": "FUNCTIONAL_TEST"]]
        let wrongScope = try JSONDecoder().decode(CandidateVerifierCloudAuthorityV1.self, from: JSONSerialization.data(withJSONObject: changed))
        do { _ = try CandidateIntegrityEvidenceFactsV1.produce(product, context: fixture.context, repository: fixture.repository, authority: wrongScope); Issue.record("Semantic scope drift cannot publish proof") }
        catch CandidateIntegrityEvidenceV1Error.rejected {}
    }

    @Test @MainActor
    func candidateIntegrityProductReviewRunsAcc1Acc3AndAcc35WithAcc2Disabled() async throws {
        let parent = temporaryDirectory("candidate-integrity-fast-path")
        defer { try? FileManager.default.removeItem(at: parent) }
        let realRegistry: ProductVerifierRuntimeRegistryV1?
        if let runtimeBundlePath = ProcessInfo.processInfo.environment["PLANLOOP_VERIFIER_RUNTIME_TEST_BUNDLE"] {
            let bundle = try #require(Bundle(url: URL(fileURLWithPath: runtimeBundlePath)))
            realRegistry = try ProductVerifierRuntimeRegistryV1.load(bundle: bundle)
        } else {
            realRegistry = nil
        }
        let expectedFakeProcessStarts = realRegistry.map { _ in 0 } ?? 1
        let fixture = try makeProductFixture(
            parent: parent,
            entries: [CandidateVerifierEntryV1(path: "README.md", bytes: Data("candidate".utf8))],
            realRegistry: realRegistry,
        )
        let normalAuthority = try JSONDecoder().decode(CandidateVerifierCloudAuthorityV1.self,
            from: JSONSerialization.data(withJSONObject: v2AuthorityObject(fixture.authorityJSON)))

        // The opt-in local runtime bundle exercises the real pinned QEMU. With
        // no bundle, the existing fixture runner keeps this test fast.
        let normalStarted = ProcessInfo.processInfo.systemUptime
        var normalReads = 0
        let normal = try await fixture.product.verify(context: fixture.context, repository: fixture.repository,
            candidateBytesRoot: fixture.escrowRoot, scratchRoot: parent, readAuthority: {
                normalReads += 1
                return normalAuthority
            })
        let normalElapsedMs = (ProcessInfo.processInfo.systemUptime - normalStarted) * 1_000
        let normalResult = try #require(normal.executedResults.first)
        #expect(normal.executedResults.count == 1 && normalReads == 2)
        #expect(normalResult.result.executionResult == .passed)
        if expectedFakeProcessStarts == 1 {
            #expect(fixture.process.startCount == expectedFakeProcessStarts)
        } else {
            #expect(fixture.process.startCount == 0) // Real QEMU was used; the fake process was not.
        }

        // This fixture stands in for the exact positive Cloud readback created
        // from that prior Normal QEMU PASS. The candidate and runtime identity
        // come from the real product call above, not a generic lane mapping.
        var authorityJSON = v2AuthorityObject(fixture.authorityJSON)
        authorityJSON["reusableCandidateIntegrityEvidence"] = [try reusableCandidateIntegrityEvidenceJSON(
            normalResult: normalResult, authority: normalAuthority,
        )]
        let reusableAuthority = try JSONDecoder().decode(CandidateVerifierCloudAuthorityV1.self,
            from: JSONSerialization.data(withJSONObject: authorityJSON))
        let reuseStarted = ProcessInfo.processInfo.systemUptime
        var reuseReads = 0
        let reused = try await fixture.product.verify(context: fixture.context, repository: fixture.repository,
            candidateBytesRoot: fixture.escrowRoot, scratchRoot: parent, readAuthority: {
                reuseReads += 1
                return reusableAuthority
            })
        let reuseElapsedMs = (ProcessInfo.processInfo.systemUptime - reuseStarted) * 1_000
        let review = try #require(reused.reuseReviews.first)
        #expect(reuseReads == 3) // Initial, pre-review, and post-Normal authority reads.
        #expect(reused.executedResults.count == 1)
        #expect(reused.reusedEvidence.isEmpty)
        #expect(reused.proposedReuseEvidence.count == 1)
        #expect(reused.proposedReuseEvidence[0].evidenceId == review.evidenceId)
        #expect(review.normalSemanticOutputs != nil && review.shadowSemanticOutputs != nil)
        #expect(review.semanticComparison.state == .equivalent)
        #expect(review.normalSemanticOutputs?.readyLaneSet == ["verifier:candidate-obligation"])
        let reuseProof = try #require(review.candidateReuseProof)
        #expect(reuseProof.goalId == normalAuthority.goalId)
        #expect(reuseProof.goalVersionId == normalAuthority.goalVersionId)
        #expect(reuseProof.repositoryBindingId == normalAuthority.repositoryBindingId)
        #expect(reuseProof.jobId == normalAuthority.jobId)
        #expect(reuseProof.executionRunId == normalAuthority.executionRunId)
        #expect(reuseProof.authorityRevision == normalAuthority.authorityRevision)
        #expect(reuseProof.writerLeaseId == normalAuthority.writerLeaseId)
        #expect(reuseProof.writerEpoch == normalAuthority.writerEpoch)
        #expect(reuseProof.writerFencingToken == normalAuthority.writerFencingToken)
        #expect(reuseProof.verifierLaneId == "verifier:\(review.obligationId)")
        #expect(reuseProof.semanticScope == "CANDIDATE_INTEGRITY_V1")
        #expect(reuseProof.candidateContentDigest == fixture.context.candidateContentDigest)
        #expect(reuseProof.currentCandidateContentDigest == reuseProof.candidateContentDigest)
        #expect(reuseProof.runtimeIdentityDigest == reuseProof.currentRuntimeIdentityDigest)
        #expect(review.impactScopedVerification.disposition == "PROPOSED_EXACT_CANDIDATE_INTEGRITY_OMISSION")
        #expect(review.impactScopedVerification.proposedOmissions == [
            .init(verifierLaneId: "verifier:candidate-obligation", obligationIds: ["candidate-obligation"], evidenceId: review.evidenceId)
        ])
        #expect(review.evidenceCoverage == "AVAILABLE")
        #expect(review.verificationQuality == "NOT_PROVEN")
        #expect(review.regressionEscapeDisposition == "NOT_PROVEN")
        #expect(review.latencyDisposition == "NOT_PROVEN")
        #expect(review.acc2Participation == "NOT_ACTIVATED")
        #expect(review.falseFastPathAdmissionCount == nil)
        #expect(review.falseEvidenceReuseCount == nil)
        #expect(review.falseStrategyBlockCount == nil)
        #expect(review.activationDisposition == .notProven)
        #expect(review.executionControl == "NONE")
        #expect(fixture.process.startCount == expectedFakeProcessStarts * 2) // The shadow proposal did not suppress Normal QEMU.

        if expectedFakeProcessStarts == 0,
           let evidencePath = ProcessInfo.processInfo.environment["PLANLOOP_VERIFIER_RUNTIME_PRODUCT_REUSE_EVIDENCE_PATH"] {
            #expect(evidencePath.hasPrefix("/private/tmp/planloop-verifier-runtime-closure-v1/"))
            let evidenceCandidateDigest = try #require(fixture.context.candidateContentDigest)
            let evidence: [String: Any] = [
                "schemaVersion": 1,
                "claim": "REAL_LOCAL_PRODUCT_QEMU_NORMAL_WITH_CANDIDATE_REUSE_SHADOW",
                "authoritySource": "LOCAL_FIXTURE_NOT_LIVE_CLOUD",
                "candidateContentDigest": evidenceCandidateDigest,
                "runtimeIdentityDigest": reuseProof.runtimeIdentityDigest,
                "normal": [
                    "qemuInvocationCount": normal.executedResults.count,
                    "executionResult": "PASS",
                    "productElapsedMs": Int(normalElapsedMs.rounded()),
                    "authorityReadbacks": normalReads,
                ],
                "shadowProposal": [
                    "qemuInvocationCount": reused.executedResults.count,
                    "executedResultCount": reused.executedResults.count,
                    "reusedEvidenceCount": reused.reusedEvidence.count,
                    "proposedReuseEvidenceCount": reused.proposedReuseEvidence.count,
                    "candidateIdentityMatched": reuseProof.currentCandidateContentDigest == reuseProof.candidateContentDigest,
                    "runtimeIdentityMatched": reuseProof.runtimeIdentityDigest == reuseProof.currentRuntimeIdentityDigest,
                    "semanticComparison": "EQUIVALENT",
                    "productElapsedMs": Int(reuseElapsedMs.rounded()),
                    "authorityReadbacks": reuseReads,
                ],
                "acc35": [
                    "verificationQuality": review.verificationQuality,
                    "regressionEscapeDisposition": review.regressionEscapeDisposition,
                    "falseEvidenceReuseCountInSample": review.falseEvidenceReuseCount.map { $0 as Any } ?? NSNull(),
                    "falseFastPathAdmissionCountInSample": review.falseFastPathAdmissionCount.map { $0 as Any } ?? NSNull(),
                    "falseStrategyBlockCountInSample": review.falseStrategyBlockCount.map { $0 as Any } ?? NSNull(),
                    "authoritySemanticDriftCountInSample": review.semanticComparison.state == .equivalent ? 0 : 1,
                    "acc2Participation": review.acc2Participation,
                    "executionControl": review.executionControl,
                ],
                "timingKind": "LOCAL_VERIFIER_PRODUCT_CALL_ELAPSED_ONLY",
                "pairedVcltDisposition": "NOT_PROVEN",
                "pairedVcltReason": "The local fixture has no persisted authoritative Goal lifecycle timestamps; these measurements are product-call elapsed time, not verified capability lead time.",
            ]
            let data = try JSONSerialization.data(withJSONObject: evidence, options: [.prettyPrinted, .sortedKeys])
            try data.write(to: URL(fileURLWithPath: evidencePath), options: .atomic)
        }
    }

    @Test @MainActor
    func expiredChangedCandidateChangedRuntimeAndAmbiguousEvidenceKeepNormalQemu() async throws {
        let parent = temporaryDirectory("candidate-integrity-fast-path-fallbacks")
        defer { try? FileManager.default.removeItem(at: parent) }
        let fixture = try makeProductFixture(parent: parent, entries: [CandidateVerifierEntryV1(path: "README.md", bytes: Data("candidate".utf8))])
        let normalAuthority = try JSONDecoder().decode(CandidateVerifierCloudAuthorityV1.self,
            from: JSONSerialization.data(withJSONObject: v2AuthorityObject(fixture.authorityJSON)))
        let normal = try await fixture.product.verify(context: fixture.context, repository: fixture.repository,
            candidateBytesRoot: fixture.escrowRoot, scratchRoot: parent, readAuthority: { normalAuthority })
        let normalResult = try #require(normal.executedResults.first)
        #expect(fixture.process.startCount == 1)

        for variant in ["expired", "candidateMismatch", "runtimeMismatch", "ambiguous"] {
            var authorityJSON = v2AuthorityObject(fixture.authorityJSON)
            var evidence = try reusableCandidateIntegrityEvidenceJSON(normalResult: normalResult, authority: normalAuthority)
            switch variant {
            case "expired":
                let completedAt = CandidateIntegrityEvidenceFactsV1.timestamp(Date().addingTimeInterval(-301))
                let completed = try #require(CandidateIntegrityEvidenceFactsV1.date(completedAt))
                evidence["completedAt"] = completedAt
                evidence["freshnessExpiresAt"] = CandidateIntegrityEvidenceFactsV1.timestamp(completed.addingTimeInterval(300))
            case "candidateMismatch":
                evidence["candidateContentDigest"] = String(repeating: "f", count: 64)
            case "runtimeMismatch":
                var runtime = try #require(evidence["runtimeIdentity"] as? [String: Any])
                runtime["qemuExecutableSha256"] = String(repeating: "f", count: 64)
                evidence["runtimeIdentity"] = runtime
            case "ambiguous":
                var duplicate = evidence
                duplicate["evidenceId"] = UUID().uuidString.lowercased()
                authorityJSON["reusableCandidateIntegrityEvidence"] = [evidence, duplicate]
            default:
                Issue.record("Unexpected fallback fixture")
            }
            if variant != "ambiguous" { authorityJSON["reusableCandidateIntegrityEvidence"] = [evidence] }
            let authority = try JSONDecoder().decode(CandidateVerifierCloudAuthorityV1.self,
                from: JSONSerialization.data(withJSONObject: authorityJSON))
            var reads = 0
            let run = try await fixture.product.verify(context: fixture.context, repository: fixture.repository,
                candidateBytesRoot: fixture.escrowRoot, scratchRoot: parent, readAuthority: {
                    reads += 1
                    return authority
                })
            #expect(run.executedResults.count == 1, "Expected Normal QEMU for \(variant)")
            #expect(run.reusedEvidence.isEmpty, "Must not reuse \(variant) evidence")
            #expect(reads == 2)
        }
        #expect(fixture.process.startCount == 5) // initial Normal run plus four safe fallbacks
    }

    @Test @MainActor
    func authorityDriftBeforeReuseProposalRunsNormalQemuThenRejectsResult() async throws {
        let parent = temporaryDirectory("candidate-integrity-fast-path-authority-drift")
        defer { try? FileManager.default.removeItem(at: parent) }
        let fixture = try makeProductFixture(parent: parent, entries: [CandidateVerifierEntryV1(path: "README.md", bytes: Data("candidate".utf8))])
        let normalAuthority = try JSONDecoder().decode(CandidateVerifierCloudAuthorityV1.self,
            from: JSONSerialization.data(withJSONObject: v2AuthorityObject(fixture.authorityJSON)))
        let normal = try await fixture.product.verify(context: fixture.context, repository: fixture.repository,
            candidateBytesRoot: fixture.escrowRoot, scratchRoot: parent, readAuthority: { normalAuthority })
        let normalResult = try #require(normal.executedResults.first)
        var candidateAuthorityJSON = v2AuthorityObject(fixture.authorityJSON)
        candidateAuthorityJSON["reusableCandidateIntegrityEvidence"] = [try reusableCandidateIntegrityEvidenceJSON(
            normalResult: normalResult, authority: normalAuthority,
        )]
        let candidateAuthority = try JSONDecoder().decode(CandidateVerifierCloudAuthorityV1.self,
            from: JSONSerialization.data(withJSONObject: candidateAuthorityJSON))
        var driftedAuthorityJSON = candidateAuthorityJSON
        driftedAuthorityJSON["authorityRevision"] = 999
        let driftedAuthority = try JSONDecoder().decode(CandidateVerifierCloudAuthorityV1.self,
            from: JSONSerialization.data(withJSONObject: driftedAuthorityJSON))
        var reads = 0
        do {
            _ = try await fixture.product.verify(context: fixture.context, repository: fixture.repository,
                candidateBytesRoot: fixture.escrowRoot, scratchRoot: parent, readAuthority: {
                    reads += 1
                    return reads == 1 ? candidateAuthority : driftedAuthority
                })
            Issue.record("Authority drift must not produce an accepted verifier result")
        } catch let error as CandidateBoundVerifierProductV1Error {
            #expect(error == .authorityMismatch)
        }
        #expect(reads == 3) // initial, pre-review, and post-Normal-run checks
        #expect(fixture.process.startCount == 2) // Normal QEMU ran before the changed authority rejected the result.
    }

    @Test @MainActor
    func productCallerRejectsEveryIdentityMismatchBeforeStartingVerifier() async throws {
        let parent = temporaryDirectory("formal-product-verifier-mismatch")
        defer { try? FileManager.default.removeItem(at: parent) }
        let fixture = try makeProductFixture(parent: parent, entries: [CandidateVerifierEntryV1(path: "README.md", bytes: Data("candidate".utf8))])
        for key in ["organizationId", "workspaceId", "sessionId", "membershipId", "deviceId", "goalId", "goalVersionId", "repositoryId", "repositoryBindingId", "jobId", "executionRunId", "writerLeaseId", "terminalProofDigest", "changedPathsDigest", "candidateContentDigest", "baselineCommit", "branch", "canonicalRemoteIdentity", "authorityRevision", "writerEpoch", "writerFencingToken"] {
            var changed = fixture.authorityJSON
            changed[key] = ["authorityRevision", "writerEpoch", "writerFencingToken"].contains(key) ? 999 : "mismatch" as Any
            let authority = try JSONDecoder().decode(CandidateVerifierCloudAuthorityV1.self, from: JSONSerialization.data(withJSONObject: changed))
            do {
                _ = try await fixture.product.verify(context: fixture.context, repository: fixture.repository, candidateBytesRoot: fixture.escrowRoot, scratchRoot: parent, readAuthority: { authority })
                Issue.record("Identity mismatch must reject: \(key)")
            } catch let error as CandidateBoundVerifierProductV1Error { #expect(error == .authorityMismatch) }
        }
        #expect(fixture.process.startCount == 0)
    }

    @Test @MainActor
    func productCallerRejectsAuthorityChangeAfterRunAndEscrowTampering() async throws {
        let parent = temporaryDirectory("formal-product-verifier-refresh")
        defer { try? FileManager.default.removeItem(at: parent) }
        let fixture = try makeProductFixture(parent: parent, entries: [CandidateVerifierEntryV1(path: "README.md", bytes: Data("candidate".utf8))])
        var changed = fixture.authorityJSON; changed["authorityRevision"] = 999
        let later = try JSONDecoder().decode(CandidateVerifierCloudAuthorityV1.self, from: JSONSerialization.data(withJSONObject: changed))
        var reads = 0
        do {
            _ = try await fixture.product.verify(context: fixture.context, repository: fixture.repository, candidateBytesRoot: fixture.escrowRoot, scratchRoot: parent, readAuthority: { reads += 1; return reads == 1 ? fixture.authority : later })
            Issue.record("A result must not survive authority drift")
        } catch let error as CandidateBoundVerifierProductV1Error { #expect(error == .authorityMismatch) }
        #expect(fixture.process.startCount == 1)
        try Data("tampered".utf8).write(to: fixture.patchURL)
        do {
            _ = try await fixture.product.verify(context: fixture.context, repository: fixture.repository, candidateBytesRoot: fixture.escrowRoot, scratchRoot: parent, readAuthority: { fixture.authority })
            Issue.record("Tampered E1 must reject")
        } catch is AcceptedCandidateEscrowLocalReadbackError {}
        #expect(fixture.process.startCount == 1)
    }

    @Test @MainActor
    func pendingQueuePreservesArrivalsDuringVerificationAndRejectsConflicts() throws {
        let parent = temporaryDirectory("verifier-queue")
        defer { try? FileManager.default.removeItem(at: parent) }
        let fixture = try makeProductFixture(parent: parent, entries: [CandidateVerifierEntryV1(path: "README.md", bytes: Data("candidate".utf8))])
        var queue = CandidateVerifierPendingContextsV1()
        let enqueuedFirst = queue.enqueue(fixture.context)
        #expect(enqueuedFirst)
        #expect(queue.contains(fixture.context))
        let active = queue.takeNext()
        #expect(active == fixture.context)
        #expect(queue.contains(fixture.context))
        var object = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(fixture.context)) as? [String: Any])
        object["candidateContentDigest"] = String(repeating: "f", count: 64)
        let conflict = try JSONDecoder().decode(DesktopVerifiedTerminalExecutionContext.self, from: JSONSerialization.data(withJSONObject: object))
        let enqueuedConflict = queue.enqueue(conflict)
        #expect(!enqueuedConflict)
        let enqueuedDuplicate = queue.enqueue(fixture.context)
        #expect(enqueuedDuplicate)
        var expected: [DesktopVerifiedTerminalExecutionContext] = []
        for _ in 0..<31 {
            object["engineeringExecutionJobId"] = UUID().uuidString.lowercased()
            object["executionRunId"] = UUID().uuidString.lowercased()
            let context = try JSONDecoder().decode(DesktopVerifiedTerminalExecutionContext.self, from: JSONSerialization.data(withJSONObject: object))
            expected.append(context)
            let accepted = queue.enqueue(context)
            #expect(accepted)
        }
        object["executionRunId"] = UUID().uuidString.lowercased()
        let overflowAccepted = queue.enqueue(try JSONDecoder().decode(DesktopVerifiedTerminalExecutionContext.self, from: JSONSerialization.data(withJSONObject: object)))
        #expect(!overflowAccepted)
        let whileActive = queue.takeNext()
        #expect(whileActive == nil)
        queue.completeActive()
        #expect(!queue.contains(fixture.context))
        for context in expected { let next = queue.takeNext(); #expect(next == context); queue.completeActive() }
        let drained = queue.takeNext()
        #expect(drained == nil)
    }

    @Test @MainActor
    func candidateVerifierWaitIsBoundedByOwnerRequestExpiry() async {
        var pending = true
        Task {
            try? await Task.sleep(nanoseconds: 5_000_000)
            pending = false
        }
        #expect(await CandidateVerifierPendingContextsV1.waitForCompletion(
            until: Date().addingTimeInterval(1),
            whilePending: { pending },
        ))

        var slowPending = true
        let slowTask = Task { @MainActor in
            try? await Task.sleep(nanoseconds: 2_000_000_000)
            slowPending = false
        }
        let startedAt = Date()
        let completedBeforeExpiry = await CandidateVerifierPendingContextsV1.waitForCompletion(
            until: Date().addingTimeInterval(0.01),
            whilePending: { slowPending },
        )
        let elapsed = Date().timeIntervalSince(startedAt)
        #expect(!completedBeforeExpiry)
        #expect(elapsed < 0.5)
        slowTask.cancel()
        await slowTask.value
    }

    @Test @MainActor
    func overlappingRunnerInvocationsUseDistinctPrivateScratchDirectories() async throws {
        let fixture = try makeRunnerFixture(status: "PASS", mutationSucceeded: false)
        defer { try? fixture.candidate.dispose(); try? FileManager.default.removeItem(at: fixture.parent) }
        let first = FakeVerifierProcess(output: fixture.process.output, completesImmediately: false)
        let second = FakeVerifierProcess(output: fixture.process.output, completesImmediately: false)
        var calls = 0
        let runner = QemuReadonlyVerifierRunnerV1(processFactory: { calls += 1; return calls == 1 ? first : second }, runtimeRegistry: { fixture.registry })
        let firstTask = Task { try await runner.run(materializedCandidate: fixture.candidate, candidateInput: fixture.input, contract: fixture.contract) }
        let secondTask = Task { try await runner.run(materializedCandidate: fixture.candidate, candidateInput: fixture.input, contract: fixture.contract) }
        for _ in 0..<100 where calls < 2 { try await Task.sleep(for: .milliseconds(10)) }
        #expect(calls == 2)
        #expect(first.currentDirectory != second.currentDirectory)
        for directory in [first.currentDirectory, second.currentDirectory].compactMap({ $0 }) {
            #expect(FileManager.default.fileExists(atPath: directory.path))
            #expect(directory.lastPathComponent.hasPrefix("planloop-verifier-scratch-"))
        }
        first.finish(); second.finish()
        #expect(try await firstTask.value.executionResult == .passed)
        #expect(try await secondTask.value.executionResult == .passed)
        for directory in [first.currentDirectory, second.currentDirectory].compactMap({ $0 }) {
            #expect(!FileManager.default.fileExists(atPath: directory.path))
        }
    }

    @Test @MainActor
    func runnerRejectsMountOptionDelimiterBeforeStartingProcess() async throws {
        let fixture = try makeRunnerFixture(status: "PASS", mutationSucceeded: false)
        defer { try? fixture.candidate.dispose(); try? FileManager.default.removeItem(at: fixture.parent) }
        for delimiter in [",", "\n", "\r"] {
            let root = fixture.parent.appendingPathComponent("hostile\(delimiter)candidate")
            try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
            let candidate = MaterializedCandidateV1(rootURL: root, candidateContentDigest: fixture.candidate.candidateContentDigest, materializedPaths: [])
            do {
                _ = try await QemuReadonlyVerifierRunnerV1(processFactory: { fixture.process }, runtimeRegistry: { fixture.registry }).run(materializedCandidate: candidate, candidateInput: fixture.input, contract: fixture.contract)
                Issue.record("Mount option delimiter must reject")
            } catch let error as QemuReadonlyVerifierRunnerV1Error { #expect(error == .candidateRootUnavailable) }
        }
        #expect(fixture.process.startCount == 0)
    }

    private struct ProductFixture {
        let product: CandidateBoundVerifierProductV1
        let context: DesktopVerifiedTerminalExecutionContext
        let repository: RepoRoot
        let escrowRoot: URL
        let patchURL: URL
        let authority: CandidateVerifierCloudAuthorityV1
        let authorityJSON: [String: Any]
        let process: FakeVerifierProcess
    }

    @MainActor
    private func makeProductFixture(parent: URL, entries: [CandidateVerifierEntryV1], realRegistry: ProductVerifierRuntimeRegistryV1? = nil) throws -> ProductFixture {
        let repo = try CandidateRepoFixture(parent: parent)
        let patch = try repo.makePatch(entries)
        let candidateDigest = try ProviderContractV11.candidateContentIdentityV1Digest(baselineCommit: repo.baselineCommit, binaryPatch: patch, files: entries.map { ($0.path, $0.bytes) })
        let changedPathsDigest = try AcceptedCandidateEscrowLocalReadbackV1.changedPathsPayloadDigest(entries.map(\.path))
        let context = DesktopVerifiedTerminalExecutionContext(
            organizationId: UUID().uuidString.lowercased(), workspaceId: UUID().uuidString.lowercased(), sessionId: UUID().uuidString.lowercased(), membershipId: UUID().uuidString.lowercased(), deviceId: UUID().uuidString.lowercased(), intentId: "fixture-intent", repositoryId: UUID().uuidString.lowercased(), goalId: UUID().uuidString.lowercased(), goalVersionId: UUID().uuidString.lowercased(), repositoryBindingId: UUID().uuidString.lowercased(), authorityRevision: 4, engineeringExecutionJobId: UUID().uuidString.lowercased(), executionRunId: UUID().uuidString.lowercased(), writerLeaseId: "fixture-lease", writerEpoch: 2, writerFencingToken: 3, expectedHead: repo.baselineCommit, terminalProofDigest: String(repeating: "a", count: 64), terminalStatus: "COMPLETED", canonicalHead: repo.baselineCommit, changedPathsDigest: changedPathsDigest, candidateContentDigest: candidateDigest, retainedAt: "2026-10-04T00:00:00.000Z"
        )
        let bindingJSON = "[\"\(context.engineeringExecutionJobId)\",\"\(context.executionRunId)\",\"\(context.writerLeaseId)\",\(context.writerEpoch),\(context.writerFencingToken)]"
        let escrowRoot = parent.appendingPathComponent("escrow")
        let bindingDirectory = escrowRoot.appendingPathComponent(candidateDigest).appendingPathComponent(sha256(Data(bindingJSON.utf8)))
        try FileManager.default.createDirectory(at: bindingDirectory, withIntermediateDirectories: true)
        for url in [escrowRoot, bindingDirectory.deletingLastPathComponent(), bindingDirectory] { try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: url.path) }
        let patchURL = bindingDirectory.appendingPathComponent("binary-patch.bin")
        try patch.write(to: patchURL)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: patchURL.path)
        var manifestFiles: [[String: Any]] = []
        for (index, entry) in entries.enumerated() {
            let storageName = "file-\(String(format: "%04d", index)).bin"
            let file = bindingDirectory.appendingPathComponent(storageName)
            try entry.bytes.write(to: file)
            try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
            manifestFiles.append(["path": entry.path, "byteLength": entry.bytes.count, "storageName": storageName])
        }
        let manifest: [String: Any] = ["schemaVersion": 1, "jobId": context.engineeringExecutionJobId, "executionRunId": context.executionRunId, "writerLeaseId": context.writerLeaseId, "writerEpoch": context.writerEpoch, "writerFencingToken": context.writerFencingToken, "baselineCommit": context.expectedHead, "candidateContentDigest": candidateDigest, "binaryPatchByteLength": patch.count, "files": manifestFiles]
        let manifestURL = bindingDirectory.appendingPathComponent("manifest.json")
        try JSONSerialization.data(withJSONObject: manifest).write(to: manifestURL)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: manifestURL.path)
        let authorityJSON: [String: Any] = [
            "schemaVersion": 1, "organizationId": context.organizationId, "workspaceId": context.workspaceId, "sessionId": context.sessionId, "membershipId": context.membershipId, "deviceId": context.deviceId,
            "goalId": context.goalId, "goalVersionId": context.goalVersionId, "repositoryId": context.repositoryId, "repositoryBindingId": context.repositoryBindingId, "authorityRevision": context.authorityRevision,
            "canonicalRemoteIdentity": repo.registeredRoot.normalizedRemoteIdentity!, "branch": "main", "baselineCommit": context.expectedHead, "jobId": context.engineeringExecutionJobId, "executionRunId": context.executionRunId, "writerLeaseId": context.writerLeaseId, "writerEpoch": context.writerEpoch, "writerFencingToken": context.writerFencingToken,
            "terminalProofDigest": context.terminalProofDigest, "changedPathsDigest": context.changedPathsDigest, "candidateContentDigest": candidateDigest, "contractDigest": String(repeating: "b", count: 64), "contractSchemaVersion": 1,
            "allowedRelativePaths": entries.map(\.path).sorted(),
            "verificationCriteria": [["criterionId": "candidate-test", "description": "test candidate", "required": true, "verification": ["verifierId": RegisteredVerifierV1.qemuReadonlyCandidateId, "verifierVersion": RegisteredVerifierV1.version, "verifierPolicyVersion": RegisteredVerifierV1.policyVersion, "typedParameters": ["timeoutMs": realRegistry == nil ? 2_000 : 15_000], "expectedResult": ["status": "PASS"], "freeFormCommand": false]]],
        ]
        let authority = try JSONDecoder().decode(CandidateVerifierCloudAuthorityV1.self, from: JSONSerialization.data(withJSONObject: authorityJSON))
        let payload: [String: Any] = ["schemaVersion": 2, "candidateContentDigest": candidateDigest, "status": "PASS", "candidateMount": "ro", "scratchMount": "rw", "mutationSucceeded": false, "observedCandidateContentDigest": candidateDigest, "verificationInputDigest": "$INPUT_DIGEST", "candidateTreeSha256": "$TREE_DIGEST", "candidateTreeUnchanged": true, "isolationProbePassed": true, "networkAbsent": true, "references": []]
        let process = FakeVerifierProcess(output: "PLANLOOP_VERIFIER_RESULT_V1 " + String(data: try JSONSerialization.data(withJSONObject: payload), encoding: .utf8)!)
        let registry = try ProductVerifierRuntimeRegistryFixture(parent: parent).load()
        let runner: QemuReadonlyVerifierRunnerV1
        if let realRegistry { runner = QemuReadonlyVerifierRunnerV1(runtimeRegistry: { realRegistry }) }
        else { runner = QemuReadonlyVerifierRunnerV1(processFactory: { process }, runtimeRegistry: { registry }) }
        let product = CandidateBoundVerifierProductV1(execution: CandidateBoundVerifierExecutionV1(runner: runner))
        return ProductFixture(product: product, context: context, repository: repo.registeredRoot, escrowRoot: escrowRoot, patchURL: patchURL, authority: authority, authorityJSON: authorityJSON, process: process)
    }

    @MainActor
    private final class FakeVerifierProcess: CandidateVerifierManagedProcessV1 {
        var output: String
        let exitStatus: Int32
        let completesImmediately: Bool
        var arguments: [String] = []
        var isRunning = false
        var latestOutput = ""
        var startCount = 0
        var stopCount = 0
        var failsToStart = false
        var currentDirectory: URL?
        var exitHandler: (@MainActor @Sendable (Int32) -> Void)?

        init(output: String, exitStatus: Int32 = 0, completesImmediately: Bool = true) {
            self.output = output
            self.exitStatus = exitStatus
            self.completesImmediately = completesImmediately
        }

        func start(
            executableURL: URL,
            arguments: [String],
            environment: [String: String],
            currentDirectoryURL: URL?,
            onOutput: (@MainActor @Sendable (String) -> Void)?,
            onExit: (@MainActor @Sendable (Int32) -> Void)?,
        ) throws {
            self.arguments = arguments
            currentDirectory = currentDirectoryURL
            exitHandler = onExit
            startCount += 1
            if failsToStart { throw NSError(domain: "FakeVerifierProcess", code: 1) }
            isRunning = true
            // Protocol metadata comes from this invocation, never from a stale
            // fixture scratch directory. This is still a mock process test.
            let inputArgument = arguments.first { $0.contains("mount_tag=planloop-verifier-input") }!
            let path = inputArgument.components(separatedBy: "path=")[1].components(separatedBy: ",mount_tag=")[0]
            let tree = try Data(contentsOf: URL(fileURLWithPath: path).appendingPathComponent("tree.tsv"))
            let inputDigest = arguments.first { $0.hasPrefix("name=opt/planloop/verifier/input-digest,string=") }!.components(separatedBy: "string=")[1]
            latestOutput = output.replacingOccurrences(of: "$INPUT_DIGEST", with: inputDigest).replacingOccurrences(of: "$TREE_DIGEST", with: CandidateVerifierGuestInputV1.sha256(tree))
            onOutput?(latestOutput)
            if completesImmediately {
                isRunning = false
                onExit?(exitStatus)
            }
        }

        func finish() { isRunning = false; exitHandler?(exitStatus) }
        func stop(timeout: TimeInterval) { stopCount += 1; isRunning = false }
        func reset() { isRunning = false }
    }

    private struct RunnerFixture {
        let parent: URL
        let candidate: MaterializedCandidateV1
        let input: CandidateVerifierMaterialInputV1
        let contract: GoalVerificationContract
        let process: FakeVerifierProcess
        let registry: ProductVerifierRuntimeRegistryV1
    }

    @MainActor
    private func makeRunnerFixture(
        status: String,
        mutationSucceeded: Bool,
        candidateMount: String = "ro",
        scratchMount: String = "rw",
        exitStatus: Int32 = 0,
        timeoutMs: Int = 2_000,
        completesImmediately: Bool = true,
        qemuDigestOverride: String? = nil,
        guestDigestOverride: String? = nil,
    ) throws -> RunnerFixture {
        let parent = temporaryDirectory("candidate-runner-fixture")
        let repo = try CandidateRepoFixture(parent: parent)
        let bytes = Data("fixture".utf8)
        let entries = [CandidateVerifierEntryV1(path: "fixture.txt", bytes: bytes)]
        let patch = try repo.makePatch(entries)
        let digest = try ProviderContractV11.candidateContentIdentityV1Digest(
            baselineCommit: repo.baselineCommit,
            binaryPatch: patch,
            files: entries.map { ($0.path, $0.bytes) },
        )
        let candidate = try CandidateVerifierMaterializerV1.materialize(
            input: CandidateVerifierMaterialInputV1(
                baselineCommit: repo.baselineCommit,
                binaryPatch: patch,
                files: entries,
                candidateContentDigest: digest,
            ),
            registeredRepository: repo.registeredRoot,
            under: parent,
        )
        let registry = try ProductVerifierRuntimeRegistryFixture(
            parent: parent, qemuDigest: qemuDigestOverride, guestDigest: guestDigestOverride
        ).load()
        let contract = GoalVerificationContract(
            verifierId: RegisteredVerifierV1.qemuReadonlyCandidateId,
            verifierVersion: RegisteredVerifierV1.version,
            verifierPolicyVersion: RegisteredVerifierV1.policyVersion,
            typedParameters: [
                "timeoutMs": .number(Double(timeoutMs)),
            ],
            expectedResult: ["status": .string("PASS")],
        )
        let guestPayload: [String: Any] = [
            "schemaVersion": 2,
            "candidateContentDigest": digest,
            "status": status,
            "candidateMount": candidateMount,
            "scratchMount": scratchMount,
            "mutationSucceeded": mutationSucceeded, "observedCandidateContentDigest": digest, "verificationInputDigest": "$INPUT_DIGEST", "candidateTreeSha256": "$TREE_DIGEST", "candidateTreeUnchanged": true, "isolationProbePassed": true, "networkAbsent": true,
            "references": [],
        ]
        let guestJSON = String(data: try JSONSerialization.data(withJSONObject: guestPayload), encoding: .utf8)!
        let process = FakeVerifierProcess(output: "PLANLOOP_VERIFIER_RESULT_V1 " + guestJSON, exitStatus: exitStatus, completesImmediately: completesImmediately)
        return RunnerFixture(parent: parent, candidate: candidate, input: CandidateVerifierMaterialInputV1(baselineCommit: repo.baselineCommit, binaryPatch: patch, files: entries, candidateContentDigest: digest), contract: contract, process: process, registry: registry)
    }

    private struct CandidateRepoFixture {
        let parent: URL
        let canonicalRepository: URL
        let baselineCommit: String
        let registeredRoot: RepoRoot

        init(parent: URL) throws {
            self.parent = parent
            canonicalRepository = parent.appendingPathComponent("registered-repository", isDirectory: true)
            try FileManager.default.createDirectory(at: canonicalRepository, withIntermediateDirectories: false)
            _ = try Self.git(["-C", canonicalRepository.path, "init", "-q", "-b", "main"])
            _ = try Self.git(["-C", canonicalRepository.path, "config", "user.name", "Candidate Fixture"])
            _ = try Self.git(["-C", canonicalRepository.path, "config", "user.email", "candidate-fixture@example.invalid"])
            _ = try Self.git(["-C", canonicalRepository.path, "remote", "add", "origin", "https://example.invalid/planloop/candidate-fixture.git"])
            try Data("baseline\n".utf8).write(to: canonicalRepository.appendingPathComponent("README.md"))
            try FileManager.default.createDirectory(at: canonicalRepository.appendingPathComponent("Sources", isDirectory: true), withIntermediateDirectories: true)
            try Data("old file\n".utf8).write(to: canonicalRepository.appendingPathComponent("Sources/old.swift"))
            try Data("untouched baseline\n".utf8).write(to: canonicalRepository.appendingPathComponent("Sources/untouched.swift"))
            _ = try Self.git(["-C", canonicalRepository.path, "add", "-A"])
            _ = try Self.git(["-C", canonicalRepository.path, "commit", "-q", "-m", "baseline"])
            baselineCommit = try Self.git(["-C", canonicalRepository.path, "rev-parse", "HEAD"])
            let remote = "https://example.invalid/planloop/candidate-fixture.git"
            registeredRoot = RepoRoot(
                alias: "candidate-fixture",
                path: canonicalRepository.path,
                normalizedRemoteIdentity: DesktopStore.normalizeRemoteIdentity(remote),
                defaultBranch: "main",
                observedHead: baselineCommit,
            )
        }

        func makePatch(_ entries: [CandidateVerifierEntryV1]) throws -> Data {
            for entry in entries {
                let url = canonicalRepository.appendingPathComponent(entry.path)
                switch entry.kind {
                case .deletedFile:
                    try FileManager.default.removeItem(at: url)
                case .renamedFile:
                    guard let source = entry.renamedFrom else { throw CandidateVerifierMaterializerV1Error.invalidRename }
                    let sourceURL = canonicalRepository.appendingPathComponent(source)
                    if FileManager.default.fileExists(atPath: sourceURL.path) { try FileManager.default.removeItem(at: sourceURL) }
                    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
                    try entry.bytes.write(to: url)
                case .regularFile:
                    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
                    try entry.bytes.write(to: url)
                case .symlink, .directory, .submodule, .unsupportedMode:
                    break
                }
            }
            _ = try Self.git(["-C", canonicalRepository.path, "add", "-A"])
            let patch = try Self.gitData(["-C", canonicalRepository.path, "diff", "--cached", "--binary", "--no-renames", baselineCommit, "--"])
            return patch
        }

        func modifyUnrepresentedBaselineFile() throws {
            try Data("unrepresented mutation\n".utf8).write(to: canonicalRepository.appendingPathComponent("Sources/untouched.swift"))
            _ = try Self.git(["-C", canonicalRepository.path, "add", "-A"])
        }

        private static func git(_ arguments: [String]) throws -> String {
            let data = try gitData(arguments)
            return String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
        }

        private static func gitData(_ arguments: [String]) throws -> Data {
            let process = Process()
            process.executableURL = URL(fileURLWithPath: "/usr/bin/git")
            process.arguments = arguments
            process.environment = ["PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_TERMINAL_PROMPT": "0"]
            let output = Pipe()
            process.standardOutput = output
            process.standardError = FileHandle.nullDevice
            try process.run()
            let data = output.fileHandleForReading.readDataToEndOfFile()
            process.waitUntilExit()
            guard process.terminationStatus == 0 else { throw CandidateVerifierMaterializerV1Error.materializationFailed }
            return data
        }
    }

    private func temporaryDirectory(_ name: String) -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("PlanLoop-\(name)-\(UUID().uuidString)", isDirectory: true)
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    private static func sha256(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    private func sha256(_ data: Data) -> String {
        Self.sha256(data)
    }
}
