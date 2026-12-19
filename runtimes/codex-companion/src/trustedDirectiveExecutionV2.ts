import { createHash } from "node:crypto";
import {
  admitExecutionRequest,
  assertLeaseUsable,
  canonicalJson,
  evaluateCapabilityPolicyV2,
  isRelativePathWithinAllowedPath,
  parseCompanionOwnerBinding,
  parseDirectiveRequestV2,
  parseExecutionAdmissionBinding,
  parseExecutionRequestAdmissionInput,
  canonicalGoalVersionBytes,
  parseGoalContractV2Payload,
  parseGoalContinuationSuccessorLineageV1,
  parseOrphanGoalContinuationLineageV2,
  goalContinuationOrphanAuthorizationDigestV2,
  goalContinuationSuccessorPlanDigestV1,
  readGoalContinuationOrphanAuthorizationFromGoalContractV2,
  type GoalContinuationDagCompilerInput,
  type GoalContinuationSuccessorLineageV1,
  type OrphanGoalContinuationLineageV2,
  requiredCapabilityForOperation,
  type CompanionOwnerBinding,
  type ExecutionOwnerV2CandidateIntegrityReadbackV1,
  type ExecutionOwnerV2PmAcceptanceReadbackV1,
  type ControlAuthoritySnapshotV2,
  type DirectiveRequestEnvelopeV2,
  type ExecutionAdmissionBinding,
  type ExecutionRequestAdmissionInput,
  type WriterLease,
} from "@planloop/shared-contracts";
import type { ManagedSourceMutationRuntime } from "./managedCompanionRuntime.js";
import type { ManagedExecutionRunBinding } from "./managedExecutionWorkspace.js";
import { managedRunWorktreeBranch } from "./isolatedWorkspace.js";
import type { TurnTerminalProof } from "./codexExecutionHost.js";
import type { CandidateBytesSnapshotV1 } from "./candidateBytesSnapshotV1.js";
import type { CandidateBytesSinkReceiptV1 } from "./candidateBytesEscrowSinkV1.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const SHA256 = /^[a-f0-9]{64}$/iu;

function sameVerifiedTerminalEvidence(
  saved: TurnTerminalProof["terminalEvidence"],
  current: TurnTerminalProof["terminalEvidence"],
): boolean {
  if (!saved || !current) return false;
  const left = saved.workspaceObservation;
  const right = current.workspaceObservation;
  const leftIdentity = left.workspaceIdentity;
  const rightIdentity = right.workspaceIdentity;
  return saved.canonicalHead.toLowerCase() === current.canonicalHead.toLowerCase()
    && JSON.stringify([...saved.changedPaths].sort()) === JSON.stringify([...current.changedPaths].sort())
    && left.branchRef === right.branchRef
    && left.worktreeStatusDigest === right.worktreeStatusDigest
    && left.worktreeState === right.worktreeState
    && left.indexState === right.indexState
    && left.currentHead.toLowerCase() === right.currentHead.toLowerCase()
    && (leftIdentity === null && rightIdentity === null
      || leftIdentity !== null && rightIdentity !== null
        && leftIdentity.pathDigest === rightIdentity.pathDigest
        && leftIdentity.device === rightIdentity.device
        && leftIdentity.inode === rightIdentity.inode);
}

/**
 * Cloud's verified V2 projection, held by the owner-side composition. This is
 * an in-process seam, not a wire authority contract. Callers must obtain it
 * from the authenticated Cloud projection and must never reconstruct it from
 * DirectiveRequestEnvelopeV2.
 */
export interface OwnerHeldTrustedExecutionIntentV2 {
  readonly organizationId: string;
  readonly workspaceId: string;
  readonly goalId: string;
  readonly goalVersionId: string;
  readonly planVersionId: string;
  readonly repositoryBindingId: string;
  readonly executionRunId: string;
  readonly writerLeaseId: string;
  readonly scopeApprovalId: string;
  readonly scopeDigest: string;
  readonly expectedHead: string;
  readonly approvedRelativePaths: readonly string[];
  readonly requestedPaths: readonly string[];
  readonly action: string;
  readonly operationClass: "SOURCE_MUTATION";
  readonly executionRequest: ExecutionRequestAdmissionInput;
  readonly continuationAuthority?: {
    readonly contractVersion: 1;
    readonly approvedByUserId: string;
    readonly approvedAt: string;
    readonly goalVersionId: string;
    readonly goalVersionDigest: string;
    readonly acceptanceCriteria: readonly { readonly criterionId: string; readonly required: boolean }[];
    readonly goalDagCompilerInput?: {
      readonly contractVersion: 1;
      readonly payloadDigest: string;
      readonly payloadBase64: string;
    };
    readonly successorLineageV1?: {
      readonly contractVersion: 1;
      readonly payloadDigest: string;
      readonly payloadBase64: string;
    };
    readonly orphanSuccessorLineageV2?: {
      readonly contractVersion: 1;
      readonly payloadDigest: string;
      readonly payloadBase64: string;
    };
  };
}

export interface DirectiveRequestV2Metadata {
  readonly messageId: string;
  readonly correlationId: string;
  readonly idempotencyKey: string;
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly timeoutMs: number;
}

export interface CompileDirectiveRequestV2Input extends DirectiveRequestV2Metadata {
  readonly intent: OwnerHeldTrustedExecutionIntentV2;
  readonly ownerBinding: CompanionOwnerBinding;
  readonly admissionBinding: ExecutionAdmissionBinding;
  readonly directive?: "EXECUTE" | "CONTINUE_CLOSEOUT";
  readonly now?: number;
}

