import type { PrismaClient } from "@prisma/client";
import {
  admitExecutionRequest,
  isRelativePathWithinAllowedPath,
  parseExecutionRequestAdmissionInput,
  type ExecutionRequestAdmissionInput,
  type WriterLease,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import { parseExecutionPlanV1 } from "./executionPlanV1.js";
import { parseExecutionPlanV2 } from "./executionPlanV2.js";
import {
  canonicalizeApprovedRelativePaths,
  canonicalizeExecutionPlanPayload,
  executionPlanDigest,
  executionScopeDigest,
} from "./executionScopeApprovalService.js";
import {
  readWriterLeaseCustody,
  type WriterLeaseCustodyStore,
  type WriterLeaseLedgerEvent,
} from "./writerLeaseRecoveryService.js";

export const MAX_REQUESTED_PATHS = 64;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const SAFE_REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;

export interface TrustedExecutionIntentProjection {
  executionRunId: string;
  writerLeaseId: string;
  scopeApprovalId: string;
  scopeDigest: string;
  executionRequest: ExecutionRequestAdmissionInput;
  /** Present only for a semantically explicit V2 plan; this is a verified
   * Cloud projection for an owner-side compiler, not a wire authority claim. */
  directiveIntent?: TrustedDirectiveIntentV2;
}

export interface TrustedDirectiveIntentV2 {
  organizationId: string;
  workspaceId: string;
  goalId: string;
  goalVersionId: string;
  planVersionId: string;
  repositoryBindingId: string;
  executionRunId: string;
  writerLeaseId: string;
  scopeApprovalId: string;
  scopeDigest: string;
  expectedHead: string;
  approvedRelativePaths: readonly string[];
  requestedPaths: readonly string[];
  action: string;
  operationClass: "SOURCE_MUTATION";
  executionRequest: ExecutionRequestAdmissionInput;
}

export interface ProjectTrustedExecutionIntentInput {
  prisma: PrismaClient;
  writerLeaseCustody: WriterLeaseCustodyStore;
  organizationId: string;
  actorUserId: string;
  admissionRequestId: string;
  requestedPaths: readonly string[];
  now?: number;
}

function fail(code: string, message: string, status = 409): never {
  throw new CloudDomainError(code, message, status);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireAdmissionIssue(
  value: WriterLeaseLedgerEvent | null,
  organizationId: string,
  requestId: string,
): WriterLeaseLedgerEvent & { admission: NonNullable<WriterLeaseLedgerEvent["admission"]> } {
  if (
    !value
    || value.action !== "WRITER_LEASE_ISSUED"
    || value.organizationId !== organizationId
    || typeof value.actorUserId !== "string"
    || !value.admission
    || value.admission.requestId !== requestId
  ) fail("EXECUTION_ADMISSION_RECEIPT_NOT_FOUND", "a matching authenticated execution admission receipt is required", 404);
  return value as WriterLeaseLedgerEvent & { admission: NonNullable<WriterLeaseLedgerEvent["admission"]> };
}

/**
 * Projects persisted Cloud authority into the existing request-recognition
 * shape. It does not add authority to the bridge or accept action/authority
 * claims from the caller.
 */
export async function projectTrustedExecutionIntent(
  input: ProjectTrustedExecutionIntentInput,
): Promise<TrustedExecutionIntentProjection> {
  if (!UUID.test(input.organizationId)
    || !UUID.test(input.actorUserId)
    || !SAFE_REQUEST_ID.test(input.admissionRequestId)) {
    fail("TRUSTED_EXECUTION_INTENT_INPUT_INVALID", "execution intent identity is invalid", 400);
  }
  if (!Array.isArray(input.requestedPaths) || input.requestedPaths.length === 0 || input.requestedPaths.length > MAX_REQUESTED_PATHS) {
    fail("TRUSTED_EXECUTION_INTENT_SCOPE_INVALID", "requested execution paths exceed the bounded request scope", 400);
  }
  if (!input.writerLeaseCustody.findAdmissionIssue) {
    fail("RUNTIME_NOT_READY", "writer lease admission receipt readback is unavailable", 503);
  }

  const issue = requireAdmissionIssue(
    await input.writerLeaseCustody.findAdmissionIssue({ organizationId: input.organizationId, requestId: input.admissionRequestId }),
    input.organizationId,
    input.admissionRequestId,
  );
  const receipt = issue.admission;
  const lease = issue.lease;
  if (issue.actorUserId !== input.actorUserId) {
    fail("EXECUTION_ADMISSION_ACTOR_MISMATCH", "the authenticated user does not own this execution admission", 403);
  }
  if (
    !UUID.test(receipt.scopeApprovalId)
    || !/^[a-f0-9]{64}$/u.test(receipt.requestDigest)
    || !/^[a-f0-9]{64}$/u.test(receipt.scopeDigest)
    || issue.workspaceId.length === 0
    || issue.repositoryBindingId !== lease.repositoryBindingId
    || receipt.scopeDigest !== lease.scopeDigest
  ) fail("EXECUTION_ADMISSION_RECEIPT_INVALID", "execution admission receipt is not bound to its issued lease", 500);

  const tx: any = input.prisma;
  const scope = await tx.executionScopeApprovalVersion.findUnique({ where: { id: receipt.scopeApprovalId } });
  if (!scope) fail("EXECUTION_SCOPE_APPROVAL_NOT_FOUND", "the approved execution scope referenced by admission is unavailable", 409);

  // SUPERSEDED is allowed here: admission required ACTIVE when this receipt
  // was issued. Supersession alone does not revoke an already issued lease.
  if (scope.status !== "ACTIVE" && scope.status !== "SUPERSEDED") {
    fail("EXECUTION_SCOPE_APPROVAL_INVALID", "the referenced execution scope has an invalid lifecycle state", 409);
  }
  if (
    scope.id !== receipt.scopeApprovalId
    || scope.organizationId !== input.organizationId
    || scope.workspaceId !== issue.workspaceId
    || scope.repositoryBindingId !== issue.repositoryBindingId
    || scope.scopeDigest !== receipt.scopeDigest
    || scope.scopeDigest !== lease.scopeDigest
    || !UUID.test(scope.goalId)
    || !UUID.test(scope.goalVersionId)
    || !UUID.test(scope.repositoryBindingId)
    || !UUID.test(scope.approvedByUserId)
    || typeof scope.planVersionId !== "string"
    || !Number.isSafeInteger(scope.scopeVersion)
    || scope.scopeVersion < 1
  ) fail("EXECUTION_SCOPE_APPROVAL_BINDING_MISMATCH", "approved scope identity does not match the admission receipt and lease", 409);

  let approvedPaths: string[];
  let canonicalPlan: { bytes: string; payload: Record<string, unknown> };
  try {
    approvedPaths = canonicalizeApprovedRelativePaths(scope.allowedRelativePaths);
    canonicalPlan = canonicalizeExecutionPlanPayload(scope.planPayload);
  } catch {
    fail("EXECUTION_SCOPE_APPROVAL_INTEGRITY_FAILURE", "approved scope content is not canonicalizable", 500);
  }
  if (
    JSON.stringify(approvedPaths) !== JSON.stringify(scope.allowedRelativePaths)
    || executionPlanDigest(canonicalPlan.bytes) !== scope.planDigest
    || executionScopeDigest({
      organizationId: scope.organizationId,
      workspaceId: scope.workspaceId,
      goalId: scope.goalId,
      goalVersionId: scope.goalVersionId,
      repositoryBindingId: scope.repositoryBindingId,
      planVersionId: scope.planVersionId,
      planDigest: scope.planDigest,
      scopeVersion: scope.scopeVersion,
      allowedRelativePaths: approvedPaths,
    }) !== scope.scopeDigest
  ) fail("EXECUTION_SCOPE_APPROVAL_INTEGRITY_FAILURE", "approved scope digest does not match its persisted content", 500);

  if (JSON.stringify(approvedPaths) !== JSON.stringify(lease.allowedRelativePaths)) {
    fail("EXECUTION_LEASE_SCOPE_MISMATCH", "issued lease paths do not exactly project the approved scope", 409);
  }

  const requestedPaths = canonicalizeApprovedRelativePaths(input.requestedPaths);
  if (requestedPaths.length !== input.requestedPaths.length) {
    fail("TRUSTED_EXECUTION_INTENT_SCOPE_INVALID", "requested execution paths contain duplicate canonical paths", 400);
  }
  if (requestedPaths.some(path =>
    !approvedPaths.some(approved => isRelativePathWithinAllowedPath(path, approved))
    || !lease.allowedRelativePaths.some(allowed => isRelativePathWithinAllowedPath(path, allowed)))) {
    fail("EXECUTION_SCOPE_EXPANSION_REQUIRED", "requested execution paths exceed the human-approved writer scope", 409);
  }

  const custody = await readWriterLeaseCustody(input.writerLeaseCustody, {
    organizationId: input.organizationId,
    workspaceId: issue.workspaceId,
    repositoryBindingId: issue.repositoryBindingId,
  }, input.now ?? Date.now());
  if (
    custody.resolutionStatus !== "ACTIVE"
    || custody.writerAuthority !== "ACTIVE"
    || !custody.lease
    || custody.lease.leaseId !== lease.leaseId
    || custody.lease.executionRunId !== lease.executionRunId
    || custody.lease.scopeDigest !== receipt.scopeDigest
    || custody.lease.fencingToken !== lease.fencingToken
    || custody.lease.epoch !== lease.epoch
  ) fail("WRITER_LEASE_NOT_CURRENT", "the admitted writer lease is expired, fenced, released, or superseded", 409);

  let action: string;
  let operationClass: string | undefined;
  let directiveIntent: TrustedDirectiveIntentV2 | undefined;
  try {
    if (canonicalPlan.payload.version === 1) {
      action = parseExecutionPlanV1(canonicalPlan.payload).action;
    } else if (canonicalPlan.payload.version === 2) {
      const plan = parseExecutionPlanV2(canonicalPlan.payload);
      action = plan.action;
      operationClass = plan.operationClass;
    } else {
      fail("EXECUTION_PLAN_SEMANTICS_UNAVAILABLE", "the human-approved plan has no supported versioned action semantics", 409);
    }
  } catch {
    fail("EXECUTION_PLAN_SEMANTICS_UNAVAILABLE", "the human-approved plan has no supported versioned action semantics", 409);
  }
  if (operationClass !== undefined && operationClass !== "SOURCE_MUTATION") {
    fail("EXECUTION_PLAN_OPERATION_UNSUPPORTED", "the approved V2 operation class is not supported by this execution slice", 409);
  }

  // Construct the existing recognition input only after all persisted scope,
  // receipt, and live lease checks have succeeded. `verified: true` is the
  // result of these checks; the recognition parser does not establish it.
  const executionRequest = parseExecutionRequestAdmissionInput({
    goal: scope.goalId,
    action,
    scope: requestedPaths,
    source: "USER",
    authority: {
      kind: "USER_DELEGATION",
      authorityRef: scope.id,
      verified: true,
    },
  });
  const recognized = admitExecutionRequest(executionRequest);
  if (recognized.executionRequest !== "YES") {
    fail("EXECUTION_PLAN_ACTION_NOT_RECOGNIZED", "the approved action is not a recognized bounded imperative", 409);
  }

  if (canonicalPlan.payload.version === 2) {
    const plan = parseExecutionPlanV2(canonicalPlan.payload);
    directiveIntent = {
      organizationId: scope.organizationId,
      workspaceId: scope.workspaceId,
      goalId: scope.goalId,
      goalVersionId: scope.goalVersionId,
      planVersionId: scope.planVersionId,
      repositoryBindingId: scope.repositoryBindingId,
      executionRunId: lease.executionRunId,
      writerLeaseId: lease.leaseId,
      scopeApprovalId: scope.id,
      scopeDigest: scope.scopeDigest,
      expectedHead: lease.expectedHead,
      approvedRelativePaths: approvedPaths,
      requestedPaths,
      action: plan.action,
      operationClass: "SOURCE_MUTATION",
      executionRequest,
    };
  }

  return {
    executionRunId: lease.executionRunId,
    writerLeaseId: lease.leaseId,
    scopeApprovalId: scope.id,
    scopeDigest: scope.scopeDigest,
    executionRequest,
    ...(directiveIntent ? { directiveIntent } : {}),
  };
}
