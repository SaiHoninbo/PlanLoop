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
        runner: QemuReadonlyVerifierRunnerV1 = QemuReadonlyVerifierRunnerV1(),
    ) {
        self.materializer = materializer
        self.runner = runner
    }

    func execute(
        candidate: CandidateVerifierMaterialInputV1,
        registeredRepository: RepoRoot,
        scratchRoot: URL,
        verification: GoalVerificationContract,
    ) async throws -> VerifierResultV1 {
        // Missing product artifacts cannot trigger even candidate rebuilding.
        _ = try runner.validateContract(verification)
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
        return try await runner.run(materializedCandidate: materialized, candidateInput: candidate, contract: verification)
    }

    func validateContract(_ contract: GoalVerificationContract) throws {
        _ = try runner.validateContract(contract)
    }

    func currentCandidateIntegrityRuntimeIdentity(
        candidate: CandidateVerifierMaterialInputV1,
        registeredRepository: RepoRoot,
        scratchRoot: URL,
        verification: GoalVerificationContract,
    ) throws -> CandidateIntegrityRuntimeIdentityV1 {
        _ = try runner.validateContract(verification)
        let materialized = try materializer(candidate, registeredRepository, scratchRoot)
        defer { try? materialized.dispose() }
        return try runner.currentCandidateIntegrityRuntimeIdentity(
            materializedCandidate: materialized,
            candidateInput: candidate,
            contract: verification,
        )
    }
}