function sameValues(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function readCanonicalEnvelope(input: { contractVersion: number; payloadDigest: string; payloadBase64: string }): unknown {
  const raw = Buffer.from(input.payloadBase64, "base64");
  if (input.contractVersion !== 1 || raw.length === 0 || raw.length > 1_048_576
    || raw.toString("base64") !== input.payloadBase64
    || createHash("sha256").update(raw).digest("hex") !== input.payloadDigest) {
    throw new Error("TRUSTED_SUCCESSOR_ENVELOPE_INVALID");
  }
  const text = raw.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(raw)) throw new Error("TRUSTED_SUCCESSOR_ENVELOPE_INVALID");
  const parsed: unknown = JSON.parse(text);
  if (canonicalJson(parsed) !== text) throw new Error("TRUSTED_SUCCESSOR_ENVELOPE_INVALID");
  return parsed;
}

/** Re-checks the Cloud owner projection and its embedded Compiler input. */
export function readTrustedSuccessorLineageV1(intent: OwnerHeldTrustedExecutionIntentV2): GoalContinuationSuccessorLineageV1 | null {
  const continuation = intent.continuationAuthority;
  if (!continuation) return null;
  const compilerInput = continuation.goalDagCompilerInput
    ? readCanonicalEnvelope(continuation.goalDagCompilerInput) as GoalContinuationDagCompilerInput & { successorV1?: unknown }
    : null;
  const compilerLineage = compilerInput?.successorV1 === undefined
    ? null : parseGoalContinuationSuccessorLineageV1(compilerInput.successorV1);
  const outerLineage = continuation.successorLineageV1
    ? parseGoalContinuationSuccessorLineageV1(readCanonicalEnvelope(continuation.successorLineageV1))
    : null;
  if (Boolean(compilerLineage) !== Boolean(outerLineage)
    || (compilerLineage && outerLineage && canonicalJson(compilerLineage) !== canonicalJson(outerLineage))) {
    throw new Error("TRUSTED_SUCCESSOR_LINEAGE_ENVELOPE_MISMATCH");
  }
  if (outerLineage) {
    if (!compilerInput || outerLineage.goalVersionId !== intent.goalVersionId
      || outerLineage.goalVersionDigest.toLowerCase() !== continuation.goalVersionDigest.toLowerCase()
      || outerLineage.successorIntentId !== compilerInput.boundary.intent.intentId
      || outerLineage.repositoryId.length === 0
      || outerLineage.repositoryBindingId !== intent.repositoryBindingId
      || outerLineage.executionScopeApprovalId !== intent.scopeApprovalId
      || outerLineage.scopeDigest !== intent.scopeDigest
      || outerLineage.predecessorRunId === intent.executionRunId) {
      throw new Error("TRUSTED_SUCCESSOR_LINEAGE_IDENTITY_MISMATCH");
    }
    const goalContract = parseGoalContractV2Payload(compilerInput.contractPayload);
    const calculatedDigest = createHash("sha256").update(canonicalGoalVersionBytes(goalContract, 2)).digest("hex");
    if (calculatedDigest !== outerLineage.goalVersionDigest.toLowerCase()) {
      throw new Error("TRUSTED_SUCCESSOR_GOAL_VERSION_MISMATCH");
    }
  }
  return outerLineage;
}

export function readTrustedOrphanSuccessorLineageV2(intent: OwnerHeldTrustedExecutionIntentV2): OrphanGoalContinuationLineageV2 | null {
  const continuation = intent.continuationAuthority;
  if (!continuation) return null;
  const compilerInput = continuation.goalDagCompilerInput
    ? readCanonicalEnvelope(continuation.goalDagCompilerInput) as GoalContinuationDagCompilerInput & { orphanSuccessorV2?: unknown }
    : null;
  const compilerLineage = compilerInput?.orphanSuccessorV2 === undefined
    ? null : parseOrphanGoalContinuationLineageV2(compilerInput.orphanSuccessorV2);
  const outerLineage = continuation.orphanSuccessorLineageV2
    ? parseOrphanGoalContinuationLineageV2(readCanonicalEnvelope(continuation.orphanSuccessorLineageV2))
    : null;
  if (Boolean(compilerLineage) !== Boolean(outerLineage)
    || (compilerLineage && outerLineage && canonicalJson(compilerLineage) !== canonicalJson(outerLineage))) {
    throw new Error("TRUSTED_ORPHAN_SUCCESSOR_LINEAGE_ENVELOPE_MISMATCH");
  }
  if (!outerLineage) return null;
  if (!compilerInput || outerLineage.goalVersionId !== intent.goalVersionId
    || outerLineage.goalVersionDigest.toLowerCase() !== continuation.goalVersionDigest.toLowerCase()
    || outerLineage.successorIntentId !== compilerInput.boundary.intent.intentId
    || outerLineage.successorBindingId !== intent.repositoryBindingId
    || outerLineage.executionScopeApprovalId !== intent.scopeApprovalId
    || outerLineage.scopeDigest !== intent.scopeDigest
    || outerLineage.predecessorBindingId === outerLineage.successorBindingId
    || outerLineage.predecessorRunId === intent.executionRunId
    || JSON.stringify([...new Set(outerLineage.dispatchPlan.flatMap(lane => lane.scope))].sort())
      !== JSON.stringify([...new Set(intent.requestedPaths)].sort())
    || goalContinuationSuccessorPlanDigestV1(outerLineage.dispatchPlan) !== outerLineage.dispatchPlanDigest) {
    throw new Error("TRUSTED_ORPHAN_SUCCESSOR_LINEAGE_IDENTITY_MISMATCH");
  }
  const contract = parseGoalContractV2Payload(compilerInput.contractPayload);
  const authorization = readGoalContinuationOrphanAuthorizationFromGoalContractV2(contract, 2);
  const digest = createHash("sha256").update(canonicalGoalVersionBytes(contract, 2)).digest("hex");
  if (digest !== outerLineage.goalVersionDigest.toLowerCase() || authorization.mode !== "SAME_GOAL_ORPHAN_DISPOSITION"
    || goalContinuationOrphanAuthorizationDigestV2(authorization) !== outerLineage.authorizationDigest
    || outerLineage.dispatchPlan.some(lane => lane.requiredCapabilities.some(capability => !authorization.allowedCapabilities.includes(capability)))) {
    throw new Error("TRUSTED_ORPHAN_SUCCESSOR_GOAL_VERSION_MISMATCH");
  }
  return outerLineage;
}

