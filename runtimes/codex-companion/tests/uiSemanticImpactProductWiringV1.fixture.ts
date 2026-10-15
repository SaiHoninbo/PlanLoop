import { createHash } from "node:crypto";
import {
  canonicalGoalContractV2Bytes,
  createUiSourceSemanticBindingV1,
  parseGoalContractV2Payload,
  type ImpactScopedVerificationContextV1,
  type ImpactScopedVerificationProjectionV1,
} from "@planloop/shared-contracts";

export const UI_SEMANTIC_PRODUCT_AT = "2026-10-09T00:00:00.000Z";
export const UI_SEMANTIC_PRODUCT_OBLIGATION_ID = "semantic:semantic.send:proof";
export const UI_SEMANTIC_PRODUCT_LANE_ID = `verifier:${UI_SEMANTIC_PRODUCT_OBLIGATION_ID}`;

export function uiSemanticProductContext(overrides: Partial<ImpactScopedVerificationContextV1> = {}): ImpactScopedVerificationContextV1 {
  return {
    goalId: "goal-ui-product-1",
    repositoryId: "repo-ui-product-1",
    executionRunId: "run-ui-product-1",
    authorityRevision: 5,
    observedAt: UI_SEMANTIC_PRODUCT_AT,
    normalVerifierLaneIds: [UI_SEMANTIC_PRODUCT_LANE_ID],
    ...overrides,
  };
}

export function uiSemanticProductGoalContract(blocking = true) {
  const uiSourceSemanticBinding = createUiSourceSemanticBindingV1({
    bindingRevision: 7,
    bindings: [{
      uiSurfaceId: "surface.composer",
      semanticId: "semantic.send",
      sourceSelectors: [{ kind: "path", value: "src/ui.ts" }],
    }],
  });
  return parseGoalContractV2Payload({
    objective: "Keep a UI semantic connected to existing verification.",
    acceptanceClaims: blocking ? [{
      claimId: "semantic:semantic.send",
      proposition: "The composer sends exactly once.",
      scope: { semanticId: "semantic.send", semanticClass: "INVARIANT" },
      required: true,
      criticality: "REQUIRED",
      applicability: "APPLICABLE",
    }] : [],
    proofObligations: blocking ? [{
      obligationId: UI_SEMANTIC_PRODUCT_OBLIGATION_ID,
      claimId: "semantic:semantic.send",
      acceptableEvidenceClasses: ["TEST"],
      freshnessRequirement: "CURRENT",
      independenceRequirement: "INDEPENDENT",
      completenessRequirement: "COMPLETE",
    }] : [],
    constraints: [],
    nonGoals: [],
    stopConditions: [],
    verificationPolicy: blocking ? {
      executableVerifierBindingsV1: {
        schemaVersion: 1,
        bindings: [{
          obligationId: UI_SEMANTIC_PRODUCT_OBLIGATION_ID,
          verification: {
            verifierId: "planloop.test.ui-semantic",
            verifierVersion: "1",
            verifierPolicyVersion: "ui-v1",
            typedParameters: { mode: "read-only" },
            expectedResult: { status: "PASS" },
            freeFormCommand: false,
          },
        }],
      },
    } : {},
    semanticDeclarations: [{
      semanticId: "semantic.send",
      statement: "The composer sends exactly once.",
      semanticClass: "INVARIANT",
      closureBlocking: blocking,
    }],
    uiSemanticIdentities: [{ uiSurfaceId: "surface.composer", semanticId: "semantic.send" }],
    uiSourceSemanticBinding,
  });
}

