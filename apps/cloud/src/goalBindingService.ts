import { createHash, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { canonicalGoalVersionBytes, normalizeRepositoryRemoteIdentity, parseGoalContractPayload, parseGoalVersionBindingRequest, parseGoalVersionStatus, parseGoalRuntimeDisposition, parseProviderGoalState, type AuthoritativeGoalRepoBindingReadback, type GoalContractPayload, type GoalRepoBindingReadback, type GoalVersionStatus } from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import { assertGoalIsResumable } from "./goalService.js";

type Db = PrismaClient & Record<string, any>;
const GOAL_AUTHORITY_ROLES = ["workspace_owner", "workspace_admin"] as const;

export function isGoalAuthorityRole(role: string): boolean {
  return (GOAL_AUTHORITY_ROLES as readonly string[]).includes(role);
}

function digest(payload: GoalContractPayload, contractSchemaVersion: number): string {
  return createHash("sha256").update(canonicalGoalVersionBytes(payload, contractSchemaVersion)).digest("hex");
}

function actorDenied(): never {
  throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "a validated workspace owner or workspace administrator is required", 403);
}

function normalizeRemoteIdentity(value: string): string {
  try { return normalizeRepositoryRemoteIdentity(value); }
  catch { throw new CloudDomainError("INVALID_REPOSITORY_REMOTE", "repository remote identity is invalid", 400); }
}

function normalizeBranch(value: string): string {
  if (typeof value !== "string") throw new CloudDomainError("INVALID_REPOSITORY_BRANCH", "repository branch is invalid", 400);
  const branch = value.trim();
  if (!/^[A-Za-z0-9._/-]{1,255}$/.test(branch) || branch.startsWith("/") || branch.endsWith("/")) throw new CloudDomainError("INVALID_REPOSITORY_BRANCH", "repository branch is invalid", 400);
  return branch;
}

async function lockActorMembership(tx: any, userId: string, workspaceId: string): Promise<any | null> {
  await tx.$queryRaw`SELECT "id" FROM "Membership" WHERE "userId" = ${userId}::uuid AND "workspaceId" = ${workspaceId}::uuid ORDER BY "id" ASC FOR UPDATE`;
  return tx.membership.findFirst({ where: { userId, workspaceId } });
}

async function lockAuthorityScope(tx: any, organizationId: string, workspaceId: string): Promise<{ organization: any | null; workspace: any | null }> {
  await tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id" = ${organizationId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "Workspace" WHERE "id" = ${workspaceId}::uuid AND "organizationId" = ${organizationId}::uuid FOR UPDATE`;
  const organization = await tx.organization.findUnique({ where: { id: organizationId } });
  const workspace = await tx.workspace.findUnique({ where: { id: workspaceId } });
  return { organization, workspace };
}

function assertActiveAuthorityScope(scope: { organization: any | null; workspace: any | null }, organizationId: string, workspaceId: string): void {
  if (!scope.organization?.active || scope.organization.id !== organizationId) throw new CloudDomainError("WORKSPACE_AUTHORITY_INVALID", "organization authority is not active", 403);
  if (!scope.workspace?.active || scope.workspace.organizationId !== organizationId || scope.workspace.id !== workspaceId) throw new CloudDomainError("WORKSPACE_AUTHORITY_INVALID", "workspace authority is not active", 403);
}

function assertActorMembership(membership: any | null, workspaceId: string): void {
  if (!membership || membership.workspaceId !== workspaceId || membership.status !== "ACTIVE" || !isGoalAuthorityRole(membership.role)) actorDenied();
}

