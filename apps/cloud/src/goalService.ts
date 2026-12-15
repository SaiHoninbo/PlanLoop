import { createHash, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import {
  parseGoalLifecycleStatus,
  parseGoalRuntimeDisposition,
  parseGoalSuccessorRequest,
  parseProviderGoalState,
  parseTerminalizeBlockedGoalRequest,
  GOAL_CANONICAL_STATES,
  type GoalLifecycleReadback,
  type CloudGoalLifecycleCloseoutReadback,
  type GoalSuccessorRequest,
  type TerminalizeBlockedGoalRequest,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import { assertAuthoritativePredecessorCustody } from "./goalGitCustodyService.js";

type Db = PrismaClient & Record<string, any>;
type Tx = any;

function requiredText(value: string, name: string): string {
  const normalized = value.trim();
  if (!normalized || normalized.length > 2048) throw new CloudDomainError("LIFECYCLE_INPUT_INVALID", `${name} must be a non-empty bounded string`, 400);
  return normalized;
}

function deny(code: string, message: string, status = 409): never {
  throw new CloudDomainError(code, message, status);
}

function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, item]) => `${JSON.stringify(key)}:${stableSerialize(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function requestDigest(value: unknown): string {
  // `terminalizationMode` was added after bound-mode dispositions already
  // existed.  Keep the default BOUND_GOAL request byte-compatible with the
  // legacy payload so an idempotent retry cannot be rejected merely because
  // the parser now materializes the default.  Administrative recovery is an
  // explicit new operation and therefore remains part of its digest.
  let digestMaterial = value;
  if (value && typeof value === "object" && !Array.isArray(value) &&
      (value as Record<string, unknown>).terminalizationMode === "BOUND_GOAL") {
    const { terminalizationMode: _terminalizationMode, ...legacyShape } = value as Record<string, unknown>;
    digestMaterial = legacyShape;
  }
  return createHash("sha256").update(stableSerialize(digestMaterial)).digest("hex");
}

async function lockGoal(tx: Tx, goalId: string): Promise<any | null> {
  await tx.$queryRaw`SELECT "id" FROM "Goal" WHERE "id" = ${goalId}::uuid FOR UPDATE`;
  return tx.goal.findUnique({ where: { id: goalId } });
}

async function lockDisposition(tx: Tx, goalId: string, organizationId: string, workspaceId: string): Promise<any | null> {
  await tx.$queryRaw`SELECT "id" FROM "GoalLifecycleDisposition" WHERE "goalId" = ${goalId}::uuid AND "organizationId" = ${organizationId}::uuid AND "workspaceId" = ${workspaceId}::uuid FOR UPDATE`;
  return tx.goalLifecycleDisposition.findUnique({ where: { goalId_organizationId_workspaceId: { goalId, organizationId, workspaceId } } });
}

async function assertActor(tx: Tx, actorUserId: string, workspaceId: string): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "Membership" WHERE "userId" = ${actorUserId}::uuid AND "workspaceId" = ${workspaceId}::uuid FOR UPDATE`;
  const membership = await tx.membership.findFirst({ where: { userId: actorUserId, workspaceId }, orderBy: { id: "asc" } });
  if (!membership || membership.status !== "ACTIVE" || !["workspace_owner", "workspace_admin"].includes(membership.role)) {
    throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "an active workspace administrator is required", 403);
  }
}

function assertActorMembershipRow(membership: any | null, actorUserId: string, workspaceId: string): void {
  if (!membership || membership.userId !== actorUserId || membership.status !== "ACTIVE" || membership.workspaceId !== workspaceId || !["workspace_owner", "workspace_admin"].includes(membership.role)) {
    throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "an active workspace administrator is required", 403);
  }
}

async function assertScope(tx: Tx, organizationId: string, workspaceId: string): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id" = ${organizationId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "Workspace" WHERE "id" = ${workspaceId}::uuid AND "organizationId" = ${organizationId}::uuid FOR UPDATE`;
  const organization = await tx.organization.findUnique({ where: { id: organizationId } });
  const workspace = await tx.workspace.findUnique({ where: { id: workspaceId } });
  if (!organization?.active || !workspace?.active || workspace.organizationId !== organizationId) {
    throw new CloudDomainError("WORKSPACE_AUTHORITY_INVALID", "organization and workspace authority must be active", 403);
  }
}

/** Acquire scope rows before the Goal row so Goal lifecycle transactions share
 * the WriterLease lock order (Organization, Workspace, then Goal). */
async function lockScopedGoal(tx: Tx, goalId: string, workspaceId: string): Promise<any | null> {
  const seed = await tx.goal.findUnique({ where: { id: goalId } });
  if (!seed || seed.workspaceId !== workspaceId) return null;
  await assertScope(tx, seed.organizationId, seed.workspaceId);
  const goal = await lockGoal(tx, goalId);
  if (!goal || goal.organizationId !== seed.organizationId || goal.workspaceId !== seed.workspaceId) return null;
  return goal;
}