function assertOwnerAdmissionMatch(owner: CompanionOwnerBinding, admission: ExecutionAdmissionBinding): void {
  if (admission.ownerBindingId !== owner.bindingId
    || admission.organizationId !== owner.organizationId
    || admission.workspaceId !== owner.workspaceId
    || admission.sessionId !== owner.sessionId
    || admission.deviceId !== owner.deviceId
    || admission.repositoryId !== owner.repositoryId
    || admission.goalId !== owner.goalId
    || admission.goalVersionId !== owner.goalVersionId
    || admission.repositoryBindingId !== owner.goalRepoBindingId
    || admission.authorityRevision !== owner.authorityRevision) {
    throw new Error("TRUSTED_DIRECTIVE_OWNER_BINDING_MISMATCH");
  }
}

function assertVerifiedIntent(intent: OwnerHeldTrustedExecutionIntentV2): ExecutionRequestAdmissionInput {
  if (!intent || typeof intent !== "object" || intent.operationClass !== "SOURCE_MUTATION") {
    throw new Error("TRUSTED_DIRECTIVE_INTENT_REQUIRED");
  }
  const executionRequest = parseExecutionRequestAdmissionInput(intent.executionRequest);
  const recognized = admitExecutionRequest(executionRequest);
  if (recognized.executionRequest !== "YES"
    || recognized.decision !== "ADMITTED_TO_EXECUTION_LANE"
    || executionRequest.source !== "USER"
    || executionRequest.authority.kind !== "USER_DELEGATION"
    || executionRequest.authority.verified !== true
    || executionRequest.authority.authorityRef !== intent.scopeApprovalId
    || executionRequest.goal !== intent.goalId
    || executionRequest.action !== intent.action
    || !sameValues(executionRequest.scope, intent.requestedPaths)) {
    throw new Error("TRUSTED_DIRECTIVE_INTENT_UNVERIFIED");
  }
  if (intent.continuationAuthority !== undefined) {
    const continuation = intent.continuationAuthority;
    const approvedAt = typeof continuation.approvedAt === "string" ? Date.parse(continuation.approvedAt) : Number.NaN;
    if (continuation.contractVersion !== 1
      || !UUID.test(continuation.approvedByUserId)
      || continuation.goalVersionId !== intent.goalVersionId
      || !SHA256.test(continuation.goalVersionDigest)
      || !Number.isFinite(approvedAt)
      || !Array.isArray(continuation.acceptanceCriteria)
      || continuation.acceptanceCriteria.length > 256
      || continuation.acceptanceCriteria.some(row => !row
        || typeof row.criterionId !== "string"
        || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(row.criterionId)
        || typeof row.required !== "boolean")
      || new Set(continuation.acceptanceCriteria.map(row => row.criterionId)).size !== continuation.acceptanceCriteria.length) {
      throw new Error("TRUSTED_DIRECTIVE_CONTINUATION_AUTHORITY_INVALID");
    }
    if (continuation.goalDagCompilerInput !== undefined) {
      const envelope = continuation.goalDagCompilerInput;
      let raw: Buffer;
      let parsed: unknown;
      try {
        raw = Buffer.from(envelope.payloadBase64, "base64");
        if (raw.length === 0 || raw.length > 1_048_576 || raw.toString("base64") !== envelope.payloadBase64) {
          throw new Error("invalid base64");
        }
        parsed = JSON.parse(raw.toString("utf8")) as unknown;
      } catch {
        throw new Error("TRUSTED_DIRECTIVE_GOAL_DAG_INPUT_INVALID");
      }
      const payloadDigest = createHash("sha256").update(raw).digest("hex");
      if (envelope.contractVersion !== 1
        || !SHA256.test(envelope.payloadDigest)
        || payloadDigest !== envelope.payloadDigest
        || canonicalJson(parsed) !== raw.toString("utf8")) {
        throw new Error("TRUSTED_DIRECTIVE_GOAL_DAG_INPUT_INVALID");
      }
    }
    readTrustedSuccessorLineageV1(intent);
    readTrustedOrphanSuccessorLineageV2(intent);
  }
  return executionRequest;
}

function assertIntentLeaseMatch(intent: OwnerHeldTrustedExecutionIntentV2, lease: WriterLease): void {
  if (lease.executionRunId !== intent.executionRunId
    || lease.leaseId !== intent.writerLeaseId
    || lease.repositoryBindingId !== intent.repositoryBindingId
    || lease.scopeDigest !== intent.scopeDigest
    || lease.expectedHead !== intent.expectedHead
    || !sameValues(lease.allowedRelativePaths, intent.approvedRelativePaths)) {
    throw new Error("TRUSTED_DIRECTIVE_WRITER_LEASE_MISMATCH");
  }
  if (intent.requestedPaths.length === 0 || intent.requestedPaths.length > 64
    || intent.requestedPaths.some(path => !intent.approvedRelativePaths.some(approved => isRelativePathWithinAllowedPath(path, approved))
      || !lease.allowedRelativePaths.some(allowed => isRelativePathWithinAllowedPath(path, allowed)))) {
    throw new Error("TRUSTED_DIRECTIVE_SCOPE_EXPANSION_REQUIRED");
  }
}