export async function createGoalVersion(
  prisma: PrismaClient,
  input: { goalId: string; workspaceId: string; actorUserId: string; version: number; contractPayload: unknown; contractSchemaVersion: number; status?: "DRAFT" | "ACTIVE" | "SUPERSEDED" | "ARCHIVED" },
) {
  if (!Number.isInteger(input.version) || input.version < 1) throw new CloudDomainError("INVALID_GOAL_VERSION", "goal version must be a positive integer", 400);
  if (!Number.isInteger(input.contractSchemaVersion) || input.contractSchemaVersion < 1) throw new CloudDomainError("INVALID_GOAL_CONTRACT_SCHEMA", "contract schema version is invalid", 400);
  let payload: GoalContractPayload;
  try { payload = parseGoalContractPayload(input.contractPayload, input.contractSchemaVersion); }
  catch (error) {
    if (error instanceof Error && error.message === "UNSUPPORTED_GOAL_CONTRACT_SCHEMA") throw new CloudDomainError("INVALID_GOAL_CONTRACT_SCHEMA", "contract schema version is unsupported", 400);
    throw new CloudDomainError("INVALID_GOAL_CONTRACT_PAYLOAD", "contract payload is invalid for its schema version", 400);
  }
  return (prisma as Db).$transaction(async (tx: any) => {
    const goalProbe = await tx.goal.findUnique({ where: { id: input.goalId } });
    if (!goalProbe) throw new CloudDomainError("GOAL_NOT_FOUND", "goal was not found in workspace", 404);
    const scope = await lockAuthorityScope(tx, goalProbe.organizationId, input.workspaceId);
    assertActiveAuthorityScope(scope, goalProbe.organizationId, input.workspaceId);
    const actorMembership = await lockActorMembership(tx, input.actorUserId, input.workspaceId);
    assertActorMembership(actorMembership, input.workspaceId);
    await tx.$queryRaw`SELECT "id" FROM "Goal" WHERE "id" = ${input.goalId}::uuid AND "organizationId" = ${goalProbe.organizationId}::uuid AND "workspaceId" = ${input.workspaceId}::uuid FOR UPDATE`;
    const goal = await tx.goal.findUnique({ where: { id: input.goalId } });
    if (!goal || goal.workspaceId !== input.workspaceId || goal.organizationId !== goalProbe.organizationId) throw new CloudDomainError("GOAL_NOT_FOUND", "goal was not found in workspace", 404);
    assertGoalIsResumable(goal);
    const status = input.status ?? "DRAFT";
    parseGoalVersionStatus(status);
    if (status !== "DRAFT") throw new CloudDomainError("GOAL_VERSION_TRANSITION_REQUIRED", "new GoalVersion rows must start in DRAFT", 409);
    const created = await tx.goalVersion.create({ data: { id: randomUUID(), organizationId: goal.organizationId, workspaceId: goal.workspaceId, goalId: goal.id, version: input.version, status, contractPayload: payload, contractDigest: digest(payload, input.contractSchemaVersion), contractSchemaVersion: input.contractSchemaVersion, createdByUserId: input.actorUserId } });
    await tx.auditEvent.create({ data: { organizationId: goal.organizationId, actorUserId: input.actorUserId, action: "GOAL_VERSION_CREATED", resourceType: "GOAL_VERSION", resourceId: created.id, metadata: { goalId: goal.id, version: created.version, contractDigest: created.contractDigest, contractSchemaVersion: created.contractSchemaVersion } } });
    return created;
  });
}

const allowedTransitions: Record<GoalVersionStatus, readonly GoalVersionStatus[]> = {
  DRAFT: ["ACTIVE", "ARCHIVED"],
  ACTIVE: ["SUPERSEDED", "ARCHIVED"],
  SUPERSEDED: [],
  ARCHIVED: [],
};

export async function transitionGoalVersion(
  prisma: PrismaClient,
  input: { goalVersionId: string; workspaceId: string; actorUserId: string; toStatus: GoalVersionStatus; changeReason: string; diffDigest: string; evidenceValidityImpact: string; planInvalidationAssessment: string },
) {
  if (!input.changeReason.trim() || !/^[a-f0-9]{64}$/i.test(input.diffDigest) || !input.evidenceValidityImpact.trim() || !input.planInvalidationAssessment.trim()) throw new CloudDomainError("GOAL_VERSION_CHANGE_METADATA_REQUIRED", "lifecycle transition metadata is required", 400);
  return (prisma as Db).$transaction(async (tx: any) => {
    const versionProbe = await tx.goalVersion.findUnique({ where: { id: input.goalVersionId } });
    if (!versionProbe || versionProbe.workspaceId !== input.workspaceId) throw new CloudDomainError("GOAL_VERSION_NOT_FOUND", "goal version was not found", 404);
    const scope = await lockAuthorityScope(tx, versionProbe.organizationId, input.workspaceId);
    assertActiveAuthorityScope(scope, versionProbe.organizationId, input.workspaceId);
    const actorMembership = await lockActorMembership(tx, input.actorUserId, input.workspaceId);
    assertActorMembership(actorMembership, input.workspaceId);
    await tx.$queryRaw`SELECT "id" FROM "Goal" WHERE "id" = ${versionProbe.goalId}::uuid AND "organizationId" = ${versionProbe.organizationId}::uuid AND "workspaceId" = ${input.workspaceId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "GoalVersion" WHERE "id" = ${input.goalVersionId}::uuid AND "organizationId" = ${versionProbe.organizationId}::uuid AND "workspaceId" = ${input.workspaceId}::uuid FOR UPDATE`;
    const version = await tx.goalVersion.findUnique({ where: { id: input.goalVersionId } });
    if (!version || version.workspaceId !== input.workspaceId || version.organizationId !== versionProbe.organizationId) throw new CloudDomainError("GOAL_VERSION_NOT_FOUND", "goal version was not found", 404);
    const versionGoal = await tx.goal.findUnique({ where: { id: version.goalId } });
    if (!versionGoal) throw new CloudDomainError("GOAL_NOT_FOUND", "Goal was not found", 404);
    assertGoalIsResumable(versionGoal);
    parseGoalVersionStatus(input.toStatus);
    if (!allowedTransitions[version.status as GoalVersionStatus].includes(input.toStatus)) throw new CloudDomainError("GOAL_VERSION_TRANSITION_INVALID", "GoalVersion lifecycle transition is not permitted", 409);
    if (input.toStatus === "ACTIVE") {
      const active = await tx.goalVersion.findFirst({ where: { goalId: version.goalId, status: "ACTIVE", id: { not: version.id } } });
      if (active) throw new CloudDomainError("ACTIVE_GOAL_VERSION_EXISTS", "a Goal may have only one ACTIVE GoalVersion", 409);
    }
    const updated = await tx.goalVersion.update({ where: { id: version.id }, data: { status: input.toStatus } });
    await tx.auditEvent.create({ data: { organizationId: version.organizationId, actorUserId: input.actorUserId, action: "GOAL_VERSION_TRANSITIONED", resourceType: "GOAL_VERSION", resourceId: version.id, metadata: { fromStatus: version.status, toStatus: input.toStatus, changeReason: input.changeReason, diffDigest: input.diffDigest, evidenceValidityImpact: input.evidenceValidityImpact, planInvalidationAssessment: input.planInvalidationAssessment } } });
    return updated;
  });
}