async function lockMembership(tx: Tx, membershipId: string, workspaceId: string): Promise<any | null> {
  await tx.$queryRaw`SELECT "id" FROM "Membership" WHERE "id" = ${membershipId}::uuid AND "workspaceId" = ${workspaceId}::uuid FOR UPDATE`;
  return tx.membership.findUnique({ where: { id_workspaceId: { id: membershipId, workspaceId } } });
}

async function lockSession(tx: Tx, sessionId: string, organizationId: string, workspaceId: string): Promise<any | null> {
  await tx.$queryRaw`SELECT "id" FROM "ControlSession" WHERE "id" = ${sessionId}::uuid AND "organizationId" = ${organizationId}::uuid AND "workspaceId" = ${workspaceId}::uuid FOR UPDATE`;
  return tx.controlSession.findUnique({ where: { id: sessionId } });
}

async function lockDevice(tx: Tx, deviceId: string, organizationId: string, workspaceId: string): Promise<any | null> {
  await tx.$queryRaw`SELECT "id" FROM "Device" WHERE "id" = ${deviceId}::uuid AND "organizationId" = ${organizationId}::uuid AND "workspaceId" = ${workspaceId}::uuid FOR UPDATE`;
  return tx.device.findUnique({ where: { id: deviceId } });
}

async function lockProviderThread(tx: Tx, providerThreadId: string): Promise<any | null> {
  await tx.$queryRaw`SELECT "id" FROM "ProviderThreadBinding" WHERE "providerThreadId" = ${providerThreadId} FOR UPDATE`;
  return tx.providerThreadBinding.findUnique({ where: { providerThreadId } });
}

async function readback(tx: Tx, goalId: string): Promise<GoalLifecycleReadback> {
  const goal = await tx.goal.findUnique({ where: { id: goalId } });
  if (!goal) throw new CloudDomainError("GOAL_NOT_FOUND", "goal was not found", 404);
  const disposition = await tx.goalLifecycleDisposition.findUnique({
    where: { goalId_organizationId_workspaceId: { goalId, organizationId: goal.organizationId, workspaceId: goal.workspaceId } },
  });
  const succession = disposition ? await tx.goalSuccession.findUnique({ where: { predecessorDispositionId_predecessorDispositionOrganizationId_predecessorDispositionWorkspaceId: { predecessorDispositionId: disposition.id, predecessorDispositionOrganizationId: goal.organizationId, predecessorDispositionWorkspaceId: goal.workspaceId } } }) : null;
  const closeout = tx.goalLifecycleCloseout?.findFirst ? await tx.goalLifecycleCloseout.findFirst({ where: { goalId: goal.id, organizationId: goal.organizationId, workspaceId: goal.workspaceId } }) : null;
  const closeoutReadback: CloudGoalLifecycleCloseoutReadback | null = closeout ? {
    id: closeout.id,
    workspaceId: closeout.workspaceId,
    organizationId: closeout.organizationId,
    goalId: closeout.goalId,
    dispositionId: closeout.dispositionId,
    codexGoalId: goal.codexGoalId ?? "",
    providerGoalId: closeout.providerGoalId,
    providerThreadId: closeout.providerThreadId,
    providerAttestationId: closeout.providerAttestationId,
    providerEvidenceDigest: closeout.providerEvidenceDigest,
    finalObservedProviderState: "BLOCKED",
    closeoutMode: closeout.closeoutMode,
    acceptedCandidateDiffSha256: closeout.acceptedCandidateDiffSha256,
    acceptedCandidateEscrowDigest: closeout.acceptedCandidateEscrowDigest ?? null,
    candidateIdentityPreserved: true,
    candidateBytesPreserved: closeout.candidateBytesPreserved,
    custodyVerificationMethod: closeout.custodyVerificationMethod,
    rewritten: false,
    planloopClosed: true,
    baselineCommit: closeout.baselineCommit,
    changedPathsDigest: closeout.changedPathsDigest,
    goalVersionId: closeout.goalVersionId,
    goalVersion: closeout.goalVersion,
    goalContractDigest: closeout.goalContractDigest,
    sessionId: closeout.sessionId,
    deviceId: closeout.deviceId,
    membershipId: closeout.membershipId,
    repositoryId: closeout.repositoryId,
    goalRepoBindingId: closeout.goalRepoBindingId,
    authorityRevision: closeout.authorityRevision,
    canonicalRemoteIdentity: closeout.canonicalRemoteIdentity,
    branch: closeout.branch,
    inheritedHead: closeout.inheritedHead,
    inheritedStatusDigest: closeout.inheritedStatusDigest,
    proofRequestId: closeout.proofRequestId,
    proofIssuedAt: new Date(closeout.proofIssuedAt).toISOString(),
    attestationExpiresAt: new Date(closeout.attestationExpiresAt).toISOString(),
    providerAttestationExpiresAt: new Date(closeout.providerAttestationExpiresAt).toISOString(),
    deviceProofDigest: closeout.deviceProofDigest,
    closeoutActorUserId: closeout.closeoutActorUserId,
    closeoutIdempotencyKey: closeout.closeoutIdempotencyKey,
    closeoutRequestDigest: closeout.closeoutRequestDigest,
    closeoutAttestationDigest: closeout.closeoutAttestationDigest,
    closedAt: new Date(closeout.closedAt).toISOString(),
    goalGitCustodyId: closeout.goalGitCustodyId ?? null,
    goalGitCustodyRevisionId: closeout.goalGitCustodyRevisionId ?? null,
    goalGitCustodyRevision: closeout.goalGitCustodyRevision ?? null,
    goalGitCustodyIdentityDigest: closeout.goalGitCustodyIdentityDigest ?? null,
  } : null;
  return {
    goalId: goal.id,
    goalStatus: parseGoalLifecycleStatus(goal.status),
    workspaceId: goal.workspaceId,
    organizationId: goal.organizationId,
    codexGoalId: goal.codexGoalId,
    planloopDisposition: disposition ? parseGoalRuntimeDisposition(disposition.disposition) : null,
    providerState: disposition ? parseProviderGoalState(disposition.providerState) : null,
    providerGoalId: disposition?.providerGoalId ?? null,
    providerThreadId: disposition?.providerThreadId ?? null,
    providerThreadReusable: disposition ? Boolean(disposition.providerThreadReusable) : null,
    terminalActorUserId: disposition?.actorUserId ?? null,
    terminalReason: disposition?.reason ?? null,
    terminalIdempotencyKey: disposition?.idempotencyKey ?? null,
    terminalAt: disposition?.terminalAt ? new Date(disposition.terminalAt).toISOString() : null,
    successorGoalId: succession?.successorGoalId ?? null,
    successorProviderGoalId: succession?.successorProviderGoalId ?? null,
    successorProviderThreadId: succession?.successorProviderThreadId ?? null,
    successorProviderState: succession?.successorProviderState === "ACTIVE" ? "ACTIVE" : null,
    closeout: closeoutReadback,
  };
}