export function uiSemanticProductReadbacks(
  context: ImpactScopedVerificationContextV1,
  options: { blocking?: boolean; staleBinding?: boolean; incompleteChanges?: boolean; staleEvidence?: boolean } = {},
) {
  const contract = uiSemanticProductGoalContract(options.blocking ?? true);
  const contractDigest = createHash("sha256").update(canonicalGoalContractV2Bytes(contract)).digest("hex");
  const versionId = "goal-version-ui-product-1";
  const sourceRefs = ["source-change-ui-product-1"];
  const sourceRevision = 17;
  const sourceDigest = "a".repeat(64);
  const sourceBinding = contract.uiSourceSemanticBinding!;
  const goalContractReadback = {
    goalId: context.goalId,
    goalVersionId: versionId,
    contractSchemaVersion: 2,
    contractDigest,
    observedAt: context.observedAt,
    contractPayload: contract,
  };
  const sourceChangeReadback = {
    goalId: context.goalId,
    repositoryId: context.repositoryId,
    executionRunId: context.executionRunId,
    goalVersionId: versionId,
    goalVersionDigest: contractDigest,
    repositoryBindingId: "repo-binding-ui-product-1",
    head: "b".repeat(40),
    authorityRevision: context.authorityRevision,
    observedAt: context.observedAt,
    changeSetState: options.incompleteChanges ? "INCOMPLETE" : "CURRENT_COMPLETE",
    currentBindingRevision: sourceBinding.bindingRevision,
    currentBindingDigest: options.staleBinding ? "c".repeat(64) : sourceBinding.bindingDigest,
    changedSourceSelectors: [{ kind: "path", value: "src/ui.ts" }],
    sourceRefs,
    sourceRevision,
    sourceDigest,
  };
  const provenance = { sourceRefs, sourceRevision, sourceDigest };
  const acc3Projection: ImpactScopedVerificationProjectionV1 = {
    contractVersion: 1,
    context,
    current: {
      goalVersionId: versionId,
      repositoryBindingId: "repo-binding-ui-product-1",
      head: "b".repeat(40),
      authorityRevision: context.authorityRevision,
      changedPaths: ["src/ui.ts"],
      asOf: context.observedAt,
    },
    obligations: options.blocking === false ? [] : [{
      obligationId: UI_SEMANTIC_PRODUCT_OBLIGATION_ID,
      claimId: "semantic:semantic.send",
      persistedClaimId: "persisted-semantic-send",
      acceptableEvidenceClasses: ["TEST"],
    }],
    testMappings: options.blocking === false ? [] : [{
      ...provenance,
      obligationId: UI_SEMANTIC_PRODUCT_OBLIGATION_ID,
      verifierLaneIds: [UI_SEMANTIC_PRODUCT_LANE_ID],
    }],
    evidence: options.blocking === false ? [] : [{
      ...provenance,
      obligationId: UI_SEMANTIC_PRODUCT_OBLIGATION_ID,
      claimId: "semantic:semantic.send",
      evidenceItemId: "evidence-semantic-send-1",
      verificationId: "verification-semantic-send-1",
      evidenceDigest: "d".repeat(64),
      verificationDigest: "e".repeat(64),
      verificationClaimId: "persisted-semantic-send",
      verificationEvidenceItemIds: ["evidence-semantic-send-1"],
      verificationObligationIds: [UI_SEMANTIC_PRODUCT_OBLIGATION_ID],
      latestForClaim: true,
      evidenceClass: "TEST",
      verificationQuality: { epistemicState: "SUPPORTED", fresh: !options.staleEvidence, independent: true, complete: true },
      sourceDependencyCoverage: "COMPLETE",
      dependencies: {
        goalVersionId: versionId,
        repositoryBindingId: "repo-binding-ui-product-1",
        authorityRevision: context.authorityRevision,
        head: "b".repeat(40),
        sourcePaths: ["src/previous-ui.ts"],
        observedAt: context.observedAt,
        maxAgeMs: 60_000,
      },
    }],
    obligationCoverage: {
      ...provenance,
      goalVersionId: versionId,
      observedAt: context.observedAt,
      unresolvedObligationIds: [],
      unresolvedRequiredClaimIds: [],
      conflictedRequiredClaimIds: [],
      conflictedCriticalClaimIds: [],
    },
    boundaryAssessment: {
      ...provenance,
      coverage: options.incompleteChanges ? "NOT_PROVEN" : "COMPLETE",
      observedAt: context.observedAt,
      assessedChangedPaths: ["src/ui.ts"],
      reasons: [],
    },
  };
  return { goalContractReadback, sourceChangeReadback, acc3Projection, contract };
}
