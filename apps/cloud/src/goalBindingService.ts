import { createHash, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { canonicalGoalVersionBytes, computePayloadDigest, normalizeRepositoryRemoteIdentity, parseGoalContractPayloadByVersion, predecessorAnchorFromVerificationPolicy, parseGoalVersionBindingRequest, parseGoalVersionStatus, parseGoalRuntimeDisposition, parseProviderGoalState, readGoalContinuationOrphanAuthorizationFromGoalContractV2, GOAL_CANONICAL_STATES, ENGINEERING_INTENT_KIND, parseEngineeringIntentByVersion, evaluateProductContractPrecedence, type AuthoritativeGoalRepoBindingReadback, type AuthoritativeGoalRepoBindingReadbackV1, type AuthoritativeGoalRepoBindingReadbackV2, type GoalContractPayload, type VersionedGoalContractPayload, type GoalRepoBindingReadback, type GoalVersionPredecessorAnchor, type GoalVersionStatus } from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import { assertGoalIsResumable } from "./goalService.js";
import { assertAuthoritativePredecessorAnchor } from "./goalGitCustodyService.js";
import { createWriterLeaseLedgerReaderInTransaction, readWriterLeaseCustody } from "./writerLeaseRecoveryService.js";
import { assertRepoWideWriterCustodyInTransaction } from "./executionAdmissionService.js";
import { verifyStoredAppliedOrphanDispositionV1 } from "./orphanExecutionDispositionService.js";
import type { OrphanDispositionSupervisorVerifier } from "./orphanDispositionSupervisorVerifier.js";
import { readHistoricalRunRecoveryDiagnostics } from "./historicalRunRecoveryDiagnostics.js";

type Db = PrismaClient & Record<string, any>;
const GOAL_AUTHORITY_ROLES = ["workspace_owner", "workspace_admin"] as const;

export function isGoalAuthorityRole(role: string): boolean {
  return (GOAL_AUTHORITY_ROLES as readonly string[]).includes(role);
}

function digest(payload: VersionedGoalContractPayload, contractSchemaVersion: number): string {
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

/**
 * GoalVersion and GoalRepoBinding are closure-truth mutations. They already
 * execute under a Goal row lock; bumping the same monotonic head makes those
 * mutations visible to a later closure CAS as well.
 */
export async function bumpGoalSemanticRevision(tx: any, goal: any, operation: string): Promise<void> {
  if (!Number.isInteger(goal?.semanticRevision) || !tx.goal?.updateMany) {
    throw new CloudDomainError("GOAL_SEMANTIC_REVISION_UNAVAILABLE", `${operation} requires the Goal semanticRevision mutation primitive`, 503);
  }
  const updated = await tx.goal.updateMany({
    where: { id: goal.id, organizationId: goal.organizationId, workspaceId: goal.workspaceId, status: "ACTIVE", semanticRevision: goal.semanticRevision },
    data: { semanticRevision: { increment: 1 }, updatedAt: new Date() },
  });
  if (updated?.count !== 1) throw new CloudDomainError("GOAL_SEMANTIC_REVISION_STALE", `${operation} observed a stale Goal semantic revision`, 409);
}

function parseVersionContract(input: unknown, contractSchemaVersion: number): VersionedGoalContractPayload {
  try {
    return parseGoalContractPayloadByVersion(input, contractSchemaVersion);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/predecessorAnchor|predecessor anchor/i.test(message)) {
      throw new CloudDomainError("GOAL_PREDECESSOR_ANCHOR_INVALID", "the same-Goal predecessor anchor is invalid", 409);
    }
    throw new CloudDomainError("GOAL_VERSION_CONTRACT_INVALID", "GoalVersion contractPayload is invalid", 400);
  }
}

function predecessorAnchor(payload: { verificationPolicy: Record<string, unknown> }): GoalVersionPredecessorAnchor | null {
  try {
    return predecessorAnchorFromVerificationPolicy(payload.verificationPolicy);
  } catch {
    // parseGoalContractPayload already validates this path. Keep this guard so
    // callers that pass a typed payload object cannot bypass the contract
    // boundary when extracting an anchor.
    throw new CloudDomainError("GOAL_PREDECESSOR_ANCHOR_INVALID", "the same-Goal predecessor anchor is invalid", 409);
  }
}

function productContractIntentReference(payload: { verificationPolicy: Record<string, unknown> }): { intentId: string; intentRevisionId: string } | null {
  const policy = payload.verificationPolicy;
  if (policy.source !== ENGINEERING_INTENT_KIND) return null;
  if (typeof policy.intentId !== "string" || typeof policy.intentRevisionId !== "string") {
    throw new CloudDomainError("PRODUCT_CONTRACT_PROVENANCE_INVALID", "Product Contract provenance is incomplete", 409);
  }
  return { intentId: policy.intentId, intentRevisionId: policy.intentRevisionId };
}

async function assertIntentBackedProductContractPromotion(
  tx: any,
  goal: any,
  version: any,
  predecessor: any,
  anchor: GoalVersionPredecessorAnchor,
): Promise<void> {
  if (!predecessor || predecessor.id !== anchor.predecessorGoalVersionId || typeof predecessor.contractDigest !== "string") {
    throw new CloudDomainError("PRODUCT_CONTRACT_PREDECESSOR_NOT_PROVEN", "the accepted Product Contract predecessor is not authoritative", 409);
  }
  const reference = productContractIntentReference(parseVersionContract(version.contractPayload, version.contractSchemaVersion));
  if (!reference) return;
  if (!tx.engineeringIntentRevision?.findUnique || !tx.engineeringProposalDecision?.findUnique) {
    throw new CloudDomainError("PRODUCT_CONTRACT_PROMOTION_AUTHORITY_UNAVAILABLE", "Product Contract promotion authority is not configured", 503);
  }
  const revision = await tx.engineeringIntentRevision.findUnique({ where: { id: reference.intentRevisionId } });
  if (!revision || revision.intentId !== reference.intentId || revision.organizationId !== goal.organizationId || revision.workspaceId !== goal.workspaceId || revision.proposalDecisionId === null) {
    throw new CloudDomainError("PRODUCT_CONTRACT_PROMOTION_DECISION_REQUIRED", "an authoritative proposal decision is required before Product Contract promotion", 409);
  }
  let intent;
  try { intent = parseEngineeringIntentByVersion(revision.payload); } catch { throw new CloudDomainError("PRODUCT_CONTRACT_PROVENANCE_INVALID", "the Product Contract Intent revision is invalid", 409); }
  if (intent.state !== "INTENT_READY" || intent.intentId !== reference.intentId || intent.revisionIdentity.revisionId !== reference.intentRevisionId) {
    throw new CloudDomainError("PRODUCT_CONTRACT_PM_HUMAN_AUTHORITY_REQUIRED", "Product Contract promotion requires a PM/Human-resolved Intent revision", 409);
  }
  const decision = await tx.engineeringProposalDecision.findUnique({ where: { id: revision.proposalDecisionId } });
  if (!decision || decision.intentId !== reference.intentId || decision.organizationId !== goal.organizationId || decision.workspaceId !== goal.workspaceId || decision.intentRevision !== revision.revisionNumber || decision.disposition !== "PROMOTE_REQUIRED_CHANGE" || !decision.promotionBasis) {
    throw new CloudDomainError("PRODUCT_CONTRACT_PROMOTION_NOT_AUTHORIZED", "the proposal decision does not authorize Product Contract promotion", 409);
  }
  const evidenceReferences = Array.isArray(decision.evidenceReferences) ? decision.evidenceReferences.filter((value: unknown): value is string => typeof value === "string" && value.trim().length > 0) : [];
  const result = evaluateProductContractPrecedence({
    acceptedContractDigest: predecessor.contractDigest,
    incomingContractDigest: version.contractDigest,
    predecessorContractDigest: predecessor.contractDigest,
    disposition: "PROMOTE_REQUIRED_CHANGE",
    promotionBasis: decision.promotionBasis,
    evidenceReferences,
    authority: "PM_HUMAN",
  });
  if (!result.allowed) throw new CloudDomainError(`PRODUCT_CONTRACT_${result.reason}`, "Product Contract precedence rejected the proposed mutation", 409);
}

export async function createGoalVersion(
  prisma: PrismaClient,
  input: { goalId: string; workspaceId: string; actorUserId: string; version: number; contractPayload: unknown; contractSchemaVersion: number; status?: "DRAFT" | "ACTIVE" | "SUPERSEDED" | "ARCHIVED" },
) {
  if (!Number.isInteger(input.contractSchemaVersion) || input.contractSchemaVersion < 1) throw new CloudDomainError("INVALID_GOAL_CONTRACT_SCHEMA", "contract schema version is invalid", 400);
  const payload = parseVersionContract(input.contractPayload, input.contractSchemaVersion);
  const anchor = predecessorAnchor(payload);
  if (!Number.isInteger(input.version) || input.version < 1) throw new CloudDomainError("INVALID_GOAL_VERSION", "goal version must be a positive integer", 400);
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
    if (anchor) await assertAuthoritativePredecessorAnchor(tx, goal.id, anchor);
    const created = await tx.goalVersion.create({ data: { id: randomUUID(), organizationId: goal.organizationId, workspaceId: goal.workspaceId, goalId: goal.id, version: input.version, status, contractPayload: payload, contractDigest: digest(payload, input.contractSchemaVersion), contractSchemaVersion: input.contractSchemaVersion, createdByUserId: input.actorUserId } });
    await bumpGoalSemanticRevision(tx, goal, "GoalVersion creation");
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
      const payload = parseVersionContract(version.contractPayload, version.contractSchemaVersion);
      if (typeof version.contractDigest !== "string" || !/^[a-f0-9]{64}$/i.test(version.contractDigest) || !Number.isInteger(version.contractSchemaVersion) || version.contractSchemaVersion < 1 || digest(payload, version.contractSchemaVersion) !== version.contractDigest.toLowerCase()) {
        throw new CloudDomainError("GOAL_VERSION_CONTRACT_INVALID", "the persisted GoalVersion contract digest is invalid", 409);
      }
      const anchor = predecessorAnchor(payload);
      const intentReference = productContractIntentReference(payload);
      if (intentReference && version.version > 1 && !anchor) {
        throw new CloudDomainError("PRODUCT_CONTRACT_PREDECESSOR_REQUIRED", "a changed Product Contract must name its accepted predecessor", 409);
      }
      if (anchor) {
        if (anchor.predecessorGoalVersionId === version.id) throw new CloudDomainError("GOAL_PREDECESSOR_SELF_REFERENCE", "a GoalVersion cannot anchor itself as its predecessor", 409);
        await assertAuthoritativePredecessorAnchor(tx, version.goalId, anchor);
        const predecessor = await tx.goalVersion.findUnique({ where: { id: anchor.predecessorGoalVersionId } });
        if (intentReference) await assertIntentBackedProductContractPromotion(tx, versionGoal, version, predecessor, anchor);
      }
    }
    if (input.toStatus === "ACTIVE") {
      const active = await tx.goalVersion.findFirst({ where: { goalId: version.goalId, status: "ACTIVE", id: { not: version.id } } });
      if (active) throw new CloudDomainError("ACTIVE_GOAL_VERSION_EXISTS", "a Goal may have only one ACTIVE GoalVersion", 409);
    }
    const updated = await tx.goalVersion.update({ where: { id: version.id }, data: { status: input.toStatus } });
    await bumpGoalSemanticRevision(tx, versionGoal, "GoalVersion transition");
    await tx.auditEvent.create({ data: { organizationId: version.organizationId, actorUserId: input.actorUserId, action: "GOAL_VERSION_TRANSITIONED", resourceType: "GOAL_VERSION", resourceId: version.id, metadata: { fromStatus: version.status, toStatus: input.toStatus, changeReason: input.changeReason, diffDigest: input.diffDigest, evidenceValidityImpact: input.evidenceValidityImpact, planInvalidationAssessment: input.planInvalidationAssessment } } });
    return updated;
  });
}