export async function bindGoalRepository(
  prisma: PrismaClient,
  actorUserId: string,
  input: unknown,
): Promise<GoalRepoBindingReadback> {
  const request = parseGoalVersionBindingRequest(input);
  const canonicalRemoteIdentity = normalizeRemoteIdentity(request.canonicalRemoteIdentity);
  const branch = normalizeBranch(request.branch);
  return (prisma as Db).$transaction(async (tx: any) => {
    const sessionProbe = await tx.controlSession.findUnique({ where: { id: request.sessionId } });
    if (!sessionProbe) throw new CloudDomainError("SESSION_NOT_ACTIVE", "control session is not active or outside workspace", 409);
    await lockAuthorityScope(tx, sessionProbe.organizationId, sessionProbe.workspaceId);
    const actorMembership = await lockActorMembership(tx, actorUserId, sessionProbe.workspaceId);
    await tx.$queryRaw`SELECT "id" FROM "ControlSession" WHERE "id" = ${request.sessionId}::uuid FOR UPDATE`;
    if (sessionProbe.membershipId) await tx.$queryRaw`SELECT "id" FROM "Membership" WHERE "id" = ${sessionProbe.membershipId}::uuid AND "workspaceId" = ${sessionProbe.workspaceId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "Device" WHERE "id" = ${sessionProbe.deviceId}::uuid AND "workspaceId" = ${sessionProbe.workspaceId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "LogicalRepository" WHERE "id" = ${request.repositoryId}::uuid AND "organizationId" = ${sessionProbe.organizationId}::uuid AND "workspaceId" = ${sessionProbe.workspaceId}::uuid FOR UPDATE`;
    if (sessionProbe.membershipId) await tx.$queryRaw`SELECT "id" FROM "MembershipRepositoryAssignment" WHERE "membershipId" = ${sessionProbe.membershipId}::uuid AND "repositoryId" = ${request.repositoryId}::uuid AND "workspaceId" = ${sessionProbe.workspaceId}::uuid FOR UPDATE`;
    const lockedSession = await tx.controlSession.findUnique({ where: { id: request.sessionId } });
    const lockedOrganization = await tx.organization.findUnique({ where: { id: sessionProbe.organizationId } });
    const lockedWorkspace = await tx.workspace.findUnique({ where: { id: sessionProbe.workspaceId } });
    const lockedMembership = lockedSession?.membershipId ? await tx.membership.findUnique({ where: { id_workspaceId: { id: lockedSession.membershipId, workspaceId: lockedSession.workspaceId } } }) : null;
    const lockedDevice = await tx.device.findUnique({ where: { id: sessionProbe.deviceId } });
    const lockedRepository = await tx.logicalRepository.findUnique({ where: { id: request.repositoryId } });
    const lockedAssignment = lockedSession?.membershipId ? await tx.membershipRepositoryAssignment.findUnique({ where: { membershipId_repositoryId: { membershipId: lockedSession.membershipId, repositoryId: request.repositoryId } } }) : null;
    assertActiveAuthorityScope({ organization: lockedOrganization, workspace: lockedWorkspace }, sessionProbe.organizationId, sessionProbe.workspaceId);
    if (!lockedSession || lockedSession.status !== "ACTIVE" || lockedSession.workspaceId !== request.workspaceId || lockedSession.membershipId !== lockedMembership?.id || lockedSession.authorityRevision !== request.expectedAuthorityRevision) throw new CloudDomainError("STALE_AUTHORITY_REVISION", "authority or session scope changed", 409);
    if (!lockedMembership || lockedMembership.status !== "ACTIVE" || lockedMembership.workspaceId !== lockedSession.workspaceId) throw new CloudDomainError("MEMBERSHIP_AUTHORITY_INVALID", "session membership is not active in the workspace", 403);
    assertActorMembership(actorMembership, sessionProbe.workspaceId);
    if (!lockedDevice || lockedDevice.status !== "ACTIVE" || lockedDevice.organizationId !== sessionProbe.organizationId || lockedDevice.workspaceId !== lockedSession.workspaceId || lockedDevice.membershipId !== lockedMembership.id) throw new CloudDomainError("DEVICE_AUTHORITY_INVALID", "session device is not active or membership-bound", 403);
    if (!lockedRepository || lockedRepository.status !== "ACTIVE" || lockedRepository.organizationId !== sessionProbe.organizationId || lockedRepository.workspaceId !== lockedSession.workspaceId) throw new CloudDomainError("REPOSITORY_ASSIGNMENT_REQUIRED", "repository is not active in the session workspace", 403);
    if (!lockedAssignment || lockedAssignment.workspaceId !== lockedSession.workspaceId) throw new CloudDomainError("REPOSITORY_ASSIGNMENT_REQUIRED", "repository is not assigned to the current session membership", 403);
    const session = lockedSession;
    const goal = await tx.goal.findUnique({ where: { id: request.goalId } });
    await tx.$queryRaw`SELECT "id" FROM "GoalVersion" WHERE "id" = ${request.goalVersionId}::uuid FOR UPDATE`;
    const version = await tx.goalVersion.findUnique({ where: { id: request.goalVersionId } });
    if (!goal || !version || goal.workspaceId !== request.workspaceId || version.goalId !== goal.id || version.workspaceId !== goal.workspaceId) throw new CloudDomainError("GOAL_VERSION_NOT_FOUND", "explicit goal version was not found", 404);
    if (!goal.codexGoalId) throw new CloudDomainError("PROVIDER_GOAL_REQUIRED", "formal Goal repository binding requires a provider Goal identity", 409);
    assertGoalIsResumable(goal);
    if (version.status !== "ACTIVE") throw new CloudDomainError("GOAL_VERSION_NOT_ACTIVATABLE", "GoalVersion must be ACTIVE before binding", 409);
    const repository = lockedRepository;
    if (!repository.normalizedRemoteIdentity || !repository.defaultBranch) throw new CloudDomainError("REPOSITORY_IDENTITY_INCOMPLETE", "repository remote identity and default branch must be authoritative before binding", 409);
    if (repository.normalizedRemoteIdentity !== canonicalRemoteIdentity || repository.defaultBranch !== branch) throw new CloudDomainError("REPOSITORY_IDENTITY_MISMATCH", "repository identity does not match registry", 409);
    const current = lockedSession;
    const nextAuthorityRevision = current.authorityRevision + 1;
    const binding = await tx.goalRepoBinding.create({ data: { id: randomUUID(), organizationId: current.organizationId, workspaceId: current.workspaceId, sessionId: current.id, goalId: goal.id, goalVersionId: version.id, goalVersion: version.version, legacyActiveGoalRef: goal.codexGoalId, repositoryId: repository.id, canonicalRemoteIdentity, branch, inheritedHead: request.inheritedHead, inheritedStatusDigest: request.inheritedStatusDigest, authorityRevision: nextAuthorityRevision, boundByUserId: actorUserId } });
    await tx.controlSession.update({ where: { id: current.id }, data: { currentGoalRepoBindingId: binding.id, currentGoalRepoBindingOrganizationId: binding.organizationId, currentGoalRepoBindingWorkspaceId: binding.workspaceId, repositoryId: repository.id, activeGoalRef: goal.codexGoalId, authorityRevision: { increment: 1 } } });
    await tx.readonlyCapability.updateMany({ where: { sessionId: current.id, revokedAt: null }, data: { revokedAt: new Date() } });
    await tx.auditEvent.create({ data: { organizationId: current.organizationId, actorUserId, action: "GOAL_REPO_BINDING_CREATED", resourceType: "GOAL_REPO_BINDING", resourceId: binding.id, metadata: { authorityRevisionBefore: current.authorityRevision, authorityRevisionAfter: nextAuthorityRevision, goalVersion: version.version } } });
    return { bindingId: binding.id, workspaceId: binding.workspaceId, sessionId: binding.sessionId, goalId: binding.goalId, goalVersionId: binding.goalVersionId, goalVersion: binding.goalVersion, legacyActiveGoalRef: binding.legacyActiveGoalRef, repositoryId: binding.repositoryId, canonicalRemoteIdentity: binding.canonicalRemoteIdentity, branch: binding.branch, inheritedHead: binding.inheritedHead, inheritedStatusDigest: binding.inheritedStatusDigest, authorityRevision: binding.authorityRevision, boundAt: binding.boundAt.toISOString(), boundByUserId: binding.boundByUserId } satisfies GoalRepoBindingReadback;
  });
}

