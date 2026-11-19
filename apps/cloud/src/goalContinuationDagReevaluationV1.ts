import { createHash } from "node:crypto";
import {
  canonicalGoalVersionBytes,
  canonicalJson,
  compileGoalToContinuationDag,
  createGoalContinuationSuccessorLineageV1,
  ENGINEERING_INTENT_KIND,
  engineeringIntentDigest,
  evaluateGoalContinuationSuccessorAuthorizationV1,
  goalContinuationSuccessorAuthorizationDigestV1,
  goalContinuationSuccessorPlanDigestV1,
  parseCandidateVerifierGoalDagReevaluationReadbackV1,
  parseGoalContractV2Payload,
  parseEngineeringIntentV3,
  readGoalContinuationSuccessorAuthorizationFromGoalContractV1,
  readGoalContinuationSuccessorAuthorizationV1,
  type CandidateVerifierGoalDagReevaluationReadbackV1,
  type EngineeringIntentV3,
  type GoalContinuationDagCompileInputV1,
  type GoalContinuationDagObservationInputV1,
  type GoalDagLaneV1,
  type GoalContinuationSuccessorLineageV1,
  type GoalContinuationSuccessorPlanLaneV1,
  type GoalContractPayloadV2,
} from "@planloop/shared-contracts";
import type { GoalClaimGraphReadback } from "./claimEvidenceService.js";
import { projectReusableCandidateIntegrityEvidenceV1, type CandidateVerifierEvidenceReuseAuthorityV1 } from "./candidateVerifierEvidenceReuseProjectionV1.js";
import { canonicalizeApprovedRelativePaths } from "./executionScopeApprovalService.js";

function scope(authority: CandidateVerifierEvidenceReuseAuthorityV1): CandidateVerifierGoalDagReevaluationReadbackV1["scope"] {
  return {
    organizationId: authority.organizationId,
    workspaceId: authority.workspaceId,
    sessionId: authority.sessionId,
    membershipId: authority.membershipId,
    deviceId: authority.deviceId,
    goalId: authority.goalId,
    goalVersionId: authority.goalVersionId,
    repositoryId: authority.repositoryId,
    repositoryBindingId: authority.repositoryBindingId,
    authorityRevision: authority.authorityRevision,
    jobId: authority.jobId,
    executionRunId: authority.executionRunId,
    writerLeaseId: authority.writerLeaseId,
    writerEpoch: authority.writerEpoch,
    writerFencingToken: authority.writerFencingToken,
    terminalProofDigest: authority.terminalProofDigest,
    candidateContentDigest: authority.candidateContentDigest,
  };
}

function unproven(
  authority: CandidateVerifierEvidenceReuseAuthorityV1,
  now: number,
  blockers: string | readonly string[],
): CandidateVerifierGoalDagReevaluationReadbackV1 {
  const reasons = typeof blockers === "string" ? [blockers] : [...new Set(blockers)];
  return parseCandidateVerifierGoalDagReevaluationReadbackV1({
    schemaVersion: 1,
    state: "NOT_PROVEN",
    executionAuthority: "NONE",
    scope: scope(authority),
    goalVersionDigest: authority.contractDigest.toLowerCase(),
    semanticRevision: null,
    readbackAt: Number.isFinite(now) ? new Date(now).toISOString() : new Date(0).toISOString(),
    sourceGraphDigest: null,
    evidenceFreshUntil: null,
    sourceSnapshotDigest: null,
    disposition: "NOT_PROVEN",
    lanes: [],
    laneBlockers: {},
    blockers: reasons.length > 0 ? reasons : ["GOAL_DAG_REEVALUATION_NOT_PROVEN"],
    evidenceReuseEliminations: [],
  });
}

export function unprovenPostWriteGoalDagReevaluationV1(
  authority: CandidateVerifierEvidenceReuseAuthorityV1,
  now = Date.now(),
  blocker = "GOAL_DAG_REEVALUATION_NOT_PROVEN",
): CandidateVerifierGoalDagReevaluationReadbackV1 {
  return unproven(authority, now, blocker);
}