export function assertGoalIsResumable(goal: { status?: string | null; runtimeDisposition?: string | null }): void {
  if (goal.runtimeDisposition || goal.status === "BLOCKED" || (typeof goal.status === "string" && GOAL_CANONICAL_STATES.includes(goal.status as any) && goal.status !== "ACTIVE")) {
    deny("GOAL_TERMINAL", "a terminal Goal cannot be resumed or rebound");
  }
}

export async function terminalizeBlockedGoal(prisma: PrismaClient, actorUserId: string, goalId: string, input: unknown): Promise<GoalLifecycleReadback> {
  const request: TerminalizeBlockedGoalRequest = parseTerminalizeBlockedGoalRequest(input);
  const digest = requestDigest(request);
  parseProviderGoalState(request.providerState);
  requiredText(request.providerGoalId, "providerGoalId");
  requiredText(request.providerThreadId, "providerThreadId");
  requiredText(request.reason, "reason");
  requiredText(request.idempotencyKey, "idempotencyKey");
  return (prisma as any).$transaction(async (tx: Tx) => {
    const goal = await lockScopedGoal(tx, goalId, request.workspaceId);
    if (!goal) deny("GOAL_NOT_FOUND", "goal was not found in workspace", 404);
    if (goal.codexGoalId !== request.providerGoalId) deny("PROVIDER_GOAL_ID_MISMATCH", "provider Goal identity does not match the persisted Goal", 409);
    const membership = await lockMembership(tx, request.membershipId, goal.workspaceId);
    const device = await lockDevice(tx, request.deviceId, goal.organizationId, goal.workspaceId);
    const session = await lockSession(tx, request.sessionId, goal.organizationId, goal.workspaceId);
    assertActorMembershipRow(membership, actorUserId, goal.workspaceId);
    const existing = await lockDisposition(tx, goal.id, goal.organizationId, goal.workspaceId);
    if (existing) {
      if (existing.idempotencyKey === request.idempotencyKey && existing.requestDigest === digest) return readback(tx, goal.id);
      if (existing.idempotencyKey === request.idempotencyKey) deny("GOAL_IDEMPOTENCY_CONFLICT", "the idempotency key was reused with a different lifecycle request");
      deny("GOAL_ALREADY_TERMINAL", "the Goal already has an immutable terminal disposition");
    }
    if (goal.status !== "ACTIVE" || goal.runtimeDisposition) deny("GOAL_ALREADY_TERMINAL", "only an active Goal may be terminalized");
    const terminalizationMode = request.terminalizationMode ?? "BOUND_GOAL";
    const binding = await tx.goalRepoBinding.findFirst({
      where: terminalizationMode === "ADMINISTRATIVE_PRE_BINDING_RECOVERY"
        ? { goalId: goal.id, workspaceId: goal.workspaceId, organizationId: goal.organizationId }
        : { goalId: goal.id, workspaceId: goal.workspaceId, organizationId: goal.organizationId, repositoryId: request.repositoryId },
      orderBy: { boundAt: "desc" },
    });
    if (terminalizationMode === "BOUND_GOAL" && !binding) deny("GOAL_REPOSITORY_BINDING_REQUIRED", "a repository binding is required before terminalization");
    if (terminalizationMode === "ADMINISTRATIVE_PRE_BINDING_RECOVERY" && binding) deny("GOAL_REPOSITORY_BINDING_ALREADY_EXISTS", "pre-binding recovery is only valid before a GoalRepoBinding exists");
    const repository = await tx.logicalRepository.findUnique({ where: { id: request.repositoryId } });
    const assignment = tx.membershipRepositoryAssignment?.findUnique
      ? await tx.membershipRepositoryAssignment.findUnique({ where: { membershipId_repositoryId: { membershipId: request.membershipId, repositoryId: request.repositoryId } } })
      : null;
    if (!session || session.status !== "ACTIVE" || session.authorityRevision !== request.expectedAuthorityRevision || session.deviceId !== request.deviceId || session.membershipId !== request.membershipId) deny("STALE_AUTHORITY_REVISION", "current session authority is stale", 409);
    if (terminalizationMode === "BOUND_GOAL" && (!binding ||
      session.currentGoalRepoBindingId !== binding.id ||
      session.currentGoalRepoBindingOrganizationId !== binding.organizationId ||
      session.currentGoalRepoBindingWorkspaceId !== binding.workspaceId ||
      session.repositoryId !== binding.repositoryId ||
      session.activeGoalRef !== binding.legacyActiveGoalRef)) deny("STALE_AUTHORITY_REVISION", "current session authority is stale", 409);
    if (terminalizationMode === "ADMINISTRATIVE_PRE_BINDING_RECOVERY") {
      if (session.repositoryId !== request.repositoryId) deny("REPOSITORY_AUTHORITY_INVALID", "the session repository does not match the requested repository", 403);
      if (session.currentGoalRepoBindingId !== null && session.currentGoalRepoBindingId !== undefined ||
          session.currentGoalRepoBindingOrganizationId !== null && session.currentGoalRepoBindingOrganizationId !== undefined ||
          session.currentGoalRepoBindingWorkspaceId !== null && session.currentGoalRepoBindingWorkspaceId !== undefined) deny("STALE_AUTHORITY_REVISION", "pre-binding recovery cannot use a session with a current GoalRepoBinding", 409);
      if (session.activeGoalRef !== null && session.activeGoalRef !== undefined && session.activeGoalRef !== request.providerGoalId) deny("PROVIDER_GOAL_ID_MISMATCH", "the session active Goal does not match the provider Goal", 409);
      if (tx.membershipRepositoryAssignment?.findUnique && (!assignment || assignment.organizationId !== goal.organizationId || assignment.workspaceId !== goal.workspaceId || assignment.membershipId !== request.membershipId || assignment.repositoryId !== request.repositoryId)) deny("REPOSITORY_ASSIGNMENT_REQUIRED", "the requested repository is not assigned to the active membership", 403);
    }
    if (!membership || membership.status !== "ACTIVE" || membership.workspaceId !== goal.workspaceId) deny("MEMBERSHIP_AUTHORITY_INVALID", "membership authority is not active", 403);
    if (!device || device.status !== "ACTIVE" || device.membershipId !== request.membershipId || !device.desktopLeaseExpiresAt || new Date(device.desktopLeaseExpiresAt).getTime() <= Date.now()) deny("DESKTOP_LEASE_REQUIRED", "an active desktop lease is required", 409);
    if (!repository || repository.status !== "ACTIVE" || repository.organizationId !== goal.organizationId || repository.workspaceId !== goal.workspaceId) deny("REPOSITORY_AUTHORITY_INVALID", "repository authority is not active", 403);
    if (terminalizationMode === "BOUND_GOAL" && (!binding || binding.sessionId !== request.sessionId || binding.authorityRevision !== request.expectedAuthorityRevision || binding.inheritedHead !== request.expectedHead)) deny("STALE_AUTHORITY_REVISION", "repository binding authority is stale", 409);
    const thread = await lockProviderThread(tx, request.providerThreadId);
    const threadForGoal = tx.providerThreadBinding.findUnique
      ? await tx.providerThreadBinding.findUnique({ where: { providerGoalId: request.providerGoalId } })
      : null;
    if (threadForGoal && threadForGoal.providerThreadId !== request.providerThreadId) deny("PROVIDER_THREAD_NOT_REUSABLE", "provider Goal is already bound to a different provider thread");
    if (thread && (thread.goalId !== goal.id || thread.providerGoalId !== request.providerGoalId || !thread.reusable || thread.terminalAt || thread.terminalDisposition)) deny("PROVIDER_THREAD_NOT_REUSABLE", "provider thread is already bound or terminal");
    const now = new Date();
    const disposition = await tx.goalLifecycleDisposition.create({ data: { id: randomUUID(), organizationId: goal.organizationId, workspaceId: goal.workspaceId, goalId: goal.id, disposition: "BLOCKED_MATERIAL", providerState: "BLOCKED", providerGoalId: request.providerGoalId, providerThreadId: request.providerThreadId, providerThreadReusable: false, actorUserId, reason: request.reason, idempotencyKey: request.idempotencyKey, requestDigest: digest, terminalAt: now } });
    if (thread) {
      await tx.providerThreadBinding.update({ where: { providerThreadId: request.providerThreadId }, data: { reusable: false, terminalDisposition: "BLOCKED_MATERIAL", terminalAt: now, actorUserId } });
    } else {
      await tx.providerThreadBinding.create({ data: { id: randomUUID(), organizationId: goal.organizationId, workspaceId: goal.workspaceId, goalId: goal.id, providerGoalId: request.providerGoalId, providerThreadId: request.providerThreadId, reusable: false, terminalDisposition: "BLOCKED_MATERIAL", terminalAt: now, actorUserId } });
    }
    await tx.goal.update({ where: { id: goal.id }, data: { status: "BLOCKED", runtimeDisposition: "BLOCKED_MATERIAL" } });
    await tx.auditEvent.create({ data: { organizationId: goal.organizationId, actorUserId, action: "GOAL_TERMINALIZED_BLOCKED", resourceType: "GOAL", resourceId: goal.id, metadata: { dispositionId: disposition.id, providerGoalId: request.providerGoalId, providerThreadId: request.providerThreadId, providerState: "BLOCKED", terminalizationMode, reason: request.reason, idempotencyKey: request.idempotencyKey, providerThreadReusable: false } } });
    return readback(tx, goal.id);
  });
}

