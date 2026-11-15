import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  canonicalGoalVersionBytes,
  disabledGoalContinuationSuccessorAuthorizationV1,
  engineeringIntentDigest,
  engineeringIntentToGoalContractPayloadV2,
  parseEngineeringIntentV2,
  parseEngineeringIntentV3,
} from "@planloop/shared-contracts";
import { compileGoalContinuationSuccessorCandidateV1 } from "../src/goalContinuationDagReevaluationV1.js";

describe("Cloud same-Goal successor candidate planning", () => {
  it("keeps successor planning blocked when the GoalVersion authorization is absent", () => {
    const rootIntentV2 = parseEngineeringIntentV2({
      kind: "planloop.engineering-intent",
      version: 2,
      intentId: "root-intent",
      state: "INTENT_READY",
      originalHumanIntentReference: "human-request-1",
      problem: "The Goal continues across terminal jobs.",
      desiredOutcome: "The accepted Goal remains unchanged during continuation.",
      currentReality: "A terminal predecessor exists.",
      targetCapability: "Bounded same-Goal continuation.",
      engineeringDelta: "Run only lanes authorized by the active GoalVersion.",
      nonGoals: [],
      acceptance: [{ criterionId: "acceptance-1", description: "The root Goal contract is preserved.", required: true, verification: { verifierId: "verifier", verifierVersion: "1", verifierPolicyVersion: "1", typedParameters: {}, expectedResult: { outcome: "PASS" }, freeFormCommand: false } }],
      assumptions: [],
      unresolvedMaterialDecisions: [],
      engineeringQuestions: [],
      revisionIdentity: { revisionId: "root-revision-1", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" },
      semanticRequirements: [{ semanticId: "root-note", statement: "The same GoalVersion remains authoritative.", semanticClass: "ASSUMPTION", closureBlocking: false }],
    });
    const rootIntent = parseEngineeringIntentV3({
      ...rootIntentV2,
      version: 3,
      successorExecutionV1: disabledGoalContinuationSuccessorAuthorizationV1(),
    });
    const contractPayload = engineeringIntentToGoalContractPayloadV2(rootIntent);
    const contractDigest = createHash("sha256").update(canonicalGoalVersionBytes(contractPayload, 2)).digest("hex");
    const claim = contractPayload.acceptanceClaims[0];
    const authority = {
      schemaVersion: 1,
      organizationId: "org-1",
      workspaceId: "workspace-1",
      sessionId: "session-1",
      membershipId: "membership-1",
      deviceId: "device-1",
      goalId: "goal-1",
      goalVersionId: "goal-version-1",
      repositoryId: "repository-1",
      repositoryBindingId: "binding-1",
      authorityRevision: 1,
      baselineCommit: "a".repeat(40),
      jobId: "predecessor-job-1",
      executionRunId: "predecessor-run-1",
      writerLeaseId: "predecessor-lease-1",
      writerEpoch: 1,
      writerFencingToken: 1,
      terminalProofDigest: "b".repeat(64),
      changedPathsDigest: "c".repeat(64),
      candidateContentDigest: "d".repeat(64),
      contractDigest,
      contractSchemaVersion: 2,
      verificationCriteria: [],
    } as any;
    const graph = {
      goalId: authority.goalId,
      claims: [{ id: "persisted-claim-1", claimKey: claim.claimId, proposition: claim.proposition, scope: claim.scope, required: true, criticality: claim.criticality, applicability: claim.applicability }],
      evidenceItems: [],
      verifications: [],
      edges: [],
      evidenceDependencyApplicability: [],
      claimEvidenceApplicability: [{ claimId: "persisted-claim-1", evidenceIds: [], obligationIds: ["acceptance-1:proof"], applicability: "NOT_PROVEN", reasons: ["REQUIRED_PROOF_EVIDENCE_MISSING"], contentDigest: "e".repeat(64) }],
      goalClaimCoverage: {
        state: "PROJECTED",
        goalVersionId: authority.goalVersionId,
        goalVersionDigest: contractDigest,
        semanticRevision: 1,
        projection: {
          coverageNumerator: 0,
          coverageDenominator: 1,
          coverageRatio: 0,
          coverageState: "PARTIAL",
          unresolvedRequiredClaimIds: ["persisted-claim-1"],
          conflictedRequiredClaimIds: [],
          requiredObligationCount: 1,
          satisfiedObligationCount: 0,
          obligationCoverageRatio: 0,
          unresolvedObligationIds: ["acceptance-1:proof"],
          conflictedCriticalClaimIds: [],
          closureCoverageState: "PARTIAL",
        },
      },
    } as any;

    const candidate = compileGoalContinuationSuccessorCandidateV1({
      authority,
      contractPayload,
      graph,
      rootIntent,
      rootIntentId: rootIntent.intentId,
      rootIntentRevisionId: rootIntent.revisionIdentity.revisionId,
      rootIntentPayloadDigest: engineeringIntentDigest(rootIntent),
      scopeApproval: {
        id: "scope-1",
        goalVersionId: authority.goalVersionId,
        repositoryBindingId: authority.repositoryBindingId,
        scopeDigest: "f".repeat(64),
        allowedRelativePaths: ["src"],
        planPayload: { action: "write source" },
      },
      existingSuccessorJobs: 0,
      predecessorLeaseStatus: "RELEASED",
      now: Date.parse("2026-11-13T00:00:00.000Z"),
    });

    expect(candidate).toMatchObject({ state: "BLOCKED", executionAuthority: "NONE", blockers: ["SUCCESSOR_AUTHORIZATION_NOT_ACTIVE"] });
    expect(candidate).not.toHaveProperty("lineage");

    // The compiler gives no ACC-2 strategy to READONLY lanes. Keep that
    // absence explicit, and do not treat dependent WRITER lanes as runnable.
    const successorExecutionV1 = {
      contractVersion: 1, mode: "SAME_GOAL_BOUNDED", expiresAt: "2026-12-01T00:00:00.000Z",
      maxSuccessorJobs: 4, allowedCapabilities: ["INDEPENDENT_VERIFIER", "LOCAL_REPO_READONLY", "LOCAL_SOURCE_WRITE", "TEST_BUILD"],
    };
    const authorizedRoot = parseEngineeringIntentV3({ ...rootIntentV2, version: 3, successorExecutionV1 });
    const authorizedContract = engineeringIntentToGoalContractPayloadV2(authorizedRoot);
    const authorizedDigest = createHash("sha256").update(canonicalGoalVersionBytes(authorizedContract, 2)).digest("hex");
    const authorizedCandidate = compileGoalContinuationSuccessorCandidateV1({
      authority: { ...authority, contractDigest: authorizedDigest },
      contractPayload: authorizedContract,
      graph: { ...graph, goalClaimCoverage: { ...graph.goalClaimCoverage, goalVersionDigest: authorizedDigest } },
      rootIntent: authorizedRoot,
      rootIntentId: authorizedRoot.intentId,
      rootIntentRevisionId: authorizedRoot.revisionIdentity.revisionId,
      rootIntentPayloadDigest: engineeringIntentDigest(authorizedRoot),
      scopeApproval: { id: "scope-1", goalVersionId: authority.goalVersionId,
        repositoryBindingId: authority.repositoryBindingId, scopeDigest: "f".repeat(64),
        allowedRelativePaths: ["src"], planPayload: { action: "write source", successorExecutionV1 } },
      existingSuccessorJobs: 0, predecessorLeaseStatus: "RELEASED", now: Date.parse("2026-11-13T00:00:00.000Z"),
    });
    expect(authorizedCandidate).toMatchObject({ state: "READY", executionAuthority: "NONE",
      readyLanes: [
        { laneId: "readonly:acceptance-1", mode: "READONLY", strategyId: null },
        { laneId: "writer:goal", mode: "WRITER" },
      ] });
    expect(authorizedCandidate.readyLanes.some(lane => lane.mode === "VERIFIER" || lane.mode === "REPAIR")).toBe(false);
    expect(authorizedCandidate.lineage?.dispatchPlan).toEqual(authorizedCandidate.readyLanes);

    const evidenceRows = [
      { id: "evidence-a", payloadDigest: "1".repeat(64), observedAt: "2026-11-13T00:00:00.000Z" },
      { id: "evidence-b", payloadDigest: "2".repeat(64), observedAt: "2026-11-13T00:00:00.000Z" },
    ];
    const retryInput = {
      authority: { ...authority, contractDigest: authorizedDigest }, contractPayload: authorizedContract,
      graph: { ...graph, evidenceItems: evidenceRows, goalClaimCoverage: { ...graph.goalClaimCoverage, goalVersionDigest: authorizedDigest } },
      rootIntent: authorizedRoot, rootIntentId: authorizedRoot.intentId, rootIntentRevisionId: authorizedRoot.revisionIdentity.revisionId,
      rootIntentPayloadDigest: engineeringIntentDigest(authorizedRoot),
      scopeApproval: { id: "scope-1", goalVersionId: authority.goalVersionId, repositoryBindingId: authority.repositoryBindingId,
        scopeDigest: "f".repeat(64), allowedRelativePaths: ["src"], planPayload: { action: "write source", successorExecutionV1 } },
      existingSuccessorJobs: 0, predecessorLeaseStatus: "RELEASED" as const, now: Date.parse("2026-11-13T00:00:00.000Z"),
    };
    const first = compileGoalContinuationSuccessorCandidateV1(retryInput);
    const retry = compileGoalContinuationSuccessorCandidateV1({ ...retryInput, graph: { ...retryInput.graph, evidenceItems: [...evidenceRows].reverse() } });
    expect(first.state).toBe("READY");
    expect(retry.sourceGraphDigest).toBe(first.sourceGraphDigest);
    expect(retry.lineage?.dispatchDigest).toBe(first.lineage?.dispatchDigest);
  });
});