/**
 * Compiles a Cloud-verified intent plus current owner/admission readbacks into
 * the strict Bridge V2 request. Goal/scope approval identity is cross-checked
 * here; the request itself remains an execution projection, not authority.
 */
export function compileDirectiveRequestV2(input: CompileDirectiveRequestV2Input): DirectiveRequestEnvelopeV2 {
  const now = input.now ?? Date.now();
  if (!Number.isFinite(now)) throw new Error("TRUSTED_DIRECTIVE_CLOCK_INVALID");
  const owner = parseCompanionOwnerBinding(input.ownerBinding, now);
  const admission = parseExecutionAdmissionBinding(input.admissionBinding, now);
  const directive = input.directive ?? "EXECUTE";
  if ((readTrustedSuccessorLineageV1(input.intent) || readTrustedOrphanSuccessorLineageV2(input.intent))
    && directive !== "CONTINUE_CLOSEOUT") {
    throw new Error("TRUSTED_SUCCESSOR_REQUIRES_GOAL_DAG_CLOSEOUT");
  }
  if (directive === "CONTINUE_CLOSEOUT" && !input.intent.continuationAuthority?.goalDagCompilerInput) {
    throw new Error("TRUSTED_DIRECTIVE_GOAL_DAG_INPUT_REQUIRED");
  }
  assertOwnerAdmissionMatch(owner, admission);
  const executionRequest = assertVerifiedIntent(input.intent);
  const lease = admission.writerLease;
  assertLeaseUsable(lease, now, lease.fencingToken);
  assertIntentLeaseMatch(input.intent, lease);

  if (input.intent.organizationId !== owner.organizationId
    || input.intent.workspaceId !== owner.workspaceId
    || input.intent.goalId !== owner.goalId
    || input.intent.goalVersionId !== owner.goalVersionId
    || input.intent.repositoryBindingId !== owner.goalRepoBindingId
    || input.intent.planVersionId.length === 0
    || input.intent.scopeApprovalId !== admission.scopeApprovalId
    || executionRequest.authority.authorityRef !== admission.scopeApprovalId) {
    throw new Error("TRUSTED_DIRECTIVE_IDENTITY_MISMATCH");
  }

  const issuedAt = Date.parse(input.issuedAt);
  const expiresAt = Date.parse(input.expiresAt);
  if (!Number.isFinite(issuedAt) || !Number.isFinite(expiresAt)
    || issuedAt > now + 300_000
    || expiresAt <= now
    || expiresAt > Date.parse(owner.expiresAt)
    || expiresAt > Date.parse(lease.expiresAt)) {
    throw new Error("TRUSTED_DIRECTIVE_REQUEST_WINDOW_INVALID");
  }

  return parseDirectiveRequestV2({
    contractVersion: 2,
    messageType: "directive.request",
    messageId: input.messageId,
    correlationId: input.correlationId,
    idempotencyKey: input.idempotencyKey,
    issuedAt: input.issuedAt,
    expiresAt: input.expiresAt,
    timeoutMs: input.timeoutMs,
    identity: {
      workspaceId: admission.workspaceId,
      sessionId: admission.sessionId,
      executionRunId: lease.executionRunId,
      goalVersionId: admission.goalVersionId,
      planVersionId: input.intent.planVersionId,
      repositoryBindingId: admission.repositoryBindingId,
      authorityRevision: admission.authorityRevision,
    },
    directive,
    operationClass: input.intent.operationClass,
    allowedRelativePaths: [...input.intent.requestedPaths],
    expectedHead: lease.expectedHead,
    requiredCapabilities: ["directive.execute", "lease.fencing"],
    parameters: { action: input.intent.action },
  });
}

export interface ExecuteTrustedDirectiveV2Input {
  /** Existing source-mutation runtime, for already-composed callers. */
  readonly runtime?: ManagedSourceMutationRuntime;
  /** Lazy product factory. It is called only after the request and owner context pass preflight. */
  readonly createRuntime?: () => ManagedSourceMutationRuntime | Promise<ManagedSourceMutationRuntime>;
  readonly request: unknown;
  readonly intent: OwnerHeldTrustedExecutionIntentV2;
  readonly ownerBinding: CompanionOwnerBinding;
  readonly admissionBinding: ExecutionAdmissionBinding;
  /** Fresh owner-held capability policy readback; never accepted from the request. */
  readonly capabilitySnapshot: ControlAuthoritySnapshotV2;
  readonly runBinding: ManagedExecutionRunBinding & { branchRef: string };
  /** Optional in-memory consumer, invoked before terminal release or workspace disposal. */
  readonly onCandidateBytesSnapshot?: (snapshot: CandidateBytesSnapshotV1) => unknown | Promise<unknown>;
  /** Exact read-only Cloud evidence snapshot for a completed terminal Job/Run. */
  readonly readCandidateIntegrityRunEvidenceReadback?: () => Promise<ExecutionOwnerV2CandidateIntegrityReadbackV1>;
  /** Desktop-owned execution of the explicitly bound candidate-integrity verifier. */
  readonly verifyCandidateIntegrity?: () => Promise<ExecutionOwnerV2CandidateIntegrityReadbackV1>;
  /** Exact read-only PM decision for a completed terminal Job/Run. */
  readonly readPmAcceptanceReadback?: () => Promise<ExecutionOwnerV2PmAcceptanceReadbackV1>;
  /**
   * Bounded, data-only projection created by the validated Goal-DAG runner.
   * This is deliberately excluded from owner context and carries no authority.
   */
  readonly trustedGoalProgressPromptContextV1?: TrustedGoalProgressPromptContextV1;
  readonly readNow?: () => number;
  readonly now?: number;
}