export async function getCurrentGoalRepositoryBinding(prisma: PrismaClient, sessionId: string): Promise<GoalRepoBindingReadback | null> {
  const session = await (prisma as Db).controlSession.findUnique({ where: { id: sessionId }, include: { currentGoalRepoBinding: true } });
  const binding = session?.currentGoalRepoBinding;
  if (!binding) return null;
  return { bindingId: binding.id, workspaceId: binding.workspaceId, sessionId: binding.sessionId, goalId: binding.goalId, goalVersionId: binding.goalVersionId, goalVersion: binding.goalVersion, legacyActiveGoalRef: binding.legacyActiveGoalRef, repositoryId: binding.repositoryId, canonicalRemoteIdentity: binding.canonicalRemoteIdentity, branch: binding.branch, inheritedHead: binding.inheritedHead, inheritedStatusDigest: binding.inheritedStatusDigest, authorityRevision: binding.authorityRevision, boundAt: binding.boundAt.toISOString(), boundByUserId: binding.boundByUserId };
}

export interface RepositoryExecutionReadback {
  goalId: string;
  goalRef: string;
  goalRepoBindingId: string;
  providerGoalId: string;
  providerThreadBindingId: string;
  providerThreadId: string;
  reusable: boolean;
  objective: string | null;
  executionState: "ACTIVE_ATTESTED" | "TERMINAL" | "BOUND_NOT_PROVEN";
  observedAt: string | null;
  expiresAt: string | null;
  terminalDisposition: string | null;
  terminalAt: string | null;
}

