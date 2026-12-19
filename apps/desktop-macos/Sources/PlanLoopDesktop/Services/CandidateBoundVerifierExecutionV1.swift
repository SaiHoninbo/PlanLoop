import Foundation

/// Product composition seam for the proven read-only verifier surface.  It
/// deliberately accepts a bounded candidate readback and returns only a
/// bounded local result; it does not create Cloud Evidence, authority, or a
/// checkpoint.
@MainActor
final class CandidateBoundVerifierExecutionV1 {
    private let materializer: (CandidateVerifierMaterialInputV1, RepoRoot, URL) throws -> MaterializedCandidateV1
    private let runner: QemuReadonlyVerifierRunnerV1

    init(
        materializer: @escaping (CandidateVerifierMaterialInputV1, RepoRoot, URL) throws -> MaterializedCandidateV1 = { input, repository, root in
            try CandidateVerifierMaterializerV1.materialize(input: input, registeredRepository: repository, under: root)
        },
        runner: QemuReadonlyVerifierRunnerV1? = nil,
    ) {
        self.materializer = materializer
        self.runner = runner ?? QemuReadonlyVerifierRunnerV1()
    }

    func execute(
        candidate: CandidateVerifierMaterialInputV1,
        registeredRepository: RepoRoot,
        scratchRoot: URL,
        verification: GoalVerificationContract,
        runtimeApproval: CandidateVerifierRuntimeApprovalV1? = nil,
        onVerifierProcessStarted: (() -> Void)? = nil,
    ) async throws -> VerifierResultV1 {
        // Missing product artifacts cannot trigger even candidate rebuilding.
        try validateContract(verification, runtimeApproval: runtimeApproval)
        var shortLivedPatch = candidate.binaryPatch
        let shortLivedFiles = candidate.files.map { CandidateVerifierEntryV1(
            path: $0.path,
            bytes: $0.bytes,
            kind: $0.kind,
            renamedFrom: $0.renamedFrom,
        ) }
        defer {
            shortLivedPatch.resetBytes(in: 0..<shortLivedPatch.count)
            for index in shortLivedFiles.indices {
                var bytes = shortLivedFiles[index].bytes
                bytes.resetBytes(in: 0..<bytes.count)
            }
        }

        let materialized = try materializer(candidate, registeredRepository, scratchRoot)
        defer { try? materialized.dispose() }
        return try await runner.run(
            materializedCandidate: materialized,
            candidateInput: candidate,
            contract: verification,
            runtimeApproval: runtimeApproval,
            onProcessStarted: onVerifierProcessStarted,
        )
    }

    func validateContract(
        _ contract: GoalVerificationContract,
        runtimeApproval: CandidateVerifierRuntimeApprovalV1? = nil,
    ) throws {
        _ = try runner.validateContract(contract, runtimeApproval: runtimeApproval)
    }

    func currentCandidateIntegrityRuntimeIdentity(
        candidate: CandidateVerifierMaterialInputV1,
        registeredRepository: RepoRoot,
        scratchRoot: URL,
        verification: GoalVerificationContract,
        runtimeApproval: CandidateVerifierRuntimeApprovalV1? = nil,
    ) throws -> CandidateIntegrityRuntimeIdentityV1 {
        try validateContract(verification, runtimeApproval: runtimeApproval)
        let materialized = try materializer(candidate, registeredRepository, scratchRoot)
        defer { try? materialized.dispose() }
        return try runner.currentCandidateIntegrityRuntimeIdentity(
            materializedCandidate: materialized,
            candidateInput: candidate,
            contract: verification,
            runtimeApproval: runtimeApproval,
        )
    }
}
