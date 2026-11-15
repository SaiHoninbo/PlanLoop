import { createHash } from "node:crypto";
import {
  canonicalJson,
  computePayloadDigest,
  evaluateCapabilityPolicyV2,
  goalContinuationSuccessorAuthorizationDigestV1,
  goalContinuationSuccessorPlanDigestV1,
  parseGoalContractV2Payload,
  parseGoalContinuationSuccessorLineageV1,
  readGoalContinuationSuccessorAuthorizationFromGoalContractV1,
  type GoalContinuationSuccessorLineageV1,
  type GoalDagCapabilityV1,
} from "@planloop/shared-contracts";
import {
  ContinuationCoordinator,
  createAuthoritySatisfactionRecord,
  type ContinuationCoordinatorInput,
  type ContinuationLane,
  type ContinuationRunResult,
} from "./continuationEngine.js";
import {
  compileGoalToContinuationDag,
  type GoalContinuationDagCompilerInput,
} from "./goalContinuationDagCompiler.js";
import {
  executeTrustedDirectiveV2,
  readTrustedSuccessorLineageV1,
  type ExecuteTrustedDirectiveV2Input,
  type TrustedDirectiveExecutionV2OwnerContext,
} from "./trustedDirectiveExecutionV2.js";
import type { TurnTerminalProof } from "./codexExecutionHost.js";

export interface TrustedDirectiveContinuationAttemptV1 {
  readonly proof: TurnTerminalProof;
  readonly attemptId: string;
  readonly laneId: string;
  readonly continuation: ContinuationRunResult;
  readonly evidenceRefs: readonly string[];
}

export interface TrustedGoalDagContinuationResultV1 {
  readonly state: "EXECUTED" | "BLOCKED";
  readonly proof: TurnTerminalProof | null;
  readonly attemptId: string;
  readonly laneId: string | null;
  readonly continuation: ContinuationRunResult | null;
  readonly blockers: readonly string[];
  readonly evidenceRefs: readonly string[];
}

function exactRequestIdentity(
  request: ExecuteTrustedDirectiveV2Input["request"],
  ownerContext: TrustedDirectiveExecutionV2OwnerContext,
): asserts request is ExecuteTrustedDirectiveV2Input["request"] & {
  identity: { planVersionId: string; executionRunId: string; goalVersionId: string; repositoryBindingId: string; authorityRevision: number };
  correlationId: string;
  expiresAt: string;
  allowedRelativePaths: readonly string[];
  expectedHead: string;
} {
  const value = request as typeof request & {
    identity?: Record<string, unknown>;
    correlationId?: string;
    expiresAt?: string;
    allowedRelativePaths?: readonly string[];
    expectedHead?: string;
  };
  const { intent, ownerBinding } = ownerContext;
  if (value.identity?.planVersionId !== intent.planVersionId
    || value.identity.executionRunId !== intent.executionRunId
    || value.identity.goalVersionId !== intent.goalVersionId
    || value.identity.repositoryBindingId !== intent.repositoryBindingId
    || value.identity.authorityRevision !== ownerBinding.authorityRevision
    || value.expectedHead !== intent.expectedHead
    || typeof value.correlationId !== "string"
    || typeof value.expiresAt !== "string"
    || !value.allowedRelativePaths
    || value.allowedRelativePaths.length !== intent.requestedPaths.length
    || value.allowedRelativePaths.some((path, index) => path !== intent.requestedPaths[index])) {
    throw new Error("TRUSTED_CONTINUATION_REQUEST_IDENTITY_MISMATCH");
  }
}

function terminalEvidenceRefs(proof: TurnTerminalProof): readonly string[] {
  return Object.freeze([
    `codex-turn-${computePayloadDigest({ threadId: proof.threadId, turnId: proof.turnId })}`,
    ...(proof.candidateContentDigest ? [`candidate-content-${proof.candidateContentDigest}`] : []),
  ]);
}