export interface RepositoryExecutionCoverage {
  completeness: "COMPLETE" | "PARTIAL";
  returnedCount: number;
  truncated: boolean;
}

export interface RepositoryExecutionReadbackResult {
  executions: RepositoryExecutionReadback[];
  coverage: RepositoryExecutionCoverage;
}

/**
 * Compose a bounded Repo-wide execution surface from existing Goal bindings.
 * This deliberately lives outside AuthoritativeGoalRepoBindingReadback, which
 * remains scoped to the current Goal. No new persistence or lifecycle is
 * introduced here.
 */
export async function getRepositoryExecutionReadback(
  prisma: PrismaClient,
  scope: { organizationId: string; workspaceId: string; repositoryId: string },
): Promise<RepositoryExecutionReadbackResult> {
  const db = prisma as Db;
  // Compose the bounded relation set from one repeatable snapshot when the
  // caller provides a Prisma client. Test doubles and transaction clients do
  // not expose $transaction, so they use the same composition directly.
  if (typeof db.$transaction === "function") {
    return db.$transaction((tx: any) => getRepositoryExecutionReadback(tx as PrismaClient, scope), { isolationLevel: "Serializable" });
  }
  if (!db.goalRepoBinding?.findMany || !db.providerGoalBindingAttestation?.findMany) return { executions: [], coverage: { completeness: "COMPLETE", returnedCount: 0, truncated: false } };
  const bindings = await db.goalRepoBinding.findMany({
    where: { organizationId: scope.organizationId, workspaceId: scope.workspaceId, repositoryId: scope.repositoryId },
    orderBy: [{ boundAt: "desc" }],
    take: 17,
    include: { goal: true },
  });
  if (!Array.isArray(bindings) || bindings.length === 0) return { executions: [], coverage: { completeness: "COMPLETE", returnedCount: 0, truncated: false } };
  const scopedBindings = bindings.filter((binding: any) => binding.organizationId === scope.organizationId && binding.workspaceId === scope.workspaceId && binding.repositoryId === scope.repositoryId);
  const bindingById = new Map<string, any>(scopedBindings.slice(0, 16).map((binding: any) => [binding.id, binding]));
  let truncated = scopedBindings.length > 16;
  const threadRows = db.providerThreadBinding?.findMany
    ? await db.providerThreadBinding.findMany({
      where: {
        organizationId: scope.organizationId,
        workspaceId: scope.workspaceId,
        goalId: { in: scopedBindings.slice(0, 16).map((binding: any) => binding.goalId) },
      },
      orderBy: [{ updatedAt: "desc" }],
      take: 65,
    })
    : [];
  const threads = Array.isArray(threadRows) ? threadRows : [];
  const threadById = new Map<string, any>(threads.map((thread: any) => [thread.id, thread]));
  const attestations = await db.providerGoalBindingAttestation.findMany({
    where: {
      organizationId: scope.organizationId,
      workspaceId: scope.workspaceId,
      repositoryId: scope.repositoryId,
      goalRepoBindingId: { in: scopedBindings.slice(0, 16).map((binding: any) => binding.id) },
    },
    orderBy: [{ observedAt: "desc" }, { expiresAt: "desc" }],
    take: 65,
    include: { providerThreadBinding: true },
  });
  const now = Date.now();
  const result = new Map<string, RepositoryExecutionReadback>();
  for (const attestation of Array.isArray(attestations) ? attestations : []) {
    const binding = bindingById.get(attestation.goalRepoBindingId);
    const thread = threadById.get(attestation.providerThreadBindingId) ?? attestation.providerThreadBinding;
    if (!binding || !thread) continue;
    if (
      binding.organizationId !== scope.organizationId
      || binding.workspaceId !== scope.workspaceId
      || binding.repositoryId !== scope.repositoryId
      || attestation.organizationId !== scope.organizationId
      || attestation.workspaceId !== scope.workspaceId
      || attestation.repositoryId !== scope.repositoryId
      || attestation.sessionId !== binding.sessionId
      || attestation.goalId !== binding.goalId
      || attestation.goalVersionId !== binding.goalVersionId
      || attestation.goalVersion !== binding.goalVersion
      || attestation.providerThreadBindingId !== thread.id
      || attestation.providerGoalId !== thread.providerGoalId
      || attestation.providerThreadId !== thread.providerThreadId
      || binding.legacyActiveGoalRef !== binding.goal?.codexGoalId
      || thread.providerGoalId !== binding.legacyActiveGoalRef
      || attestation.providerGoalId !== binding.legacyActiveGoalRef
      || thread.organizationId !== scope.organizationId
      || thread.workspaceId !== scope.workspaceId
      || thread.goalId !== binding.goalId
    ) continue;
    if (result.has(thread.id)) continue;
    const observed = new Date(attestation.observedAt);
    const expires = new Date(attestation.expiresAt);
    const freshActive = attestation.observedState === "ACTIVE" && Number.isFinite(observed.getTime()) && Number.isFinite(expires.getTime()) && observed.getTime() <= now && expires.getTime() > now;
    const terminalAt = thread.terminalAt ? new Date(thread.terminalAt) : null;
    const terminal = Boolean(thread.terminalDisposition && terminalAt && Number.isFinite(terminalAt.getTime()));
    result.set(thread.id, {
      goalId: binding.goalId,
      goalRef: binding.goal?.codexGoalId ?? binding.legacyActiveGoalRef,
      goalRepoBindingId: binding.id,
      providerGoalId: thread.providerGoalId,
      providerThreadBindingId: thread.id,
      providerThreadId: thread.providerThreadId,
      reusable: thread.reusable,
      objective: freshActive ? attestation.objective : null,
      executionState: terminal ? "TERMINAL" : freshActive ? "ACTIVE_ATTESTED" : "BOUND_NOT_PROVEN",
      observedAt: Number.isFinite(observed.getTime()) ? observed.toISOString() : null,
      expiresAt: Number.isFinite(expires.getTime()) ? expires.toISOString() : null,
      terminalDisposition: terminal ? thread.terminalDisposition : null,
      terminalAt: terminal ? terminalAt!.toISOString() : null,
    });
    if (result.size >= 17) { truncated = true; break; }
  }
  // ProviderThreadBinding has no repository binding identity. Without an
  // attestation carrying the exact goalRepoBindingId/repositoryId, a
  // historical thread cannot safely be attributed from goalId alone; exclude
  // it from this Repo-wide surface rather than guessing.
  const executions = [...result.values()];
  if (executions.length > 16) truncated = true;
  return { executions: executions.slice(0, 16), coverage: { completeness: truncated ? "PARTIAL" : "COMPLETE", returnedCount: Math.min(executions.length, 16), truncated } };
}

