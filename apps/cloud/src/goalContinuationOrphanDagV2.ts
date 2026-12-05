import { createHash } from "node:crypto";
import {
  canonicalGoalVersionBytes,
  canonicalJson,
  compileGoalToContinuationDag,
  ENGINEERING_INTENT_KIND,
  engineeringIntentDigest,
  evaluateGoalContinuationOrphanAuthorizationV2,
  goalContinuationOrphanAuthorizationDigestV2,
  goalContinuationSuccessorPlanDigestV1,
  parseGoalContractV2Payload,
  parseEngineeringIntentV3,
  readGoalContinuationOrphanAuthorizationFromGoalContractV2,
  readGoalContinuationOrphanAuthorizationFromScopeV2,
  type GoalContinuationDagCompileInputV1,
  type GoalContinuationSuccessorPlanLaneV1,
  type GoalDagLaneV1,
} from "@planloop/shared-contracts";
import type { GoalClaimGraphReadback } from "./claimEvidenceService.js";
import { canonicalizeApprovedRelativePaths } from "./executionScopeApprovalService.js";
import { verifiedClaimBindings, verifiedObligationEvidence } from "./goalContinuationDagReevaluationV1.js";

export interface GoalContinuationOrphanDagCandidateV2 {
  state: "READY" | "NO_READY_WORK" | "BLOCKED" | "NOT_PROVEN";
  executionAuthority: "NONE";
  sourceGraphDigest: string | null;
  authorizationDigest: string | null;
  dispatchPlanDigest: string | null;
  dispatchPlan: readonly GoalContinuationSuccessorPlanLaneV1[];
  blockers: readonly string[];
}