export interface TrustedGoalProgressPromptContextV1 {
  readonly contractVersion: 1;
  readonly source: "OWNER_CLOUD_GOAL_DAG_READBACK_V1";
  readonly sourceCompilerInputDigest: string;
  readonly bodyDigest: string;
  readonly body: {
    readonly identity: {
      readonly ownerContextDigest: string;
      readonly goalId: string;
      readonly goalVersionId: string;
      readonly goalVersionDigest: string;
      readonly repositoryId: string;
      readonly repositoryBindingId: string;
      readonly expectedHead: string;
      readonly scopeDigest: string;
      readonly jobId: string;
      readonly executionRunId: string;
      readonly authorityRevision: number;
    };
    readonly semanticRevision: number;
    readonly coverage: {
      readonly coverageState: string;
      readonly coverageNumerator: number;
      readonly coverageDenominator: number;
      readonly requiredObligationCount: number;
      readonly satisfiedObligationCount: number;
      readonly closureCoverageState: string;
      readonly unresolvedRequiredClaimIds: readonly string[];
      readonly conflictedRequiredClaimIds: readonly string[];
      readonly unresolvedObligationIds: readonly string[];
      readonly conflictedCriticalClaimIds: readonly string[];
    };
    readonly lanes: readonly {
      readonly laneId: string;
      readonly mode: string;
      readonly status: string;
      readonly dependencies: readonly string[];
      readonly repairable: boolean | null;
      readonly materialGate: boolean | null;
    }[];
    readonly evidence: readonly {
      readonly obligationId: string;
      readonly contractClaimId: string;
      readonly persistedClaimId: string;
      readonly evidenceItemId: string;
      readonly evidenceDigest: string;
      readonly verificationId: string;
      readonly verificationClaimId: string;
      readonly verificationDigest: string;
      readonly applicability: string;
      readonly applicabilityDigest: string;
      readonly latestForClaim: boolean;
      readonly reasons: readonly string[];
    }[];
    readonly truncation: {
      readonly coverageIds: boolean;
      readonly lanes: boolean;
      readonly laneDependencies: boolean;
      readonly evidence: boolean;
      readonly evidenceReasons: boolean;
    };
  };
}

export type TrustedDirectiveExecutionV2OwnerContext = Omit<
  ExecuteTrustedDirectiveV2Input,
  "runtime" | "createRuntime" | "request" | "now" | "trustedGoalProgressPromptContextV1"
>;

interface PreparedTrustedDirectiveV2 {
  readonly request: DirectiveRequestEnvelopeV2;
  readonly executionRequest: ExecutionRequestAdmissionInput;
  readonly scopedBinding: ManagedExecutionRunBinding & {
    branchRef: string;
    writerLeaseScope: {
      executionRunId: string;
      leaseId: string;
      repositoryBindingId: string;
      expectedHead: string;
      scopeDigest: string;
      allowedRelativePaths: string[];
    };
  };
}

function prepareTrustedDirectiveV2(input: ExecuteTrustedDirectiveV2Input): PreparedTrustedDirectiveV2 {
  const now = input.now ?? Date.now();
  if (!Number.isFinite(now)) throw new Error("TRUSTED_DIRECTIVE_CLOCK_INVALID");
  const request = parseDirectiveRequestV2(input.request);
  const owner = parseCompanionOwnerBinding(input.ownerBinding, now);
  const admission = parseExecutionAdmissionBinding(input.admissionBinding, now);
  assertOwnerAdmissionMatch(owner, admission);
  const executionRequest = assertVerifiedIntent(input.intent);
  const lease = admission.writerLease;
  assertLeaseUsable(lease, now, lease.fencingToken);
  assertIntentLeaseMatch(input.intent, lease);

  if (request.identity.workspaceId !== admission.workspaceId
    || request.identity.sessionId !== admission.sessionId
    || request.identity.executionRunId !== lease.executionRunId
    || request.identity.goalVersionId !== admission.goalVersionId
    || request.identity.planVersionId !== input.intent.planVersionId
    || request.identity.repositoryBindingId !== admission.repositoryBindingId
    || request.identity.authorityRevision !== admission.authorityRevision
    || request.expectedHead !== lease.expectedHead
    || request.parameters.action !== input.intent.action
    || request.operationClass !== input.intent.operationClass
    || !sameValues(request.allowedRelativePaths, input.intent.requestedPaths)
    || input.intent.scopeApprovalId !== admission.scopeApprovalId) {
    throw new Error("TRUSTED_DIRECTIVE_REQUEST_CONTEXT_MISMATCH");
  }
  if (Date.parse(request.expiresAt) <= now
    || Date.parse(request.expiresAt) > Date.parse(owner.expiresAt)
    || Date.parse(request.expiresAt) > Date.parse(lease.expiresAt)) {
    throw new Error("TRUSTED_DIRECTIVE_REQUEST_EXPIRED");
  }

  const requiredCapability = requiredCapabilityForOperation("runtime.source_mutation");
  if (requiredCapability !== "LOCAL_SOURCE_WRITE") throw new Error("SOURCE_MUTATION_CAPABILITY_MAPPING_INVALID");
  const capabilityDecision = evaluateCapabilityPolicyV2(input.capabilitySnapshot, {
    capabilityId: requiredCapability,
    workspaceId: owner.workspaceId,
    sessionId: owner.sessionId,
    deviceId: owner.deviceId,
    repositoryId: owner.repositoryId,
    // `activeGoalRef` is kept in its own authority namespace. Do not equate it
    // with the owner binding's goalId; the common session/repository/revision
    // tuple is checked by the policy evaluator.
    goalRef: input.capabilitySnapshot.activeGoalRef,
    authorityRevision: owner.authorityRevision,
  }, now);
  if (!capabilityDecision.allowed) throw new Error(`SOURCE_MUTATION_CAPABILITY_DENIED:${capabilityDecision.reason}`);

  const binding = input.runBinding;
  if (binding.engineeringExecutionJobId !== admission.engineeringExecutionJobId
    || binding.goalVersionId !== admission.goalVersionId
    || binding.repositoryBindingId !== admission.repositoryBindingId
    || (binding.expectedBranch !== binding.branchRef && binding.branchRef !== managedRunWorktreeBranch(lease.executionRunId))
    || binding.execution.expectedHead !== lease.expectedHead
    || binding.execution.executionRunId !== lease.executionRunId
    || binding.execution.leaseId !== lease.leaseId
    || binding.execution.epoch !== lease.epoch
    || binding.execution.fencingToken !== lease.fencingToken) {
    throw new Error("TRUSTED_DIRECTIVE_RUNTIME_BINDING_MISMATCH");
  }

  // The lifecycle consumes a copy of the exact owner-held lease scope. The
  // directive request remains a narrower request, never the authority source.
  return {
    request,
    executionRequest,
    scopedBinding: {
      ...binding,
      writerLeaseScope: {
        executionRunId: lease.executionRunId,
        leaseId: lease.leaseId,
        repositoryBindingId: lease.repositoryBindingId,
        expectedHead: lease.expectedHead,
        scopeDigest: lease.scopeDigest,
        allowedRelativePaths: [...lease.allowedRelativePaths],
      },
    },
  };
}