export async function validateOrphanV1ToV2BindingSuccessorTransition(input: {
  tx: any; organizationId: string; workspaceId: string; goal: any; repository: any;
  predecessor: any; targetVersion: any; supervisorVerifier: OrphanDispositionSupervisorVerifier | null;
}): Promise<Record<string, unknown>> {
  const { tx, organizationId, workspaceId, goal, repository, predecessor, targetVersion, supervisorVerifier } = input;
  if (!predecessor || !targetVersion || targetVersion.version !== 2 || targetVersion.contractSchemaVersion !== 2
    || predecessor.goalVersion !== 1 || predecessor.goalVersionId === targetVersion.id
    || !["SUPERSEDED", "ARCHIVED"].includes(String(predecessor.goalVersionRecord?.status ?? ""))) {
    throw new CloudDomainError("GOAL_REPO_BINDING_CROSS_VERSION_EDGE_INVALID", "only an explicitly anchored numeric V1-to-V2 successor Binding is supported", 409);
  }
  const sourceVersion = predecessor.goalVersionRecord;
  if (!sourceVersion || sourceVersion.id !== predecessor.goalVersionId || predecessor.goalVersion !== sourceVersion.version
    || sourceVersion.goalId !== goal.id || sourceVersion.organizationId !== organizationId || sourceVersion.workspaceId !== workspaceId
    || !Number.isInteger(sourceVersion.contractSchemaVersion) || sourceVersion.contractSchemaVersion < 1) {
    throw new CloudDomainError("GOAL_REPO_BINDING_CROSS_VERSION_SOURCE_IDENTITY_INVALID", "the source Binding FK, numeric GoalVersion revision, and historical contract row must agree", 409);
  }
  const sourceContract = parseVersionContract(sourceVersion.contractPayload, sourceVersion.contractSchemaVersion);
  const targetContract = parseVersionContract(targetVersion.contractPayload, targetVersion.contractSchemaVersion);
  const sourceDigest = digest(sourceContract, sourceVersion.contractSchemaVersion);
  const targetDigest = digest(targetContract, targetVersion.contractSchemaVersion);
  if (sourceDigest !== String(sourceVersion.contractDigest).toLowerCase()
    || targetDigest !== String(targetVersion.contractDigest).toLowerCase()) {
    throw new CloudDomainError("GOAL_REPO_BINDING_CROSS_VERSION_DIGEST_INVALID", "source or successor GoalVersion digest is invalid", 409);
  }
  const targetOrphanAuthorization = readGoalContinuationOrphanAuthorizationFromGoalContractV2(targetContract, targetVersion.contractSchemaVersion);
  if (targetOrphanAuthorization.mode !== "SAME_GOAL_ORPHAN_DISPOSITION" || !targetOrphanAuthorization.expiresAt
    || Date.parse(targetOrphanAuthorization.expiresAt) <= Date.now()) {
    throw new CloudDomainError("GOAL_REPO_BINDING_CROSS_VERSION_POLICY_DISABLED", "the active V2 GoalVersion must explicitly and currently authorize orphan continuation", 403);
  }
  const anchor = predecessorAnchor(targetContract);
  if (!anchor || anchor.predecessorGoalVersionId !== sourceVersion.id || anchor.predecessorGoalRepoBindingId !== predecessor.id) {
    throw new CloudDomainError("GOAL_REPO_BINDING_CROSS_VERSION_ANCHOR_MISMATCH", "the target V2 contract does not anchor the exact source V1 GoalVersion and Binding", 409);
  }
  await assertAuthoritativePredecessorAnchor(tx, goal.id, anchor);

  const lifecycleRows = await tx.auditEvent.findMany({ where: { organizationId, resourceType: "GOAL_VERSION",
    resourceId: { in: [sourceVersion.id, targetVersion.id] }, action: "GOAL_VERSION_TRANSITIONED" },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 16, select: { resourceId: true, metadata: true, createdAt: true } });
  const createdRows = await tx.auditEvent.findMany({ where: { organizationId, resourceType: "GOAL_VERSION",
    resourceId: targetVersion.id, action: "GOAL_VERSION_CREATED" }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 2,
    select: { metadata: true, createdAt: true } });
  const transitionFor = (id: string, from: string, to: string) => (Array.isArray(lifecycleRows) ? lifecycleRows : []).filter((row: any) => {
    const metadata = row.metadata;
    return row.resourceId === id && metadata && typeof metadata === "object" && metadata.fromStatus === from && metadata.toStatus === to;
  });
  const sourceTransition = transitionFor(sourceVersion.id, "ACTIVE", sourceVersion.status);
  const targetTransition = transitionFor(targetVersion.id, "DRAFT", "ACTIVE");
  const targetCreation = (Array.isArray(createdRows) ? createdRows : []).filter((row: any) => row.metadata && typeof row.metadata === "object"
    && row.metadata.goalId === goal.id && row.metadata.version === targetVersion.version
    && row.metadata.contractSchemaVersion === targetVersion.contractSchemaVersion && row.metadata.contractDigest === targetDigest);
  const observedTime = (value: unknown) => value instanceof Date ? value.getTime() : Date.parse(String(value ?? ""));
  const sourceTransitionAt = observedTime(sourceTransition[0]?.createdAt);
  const targetTransitionAt = observedTime(targetTransition[0]?.createdAt);
  const targetCreatedAt = observedTime(targetCreation[0]?.createdAt);
  if (sourceTransition.length !== 1 || targetTransition.length !== 1 || targetCreation.length !== 1
    || !Number.isFinite(sourceTransitionAt) || !Number.isFinite(targetTransitionAt) || !Number.isFinite(targetCreatedAt)
    || sourceTransitionAt >= targetTransitionAt || targetCreatedAt > targetTransitionAt) {
    throw new CloudDomainError("GOAL_REPO_BINDING_CROSS_VERSION_LIFECYCLE_UNPROVEN", "source supersession and target activation audit history are not exact", 409);
  }

  if (!tx.engineeringExecutionJob?.findMany || !supervisorVerifier) {
    throw new CloudDomainError("ORPHAN_SUPERVISOR_TRUST_ROOT_UNAVAILABLE", "an independent Supervisor verifier is required for V1-to-V2 Binding continuation", 503);
  }
  const [sourceJobs, openJobs] = await Promise.all([
    tx.engineeringExecutionJob.findMany({ where: { organizationId, workspaceId, goalId: goal.id, goalVersionId: sourceVersion.id,
      repositoryId: repository.id, repositoryBindingId: predecessor.id, status: "RUNNING" }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 2 }),
    tx.engineeringExecutionJob.findMany({ where: { organizationId, workspaceId, repositoryId: repository.id,
      status: { in: ["PENDING", "CLAIMED", "RUNNING"] } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 257 }),
  ]);
  if (!Array.isArray(sourceJobs) || sourceJobs.length !== 1 || !Array.isArray(openJobs) || openJobs.length !== 1
    || openJobs[0]?.id !== sourceJobs[0]?.id) {
    throw new CloudDomainError("GOAL_REPO_BINDING_ORPHAN_SOURCE_NOT_UNIQUE", "the exact orphaned V1 Job must be the only open Job for this Repo", 409);
  }
  const sourceJob = sourceJobs[0];
  if (!sourceJob.orphanDisposition || sourceJob.terminalResult !== null || sourceJob.terminalAt !== null
    || sourceJob.goalVersionId !== sourceVersion.id || sourceJob.repositoryBindingId !== predecessor.id) {
    throw new CloudDomainError("GOAL_REPO_BINDING_ORPHAN_SOURCE_INVALID", "the V1 source Job must remain unresolved with immutable orphan evidence", 409);
  }
  const disposition = await verifyStoredAppliedOrphanDispositionV1({ tx, job: sourceJob, supervisorVerifier });
  if (!disposition || disposition.goalVersionId !== sourceVersion.id || disposition.repositoryBindingId !== predecessor.id
    || disposition.executionRunId !== sourceJob.executionRunId || disposition.writerLeaseId !== sourceJob.writerLeaseId
    || disposition.evidence.savedExecutorEvidence.sessionId !== predecessor.sessionId
    || disposition.evidence.savedExecutorEvidence.deviceId !== sourceJob.targetDeviceId) {
    throw new CloudDomainError("GOAL_REPO_BINDING_ORPHAN_DISPOSITION_UNVERIFIED", "the source V1 Job disposition is not independently verified", 409);
  }
  const ledger = createWriterLeaseLedgerReaderInTransaction(tx);
  const events = await ledger.listEvents({ organizationId, workspaceId, repositoryBindingId: predecessor.id });
  const fences = events.filter(event => event.action === "WRITER_LEASE_FENCED" && event.lease.leaseId === disposition.writerLeaseId
    && event.lease.executionRunId === disposition.executionRunId && event.recovery?.recoveryId === disposition.fenceRecoveryId);
  const fence = fences[0];
  const evidence = disposition.evidence;
  if (fences.length !== 1 || !fence || computePayloadDigest(fence) !== disposition.fenceEventDigest
    || fence.currentEpoch !== disposition.currentEpoch || fence.currentFencingToken !== disposition.currentFencingToken
    || fence.recovery?.canonicalHead !== evidence.repositoryBaseline.head
    || fence.recovery?.canonicalStatusDigest !== evidence.repositoryBaseline.statusDigest
    || !fence.recovery?.fencedWorktreeDigests.includes(evidence.supervisorObservation.workspace.snapshotDigest ?? "")
    || events.some(event => event.lease.executionRunId === disposition.executionRunId && event.terminal !== null)) {
    throw new CloudDomainError("GOAL_REPO_BINDING_ORPHAN_FENCE_INVALID", "the exact source V1 Run must already be fenced without terminal evidence", 409);
  }
  const custody = await readWriterLeaseCustody(ledger, { organizationId, workspaceId, repositoryBindingId: predecessor.id }, Date.now());
  if (custody.resolutionStatus !== "FENCED" || custody.writerAuthority !== "RELEASED"
    || custody.lease?.leaseId !== disposition.writerLeaseId || custody.lease.executionRunId !== disposition.executionRunId
    || custody.currentEpoch !== disposition.currentEpoch || custody.currentFencingToken !== disposition.currentFencingToken) {
    throw new CloudDomainError("GOAL_REPO_BINDING_ORPHAN_CUSTODY_NOT_CLOSED", "the exact V1 Writer Lease must already be fenced and released", 409);
  }
  await assertRepoWideWriterCustodyInTransaction({ tx, ledger, organizationId, workspaceId, repositoryId: repository.id,
    now: Date.now(), allowAppliedOrphanBindingId: predecessor.id });

  return {
    successorEdgeContractVersion: 2,
    successorEdgeKind: "ORPHAN_CONTINUATION_V1_TO_V2",
    sourceGoalVersionId: sourceVersion.id,
    sourceGoalVersion: sourceVersion.version,
    sourceContractSchemaVersion: sourceVersion.contractSchemaVersion,
    sourceContractDigest: sourceDigest,
    targetGoalVersionId: targetVersion.id,
    targetGoalVersion: targetVersion.version,
    targetContractSchemaVersion: targetVersion.contractSchemaVersion,
    targetContractDigest: targetDigest,
    predecessorCustodyId: anchor.custodyId,
    predecessorCustodyRevision: anchor.revision,
    predecessorIdentityDigest: anchor.identityDigest,
    sourceJobId: sourceJob.id,
    sourceRunId: disposition.executionRunId,
    orphanDispositionId: disposition.dispositionId,
    orphanDispositionDigest: disposition.dispositionDigest,
    sourceFenceRecoveryId: disposition.fenceRecoveryId,
    sourceFenceEventDigest: disposition.fenceEventDigest,
    sourceWriterLeaseId: disposition.writerLeaseId,
    sourceWriterEpoch: disposition.writerEpoch,
    sourceWriterFencingToken: disposition.writerFencingToken,
    currentWriterEpoch: disposition.currentEpoch,
    currentWriterFencingToken: disposition.currentFencingToken,
  };
}

export async function bindGoalRepository(
  prisma: PrismaClient,
  actorUserId: string,
  input: unknown,
  predecessorBindingId?: string,
  supervisorVerifier: OrphanDispositionSupervisorVerifier | null = null,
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
    await tx.$queryRaw`SELECT "id" FROM "Goal" WHERE "id" = ${request.goalId}::uuid AND "organizationId" = ${session.organizationId}::uuid AND "workspaceId" = ${session.workspaceId}::uuid FOR UPDATE`;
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
    if (current.currentGoalRepoBindingId && predecessorBindingId === undefined) {
      throw new CloudDomainError("GOAL_REPO_BINDING_PREDECESSOR_REQUIRED", "an existing current Binding must be named to create any Binding successor", 409);
    }
    let crossVersionEdgeMetadata: Record<string, unknown> | null = null;
    if (predecessorBindingId !== undefined) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(predecessorBindingId)) {
        throw new CloudDomainError("GOAL_REPO_BINDING_PREDECESSOR_INVALID", "the predecessor binding identifier is invalid", 400);
      }
      await tx.$queryRaw`SELECT "id" FROM "GoalRepoBinding" WHERE "id" = ${predecessorBindingId}::uuid FOR UPDATE`;
      const predecessor = await tx.goalRepoBinding.findUnique({ where: { id: predecessorBindingId }, include: { goalVersionRecord: true } });
      if (predecessor && (predecessor.goalVersionId !== version.id || predecessor.goalVersion !== version.version)) {
        crossVersionEdgeMetadata = await validateOrphanV1ToV2BindingSuccessorTransition({ tx, organizationId: current.organizationId,
          workspaceId: current.workspaceId, goal, repository, predecessor, targetVersion: version, supervisorVerifier });
      }
      if (!predecessor
          || current.currentGoalRepoBindingId !== predecessor.id
          || current.currentGoalRepoBindingOrganizationId !== current.organizationId
          || current.currentGoalRepoBindingWorkspaceId !== current.workspaceId
          || predecessor.organizationId !== current.organizationId
          || predecessor.workspaceId !== current.workspaceId
          || predecessor.sessionId !== current.id
          || predecessor.authorityRevision + 1 !== current.authorityRevision
          || predecessor.goalId !== goal.id
          // Ordinary Binding successors remain same-version. The only candidate exception is the separately verified V1→V2 orphan edge above.
          || ((predecessor.goalVersionId !== version.id || predecessor.goalVersion !== version.version) && !crossVersionEdgeMetadata)
          || predecessor.legacyActiveGoalRef !== current.activeGoalRef
          || predecessor.legacyActiveGoalRef !== goal.codexGoalId
          || predecessor.repositoryId !== repository.id
          || predecessor.canonicalRemoteIdentity !== canonicalRemoteIdentity
          || predecessor.branch !== branch
          || predecessor.inheritedHead !== request.inheritedHead
          || predecessor.inheritedStatusDigest !== request.inheritedStatusDigest
          || current.repositoryId !== repository.id
          || goal.status !== "ACTIVE") {
        throw new CloudDomainError("GOAL_REPO_BINDING_PREDECESSOR_STALE", "the current formal Goal repository binding no longer matches the explicit successor request", 409);
      }

      // A successor repair is valid only after this same device has a newer,
      // historically recorded repository location for the same logical Repo.
      // The immediately preceding location revision must prove an actual path
      // change; a caller cannot use this operation as a generic Goal rebind.
      await tx.$queryRaw`SELECT "id" FROM "DeviceRepositoryLocation" WHERE "deviceId" = ${current.deviceId}::uuid AND "repositoryId" = ${repository.id}::uuid FOR UPDATE`;
      const location = await tx.deviceRepositoryLocation.findUnique({ where: { deviceId_repositoryId: { deviceId: current.deviceId, repositoryId: repository.id } } });
      const previousLocation = location && location.locationRevision > 1
        ? await tx.deviceRepositoryLocationRevision.findUnique({ where: { deviceRepositoryLocationId_locationRevision: { deviceRepositoryLocationId: location.id, locationRevision: location.locationRevision - 1 } } })
        : null;
      if (!location
          || location.organizationId !== current.organizationId
          || location.workspaceId !== current.workspaceId
          || location.membershipId !== current.membershipId
          || location.deviceId !== current.deviceId
          || location.repositoryId !== repository.id
          || !previousLocation
          || previousLocation.canonicalRepoPathHash === location.canonicalRepoPathHash) {
        throw new CloudDomainError("GOAL_REPO_BINDING_LOCATION_CHANGE_REQUIRED", "a newer, different, recorded device repository location is required for this successor repair", 409);
      }
    }
    const nextAuthorityRevision = current.authorityRevision + 1;
    const binding = await tx.goalRepoBinding.create({ data: { id: randomUUID(), organizationId: current.organizationId, workspaceId: current.workspaceId, sessionId: current.id, goalId: goal.id, goalVersionId: version.id, goalVersion: version.version, legacyActiveGoalRef: goal.codexGoalId, repositoryId: repository.id, canonicalRemoteIdentity, branch, inheritedHead: request.inheritedHead, inheritedStatusDigest: request.inheritedStatusDigest, authorityRevision: nextAuthorityRevision, boundByUserId: actorUserId } });
    await bumpGoalSemanticRevision(tx, goal, "GoalRepoBinding creation");
    await tx.controlSession.update({ where: { id: current.id }, data: { currentGoalRepoBindingId: binding.id, currentGoalRepoBindingOrganizationId: binding.organizationId, currentGoalRepoBindingWorkspaceId: binding.workspaceId, repositoryId: repository.id, activeGoalRef: goal.codexGoalId, authorityRevision: { increment: 1 } } });
    await tx.readonlyCapability.updateMany({ where: { sessionId: current.id, revokedAt: null }, data: { revokedAt: new Date() } });
    const bindingMetadata = { predecessorBindingId: predecessorBindingId ?? null, authorityRevisionBefore: current.authorityRevision,
      authorityRevisionAfter: nextAuthorityRevision, goalVersion: version.version, ...(crossVersionEdgeMetadata ?? {}) };
    await tx.auditEvent.create({ data: { organizationId: current.organizationId, actorUserId,
      action: predecessorBindingId ? "GOAL_REPO_BINDING_SUCCESSOR_CREATED" : "GOAL_REPO_BINDING_CREATED",
      resourceType: "GOAL_REPO_BINDING", resourceId: binding.id, metadata: bindingMetadata } });
    return { bindingId: binding.id, workspaceId: binding.workspaceId, sessionId: binding.sessionId, goalId: binding.goalId, goalVersionId: binding.goalVersionId, goalVersion: binding.goalVersion, legacyActiveGoalRef: binding.legacyActiveGoalRef, repositoryId: binding.repositoryId, canonicalRemoteIdentity: binding.canonicalRemoteIdentity, branch: binding.branch, inheritedHead: binding.inheritedHead, inheritedStatusDigest: binding.inheritedStatusDigest, authorityRevision: binding.authorityRevision, boundAt: binding.boundAt.toISOString(), boundByUserId: binding.boundByUserId } satisfies GoalRepoBindingReadback;
  });
}