export async function getAuthoritativeGoalRepoBindingReadback(prisma: PrismaClient, sessionId: string): Promise<AuthoritativeGoalRepoBindingReadback> {
  return (prisma as Db).$transaction(async (tx: any) => {
    const session = await tx.controlSession.findUnique({ where: { id: sessionId }, include: { currentGoalRepoBinding: true } });
    if (!session || session.status !== "ACTIVE") throw new CloudDomainError("SESSION_NOT_ACTIVE", "control session is not active", 409);
    const binding = session.currentGoalRepoBinding;
    if (!binding || !session.currentGoalRepoBindingId || binding.id !== session.currentGoalRepoBindingId) throw new CloudDomainError("GOAL_REPO_BINDING_NOT_FOUND", "the current Goal repository binding was not found", 404);
    if (binding.organizationId !== session.organizationId || binding.workspaceId !== session.workspaceId || binding.sessionId !== session.id || binding.repositoryId !== session.repositoryId || binding.authorityRevision !== session.authorityRevision || binding.legacyActiveGoalRef !== session.activeGoalRef || session.currentGoalRepoBindingOrganizationId !== binding.organizationId || session.currentGoalRepoBindingWorkspaceId !== binding.workspaceId) throw new CloudDomainError("STALE_AUTHORITY_REVISION", "the current Goal repository binding is stale", 409);
    const [organization, workspace, repository, goal, goalVersion, disposition, membership, device, assignment, providerThread, providerAttestation, repositoryLocation] = await Promise.all([
      tx.organization.findUnique({ where: { id: session.organizationId } }),
      tx.workspace.findUnique({ where: { id: session.workspaceId } }),
      tx.logicalRepository.findUnique({ where: { id: binding.repositoryId } }),
      tx.goal.findUnique({ where: { id: binding.goalId } }),
      tx.goalVersion.findUnique({ where: { id: binding.goalVersionId } }),
      tx.goalLifecycleDisposition.findUnique({ where: { goalId_organizationId_workspaceId: { goalId: binding.goalId, organizationId: binding.organizationId, workspaceId: binding.workspaceId } } }),
      session.membershipId ? tx.membership.findUnique({ where: { id_workspaceId: { id: session.membershipId, workspaceId: session.workspaceId } } }) : null,
      tx.device.findUnique({ where: { id: session.deviceId } }),
      session.membershipId && tx.membershipRepositoryAssignment?.findUnique ? tx.membershipRepositoryAssignment.findUnique({ where: { membershipId_repositoryId: { membershipId: session.membershipId, repositoryId: binding.repositoryId } } }) : null,
      tx.providerThreadBinding?.findUnique
        ? tx.providerThreadBinding.findUnique({ where: { providerGoalId: binding.legacyActiveGoalRef } })
        : tx.providerThreadBinding?.findFirst
          ? tx.providerThreadBinding.findFirst({ where: { organizationId: binding.organizationId, workspaceId: binding.workspaceId, goalId: binding.goalId, providerGoalId: binding.legacyActiveGoalRef } })
          : null,
      tx.providerGoalBindingAttestation?.findFirst
        ? tx.providerGoalBindingAttestation.findFirst({ where: { organizationId: binding.organizationId, workspaceId: binding.workspaceId, goalId: binding.goalId, goalRepoBindingId: binding.id, providerGoalId: binding.legacyActiveGoalRef }, orderBy: [{ expiresAt: "desc" }, { observedAt: "desc" }] })
        : null,
      tx.deviceRepositoryLocation?.findUnique
        ? tx.deviceRepositoryLocation.findUnique({ where: { deviceId_repositoryId: { deviceId: session.deviceId, repositoryId: binding.repositoryId } } })
        : null,
    ]);
    if (!organization?.active || !workspace?.active || workspace.organizationId !== session.organizationId || !repository || repository.status !== "ACTIVE" || repository.organizationId !== session.organizationId || repository.workspaceId !== session.workspaceId || repository.normalizedRemoteIdentity !== binding.canonicalRemoteIdentity || repository.defaultBranch !== binding.branch || !membership || membership.status !== "ACTIVE" || !["workspace_owner", "workspace_admin"].includes(membership.role) || membership.workspaceId !== session.workspaceId || (tx.membershipRepositoryAssignment?.findUnique && (!assignment || assignment.workspaceId !== session.workspaceId || assignment.membershipId !== session.membershipId || assignment.repositoryId !== binding.repositoryId)) || !device || device.status !== "ACTIVE" || device.organizationId !== session.organizationId || device.workspaceId !== session.workspaceId || device.membershipId !== membership.id || !goal || goal.id !== binding.goalId || goal.organizationId !== session.organizationId || goal.workspaceId !== session.workspaceId || !goal.codexGoalId || goal.codexGoalId !== binding.legacyActiveGoalRef || !goalVersion || goalVersion.id !== binding.goalVersionId || goalVersion.goalId !== goal.id || goalVersion.organizationId !== session.organizationId || goalVersion.workspaceId !== session.workspaceId || goalVersion.version !== binding.goalVersion || goalVersion.status !== "ACTIVE" || typeof goalVersion.contractDigest !== "string" || !/^[a-f0-9]{64}$/i.test(goalVersion.contractDigest) || !Number.isInteger(goalVersion.contractSchemaVersion) || goalVersion.contractSchemaVersion < 1 || !(binding.boundAt instanceof Date ? Number.isFinite(binding.boundAt.getTime()) : Number.isFinite(Date.parse(binding.boundAt)))) throw new CloudDomainError("REPOSITORY_BINDING_MISMATCH", "the formal Goal repository authority is inconsistent", 409);
    let validatedContractPayload: GoalContractPayload;
    try {
      validatedContractPayload = parseGoalContractPayload(goalVersion.contractPayload, goalVersion.contractSchemaVersion);
      if (digest(validatedContractPayload, goalVersion.contractSchemaVersion) !== goalVersion.contractDigest.toLowerCase()) throw new Error("contract digest mismatch");
    } catch { throw new CloudDomainError("REPOSITORY_BINDING_MISMATCH", "the GoalVersion contract authority is invalid", 409); }
    let planloopDisposition: AuthoritativeGoalRepoBindingReadback["goal"]["planloopDisposition"] = null;
    let providerState: AuthoritativeGoalRepoBindingReadback["goal"]["providerState"] = null;
    if (disposition) {
      try { planloopDisposition = parseGoalRuntimeDisposition(disposition.disposition) === "BLOCKED_MATERIAL" ? "BLOCKED_MATERIAL" : null; providerState = parseProviderGoalState(disposition.providerState); }
      catch { throw new CloudDomainError("REPOSITORY_BINDING_MISMATCH", "the Goal lifecycle authority is invalid", 409); }
    }
    if ((goal.runtimeDisposition ?? null) !== planloopDisposition || (planloopDisposition === null && goal.status === "BLOCKED") || (planloopDisposition !== null && goal.status !== "BLOCKED")) throw new CloudDomainError("REPOSITORY_BINDING_MISMATCH", "the Goal lifecycle authority is inconsistent", 409);
    if (providerThread && (providerThread.organizationId !== binding.organizationId || providerThread.workspaceId !== binding.workspaceId || providerThread.goalId !== binding.goalId || providerThread.providerGoalId !== binding.legacyActiveGoalRef)) {
      throw new CloudDomainError("REPOSITORY_BINDING_MISMATCH", "the provider thread binding is outside the current Goal scope", 409);
    }
    const now = Date.now();
    const attestationInScope = providerAttestation && providerAttestation.providerThreadBindingId === providerThread?.id && providerAttestation.organizationId === binding.organizationId && providerAttestation.workspaceId === binding.workspaceId && providerAttestation.goalId === binding.goalId && providerAttestation.goalRepoBindingId === binding.id && providerAttestation.repositoryId === binding.repositoryId && providerAttestation.sessionId === binding.sessionId && providerAttestation.providerGoalId === providerThread?.providerGoalId && providerAttestation.providerThreadId === providerThread?.providerThreadId;
    const observedAt = attestationInScope && Number.isFinite(new Date(providerAttestation.observedAt).getTime()) ? new Date(providerAttestation.observedAt) : null;
    const expiresAt = attestationInScope && Number.isFinite(new Date(providerAttestation.expiresAt).getTime()) ? new Date(providerAttestation.expiresAt) : null;
    const activeAttested = Boolean(attestationInScope && providerAttestation.observedState === "ACTIVE" && observedAt && expiresAt && observedAt.getTime() <= now && expiresAt.getTime() > now);
    const currentLocationInScope = Boolean(
      repositoryLocation
      && repositoryLocation.id
      && repositoryLocation.organizationId === session.organizationId
      && repositoryLocation.workspaceId === session.workspaceId
      && repositoryLocation.membershipId === session.membershipId
      && repositoryLocation.deviceId === session.deviceId
      && repositoryLocation.repositoryId === binding.repositoryId
      && typeof repositoryLocation.canonicalRepoPathHash === "string"
      && /^[a-f0-9]{64}$/i.test(repositoryLocation.canonicalRepoPathHash)
      && Number.isInteger(repositoryLocation.locationRevision)
      && repositoryLocation.locationRevision >= 1
      && Number.isFinite(new Date(repositoryLocation.observedAt).getTime()),
    );
    // ProviderGoalBindingAttestation is only a usable location snapshot while
    // it still names the current DeviceRepositoryLocation revision/path. A
    // registry update therefore invalidates the attestation instead of
    // allowing a stale path projection to survive its original expiry window.
    const locationFresh = Boolean(
      currentLocationInScope
      && attestationInScope
      && providerAttestation.deviceRepositoryLocationId === repositoryLocation.id
      && providerAttestation.deviceRepositoryLocationRevision === repositoryLocation.locationRevision
      && typeof providerAttestation.deviceRepositoryPathDigest === "string"
      && providerAttestation.deviceRepositoryPathDigest.toLowerCase() === repositoryLocation.canonicalRepoPathHash.toLowerCase()
      && new Date(providerAttestation.deviceRepositoryObservedAt).getTime() === new Date(repositoryLocation.observedAt).getTime(),
    );
    const activeLocationAttested = activeAttested && locationFresh;
    const terminalAt = providerThread?.terminalAt ? new Date(providerThread.terminalAt) : null;
    const terminalProven = Boolean(providerThread?.terminalDisposition && terminalAt && Number.isFinite(terminalAt.getTime()));
    const executionState = terminalProven ? "TERMINAL" : activeLocationAttested ? "ACTIVE_ATTESTED" : "BOUND_NOT_PROVEN";
    return { authority: "CLOUD_AUTHORITATIVE", source: "cloud_control_plane", goal: { goalId: goal.id, workspaceId: goal.workspaceId, organizationId: goal.organizationId, codexGoalId: goal.codexGoalId, planloopDisposition, providerState }, goalVersion: { goalVersionId: goalVersion.id, goalVersion: goalVersion.version, contractDigest: goalVersion.contractDigest.toLowerCase(), contractSchemaVersion: goalVersion.contractSchemaVersion, ...(validatedContractPayload.architectureInvariants ? { architectureInvariants: validatedContractPayload.architectureInvariants } : {}) }, providerThread: providerThread ? { providerGoalId: providerThread.providerGoalId, providerThreadId: providerThread.providerThreadId, reusable: providerThread.reusable, executionState, objective: activeLocationAttested ? (providerAttestation?.objective ?? null) : null, observedAt: observedAt?.toISOString() ?? null, expiresAt: expiresAt?.toISOString() ?? null, terminalDisposition: terminalProven ? providerThread.terminalDisposition : null, terminalAt: terminalProven ? terminalAt!.toISOString() : null } : null, repositoryLocation: activeLocationAttested && repositoryLocation
      ? { pathDigest: repositoryLocation.canonicalRepoPathHash.toLowerCase(), locationRevision: repositoryLocation.locationRevision }
      : null, binding: { bindingId: binding.id, workspaceId: binding.workspaceId, sessionId: binding.sessionId, goalId: binding.goalId, goalVersionId: binding.goalVersionId, goalVersion: binding.goalVersion, legacyActiveGoalRef: binding.legacyActiveGoalRef, repositoryId: binding.repositoryId, canonicalRemoteIdentity: binding.canonicalRemoteIdentity, branch: binding.branch, inheritedHead: binding.inheritedHead, inheritedStatusDigest: binding.inheritedStatusDigest, authorityRevision: binding.authorityRevision, boundAt: new Date(binding.boundAt).toISOString() } } satisfies AuthoritativeGoalRepoBindingReadback;
  }, { isolationLevel: "Serializable" });
}