export interface GoalContinuationSuccessorCandidateReadbackV1 {
  schemaVersion: 1;
  state: "READY" | "NO_READY_WORK" | "BLOCKED" | "NOT_PROVEN";
  executionAuthority: "NONE";
  scope: CandidateVerifierGoalDagReevaluationReadbackV1["scope"];
  readbackAt: string;
  sourceGraphDigest: string | null;
  authorizationDigest: string | null;
  dispatchPlanDigest: string | null;
  readyLanes: readonly GoalContinuationSuccessorPlanLaneV1[];
  blockers: readonly string[];
  lineage?: GoalContinuationSuccessorLineageV1;
}

/**
 * Produces a Cloud-only READY candidate for a later atomic Successor Intent /
 * Job transaction. This projection has executionAuthority=NONE and cannot be
 * used as a Lease, Admission, or claim by itself.
 */
export function compileGoalContinuationSuccessorCandidateV1(input: {
  authority: CandidateVerifierEvidenceReuseAuthorityV1;
  contractPayload: unknown;
  graph: GoalClaimGraphReadback;
  rootIntent: unknown;
  rootIntentId: string;
  rootIntentRevisionId: string;
  rootIntentPayloadDigest: string;
  scopeApproval: {
    id: string;
    goalVersionId: string;
    repositoryBindingId: string;
    scopeDigest: string;
    allowedRelativePaths: readonly string[];
    planPayload: unknown;
  };
  existingSuccessorJobs: number;
  predecessorLeaseStatus: "ACTIVE" | "RELEASED" | "FENCED" | "UNKNOWN";
  now?: number;
}): GoalContinuationSuccessorCandidateReadbackV1 {
  const now = input.now ?? Date.now();
  const scopeValue = scope(input.authority);
  const base = {
    schemaVersion: 1 as const,
    executionAuthority: "NONE" as const,
    scope: scopeValue,
    readbackAt: Number.isFinite(now) ? new Date(now).toISOString() : new Date(0).toISOString(),
  };
  const blocked = (state: "BLOCKED" | "NOT_PROVEN", blocker: string): GoalContinuationSuccessorCandidateReadbackV1 => ({
    ...base,
    state,
    sourceGraphDigest: null,
    authorizationDigest: null,
    dispatchPlanDigest: null,
    readyLanes: [],
    blockers: [blocker],
  });

  try {
    if (!Number.isFinite(now) || input.authority.contractSchemaVersion !== 2
      || input.graph.goalId !== input.authority.goalId
      || input.graph.goalClaimCoverage.state !== "PROJECTED"
      || input.graph.goalClaimCoverage.goalVersionId !== input.authority.goalVersionId
      || input.graph.goalClaimCoverage.goalVersionDigest.toLowerCase() !== input.authority.contractDigest.toLowerCase()
      || !Number.isSafeInteger(input.graph.goalClaimCoverage.semanticRevision)
      || !input.graph.goalClaimCoverage.projection
      || !Array.isArray(input.graph.claims) || !Array.isArray(input.graph.evidenceItems)
      || !Array.isArray(input.graph.verifications) || !Array.isArray(input.graph.claimEvidenceApplicability)) {
      return blocked("NOT_PROVEN", "GOAL_CLAIM_GRAPH_INCOMPLETE");
    }

    const rootIntent = parseEngineeringIntentV3(input.rootIntent);
    if (rootIntent.successorV1 || rootIntent.state !== "INTENT_READY"
      || rootIntent.intentId !== input.rootIntentId
      || rootIntent.revisionIdentity.revisionId !== input.rootIntentRevisionId
      || engineeringIntentDigest(rootIntent) !== input.rootIntentPayloadDigest) {
      return blocked("NOT_PROVEN", "ROOT_INTENT_IDENTITY_MISMATCH");
    }
    const contract = parseGoalContractV2Payload(input.contractPayload);
    const contractDigest = createHash("sha256").update(canonicalGoalVersionBytes(contract, 2)).digest("hex");
    if (contractDigest !== input.authority.contractDigest.toLowerCase()
      || contract.verificationPolicy.source !== ENGINEERING_INTENT_KIND
      || contract.verificationPolicy.intentId !== rootIntent.intentId
      || contract.verificationPolicy.intentRevisionId !== rootIntent.revisionIdentity.revisionId) {
      return blocked("NOT_PROVEN", "GOAL_VERSION_CONTRACT_DIGEST_MISMATCH");
    }
    if (input.scopeApproval.goalVersionId !== input.authority.goalVersionId
      || input.scopeApproval.repositoryBindingId !== input.authority.repositoryBindingId
      || !/^[a-f0-9]{64}$/iu.test(input.scopeApproval.scopeDigest)
      || !Array.isArray(input.scopeApproval.allowedRelativePaths)
      || input.scopeApproval.allowedRelativePaths.length === 0) {
      return blocked("NOT_PROVEN", "SUCCESSOR_SCOPE_BINDING_MISMATCH");
    }

    const goalAuthorization = readGoalContinuationSuccessorAuthorizationFromGoalContractV1(contract, 2);
    const scopeAuthorization = readGoalContinuationSuccessorAuthorizationV1(input.scopeApproval.planPayload);
    if (goalAuthorization.mode !== "SAME_GOAL_BOUNDED" || scopeAuthorization.mode !== "SAME_GOAL_BOUNDED"
      || goalContinuationSuccessorAuthorizationDigestV1(goalAuthorization) !== goalContinuationSuccessorAuthorizationDigestV1(scopeAuthorization)
      || goalContinuationSuccessorAuthorizationDigestV1(rootIntent.successorExecutionV1) !== goalContinuationSuccessorAuthorizationDigestV1(goalAuthorization)) {
      return blocked("BLOCKED", "SUCCESSOR_AUTHORIZATION_NOT_ACTIVE");
    }

    const requiredClaims = contract.acceptanceClaims.filter(claim => claim.applicability === "APPLICABLE"
      && (claim.required || claim.criticality === "CRITICAL" || claim.criticality === "REQUIRED"));
    const claimsWithObligations = new Set(contract.proofObligations.map(obligation => obligation.claimId));
    if (requiredClaims.some(claim => !claimsWithObligations.has(claim.claimId))) return blocked("NOT_PROVEN", "REQUIRED_CLAIM_PROOF_OBLIGATION_MISSING");
    const claimBindings = verifiedClaimBindings(contract, input.graph);
    const candidateEvidence = projectReusableCandidateIntegrityEvidenceV1(input.authority, input.graph, now);
    const obligationEvidence = verifiedObligationEvidence(input.authority, contract, input.graph, claimBindings, candidateEvidence);
    const scopePaths = canonicalizeApprovedRelativePaths(input.scopeApproval.allowedRelativePaths);
    if (JSON.stringify(scopePaths) !== JSON.stringify(input.scopeApproval.allowedRelativePaths)) return blocked("NOT_PROVEN", "SUCCESSOR_SCOPE_PATHS_NOT_CANONICAL");
    const typedBoundary: GoalContinuationDagCompileInputV1["boundary"] = {
      contractVersion: 1,
      goal: { goalId: input.authority.goalId, goalVersionId: input.authority.goalVersionId, goalVersionDigest: input.authority.contractDigest.toLowerCase(), contractSchemaVersion: 2 },
      intent: { intentId: rootIntent.intentId, revisionId: rootIntent.revisionIdentity.revisionId, revisionNumber: rootIntent.revisionIdentity.revisionNumber, state: "INTENT_READY" },
      request: {
        action: rootIntent.engineeringDelta,
        source: "USER",
        authorityKind: "USER_DELEGATION",
        authorityRef: `successor-scope:${input.scopeApproval.id}:${goalContinuationSuccessorAuthorizationDigestV1(goalAuthorization)}`,
        admissionDecision: "ADMITTED_TO_EXECUTION_LANE",
        materialGate: "NONE",
      },
      executionClass: "WRITER",
      reviewDepth: "STANDARD",
      deliverable: contract.objective,
      sourceOfTruthPolicy: "LIVE_REPOSITORY_WITH_BOUND_GOAL",
      scope: scopePaths,
      mutationAllowed: true,
      materialActionAllowed: false,
      stopConditions: contract.stopConditions,
      executionAuthorized: false,
    };
    const inputForCompiler: GoalContinuationDagCompileInputV1 = {
      boundary: typedBoundary,
      goalVersion: { goalId: input.authority.goalId, goalVersionId: input.authority.goalVersionId, contractDigest: input.authority.contractDigest.toLowerCase(), contractSchemaVersion: 2 },
      repositoryIdentity: { repositoryId: input.authority.repositoryId, repositoryBindingId: input.authority.repositoryBindingId, expectedHead: input.authority.baselineCommit },
      contractPayload: contract,
      coverageIdentity: { goalVersionId: input.authority.goalVersionId, goalVersionDigest: input.authority.contractDigest.toLowerCase(), semanticRevision: input.graph.goalClaimCoverage.semanticRevision! },
      coverage: {
        ...input.graph.goalClaimCoverage.projection,
        unresolvedRequiredClaimIds: [...input.graph.goalClaimCoverage.projection.unresolvedRequiredClaimIds].sort(),
        conflictedRequiredClaimIds: [...input.graph.goalClaimCoverage.projection.conflictedRequiredClaimIds].sort(),
        unresolvedObligationIds: [...input.graph.goalClaimCoverage.projection.unresolvedObligationIds].sort(),
        conflictedCriticalClaimIds: [...input.graph.goalClaimCoverage.projection.conflictedCriticalClaimIds].sort(),
      },
      claimBindings,
      obligationEvidence,
      repairableClaimIds: [],
      authority: {
        valid: true,
        authorityRevision: input.authority.authorityRevision,
        sourceWriterId: `successor-scope:${input.scopeApproval.id}`,
        allowedScope: scopePaths,
        allowedCapabilities: [...goalAuthorization.allowedCapabilities] as GoalContinuationDagCompileInputV1["authority"]["allowedCapabilities"],
        materialOperation: null,
      },
    };
    const compiled = compileGoalToContinuationDag(inputForCompiler);
    if (compiled.state !== "COMPILED") return blocked("NOT_PROVEN", compiled.blockers[0] ?? "GOAL_DAG_NOT_COMPILED");
    const lanesById = new Map(compiled.lanes.map(lane => [lane.laneId, lane]));
    const writerLane = lanesById.get("writer:goal");
    if (!writerLane || writerLane.mode !== "WRITER" || writerLane.status !== "READY") {
      const reasons = [...new Set([...compiled.blockers, ...Object.values(compiled.laneBlockers).flat()])].sort();
      const nonWriterReady = compiled.lanes.some(lane => lane.status === "READY");
      const blockers = nonWriterReady
        ? [...new Set([...reasons, "SUCCESSOR_NON_WRITER_JOB_LIFECYCLE_NOT_CONNECTED"])].sort()
        : reasons;
      return { ...base, state: blockers.length ? "BLOCKED" : "NO_READY_WORK", sourceGraphDigest: null, authorizationDigest: goalContinuationSuccessorAuthorizationDigestV1(goalAuthorization), dispatchPlanDigest: null, readyLanes: [], blockers };
    }
    const selectedLanes = new Map<string, GoalDagLaneV1>();
    const includeWriterClosure = (lane: GoalDagLaneV1, visiting = new Set<string>()): boolean => {
      if (lane.status === "PASS") return true;
      if (lane.status !== "READY" || lane.materialGate || (lane.mode !== "READONLY" && lane.mode !== "WRITER") || visiting.has(lane.laneId)) return false;
      if (selectedLanes.has(lane.laneId)) return true;
      const nextVisiting = new Set(visiting).add(lane.laneId);
      for (const dependencyId of lane.dependencies) {
        const dependency = lanesById.get(dependencyId);
        if (!dependency || !includeWriterClosure(dependency, nextVisiting)) return false;
      }
      selectedLanes.set(lane.laneId, lane);
      return true;
    };
    if (!includeWriterClosure(writerLane) || !selectedLanes.has("writer:goal")) {
      return blocked("BLOCKED", "SUCCESSOR_WRITER_DEPENDENCY_NOT_EXECUTABLE");
    }
    const planSourceLanes = [...selectedLanes.values()].sort((left, right) => left.laneId < right.laneId ? -1 : left.laneId > right.laneId ? 1 : 0);
    if (planSourceLanes.some(lane => lane.materialGate)) return blocked("BLOCKED", "MATERIAL_GATE_REQUIRED");
    const planLanes: GoalContinuationSuccessorPlanLaneV1[] = planSourceLanes.map((lane: GoalDagLaneV1) => {
      if (lane.mode === "VERIFIER" && !lane.semanticStrategyIdV1) throw new Error("SUCCESSOR_PLAN_STRATEGY_ID_NOT_PROVEN");
      return {
        laneId: lane.laneId,
        mode: lane.mode,
        strategyId: lane.semanticStrategyIdV1 ?? null,
        dependencies: [...lane.dependencies],
        scope: [...lane.scope],
        requiredCapabilities: [...(lane.requiredCapabilities ?? [])],
        materialGate: false,
      };
    });
    const dispatchPlanDigest = goalContinuationSuccessorPlanDigestV1(planLanes);
    const requiredCapabilities = [...new Set(planSourceLanes.flatMap(lane => lane.requiredCapabilities ?? []))];
    const authorizationDecision = evaluateGoalContinuationSuccessorAuthorizationV1({
      authorization: goalAuthorization,
      now: new Date(now),
      existingSuccessorJobs: input.existingSuccessorJobs,
      approvedRelativePaths: scopePaths,
      requestedRelativePaths: [...new Set(planSourceLanes.flatMap(lane => lane.scope))],
      requiredCapabilities,
      materialGate: false,
      predecessorLeaseStatus: input.predecessorLeaseStatus,
    });
    if (authorizationDecision.state !== "AUTHORIZED") return blocked("BLOCKED", authorizationDecision.reason);
    const sourceGraphDigest = createHash("sha256").update(canonicalJson({
      goalVersionId: input.authority.goalVersionId,
      goalVersionDigest: input.authority.contractDigest.toLowerCase(),
      repositoryBindingId: input.authority.repositoryBindingId,
      authorityRevision: input.authority.authorityRevision,
      semanticRevision: input.graph.goalClaimCoverage.semanticRevision,
      coverage: inputForCompiler.coverage,
      // Database order is not evidence: equal timestamps may be returned in
      // either order. Hash the same identities in a stable order on retries.
      claims: [...input.graph.claims].sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
      evidenceItems: input.graph.evidenceItems.map(item => ({ id: item.id, payloadDigest: item.payloadDigest, observedAt: item.observedAt }))
        .sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
      verifications: [...input.graph.verifications].sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
      applicability: [...input.graph.claimEvidenceApplicability].sort((left, right) => left.claimId < right.claimId ? -1 : left.claimId > right.claimId ? 1 : 0),
      dispatchPlanDigest,
      scopeDigest: input.scopeApproval.scopeDigest,
    }), "utf8").digest("hex");
    const lineage = createGoalContinuationSuccessorLineageV1({
      rootIntentId: rootIntent.intentId,
      rootIntentRevisionId: rootIntent.revisionIdentity.revisionId,
      rootIntentPayloadDigest: engineeringIntentDigest(rootIntent),
      predecessorJobId: input.authority.jobId,
      predecessorRunId: input.authority.executionRunId,
      predecessorTerminalProofDigest: input.authority.terminalProofDigest,
      goalId: input.authority.goalId,
      goalVersionId: input.authority.goalVersionId,
      goalVersionDigest: input.authority.contractDigest.toLowerCase(),
      repositoryId: input.authority.repositoryId,
      repositoryBindingId: input.authority.repositoryBindingId,
      authorityRevision: input.authority.authorityRevision,
      executionScopeApprovalId: input.scopeApproval.id,
      scopeDigest: input.scopeApproval.scopeDigest,
      authorizationDigest: goalContinuationSuccessorAuthorizationDigestV1(goalAuthorization),
      sourceGraphDigest,
      dispatchPlan: planLanes,
    });
    return {
      ...base,
      state: "READY",
      sourceGraphDigest,
      authorizationDigest: lineage.authorizationDigest,
      dispatchPlanDigest,
      readyLanes: lineage.dispatchPlan,
      blockers: [],
      lineage,
    };
  } catch (error) {
    return blocked("NOT_PROVEN", error instanceof Error ? error.message : "SUCCESSOR_PLAN_NOT_PROVEN");
  }
}