export async function getCurrentGoalRepositoryBinding(prisma: PrismaClient, sessionId: string): Promise<GoalRepoBindingReadback | null> {
  const session = await (prisma as Db).controlSession.findUnique({ where: { id: sessionId }, include: { currentGoalRepoBinding: true } });
  const binding = session?.currentGoalRepoBinding;
  if (!binding) return null;
  return { bindingId: binding.id, workspaceId: binding.workspaceId, sessionId: binding.sessionId, goalId: binding.goalId, goalVersionId: binding.goalVersionId, goalVersion: binding.goalVersion, legacyActiveGoalRef: binding.legacyActiveGoalRef, repositoryId: binding.repositoryId, canonicalRemoteIdentity: binding.canonicalRemoteIdentity, branch: binding.branch, inheritedHead: binding.inheritedHead, inheritedStatusDigest: binding.inheritedStatusDigest, authorityRevision: binding.authorityRevision, boundAt: binding.boundAt.toISOString(), boundByUserId: binding.boundByUserId };
}

export function getAuthoritativeGoalRepoBindingReadback(prisma: PrismaClient, sessionId: string, readbackVersion: 1): Promise<AuthoritativeGoalRepoBindingReadbackV1>;
export function getAuthoritativeGoalRepoBindingReadback(prisma: PrismaClient, sessionId: string, readbackVersion: 1 | 2): Promise<AuthoritativeGoalRepoBindingReadbackV1 | AuthoritativeGoalRepoBindingReadbackV2>;
export function getAuthoritativeGoalRepoBindingReadback(prisma: PrismaClient, sessionId: string, readbackVersion?: 2): Promise<AuthoritativeGoalRepoBindingReadbackV2>;
export async function getAuthoritativeGoalRepoBindingReadback(prisma: PrismaClient, sessionId: string, readbackVersion: 1 | 2 = 2): Promise<AuthoritativeGoalRepoBindingReadbackV1 | AuthoritativeGoalRepoBindingReadbackV2> {
  if (readbackVersion !== 1 && readbackVersion !== 2) throw new CloudDomainError("GOAL_REPO_BINDING_READBACK_VERSION_INVALID", "the requested GoalRepoBinding readback version is invalid", 400);
  return (prisma as Db).$transaction(tx => readAuthoritativeGoalRepoBindingInTransaction(tx, sessionId, readbackVersion), { isolationLevel: "Serializable" });
}

