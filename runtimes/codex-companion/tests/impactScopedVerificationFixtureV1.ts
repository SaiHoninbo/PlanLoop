import type { ImpactScopedVerificationContextV1, ImpactScopedVerificationProjectionV1 } from "@planloop/shared-contracts";

/** Explicit fixture mappings, never a product changed-path/evidence producer. */
export function impactScopedVerificationFixtureV1(context: ImpactScopedVerificationContextV1): ImpactScopedVerificationProjectionV1 {
  const source = { sourceRefs: ["fixture-readback"], sourceRevision: 1, sourceDigest: "d".repeat(64) };
  return {
    contractVersion: 1, context,
    current: { goalVersionId: "version-1", repositoryBindingId: "binding-1", authorityRevision: context.authorityRevision, head: "b".repeat(40), changedPaths: ["src/b.ts"], asOf: context.observedAt },
    obligations: ["a", "b"].map(obligationId => ({ obligationId, claimId: `claim-${obligationId}`, persistedClaimId: `persisted-${obligationId}`, acceptableEvidenceClasses: ["TEST_RESULT"] })),
    testMappings: ["a", "b"].map(obligationId => ({ ...source, obligationId, verifierLaneIds: [`verifier:${obligationId}`] })),
    evidence: ["a", "b"].map(obligationId => ({
      ...source, obligationId, claimId: `claim-${obligationId}`, evidenceItemId: `evidence-${obligationId}`, verificationId: `verification-${obligationId}`,
      evidenceDigest: "e".repeat(64), verificationDigest: "f".repeat(64), verificationClaimId: `persisted-${obligationId}`,
      verificationEvidenceItemIds: [`evidence-${obligationId}`], verificationObligationIds: [obligationId], latestForClaim: true,
      evidenceClass: "TEST_RESULT", verificationQuality: { epistemicState: "SUPPORTED", fresh: true, independent: true, complete: true },
      sourceDependencyCoverage: "COMPLETE", dependencies: {
        goalVersionId: "version-1", repositoryBindingId: "binding-1", authorityRevision: context.authorityRevision, head: "a".repeat(40), sourcePaths: [`src/${obligationId}.ts`],
        observedAt: context.observedAt, maxAgeMs: 60_000,
      },
    })),
    obligationCoverage: { ...source, goalVersionId: "version-1", observedAt: context.observedAt, unresolvedObligationIds: [], unresolvedRequiredClaimIds: [], conflictedRequiredClaimIds: [], conflictedCriticalClaimIds: [] },
    boundaryAssessment: { ...source, coverage: "COMPLETE", observedAt: context.observedAt, assessedChangedPaths: ["src/b.ts"], reasons: [] },
  };
}
