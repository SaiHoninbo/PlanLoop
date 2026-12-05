import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  canonicalGoalVersionBytes,
  disabledGoalContinuationSuccessorAuthorizationV1,
  engineeringIntentDigest,
  engineeringIntentToGoalContractPayloadV2,
  parseEngineeringIntentV2,
  parseEngineeringIntentV3,
  parseGoalContractV2Payload,
} from "@planloop/shared-contracts";
import { compileGoalContinuationOrphanDagCandidateV2 } from "../src/goalContinuationOrphanDagV2.js";

describe("Goal DAG orphan continuation candidate V2", () => {
  it("uses the existing Goal DAG and does not reuse an unresolved orphan candidate as terminal evidence", () => {
    const rootV2 = parseEngineeringIntentV2({
      kind: "planloop.engineering-intent", version: 2, intentId: "root-intent", state: "INTENT_READY",
      originalHumanIntentReference: "human-request-1", problem: "The original Run was orphaned.",
      desiredOutcome: "The accepted Goal continues under explicit V2 authority.", currentReality: "A Supervisor disposition exists.",
      targetCapability: "Continue the same Goal with a new Run and Lease.",
      engineeringDelta: "Re-evaluate the unresolved work under the same Goal.", nonGoals: [],
      acceptance: [{ criterionId: "acceptance-1", description: "The root Goal is independently verified.", required: true,
        verification: { verifierId: "verifier", verifierVersion: "1", verifierPolicyVersion: "1", typedParameters: {}, expectedResult: { outcome: "PASS" }, freeFormCommand: false } }],
      assumptions: [], unresolvedMaterialDecisions: [], engineeringQuestions: [],
      revisionIdentity: { revisionId: "root-revision-1", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" },
      semanticRequirements: [{ semanticId: "root-note", statement: "The same Goal remains authoritative.", semanticClass: "ASSUMPTION", closureBlocking: false }],
    });
    const root = parseEngineeringIntentV3({ ...rootV2, version: 3, successorExecutionV1: disabledGoalContinuationSuccessorAuthorizationV1() });
    const authorization = { contractVersion: 2, mode: "SAME_GOAL_ORPHAN_DISPOSITION", expiresAt: "2026-12-06T00:00:00.000Z",
      maxSuccessorJobs: 4, allowedCapabilities: ["AUTO_REPAIR", "LOCAL_REPO_READONLY", "LOCAL_SOURCE_WRITE", "TEST_BUILD"] } as const;
    const baseContract = engineeringIntentToGoalContractPayloadV2(root);
    const contractPayload = parseGoalContractV2Payload({ ...baseContract,
      verificationPolicy: { ...baseContract.verificationPolicy, orphanContinuationV2: authorization } });
    const goalVersionDigest = createHash("sha256").update(canonicalGoalVersionBytes(contractPayload, 2)).digest("hex");
    const claim = contractPayload.acceptanceClaims[0];
    const graph = {
      goalId: "goal-1",
      claims: [{ id: "persisted-claim-1", claimKey: claim.claimId, proposition: claim.proposition, scope: claim.scope,
        required: true, criticality: claim.criticality, applicability: claim.applicability }],
      evidenceItems: [], verifications: [], edges: [], evidenceDependencyApplicability: [],
      claimEvidenceApplicability: [{ claimId: "persisted-claim-1", evidenceIds: [], obligationIds: ["acceptance-1:proof"],
        applicability: "NOT_PROVEN", reasons: ["REQUIRED_PROOF_EVIDENCE_MISSING"], contentDigest: "e".repeat(64) }],
      goalClaimCoverage: { state: "PROJECTED", goalVersionId: "goal-version-2", goalVersionDigest, semanticRevision: 1,
        projection: { coverageNumerator: 0, coverageDenominator: 1, coverageRatio: 0, coverageState: "PARTIAL",
          unresolvedRequiredClaimIds: ["persisted-claim-1"], conflictedRequiredClaimIds: [], requiredObligationCount: 1,
          satisfiedObligationCount: 0, obligationCoverageRatio: 0, unresolvedObligationIds: ["acceptance-1:proof"],
          conflictedCriticalClaimIds: [], closureCoverageState: "PARTIAL" } },
    } as any;
    const candidate = compileGoalContinuationOrphanDagCandidateV2({
      organizationId: "org-1", workspaceId: "workspace-1", sessionId: "session-1", membershipId: "membership-1", deviceId: "device-1",
      goalId: "goal-1", goalVersionId: "goal-version-2", goalVersionDigest, repositoryId: "repo-1",
      repositoryBindingId: "binding-current", authorityRevision: 5, baselineHead: "a".repeat(40), rootIntent: root,
      rootIntentId: root.intentId, rootIntentRevisionId: root.revisionIdentity.revisionId,
      rootIntentPayloadDigest: engineeringIntentDigest(root), contractPayload, graph,
      scopeApproval: { id: "scope-1", goalVersionId: "goal-version-2", repositoryBindingId: "binding-current",
        scopeDigest: "f".repeat(64), allowedRelativePaths: ["src"], planPayload: { orphanContinuationV2: authorization } },
      existingSuccessorJobs: 0, now: Date.parse("2026-12-05T00:00:00.000Z"),
    });
    expect(candidate).toMatchObject({ state: "READY", executionAuthority: "NONE", blockers: [] });
    expect(candidate.sourceGraphDigest).toMatch(/^[a-f0-9]{64}$/u);
    expect(candidate.dispatchPlan.some(lane => lane.laneId === "writer:goal" && lane.mode === "WRITER")).toBe(true);
    expect(candidate.dispatchPlan.every(lane => lane.mode === "READONLY" || lane.mode === "WRITER")).toBe(true);
  });
});
