import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  CANDIDATE_INTEGRITY_VERIFIER_V1,
  INFORMATION_GAIN_KEYS_V1,
  canonicalJson,
  computePayloadDigest,
  evaluateCapabilityPolicyV2,
  goalContinuationSuccessorAuthorizationDigestV1,
  goalContinuationSuccessorPlanDigestV1,
  parseGoalContractV2Payload,
  readGoalExecutableVerifierBindingsV1,
  parseGoalContinuationSuccessorLineageV1,
  readGoalContinuationSuccessorAuthorizationFromGoalContractV1,
  type ExecutionOwnerV2CandidateIntegrityReadbackV1,
  type CandidateIntegrityRunEvidenceV1,
  type CandidateIntegrityRunEvidenceReadbackV1,
  type CandidateVerifierGoalDagReevaluationReadbackV1,
  type InformationGainAttemptV1,
  type InformationGainObservationV1,
  type GoalContinuationSuccessorLineageV1,
  type GoalDagCapabilityV1,
} from "@planloop/shared-contracts";
import {
  ContinuationCoordinator,
  createAuthoritySatisfactionRecord,
  evaluateContinuation,
  FileContinuationCheckpointStore,
  type ContinuationCoordinatorInput,
  type ContinuationExecutionRunBindingV1,
  type ContinuationLane,
  type ContinuationRunResult,
  type LaneRunResult,
} from "./continuationEngine.js";
import {
  compileGoalToContinuationDag,
  type GoalContinuationDagCompilerInput,
} from "./goalContinuationDagCompiler.js";
import {
  executeTrustedDirectiveV2,
  readTrustedSuccessorLineageV1,
  type ExecuteTrustedDirectiveV2Input,
  type TrustedGoalProgressPromptContextV1,
  type TrustedDirectiveExecutionV2OwnerContext,
} from "./trustedDirectiveExecutionV2.js";
import type { TurnTerminalProof } from "./codexExecutionHost.js";
import type { CompanionSemanticProgressReadRequestV1 } from "./companionProcess.js";

type SemanticProgressAttemptV1 = Pick<CompanionSemanticProgressReadRequestV1,
  "scope" | "baselineSemanticRevision" | "attempt">;

export interface TrustedDirectiveContinuationAttemptV1 {
  readonly proof: TurnTerminalProof;
  readonly attemptId: string;
  readonly laneId: string;
  readonly continuation: ContinuationRunResult;
  readonly evidenceRefs: readonly string[];
}

export interface TrustedGoalDagContinuationResultV1 {
  readonly state: "EXECUTED" | "BLOCKED";
  readonly resumeDispositionV1?: "PRIOR_TERMINAL_READONLY";
  /** True only when this completed mutation has an exact fresh Cloud terminal readback; replay may only enter the prior-terminal readonly branch. */
  readonly terminalReadbackConfirmedV1?: true;
  readonly proof: TurnTerminalProof | null;
  readonly attemptId: string;
  readonly laneId: string | null;
  readonly continuation: ContinuationRunResult | null;
  readonly blockers: readonly string[];
  readonly evidenceRefs: readonly string[];
  readonly pmAcceptanceReadback?: {
    readonly state: "ABSENT" | "RECORDED" | "UNAVAILABLE";
    readonly readbackAt?: string;
    readonly decision?: "ACCEPTED" | "ACCEPTED_WITH_DECLARED_LIMITS" | "NOT_ACCEPTED";
    readonly acceptedClaimCeiling?: string | null;
    readonly acceptanceId?: string;
    readonly decisionDigest?: string;
  };
}

async function createTrustedGoalDagCheckpointStoreV1(
  rootPath: string | undefined,
  binding: ContinuationExecutionRunBindingV1,
): Promise<FileContinuationCheckpointStore | undefined> {
  if (rootPath === undefined) return undefined;
  if (typeof rootPath !== "string" || !path.isAbsolute(rootPath) || rootPath.includes("\0")) {
    throw new Error("TRUSTED_CONTINUATION_CHECKPOINT_ROOT_INVALID");
  }
  let rootInfo;
  let canonicalRoot: string;
  try {
    rootInfo = await fs.lstat(rootPath);
    canonicalRoot = await fs.realpath(rootPath);
  } catch {
    throw new Error("TRUSTED_CONTINUATION_CHECKPOINT_ROOT_UNAVAILABLE");
  }
  if (canonicalRoot !== rootPath || !rootInfo.isDirectory() || rootInfo.isSymbolicLink()
    || (typeof process.getuid === "function" && rootInfo.uid !== process.getuid())
    || (rootInfo.mode & 0o077) !== 0) {
    throw new Error("TRUSTED_CONTINUATION_CHECKPOINT_ROOT_INSECURE");
  }
  // A checkpoint is selected by the immutable Job/Run path. Its embedded
  // binding is checked separately before resume, so no local cursor supplies
  // execution authority or substitutes for fresh Cloud readback.
  const key = createHash("sha256").update(JSON.stringify([
    binding.organizationId,
    binding.workspaceId,
    binding.sessionId,
    binding.deviceId,
    binding.goalId,
    binding.repositoryId,
    binding.jobId,
    binding.executionRunId,
  ]), "utf8").digest("hex");
  return new FileContinuationCheckpointStore(path.join(canonicalRoot, `${key}.json`));
}