export async function createGoalSuccessor(prisma: PrismaClient, actorUserId: string, goalId: string, input: unknown): Promise<GoalLifecycleReadback> {
  const request: GoalSuccessorRequest = parseGoalSuccessorRequest(input);
  const digest = requestDigest(request);
  if (request.predecessorProviderGoalId === request.successorProviderGoalId || request.predecessorProviderThreadId === request.successorProviderThreadId) deny("SUCCESSOR_IDENTITY_REUSED", "successor provider Goal and thread must be distinct");
  return (prisma as any).$transaction(async (tx: Tx) => {
    const predecessor = await lockScopedGoal(tx, goalId, request.workspaceId);
    if (!predecessor) deny("GOAL_NOT_FOUND", "predecessor Goal was not found in workspace", 404);
    await assertActor(tx, actorUserId, predecessor.workspaceId);
    const disposition = await lockDisposition(tx, predecessor.id, predecessor.organizationId, predecessor.workspaceId);
    if (!disposition || predecessor.status !== "BLOCKED" || predecessor.runtimeDisposition !== "BLOCKED_MATERIAL" || disposition.disposition !== "BLOCKED_MATERIAL" || disposition.providerState !== "BLOCKED" || disposition.providerGoalId !== request.predecessorProviderGoalId || disposition.providerThreadId !== request.predecessorProviderThreadId) deny("GOAL_TERMINAL_DISPOSITION_REQUIRED", "a matching blocked terminal disposition is required");
    const predecessorThread = await lockProviderThread(tx, request.predecessorProviderThreadId);
    if (!predecessorThread || predecessorThread.goalId !== predecessor.id || predecessorThread.providerGoalId !== request.predecessorProviderGoalId || predecessorThread.reusable || predecessorThread.terminalDisposition !== "BLOCKED_MATERIAL" || !predecessorThread.terminalAt) deny("GOAL_TERMINAL_DISPOSITION_REQUIRED", "the predecessor provider thread is not durably fenced");
    const existing = await tx.goalSuccession.findUnique({ where: { predecessorGoalId_organizationId_workspaceId: { predecessorGoalId: predecessor.id, organizationId: predecessor.organizationId, workspaceId: predecessor.workspaceId } } });
    if (existing) {
      if (existing.idempotencyKey === request.idempotencyKey && existing.requestDigest === digest) {
        await assertAuthoritativePredecessorCustody(tx, predecessor.id, request.goalGitCustodyId === undefined ? undefined : {
          custodyId: request.goalGitCustodyId,
          revision: request.goalGitCustodyRevision!,
          identityDigest: request.goalGitCustodyIdentityDigest!,
        }, { requireCurrentNoChangeClosure: true });
        return readback(tx, predecessor.id);
      }
      if (existing.idempotencyKey === request.idempotencyKey) deny("GOAL_IDEMPOTENCY_CONFLICT", "the idempotency key was reused with a different successor request");
      deny("GOAL_SUCCESSOR_ALREADY_EXISTS", "the predecessor already has a successor");
    }
    await assertAuthoritativePredecessorCustody(tx, predecessor.id, request.goalGitCustodyId === undefined ? undefined : {
      custodyId: request.goalGitCustodyId,
      revision: request.goalGitCustodyRevision!,
      identityDigest: request.goalGitCustodyIdentityDigest!,
    }, { requireCurrentNoChangeClosure: true });
    const providerGoal = await tx.goal.findUnique({ where: { codexGoalId: request.successorProviderGoalId } });
    if (providerGoal) deny("SUCCESSOR_PROVIDER_GOAL_REUSED", "successor provider Goal identity is already bound");
    const providerThread = await lockProviderThread(tx, request.successorProviderThreadId);
    if (providerThread) deny("SUCCESSOR_PROVIDER_THREAD_REUSED", "successor provider thread identity is already bound");
    const providerGoalThread = tx.providerThreadBinding.findUnique
      ? await tx.providerThreadBinding.findUnique({ where: { providerGoalId: request.successorProviderGoalId } })
      : null;
    if (providerGoalThread) deny("SUCCESSOR_PROVIDER_GOAL_REUSED", "successor provider Goal identity is already bound");
    const successor = await tx.goal.create({ data: { id: randomUUID(), organizationId: predecessor.organizationId, workspaceId: predecessor.workspaceId, codexGoalId: request.successorProviderGoalId, status: "ACTIVE", createdByUserId: actorUserId } });
    await tx.providerThreadBinding.create({ data: { id: randomUUID(), organizationId: predecessor.organizationId, workspaceId: predecessor.workspaceId, goalId: successor.id, providerGoalId: request.successorProviderGoalId, providerThreadId: request.successorProviderThreadId, reusable: true, actorUserId } });
    await tx.goalSuccession.create({ data: { id: randomUUID(), organizationId: predecessor.organizationId, workspaceId: predecessor.workspaceId, predecessorGoalId: predecessor.id, successorGoalId: successor.id, predecessorDispositionId: disposition.id, predecessorDispositionOrganizationId: predecessor.organizationId, predecessorDispositionWorkspaceId: predecessor.workspaceId, predecessorProviderGoalId: request.predecessorProviderGoalId, predecessorProviderThreadId: request.predecessorProviderThreadId, successorProviderGoalId: request.successorProviderGoalId, successorProviderThreadId: request.successorProviderThreadId, successorProviderState: request.successorProviderState, actorUserId, reason: request.reason, idempotencyKey: request.idempotencyKey, requestDigest: digest } });
    await tx.auditEvent.create({ data: { organizationId: predecessor.organizationId, actorUserId, action: "GOAL_SUCCESSOR_BOUND", resourceType: "GOAL", resourceId: successor.id, metadata: { predecessorGoalId: predecessor.id, predecessorProviderGoalId: request.predecessorProviderGoalId, predecessorProviderThreadId: request.predecessorProviderThreadId, successorProviderGoalId: request.successorProviderGoalId, successorProviderThreadId: request.successorProviderThreadId, reason: request.reason, idempotencyKey: request.idempotencyKey } } });
    return readback(tx, predecessor.id);
  });
}