function verifiedClaimBindings(
  contract: GoalContractPayloadV2,
  graph: GoalClaimGraphReadback,
): GoalContinuationDagObservationInputV1["claimBindings"] {
  return contract.acceptanceClaims.filter(claim => claim.applicability === "APPLICABLE").map(claim => {
    const matches = graph.claims.filter(item => item.claimKey === claim.claimId);
    if (matches.length !== 1) throw new Error("GOAL_DAG_CLAIM_BINDING_AMBIGUOUS");
    const persisted = matches[0];
    if (persisted.proposition !== claim.proposition
      || canonicalJson(persisted.scope) !== canonicalJson(claim.scope)
      || persisted.required !== claim.required
      || persisted.criticality !== claim.criticality
      || persisted.applicability !== claim.applicability) throw new Error("GOAL_DAG_CLAIM_BINDING_MISMATCH");
    return { contractClaimId: claim.claimId, persistedClaimId: persisted.id };
  });
}

function verifiedObligationEvidence(
  authority: CandidateVerifierEvidenceReuseAuthorityV1,
  contract: GoalContractPayloadV2,
  graph: GoalClaimGraphReadback,
  claimBindings: GoalContinuationDagObservationInputV1["claimBindings"],
  candidateEvidence: ReturnType<typeof projectReusableCandidateIntegrityEvidenceV1>,
): GoalContinuationDagObservationInputV1["obligationEvidence"] {
  const result: GoalContinuationDagObservationInputV1["obligationEvidence"][number][] = [];
  for (const obligation of contract.proofObligations) {
    const claimBinding = claimBindings.find(binding => binding.contractClaimId === obligation.claimId);
    if (!claimBinding) continue;
    const applicability = graph.claimEvidenceApplicability.find(item => item.claimId === claimBinding.persistedClaimId);
    if (!applicability || applicability.applicability !== "REUSABLE"
      || !applicability.obligationIds.includes(obligation.obligationId) || applicability.evidenceIds.length !== 1) continue;
    const verifications = graph.verifications.filter(item => item.claimId === claimBinding.persistedClaimId)
      .sort((left, right) => Date.parse(right.evaluatedAt) - Date.parse(left.evaluatedAt));
    const latest = verifications[0];
    if (!latest || verifications.filter(item => item.evaluatedAt === latest.evaluatedAt).length !== 1
      || latest.epistemicState !== "SUPPORTED" || latest.fresh !== true || latest.complete !== true
      || !latest.obligationIds.includes(obligation.obligationId)
      || latest.evidenceItemIds.length !== 1 || latest.evidenceItemIds[0] !== applicability.evidenceIds[0]) continue;
    const evidence = graph.evidenceItems.find(item => item.id === latest.evidenceItemIds[0]);
    if (!evidence || !/^[a-f0-9]{64}$/iu.test(evidence.payloadDigest)
      || !/^[a-f0-9]{64}$/iu.test(applicability.contentDigest)
      || candidateEvidence.filter(item => item.evidenceId === evidence.id
        && item.obligationId === obligation.obligationId && item.claimId === obligation.claimId).length !== 1) continue;
    result.push({
      obligationId: obligation.obligationId,
      contractClaimId: obligation.claimId,
      persistedClaimId: claimBinding.persistedClaimId,
      evidenceItemId: evidence.id,
      evidenceDigest: evidence.payloadDigest.toLowerCase(),
      verificationId: latest.id,
      verificationClaimId: latest.claimId,
      verificationEvidenceItemIds: [...latest.evidenceItemIds],
      verificationObligationIds: [...latest.obligationIds],
      verificationDigest: createHash("sha256").update(canonicalJson(latest), "utf8").digest("hex"),
      latestForClaim: true,
      applicability: {
        applicability: applicability.applicability,
        reasons: [...applicability.reasons],
        contentDigest: applicability.contentDigest.toLowerCase(),
      },
    });
  }
  return result;
}