export interface WorkspaceAdminStoredGoalRepoBindingProjection {
  authority: "NOT_PROVEN";
  source: "cloud_control_plane";
  scope: "STORED_CURRENT_BINDING_PROJECTION";
  executionAuthority: false;
  bindingAuthority: "NOT_EVALUATED";
  reason: "STALE_AUTHORITY_REVISION" | "REPOSITORY_BINDING_MISMATCH";
  organizationId: string;
  workspaceId: string;
  session: {
    sessionId: string;
    status: string;
    authorityRevision: number;
    activeGoalRef: string | null;
  };
  binding: null | {
    bindingId: string;
    goalId: string;
    goalVersionId: string;
    goalVersion: number;
    repositoryId: string;
    authorityRevision: number;
  };
}

/** Diagnostic observation only. Never use this projection to admit execution. */
export async function getWorkspaceAdminStaleBindingDiagnostics(
  prisma: PrismaClient,
  sessionId: string,
  organizationId: string,
  workspaceId: string,
  actorUserId: string,
  expectedAuthorityRevision: number,
  expectedBindingId: string,
) {
  const limit = 16;
  const scope = { organizationId, workspaceId };
  const notProven = { authority: "NOT_PROVEN" as const, executionAuthority: false, scope: "STALE_BINDING_DIAGNOSTICS" as const };
  return prisma.$transaction(async tx => {
    const observedAt = new Date();
    // Recheck the same human administrator in the diagnostic snapshot.
    const actor = await tx.membership.findFirst({
      where: { userId: actorUserId, workspaceId, status: "ACTIVE", role: { in: ["workspace_owner", "workspace_admin"] }, workspace: { organizationId, active: true, organization: { active: true } }, user: { active: true } },
      select: { id: true },
    });
    if (!actor) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
    const session = await tx.controlSession.findFirst({
      where: { id: sessionId, ...scope },
      select: { id: true, deviceId: true, membershipId: true, repositoryId: true, status: true, authorityRevision: true, currentGoalRepoBindingId: true, currentGoalRepoBindingOrganizationId: true, currentGoalRepoBindingWorkspaceId: true, activeGoalRef: true },
    });
    if (!session) throw new CloudDomainError("GOAL_REPO_BINDING_NOT_FOUND", "current Goal authority was not found in this workspace", 404);
    if (session.authorityRevision !== expectedAuthorityRevision || session.currentGoalRepoBindingId !== expectedBindingId || session.currentGoalRepoBindingOrganizationId !== organizationId || session.currentGoalRepoBindingWorkspaceId !== workspaceId || !session.repositoryId || !session.membershipId) {
      return { ...notProven, observedAt, reason: "DIAGNOSTIC_SCOPE_CHANGED_OR_INCOMPLETE" };
    }
    const locationScope = { ...scope, deviceId: session.deviceId, membershipId: session.membershipId, repositoryId: session.repositoryId };
    const bindingScope = { ...scope, sessionId, repositoryId: session.repositoryId };
    const bindingSelect = { id: true, goalId: true, goalVersionId: true, goalVersion: true, authorityRevision: true, boundAt: true, inheritedHead: true, inheritedStatusDigest: true } as const;
    const currentBinding = await tx.goalRepoBinding.findFirst({ where: { ...bindingScope, id: expectedBindingId }, select: bindingSelect });
    if (!currentBinding) return { ...notProven, observedAt, reason: "DIAGNOSTIC_BINDING_SCOPE_MISMATCH" };
    const [device, location, history] = await Promise.all([
      tx.device.findFirst({ where: { ...scope, id: session.deviceId, membershipId: session.membershipId }, select: { id: true, status: true, lastHeartbeatAt: true, desktopLeaseExpiresAt: true } }),
      tx.deviceRepositoryLocation.findFirst({ where: locationScope, select: { id: true, locationRevision: true, canonicalRepoPathHash: true, observedAt: true } }),
      tx.goalRepoBinding.findMany({ where: { ...bindingScope, id: { not: expectedBindingId } }, select: bindingSelect, orderBy: [{ boundAt: "desc" }, { id: "desc" }], take: limit + 1 }),
    ]);
    const bindings = [currentBinding, ...history.slice(0, limit)];
    const bindingIds = bindings.map(binding => binding.id);
    const locationHistory = location ? await tx.deviceRepositoryLocationRevision.findMany({
      where: { ...locationScope, deviceRepositoryLocationId: location.id },
      select: { locationRevision: true, canonicalRepoPathHash: true, observedAt: true, createdAt: true },
      orderBy: { locationRevision: "desc" }, take: limit + 1,
    }) : [];
    const previousLocation = locationHistory.find(row => row.locationRevision === (location?.locationRevision ?? 0) - 1);
    const currentLocationRecord = locationHistory.find(row => row.locationRevision === location?.locationRevision);
    const locationCurrentMatchesHistory = Boolean(location && currentLocationRecord && currentLocationRecord.canonicalRepoPathHash === location.canonicalRepoPathHash && currentLocationRecord.observedAt.getTime() === location.observedAt.getTime());
    // Missing history is not proof of no path change. Only compare the exact adjacent records.
    const adjacentLocationChange = locationCurrentMatchesHistory && previousLocation && location
      ? (previousLocation.canonicalRepoPathHash === location.canonicalRepoPathHash ? "SAME_PATH" : "DIFFERENT_PATH") : "NOT_PROVEN";
    const events = await tx.auditEvent.findMany({
      where: { organizationId, OR: [
        { resourceType: "CONTROL_SESSION", resourceId: sessionId },
        { resourceType: "GOAL_REPO_BINDING", resourceId: { in: bindingIds } },
        ...(location ? [{ resourceType: "DEVICE_REPOSITORY_LOCATION", resourceId: location.id }] : []),
      ] },
      select: { id: true, resourceType: true, resourceId: true, action: true, createdAt: true, metadata: true },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 65,
    });
    const audit = events.slice(0, 64).map(event => {
      const metadata = event.metadata && typeof event.metadata === "object" && !Array.isArray(event.metadata) ? event.metadata as Record<string, unknown> : {};
      const revisions: Record<string, number | boolean> = {};
      for (const key of ["authorityRevisionBefore", "authorityRevisionAfter", "authorityRevision", "locationRevision", "deviceRepositoryLocationRevision", "registryRevision", "capabilitiesRevoked"]) {
        const value = metadata[key];
        if (typeof value === "boolean" || (typeof value === "number" && Number.isSafeInteger(value) && value >= 0)) revisions[key] = value;
      }
      // Never return raw audit JSON, actor credentials, or arbitrary metadata.
      return { id: event.id, resourceType: event.resourceType, resourceId: event.resourceId, action: event.action, createdAt: event.createdAt, revisions };
    });
    const jobs = await tx.engineeringExecutionJob.findMany({
      where: { ...scope, repositoryId: session.repositoryId, targetDeviceId: session.deviceId, repositoryBindingId: { in: bindingIds } },
      select: { id: true, intentId: true, goalId: true, goalVersionId: true, repositoryBindingId: true, executionRunId: true, status: true, writerLeaseId: true, createdAt: true, startedAt: true, terminalAt: true },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 33,
    });
    // Reuse the custody ledger's integrity checks inside the same read-only snapshot.
    // Scope is explicitly limited to the returned binding history, not all workspace writers.
    const reader = createWriterLeaseLedgerReaderInTransaction(tx);
    const writerCustody = [];
    for (const binding of bindings) {
      try {
        const custody = await readWriterLeaseCustody(reader, { ...scope, repositoryBindingId: binding.id }, observedAt.getTime());
        writerCustody.push({ repositoryBindingId: binding.id, authorityScope: custody.authorityScope, resolutionStatus: custody.resolutionStatus, writerAuthority: custody.writerAuthority, reason: custody.reason, leaseId: custody.lease?.leaseId ?? null, expiresAt: custody.lease?.expiresAt ?? null, currentEpoch: custody.currentEpoch });
      } catch {
        writerCustody.push({ repositoryBindingId: binding.id, authorityScope: "CUSTODY_LEDGER_ONLY", resolutionStatus: "NOT_PROVEN", writerAuthority: "UNPROVEN", reason: "CUSTODY_READ_UNAVAILABLE" });
      }
    }
    const historicalRunRecovery = await readHistoricalRunRecoveryDiagnostics(tx, {
      ...scope, sessionId, membershipId: session.membershipId, observerMembershipId: actor.id,
      deviceId: session.deviceId, repositoryId: session.repositoryId, bindingIds, observedAt,
    });
    return {
      ...notProven, observedAt, source: "cloud_control_plane", session, device, currentBinding,
      bindingHistory: history.slice(0, limit), location, locationHistory: locationHistory.slice(0, limit),
      locationCurrentMatchesHistory, adjacentLocationChange, audit, jobs: jobs.slice(0, 32), writerCustody, historicalRunRecovery,
      coverage: { bindingHistoryTruncated: history.length > limit, locationHistoryTruncated: locationHistory.length > limit, auditTruncated: events.length > 64, jobsTruncated: jobs.length > 32, writerScope: "RETURNED_SESSION_REPOSITORY_BINDINGS_ONLY", causeAndRepairEligibility: "NOT_EVALUATED" },
    };
  }, { isolationLevel: "Serializable" });
}