export async function getGoalLifecycle(prisma: PrismaClient, goalId: string, workspaceId?: string): Promise<GoalLifecycleReadback> {
  return (prisma as any).$transaction(async (tx: Tx) => {
    const goal = await tx.goal.findUnique({ where: { id: goalId } });
    if (!goal || (workspaceId && goal.workspaceId !== workspaceId)) throw new CloudDomainError("GOAL_NOT_FOUND", "goal was not found", 404);
    return readback(tx, goal.id);
  });
}

export interface OrphanedGoalReadback {
  resolutionStatus: "RESOLVED";
  providerIdentity: {
    providerGoalId: string;
    providerThreadId: string;
  };
  providerThreadBinding: {
    bindingId: string;
    providerGoalId: string;
    providerThreadId: string;
    reusable: boolean;
    terminalDisposition: string | null;
    terminalAt: string | null;
  };
  lifecycle: {
    goalId: string;
    goalStatus: GoalLifecycleReadback["goalStatus"];
    workspaceId: string;
    organizationId: string;
    codexGoalId: string | null;
    planloopDisposition: GoalLifecycleReadback["planloopDisposition"];
    providerState: GoalLifecycleReadback["providerState"];
    providerGoalId: string | null;
    providerThreadId: string | null;
    providerThreadReusable: boolean | null;
    terminalAt: string | null;
  };
  authority: {
    sessionId: string;
    deviceId: string;
    membershipId: string;
    repositoryId: string;
    authorityRevision: number;
    inheritedHead: string;
    inheritedStatusDigest: string;
    goalRepoBinding: {
      bindingId: string;
      goalId: string;
      goalVersionId: string;
      goalVersion: number;
      legacyActiveGoalRef: string;
      sessionId: string;
      repositoryId: string;
      canonicalRemoteIdentity: string;
      branch: string;
      inheritedHead: string;
      inheritedStatusDigest: string;
      authorityRevision: number;
      boundAt: string;
    };
  };
}