/** Compile a fresh, exact terminal Goal graph in observation-only mode.
 * The returned lanes cannot be passed as an execution admission: the shared
 * compiler marks every pending executable lane blocked and the readback has
 * executionAuthority=NONE. */
export function projectPostWriteGoalDagReevaluationV1(
  authority: CandidateVerifierEvidenceReuseAuthorityV1,
  contractPayload: unknown,
  graph: GoalClaimGraphReadback,
  now = Date.now(),
): CandidateVerifierGoalDagReevaluationReadbackV1 {
  const unprovenReadback = (blocker: string | readonly string[]) => unproven(authority, now, blocker);
  try {
    if (!Number.isFinite(now) || authority.contractSchemaVersion !== 2
      || graph.goalId !== authority.goalId
      || graph.goalClaimCoverage.state !== "PROJECTED"
      || graph.goalClaimCoverage.goalVersionId !== authority.goalVersionId
      || graph.goalClaimCoverage.goalVersionDigest.toLowerCase() !== authority.contractDigest.toLowerCase()
      || !Number.isSafeInteger(graph.goalClaimCoverage.semanticRevision)
      || !graph.goalClaimCoverage.projection
      || !Array.isArray(graph.claims) || !Array.isArray(graph.evidenceItems)
      || !Array.isArray(graph.verifications) || !Array.isArray(graph.claimEvidenceApplicability)) return unprovenReadback("GOAL_CLAIM_GRAPH_INCOMPLETE");

    const contract = parseGoalContractV2Payload(contractPayload);
    const contractDigest = createHash("sha256").update(canonicalGoalVersionBytes(contract, 2)).digest("hex");
    if (contractDigest !== authority.contractDigest.toLowerCase()) return unprovenReadback("GOAL_VERSION_CONTRACT_DIGEST_MISMATCH");
    const requiredClaims = contract.acceptanceClaims.filter(claim => claim.applicability === "APPLICABLE"
      && (claim.required || claim.criticality === "CRITICAL" || claim.criticality === "REQUIRED"));
    const claimsWithObligations = new Set(contract.proofObligations.map(obligation => obligation.claimId));
    if (requiredClaims.some(claim => !claimsWithObligations.has(claim.claimId))) {
      return unprovenReadback("REQUIRED_CLAIM_PROOF_OBLIGATION_MISSING");
    }
    const claimBindings = verifiedClaimBindings(contract, graph);
    // Goal-wide generic applicability and accepted historic TEST evidence do
    // not bind to this terminal candidate. Reuse only the exact Cloud-verified
    // Candidate Integrity projection (Run, lease, candidate, approved runtime,
    // applicability and current freshness all match).
    const candidateEvidence = projectReusableCandidateIntegrityEvidenceV1(authority, graph, now);
    const obligationEvidence = verifiedObligationEvidence(authority, contract, graph, claimBindings, candidateEvidence);
    const scopeIdentity = scope(authority);
    const readbackAt = new Date(now).toISOString();
    const sourceReadbackV1: NonNullable<GoalContinuationDagObservationInputV1["sourceReadbackV1"]> = {
      contractVersion: 1,
      source: "CLOUD_GOAL_CLAIM_GRAPH",
      observedAt: readbackAt,
      organizationId: authority.organizationId,
      workspaceId: authority.workspaceId,
      sessionId: authority.sessionId,
      deviceId: authority.deviceId,
      repositoryId: authority.repositoryId,
      goalId: authority.goalId,
      goalVersionId: authority.goalVersionId,
      goalVersionDigest: authority.contractDigest.toLowerCase(),
      repositoryBindingId: authority.repositoryBindingId,
      executionJobId: authority.jobId,
      executionRunId: authority.executionRunId,
      writerLeaseId: authority.writerLeaseId,
      authorityRevision: authority.authorityRevision,
      membershipId: authority.membershipId,
      writerEpoch: authority.writerEpoch,
      writerFencingToken: authority.writerFencingToken,
      terminalProofDigest: authority.terminalProofDigest,
      candidateContentDigest: authority.candidateContentDigest,
      sourceSnapshotDigest: "0".repeat(64),
    };
    const postWriteTerminalV1: GoalContinuationDagObservationInputV1["postWriteTerminalV1"] = {
      contractVersion: 1,
      source: "CLOUD_COMPLETED_WRITER_TERMINAL",
      ...scopeIdentity,
      goalVersionDigest: authority.contractDigest.toLowerCase(),
      readbackAt,
      sourceSnapshotDigest: "0".repeat(64),
    };
    const graphSnapshot = {
      scope: scopeIdentity,
      goalVersionDigest: authority.contractDigest.toLowerCase(),
      semanticRevision: graph.goalClaimCoverage.semanticRevision,
      coverage: graph.goalClaimCoverage.projection,
      claims: graph.claims,
      evidenceItems: graph.evidenceItems.map(item => ({ id: item.id, payloadDigest: item.payloadDigest, observedAt: item.observedAt })),
      verifications: graph.verifications,
      claimEvidenceApplicability: graph.claimEvidenceApplicability,
      claimBindings,
      obligationEvidence,
    };
    postWriteTerminalV1.sourceSnapshotDigest = createHash("sha256").update(canonicalJson(graphSnapshot), "utf8").digest("hex");
    sourceReadbackV1.sourceSnapshotDigest = postWriteTerminalV1.sourceSnapshotDigest;
    const input: GoalContinuationDagObservationInputV1 = {
      boundary: {
        contractVersion: 1,
        goal: { goalId: authority.goalId, goalVersionId: authority.goalVersionId, goalVersionDigest: authority.contractDigest.toLowerCase(), contractSchemaVersion: 2 },
        executionClass: "READONLY",
        scope: [],
        mutationAllowed: false,
        materialActionAllowed: false,
        executionAuthorized: false,
      },
      goalVersion: { goalId: authority.goalId, goalVersionId: authority.goalVersionId, contractDigest: authority.contractDigest.toLowerCase(), contractSchemaVersion: 2 },
      repositoryIdentity: { repositoryId: authority.repositoryId, repositoryBindingId: authority.repositoryBindingId, expectedHead: authority.baselineCommit },
      contractPayload: contract,
      coverageIdentity: { goalVersionId: authority.goalVersionId, goalVersionDigest: authority.contractDigest.toLowerCase(), semanticRevision: graph.goalClaimCoverage.semanticRevision! },
      coverage: graph.goalClaimCoverage.projection,
      claimBindings,
      obligationEvidence,
      repairableClaimIds: [],
      authority: { valid: false, authorityRevision: authority.authorityRevision, sourceWriterId: authority.writerLeaseId, allowedScope: [], allowedCapabilities: [], materialOperation: null },
      sourceReadbackV1,
      postWriteTerminalV1,
    };
    const compiled = compileGoalToContinuationDag(input);
    const observation = compiled.readOnlyReevaluation;
    if (compiled.state !== "COMPILED" || !observation || observation.executionAuthority !== "NONE") {
      return unprovenReadback(compiled.blockers.length > 0 ? compiled.blockers : "GOAL_DAG_REEVALUATION_NOT_PROVEN");
    }
    const eliminatedEvidenceIds = new Set(compiled.evidenceReuseEliminations.map(proof => proof.evidenceItemId));
    const evidenceFreshUntilValues = candidateEvidence
      .filter(evidence => eliminatedEvidenceIds.has(evidence.evidenceId))
      .map(evidence => evidence.freshnessExpiresAt)
      .filter((value): value is string => Number.isFinite(Date.parse(value)) && Date.parse(value) > now)
      .sort((left, right) => Date.parse(left) - Date.parse(right));
    const output = {
      schemaVersion: 1,
      state: "COMPILED",
      executionAuthority: "NONE",
      scope: scopeIdentity,
      goalVersionDigest: authority.contractDigest.toLowerCase(),
      semanticRevision: graph.goalClaimCoverage.semanticRevision,
      readbackAt,
      sourceGraphDigest: postWriteTerminalV1.sourceSnapshotDigest,
      evidenceFreshUntil: evidenceFreshUntilValues[0] ?? null,
      sourceSnapshotDigest: null as string | null,
      disposition: observation.disposition,
      lanes: compiled.lanes.map(lane => ({ laneId: lane.laneId, mode: lane.mode, status: lane.status, dependencies: [...lane.dependencies], ...(lane.semanticStrategyIdV1 ? { semanticStrategyIdV1: lane.semanticStrategyIdV1 } : {}) })),
      laneBlockers: Object.fromEntries(Object.entries(compiled.laneBlockers).map(([key, value]) => [key, [...value]])),
      blockers: [...compiled.blockers],
      evidenceReuseEliminations: [...compiled.evidenceReuseEliminations],
    };
    output.sourceSnapshotDigest = createHash("sha256").update(canonicalJson({
      scope: output.scope,
      goalVersionDigest: output.goalVersionDigest,
      semanticRevision: output.semanticRevision,
      readbackAt: output.readbackAt,
      sourceGraphDigest: output.sourceGraphDigest,
      evidenceFreshUntil: output.evidenceFreshUntil,
      disposition: output.disposition,
      lanes: output.lanes,
      laneBlockers: output.laneBlockers,
      blockers: output.blockers,
      evidenceReuseEliminations: output.evidenceReuseEliminations,
    }), "utf8").digest("hex");
    return parseCandidateVerifierGoalDagReevaluationReadbackV1(output);
  } catch {
    return unprovenReadback("GOAL_DAG_REEVALUATION_SOURCE_OR_COMPILATION_INVALID");
  }
}