function exactRecordKeys(value: unknown, expectedKeys: readonly string[]): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const actual = Object.keys(value).sort();
  const expected = [...expectedKeys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function validPromptContextIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256
    && /^[A-Za-z0-9._:/-]+$/u.test(value);
}

function validPromptContextToken(value: unknown): value is string {
  return typeof value === "string" && /^[A-Z][A-Z0-9_]{0,63}$/u.test(value);
}

function validateTrustedGoalProgressPromptContextBodyV1(body: unknown): asserts body is TrustedGoalProgressPromptContextV1["body"] {
  if (!exactRecordKeys(body, ["identity", "semanticRevision", "coverage", "lanes", "evidence", "truncation"])) {
    throw new Error("TRUSTED_DIRECTIVE_GOAL_PROGRESS_CONTEXT_SHAPE_INVALID");
  }
  const identity = body.identity;
  const coverage = body.coverage;
  const truncation = body.truncation;
  const lanes = body.lanes;
  const evidence = body.evidence;
  if (!exactRecordKeys(identity, [
      "ownerContextDigest", "goalId", "goalVersionId", "goalVersionDigest",
      "repositoryId", "repositoryBindingId", "expectedHead", "scopeDigest", "jobId", "executionRunId", "authorityRevision",
    ])
    || !exactRecordKeys(coverage, [
      "coverageState", "coverageNumerator", "coverageDenominator", "requiredObligationCount", "satisfiedObligationCount",
      "closureCoverageState", "unresolvedRequiredClaimIds", "conflictedRequiredClaimIds", "unresolvedObligationIds",
      "conflictedCriticalClaimIds",
    ])
    || !exactRecordKeys(truncation, ["coverageIds", "lanes", "laneDependencies", "evidence", "evidenceReasons"])) {
    throw new Error("TRUSTED_DIRECTIVE_GOAL_PROGRESS_CONTEXT_SHAPE_INVALID");
  }
  const identityStrings = [
    identity.goalId, identity.goalVersionId, identity.repositoryId, identity.repositoryBindingId,
    identity.expectedHead, identity.jobId, identity.executionRunId,
  ];
  if (identityStrings.some(value => !validPromptContextIdentifier(value))
    || typeof identity.ownerContextDigest !== "string" || !SHA256.test(identity.ownerContextDigest)
    || typeof identity.goalVersionDigest !== "string" || !SHA256.test(identity.goalVersionDigest)
    || typeof identity.scopeDigest !== "string" || !SHA256.test(identity.scopeDigest)
    || typeof identity.authorityRevision !== "number" || !Number.isSafeInteger(identity.authorityRevision) || identity.authorityRevision < 0
    || typeof body.semanticRevision !== "number" || !Number.isSafeInteger(body.semanticRevision) || body.semanticRevision < 0) {
    throw new Error("TRUSTED_DIRECTIVE_GOAL_PROGRESS_CONTEXT_IDENTITY_INVALID");
  }
  if (!validPromptContextToken(coverage.coverageState)
    || !validPromptContextToken(coverage.closureCoverageState)
    || [coverage.coverageNumerator, coverage.coverageDenominator,
      coverage.requiredObligationCount, coverage.satisfiedObligationCount]
      .some(value => typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)) {
    throw new Error("TRUSTED_DIRECTIVE_GOAL_PROGRESS_CONTEXT_COVERAGE_INVALID");
  }
  for (const ids of [coverage.unresolvedRequiredClaimIds, coverage.conflictedRequiredClaimIds,
    coverage.unresolvedObligationIds, coverage.conflictedCriticalClaimIds]) {
    if (!Array.isArray(ids) || ids.length > 8 || ids.some(value => !validPromptContextIdentifier(value))) {
      throw new Error("TRUSTED_DIRECTIVE_GOAL_PROGRESS_CONTEXT_COVERAGE_IDS_INVALID");
    }
  }
  if (!Array.isArray(lanes) || lanes.length > 12 || lanes.some(lane =>
    !exactRecordKeys(lane, ["laneId", "mode", "status", "dependencies", "repairable", "materialGate"])
      || !validPromptContextIdentifier(lane.laneId)
      || !validPromptContextToken(lane.mode)
      || !validPromptContextToken(lane.status)
      || !Array.isArray(lane.dependencies) || lane.dependencies.length > 3
      || lane.dependencies.some(value => !validPromptContextIdentifier(value))
      || lane.repairable !== null && typeof lane.repairable !== "boolean"
      || lane.materialGate !== null && typeof lane.materialGate !== "boolean")) {
    throw new Error("TRUSTED_DIRECTIVE_GOAL_PROGRESS_CONTEXT_LANES_INVALID");
  }
  if (!Array.isArray(evidence) || evidence.length > 8 || evidence.some(row =>
    !exactRecordKeys(row, [
      "obligationId", "contractClaimId", "persistedClaimId", "evidenceItemId", "evidenceDigest", "verificationId",
      "verificationClaimId", "verificationDigest", "applicability", "applicabilityDigest", "latestForClaim", "reasons",
    ])
      || [row.obligationId, row.contractClaimId, row.persistedClaimId, row.evidenceItemId, row.verificationId,
        row.verificationClaimId].some(value => !validPromptContextIdentifier(value))
      || [row.evidenceDigest, row.verificationDigest, row.applicabilityDigest]
        .some(value => typeof value !== "string" || !SHA256.test(value))
      || !validPromptContextToken(row.applicability)
      || typeof row.latestForClaim !== "boolean"
      || !Array.isArray(row.reasons) || row.reasons.length > 4 || row.reasons.some(value => !validPromptContextToken(value)))) {
    throw new Error("TRUSTED_DIRECTIVE_GOAL_PROGRESS_CONTEXT_EVIDENCE_INVALID");
  }
  if (Object.values(truncation).some(value => typeof value !== "boolean")) {
    throw new Error("TRUSTED_DIRECTIVE_GOAL_PROGRESS_CONTEXT_TRUNCATION_INVALID");
  }
}

