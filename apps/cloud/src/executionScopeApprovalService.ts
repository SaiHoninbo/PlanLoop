import { createHash, randomUUID } from "node:crypto";
import { Prisma, type ExecutionScopeApprovalVersion, type PrismaClient } from "@prisma/client";
import { CloudDomainError } from "./errors.js";
import {
  admitExecutionRequest,
  goalContinuationSuccessorAuthorizationDigestV1,
  engineeringIntentDigest,
  parseEngineeringIntentByVersion,
  readGoalContinuationSuccessorAuthorizationFromGoalContractV1,
  readGoalContinuationSuccessorAuthorizationV1,
} from "@planloop/shared-contracts";
import { parseExecutionPlanV2 } from "./executionPlanV2.js";

const AUTHORITY_ROLES = new Set(["workspace_owner", "workspace_admin"]);
const MAX_PATHS = 2_048;
const MAX_PATH_BYTES = 4_096;
const MAX_PLAN_BYTES = 256 * 1_024;
const MAX_PLAN_DEPTH = 32;
const MAX_PLAN_NODES = 50_000;

export interface FreezeExecutionScopeInput {
  organizationId: string;
  workspaceId: string;
  goalId: string;
  goalVersionId: string;
  repositoryBindingId: string;
  approvedByUserId: string;
  planPayload: unknown;
  allowedRelativePaths: readonly string[];
  firstExecutionJobId?: string;
  approvedAt?: Date;
}

export interface ExecutionScopeApprovalReadback {
  id: string;
  organizationId: string;
  workspaceId: string;
  goalId: string;
  goalVersionId: string;
  repositoryBindingId: string;
  planVersionId: string;
  planPayload: Record<string, unknown>;
  planDigest: string;
  scopeVersion: number;
  allowedRelativePaths: string[];
  scopeDigest: string;
  status: "ACTIVE";
  approvedByUserId: string;
  approvedAt: string;
  createdAt: string;
}

function readActiveScope(scope: ExecutionScopeApprovalVersion): ExecutionScopeApprovalReadback {
  return {
    ...scope,
    status: "ACTIVE",
    planPayload: scope.planPayload as Record<string, unknown>,
    approvedAt: scope.approvedAt.toISOString(),
    createdAt: scope.createdAt.toISOString(),
  };
}