export function compileGoalContinuationOrphanDagCandidateV2(input: {
  organizationId: string; workspaceId: string; sessionId: string; membershipId: string; deviceId: string;
  goalId: string; goalVersionId: string; goalVersionDigest: string; repositoryId: string; repositoryBindingId: string;
  authorityRevision: number; baselineHead: string; rootIntent: unknown; rootIntentId: string; rootIntentRevisionId: string;
  rootIntentPayloadDigest: string; contractPayload: unknown; graph: GoalClaimGraphReadback;
  scopeApproval: { id: string; goalVersionId: string; repositoryBindingId: string; scopeDigest: string; allowedRelativePaths: readonly string[]; planPayload: unknown };
  existingSuccessorJobs: number; now?: number;
}): GoalContinuationOrphanDagCandidateV2 {
  const now = input.now ?? Date.now();
  const blocked = (state: GoalContinuationOrphanDagCandidateV2["state"], reason: string): GoalContinuationOrphanDagCandidateV2 => ({
    state, executionAuthority: "NONE", sourceGraphDigest: null, authorizationDigest: null, dispatchPlanDigest: null, dispatchPlan: [], blockers: [reason],
  });
  try {
    if (!Number.isFinite(now) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu.test(input.baselineHead)
      || !Number.isSafeInteger(input.authorityRevision) || input.authorityRevision < 1
      || input.graph.goalId !== input.goalId || input.graph.goalClaimCoverage.state !== "PROJECTED"
      || input.graph.goalClaimCoverage.goalVersionId !== input.goalVersionId
      || input.graph.goalClaimCoverage.goalVersionDigest.toLowerCase() !== input.goalVersionDigest.toLowerCase()
      || !Number.isSafeInteger(input.graph.goalClaimCoverage.semanticRevision) || !input.graph.goalClaimCoverage.projection
      || !Array.isArray(input.graph.claims) || !Array.isArray(input.graph.evidenceItems)
      || !Array.isArray(input.graph.verifications) || !Array.isArray(input.graph.claimEvidenceApplicability)) return blocked("NOT_PROVEN", "GOAL_CLAIM_GRAPH_INCOMPLETE");
    const rootIntent = parseEngineeringIntentV3(input.rootIntent);
    if (rootIntent.successorV1 || rootIntent.orphanSuccessorV2 || rootIntent.state !== "INTENT_READY"
      || rootIntent.intentId !== input.rootIntentId || rootIntent.revisionIdentity.revisionId !== input.rootIntentRevisionId
      || engineeringIntentDigest(rootIntent) !== input.rootIntentPayloadDigest) return blocked("NOT_PROVEN", "ROOT_INTENT_IDENTITY_MISMATCH");
    const contract = parseGoalContractV2Payload(input.contractPayload);
    const contractDigest = createHash("sha256").update(canonicalGoalVersionBytes(contract, 2)).digest("hex");
    if (contractDigest !== input.goalVersionDigest.toLowerCase()
      || contract.verificationPolicy.source !== ENGINEERING_INTENT_KIND
      || contract.verificationPolicy.intentId !== rootIntent.intentId
      || contract.verificationPolicy.intentRevisionId !== rootIntent.revisionIdentity.revisionId) return blocked("NOT_PROVEN", "GOAL_VERSION_CONTRACT_DIGEST_MISMATCH");
    const goalAuthorization = readGoalContinuationOrphanAuthorizationFromGoalContractV2(contract, 2);
    const scopeAuthorization = readGoalContinuationOrphanAuthorizationFromScopeV2(input.scopeApproval.planPayload);
    if (goalAuthorization.mode !== "SAME_GOAL_ORPHAN_DISPOSITION" || scopeAuthorization.mode !== "SAME_GOAL_ORPHAN_DISPOSITION"
      || goalContinuationOrphanAuthorizationDigestV2(goalAuthorization) !== goalContinuationOrphanAuthorizationDigestV2(scopeAuthorization)) {
      return blocked("BLOCKED", "ORPHAN_CONTINUATION_AUTHORIZATION_NOT_ACTIVE");
    }
    if (input.scopeApproval.goalVersionId !== input.goalVersionId || input.scopeApproval.repositoryBindingId !== input.repositoryBindingId
      || !/^[a-f0-9]{64}$/iu.test(input.scopeApproval.scopeDigest) || !Array.isArray(input.scopeApproval.allowedRelativePaths)
      || input.scopeApproval.allowedRelativePaths.length === 0) return blocked("NOT_PROVEN", "ORPHAN_SUCCESSOR_SCOPE_BINDING_MISMATCH");
    const scopePaths = canonicalizeApprovedRelativePaths(input.scopeApproval.allowedRelativePaths);
    if (JSON.stringify(scopePaths) !== JSON.stringify(input.scopeApproval.allowedRelativePaths)) return blocked("NOT_PROVEN", "ORPHAN_SUCCESSOR_SCOPE_PATHS_NOT_CANONICAL");
    const claimBindings = verifiedClaimBindings(contract, input.graph);
    // Orphaned output has no accepted terminal candidate. Reuse only exact
    // graph evidence that remains independently applicable; do not synthesize
    // candidate-integrity evidence from the unresolved predecessor.
    const obligationEvidence = verifiedObligationEvidence(contract, input.graph, claimBindings, []);
    const boundary: GoalContinuationDagCompileInputV1["boundary"] = {
      contractVersion: 1,
      goal: { goalId: input.goalId, goalVersionId: input.goalVersionId, goalVersionDigest: input.goalVersionDigest.toLowerCase(), contractSchemaVersion: 2 },
      intent: { intentId: rootIntent.intentId, revisionId: rootIntent.revisionIdentity.revisionId, revisionNumber: rootIntent.revisionIdentity.revisionNumber, state: "INTENT_READY" },
      request: { action: rootIntent.engineeringDelta, source: "USER", authorityKind: "USER_DELEGATION",
        authorityRef: `orphan-successor-scope:${input.scopeApproval.id}:${goalContinuationOrphanAuthorizationDigestV2(goalAuthorization)}`,
        admissionDecision: "ADMITTED_TO_EXECUTION_LANE", materialGate: "NONE" },
      executionClass: "WRITER", reviewDepth: "STANDARD", deliverable: contract.objective,
      sourceOfTruthPolicy: "LIVE_REPOSITORY_WITH_BOUND_GOAL", scope: scopePaths, mutationAllowed: true,
      materialActionAllowed: false, stopConditions: contract.stopConditions, executionAuthorized: false,
    };
    const compilerInput: GoalContinuationDagCompileInputV1 = {
      boundary,
      goalVersion: { goalId: input.goalId, goalVersionId: input.goalVersionId, contractDigest: input.goalVersionDigest.toLowerCase(), contractSchemaVersion: 2 },
      repositoryIdentity: { repositoryId: input.repositoryId, repositoryBindingId: input.repositoryBindingId, expectedHead: input.baselineHead },
      contractPayload: contract,
      coverageIdentity: { goalVersionId: input.goalVersionId, goalVersionDigest: input.goalVersionDigest.toLowerCase(), semanticRevision: input.graph.goalClaimCoverage.semanticRevision! },
      coverage: {
        ...input.graph.goalClaimCoverage.projection,
        unresolvedRequiredClaimIds: [...input.graph.goalClaimCoverage.projection.unresolvedRequiredClaimIds].sort(),
        conflictedRequiredClaimIds: [...input.graph.goalClaimCoverage.projection.conflictedRequiredClaimIds].sort(),
        unresolvedObligationIds: [...input.graph.goalClaimCoverage.projection.unresolvedObligationIds].sort(),
        conflictedCriticalClaimIds: [...input.graph.goalClaimCoverage.projection.conflictedCriticalClaimIds].sort(),
      },
      claimBindings, obligationEvidence, repairableClaimIds: [],
      authority: { valid: true, authorityRevision: input.authorityRevision,
        sourceWriterId: `orphan-successor-scope:${input.scopeApproval.id}`,
        allowedScope: scopePaths, allowedCapabilities: [...goalAuthorization.allowedCapabilities] as GoalContinuationDagCompileInputV1["authority"]["allowedCapabilities"],
        materialOperation: null },
    };
    const compiled = compileGoalToContinuationDag(compilerInput);
    if (compiled.state !== "COMPILED") return blocked("NOT_PROVEN", compiled.blockers[0] ?? "ORPHAN_SUCCESSOR_DAG_NOT_COMPILED");
    const lanesById = new Map(compiled.lanes.map(lane => [lane.laneId, lane]));
    const writerLane = lanesById.get("writer:goal");
    if (!writerLane || writerLane.mode !== "WRITER" || writerLane.status !== "READY") {
      const nonWriterReady = compiled.lanes.some(lane => lane.status === "READY");
      return blocked("BLOCKED", nonWriterReady ? "ORPHAN_SUCCESSOR_NON_WRITER_LIFECYCLE_NOT_CONNECTED" : "ORPHAN_SUCCESSOR_NO_READY_WRITER_LANE");
    }
    const selected = new Map<string, GoalDagLaneV1>();
    const includeWriterClosure = (lane: GoalDagLaneV1, visiting = new Set<string>()): boolean => {
      if (lane.status === "PASS") return true;
      if (lane.status !== "READY" || lane.materialGate || (lane.mode !== "READONLY" && lane.mode !== "WRITER") || visiting.has(lane.laneId)) return false;
      if (selected.has(lane.laneId)) return true;
      const next = new Set(visiting).add(lane.laneId);
      for (const dependencyId of lane.dependencies) {
        const dependency = lanesById.get(dependencyId);
        if (!dependency || !includeWriterClosure(dependency, next)) return false;
      }
      selected.set(lane.laneId, lane);
      return true;
    };
    if (!includeWriterClosure(writerLane) || !selected.has("writer:goal")) return blocked("BLOCKED", "ORPHAN_SUCCESSOR_WRITER_DEPENDENCY_NOT_EXECUTABLE");
    const lanes: GoalContinuationSuccessorPlanLaneV1[] = [...selected.values()].sort((a, b) => a.laneId.localeCompare(b.laneId)).map(lane => ({
      laneId: lane.laneId, mode: lane.mode as "READONLY" | "WRITER", strategyId: lane.semanticStrategyIdV1 ?? null,
      dependencies: [...lane.dependencies], scope: [...lane.scope], requiredCapabilities: [...(lane.requiredCapabilities ?? [])], materialGate: false,
    }));
    const requiredCapabilities = [...new Set(lanes.flatMap(lane => lane.requiredCapabilities))];
    const requestedPaths = [...new Set(lanes.flatMap(lane => lane.scope))];
    const decision = evaluateGoalContinuationOrphanAuthorizationV2({ authorization: goalAuthorization, now: new Date(now),
      existingSuccessorJobs: input.existingSuccessorJobs, approvedRelativePaths: scopePaths, requestedRelativePaths: requestedPaths,
      requiredCapabilities, materialGate: false, orphanDispositionApplied: true });
    if (decision.state !== "AUTHORIZED") return blocked("BLOCKED", decision.reason);
    const dispatchPlanDigest = goalContinuationSuccessorPlanDigestV1(lanes);
    const sourceGraphDigest = createHash("sha256").update(canonicalJson({ goalVersionId: input.goalVersionId,
      goalVersionDigest: input.goalVersionDigest.toLowerCase(), repositoryBindingId: input.repositoryBindingId,
      authorityRevision: input.authorityRevision, semanticRevision: input.graph.goalClaimCoverage.semanticRevision,
      coverage: compilerInput.coverage, claims: [...input.graph.claims].sort((a,b) => a.id.localeCompare(b.id)),
      evidenceItems: input.graph.evidenceItems.map(item => ({ id: item.id, payloadDigest: item.payloadDigest, observedAt: item.observedAt })).sort((a,b) => a.id.localeCompare(b.id)),
      verifications: [...input.graph.verifications].sort((a,b) => a.id.localeCompare(b.id)),
      applicability: [...input.graph.claimEvidenceApplicability].sort((a,b) => a.claimId.localeCompare(b.claimId)),
      dispatchPlanDigest, scopeDigest: input.scopeApproval.scopeDigest,
    }), "utf8").digest("hex");
    return { state: "READY", executionAuthority: "NONE", sourceGraphDigest,
      authorizationDigest: goalContinuationOrphanAuthorizationDigestV2(goalAuthorization), dispatchPlanDigest, dispatchPlan: lanes, blockers: [] };
  } catch (error) {
    return blocked("NOT_PROVEN", error instanceof Error ? error.message : "ORPHAN_SUCCESSOR_DAG_NOT_PROVEN");
  }
}