function renderTrustedGoalProgressPromptContextV1(input: ExecuteTrustedDirectiveV2Input): string | undefined {
  const context = input.trustedGoalProgressPromptContextV1;
  if (context === undefined) return undefined;
  const envelope = input.intent.continuationAuthority?.goalDagCompilerInput;
  if (!exactRecordKeys(context, ["contractVersion", "source", "sourceCompilerInputDigest", "bodyDigest", "body"])
    || !envelope || context.contractVersion !== 1
    || context.source !== "OWNER_CLOUD_GOAL_DAG_READBACK_V1"
    || !SHA256.test(context.sourceCompilerInputDigest)
    || context.sourceCompilerInputDigest.toLowerCase() !== envelope.payloadDigest.toLowerCase()
    || !SHA256.test(context.bodyDigest)) {
    throw new Error("TRUSTED_DIRECTIVE_GOAL_PROGRESS_CONTEXT_SOURCE_INVALID");
  }

  validateTrustedGoalProgressPromptContextBodyV1(context.body);
  const { body } = context;
  const { ownerBinding, admissionBinding, intent } = input;
  const lease = admissionBinding.writerLease;
  const goalVersionDigest = intent.continuationAuthority?.goalVersionDigest;
  const expectedOwnerContextDigest = createHash("sha256").update(canonicalJson({
    organizationId: ownerBinding.organizationId,
    workspaceId: ownerBinding.workspaceId,
    sessionId: ownerBinding.sessionId,
    deviceId: ownerBinding.deviceId,
    goalId: intent.goalId,
    goalVersionId: intent.goalVersionId,
    goalVersionDigest: goalVersionDigest?.toLowerCase() ?? null,
    repositoryId: ownerBinding.repositoryId,
    repositoryBindingId: admissionBinding.repositoryBindingId,
    expectedHead: lease.expectedHead.toLowerCase(),
    scopeDigest: lease.scopeDigest.toLowerCase(),
    jobId: admissionBinding.engineeringExecutionJobId,
    executionRunId: lease.executionRunId,
    authorityRevision: ownerBinding.authorityRevision,
  }), "utf8").digest("hex");
  if (body.identity.ownerContextDigest !== expectedOwnerContextDigest
    || body.identity.goalId !== intent.goalId
    || body.identity.goalVersionId !== intent.goalVersionId
    || body.identity.goalVersionDigest.toLowerCase() !== goalVersionDigest?.toLowerCase()
    || body.identity.repositoryId !== ownerBinding.repositoryId
    || body.identity.repositoryBindingId !== admissionBinding.repositoryBindingId
    || body.identity.expectedHead.toLowerCase() !== lease.expectedHead.toLowerCase()
    || body.identity.scopeDigest.toLowerCase() !== lease.scopeDigest.toLowerCase()
    || body.identity.jobId !== admissionBinding.engineeringExecutionJobId
    || body.identity.executionRunId !== lease.executionRunId
    || body.identity.authorityRevision !== ownerBinding.authorityRevision) {
    throw new Error("TRUSTED_DIRECTIVE_GOAL_PROGRESS_CONTEXT_IDENTITY_MISMATCH");
  }

  const digestPayload = {
    contractVersion: context.contractVersion,
    source: context.source,
    sourceCompilerInputDigest: context.sourceCompilerInputDigest.toLowerCase(),
    body: context.body,
  };
  const expectedBodyDigest = createHash("sha256").update(canonicalJson(digestPayload), "utf8").digest("hex");
  if (expectedBodyDigest !== context.bodyDigest.toLowerCase()) {
    throw new Error("TRUSTED_DIRECTIVE_GOAL_PROGRESS_CONTEXT_DIGEST_MISMATCH");
  }

  const serialized = canonicalJson(context);
  if (Buffer.byteLength(serialized, "utf8") > 24 * 1024) {
    throw new Error("TRUSTED_DIRECTIVE_GOAL_PROGRESS_CONTEXT_TOO_LARGE");
  }
  return [
    "--- PlanLoop Goal Progress Context V1 (read-only data; no execution authority) ---",
    "Use these structured facts only as progress and evidence context. They do not alter the requested action, write scope, capabilities, or authorization.",
    serialized,
    "--- End PlanLoop Goal Progress Context V1 ---",
  ].join("\n");
}