export type WorkspaceAdminGoalAuthorityReadback = (AuthoritativeGoalRepoBindingReadbackV2 & {
  goalVersion: AuthoritativeGoalRepoBindingReadbackV2["goalVersion"] & {
    contractPayload: VersionedGoalContractPayload;
  };
}) | WorkspaceAdminStoredGoalRepoBindingProjection;

/**
 * Read the current Goal, GoalVersion acceptance contract and repository
 * authority for a workspace owner/admin. This reuses the same serializable
 * V2 authority checks as the device-capability readback without issuing or
 * consuming any capability or execution authority.
 */
export async function getWorkspaceAdminGoalAuthorityReadback(
  prisma: PrismaClient,
  sessionId: string,
  organizationId: string,
  workspaceId: string,
): Promise<WorkspaceAdminGoalAuthorityReadback> {
  const db = prisma as Db;
  return db.$transaction(async (tx) => {
    // Validate the requested Session tenant boundary before inspecting its
    // Binding state. An owner of another workspace must not learn whether a
    // foreign Session is stale, unbound, or otherwise inconsistent.
    const sessionScope = await tx.controlSession.findFirst({
      where: { id: sessionId, organizationId, workspaceId },
      select: { id: true },
    });
    if (!sessionScope) {
      throw new CloudDomainError("GOAL_REPO_BINDING_NOT_FOUND", "current Goal authority was not found in this workspace", 404);
    }
    let readback: AuthoritativeGoalRepoBindingReadbackV2;
    try {
      readback = await readAuthoritativeGoalRepoBindingInTransaction(tx, sessionId, 2) as AuthoritativeGoalRepoBindingReadbackV2;
    } catch (error) {
      if (!(error instanceof CloudDomainError)
        || (error.code !== "STALE_AUTHORITY_REVISION" && error.code !== "REPOSITORY_BINDING_MISMATCH")) throw error;

      // The workspace-scoped session was already established above. Read a
      // minimal stored projection only for diagnostics; never promote it to
      // current execution authority or expose another tenant's binding.
      const session = await tx.controlSession.findFirst({
        where: { id: sessionId, organizationId, workspaceId },
        select: {
          id: true,
          status: true,
          authorityRevision: true,
          activeGoalRef: true,
          currentGoalRepoBinding: {
            select: {
              id: true,
              organizationId: true,
              workspaceId: true,
              sessionId: true,
              goalId: true,
              goalVersionId: true,
              goalVersion: true,
              repositoryId: true,
              authorityRevision: true,
            },
          },
        },
      });
      if (!session) throw new CloudDomainError("GOAL_REPO_BINDING_NOT_FOUND", "current Goal authority was not found in this workspace", 404);
      const stored = session.currentGoalRepoBinding;
      const binding = stored
        && stored.organizationId === organizationId
        && stored.workspaceId === workspaceId
        && stored.sessionId === sessionId
        ? {
          bindingId: stored.id,
          goalId: stored.goalId,
          goalVersionId: stored.goalVersionId,
          goalVersion: stored.goalVersion,
          repositoryId: stored.repositoryId,
          authorityRevision: stored.authorityRevision,
        }
        : null;
      return {
        authority: "NOT_PROVEN",
        source: "cloud_control_plane",
        scope: "STORED_CURRENT_BINDING_PROJECTION",
        executionAuthority: false,
        bindingAuthority: "NOT_EVALUATED",
        reason: error.code,
        organizationId,
        workspaceId,
        session: {
          sessionId: session.id,
          status: session.status,
          authorityRevision: session.authorityRevision,
          activeGoalRef: session.activeGoalRef,
        },
        binding,
      };
    }
    if (readback.goal.organizationId !== organizationId
      || readback.goal.workspaceId !== workspaceId
      || readback.binding.workspaceId !== workspaceId) {
      throw new CloudDomainError("GOAL_REPO_BINDING_NOT_FOUND", "current Goal authority was not found in this workspace", 404);
    }

    const goalVersion = await tx.goalVersion.findUnique({ where: { id: readback.goalVersion.goalVersionId } });
    if (!goalVersion
      || goalVersion.goalId !== readback.goal.goalId
      || goalVersion.workspaceId !== workspaceId
      || goalVersion.organizationId !== organizationId
      || goalVersion.version !== readback.goalVersion.goalVersion
      || goalVersion.contractDigest?.toLowerCase() !== readback.goalVersion.contractDigest
      || goalVersion.contractSchemaVersion !== readback.goalVersion.contractSchemaVersion) {
      throw new CloudDomainError("REPOSITORY_BINDING_MISMATCH", "the bound GoalVersion acceptance contract changed during readback", 409);
    }

    let contractPayload: VersionedGoalContractPayload;
    try {
      contractPayload = parseVersionContract(goalVersion.contractPayload, goalVersion.contractSchemaVersion);
      if (digest(contractPayload, goalVersion.contractSchemaVersion) !== readback.goalVersion.contractDigest) throw new Error("contract digest mismatch");
    } catch {
      throw new CloudDomainError("REPOSITORY_BINDING_MISMATCH", "the bound GoalVersion acceptance contract is invalid", 409);
    }

    return { ...readback, goalVersion: { ...readback.goalVersion, contractPayload } };
  }, { isolationLevel: "Serializable" });
}