function readOwnerGoalDagCompilerInput(ownerContext: TrustedDirectiveExecutionV2OwnerContext): {
  readonly digest: string;
  readonly input: GoalContinuationDagCompilerInput;
} | null {
  const envelope = ownerContext.intent.continuationAuthority?.goalDagCompilerInput;
  if (!envelope) return null;
  try {
    const raw = Buffer.from(envelope.payloadBase64, "base64");
    if (envelope.contractVersion !== 1 || raw.length === 0 || raw.length > 1_048_576
      || raw.toString("base64") !== envelope.payloadBase64
      || createHash("sha256").update(raw).digest("hex") !== envelope.payloadDigest) throw new Error("invalid envelope");
    const text = raw.toString("utf8");
    if (!Buffer.from(text, "utf8").equals(raw)) throw new Error("invalid utf8");
    const value = JSON.parse(text) as unknown;
    if (canonicalJson(value) !== text || !value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid canonical input");
    return { digest: envelope.payloadDigest, input: value as GoalContinuationDagCompilerInput };
  } catch {
    throw new Error("TRUSTED_CONTINUATION_DAG_INPUT_INVALID");
  }
}

function verifiedSuccessorDispatch(input: {
  readonly lineage: GoalContinuationSuccessorLineageV1;
  readonly compilerInput: GoalContinuationDagCompilerInput;
  readonly compiled: ReturnType<typeof compileGoalToContinuationDag>;
  readonly ownerContext: TrustedDirectiveExecutionV2OwnerContext;
  readonly now: number;
}): { readonly lanes: readonly ContinuationLane[]; readonly capabilities: readonly GoalDagCapabilityV1[] } {
  const { lineage, compilerInput, compiled, ownerContext, now } = input;
  const { intent, ownerBinding, admissionBinding } = ownerContext;
  const contract = parseGoalContractV2Payload(compilerInput.contractPayload);
  const authorization = readGoalContinuationSuccessorAuthorizationFromGoalContractV1(contract, 2);
  const plan = lineage.dispatchPlan;
  const planIds = new Set(plan.map(lane => lane.laneId));
  const writerLanes = plan.filter(lane => lane.mode === "WRITER");
  const paths = [...new Set(plan.flatMap(lane => lane.scope))].sort();
  if (authorization.mode !== "SAME_GOAL_BOUNDED" || !authorization.expiresAt || Date.parse(authorization.expiresAt) <= now
    || lineage.successorIntentId !== compilerInput.boundary.intent.intentId
    || lineage.goalId !== intent.goalId || lineage.goalVersionId !== intent.goalVersionId
    || lineage.goalVersionDigest.toLowerCase() !== intent.continuationAuthority?.goalVersionDigest.toLowerCase()
    || lineage.repositoryId !== ownerBinding.repositoryId || lineage.repositoryBindingId !== intent.repositoryBindingId
    || lineage.authorityRevision !== ownerBinding.authorityRevision
    || lineage.executionScopeApprovalId !== intent.scopeApprovalId || lineage.scopeDigest !== intent.scopeDigest
    || lineage.predecessorJobId === admissionBinding.engineeringExecutionJobId
    || lineage.predecessorRunId === admissionBinding.writerLease.executionRunId
    || goalContinuationSuccessorAuthorizationDigestV1(authorization) !== lineage.authorizationDigest
    || goalContinuationSuccessorPlanDigestV1(plan) !== lineage.dispatchPlanDigest
    || paths.length !== intent.requestedPaths.length || paths.some((path, index) => path !== intent.requestedPaths[index])
    || writerLanes.length !== 1 || writerLanes[0]?.laneId !== "writer:goal"
    || plan.some(lane => lane.mode !== "READONLY" && lane.mode !== "WRITER")
    || plan.some(lane => lane.requiredCapabilities.some(capability => !authorization.allowedCapabilities.includes(capability)))) {
    throw new Error("TRUSTED_SUCCESSOR_DISPATCH_IDENTITY_OR_CAPABILITY_MISMATCH");
  }

  const laneById = new Map(compiled.lanes.map(lane => [lane.laneId, lane]));
  for (const planned of plan) {
    const actual = laneById.get(planned.laneId);
    const actualCapabilities = [...(actual?.requiredCapabilities ?? [])].sort();
    const plannedCapabilities = [...planned.requiredCapabilities].sort();
    if (!actual || actual.status !== "READY" || actual.mode !== planned.mode
      || (actual.semanticStrategyIdV1 ?? null) !== planned.strategyId
      || actual.materialGate !== false || planned.materialGate !== false
      || canonicalJson([...actual.scope].sort()) !== canonicalJson([...planned.scope].sort())
      || canonicalJson(actualCapabilities) !== canonicalJson(plannedCapabilities)
      || canonicalJson([...actual.dependencies].sort()) !== canonicalJson([...planned.dependencies].sort())) {
      throw new Error("TRUSTED_SUCCESSOR_DISPATCH_PLAN_MISMATCH");
    }
    for (const dependencyId of actual.dependencies) {
      const dependency = laneById.get(dependencyId);
      if (!dependency || (dependency.status !== "PASS" && !planIds.has(dependencyId))) {
        throw new Error("TRUSTED_SUCCESSOR_DISPATCH_DEPENDENCY_MISMATCH");
      }
    }
  }
  const capabilities = [...new Set(plan.flatMap(lane => lane.requiredCapabilities))].sort() as GoalDagCapabilityV1[];
  if (capabilities.some(capability => !compilerInput.authority.allowedCapabilities.includes(capability))) {
    throw new Error("TRUSTED_SUCCESSOR_AUTHORITY_CAPABILITY_MISMATCH");
  }
  return {
    lanes: compiled.lanes.map(lane => planIds.has(lane.laneId) || lane.status === "PASS"
      ? lane
      : { ...lane, status: "BLOCKED" as const }),
    capabilities,
  };
}

function assertCloudGoalReadbackV1(
  compilerInput: GoalContinuationDagCompilerInput,
  ownerContext: TrustedDirectiveExecutionV2OwnerContext,
  now: number,
): void {
  const readback = compilerInput.sourceReadbackV1;
  const { intent, ownerBinding, admissionBinding } = ownerContext;
  const observedAt = readback ? Date.parse(readback.observedAt) : Number.NaN;
  if (!readback
    || readback.contractVersion !== 1
    || readback.source !== "CLOUD_GOAL_CLAIM_GRAPH"
    || !Number.isFinite(observedAt)
    || observedAt > now
    || readback.organizationId !== intent.organizationId
    || readback.workspaceId !== intent.workspaceId
    || readback.sessionId !== ownerBinding.sessionId
    || readback.deviceId !== ownerBinding.deviceId
    || readback.repositoryId !== ownerBinding.repositoryId
    || readback.goalId !== intent.goalId
    || readback.goalVersionId !== intent.goalVersionId
    || readback.goalVersionDigest.toLowerCase() !== intent.continuationAuthority?.goalVersionDigest.toLowerCase()
    || readback.repositoryBindingId !== intent.repositoryBindingId
    || typeof readback.executionJobId !== "string"
    || readback.executionJobId.trim().length === 0
    || (admissionBinding.engineeringExecutionJobId !== undefined
      && readback.executionJobId !== admissionBinding.engineeringExecutionJobId)
    || readback.executionRunId !== intent.executionRunId
    || readback.writerLeaseId !== admissionBinding.writerLease.leaseId
    || readback.authorityRevision !== ownerBinding.authorityRevision) {
    throw new Error("TRUSTED_CONTINUATION_DAG_READBACK_NOT_PROVEN");
  }
}

function runCloudGoalClaimGraphReadonlyLane(input: {
  readonly lane: ContinuationLane;
  readonly compilerInput: GoalContinuationDagCompilerInput;
  readonly payloadDigest: string;
}): { readonly laneId: string; readonly status: "PASS"; readonly reason: string; readonly evidenceRef: string } {
  const prefix = "readonly:";
  if (input.lane.mode !== "READONLY" || !input.lane.laneId.startsWith(prefix)) {
    throw new Error("TRUSTED_CONTINUATION_READONLY_LANE_BINDING_MISMATCH");
  }
  const contract = parseGoalContractV2Payload(input.compilerInput.contractPayload);
  const claimId = input.lane.laneId.slice(prefix.length);
  const claims = contract.acceptanceClaims.filter(claim => claim.claimId === claimId && claim.applicability === "APPLICABLE");
  const bindings = input.compilerInput.claimBindings.filter(binding => binding.contractClaimId === claimId);
  if (claims.length !== 1 || bindings.length !== 1
    || input.compilerInput.coverageIdentity.goalVersionId !== input.compilerInput.goalVersion.goalVersionId
    || input.compilerInput.coverageIdentity.goalVersionDigest.toLowerCase() !== input.compilerInput.goalVersion.contractDigest.toLowerCase()
    || input.lane.scope.length !== input.compilerInput.boundary.scope.length
    || input.lane.scope.some((path, index) => path !== input.compilerInput.boundary.scope[index])) {
    throw new Error("TRUSTED_CONTINUATION_READONLY_LANE_SOURCE_MISMATCH");
  }
  return {
    laneId: input.lane.laneId,
    status: "PASS",
    reason: `CLOUD_GOAL_CLAIM_GRAPH_READBACK_V1:${input.payloadDigest}:${bindings[0]!.persistedClaimId}`,
    evidenceRef: `cloud-goal-readback-${input.payloadDigest.slice(0, 40)}`,
  };
}

/**
 * Legacy V2 Execute compatibility: run one already-approved source-mutation
 * operation through the existing Coordinator. This remains a single operation
 * wrapper and is not presented as a full Goal DAG closeout.
 */
export async function executeTrustedDirectiveContinuationAttemptV1(input: {
  readonly request: ExecuteTrustedDirectiveV2Input["request"];
  readonly ownerContext: TrustedDirectiveExecutionV2OwnerContext;
  readonly runtime?: ExecuteTrustedDirectiveV2Input["runtime"];
  readonly createRuntime?: ExecuteTrustedDirectiveV2Input["createRuntime"];
  readonly now?: number;
}): Promise<TrustedDirectiveContinuationAttemptV1> {
  const now = input.now ?? Date.now();
  if (!Number.isFinite(now)) throw new Error("TRUSTED_CONTINUATION_CLOCK_INVALID");
  const { intent, ownerBinding, admissionBinding, capabilitySnapshot } = input.ownerContext;
  if (readTrustedSuccessorLineageV1(intent)) throw new Error("TRUSTED_SUCCESSOR_REQUIRES_GOAL_DAG_CLOSEOUT");
  const continuationAuthority = intent.continuationAuthority;
  if (!continuationAuthority || !continuationAuthority.acceptanceCriteria.some(criterion => criterion.required)) {
    throw new Error("TRUSTED_CONTINUATION_AUTHORITY_NOT_PROVEN");
  }
  exactRequestIdentity(input.request, input.ownerContext);

  const capability = evaluateCapabilityPolicyV2(capabilitySnapshot, {
    capabilityId: "LOCAL_SOURCE_WRITE",
    workspaceId: ownerBinding.workspaceId,
    sessionId: ownerBinding.sessionId,
    deviceId: ownerBinding.deviceId,
    repositoryId: ownerBinding.repositoryId,
    goalRef: capabilitySnapshot.activeGoalRef,
    authorityRevision: ownerBinding.authorityRevision,
  }, now);
  if (!capability.allowed) throw new Error("TRUSTED_CONTINUATION_SOURCE_WRITE_CAPABILITY_NOT_PROVEN");

  const lease = admissionBinding.writerLease;
  const validUntil = Math.min(
    Date.parse(ownerBinding.expiresAt),
    Date.parse(lease.expiresAt),
    Date.parse(capabilitySnapshot.expiresAt),
    Date.parse(input.request.expiresAt),
  );
  if (!Number.isFinite(validUntil) || validUntil <= now) throw new Error("TRUSTED_CONTINUATION_AUTHORITY_EXPIRED");

  const authority = createAuthoritySatisfactionRecord({
    recordId: intent.scopeApprovalId,
    goalId: intent.goalId,
    workspaceId: intent.workspaceId,
    repositoryId: ownerBinding.repositoryId,
    approvedScope: intent.approvedRelativePaths,
    allowedCapabilities: ["LOCAL_SOURCE_WRITE"],
    authorityRevision: ownerBinding.authorityRevision,
    approvedBy: continuationAuthority.approvedByUserId,
    approvalEvidenceRef: intent.scopeApprovalId,
    approvedAt: continuationAuthority.approvedAt,
    validUntil: new Date(validUntil).toISOString(),
    executionContextId: intent.executionRunId,
  });
  const laneId = `writer:${intent.planVersionId}`;
  const lane: ContinuationLane = {
    laneId,
    mode: "WRITER",
    status: "READY",
    dependencies: [],
    scope: [...intent.requestedPaths],
    requiredCapabilities: ["LOCAL_SOURCE_WRITE"],
    repairable: false,
    materialGate: false,
  };
  const coordinatorInput: ContinuationCoordinatorInput = {
    authority,
    request: {
      goalId: intent.goalId,
      workspaceId: intent.workspaceId,
      repositoryId: ownerBinding.repositoryId,
      scope: [...intent.requestedPaths],
      capabilities: ["LOCAL_SOURCE_WRITE"],
      authorityRevision: ownerBinding.authorityRevision,
    },
    operation: "NONE",
    lanes: [lane],
    criteria: continuationAuthority.acceptanceCriteria.map(criterion => ({
      criterionId: criterion.criterionId,
      status: "PENDING",
      required: criterion.required,
      materialGate: false,
    })),
  };

  const proofHolder: { value: TurnTerminalProof | null } = { value: null };
  const continuation = await new ContinuationCoordinator().runUntilStop(
    coordinatorInput,
    async scheduledLane => {
      if (scheduledLane.laneId !== laneId || scheduledLane.mode !== "WRITER") {
        throw new Error("TRUSTED_CONTINUATION_LANE_BINDING_MISMATCH");
      }
      const proof = await executeTrustedDirectiveV2({
        ...(input.runtime ? { runtime: input.runtime } : {}),
        ...(input.createRuntime ? { createRuntime: input.createRuntime } : {}),
        ...input.ownerContext,
        request: input.request,
        now,
      });
      proofHolder.value = proof;
      return {
        laneId,
        status: proof.status === "completed" ? "PASS" : "FAIL",
        ...(proof.status === "completed" ? {} : { reason: `CODEX_TERMINAL_${proof.status.toUpperCase()}` }),
      };
    },
    new Date(now),
    1,
  );
  const proof = proofHolder.value;
  if (!proof || continuation.turns !== 1 || continuation.results.length !== 1
    || continuation.results[0]?.laneId !== laneId) {
    throw new Error("TRUSTED_CONTINUATION_ATTEMPT_RESULT_NOT_PROVEN");
  }
  return { proof, attemptId: input.request.correlationId, laneId, continuation, evidenceRefs: terminalEvidenceRefs(proof) };
}

/**
 * Compile the authenticated Cloud input, complete READONLY lanes from the
 * exact owner-held Goal Claim Graph readback, retain every DAG prerequisite,
 * and invoke only the existing V2 Writer Lane. Missing VERIFIER/REPAIR product
 * runners stay blocked instead of being silently skipped.
 */
export async function executeTrustedGoalDagContinuationV1(input: {
  readonly request: ExecuteTrustedDirectiveV2Input["request"];
  readonly ownerContext: TrustedDirectiveExecutionV2OwnerContext;
  readonly runtime?: ExecuteTrustedDirectiveV2Input["runtime"];
  readonly createRuntime?: ExecuteTrustedDirectiveV2Input["createRuntime"];
  readonly now?: number;
}): Promise<TrustedGoalDagContinuationResultV1> {
  const now = input.now ?? Date.now();
  if (!Number.isFinite(now)) throw new Error("TRUSTED_CONTINUATION_CLOCK_INVALID");
  const { intent, ownerBinding, admissionBinding, capabilitySnapshot } = input.ownerContext;
  const authority = intent.continuationAuthority;
  const envelope = authority?.goalDagCompilerInput;
  if (!authority || !envelope) throw new Error("TRUSTED_CONTINUATION_DAG_INPUT_REQUIRED");
  exactRequestIdentity(input.request, input.ownerContext);

  const compilerReadback = readOwnerGoalDagCompilerInput(input.ownerContext);
  if (!compilerReadback) throw new Error("TRUSTED_CONTINUATION_DAG_INPUT_REQUIRED");
  const { input: compilerInput, digest: compilerInputDigest } = compilerReadback;
  const successorLineage = readTrustedSuccessorLineageV1(intent);

  assertCloudGoalReadbackV1(compilerInput, input.ownerContext, now);

  const boundary = compilerInput.boundary;
  const repository = compilerInput.repositoryIdentity;
  const authorityConstraints = compilerInput.authority;
  if (boundary.executionAuthorized !== false
    || boundary.executionClass !== "WRITER"
    || boundary.mutationAllowed !== true
    || boundary.materialActionAllowed !== false
    || boundary.goal.goalId !== intent.goalId
    || boundary.goal.goalVersionId !== intent.goalVersionId
    || boundary.goal.goalVersionDigest.toLowerCase() !== authority.goalVersionDigest.toLowerCase()
    || boundary.request.authorityRef !== intent.scopeApprovalId
    || boundary.request.action !== intent.action
    || boundary.scope.length !== intent.requestedPaths.length
    || boundary.scope.some((path, index) => path !== intent.requestedPaths[index])
    || compilerInput.goalVersion.goalId !== intent.goalId
    || compilerInput.goalVersion.goalVersionId !== intent.goalVersionId
    || compilerInput.goalVersion.contractDigest.toLowerCase() !== authority.goalVersionDigest.toLowerCase()
    || repository.repositoryId !== ownerBinding.repositoryId
    || repository.repositoryBindingId !== intent.repositoryBindingId
    || repository.expectedHead.toLowerCase() !== intent.expectedHead.toLowerCase()
    || compilerInput.coverageIdentity.goalVersionId !== intent.goalVersionId
    || compilerInput.coverageIdentity.goalVersionDigest.toLowerCase() !== authority.goalVersionDigest.toLowerCase()
    || authorityConstraints.authorityRevision !== ownerBinding.authorityRevision
    || authorityConstraints.sourceWriterId !== admissionBinding.writerLease.leaseId
    || authorityConstraints.valid !== true
    || authorityConstraints.materialOperation !== null
    || intent.approvedRelativePaths.some(path => !authorityConstraints.allowedScope.includes(path))) {
    throw new Error("TRUSTED_CONTINUATION_DAG_IDENTITY_OR_AUTHORITY_MISMATCH");
  }
  for (const capabilityId of authorityConstraints.allowedCapabilities) {
    if (!evaluateCapabilityPolicyV2(capabilitySnapshot, {
      capabilityId,
      workspaceId: ownerBinding.workspaceId,
      sessionId: ownerBinding.sessionId,
      deviceId: ownerBinding.deviceId,
      repositoryId: ownerBinding.repositoryId,
      goalRef: capabilitySnapshot.activeGoalRef,
      authorityRevision: ownerBinding.authorityRevision,
    }, now).allowed) throw new Error("TRUSTED_CONTINUATION_DAG_CAPABILITY_NOT_CURRENT");
  }

  const compiled = compileGoalToContinuationDag(compilerInput);
  const attemptId = input.request.correlationId;
  if (compiled.state !== "COMPILED") return {
    state: "BLOCKED",
    proof: null,
    attemptId,
    laneId: null,
    continuation: null,
    blockers: Object.freeze([...compiled.blockers]),
    evidenceRefs: Object.freeze([]),
  };
  const successorDispatch = successorLineage
    ? verifiedSuccessorDispatch({ lineage: successorLineage, compilerInput, compiled, ownerContext: input.ownerContext, now })
    : null;
  const lanes = successorDispatch?.lanes ?? compiled.lanes.map(lane => lane.mode === "WRITER" && lane.laneId === "writer:goal"
    ? lane
    : lane.mode === "READONLY" || lane.status === "PASS" ? lane : { ...lane, status: "BLOCKED" as const });
  const writerLane = lanes.find(lane => lane.laneId === "writer:goal" && lane.mode === "WRITER");
  const unavailableRunnerBlockers = compiled.lanes
    .filter(lane => (lane.mode === "VERIFIER" || lane.mode === "REPAIR") && lane.status === "READY")
    .map(lane => `${lane.mode}_LANE_RUNNER_UNAVAILABLE:${lane.laneId}`);
  const lease = admissionBinding.writerLease;
  const validUntil = Math.min(
    Date.parse(ownerBinding.expiresAt),
    Date.parse(lease.expiresAt),
    Date.parse(capabilitySnapshot.expiresAt),
    Date.parse(input.request.expiresAt),
  );
  if (!Number.isFinite(validUntil) || validUntil <= now) throw new Error("TRUSTED_CONTINUATION_AUTHORITY_EXPIRED");
  const coordinatorAuthority = createAuthoritySatisfactionRecord({
    recordId: intent.scopeApprovalId,
    goalId: intent.goalId,
    workspaceId: intent.workspaceId,
    repositoryId: ownerBinding.repositoryId,
    approvedScope: [...authorityConstraints.allowedScope],
    allowedCapabilities: [...(successorDispatch?.capabilities ?? authorityConstraints.allowedCapabilities)],
    authorityRevision: ownerBinding.authorityRevision,
    approvedBy: authority.approvedByUserId,
    approvalEvidenceRef: intent.scopeApprovalId,
    approvedAt: authority.approvedAt,
    validUntil: new Date(validUntil).toISOString(),
    executionContextId: intent.executionRunId,
  });
  const coordinatorInput: ContinuationCoordinatorInput = {
    authority: coordinatorAuthority,
    request: {
      goalId: intent.goalId,
      workspaceId: intent.workspaceId,
      repositoryId: ownerBinding.repositoryId,
      scope: [...boundary.scope],
      capabilities: [...(successorDispatch?.capabilities ?? authorityConstraints.allowedCapabilities)],
      authorityRevision: ownerBinding.authorityRevision,
    },
    operation: "NONE",
    lanes,
    criteria: authority.acceptanceCriteria.map(criterion => ({
      criterionId: criterion.criterionId,
      status: "PENDING",
      required: criterion.required,
      materialGate: false,
    })),
  };
  const proofHolder: { value: TurnTerminalProof | null } = { value: null };
  const readOnlyEvidenceRefSet = new Set<string>();
  const continuation = await new ContinuationCoordinator().runUntilStop(coordinatorInput, async lane => {
    if (lane.mode === "READONLY") {
      const result = runCloudGoalClaimGraphReadonlyLane({ lane, compilerInput, payloadDigest: compilerInputDigest });
      readOnlyEvidenceRefSet.add(result.evidenceRef);
      return { laneId: result.laneId, status: result.status, reason: result.reason };
    }
    if (!writerLane || lane.laneId !== writerLane.laneId || lane.mode !== "WRITER"
      || lane.scope.length !== intent.requestedPaths.length
      || lane.scope.some((path, index) => path !== intent.requestedPaths[index])) {
      throw new Error("TRUSTED_CONTINUATION_LANE_RUNNER_UNAVAILABLE");
    }
    const proof = await executeTrustedDirectiveV2({
      ...(input.runtime ? { runtime: input.runtime } : {}),
      ...(input.createRuntime ? { createRuntime: input.createRuntime } : {}),
      ...input.ownerContext,
      request: input.request,
      now,
    });
    proofHolder.value = proof;
    return { laneId: lane.laneId, status: proof.status === "completed" ? "PASS" : "FAIL" };
  }, new Date(now), Math.min(256, Math.max(1, lanes.length + 1)));
  const proof = proofHolder.value;
  const readOnlyEvidenceRefs = Object.freeze([...readOnlyEvidenceRefSet].sort());
  const blockers = Object.freeze([...new Set([
    ...unavailableRunnerBlockers,
    ...continuation.after.schedule.blockedLaneIds,
  ])].sort());
  if (!proof || proof.status !== "completed") return {
    state: "BLOCKED",
    proof: null,
    attemptId,
    laneId: writerLane?.laneId ?? null,
    continuation,
    blockers,
    evidenceRefs: readOnlyEvidenceRefs,
  };
  return {
    state: "EXECUTED",
    proof,
    attemptId,
    laneId: writerLane!.laneId,
    continuation,
    blockers,
    evidenceRefs: Object.freeze([...readOnlyEvidenceRefs, ...terminalEvidenceRefs(proof)]),
  };
}