function invalid(code: string, message: string, status = 400): never {
  throw new CloudDomainError(code, message, status);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function canonicalJsonValue(value: unknown, depth: number, budget: { nodes: number }): unknown {
  budget.nodes += 1;
  if (budget.nodes > MAX_PLAN_NODES || depth > MAX_PLAN_DEPTH) {
    invalid("EXECUTION_PLAN_TOO_COMPLEX", "execution plan payload exceeds its structural bounds");
  }
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return Object.is(value, -0) ? 0 : value;
  if (Array.isArray(value)) return value.map((item) => canonicalJsonValue(item, depth + 1, budget));
  if (!isRecord(value)) invalid("EXECUTION_PLAN_INVALID", "execution plan payload must contain only JSON values");

  const result: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) {
    const item = value[key];
    if (item === undefined) invalid("EXECUTION_PLAN_INVALID", "execution plan payload contains an undefined value");
    Object.defineProperty(result, key, {
      value: canonicalJsonValue(item, depth + 1, budget),
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return result;
}

export function canonicalizeExecutionPlanPayload(value: unknown): { payload: Record<string, unknown>; bytes: string } {
  if (!isRecord(value)) invalid("EXECUTION_PLAN_INVALID", "execution plan payload must be a JSON object");
  const payload = canonicalJsonValue(value, 0, { nodes: 0 }) as Record<string, unknown>;
  const bytes = JSON.stringify(payload);
  if (Buffer.byteLength(bytes, "utf8") > MAX_PLAN_BYTES) {
    invalid("EXECUTION_PLAN_TOO_LARGE", "execution plan payload exceeds its byte limit");
  }
  return { payload, bytes };
}

export function canonicalizeApprovedRelativePaths(input: readonly string[]): string[] {
  if (!Array.isArray(input) || input.length === 0 || input.length > MAX_PATHS) {
    invalid("EXECUTION_SCOPE_PATHS_INVALID", "approved relative paths must be a non-empty bounded list");
  }
  const paths = new Set<string>();
  for (const raw of input) {
    if (typeof raw !== "string" || raw.length === 0 || /[\u0000-\u001f\u007f]/u.test(raw)) {
      invalid("EXECUTION_SCOPE_PATH_INVALID", "an approved path contains invalid characters");
    }
    const path = raw.normalize("NFC").replace(/\\/gu, "/").replace(/\/{2,}/gu, "/");
    if (
      Buffer.byteLength(path, "utf8") > MAX_PATH_BYTES ||
      path.startsWith("/") ||
      /^[A-Za-z]:/u.test(path)
    ) {
      invalid("EXECUTION_SCOPE_PATH_INVALID", "approved paths must be bounded repository-relative paths");
    }
    const segments = path.split("/");
    if (segments.some((segment) => segment.length === 0 || segment === "." || segment === "..")) {
      invalid("EXECUTION_SCOPE_PATH_INVALID", "approved paths cannot contain empty, current, or parent path segments");
    }
    paths.add(path);
  }
  return [...paths].sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function executionPlanDigest(planBytes: string): string {
  return sha256(`planloop.execution-plan\n1\n${planBytes}`);
}

export function executionScopeDigest(input: {
  organizationId: string;
  workspaceId: string;
  goalId: string;
  goalVersionId: string;
  repositoryBindingId: string;
  planVersionId: string;
  planDigest: string;
  scopeVersion: number;
  allowedRelativePaths: readonly string[];
}): string {
  const payload = {
    domain: "planloop.execution-scope-approval",
    version: 1,
    organizationId: input.organizationId,
    workspaceId: input.workspaceId,
    goalId: input.goalId,
    goalVersionId: input.goalVersionId,
    repositoryBindingId: input.repositoryBindingId,
    planVersionId: input.planVersionId,
    planDigest: input.planDigest,
    scopeVersion: input.scopeVersion,
    allowedRelativePaths: [...input.allowedRelativePaths],
  };
  return sha256(JSON.stringify(payload));
}

function assertMatch(condition: boolean, code: string, message: string, status = 409): asserts condition {
  if (!condition) invalid(code, message, status);
}

function assertFound<T>(value: T | null | undefined, code: string, message: string, status = 409): asserts value is T {
  if (value === null || value === undefined) invalid(code, message, status);
}

/**
 * Persists one immutable human-approved scope snapshot. The record content is
 * append-only; the only permitted lifecycle mutation is ACTIVE -> SUPERSEDED.
 */
export async function freezeExecutionScope(
  prisma: PrismaClient,
  input: FreezeExecutionScopeInput,
): Promise<ExecutionScopeApprovalReadback> {
  const canonicalPlan = canonicalizeExecutionPlanPayload(input.planPayload);
  const continuationAuthorization = readGoalContinuationSuccessorAuthorizationV1(canonicalPlan.payload);
  if (Object.prototype.hasOwnProperty.call(canonicalPlan.payload, "successorExecutionV1")) {
    canonicalPlan.payload.successorExecutionV1 = continuationAuthorization;
  }
  const normalizedPlan = canonicalizeExecutionPlanPayload(canonicalPlan.payload);
  const allowedRelativePaths = canonicalizeApprovedRelativePaths(input.allowedRelativePaths);
  const planDigest = executionPlanDigest(normalizedPlan.bytes);
  const planVersionId = randomUUID();
  const approvedAt = input.approvedAt ?? new Date();

  return prisma.$transaction(async (tx) => {
    const candidateBinding = await tx.goalRepoBinding.findUnique({ where: { id: input.repositoryBindingId } });
    assertFound(candidateBinding, "REPOSITORY_BINDING_NOT_FOUND", "the selected repository binding is unavailable");
    assertMatch(
      candidateBinding.organizationId === input.organizationId && candidateBinding.workspaceId === input.workspaceId && candidateBinding.goalId === input.goalId && candidateBinding.goalVersionId === input.goalVersionId,
      "REPOSITORY_BINDING_MISMATCH",
      "the selected repository binding does not match the approved Goal and GoalVersion",
    );

    await tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id" = ${input.organizationId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "Workspace" WHERE "id" = ${input.workspaceId}::uuid AND "organizationId" = ${input.organizationId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "Membership" WHERE "userId" = ${input.approvedByUserId}::uuid AND "workspaceId" = ${input.workspaceId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "Goal" WHERE "id" = ${input.goalId}::uuid AND "organizationId" = ${input.organizationId}::uuid AND "workspaceId" = ${input.workspaceId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "ControlSession" WHERE "id" = ${candidateBinding.sessionId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "GoalRepoBinding" WHERE "id" = ${input.repositoryBindingId}::uuid FOR UPDATE`;

    const [organization, workspace, actor, membership, goal, goalVersion, binding, session] = await Promise.all([
      tx.organization.findUnique({ where: { id: input.organizationId } }),
      tx.workspace.findUnique({ where: { id: input.workspaceId } }),
      tx.user.findUnique({ where: { id: input.approvedByUserId } }),
      tx.membership.findFirst({ where: { userId: input.approvedByUserId, workspaceId: input.workspaceId } }),
      tx.goal.findUnique({ where: { id: input.goalId } }),
      tx.goalVersion.findUnique({ where: { id: input.goalVersionId } }),
      tx.goalRepoBinding.findUnique({ where: { id: input.repositoryBindingId } }),
      tx.controlSession.findUnique({ where: { id: candidateBinding.sessionId } }),
    ]);

    assertFound(organization, "WORKSPACE_AUTHORITY_INVALID", "organization authority is unavailable", 403);
    assertFound(workspace, "WORKSPACE_AUTHORITY_INVALID", "workspace authority is unavailable", 403);
    assertFound(actor, "MEMBERSHIP_NOT_AUTHORIZED", "an active authenticated user is required", 403);
    assertFound(membership, "MEMBERSHIP_NOT_AUTHORIZED", "an active workspace owner or administrator is required", 403);
    assertFound(goal, "GOAL_NOT_ACTIVE", "the selected Goal is unavailable");
    assertFound(goalVersion, "GOAL_VERSION_NOT_ACTIVE", "the selected GoalVersion is unavailable");
    assertFound(binding, "REPOSITORY_BINDING_MISMATCH", "the repository binding is unavailable");
    assertFound(session, "REPOSITORY_BINDING_NOT_CURRENT", "the repository binding session is unavailable");

    assertMatch(organization.active && organization.id === input.organizationId, "WORKSPACE_AUTHORITY_INVALID", "organization authority is inactive", 403);
    assertMatch(workspace.active && workspace.id === input.workspaceId && workspace.organizationId === input.organizationId, "WORKSPACE_AUTHORITY_INVALID", "workspace authority is inactive", 403);
    assertMatch(actor.active && actor.id === input.approvedByUserId, "MEMBERSHIP_NOT_AUTHORIZED", "an active authenticated user is required", 403);
    assertMatch(membership.status === "ACTIVE" && membership.userId === input.approvedByUserId && membership.workspaceId === input.workspaceId && AUTHORITY_ROLES.has(membership.role), "MEMBERSHIP_NOT_AUTHORIZED", "an active workspace owner or administrator is required", 403);
    assertMatch(goal.id === input.goalId && goal.organizationId === input.organizationId && goal.workspaceId === input.workspaceId && goal.status === "ACTIVE", "GOAL_NOT_ACTIVE", "the selected Goal is not active");
    assertMatch(goalVersion.id === input.goalVersionId && goalVersion.goalId === input.goalId && goalVersion.organizationId === input.organizationId && goalVersion.workspaceId === input.workspaceId && goalVersion.status === "ACTIVE", "GOAL_VERSION_NOT_ACTIVE", "the selected GoalVersion is not active");
    const goalVersionContinuationAuthorization = readGoalContinuationSuccessorAuthorizationFromGoalContractV1(goalVersion.contractPayload, goalVersion.contractSchemaVersion ?? 1);
    if (continuationAuthorization.mode === "SAME_GOAL_BOUNDED"
      && (goalVersionContinuationAuthorization.mode !== "SAME_GOAL_BOUNDED"
        || goalContinuationSuccessorAuthorizationDigestV1(continuationAuthorization)
          !== goalContinuationSuccessorAuthorizationDigestV1(goalVersionContinuationAuthorization))) {
      invalid("SUCCESSOR_AUTHORIZATION_NOT_BOUND_TO_GOAL_VERSION", "successor authorization must be present and identical in the explicitly approved GoalVersion", 409);
    }
    assertMatch(binding.id === input.repositoryBindingId && binding.organizationId === input.organizationId && binding.workspaceId === input.workspaceId && binding.goalId === input.goalId && binding.goalVersionId === input.goalVersionId && binding.goalVersion === goalVersion.version, "REPOSITORY_BINDING_MISMATCH", "the repository binding is stale or mismatched");
    assertMatch(session.id === binding.sessionId && session.organizationId === input.organizationId && session.workspaceId === input.workspaceId && session.status === "ACTIVE" && session.currentGoalRepoBindingId === binding.id && session.currentGoalRepoBindingOrganizationId === input.organizationId && session.currentGoalRepoBindingWorkspaceId === input.workspaceId, "REPOSITORY_BINDING_NOT_CURRENT", "the repository binding is not the active binding for its session");

    const latest = await tx.executionScopeApprovalVersion.findFirst({
      where: { repositoryBindingId: binding.id },
      orderBy: { scopeVersion: "desc" },
    });
    if (input.firstExecutionJobId) {
      const job = await tx.engineeringExecutionJob.findUnique({
        where: { id: input.firstExecutionJobId },
        include: { intent: true, intentRevision: true },
      });
      if (!job || job.organizationId !== input.organizationId || job.workspaceId !== input.workspaceId
          || job.repositoryBindingId !== binding.id || job.repositoryId !== binding.repositoryId
          || job.goalId !== input.goalId || job.goalVersionId !== input.goalVersionId
          || session.projectRef !== job.intentId || session.deviceId !== job.targetDeviceId
          || job.status !== "CLAIMED" || job.executionRunId !== null
          || job.intent.currentState !== "INTENT_READY" || job.intent.goalId !== input.goalId
          || job.intent.currentRevision !== job.intentRevision.revisionNumber) {
        invalid("EXECUTION_SCOPE_JOB_NOT_CURRENT", "the initial scope must apply to the current claimed Job", 409);
      }
      const payload = parseEngineeringIntentByVersion(job.intentRevision.payload);
      const requestedPaths = new Set(canonicalizeApprovedRelativePaths(payload.requestedPaths ?? []));
      if (payload.intentId !== job.intentId || payload.revisionIdentity.revisionId !== job.intentRevisionId
          || engineeringIntentDigest(payload) !== job.intentRevision.payloadDigest
          || allowedRelativePaths.some(path => !requestedPaths.has(path))) {
        invalid("EXECUTION_SCOPE_JOB_PATHS_MISMATCH", "approved paths must be selected from the immutable Job revision", 409);
      }
      const plan = parseExecutionPlanV2(normalizedPlan.payload);
      if (plan.operationClass !== "SOURCE_MUTATION" || plan.successorExecutionV1 !== undefined || admitExecutionRequest({
        goal: input.goalId, action: plan.action, scope: allowedRelativePaths, source: "USER",
        authority: { kind: "USER_DELEGATION", verified: true, authorityRef: input.approvedByUserId },
      }).executionRequest !== "YES") {
        invalid("EXECUTION_PLAN_ACTION_NOT_RECOGNIZED", "the first job needs a bounded, owner-approved action", 409);
      }
      if (latest) {
        if (latest.status === "ACTIVE" && latest.planDigest === planDigest
            && JSON.stringify(latest.allowedRelativePaths) === JSON.stringify(allowedRelativePaths)) {
          return readActiveScope(latest);
        }
        invalid("EXECUTION_SCOPE_ALREADY_REVIEWED", "the binding already has an execution scope history", 409);
      }
    }
    const scopeVersion = (latest?.scopeVersion ?? 0) + 1;
    if (!Number.isSafeInteger(scopeVersion) || scopeVersion < 1) {
      invalid("EXECUTION_SCOPE_VERSION_EXHAUSTED", "the execution scope version cannot be advanced", 409);
    }
    const scopeDigest = executionScopeDigest({
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      goalId: input.goalId,
      goalVersionId: input.goalVersionId,
      repositoryBindingId: binding.id,
      planVersionId,
      planDigest,
      scopeVersion,
      allowedRelativePaths,
    });

    const active = await tx.executionScopeApprovalVersion.findFirst({
      where: { repositoryBindingId: binding.id, status: "ACTIVE" },
    });
    if (active) {
      const superseded = await tx.executionScopeApprovalVersion.updateMany({
        where: { id: active.id, repositoryBindingId: binding.id, status: "ACTIVE" },
        data: { status: "SUPERSEDED" },
      });
      if (superseded.count !== 1) invalid("EXECUTION_SCOPE_SUPERSESSION_CONFLICT", "the active execution scope changed during approval", 409);
    }

    const created = await tx.executionScopeApprovalVersion.create({
      data: {
        id: randomUUID(),
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        goalId: input.goalId,
        goalVersionId: input.goalVersionId,
        repositoryBindingId: binding.id,
        planVersionId,
        planPayload: normalizedPlan.payload as Prisma.InputJsonValue,
        planDigest,
        scopeVersion,
        allowedRelativePaths,
        scopeDigest,
        status: "ACTIVE",
        approvedByUserId: input.approvedByUserId,
        approvedAt,
      },
    });

    return readActiveScope(created);
  });
}
