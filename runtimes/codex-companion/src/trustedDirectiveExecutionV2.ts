import {
  admitExecutionRequest,
  assertLeaseUsable,
  evaluateCapabilityPolicyV2,
  isRelativePathWithinAllowedPath,
  parseCompanionOwnerBinding,
  parseDirectiveRequestV2,
  parseExecutionAdmissionBinding,
  parseExecutionRequestAdmissionInput,
  requiredCapabilityForOperation,
  type CompanionOwnerBinding,
  type ControlAuthoritySnapshotV2,
  type DirectiveRequestEnvelopeV2,
  type ExecutionAdmissionBinding,
  type ExecutionRequestAdmissionInput,
  type WriterLease,
} from "@planloop/shared-contracts";
import type { ManagedSourceMutationRuntime } from "./managedCompanionRuntime.js";
import type { ManagedExecutionRunBinding } from "./managedExecutionWorkspace.js";
import type { TurnTerminalProof } from "./codexExecutionHost.js";
import type { CandidateBytesSnapshotV1 } from "./candidateBytesSnapshotV1.js";
import type { CandidateBytesSinkReceiptV1 } from "./candidateBytesEscrowSinkV1.js";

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
  readonly now?: number;
}

function sameValues(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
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
    directive: "EXECUTE",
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
  readonly now?: number;
}

export type TrustedDirectiveExecutionV2OwnerContext = Omit<
  ExecuteTrustedDirectiveV2Input,
  "runtime" | "createRuntime" | "request" | "now"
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
    || binding.expectedBranch !== binding.branchRef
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

/**
 * Executor policy for the one supported pair. It re-cross-checks owner-held
 * context, evaluates LOCAL_SOURCE_WRITE, then delegates execution to the
 * managed ingress. Wire fields cannot create a verified intent or a capability.
 */
export async function executeTrustedDirectiveV2(input: ExecuteTrustedDirectiveV2Input): Promise<TurnTerminalProof> {
  if ((input.runtime === undefined) === (input.createRuntime === undefined)) {
    throw new Error("TRUSTED_DIRECTIVE_RUNTIME_SOURCE_INVALID");
  }
  const prepared = prepareTrustedDirectiveV2(input);
  const runtime = input.runtime ?? await input.createRuntime!();
  // Recheck after an asynchronous factory so a rotated/expired owner context
  // cannot be carried across construction into a new execution.
  const fresh = input.runtime ? prepared : prepareTrustedDirectiveV2({ ...input, now: input.now ?? Date.now() });
  let verifiedTerminalEvidence: TurnTerminalProof["terminalEvidence"];
  let candidateBytesReceipt: CandidateBytesSinkReceiptV1 | undefined;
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
  const execution = await runtime.ingress.run(fresh.scopedBinding, fresh.executionRequest, async ({ host }) => {
    await host.start();
    await host.startTurn([{ type: "text", text: fresh.request.parameters.action }]);
    const proof = await host.waitForTerminal(fresh.request.timeoutMs);
    return { host, proof };
  }, evidence => {
    verifiedTerminalEvidence = {
      canonicalHead: evidence.canonicalHead,
      changedPaths: [...evidence.changedPaths],
      workspaceObservation: evidence.workspaceObservation,
    };
  }, consumeCandidateSnapshot);
  // The managed-workspace lifecycle has now checked resulting changed paths
  // against the exact lease scope. Persist terminal facts without releasing
  // the lease; candidate acceptance and custody integration still need this
  // exact active writer authority.
  if (!verifiedTerminalEvidence) throw new Error("TRUSTED_DIRECTIVE_POST_RUN_SCOPE_PROOF_REQUIRED");
  const terminalProof = {
    ...execution.proof,
    terminalEvidence: verifiedTerminalEvidence,
    ...(candidateBytesReceipt ? { candidateContentDigest: candidateBytesReceipt.candidateContentDigest } : {}),
  };
  await execution.host.recordTerminalAfterTurn(terminalProof);
  return terminalProof;
}