function exactPriorTerminalReadbackV1(input: {
  readonly readback: ExecutionOwnerV2CandidateIntegrityReadbackV1;
  readonly request: ExecuteTrustedDirectiveV2Input["request"];
  readonly ownerContext: TrustedDirectiveExecutionV2OwnerContext;
  readonly jobId: string;
}): { readonly readback: Extract<ExecutionOwnerV2CandidateIntegrityReadbackV1, { readonly candidateIntegrityRunEvidenceReadbackV1: CandidateIntegrityRunEvidenceReadbackV1 }>; readonly candidateContentDigest: string; readonly terminalProofDigest: string } | null {
  const { readback, request, ownerContext, jobId } = input;
  if (readback.state === "ABSENT") return null;
  const { intent, ownerBinding, admissionBinding } = ownerContext;
  const candidateReadback = readback.candidateIntegrityRunEvidenceReadbackV1;
  const goalDag = readback.postWriteGoalDagReevaluationV1;
  const readbackAt = Date.parse(candidateReadback.readbackAt);
  const dagReadbackAt = goalDag ? Date.parse(goalDag.readbackAt) : Number.NaN;
  const requestStart = Date.parse((request as { issuedAt?: string }).issuedAt ?? "");
  const requestExpiry = Date.parse((request as { expiresAt?: string }).expiresAt ?? "");
  const scope = candidateReadback.scope;
  const dagScope = goalDag?.scope;
  if (!goalDag || !dagScope
    || candidateReadback.state !== "PROVEN_COMPLETE"
    || !candidateReadback.sourceSnapshotDigest || !/^[a-f0-9]{64}$/u.test(candidateReadback.sourceSnapshotDigest)
    || !Number.isSafeInteger(candidateReadback.candidateIntegrityEvidenceCount) || candidateReadback.candidateIntegrityEvidenceCount! < 0
    || !Number.isSafeInteger(candidateReadback.matchingRunEvidenceCount) || candidateReadback.matchingRunEvidenceCount! < 0
    || candidateReadback.matchingRunEvidenceCount! > candidateReadback.candidateIntegrityEvidenceCount!
    || candidateReadback.evidence.length !== candidateReadback.matchingRunEvidenceCount
    || goalDag.state !== "COMPILED"
    || !goalDag.sourceSnapshotDigest || !/^[a-f0-9]{64}$/u.test(goalDag.sourceSnapshotDigest)
    || !goalDag.sourceGraphDigest || !/^[a-f0-9]{64}$/u.test(goalDag.sourceGraphDigest)
    || !Number.isSafeInteger(goalDag.semanticRevision) || goalDag.semanticRevision! < 0
    || goalDag.goalVersionDigest.toLowerCase() !== ownerContext.intent.continuationAuthority?.goalVersionDigest.toLowerCase()
    || !Number.isFinite(readbackAt) || readbackAt < requestStart || readbackAt > requestExpiry
    || !Number.isFinite(dagReadbackAt) || dagReadbackAt < requestStart || dagReadbackAt > requestExpiry
    || scope.organizationId !== ownerBinding.organizationId
    || scope.workspaceId !== ownerBinding.workspaceId
    || scope.sessionId !== ownerBinding.sessionId
    || scope.goalId !== intent.goalId
    || scope.goalVersionId !== intent.goalVersionId
    || scope.repositoryId !== ownerBinding.repositoryId
    || scope.repositoryBindingId !== ownerBinding.goalRepoBindingId
    || scope.authorityRevision !== ownerBinding.authorityRevision
    || scope.jobId !== jobId
    || scope.executionRunId !== admissionBinding.writerLease.executionRunId
    || goalDag.executionAuthority !== "NONE"
    || dagScope.organizationId !== ownerBinding.organizationId
    || dagScope.workspaceId !== ownerBinding.workspaceId
    || dagScope.sessionId !== ownerBinding.sessionId
    || dagScope.deviceId !== ownerBinding.deviceId
    || dagScope.goalId !== intent.goalId
    || dagScope.goalVersionId !== intent.goalVersionId
    || dagScope.repositoryId !== ownerBinding.repositoryId
    || dagScope.repositoryBindingId !== ownerBinding.goalRepoBindingId
    || dagScope.authorityRevision !== ownerBinding.authorityRevision
    || dagScope.jobId !== jobId
    || dagScope.executionRunId !== admissionBinding.writerLease.executionRunId
    || dagScope.writerLeaseId !== admissionBinding.writerLease.leaseId
    || dagScope.writerEpoch !== admissionBinding.writerLease.epoch
    || dagScope.writerFencingToken !== admissionBinding.writerLease.fencingToken
    || !/^[a-f0-9]{64}$/u.test(dagScope.terminalProofDigest)
    || !/^[a-f0-9]{64}$/u.test(dagScope.candidateContentDigest)) {
    throw new Error("TRUSTED_CONTINUATION_PRIOR_TERMINAL_READBACK_IDENTITY_MISMATCH");
  }
  if (candidateReadback.evidence.some(item =>
    item.candidateContentDigest.toLowerCase() !== dagScope.candidateContentDigest.toLowerCase()
      || item.terminalProofDigest !== undefined && item.terminalProofDigest.toLowerCase() !== dagScope.terminalProofDigest.toLowerCase())) {
    throw new Error("TRUSTED_CONTINUATION_PRIOR_TERMINAL_CANDIDATE_MISMATCH");
  }
  return {
    readback,
    candidateContentDigest: dagScope.candidateContentDigest.toLowerCase(),
    terminalProofDigest: dagScope.terminalProofDigest.toLowerCase(),
  };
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

/** A persisted, lease-checked terminal candidate snapshot is an attempt-scoped
 * positive artifact source. It proves NEW_ARTIFACT only; absent other
 * authoritative sources, the remaining dimensions stay NOT_PROVEN. */
function candidateArtifactInformationGainObservationV1(input: {
  readonly attempt: InformationGainAttemptV1;
  readonly mutationLane: ContinuationLane | undefined;
  readonly proof: TurnTerminalProof | null;
  readonly proofLaneId: string | null;
  readonly proofExecutionCount: number;
  readonly goalId: string;
  readonly repositoryId: string;
  readonly executionRunId: string | undefined;
  readonly authorityRevision: number;
}): InformationGainObservationV1 | null {
  const { attempt, mutationLane, proof } = input;
  const candidateContentDigest = proof?.candidateContentDigest?.toLowerCase();
  const changedPaths = proof?.terminalEvidence?.changedPaths;
  const completedAt = Date.parse(attempt.completedAt);
  if (!mutationLane || (mutationLane.mode !== "WRITER" && mutationLane.mode !== "REPAIR")
    || !mutationLane.semanticStrategyIdV1
    || attempt.goalId !== input.goalId
    || attempt.repositoryId !== input.repositoryId
    || !input.executionRunId
    || attempt.executionRunId !== input.executionRunId
    || attempt.authorityRevision !== input.authorityRevision
    || attempt.laneId !== mutationLane.laneId
    || attempt.strategyId !== mutationLane.semanticStrategyIdV1
    || input.proofExecutionCount !== 1
    || input.proofLaneId !== mutationLane.laneId
    || proof?.status !== "completed"
    || !Array.isArray(changedPaths) || changedPaths.length === 0
    || !candidateContentDigest || !/^[a-f0-9]{64}$/u.test(candidateContentDigest)
    || !Number.isFinite(completedAt)) return null;

  // The observer runs after the Normal schedule. Clamp a backwards wall clock
  // to the attempt completion so the sourced fact remains time-valid.
  const observedAt = new Date(Math.max(Date.now(), completedAt)).toISOString();
  const sourceRef = `candidate-content-${candidateContentDigest}`;
  const gains = Object.fromEntries(INFORMATION_GAIN_KEYS_V1.map(key => [key,
    key === "NEW_ARTIFACT"
      ? Object.freeze({ value: true as const, sourceRefs: Object.freeze([sourceRef]), observedAt })
      : Object.freeze({ value: "NOT_PROVEN" as const, sourceRefs: Object.freeze([]), observedAt }),
  ])) as InformationGainObservationV1["gains"];
  return Object.freeze({ contractVersion: 1, attempt: Object.freeze({ ...attempt }), gains: Object.freeze(gains) });
}

/** A post-write Cloud verifier receipt adds NEW_EVIDENCE and, when the exact
 * readback resolves a lane, NEW_STATE to the mutation attempt that produced
 * those bytes. Neither gain changes execution control or Cloud attribution. */
function enrichNoNewEvidenceShadowWithCloudCandidateEvidenceV1(
  shadow: ContinuationRunResult["accelerationNoNewEvidenceV1"],
  input: {
    readonly attempt: InformationGainAttemptV1;
    readonly candidateContentDigest: string;
    readonly evidenceSourceRefs: readonly string[];
    readonly stateSourceRefs?: readonly string[];
    readonly observedAt: string;
  },
): NonNullable<ContinuationRunResult["accelerationNoNewEvidenceV1"]> | null {
  if (!shadow || shadow.mode !== "SHADOW" || shadow.enforcement !== "DISABLED" || shadow.executionControl !== "NONE"
    || !/^[a-f0-9]{64}$/u.test(input.candidateContentDigest)
    || !(input.attempt.laneId.startsWith("writer:") || input.attempt.laneId.startsWith("repair:"))) return null;
  const completedAt = Date.parse(input.attempt.completedAt);
  const observedAt = Date.parse(input.observedAt);
  if (!Number.isFinite(completedAt) || !Number.isFinite(observedAt) || observedAt < completedAt
    || new Date(observedAt).toISOString() !== input.observedAt) return null;
  const evidenceSourceRefs = [...new Set(input.evidenceSourceRefs)].sort();
  const stateSourceRefs = [...new Set(input.stateSourceRefs ?? [])].sort();
  if (evidenceSourceRefs.length === 0 || evidenceSourceRefs.length > 16
    || evidenceSourceRefs.some(ref => typeof ref !== "string" || ref.length === 0 || ref.length > 256
      || /[\u0000-\u001f\u007f]/u.test(ref))
    || stateSourceRefs.length > 16
    || stateSourceRefs.some(ref => typeof ref !== "string" || ref.length === 0 || ref.length > 256
      || /[\u0000-\u001f\u007f]/u.test(ref))) return null;

  const sameAttempt = (left: InformationGainAttemptV1, right: InformationGainAttemptV1): boolean =>
    left.goalId === right.goalId
    && left.repositoryId === right.repositoryId
    && left.executionRunId === right.executionRunId
    && left.authorityRevision === right.authorityRevision
    && left.laneId === right.laneId
    && left.strategyId === right.strategyId
    && left.turn === right.turn
    && left.attemptOrdinal === right.attemptOrdinal
    && left.completionOrdinal === right.completionOrdinal
    && left.startedAt === right.startedAt
    && left.completedAt === right.completedAt;
  const index = shadow.observations.findIndex(row => sameAttempt(row.attempt, input.attempt));
  if (index < 0) return null;
  const current = shadow.observations[index]!;
  if (current.informationGain !== "PRESENT" || current.disposition !== "OBSERVE_STRATEGY"
    || !current.observation || !sameAttempt(current.observation.attempt, input.attempt)
    || current.observation.gains.NEW_ARTIFACT.value !== true
    || !current.observation.gains.NEW_ARTIFACT.sourceRefs.includes(`candidate-content-${input.candidateContentDigest}`)) return null;

  const observation: InformationGainObservationV1 = Object.freeze({
    contractVersion: 1,
    attempt: current.observation.attempt,
    gains: Object.freeze({
      ...current.observation.gains,
      NEW_EVIDENCE: Object.freeze({ value: true, sourceRefs: Object.freeze(evidenceSourceRefs), observedAt: input.observedAt }),
      ...(stateSourceRefs.length > 0
        ? { NEW_STATE: Object.freeze({ value: true as const, sourceRefs: Object.freeze(stateSourceRefs), observedAt: input.observedAt }) }
        : {}),
    }),
  });
  const observations = [...shadow.observations];
  observations[index] = Object.freeze({ ...current, observation });
  return Object.freeze({ ...shadow, observations: Object.freeze(observations) });
}

function isReusableCandidateEvidenceForTerminal(
  item: CandidateIntegrityRunEvidenceV1,
  candidateContentDigest: string,
  terminalProofDigest: string,
  observedAt: number,
): boolean {
  return item.verifierId === CANDIDATE_INTEGRITY_VERIFIER_V1.verifierId
    && item.verifierVersion === CANDIDATE_INTEGRITY_VERIFIER_V1.verifierVersion
    && item.verifierPolicyVersion === CANDIDATE_INTEGRITY_VERIFIER_V1.verifierPolicyVersion
    && item.applicability === "REUSABLE"
    && Number.isFinite(observedAt) && Date.parse(item.freshnessExpiresAt) > observedAt
    && item.candidateContentDigest.toLowerCase() === candidateContentDigest.toLowerCase()
    && item.terminalProofDigest?.toLowerCase() === terminalProofDigest.toLowerCase();
}

export function verifiedPostWriteCandidateIntegrityObligationIdsV1(input: {
  readonly snapshot: CandidateIntegrityRunEvidenceReadbackV1;
  readonly goalDag: CandidateVerifierGoalDagReevaluationReadbackV1;
  readonly candidateContentDigest: string;
  readonly observedAt?: number;
}): ReadonlySet<string> {
  const { snapshot, goalDag } = input;
  const snapshotScope = snapshot.scope;
  const goalDagScope = goalDag.scope;
  if (snapshot.state !== "PROVEN_COMPLETE" || goalDag.state !== "COMPILED"
    || goalDag.executionAuthority !== "NONE" || !snapshot.sourceSnapshotDigest || !goalDag.sourceSnapshotDigest
    || snapshotScope.organizationId !== goalDagScope.organizationId
    || snapshotScope.workspaceId !== goalDagScope.workspaceId
    || snapshotScope.sessionId !== goalDagScope.sessionId
    || snapshotScope.goalId !== goalDagScope.goalId
    || snapshotScope.goalVersionId !== goalDagScope.goalVersionId
    || snapshotScope.repositoryId !== goalDagScope.repositoryId
    || snapshotScope.repositoryBindingId !== goalDagScope.repositoryBindingId
    || snapshotScope.authorityRevision !== goalDagScope.authorityRevision
    || snapshotScope.jobId !== goalDagScope.jobId
    || snapshotScope.executionRunId !== goalDagScope.executionRunId) {
    return new Set();
  }
  const blockedCloudVerifierLanes = new Set(goalDag.lanes
    .filter(lane => lane.mode === "VERIFIER")
    .map(lane => lane.laneId));
  const resolved = new Set<string>();
  for (const elimination of goalDag.evidenceReuseEliminations) {
    const matchingEvidence = snapshot.evidence.filter(item =>
      item.obligationId === elimination.obligationId
      && item.laneId === `verifier:${elimination.obligationId}`
      && item.claimId === elimination.contractClaimId
      && isReusableCandidateEvidenceForTerminal(item, input.candidateContentDigest, goalDagScope.terminalProofDigest,
        Math.max(Date.parse(snapshot.readbackAt), input.observedAt ?? Date.now()))
      && item.evidenceId === elimination.evidenceItemId
      && item.payloadDigest.toLowerCase() === elimination.evidenceDigest.toLowerCase()
      && item.applicabilityDigest.toLowerCase() === elimination.applicabilityDigest.toLowerCase());
    if (matchingEvidence.length === 1 && !blockedCloudVerifierLanes.has(`verifier:${elimination.obligationId}`)) {
      resolved.add(elimination.obligationId);
    }
  }
  return resolved;
}

export function reevaluateContinuationWithCloudVerifiedPostWriteReuseV1(input: {
  readonly continuation: ContinuationRunResult;
  readonly coordinatorInput: ContinuationCoordinatorInput;
  readonly obligationIds: ReadonlySet<string>;
  readonly now?: Date;
}): ContinuationRunResult {
  if (input.obligationIds.size === 0) return input.continuation;
  const resolvedLaneIds = new Set([...input.obligationIds].map(id => `verifier:${id}`));
  const lanes = input.continuation.lanes.map(lane => lane.mode === "VERIFIER" && resolvedLaneIds.has(lane.laneId)
    ? { ...lane, status: "PASS" as const }
    : lane);
  const reusedVerifierResults = [...resolvedLaneIds].map(laneId => ({
    laneId,
    status: "PASS" as const,
    reason: "CLOUD_VERIFIED_EVIDENCE_REUSE",
  }));
  const criteria = input.coordinatorInput.criteria?.map(criterion => input.obligationIds.has(criterion.criterionId)
    ? { ...criterion, status: "PASS" as const }
    : criterion);
  const now = input.now ?? new Date();
  const after = evaluateContinuation({
    ...input.coordinatorInput,
    lanes,
    ...(criteria ? { criteria } : {}),
  }, now);
  const checkpoint = input.continuation.checkpoint
    ? {
      ...input.continuation.checkpoint,
      lanes,
      ...(criteria ? { criteria } : {}),
      lastOutcome: after.outcome,
      updatedAt: now.toISOString(),
    }
    : null;
  return {
    ...input.continuation,
    lanes,
    results: [...input.continuation.results, ...reusedVerifierResults],
    after,
    checkpoint,
  };
}

// One shared budget for the two read-only calls, capped at the V2 owner
// protocol's maximum request lifetime. Each socket exchange retains its own timeout.
const POST_WRITE_READBACK_WINDOW_MS = 30_000;

export async function readCandidateIntegrityReadbackWithRetryV1<T>(
  operation: () => Promise<T>,
  deadlineMs: number,
  readNow: () => number = Date.now,
): Promise<T | null> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (!Number.isFinite(deadlineMs) || !(readNow() < deadlineMs)) return null;
    try {
      const value = await waitForCandidateOperationUntilV1(operation, deadlineMs - readNow());
      if (value === null) return null;
      return readNow() < deadlineMs ? value : null;
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error
        ? String((error as { code: unknown }).code)
        : error instanceof Error ? error.message.split(":", 1)[0] ?? "" : "";
      const retryable = code === "OWNER_NOT_READY" || code === "REQUEST_TIMEOUT";
      const remainingMs = deadlineMs - readNow();
      if (!retryable || attempt === 2 || remainingMs <= 0) return null;
      await new Promise(resolve => setTimeout(resolve, Math.min(100, remainingMs)));
    }
  }
  return null;
}