export interface WorkspaceAdminGoalVersionContractReadback {
  authority: "CLOUD_AUTHORITATIVE";
  source: "cloud_control_plane";
  scope: "SAVED_GOALVERSION_CONTRACT";
  executionAuthority: false;
  bindingAuthority: "NOT_EVALUATED";
  organizationId: string;
  workspaceId: string;
  goal: {
    goalId: string;
    planloopGoalRef: string | null;
    codexGoalId: string | null;
    status: string;
  };
  goalVersion: {
    goalVersionId: string;
    goalVersion: number;
    status: GoalVersionStatus;
    contractDigest: string;
    contractSchemaVersion: number;
    contractPayload: VersionedGoalContractPayload;
  };
}

/**
 * Read one saved GoalVersion contract by its explicit identity and tenant
 * scope. This deliberately does not consult Session or GoalRepoBinding and
 * can therefore support product-contract review while execution authority is
 * stale or unavailable. The result is never execution authority.
 */
export async function getWorkspaceAdminGoalVersionContractReadback(
  prisma: PrismaClient,
  organizationId: string,
  workspaceId: string,
  goalId: string,
  goalVersionId: string,
): Promise<WorkspaceAdminGoalVersionContractReadback> {
  const db = prisma as Db;
  return db.$transaction(async (tx) => {
    const workspace = await tx.workspace.findFirst({
      where: { id: workspaceId, organizationId, active: true, organization: { active: true } },
      select: { id: true, organizationId: true },
    });
    if (!workspace) throw new CloudDomainError("GOAL_VERSION_NOT_FOUND", "the requested GoalVersion was not found in this workspace", 404);

    const goal = await tx.goal.findUnique({
      where: { id_organizationId_workspaceId: { id: goalId, organizationId, workspaceId } },
    });
    if (!goal) {
      throw new CloudDomainError("GOAL_VERSION_NOT_FOUND", "the requested GoalVersion was not found in this workspace", 404);
    }

    const goalVersion = await tx.goalVersion.findUnique({
      where: { id_organizationId_workspaceId: { id: goalVersionId, organizationId, workspaceId } },
    });
    if (!goalVersion || goalVersion.goalId !== goal.id) {
      throw new CloudDomainError("GOAL_VERSION_NOT_FOUND", "the requested GoalVersion was not found in this workspace", 404);
    }

    if (typeof goalVersion.contractDigest !== "string"
      || !/^[a-f0-9]{64}$/i.test(goalVersion.contractDigest)
      || !Number.isInteger(goalVersion.version)
      || goalVersion.version < 1
      || !Number.isInteger(goalVersion.contractSchemaVersion)
      || goalVersion.contractSchemaVersion < 1) {
      throw new CloudDomainError("GOAL_VERSION_CONTRACT_INVALID", "the saved GoalVersion contract identity is invalid", 409);
    }

    let contractPayload: VersionedGoalContractPayload;
    let status: GoalVersionStatus;
    try {
      status = parseGoalVersionStatus(goalVersion.status);
      contractPayload = parseVersionContract(goalVersion.contractPayload, goalVersion.contractSchemaVersion);
      if (digest(contractPayload, goalVersion.contractSchemaVersion) !== goalVersion.contractDigest.toLowerCase()) throw new Error("contract digest mismatch");
    } catch {
      throw new CloudDomainError("GOAL_VERSION_CONTRACT_INVALID", "the saved GoalVersion contract failed schema or digest verification", 409);
    }

    return {
      authority: "CLOUD_AUTHORITATIVE",
      source: "cloud_control_plane",
      scope: "SAVED_GOALVERSION_CONTRACT",
      executionAuthority: false,
      bindingAuthority: "NOT_EVALUATED",
      organizationId,
      workspaceId,
      goal: {
        goalId: goal.id,
        planloopGoalRef: typeof goal.planloopGoalRef === "string" ? goal.planloopGoalRef : null,
        codexGoalId: typeof goal.codexGoalId === "string" ? goal.codexGoalId : null,
        status: typeof goal.status === "string" ? goal.status : "UNKNOWN",
      },
      goalVersion: {
        goalVersionId: goalVersion.id,
        goalVersion: goalVersion.version,
        status,
        contractDigest: goalVersion.contractDigest.toLowerCase(),
        contractSchemaVersion: goalVersion.contractSchemaVersion,
        contractPayload,
      },
    };
  }, { isolationLevel: "Serializable" });
}

