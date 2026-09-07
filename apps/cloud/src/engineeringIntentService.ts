import { createHash, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import {
  ENGINEERING_INTENT_KIND,
  canonicalGoalVersionBytes,
  engineeringIntentDigest,
  engineeringIntentToGoalContractPayload,
  parseGoalContractPayload,
  parseEngineeringIntent,
  parsePmOperatingContract,
  PM_OPERATING_CONTRACT,
  pmOperatingContractDigest,
  validateEngineeringIntentRevision,
  type EngineeringIntent,
} from "@planloop/shared-contracts";
import {
  pmBootstrapBatonForState,
  pmBootstrapNextActionForState,
  type EngineeringIntentBootstrapContext,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";

type Db = PrismaClient & Record<string, any>;
type Tx = Db;

export interface EngineeringIntentCreateInput {
  organizationId: string;
  workspaceId: string;
  payload: unknown;
  payloadDigest: string;
}

export interface EngineeringIntentRevisionInput {
  intentId: string;
  organizationId: string;
  workspaceId: string;
  expectedCurrentRevision: number;
  payload: unknown;
  payloadDigest: string;
}

export interface EngineeringIntentGoalLinkInput {
  intentId: string;
  organizationId: string;
  workspaceId: string;
  expectedCurrentRevision: number;
  goalId: string;
}

export interface EngineeringIntentReadback {
  authority: "CLOUD_AUTHORITATIVE";
  source: "CLOUD_CONTROL_PLANE";
  intent: {
    id: string;
    organizationId: string;
    workspaceId: string;
    revision: number;
    revisionId: string;
    state: EngineeringIntent["state"];
    payloadDigest: string;
    payload: EngineeringIntent;
    createdAt: string;
    updatedAt: string;
  };
  goal: {
    linkedGoalId: string | null;
    relationship: "NONE" | "LINKED_FROM_INTENT_REVISION";
    authority: "CLOUD_AUTHORITATIVE" | "NOT_PROVEN";
  };
}

const DIGEST_PATTERN = /^[a-f0-9]{64}$/u;
const INTENT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;

function db(value: PrismaClient | Tx): Db {
  return value as Db;
}

function domain(code: string, message: string, httpStatus = 409): never {
  throw new CloudDomainError(code, message, httpStatus);
}

function assertDigest(value: unknown, name: string): string {
  if (typeof value !== "string" || !DIGEST_PATTERN.test(value)) domain("INTENT_DIGEST_INVALID", `${name} must be a SHA-256 digest`, 400);
  return (value as string).toLowerCase();
}

function assertIntentId(value: unknown): string {
  if (typeof value !== "string" || !INTENT_ID_PATTERN.test(value)) domain("INTENT_ID_INVALID", "intentId is invalid", 400);
  return value;
}

function assertScope(row: any, organizationId: string, workspaceId: string, code = "INTENT_SCOPE_MISMATCH"): void {
  if (!row || row.organizationId !== organizationId || row.workspaceId !== workspaceId) domain(code, "Engineering Intent scope does not match the requested organization and workspace", 403);
}

async function assertTenant(tx: Tx, organizationId: string, workspaceId: string): Promise<void> {
  const organization = await tx.organization?.findUnique?.({ where: { id: organizationId } });
  const workspace = await tx.workspace?.findUnique?.({ where: { id: workspaceId } });
  if (!organization || organization.active === false) domain("ORGANIZATION_NOT_FOUND", "organization is not available", 403);
  if (!workspace || workspace.organizationId !== organizationId || workspace.active === false) domain("WORKSPACE_NOT_FOUND", "workspace is not available in the requested organization", 403);
}

async function appendAudit(tx: Tx, actorUserId: string, organizationId: string, resourceId: string, action: string, metadata: Record<string, unknown>): Promise<void> {
  if (!tx.auditEvent?.create) return;
  await tx.auditEvent.create({ data: {
    id: randomUUID(), organizationId, actorUserId, action, resourceType: "EngineeringIntent", resourceId, metadata: metadata as any,
  } });
}

function parsedPayload(input: unknown, expectedDigest: unknown): { payload: EngineeringIntent; digest: string } {
  let payload: EngineeringIntent;
  try { payload = parseEngineeringIntent(input); } catch { domain("INTENT_PAYLOAD_INVALID", "Engineering Intent payload is invalid", 400); }
  const digest = engineeringIntentDigest(payload);
  if (digest !== assertDigest(expectedDigest, "payloadDigest")) domain("INTENT_DIGEST_MISMATCH", "payloadDigest does not match the canonical Engineering Intent payload", 409);
  return { payload, digest };
}

async function assertLinkedGoalVersion(tx: Tx, head: any, revision: any, goal: any): Promise<void> {
  const currentVersion = await tx.goalVersion?.findFirst?.({
    where: { goalId: goal.id, organizationId: head.organizationId, workspaceId: head.workspaceId, status: "ACTIVE" },
    orderBy: { version: "desc" },
  });
  if (!currentVersion) domain("INTENT_GOAL_LINK_CORRUPT", "linked Goal has no active GoalVersion", 503);
  let storedGoalContract: ReturnType<typeof parseGoalContractPayload>;
  try { storedGoalContract = parseGoalContractPayload(currentVersion.contractPayload); } catch { domain("INTENT_GOAL_LINK_CORRUPT", "linked GoalVersion contract is invalid", 503); }
  const storedGoalDigest = createHash("sha256").update(canonicalGoalVersionBytes(storedGoalContract, currentVersion.contractSchemaVersion)).digest("hex");
  if (storedGoalDigest !== currentVersion.contractDigest) domain("INTENT_GOAL_LINK_CORRUPT", "linked GoalVersion contract digest is invalid", 503);
  const policy = storedGoalContract.verificationPolicy;
  if (policy.source !== ENGINEERING_INTENT_KIND || policy.intentId !== head.id || policy.intentRevisionId !== revision.id) domain("INTENT_GOAL_PROVENANCE_INVALID", "linked GoalVersion provenance does not reference the current Intent revision", 503);
}

async function lockHead(tx: Tx, intentId: string): Promise<any> {
  if (typeof tx.$queryRaw === "function") {
    await tx.$queryRaw`SELECT "id" FROM "EngineeringIntent" WHERE "id" = ${intentId} FOR UPDATE`;
  }
  return tx.engineeringIntent.findUnique({ where: { id: intentId } });
}

async function readbackInTransaction(tx: Tx, intentId: string, scope?: { organizationId?: string; workspaceId?: string }): Promise<EngineeringIntentReadback> {
  const head = await tx.engineeringIntent.findUnique({ where: { id: intentId } });
  if (!head) domain("INTENT_NOT_FOUND", "Engineering Intent was not found", 404);
  if (scope?.organizationId !== undefined && scope?.workspaceId !== undefined) assertScope(head, scope.organizationId, scope.workspaceId);
  const revision = await tx.engineeringIntentRevision.findUnique({ where: { intentId_revisionNumber: { intentId, revisionNumber: head.currentRevision } } });
  if (!revision || revision.intentId !== head.id || revision.organizationId !== head.organizationId || revision.workspaceId !== head.workspaceId || revision.revisionNumber !== head.currentRevision) domain("INTENT_READBACK_CONTRADICTION", "authoritative Engineering Intent head and revision disagree", 503);
  const parsed = parsedPayload(revision.payload, revision.payloadDigest).payload;
  if (parsed.intentId !== head.id || parsed.state !== head.currentState || engineeringIntentDigest(parsed) !== revision.payloadDigest) domain("INTENT_READBACK_CORRUPT", "authoritative Engineering Intent payload integrity could not be verified", 503);
  let goal: any = null;
  if (head.goalId !== null) {
    goal = await tx.goal.findUnique({ where: { id: head.goalId } });
    if (!goal || goal.organizationId !== head.organizationId || goal.workspaceId !== head.workspaceId) domain("INTENT_GOAL_LINK_CORRUPT", "linked Goal does not match the authoritative Intent scope", 503);
    await assertLinkedGoalVersion(tx, head, revision, goal);
  }
  return {
    authority: "CLOUD_AUTHORITATIVE",
    source: "CLOUD_CONTROL_PLANE",
    intent: {
      id: head.id,
      organizationId: head.organizationId,
      workspaceId: head.workspaceId,
      revision: revision.revisionNumber,
      revisionId: revision.id,
      state: parsed.state,
      payloadDigest: revision.payloadDigest,
      payload: parsed,
      createdAt: new Date(head.createdAt).toISOString(),
      updatedAt: new Date(head.updatedAt).toISOString(),
    },
    goal: {
      linkedGoalId: goal?.id ?? null,
      relationship: goal ? "LINKED_FROM_INTENT_REVISION" : "NONE",
      authority: goal ? "CLOUD_AUTHORITATIVE" : "NOT_PROVEN",
    },
  };
}

export async function createEngineeringIntent(prisma: PrismaClient, actorUserId: string, input: EngineeringIntentCreateInput): Promise<EngineeringIntentReadback> {
  const { payload, digest } = parsedPayload(input.payload, input.payloadDigest);
  if (payload.revisionIdentity.revisionNumber !== 1) domain("INTENT_REVISION_INVALID", "initial Engineering Intent revision must be 1", 400);
  const intentId = assertIntentId(payload.intentId);
  const client = db(prisma);
  return (client.$transaction as any)(async (tx: Tx) => {
    await assertTenant(tx, input.organizationId, input.workspaceId);
    const existing = await tx.engineeringIntent.findUnique({ where: { id: intentId } });
    if (existing) domain("INTENT_ALREADY_EXISTS", "Engineering Intent already exists", 409);
    const now = new Date();
    await tx.engineeringIntent.create({ data: {
      id: intentId, organizationId: input.organizationId, workspaceId: input.workspaceId, currentRevision: 1, currentState: payload.state,
      goalId: null, createdByUserId: actorUserId, createdAt: now, updatedAt: now,
    } });
    await tx.engineeringIntentRevision.create({ data: {
      id: payload.revisionIdentity.revisionId, intentId, organizationId: input.organizationId, workspaceId: input.workspaceId,
      revisionNumber: 1, payload: payload as any, payloadDigest: digest, reason: payload.revisionIdentity.reason, recordedByUserId: actorUserId, createdAt: now,
    } });
    await appendAudit(tx, actorUserId, input.organizationId, intentId, "ENGINEERING_INTENT_CREATED", { revision: 1, state: payload.state, payloadDigest: digest });
    return readbackInTransaction(tx, intentId, input);
  });
}

export async function appendEngineeringIntentRevision(prisma: PrismaClient, actorUserId: string, input: EngineeringIntentRevisionInput): Promise<EngineeringIntentReadback> {
  const intentId = assertIntentId(input.intentId);
  const { payload, digest } = parsedPayload(input.payload, input.payloadDigest);
  if (payload.intentId !== intentId) domain("INTENT_ID_MISMATCH", "revision payload intentId does not match the requested Intent", 409);
  if (!Number.isInteger(input.expectedCurrentRevision) || input.expectedCurrentRevision < 1) domain("INTENT_REVISION_INVALID", "expectedCurrentRevision must be positive", 400);
  const client = db(prisma);
  return (client.$transaction as any)(async (tx: Tx) => {
    const head = await lockHead(tx, intentId);
    if (!head) domain("INTENT_NOT_FOUND", "Engineering Intent was not found", 404);
    assertScope(head, input.organizationId, input.workspaceId);
    if (head.currentRevision !== input.expectedCurrentRevision) domain("INTENT_REVISION_CONFLICT", "Engineering Intent head is stale; no revision was appended", 409);
    if (head.goalId !== null) domain("INTENT_LINKED_REVISION_IMMUTABLE", "a Goal-linked Intent cannot append a revision without creating a new Intent", 409);
    const current = await tx.engineeringIntentRevision.findUnique({ where: { intentId_revisionNumber: { intentId, revisionNumber: head.currentRevision } } });
    if (!current) domain("INTENT_READBACK_CONTRADICTION", "current Engineering Intent revision is missing", 503);
    const previous = parsedPayload(current.payload, current.payloadDigest).payload;
    if (previous.revisionIdentity.revisionNumber !== head.currentRevision) domain("INTENT_READBACK_CORRUPT", "current Engineering Intent revision number is corrupt", 503);
    if (payload.revisionIdentity.revisionNumber !== head.currentRevision + 1) domain("INTENT_REVISION_INVALID", "next Engineering Intent revision must increment by one", 409);
    try { validateEngineeringIntentRevision(previous, payload); } catch { domain("INTENT_REVISION_TRANSITION_INVALID", "Engineering Intent revision transition is invalid", 409); }
    await tx.engineeringIntentRevision.create({ data: {
      id: payload.revisionIdentity.revisionId, intentId, organizationId: head.organizationId, workspaceId: head.workspaceId,
      revisionNumber: payload.revisionIdentity.revisionNumber, payload: payload as any, payloadDigest: digest, reason: payload.revisionIdentity.reason, recordedByUserId: actorUserId,
    } });
    await tx.engineeringIntent.update({ where: { id: intentId }, data: { currentRevision: payload.revisionIdentity.revisionNumber, currentState: payload.state, updatedAt: new Date() } });
    await appendAudit(tx, actorUserId, head.organizationId, intentId, "ENGINEERING_INTENT_REVISION_APPENDED", { revision: payload.revisionIdentity.revisionNumber, state: payload.state, payloadDigest: digest });
    return readbackInTransaction(tx, intentId, input);
  });
}

export async function readEngineeringIntent(prisma: PrismaClient, intentId: string, organizationId: string, workspaceId: string): Promise<EngineeringIntentReadback> {
  assertIntentId(intentId);
  const client = db(prisma);
  return (client.$transaction as any)((tx: Tx) => readbackInTransaction(tx, intentId, { organizationId, workspaceId }));
}

export async function linkEngineeringIntentGoal(prisma: PrismaClient, actorUserId: string, input: EngineeringIntentGoalLinkInput): Promise<EngineeringIntentReadback> {
  const client = db(prisma);
  return (client.$transaction as any)(async (tx: Tx) => {
    const head = await lockHead(tx, assertIntentId(input.intentId));
    if (!head) domain("INTENT_NOT_FOUND", "Engineering Intent was not found", 404);
    assertScope(head, input.organizationId, input.workspaceId);
    if (head.currentRevision !== input.expectedCurrentRevision) domain("INTENT_REVISION_CONFLICT", "Engineering Intent head is stale; Goal linkage was not changed", 409);
    const revision = await tx.engineeringIntentRevision.findUnique({ where: { intentId_revisionNumber: { intentId: head.id, revisionNumber: head.currentRevision } } });
    if (!revision) domain("INTENT_READBACK_CONTRADICTION", "current Engineering Intent revision is missing", 503);
    const parsed = parsedPayload(revision.payload, revision.payloadDigest).payload;
    if (parsed.state !== "INTENT_READY") domain("INTENT_NOT_READY", "Goal linkage requires INTENT_READY", 409);
    if (head.goalId && head.goalId !== input.goalId) domain("INTENT_GOAL_LINK_CONFLICT", "Engineering Intent is already linked to a different Goal", 409);
    const goal = await tx.goal.findUnique({ where: { id: input.goalId } });
    if (!goal) domain("GOAL_NOT_FOUND", "linked Goal was not found", 404);
    const linkedGoal = goal as any;
    assertScope(linkedGoal, input.organizationId, input.workspaceId, "GOAL_SCOPE_MISMATCH");
    await assertLinkedGoalVersion(tx, head, revision, linkedGoal);
    let contract: ReturnType<typeof engineeringIntentToGoalContractPayload>;
    try { contract = engineeringIntentToGoalContractPayload(parsed); } catch { domain("INTENT_GOAL_PROVENANCE_INVALID", "Intent cannot be linked because its Goal contract is invalid", 409); }
    const policy = contract.verificationPolicy;
    if (policy.source !== ENGINEERING_INTENT_KIND || policy.intentId !== head.id || policy.intentRevisionId !== revision.id) domain("INTENT_GOAL_PROVENANCE_INVALID", "GoalVersion provenance does not reference this Intent revision", 409);
    // Re-linking the same Goal is a validated no-op.  This keeps the linkage
    // operation idempotent instead of advancing head timestamps or emitting
    // duplicate audit evidence for an already-authoritative relationship.
    if (head.goalId !== linkedGoal.id) {
      await tx.engineeringIntent.update({ where: { id: head.id }, data: { goalId: linkedGoal.id, updatedAt: new Date() } });
      await appendAudit(tx, actorUserId, head.organizationId, head.id, "ENGINEERING_INTENT_GOAL_LINKED", { revision: head.currentRevision, revisionId: revision.id, goalId: linkedGoal.id });
    }
    return readbackInTransaction(tx, head.id, input);
  });
}

export function projectPmBootstrap(readback: EngineeringIntentReadback): EngineeringIntentBootstrapContext {
  parsePmOperatingContract(PM_OPERATING_CONTRACT);
  return {
    kind: "planloop.engineering-intent-pm-bootstrap",
    version: 1,
    operatingContract: { id: "ENGINEERING_INTENT_AND_PM_OPERATING_CONTRACT_V1", version: 1, digest: pmOperatingContractDigest(), contract: PM_OPERATING_CONTRACT },
    identity: { role: "WEB_GPT_PM" },
    intent: {
      id: readback.intent.id,
      revision: readback.intent.revision,
      revisionId: readback.intent.revisionId,
      state: readback.intent.state,
      payloadDigest: readback.intent.payloadDigest,
      payload: readback.intent.payload,
    },
    goal: { id: readback.goal.linkedGoalId, relationship: readback.goal.relationship, authority: readback.goal.authority },
    baton: { owner: pmBootstrapBatonForState(readback.intent.state), state: readback.intent.state },
    nextAction: pmBootstrapNextActionForState(readback.intent.state, readback.goal.linkedGoalId !== null),
    responsibility: PM_OPERATING_CONTRACT.responsibilities,
    unresolved: { engineeringQuestions: readback.intent.payload.engineeringQuestions, materialDecisions: readback.intent.payload.unresolvedMaterialDecisions },
    provenance: { intent: "CLOUD_AUTHORITATIVE", goal: readback.goal.authority },
    authority: { executionAuthorized: false },
  };
}