/** Bound the caller's wait even if a socket operation outlives the shared
 * observation budget. A timed-out scheduling request is never sent again. */
async function waitForCandidateOperationUntilV1<T>(operation: () => Promise<T>, remainingMs: number): Promise<T | null> {
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation(),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), remainingMs); }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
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

function compactGoalProgressIdentifierV1(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 4096
    || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new Error("TRUSTED_CONTINUATION_GOAL_PROGRESS_SOURCE_INVALID");
  }
  if (value.length <= 64 && /^[A-Za-z0-9._:/-]+$/u.test(value)) return value;
  return `sha256:${createHash("sha256").update(value, "utf8").digest("hex")}`;
}

function goalProgressStateTokenV1(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Z][A-Z0-9_]{0,63}$/u.test(value)) {
    throw new Error("TRUSTED_CONTINUATION_GOAL_PROGRESS_STATE_INVALID");
  }
  return value;
}

function goalProgressDigestV1(value: unknown): string {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/iu.test(value)) {
    throw new Error("TRUSTED_CONTINUATION_GOAL_PROGRESS_DIGEST_INVALID");
  }
  return value.toLowerCase();
}

function boundedGoalProgressIdsV1(values: readonly string[], limit: number): {
  readonly values: readonly string[];
  readonly truncated: boolean;
} {
  if (!Array.isArray(values) || values.some(value => typeof value !== "string")) {
    throw new Error("TRUSTED_CONTINUATION_GOAL_PROGRESS_IDS_INVALID");
  }
  const normalized = [...new Set(values.map(compactGoalProgressIdentifierV1))].sort();
  return {
    values: Object.freeze(normalized.slice(0, limit)),
    truncated: normalized.length > limit,
  };
}