export async function readGoalLifecycleByProviderIdentity(
  prisma: PrismaClient,
  input: {
    organizationId: string;
    workspaceId: string;
    membershipId: string;
    actorUserId: string;
    providerGoalId: string;
    providerThreadId: string;
  },
): Promise<OrphanedGoalReadback> {
  return (prisma as Db).$transaction(async (tx: Tx) => {
    const [providerThreads, dispositions, attestations] = await Promise.all([
      tx.providerThreadBinding.findMany({
        where: {
          organizationId: input.organizationId,
          workspaceId: input.workspaceId,
          providerGoalId: input.providerGoalId,
          providerThreadId: input.providerThreadId,
        },
        select: { id: true, goalId: true, providerGoalId: true, providerThreadId: true, reusable: true, terminalDisposition: true, terminalAt: true },
      }),
      tx.goalLifecycleDisposition.findMany({
        where: {
          organizationId: input.organizationId,
          workspaceId: input.workspaceId,
          providerGoalId: input.providerGoalId,
          providerThreadId: input.providerThreadId,
        },
        select: { goalId: true, providerGoalId: true, providerThreadId: true },
      }),
      tx.providerGoalBindingAttestation.findMany({
        where: {
          organizationId: input.organizationId,
          workspaceId: input.workspaceId,
          providerGoalId: input.providerGoalId,
          providerThreadId: input.providerThreadId,
        },
        select: { goalId: true, providerGoalId: true, providerThreadId: true },
      }),
    ]);

    const goalIds = new Set<string>([
      ...providerThreads.map((row: any) => row.goalId),
      ...dispositions.map((row: any) => row.goalId),
      ...attestations.map((row: any) => row.goalId),
    ]);
    if (goalIds.size === 0) deny("GOAL_RECOVERY_NOT_FOUND", "the provider Goal/thread pair was not found", 404);
    if (goalIds.size !== 1) deny("GOAL_RECOVERY_AMBIGUOUS", "the provider Goal/thread pair is ambiguous", 409);
    if (providerThreads.length !== 1 || providerThreads[0].goalId !== [...goalIds][0]) {
      deny("GOAL_RECOVERY_PROVIDER_BINDING_UNRESOLVED", "the provider Goal/thread binding is not uniquely persisted", 409);
    }

    const goal = await tx.goal.findUnique({ where: { id: [...goalIds][0] } });
    if (!goal || goal.organizationId !== input.organizationId || goal.workspaceId !== input.workspaceId || goal.codexGoalId !== input.providerGoalId) {
      deny("GOAL_RECOVERY_NOT_FOUND", "the provider Goal/thread pair was not found", 404);
    }
    if (goal.status !== "ACTIVE" || goal.runtimeDisposition || dispositions.length > 0) {
      deny("GOAL_RECOVERY_GOAL_TERMINAL", "the persisted Goal already has terminal lifecycle state", 409);
    }

    const bindings = await tx.goalRepoBinding.findMany({
      where: {
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        goalId: goal.id,
        legacyActiveGoalRef: input.providerGoalId,
      },
    });
    const matchedProviderThread = providerThreads.find((row: any) => row.goalId === goal.id);
    if (!matchedProviderThread.reusable || matchedProviderThread.terminalDisposition || matchedProviderThread.terminalAt) {
      deny("GOAL_RECOVERY_PROVIDER_THREAD_TERMINAL", "the provider thread is already terminal and cannot recover the blocked Goal", 409);
    }

    const completeBindings: Array<{ binding: any; session: any }> = [];
    for (const binding of bindings) {
      const session = await tx.controlSession.findUnique({ where: { id: binding.sessionId } });
      const device = session ? await tx.device.findUnique({ where: { id: session.deviceId } }) : null;
      const membership = session?.membershipId === input.membershipId
        ? await tx.membership.findUnique({
          where: { id_workspaceId: { id: input.membershipId, workspaceId: input.workspaceId } },
          select: {
            id: true,
            userId: true,
            workspaceId: true,
            status: true,
            role: true,
            workspace: { select: { organizationId: true, active: true, organization: { select: { active: true } } } },
          },
        })
        : null;
      const repository = await tx.logicalRepository.findUnique({ where: { id: binding.repositoryId } });
      if (
        session &&
        session.organizationId === input.organizationId &&
        session.workspaceId === input.workspaceId &&
        session.status === "ACTIVE" &&
        session.membershipId === input.membershipId &&
        session.currentGoalRepoBindingId === binding.id &&
        session.currentGoalRepoBindingOrganizationId === input.organizationId &&
        session.currentGoalRepoBindingWorkspaceId === input.workspaceId &&
        session.repositoryId === binding.repositoryId &&
        session.activeGoalRef === input.providerGoalId &&
        session.authorityRevision === binding.authorityRevision &&
        device &&
        device.organizationId === input.organizationId &&
        device.workspaceId === input.workspaceId &&
        device.membershipId === input.membershipId &&
        device.status === "ACTIVE" &&
        device.desktopLeaseExpiresAt &&
        new Date(device.desktopLeaseExpiresAt).getTime() > Date.now() &&
        membership &&
        membership.workspaceId === input.workspaceId &&
        membership.workspace.organizationId === input.organizationId &&
        membership.workspace.active &&
        membership.workspace.organization.active &&
        membership.userId === input.actorUserId &&
        membership.status === "ACTIVE" &&
        ["workspace_owner", "workspace_admin"].includes(membership.role) &&
        repository &&
        repository.organizationId === input.organizationId &&
        repository.workspaceId === input.workspaceId &&
        repository.status === "ACTIVE"
      ) {
        completeBindings.push({ binding, session });
      }
    }

    if (completeBindings.length === 0) deny("GOAL_RECOVERY_AUTHORITY_UNRESOLVED", "the Goal has no complete active binding authority", 409);
    if (completeBindings.length !== 1) deny("GOAL_RECOVERY_AMBIGUOUS", "the Goal has multiple active binding authorities", 409);

    const { binding, session } = completeBindings[0];
    const fullLifecycle = await readback(tx, goal.id);
    return {
      resolutionStatus: "RESOLVED" as const,
      providerIdentity: { providerGoalId: input.providerGoalId, providerThreadId: input.providerThreadId },
      providerThreadBinding: {
        bindingId: matchedProviderThread.id,
        providerGoalId: matchedProviderThread.providerGoalId,
        providerThreadId: matchedProviderThread.providerThreadId,
        reusable: Boolean(matchedProviderThread.reusable),
        terminalDisposition: matchedProviderThread.terminalDisposition ?? null,
        terminalAt: matchedProviderThread.terminalAt ? new Date(matchedProviderThread.terminalAt).toISOString() : null,
      },
      lifecycle: {
        goalId: fullLifecycle.goalId,
        goalStatus: fullLifecycle.goalStatus,
        workspaceId: fullLifecycle.workspaceId,
        organizationId: fullLifecycle.organizationId,
        codexGoalId: fullLifecycle.codexGoalId,
        planloopDisposition: fullLifecycle.planloopDisposition,
        providerState: fullLifecycle.providerState,
        providerGoalId: fullLifecycle.providerGoalId,
        providerThreadId: fullLifecycle.providerThreadId,
        providerThreadReusable: fullLifecycle.providerThreadReusable,
        terminalAt: fullLifecycle.terminalAt,
      },
      authority: {
        sessionId: session.id,
        deviceId: session.deviceId,
        membershipId: input.membershipId,
        repositoryId: binding.repositoryId,
        authorityRevision: binding.authorityRevision,
        inheritedHead: binding.inheritedHead,
        inheritedStatusDigest: binding.inheritedStatusDigest,
        goalRepoBinding: {
          bindingId: binding.id,
          goalId: binding.goalId,
          goalVersionId: binding.goalVersionId,
          goalVersion: binding.goalVersion,
          legacyActiveGoalRef: binding.legacyActiveGoalRef,
          sessionId: binding.sessionId,
          repositoryId: binding.repositoryId,
          canonicalRemoteIdentity: binding.canonicalRemoteIdentity,
          branch: binding.branch,
          inheritedHead: binding.inheritedHead,
          inheritedStatusDigest: binding.inheritedStatusDigest,
          authorityRevision: binding.authorityRevision,
          boundAt: new Date(binding.boundAt).toISOString(),
        },
      },
    };
  });
}