/** Reuse the existing authority checks within a caller's coherent transaction. */
export async function readAuthoritativeGoalRepoBindingInTransaction(tx: any, sessionId: string, readbackVersion: 1 | 2 = 2): Promise<AuthoritativeGoalRepoBindingReadbackV1 | AuthoritativeGoalRepoBindingReadbackV2> {
  if (readbackVersion !== 1 && readbackVersion !== 2) throw new CloudDomainError("GOAL_REPO_BINDING_READBACK_VERSION_INVALID", "the requested GoalRepoBinding readback version is invalid", 400);
    const session = await tx.controlSession.findUnique({ where: { id: sessionId }, include: { currentGoalRepoBinding: true } });
    if (!session || session.status !== "ACTIVE") throw new CloudDomainError("SESSION_NOT_ACTIVE", "control session is not active", 409);
    const binding = session.currentGoalRepoBinding;
    if (!binding || !session.currentGoalRepoBindingId || binding.id !== session.currentGoalRepoBindingId) throw new CloudDomainError("GOAL_REPO_BINDING_NOT_FOUND", "the current Goal repository binding was not found", 404);
    if (binding.organizationId !== session.organizationId || binding.workspaceId !== session.workspaceId || binding.sessionId !== session.id || binding.repositoryId !== session.repositoryId || binding.authorityRevision !== session.authorityRevision || binding.legacyActiveGoalRef !== session.activeGoalRef || session.currentGoalRepoBindingOrganizationId !== binding.organizationId || session.currentGoalRepoBindingWorkspaceId !== binding.workspaceId) throw new CloudDomainError("STALE_AUTHORITY_REVISION", "the current Goal repository binding is stale", 409);
    const [organization, workspace, repository, goal, goalVersion, disposition, membership, device, assignment] = await Promise.all([
      tx.organization.findUnique({ where: { id: session.organizationId } }),
      tx.workspace.findUnique({ where: { id: session.workspaceId } }),
      tx.logicalRepository.findUnique({ where: { id: binding.repositoryId } }),
      tx.goal.findUnique({ where: { id: binding.goalId } }),
      tx.goalVersion.findUnique({ where: { id: binding.goalVersionId } }),
      tx.goalLifecycleDisposition.findUnique({ where: { goalId_organizationId_workspaceId: { goalId: binding.goalId, organizationId: binding.organizationId, workspaceId: binding.workspaceId } } }),
      session.membershipId ? tx.membership.findUnique({ where: { id_workspaceId: { id: session.membershipId, workspaceId: session.workspaceId } } }) : null,
      tx.device.findUnique({ where: { id: session.deviceId } }),
      session.membershipId && tx.membershipRepositoryAssignment?.findUnique ? tx.membershipRepositoryAssignment.findUnique({ where: { membershipId_repositoryId: { membershipId: session.membershipId, repositoryId: binding.repositoryId } } }) : null,
    ]);
    if (!organization?.active || !workspace?.active || workspace.organizationId !== session.organizationId || !repository || repository.status !== "ACTIVE" || repository.organizationId !== session.organizationId || repository.workspaceId !== session.workspaceId || repository.normalizedRemoteIdentity !== binding.canonicalRemoteIdentity || repository.defaultBranch !== binding.branch || !membership || membership.status !== "ACTIVE" || !["workspace_owner", "workspace_admin"].includes(membership.role) || membership.workspaceId !== session.workspaceId || (tx.membershipRepositoryAssignment?.findUnique && (!assignment || assignment.workspaceId !== session.workspaceId || assignment.membershipId !== session.membershipId || assignment.repositoryId !== binding.repositoryId)) || !device || device.status !== "ACTIVE" || device.organizationId !== session.organizationId || device.workspaceId !== session.workspaceId || device.membershipId !== membership.id || !goal || goal.id !== binding.goalId || goal.organizationId !== session.organizationId || goal.workspaceId !== session.workspaceId || !goal.codexGoalId || goal.codexGoalId !== binding.legacyActiveGoalRef || !goalVersion || goalVersion.id !== binding.goalVersionId || goalVersion.goalId !== goal.id || goalVersion.organizationId !== session.organizationId || goalVersion.workspaceId !== session.workspaceId || goalVersion.version !== binding.goalVersion || goalVersion.status !== "ACTIVE" || typeof goalVersion.contractDigest !== "string" || !/^[a-f0-9]{64}$/i.test(goalVersion.contractDigest) || !Number.isInteger(goalVersion.contractSchemaVersion) || goalVersion.contractSchemaVersion < 1 || !(binding.boundAt instanceof Date ? Number.isFinite(binding.boundAt.getTime()) : Number.isFinite(Date.parse(binding.boundAt)))) throw new CloudDomainError("REPOSITORY_BINDING_MISMATCH", "the formal Goal repository authority is inconsistent", 409);
    try {
      const contractPayload = parseVersionContract(goalVersion.contractPayload, goalVersion.contractSchemaVersion);
      if (digest(contractPayload, goalVersion.contractSchemaVersion) !== goalVersion.contractDigest.toLowerCase()) throw new Error("contract digest mismatch");
    } catch { throw new CloudDomainError("REPOSITORY_BINDING_MISMATCH", "the GoalVersion contract authority is invalid", 409); }
    let planloopDisposition: AuthoritativeGoalRepoBindingReadback["goal"]["planloopDisposition"] = null;
    let providerState: AuthoritativeGoalRepoBindingReadback["goal"]["providerState"] = null;
    if (disposition) {
      try { planloopDisposition = parseGoalRuntimeDisposition(disposition.disposition) === "BLOCKED_MATERIAL" ? "BLOCKED_MATERIAL" : null; providerState = parseProviderGoalState(disposition.providerState); }
      catch { throw new CloudDomainError("REPOSITORY_BINDING_MISMATCH", "the Goal lifecycle authority is invalid", 409); }
    }
    const goalStatus = typeof goal.status === "string" ? goal.status : "";
    if (!(GOAL_CANONICAL_STATES as readonly string[]).includes(goalStatus) && !["BLOCKED", "COMPLETE"].includes(goalStatus)) throw new CloudDomainError("REPOSITORY_BINDING_MISMATCH", "the Goal lifecycle status is invalid", 409);
    if ((goal.runtimeDisposition ?? null) !== planloopDisposition || (planloopDisposition === null && goal.status === "BLOCKED") || (planloopDisposition !== null && goal.status !== "BLOCKED")) throw new CloudDomainError("REPOSITORY_BINDING_MISMATCH", "the Goal lifecycle authority is inconsistent", 409);
    const common = { authority: "CLOUD_AUTHORITATIVE" as const, source: "cloud_control_plane" as const, goal: { goalId: goal.id, workspaceId: goal.workspaceId, organizationId: goal.organizationId, codexGoalId: goal.codexGoalId, planloopDisposition, providerState }, goalVersion: { goalVersionId: goalVersion.id, goalVersion: goalVersion.version, contractDigest: goalVersion.contractDigest.toLowerCase(), contractSchemaVersion: goalVersion.contractSchemaVersion }, binding: { bindingId: binding.id, workspaceId: binding.workspaceId, sessionId: binding.sessionId, goalId: binding.goalId, goalVersionId: binding.goalVersionId, goalVersion: binding.goalVersion, legacyActiveGoalRef: binding.legacyActiveGoalRef, repositoryId: binding.repositoryId, canonicalRemoteIdentity: binding.canonicalRemoteIdentity, branch: binding.branch, inheritedHead: binding.inheritedHead, inheritedStatusDigest: binding.inheritedStatusDigest, authorityRevision: binding.authorityRevision, boundAt: new Date(binding.boundAt).toISOString() } };
    if (readbackVersion === 1) return common satisfies AuthoritativeGoalRepoBindingReadbackV1;
    return { ...common, goal: { ...common.goal, status: goalStatus as AuthoritativeGoalRepoBindingReadbackV2["goal"]["status"] } } satisfies AuthoritativeGoalRepoBindingReadbackV2;
}