function createTrustedGoalProgressPromptContextV1(input: {
  readonly compilerInput: GoalContinuationDagCompilerInput;
  readonly compilerInputDigest: string;
  readonly lanes: readonly ContinuationLane[];
  readonly lease: ExecuteTrustedDirectiveV2Input["admissionBinding"]["writerLease"];
}): TrustedGoalProgressPromptContextV1 {
  const { compilerInput, compilerInputDigest, lease } = input;
  const source = compilerInput.sourceReadbackV1;
  if (!source || !/^[a-f0-9]{64}$/iu.test(compilerInputDigest)) {
    throw new Error("TRUSTED_CONTINUATION_GOAL_PROGRESS_SOURCE_NOT_PROVEN");
  }

  const coverage = compilerInput.coverage;
  const unresolvedRequiredClaimIds = boundedGoalProgressIdsV1(coverage.unresolvedRequiredClaimIds, 8);
  const conflictedRequiredClaimIds = boundedGoalProgressIdsV1(coverage.conflictedRequiredClaimIds, 8);
  const unresolvedObligationIds = boundedGoalProgressIdsV1(coverage.unresolvedObligationIds, 8);
  const conflictedCriticalClaimIds = boundedGoalProgressIdsV1(coverage.conflictedCriticalClaimIds, 8);
  const sortedLanes = [...input.lanes].sort((left, right) => left.laneId.localeCompare(right.laneId));
  const lanes = sortedLanes.slice(0, 12).map(lane => {
    const dependencies = boundedGoalProgressIdsV1(lane.dependencies, 3);
    return Object.freeze({
      laneId: compactGoalProgressIdentifierV1(lane.laneId),
      mode: goalProgressStateTokenV1(lane.mode),
      status: goalProgressStateTokenV1(lane.status),
      dependencies: dependencies.values,
      repairable: typeof lane.repairable === "boolean" ? lane.repairable : null,
      materialGate: typeof lane.materialGate === "boolean" ? lane.materialGate : null,
      dependenciesTruncated: dependencies.truncated,
    });
  });
  const evidenceRows = [...compilerInput.obligationEvidence]
    .sort((left, right) => left.obligationId.localeCompare(right.obligationId)
      || left.contractClaimId.localeCompare(right.contractClaimId)
      || left.verificationId.localeCompare(right.verificationId));
  const evidence = evidenceRows.slice(0, 8).map(row => {
    const safeReasons = row.applicability.reasons
      .filter(reason => typeof reason === "string" && /^[A-Z][A-Z0-9_]{0,63}$/u.test(reason))
      .sort();
    return Object.freeze({
      obligationId: compactGoalProgressIdentifierV1(row.obligationId),
      contractClaimId: compactGoalProgressIdentifierV1(row.contractClaimId),
      persistedClaimId: compactGoalProgressIdentifierV1(row.persistedClaimId),
      evidenceItemId: compactGoalProgressIdentifierV1(row.evidenceItemId),
      evidenceDigest: goalProgressDigestV1(row.evidenceDigest),
      verificationId: compactGoalProgressIdentifierV1(row.verificationId),
      verificationClaimId: compactGoalProgressIdentifierV1(row.verificationClaimId),
      verificationDigest: goalProgressDigestV1(row.verificationDigest),
      applicability: goalProgressStateTokenV1(row.applicability.applicability),
      applicabilityDigest: goalProgressDigestV1(row.applicability.contentDigest),
      latestForClaim: row.latestForClaim,
      reasons: Object.freeze(safeReasons.slice(0, 4)),
      reasonsTruncated: safeReasons.length > 4 || safeReasons.length !== row.applicability.reasons.length,
    });
  });
  const body: TrustedGoalProgressPromptContextV1["body"] = Object.freeze({
    identity: Object.freeze({
      ownerContextDigest: createHash("sha256").update(canonicalJson({
        organizationId: source.organizationId,
        workspaceId: source.workspaceId,
        sessionId: source.sessionId,
        deviceId: source.deviceId,
        goalId: source.goalId,
        goalVersionId: source.goalVersionId,
        goalVersionDigest: source.goalVersionDigest.toLowerCase(),
        repositoryId: source.repositoryId,
        repositoryBindingId: source.repositoryBindingId,
        expectedHead: compilerInput.repositoryIdentity.expectedHead.toLowerCase(),
        scopeDigest: lease.scopeDigest.toLowerCase(),
        jobId: source.executionJobId,
        executionRunId: source.executionRunId,
        authorityRevision: source.authorityRevision,
      }), "utf8").digest("hex"),
      goalId: source.goalId,
      goalVersionId: source.goalVersionId,
      goalVersionDigest: goalProgressDigestV1(source.goalVersionDigest),
      repositoryId: source.repositoryId,
      repositoryBindingId: source.repositoryBindingId,
      expectedHead: compactGoalProgressIdentifierV1(compilerInput.repositoryIdentity.expectedHead),
      scopeDigest: goalProgressDigestV1(lease.scopeDigest),
      jobId: compactGoalProgressIdentifierV1(source.executionJobId),
      executionRunId: compactGoalProgressIdentifierV1(source.executionRunId),
      authorityRevision: source.authorityRevision,
    }),
    semanticRevision: compilerInput.coverageIdentity.semanticRevision,
    coverage: Object.freeze({
      coverageState: goalProgressStateTokenV1(coverage.coverageState),
      coverageNumerator: coverage.coverageNumerator,
      coverageDenominator: coverage.coverageDenominator,
      requiredObligationCount: coverage.requiredObligationCount,
      satisfiedObligationCount: coverage.satisfiedObligationCount,
      closureCoverageState: goalProgressStateTokenV1(coverage.closureCoverageState),
      unresolvedRequiredClaimIds: unresolvedRequiredClaimIds.values,
      conflictedRequiredClaimIds: conflictedRequiredClaimIds.values,
      unresolvedObligationIds: unresolvedObligationIds.values,
      conflictedCriticalClaimIds: conflictedCriticalClaimIds.values,
    }),
    lanes: Object.freeze(lanes.map(({ dependenciesTruncated: _dependenciesTruncated, ...lane }) => lane)),
    evidence: Object.freeze(evidence.map(({ reasonsTruncated: _reasonsTruncated, ...row }) => row)),
    truncation: Object.freeze({
      coverageIds: unresolvedRequiredClaimIds.truncated || conflictedRequiredClaimIds.truncated
        || unresolvedObligationIds.truncated || conflictedCriticalClaimIds.truncated,
      lanes: sortedLanes.length > 12,
      laneDependencies: lanes.some(lane => lane.dependenciesTruncated),
      evidence: evidenceRows.length > 8,
      evidenceReasons: evidence.some(row => row.reasonsTruncated),
    }),
  });
  const digestPayload = {
    contractVersion: 1 as const,
    source: "OWNER_CLOUD_GOAL_DAG_READBACK_V1" as const,
    sourceCompilerInputDigest: compilerInputDigest.toLowerCase(),
    body,
  };
  const bodyDigest = createHash("sha256").update(canonicalJson(digestPayload), "utf8").digest("hex");
  return Object.freeze({ ...digestPayload, bodyDigest });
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
  readonly readNow?: () => number;
  readonly now?: number;
}): Promise<TrustedDirectiveContinuationAttemptV1> {
  const fixedNow = input.now;
  const readNow = input.readNow ?? (fixedNow === undefined ? Date.now : () => fixedNow);
  const now = readNow();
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
        readNow,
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
 * and invoke the existing V2 mutation executor only for an exact READY Writer
 * or Cloud-authorized repairable REPAIR lane. Missing Verifier runners stay
 * blocked instead of being silently skipped.
 */
export async function executeTrustedGoalDagContinuationV1(input: {
  /** A previously corroborated terminal for this exact key forbids further mutation. */
  readonly terminalOnly?: boolean;
  readonly request: ExecuteTrustedDirectiveV2Input["request"];
  readonly ownerContext: TrustedDirectiveExecutionV2OwnerContext;
  readonly runtime?: ExecuteTrustedDirectiveV2Input["runtime"];
  readonly createRuntime?: ExecuteTrustedDirectiveV2Input["createRuntime"];
  readonly readSemanticProgressObservationV1?: (readback: SemanticProgressAttemptV1) => Promise<unknown | null>;
  readonly reportSemanticProgressAttemptV1?: (report: SemanticProgressAttemptV1) => void;
  /** Desktop-owned private persistent directory; missing keeps resume NOT_PROVEN. */
  readonly continuationCheckpointRoot?: string;
  readonly readNow?: () => number;
  readonly now?: number;
}): Promise<TrustedGoalDagContinuationResultV1> {
  const fixedNow = input.now;
  const readNow = input.readNow ?? (fixedNow === undefined ? Date.now : () => fixedNow);
  const now = readNow();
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
    || (boundary.executionClass !== "WRITER" && boundary.executionClass !== "REPAIR")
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
  const expectedJobId = admissionBinding.engineeringExecutionJobId;
  const readCandidateIntegrity = input.ownerContext.readCandidateIntegrityRunEvidenceReadback;
  if (!expectedJobId || !readCandidateIntegrity) return {
    state: "BLOCKED",
    proof: null,
    attemptId,
    laneId: null,
    continuation: null,
    blockers: Object.freeze(["CANDIDATE_INTEGRITY_TERMINAL_READBACK_UNAVAILABLE"]),
    evidenceRefs: Object.freeze([]),
  };
  const requestStart = Date.parse((input.request as { issuedAt?: string }).issuedAt ?? "");
  const requestExpiry = Date.parse((input.request as { expiresAt?: string }).expiresAt ?? "");
  const preflightReadback = await readCandidateIntegrityReadbackWithRetryV1(readCandidateIntegrity, requestExpiry, readNow);
  if (!preflightReadback) return {
    state: "BLOCKED",
    proof: null,
    attemptId,
    laneId: null,
    continuation: null,
    blockers: Object.freeze(["CANDIDATE_INTEGRITY_TERMINAL_READBACK_UNAVAILABLE"]),
    evidenceRefs: Object.freeze([]),
  };
  let priorTerminal: ReturnType<typeof exactPriorTerminalReadbackV1> = null;
  if (preflightReadback.state === "ABSENT") {
    if (input.terminalOnly) throw new Error("TRUSTED_CONTINUATION_PRIOR_TERMINAL_READBACK_IDENTITY_MISMATCH");
    const absentReadbackAt = Date.parse(preflightReadback.readbackAt);
    if (!Number.isFinite(absentReadbackAt) || absentReadbackAt < requestStart || absentReadbackAt > requestExpiry) {
      return {
        state: "BLOCKED",
        proof: null,
        attemptId,
        laneId: null,
        continuation: null,
        blockers: Object.freeze(["CANDIDATE_INTEGRITY_ABSENCE_READBACK_NOT_FRESH"]),
        evidenceRefs: Object.freeze([]),
      };
    }
  } else {
    priorTerminal = exactPriorTerminalReadbackV1({
      readback: preflightReadback,
      request: input.request,
      ownerContext: input.ownerContext,
      jobId: expectedJobId,
    });
  }
  const successorDispatch = successorLineage
    ? verifiedSuccessorDispatch({ lineage: successorLineage, compilerInput, compiled, ownerContext: input.ownerContext, now })
    : null;
  const mutationMode = successorDispatch ? "WRITER" : boundary.executionClass;
  const mutationLaneId = mutationMode === "REPAIR" ? "repair:goal" : "writer:goal";
  const sourceLanes = successorDispatch?.lanes ?? compiled.lanes.map(lane => lane.mode === mutationMode && lane.laneId === mutationLaneId
    && (lane.mode !== "REPAIR" || lane.repairable === true && lane.materialGate === false)
    ? lane
    : lane.mode === "READONLY" || lane.status === "PASS" ? lane : { ...lane, status: "BLOCKED" as const });
  const lanes = sourceLanes.map(lane => priorTerminal && lane.mode === mutationMode && lane.laneId === mutationLaneId
    ? { ...lane, status: mutationMode === "WRITER" ? "PASS" as const : "BLOCKED" as const }
    : lane);
  const semanticProgressSourceReadback = compilerInput.sourceReadbackV1;
  if (!semanticProgressSourceReadback) throw new Error("TRUSTED_CONTINUATION_DAG_READBACK_NOT_PROVEN");
  const progressExecutionRunIdV1 = expectedJobId
    && semanticProgressSourceReadback.organizationId === ownerBinding.organizationId
    && semanticProgressSourceReadback.workspaceId === ownerBinding.workspaceId
    && semanticProgressSourceReadback.sessionId === ownerBinding.sessionId
    && semanticProgressSourceReadback.deviceId === ownerBinding.deviceId
    && semanticProgressSourceReadback.goalId === intent.goalId
    && semanticProgressSourceReadback.goalVersionId === intent.goalVersionId
    && semanticProgressSourceReadback.goalVersionDigest.toLowerCase() === authority.goalVersionDigest.toLowerCase()
    && semanticProgressSourceReadback.repositoryId === ownerBinding.repositoryId
    && semanticProgressSourceReadback.repositoryBindingId === ownerBinding.goalRepoBindingId
    && semanticProgressSourceReadback.executionJobId === expectedJobId
    && semanticProgressSourceReadback.executionRunId === intent.executionRunId
    && semanticProgressSourceReadback.executionRunId === admissionBinding.writerLease.executionRunId
    && semanticProgressSourceReadback.writerLeaseId === admissionBinding.writerLease.leaseId
    && semanticProgressSourceReadback.authorityRevision === ownerBinding.authorityRevision
    ? admissionBinding.writerLease.executionRunId
    : undefined;
  const sourceReadback = compilerInput.sourceReadbackV1;
  if (!sourceReadback || sourceReadback.executionRunId !== admissionBinding.writerLease.executionRunId
    || sourceReadback.executionJobId !== expectedJobId
    || intent.scopeDigest.toLowerCase() !== admissionBinding.writerLease.scopeDigest.toLowerCase()) {
    throw new Error("TRUSTED_CONTINUATION_CHECKPOINT_RUN_BINDING_NOT_PROVEN");
  }
  const executionRunBindingV1: ContinuationExecutionRunBindingV1 = {
    contractVersion: 1,
    organizationId: ownerBinding.organizationId,
    workspaceId: ownerBinding.workspaceId,
    sessionId: ownerBinding.sessionId,
    deviceId: ownerBinding.deviceId,
    goalId: intent.goalId,
    goalVersionId: intent.goalVersionId,
    goalVersionDigest: authority.goalVersionDigest.toLowerCase(),
    repositoryId: ownerBinding.repositoryId,
    repositoryBindingId: ownerBinding.goalRepoBindingId,
    jobId: sourceReadback.executionJobId,
    executionRunId: sourceReadback.executionRunId,
    scopeDigest: admissionBinding.writerLease.scopeDigest.toLowerCase(),
    semanticRevision: compilerInput.coverageIdentity.semanticRevision,
    authorityRevision: ownerBinding.authorityRevision,
  };
  const mutationLane = lanes.find(lane => lane.laneId === mutationLaneId && lane.mode === mutationMode);
  const verifierBindings = readGoalExecutableVerifierBindingsV1(parseGoalContractV2Payload(compilerInput.contractPayload));
  const candidateIntegrityObligationIds = new Set((verifierBindings?.bindings ?? []).filter(binding =>
    binding.verification.verifierId === CANDIDATE_INTEGRITY_VERIFIER_V1.verifierId
    && binding.verification.verifierVersion === CANDIDATE_INTEGRITY_VERIFIER_V1.verifierVersion
    && binding.verification.verifierPolicyVersion === CANDIDATE_INTEGRITY_VERIFIER_V1.verifierPolicyVersion
  ).map(binding => binding.obligationId));
  // The writer's terminal receipt establishes the candidate first. Verifier
  // lanes remain pending until the Desktop returns a fresh Cloud receipt.
  const unavailableRunnerBlockers = compiled.lanes
    .filter(lane => lane.mode === "VERIFIER" && lane.status === "READY"
      || lane.mode === "REPAIR" && lane.status === "READY"
        && !(mutationLane?.mode === "REPAIR" && mutationLane.laneId === lane.laneId && mutationLane.repairable === true))
    .map(lane => `${lane.mode}_LANE_RUNNER_UNAVAILABLE:${lane.laneId}`);
  const lease = admissionBinding.writerLease;
  const validUntil = Math.min(
    Date.parse(ownerBinding.expiresAt),
    Date.parse(lease.expiresAt),
    Date.parse(capabilitySnapshot.expiresAt),
    Date.parse(input.request.expiresAt),
  );
  if (!Number.isFinite(validUntil) || validUntil <= readNow()) throw new Error("TRUSTED_CONTINUATION_AUTHORITY_EXPIRED");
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
  const proofHolder: { value: TurnTerminalProof | null; laneId: string | null; executionCount: number } = {
    value: null,
    laneId: null,
    executionCount: 0,
  };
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
    ...(progressExecutionRunIdV1 === undefined ? {} : { progressExecutionRunIdV1 }),
    executionRunBindingV1,
    criteria: authority.acceptanceCriteria.map(criterion => ({
      criterionId: criterion.criterionId,
      status: "PENDING",
      required: criterion.required,
      materialGate: false,
    })),
    accelerationNoNewEvidenceV1: {
      mode: "SHADOW",
      readProgressObservation: async (attempt: InformationGainAttemptV1) => {
        const candidateArtifactObservation = candidateArtifactInformationGainObservationV1({
          attempt,
          mutationLane,
          proof: proofHolder.value,
          proofLaneId: proofHolder.laneId,
          proofExecutionCount: proofHolder.executionCount,
          goalId: intent.goalId,
          repositoryId: ownerBinding.repositoryId,
          executionRunId: progressExecutionRunIdV1,
          authorityRevision: ownerBinding.authorityRevision,
        });
        const progressAttempt: SemanticProgressAttemptV1 = {
          scope: {
            organizationId: ownerBinding.organizationId,
            workspaceId: ownerBinding.workspaceId,
            sessionId: ownerBinding.sessionId,
            deviceId: ownerBinding.deviceId,
            goalId: intent.goalId,
            goalVersionId: intent.goalVersionId,
            goalVersionDigest: authority.goalVersionDigest,
            repositoryId: ownerBinding.repositoryId,
            repositoryBindingId: ownerBinding.goalRepoBindingId,
            jobId: semanticProgressSourceReadback.executionJobId,
            executionRunId: admissionBinding.writerLease.executionRunId,
            authorityRevision: ownerBinding.authorityRevision,
          },
          baselineSemanticRevision: compilerInput.coverageIdentity.semanticRevision,
          attempt,
        };
        if (candidateArtifactObservation) {
          try {
            input.reportSemanticProgressAttemptV1?.(progressAttempt);
          } catch {
            // Shadow history delivery must not discard an observed artifact.
          }
          return candidateArtifactObservation;
        }
        return input.readSemanticProgressObservationV1?.(progressAttempt) ?? null;
      },
    },
  };
  const readOnlyEvidenceRefSet = new Set<string>();
  const checkpointRoot = input.continuationCheckpointRoot ?? process.env.PLANLOOP_CONTINUATION_CHECKPOINT_ROOT;
  const checkpointStore = await createTrustedGoalDagCheckpointStoreV1(checkpointRoot, executionRunBindingV1);
  const continuationCoordinator = new ContinuationCoordinator(checkpointStore);
  const checkpointMutationReplayBlockedLaneIds = new Set<string>();
  const readOnlyCompletedLaneIds = new Set<string>();
  const laneRunner = async (lane: ContinuationLane): Promise<LaneRunResult> => {
    if (lane.mode === "READONLY") {
      const result = runCloudGoalClaimGraphReadonlyLane({ lane, compilerInput, payloadDigest: compilerInputDigest });
      readOnlyEvidenceRefSet.add(result.evidenceRef);
      readOnlyCompletedLaneIds.add(result.laneId);
      return { laneId: result.laneId, status: result.status, reason: result.reason };
    }
    if (!mutationLane || lane.laneId !== mutationLane.laneId || lane.mode !== mutationLane.mode
      || (lane.mode !== "WRITER" && lane.mode !== "REPAIR")
      || (lane.mode === "REPAIR" && (lane.repairable !== true
        || lane.materialGate !== false
        || !lane.requiredCapabilities?.includes("AUTO_REPAIR")
        || !authorityConstraints.allowedCapabilities.includes("AUTO_REPAIR")))
      || lane.scope.length !== intent.requestedPaths.length
      || lane.scope.some((path, index) => path !== intent.requestedPaths[index])) {
      throw new Error("TRUSTED_CONTINUATION_LANE_RUNNER_UNAVAILABLE");
    }
    const promptLanes = lanes.map(current => readOnlyCompletedLaneIds.has(current.laneId)
      ? { ...current, status: "PASS" as const }
      : current);
    const trustedGoalProgressPromptContextV1 = createTrustedGoalProgressPromptContextV1({
      compilerInput,
      compilerInputDigest,
      lanes: promptLanes,
      lease,
    });
    const proof = await executeTrustedDirectiveV2({
      ...(input.runtime ? { runtime: input.runtime } : {}),
      ...(input.createRuntime ? { createRuntime: input.createRuntime } : {}),
      ...input.ownerContext,
      trustedGoalProgressPromptContextV1,
      request: input.request,
      readNow,
    });
    proofHolder.value = proof;
    proofHolder.laneId = lane.laneId;
    proofHolder.executionCount += 1;
    return {
      laneId: lane.laneId,
      status: proof.status === "completed" ? "PASS" : "FAIL",
      ...(proof.status === "completed" ? {} : { reason: `CODEX_TERMINAL_${proof.status.toUpperCase()}` }),
    };
  };
  const savedCheckpoint = checkpointStore ? await checkpointStore.read() : null;
  let continuation: ContinuationRunResult;
  if (savedCheckpoint) {
    if (!savedCheckpoint.executionRunBindingV1) {
      throw new Error("TRUSTED_CONTINUATION_CHECKPOINT_RUN_BINDING_MISSING");
    }
    const mutationSettled = savedCheckpoint.mutationSettled === true
      || savedCheckpoint.lanes.some(lane => (lane.mode === "WRITER" || lane.mode === "REPAIR")
        && (lane.status === "PASS" || lane.status === "FAIL"));
    const freshLanes = coordinatorInput.lanes.map(lane => {
      // Fresh external state can unblock prerequisites, but it cannot prove
      // that a previous same-Run mutation was reconciled. The exact terminal
      // readback above is the only signal that can mark that lane settled.
      if (lane.status === "READY" && (lane.mode === "WRITER" || lane.mode === "REPAIR") && mutationSettled) {
        checkpointMutationReplayBlockedLaneIds.add(lane.laneId);
        return { ...lane, status: "BLOCKED" as const };
      }
      return lane;
    });
    const resumableCheckpoint = {
      ...savedCheckpoint,
      ...(mutationSettled ? { mutationSettled: true as const } : {}),
      lanes: freshLanes,
      criteria: coordinatorInput.criteria ?? [],
      materialAuthorization: coordinatorInput.materialAuthorization ?? null,
      executionResilience: coordinatorInput.executionResilience ?? null,
      executorEvidence: coordinatorInput.executorEvidence ?? null,
    };
    continuation = await continuationCoordinator.resumeFromCheckpoint(
      resumableCheckpoint,
      coordinatorInput.authority,
      coordinatorInput.request,
      laneRunner,
      new Date(readNow()),
      () => coordinatorInput.accelerationNoNewEvidenceV1 as ContinuationCoordinatorInput["accelerationNoNewEvidenceV1"],
      executionRunBindingV1,
      progressExecutionRunIdV1,
    );
  } else {
    continuation = await continuationCoordinator.runUntilStop(
      coordinatorInput,
      laneRunner,
      new Date(readNow()),
      Math.min(256, Math.max(1, lanes.length + 1)),
    );
  }
  const proof = proofHolder.value;
  const runReadbackBlockers: string[] = [];
  let readbackResolvedObligationIds = new Set<string>();
  let candidateIntegrityShadowEvidenceSourceRefsV1: readonly string[] = [];
  let candidateIntegrityShadowStateSourceRefsV1: readonly string[] = [];
  let candidateIntegrityShadowEvidenceObservedAtV1: string | undefined;
  let terminalReadbackConfirmedV1 = false;
  let continuationAfterReadback = continuation;
  let pmAcceptanceReadback: TrustedGoalDagContinuationResultV1["pmAcceptanceReadback"];
  // executeTrustedDirectiveV2 returns only after terminal persistence. A new
  // observation window for that mutation cannot renew dispatch or replay.
  const completedMutation = preflightReadback.state === "ABSENT"
    && proof?.status === "completed" && proof.terminalEvidence !== undefined
    && proofHolder.executionCount === 1 && proofHolder.laneId === mutationLaneId;
  const readbackStart = completedMutation ? readNow() : requestStart;
  const readbackDeadline = completedMutation ? readbackStart + POST_WRITE_READBACK_WINDOW_MS : requestExpiry;
  const withinReadbackWindow = (timestamp: string) => {
    const observedAt = Date.parse(timestamp);
    return observedAt >= readbackStart && observedAt < readbackDeadline;
  };
  // Read the existing PM decision before waiting for Candidate Integrity.
  if ((completedMutation || priorTerminal !== null) && input.ownerContext.readPmAcceptanceReadback) {
    try {
      const readback = await readCandidateIntegrityReadbackWithRetryV1(
        input.ownerContext.readPmAcceptanceReadback,
        readbackDeadline,
        readNow,
      );
      if (!readback || (completedMutation && !withinReadbackWindow(readback.readbackAt))) {
        throw new Error("PM_ACCEPTANCE_READBACK_UNAVAILABLE");
      }
      pmAcceptanceReadback = readback.state === "ABSENT"
        ? { state: "ABSENT", readbackAt: readback.readbackAt }
        : {
          state: "RECORDED",
          readbackAt: readback.readbackAt,
          decision: readback.acceptance.decision,
          acceptedClaimCeiling: readback.acceptance.acceptedClaimCeiling,
          acceptanceId: readback.acceptance.id,
          decisionDigest: readback.acceptance.decisionDigest,
        };
      readOnlyEvidenceRefSet.add(`pm-acceptance-readback-${computePayloadDigest(readback)}`);
      if (readback.state === "ABSENT") runReadbackBlockers.push("PM_ACCEPTANCE_READBACK_ABSENT");
      else if (readback.acceptance.decision === "NOT_ACCEPTED") runReadbackBlockers.push("PM_ACCEPTANCE_NOT_ACCEPTED");
    } catch {
      pmAcceptanceReadback = { state: "UNAVAILABLE" };
      runReadbackBlockers.push("PM_ACCEPTANCE_READBACK_UNAVAILABLE");
    }
  }
  if (completedMutation || priorTerminal !== null) {
    try {
      const expectedCandidate = proof?.candidateContentDigest?.toLowerCase() ?? priorTerminal?.candidateContentDigest;
      const needsCandidateVerifier = expectedCandidate !== undefined
        && authorityConstraints.allowedCapabilities.includes("INDEPENDENT_VERIFIER")
        && authorityConstraints.allowedCapabilities.includes("LOCAL_REPO_READONLY")
        && compiled.lanes.some(lane => lane.mode === "VERIFIER" && lane.status === "READY"
          && [...candidateIntegrityObligationIds].some(id => lane.laneId === `verifier:${id}`));
      let readback: ExecutionOwnerV2CandidateIntegrityReadbackV1 | null = null;
      const scheduledCandidateVerification = Boolean(needsCandidateVerifier
        && input.ownerContext.verifyCandidateIntegrity && readNow() < readbackDeadline);
      if (scheduledCandidateVerification && input.ownerContext.verifyCandidateIntegrity) {
        // Scheduling is a side effect. Issue it once for this attempt, then
        // use the read-only operation for any further observation.
        try {
          const verified = await waitForCandidateOperationUntilV1(input.ownerContext.verifyCandidateIntegrity, readbackDeadline - readNow());
          if (verified && readNow() < readbackDeadline && verified.state === "RECORDED") readback = verified;
        } catch { /* A queued verifier may still finish; observe its receipt below. */ }
        // A queued verifier can outlive the socket request. Poll only the
        // readback, and never reuse the pre-scheduling terminal snapshot.
        const monotonicDeadline = performance.now() + Math.max(0, readbackDeadline - readNow());
        const hasSelectedEvidence = (value: ExecutionOwnerV2CandidateIntegrityReadbackV1): boolean => {
          if (value.state !== "RECORDED") return false;
          const dag = value.postWriteGoalDagReevaluationV1;
          const snapshot = value.candidateIntegrityRunEvidenceReadbackV1;
          // Return mismatched identities to the normal rejection path.
          if (snapshot.scope.jobId !== expectedJobId
            || snapshot.scope.executionRunId !== admissionBinding.writerLease.executionRunId
            || snapshot.evidence.some(item => item.candidateContentDigest.toLowerCase() !== expectedCandidate)) return true;
          if (!dag || dag.state !== "COMPILED") return false;
          return [...candidateIntegrityObligationIds].every(id => snapshot.evidence.some(item =>
            item.obligationId === id && isReusableCandidateEvidenceForTerminal(item, expectedCandidate!, dag.scope.terminalProofDigest, readNow())));
        };
        while ((!readback || !hasSelectedEvidence(readback)) && readNow() < readbackDeadline
          && performance.now() < monotonicDeadline) {
          const fresh = await readCandidateIntegrityReadbackWithRetryV1(readCandidateIntegrity, readbackDeadline, readNow);
          if (fresh) readback = fresh;
          if (readback && hasSelectedEvidence(readback)) break;
          const remaining = Math.min(readbackDeadline - readNow(), monotonicDeadline - performance.now());
          if (remaining > 0) await new Promise(resolve => setTimeout(resolve, Math.min(500, remaining)));
        }
      }
      if (!scheduledCandidateVerification) {
        readback ??= priorTerminal?.readback ?? await readCandidateIntegrityReadbackWithRetryV1(
          readCandidateIntegrity, readbackDeadline, readNow,
        );
      }
      if (!readback) throw new Error("CANDIDATE_INTEGRITY_RUN_READBACK_UNAVAILABLE");
      if (readback.state === "ABSENT") {
        if (!withinReadbackWindow(readback.readbackAt)) throw new Error("CANDIDATE_INTEGRITY_RUN_READBACK_UNAVAILABLE");
        runReadbackBlockers.push("CANDIDATE_INTEGRITY_TERMINAL_READBACK_ABSENT");
        throw new Error("CANDIDATE_INTEGRITY_TERMINAL_READBACK_ABSENT");
      }
      const snapshot = readback.candidateIntegrityRunEvidenceReadbackV1;
      const goalDag = readback.postWriteGoalDagReevaluationV1;
      if (completedMutation && (!withinReadbackWindow(snapshot.readbackAt)
        || (goalDag && !withinReadbackWindow(goalDag.readbackAt)))) {
        throw new Error("CANDIDATE_INTEGRITY_RUN_READBACK_UNAVAILABLE");
      }
      // A late observation cannot enable same-request retries or establish
      // ACC-2 causality, even if an owner returns an earlier timestamp.
      const inDispatchWindow = completedMutation && readNow() < requestExpiry;
      if (inDispatchWindow && proof?.candidateContentDigest) {
        try {
          const exactTerminal = exactPriorTerminalReadbackV1({
            readback,
            request: input.request,
            ownerContext: input.ownerContext,
            jobId: expectedJobId,
          });
          terminalReadbackConfirmedV1 = exactTerminal !== null
            && exactTerminal.candidateContentDigest === proof.candidateContentDigest.toLowerCase();
        } catch {
          // Missing exact terminal corroboration keeps retry disabled but does
          // not discard the separate bounded post-write evidence readback.
          terminalReadbackConfirmedV1 = false;
        }
      }
      const scope = snapshot.scope;
      const expectedCandidateDigest = proof?.candidateContentDigest?.toLowerCase() ?? priorTerminal?.candidateContentDigest;
      const exactRun = Boolean(expectedJobId && expectedCandidateDigest)
        && scope.organizationId === ownerBinding.organizationId
        && scope.workspaceId === ownerBinding.workspaceId
        && scope.sessionId === ownerBinding.sessionId
        && scope.goalId === intent.goalId
        && scope.goalVersionId === intent.goalVersionId
        && scope.repositoryId === ownerBinding.repositoryId
        && scope.repositoryBindingId === ownerBinding.goalRepoBindingId
        && scope.authorityRevision === ownerBinding.authorityRevision
        && scope.jobId === expectedJobId
        && scope.executionRunId === admissionBinding.writerLease.executionRunId;
      const evidenceMatchesCandidate = snapshot.evidence.every(item =>
        item.candidateContentDigest.toLowerCase() === expectedCandidateDigest);
      const provenRunReadback = exactRun && snapshot.state === "PROVEN_COMPLETE"
        && Boolean(snapshot.sourceSnapshotDigest) && evidenceMatchesCandidate;
      if (!provenRunReadback) {
        runReadbackBlockers.push("CANDIDATE_INTEGRITY_RUN_READBACK_NOT_PROVEN");
      } else {
        readOnlyEvidenceRefSet.add(`candidate-integrity-run-snapshot-${snapshot.sourceSnapshotDigest}`);
      }
      const goalDagScope = goalDag?.scope;
      const exactGoalDag = Boolean(goalDagScope && expectedJobId && expectedCandidateDigest)
        && goalDagScope?.organizationId === ownerBinding.organizationId
        && goalDagScope?.workspaceId === ownerBinding.workspaceId
        && goalDagScope?.sessionId === ownerBinding.sessionId
        && goalDagScope?.deviceId === ownerBinding.deviceId
        && goalDagScope?.goalId === intent.goalId
        && goalDagScope?.goalVersionId === intent.goalVersionId
        && goalDag?.goalVersionDigest.toLowerCase() === authority.goalVersionDigest.toLowerCase()
        && goalDagScope?.repositoryId === ownerBinding.repositoryId
        && goalDagScope?.repositoryBindingId === ownerBinding.goalRepoBindingId
        && goalDagScope?.authorityRevision === ownerBinding.authorityRevision
        && goalDagScope?.jobId === expectedJobId
        && goalDagScope?.executionRunId === admissionBinding.writerLease.executionRunId
        && goalDagScope?.writerLeaseId === admissionBinding.writerLease.leaseId
        && goalDagScope?.writerEpoch === admissionBinding.writerLease.epoch
        && goalDagScope?.writerFencingToken === admissionBinding.writerLease.fencingToken
        && goalDagScope?.candidateContentDigest.toLowerCase() === expectedCandidateDigest;
      if (inDispatchWindow && preflightReadback.state === "ABSENT" && provenRunReadback && exactGoalDag && goalDag
        && goalDag.goalVersionDigest.toLowerCase() === authority.goalVersionDigest.toLowerCase()) {
        const absentAt = Date.parse(preflightReadback.readbackAt);
        const evidenceReadAt = Date.parse(snapshot.readbackAt);
        const dagReadAt = Date.parse(goalDag.readbackAt);
        // A complete Run evidence readback can establish a new receipt while
        // the DAG is unavailable. Only lane reevaluation establishes NEW_STATE.
        if (goalDag.executionAuthority === "NONE"
          && evidenceReadAt >= absentAt && evidenceReadAt <= requestExpiry
          && dagReadAt >= absentAt && dagReadAt <= requestExpiry) {
          candidateIntegrityShadowEvidenceSourceRefsV1 = snapshot.evidence
            .filter(item => isReusableCandidateEvidenceForTerminal(item, goalDag.scope.candidateContentDigest, goalDag.scope.terminalProofDigest, readNow())
              && Date.parse(item.cloudAcceptedAt) >= absentAt && Date.parse(item.cloudAcceptedAt) <= evidenceReadAt
              && Date.parse(item.freshnessExpiresAt) > evidenceReadAt)
            .map(item => `candidate-integrity-evidence-${item.evidenceId}-${item.payloadDigest.toLowerCase()}`);
          candidateIntegrityShadowEvidenceObservedAtV1 = snapshot.readbackAt;
        }
      }
      if (!exactGoalDag || goalDag?.state !== "COMPILED" || !goalDag.sourceSnapshotDigest) {
        runReadbackBlockers.push("POST_WRITE_GOAL_DAG_REEVALUATION_NOT_PROVEN");
      } else {
        readOnlyEvidenceRefSet.add(`post-write-goal-dag-snapshot-${goalDag.sourceSnapshotDigest}`);
        if (provenRunReadback) {
          readbackResolvedObligationIds = new Set(verifiedPostWriteCandidateIntegrityObligationIdsV1({
            snapshot,
            goalDag,
            candidateContentDigest: expectedCandidateDigest!,
            observedAt: readNow(),
          }));
          if (readbackResolvedObligationIds.size > 0) {
            candidateIntegrityShadowStateSourceRefsV1 = Object.freeze([`post-write-goal-dag-${goalDag.sourceSnapshotDigest}`]);
          }
        }
      }
    } catch {
      if (!runReadbackBlockers.includes("CANDIDATE_INTEGRITY_TERMINAL_READBACK_ABSENT")) {
        runReadbackBlockers.push("CANDIDATE_INTEGRITY_RUN_READBACK_UNAVAILABLE");
      }
    }
  }
  if (readbackResolvedObligationIds.size > 0) {
    continuationAfterReadback = reevaluateContinuationWithCloudVerifiedPostWriteReuseV1({
      continuation,
      coordinatorInput,
      obligationIds: readbackResolvedObligationIds,
    });
  }
  if (!priorTerminal && preflightReadback.state === "ABSENT" && proof?.status === "completed"
    && proofHolder.executionCount === 1 && proofHolder.laneId === mutationLane?.laneId
    && mutationLane && progressExecutionRunIdV1 === admissionBinding.writerLease.executionRunId
    && proof.candidateContentDigest && candidateIntegrityShadowEvidenceSourceRefsV1.length > 0
    && candidateIntegrityShadowEvidenceObservedAtV1) {
    const shadow = continuationAfterReadback.accelerationNoNewEvidenceV1;
    const attempt = shadow?.observations.find(row => row.attempt.laneId === mutationLane.laneId
      && row.attempt.strategyId === mutationLane.semanticStrategyIdV1
      && row.attempt.goalId === intent.goalId
      && row.attempt.repositoryId === ownerBinding.repositoryId
      && row.attempt.executionRunId === progressExecutionRunIdV1
      && row.attempt.authorityRevision === ownerBinding.authorityRevision)?.attempt;
    const verifierStateChanged = [...readbackResolvedObligationIds].some(obligationId => {
      const laneId = `verifier:${obligationId}`;
      const before = continuation.lanes.find(lane => lane.mode === "VERIFIER" && lane.laneId === laneId);
      const after = continuationAfterReadback.lanes.find(lane => lane.mode === "VERIFIER" && lane.laneId === laneId);
      return before !== undefined && before.status !== "PASS" && after?.status === "PASS";
    });
    if (shadow && attempt) {
      const enrichedShadow = enrichNoNewEvidenceShadowWithCloudCandidateEvidenceV1(shadow, {
        attempt,
        candidateContentDigest: proof.candidateContentDigest.toLowerCase(),
        evidenceSourceRefs: candidateIntegrityShadowEvidenceSourceRefsV1,
        ...(verifierStateChanged ? { stateSourceRefs: candidateIntegrityShadowStateSourceRefsV1 } : {}),
        observedAt: candidateIntegrityShadowEvidenceObservedAtV1,
      });
      if (enrichedShadow) continuationAfterReadback = {
        ...continuationAfterReadback,
        accelerationNoNewEvidenceV1: enrichedShadow,
      };
    }
  }
  const unresolvedRunnerBlockers = unavailableRunnerBlockers.filter(blocker => {
    const match = /^VERIFIER_LANE_RUNNER_UNAVAILABLE:verifier:(.+)$/u.exec(blocker);
    return !match || !readbackResolvedObligationIds.has(match[1]!);
  });
  const readOnlyEvidenceRefs = Object.freeze([...readOnlyEvidenceRefSet].sort());
  const blockers = Object.freeze([...new Set([
    ...unresolvedRunnerBlockers,
    ...[...checkpointMutationReplayBlockedLaneIds].map(laneId => `CHECKPOINT_MUTATION_REPLAY_NOT_RECONCILED:${laneId}`),
    ...runReadbackBlockers,
    ...(priorTerminal && mutationMode === "REPAIR" ? ["REPAIR_AFTER_TERMINAL_RUN_REQUIRES_SUCCESSOR_RUN"] : []),
    ...continuationAfterReadback.after.schedule.blockedLaneIds,
  ])].sort());
  if (priorTerminal) return {
    state: "BLOCKED",
    proof: null,
    attemptId,
    laneId: mutationLane?.laneId ?? null,
    continuation: continuationAfterReadback,
    blockers: Object.freeze([...new Set([...blockers, "PRIOR_TERMINAL_RUN_REEVALUATION_ONLY"])].sort()),
    evidenceRefs: readOnlyEvidenceRefs,
    resumeDispositionV1: "PRIOR_TERMINAL_READONLY",
    ...(pmAcceptanceReadback ? { pmAcceptanceReadback } : {}),
  };
  if (!proof) return {
    state: "BLOCKED",
    proof: null,
    attemptId,
    laneId: mutationLane?.laneId ?? null,
    continuation: continuationAfterReadback,
    blockers,
    evidenceRefs: readOnlyEvidenceRefs,
    ...(pmAcceptanceReadback ? { pmAcceptanceReadback } : {}),
  };
  return {
    state: "EXECUTED",
    ...(terminalReadbackConfirmedV1 ? { terminalReadbackConfirmedV1: true as const } : {}),
    proof,
    attemptId,
    laneId: mutationLane!.laneId,
    continuation: continuationAfterReadback,
    blockers,
    evidenceRefs: Object.freeze([...readOnlyEvidenceRefs, ...terminalEvidenceRefs(proof)]),
    ...(pmAcceptanceReadback ? { pmAcceptanceReadback } : {}),
  };
}