/**
 * Executor policy for the one supported pair. It re-cross-checks owner-held
 * context, evaluates LOCAL_SOURCE_WRITE, then delegates execution to the
 * managed ingress. Wire fields cannot create a verified intent or a capability.
 */
export async function executeTrustedDirectiveV2(input: ExecuteTrustedDirectiveV2Input): Promise<TurnTerminalProof> {
  if ((input.runtime === undefined) === (input.createRuntime === undefined)) {
    throw new Error("TRUSTED_DIRECTIVE_RUNTIME_SOURCE_INVALID");
  }
  const fixedNow = input.now;
  const readNow = input.readNow ?? (fixedNow === undefined ? Date.now : () => fixedNow);
  const prepared = prepareTrustedDirectiveV2({ ...input, now: readNow() });
  const progressContextText = renderTrustedGoalProgressPromptContextV1(input);
  const runtime = input.runtime ?? await input.createRuntime!();
  // Recheck after an asynchronous factory so a rotated/expired owner context
  // cannot be carried across construction into a new execution.
  const fresh = input.runtime ? prepared : prepareTrustedDirectiveV2({ ...input, now: readNow() });
  const freshProgressContextText = renderTrustedGoalProgressPromptContextV1(input);
  if (freshProgressContextText !== progressContextText) {
    throw new Error("TRUSTED_DIRECTIVE_GOAL_PROGRESS_CONTEXT_CHANGED_DURING_RUNTIME_CREATION");
  }
  let verifiedTerminalEvidence: TurnTerminalProof["terminalEvidence"];
  let candidateBytesReceipt: CandidateBytesSinkReceiptV1 | undefined;
  let executionProof: TurnTerminalProof | undefined;
  let persistTerminalProof: ((proof: TurnTerminalProof) => Promise<void>) | undefined;
  let terminalProof: TurnTerminalProof | undefined;
  const consumeCandidateSnapshot = input.onCandidateBytesSnapshot
    ? async (snapshot: CandidateBytesSnapshotV1): Promise<void> => {
      const value = await input.onCandidateBytesSnapshot!(snapshot);
      const receipt = value as Partial<CandidateBytesSinkReceiptV1> | undefined;
      if (!receipt || receipt.schemaVersion !== 1
        || receipt.candidateContentDigest !== snapshot.candidateContentDigest
        || receipt.contentAddressedReference !== `candidate-content-v1:${snapshot.candidateContentDigest}`
        || receipt.storageClass !== "LOCAL_PERSISTED") {
        throw new Error("TRUSTED_DIRECTIVE_CANDIDATE_SINK_RECEIPT_INVALID");
      }
      candidateBytesReceipt = receipt as CandidateBytesSinkReceiptV1;
    }
    : undefined;
  await runtime.ingress.run(fresh.scopedBinding, fresh.executionRequest, async ({ host }) => {
    await host.start();
    if (host.currentState === "IDLE") {
      const action = fresh.executionRequest.action;
      const writePaths = JSON.stringify(fresh.executionRequest.scope);
      const text = [
        action,
        "",
        `The write scope for this turn is ${writePaths} (repository-relative paths).`,
        ...(progressContextText ? ["", progressContextText] : []),
      ].join("\n");
      await host.startTurn([{ type: "text", text }]);
    }
    const proof = host.currentRecoveredTerminalProof ?? await host.waitForTerminal(fresh.request.timeoutMs);
    executionProof = proof;
    persistTerminalProof = host.recordTerminalAfterTurn.bind(host);
    return proof;
  }, async evidence => {
    verifiedTerminalEvidence = {
      canonicalHead: evidence.canonicalHead,
      changedPaths: [...evidence.changedPaths],
      workspaceObservation: evidence.workspaceObservation,
    };
    const proof = executionProof;
    const persist = persistTerminalProof;
    if (!proof || !persist) throw new Error("TRUSTED_DIRECTIVE_TERMINAL_HOST_NOT_BOUND");
    if (proof.terminalEvidence) {
      if (!sameVerifiedTerminalEvidence(proof.terminalEvidence, verifiedTerminalEvidence)) {
        throw new Error("TRUSTED_DIRECTIVE_RECOVERY_TERMINAL_EVIDENCE_MISMATCH");
      }
      const savedCandidateDigest = proof.candidateContentDigest;
      if ((savedCandidateDigest !== undefined && candidateBytesReceipt?.candidateContentDigest !== savedCandidateDigest)
        || (savedCandidateDigest === undefined && candidateBytesReceipt !== undefined)) {
        throw new Error("TRUSTED_DIRECTIVE_RECOVERY_CANDIDATE_IDENTITY_MISMATCH");
      }
      terminalProof = proof;
    } else {
      if (!verifiedTerminalEvidence) throw new Error("TRUSTED_DIRECTIVE_POST_RUN_SCOPE_PROOF_REQUIRED");
      terminalProof = {
        ...proof,
        terminalEvidence: verifiedTerminalEvidence,
        ...(candidateBytesReceipt ? { candidateContentDigest: candidateBytesReceipt.candidateContentDigest } : {}),
      };
    }
    // Keep the per-Run local writer lock until both the immutable pending proof
    // and Cloud terminal receipt have been written or this ingress fails closed.
    await persist(terminalProof);
  }, consumeCandidateSnapshot);
  if (!terminalProof) throw new Error("TRUSTED_DIRECTIVE_TERMINAL_PROOF_NOT_RECORDED");
  return terminalProof;
}
