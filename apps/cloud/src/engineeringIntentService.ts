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
  ENGINEERING_INTENT_STATES,
  validateEngineeringIntentRevision,
  evaluateEngineeringProposalTransition,
  type EngineeringProposalMateriality,
  type EngineeringProposalPromotionBasis,
  type EngineeringProposalRequestedDisposition,
  type EngineeringIntent,
} from "@planloop/shared-contracts";
import {
  pmBootstrapBatonForState,
  pmBootstrapNextActionForState,
  type EngineeringIntentBootstrapContext,
} from "@planloop/shared-contracts";
import {
  createFreshSessionWorkContextReadback,
  type FreshSessionWorkContextReadback,
} from "@planloop/shared-contracts";
import {
  createFreshSessionWorkContextDiscoveryReadback,
  type FreshSessionWorkContextDiscoveryReadback,
  type FreshSessionDiscoveryCompleteness,
  type FreshSessionDiscoveryIdentityStatus,
  type FreshSessionDiscoveryIntentResolution,
  type FreshSessionDiscoveryRepositoryCandidate,
  type FreshSessionDiscoveryRepositoryResolution,
  type FreshSessionDiscoveryWorkspaceCandidate,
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
  proposalDecision?: EngineeringProposalDecisionInput;
}

export interface EngineeringProposalDecisionInput {
  baseRevision: number;
  frozenScopeDigest: string;
  incomingSemanticIdentityDigest?: string | null;
  requestedDisposition?: EngineeringProposalRequestedDisposition;
  promotionBasis?: EngineeringProposalPromotionBasis | null;
  evidenceReferences?: readonly string[];
  materiality?: EngineeringProposalMateriality;
  proposalSource?: string | null;
}

export interface EngineeringProposalDecisionReadback {
  id: string;
  intentId: string;
  intentRevision: number;
  baseRevision: number;
  proposalDigest: string;
  frozenScopeDigest: string;
  decisionDigest: string;
  disposition: string;
  promotionBasis: string | null;
  evidenceReferences: readonly string[];
  policyVersion: number;
  decidedAt: string;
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
    frozenScopeDigest: string | null;
    payload: EngineeringIntent;
    createdAt: string;
    updatedAt: string;
  };
  goal: {
    linkedGoalId: string | null;
    relationship: "NONE" | "LINKED_FROM_INTENT_REVISION";
    authority: "CLOUD_AUTHORITATIVE" | "NOT_PROVEN";
  };
  proposalDecision: EngineeringProposalDecisionReadback | null;
}

export interface FreshSessionWorkContextResolutionInput {
  organizationId: string;
  workspaceId: string;
  sessionId: string;
  repositoryId: string | null;
  projectRef: string | null;
}

const DIGEST_PATTERN = /^[a-f0-9]{64}$/u;
const INTENT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const PROMOTION_EVENT_ACTIONS: Record<EngineeringProposalPromotionBasis, readonly string[]> = {
  NEW_EVIDENCE: ["ENGINEERING_EVIDENCE_RECORDED", "ENGINEERING_VERIFIER_EVIDENCE_RECORDED", "ENGINEERING_RUNTIME_EVIDENCE_RECORDED"],
  ACCEPTANCE_GAP: ["ENGINEERING_ACCEPTANCE_GAP_RECORDED"],
  MATERIAL_RISK: ["ENGINEERING_MATERIAL_RISK_RECORDED"],
  MATERIAL_CONTRADICTION: ["ENGINEERING_MATERIAL_CONTRADICTION_RECORDED"],
};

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

function maturityForState(state: string): "FRAMING" | "DIVERGENCE" | "CHALLENGE" | "CONVERGENCE" | "FROZEN" | "EXECUTION" | "EVIDENCE_FEEDBACK" | "NOT_PROVEN" {
  if (state === "INTENT_READY") return "FROZEN";
  if (state === "NEEDS_ENGINEERING_READBACK") return "CHALLENGE";
  if (state === "INTENT_DRAFT") return "FRAMING";
  return "NOT_PROVEN";
}

function proposalDecisionReadback(row: any): EngineeringProposalDecisionReadback {
  return {
    id: row.id,
    intentId: row.intentId,
    intentRevision: row.intentRevision,
    baseRevision: row.baseRevision,
    proposalDigest: row.proposalDigest,
    frozenScopeDigest: row.frozenScopeDigest,
    decisionDigest: row.decisionDigest,
    disposition: row.disposition,
    promotionBasis: row.promotionBasis ?? null,
    evidenceReferences: Array.isArray(row.evidenceReferences) ? row.evidenceReferences : [],
    policyVersion: row.policyVersion,
    decidedAt: new Date(row.decidedAt).toISOString(),
  };
}

function proposalDecisionContextDigest(input: {
  result: ReturnType<typeof evaluateEngineeringProposalTransition>;
  baseRevision: number;
  frozenScopeDigest: string;
  incomingSemanticIdentityDigest?: string | null;
  requestedDisposition?: EngineeringProposalRequestedDisposition;
  promotionBasis?: EngineeringProposalPromotionBasis | null;
  materiality?: EngineeringProposalMateriality;
}): string {
  return createHash("sha256").update(JSON.stringify({
    policyVersion: input.result.policyVersion,
    baseRevision: input.baseRevision,
    frozenScopeDigest: input.frozenScopeDigest,
    incomingSemanticIdentityDigest: input.incomingSemanticIdentityDigest ?? null,
    requestedDisposition: input.requestedDisposition ?? null,
    promotionBasis: input.promotionBasis ?? null,
    materiality: input.materiality ?? null,
    disposition: input.result.disposition,
    rationale: input.result.rationale,
    evidenceReferences: input.result.evidenceReferences,
  })).digest("hex");
}

async function persistProposalDecision(tx: Tx, input: {
  actorUserId: string;
  head: any;
  targetRevision: number;
  proposalDigest: string;
  decision: EngineeringProposalDecisionInput;
}): Promise<EngineeringProposalDecisionReadback> {
  if (!tx.engineeringProposalDecision?.create) domain("PROPOSAL_DECISION_PERSISTENCE_UNAVAILABLE", "proposal decision persistence is not configured", 503);
  const frozenScopeDigest = assertDigest(input.decision.frozenScopeDigest, "frozenScopeDigest");
  if (!Number.isInteger(input.decision.baseRevision) || input.decision.baseRevision < 1 || input.decision.baseRevision !== input.head.currentRevision || input.targetRevision !== input.decision.baseRevision + 1) {
    domain("PROPOSAL_DECISION_STALE", "proposal decision does not apply to the current Intent revision", 409);
  }
  if (input.head.frozenScopeDigest !== null && input.head.frozenScopeDigest !== undefined && input.head.frozenScopeDigest !== frozenScopeDigest) {
    domain("PROPOSAL_DECISION_STALE", "proposal decision frozen scope does not match the authoritative Intent scope", 409);
  }
  const result = evaluateEngineeringProposalTransition({
    currentMaturity: maturityForState(input.head.currentState),
    frozenSemanticIdentityDigest: frozenScopeDigest,
    incomingSemanticIdentityDigest: input.decision.incomingSemanticIdentityDigest,
    incomingProposalDigest: input.proposalDigest,
    requestedDisposition: input.decision.requestedDisposition,
    promotionBasis: input.decision.promotionBasis,
    evidenceReferences: input.decision.evidenceReferences,
    currentIntentId: input.head.id,
    proposalIntentId: input.head.id,
    materiality: input.decision.materiality,
    proposalSource: input.decision.proposalSource,
  });
  const decisionDigest = proposalDecisionContextDigest({
    result,
    baseRevision: input.decision.baseRevision,
    frozenScopeDigest,
    incomingSemanticIdentityDigest: input.decision.incomingSemanticIdentityDigest,
    requestedDisposition: input.decision.requestedDisposition,
    promotionBasis: input.decision.promotionBasis,
    materiality: input.decision.materiality,
  });
  if (result.disposition === "PROMOTE_REQUIRED_CHANGE" && result.promotionBasis !== null) await assertEvidenceReferences(tx, input.head, result.promotionBasis, result.evidenceReferences);
  const existing = tx.engineeringProposalDecision.findFirst
    ? await tx.engineeringProposalDecision.findFirst({ where: {
      intentId: input.head.id,
      organizationId: input.head.organizationId,
      workspaceId: input.head.workspaceId,
      intentRevision: input.targetRevision,
      baseRevision: input.decision.baseRevision,
      proposalDigest: input.proposalDigest,
      frozenScopeDigest,
      decisionDigest,
      policyVersion: result.policyVersion,
    }, orderBy: { decidedAt: "asc" } })
    : null;
  if (existing) return proposalDecisionReadback(existing);
  const row = await tx.engineeringProposalDecision.create({ data: {
    id: randomUUID(),
    organizationId: input.head.organizationId,
    workspaceId: input.head.workspaceId,
    intentId: input.head.id,
      intentRevision: input.targetRevision,
      baseRevision: input.decision.baseRevision,
    proposalDigest: input.proposalDigest,
    frozenScopeDigest,
    disposition: result.disposition,
    promotionBasis: result.promotionBasis,
    evidenceReferences: result.evidenceReferences as any,
      policyVersion: result.policyVersion,
      decisionDigest,
    decidedAt: new Date(),
  } });
  await appendAudit(tx, input.actorUserId, input.head.organizationId, input.head.id, "ENGINEERING_PROPOSAL_DECISION_RECORDED", {
    intentRevision: input.targetRevision,
    proposalDigest: input.proposalDigest,
    frozenScopeDigest,
    disposition: result.disposition,
    promotionBasis: result.promotionBasis,
    evidenceReferences: result.evidenceReferences,
    policyVersion: result.policyVersion,
  });
  return proposalDecisionReadback(row);
}

function assertScope(row: any, organizationId: string, workspaceId: string, code = "INTENT_SCOPE_MISMATCH"): void {
  if (!row || row.organizationId !== organizationId || row.workspaceId !== workspaceId) domain(code, "Engineering Intent scope does not match the requested organization and workspace", 403);
}

async function assertEvidenceReferences(tx: Tx, head: any, basis: EngineeringProposalPromotionBasis, references: readonly string[]): Promise<void> {
  if (references.length === 0) domain("PROPOSAL_EVIDENCE_REQUIRED", "qualifying promotion requires authoritative evidence references", 409);
  if (!tx.auditEvent?.findUnique) domain("PROPOSAL_EVIDENCE_AUTHORITY_UNAVAILABLE", "authoritative evidence lookup is not configured", 503);
  for (const reference of references) {
    const evidence = await tx.auditEvent.findUnique({ where: { id: reference } });
    if (!evidence || evidence.organizationId !== head.organizationId || evidence.resourceId !== head.id || !PROMOTION_EVENT_ACTIONS[basis].includes(evidence.action)) {
      domain("PROPOSAL_EVIDENCE_REFERENCE_INVALID", "evidence reference is missing or outside the Intent scope", 409);
    }
  }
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
  try { storedGoalContract = parseGoalContractPayload(currentVersion.contractPayload, currentVersion.contractSchemaVersion); } catch { domain("INTENT_GOAL_LINK_CORRUPT", "linked GoalVersion contract is invalid", 503); }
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
  const head: any = await tx.engineeringIntent.findUnique({ where: { id: intentId } });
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
  let proposalDecision: EngineeringProposalDecisionReadback | null = null;
  if (tx.engineeringProposalDecision?.findFirst) {
    const decision = await tx.engineeringProposalDecision.findFirst({ where: {
      intentId: head.id, organizationId: head.organizationId, workspaceId: head.workspaceId, intentRevision: head.currentRevision,
    }, orderBy: { decidedAt: "desc" } });
    if (decision) proposalDecision = proposalDecisionReadback(decision);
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
      frozenScopeDigest: head.frozenScopeDigest ?? null,
      payload: parsed,
      createdAt: new Date(head.createdAt).toISOString(),
      updatedAt: new Date(head.updatedAt).toISOString(),
    },
    goal: {
      linkedGoalId: goal?.id ?? null,
      relationship: goal ? "LINKED_FROM_INTENT_REVISION" : "NONE",
      authority: goal ? "CLOUD_AUTHORITATIVE" : "NOT_PROVEN",
    },
    proposalDecision,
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
      frozenScopeDigest: payload.state === "INTENT_READY" ? digest : null,
      goalId: null, createdByUserId: actorUserId, createdAt: now, updatedAt: now,
    } as any });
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
    if (head.currentState === "INTENT_READY" && !input.proposalDecision) {
      domain("PROPOSAL_DECISION_REQUIRED", "an Intent revision from INTENT_READY requires a persisted qualifying proposal decision", 409);
    }
    try { validateEngineeringIntentRevision(previous, payload); } catch { domain("INTENT_REVISION_TRANSITION_INVALID", "Engineering Intent revision transition is invalid", 409); }
    let persistedDecision: EngineeringProposalDecisionReadback | null = null;
    if (input.proposalDecision) {
      persistedDecision = await persistProposalDecision(tx, {
        actorUserId,
        head,
        targetRevision: payload.revisionIdentity.revisionNumber,
        proposalDigest: digest,
        decision: input.proposalDecision,
      });
      if (persistedDecision.disposition !== "PROMOTE_REQUIRED_CHANGE") {
        domain("PROPOSAL_TRANSITION_NOT_AUTHORIZED", `proposal disposition ${persistedDecision.disposition} cannot authorize an Intent revision`, 409);
      }
    }
    await tx.engineeringIntentRevision.create({ data: {
      id: payload.revisionIdentity.revisionId, intentId, organizationId: head.organizationId, workspaceId: head.workspaceId,
      revisionNumber: payload.revisionIdentity.revisionNumber, payload: payload as any, payloadDigest: digest, reason: payload.revisionIdentity.reason, recordedByUserId: actorUserId,
      proposalDecisionId: persistedDecision?.id ?? null,
    } as any });
    await tx.engineeringIntent.update({ where: { id: intentId }, data: { currentRevision: payload.revisionIdentity.revisionNumber, currentState: payload.state, frozenScopeDigest: head.frozenScopeDigest ?? (payload.state === "INTENT_READY" ? digest : null), updatedAt: new Date() } as any });
    await appendAudit(tx, actorUserId, head.organizationId, intentId, "ENGINEERING_INTENT_REVISION_APPENDED", { revision: payload.revisionIdentity.revisionNumber, state: payload.state, payloadDigest: digest, proposalDecisionId: persistedDecision?.id ?? null });
    return readbackInTransaction(tx, intentId, input);
  });
}

export interface EngineeringProposalDecisionRecordInput {
  intentId: string;
  organizationId: string;
  workspaceId: string;
  expectedCurrentRevision: number;
  proposalDigest: string;
  proposalDecision: EngineeringProposalDecisionInput;
}

/**
 * Persist a deterministic proposal disposition without mutating the Intent.
 * This is the durable cross-chat/restart handoff for ECHO, DISCOVERY,
 * OPTIONAL, PM_DECISION_REQUIRED, and qualifying promotion decisions.
 */
export async function recordEngineeringProposalDecision(prisma: PrismaClient, actorUserId: string, input: EngineeringProposalDecisionRecordInput): Promise<EngineeringProposalDecisionReadback> {
  const intentId = assertIntentId(input.intentId);
  const proposalDigest = assertDigest(input.proposalDigest, "proposalDigest");
  if (!Number.isInteger(input.expectedCurrentRevision) || input.expectedCurrentRevision < 1) domain("INTENT_REVISION_INVALID", "expectedCurrentRevision must be positive", 400);
  const client = db(prisma);
  return (client.$transaction as any)(async (tx: Tx) => {
    const head = await lockHead(tx, intentId);
    if (!head) domain("INTENT_NOT_FOUND", "Engineering Intent was not found", 404);
    assertScope(head, input.organizationId, input.workspaceId);
    if (head.currentRevision !== input.expectedCurrentRevision) domain("INTENT_REVISION_CONFLICT", "Engineering Intent head is stale; proposal decision was not recorded", 409);
    return persistProposalDecision(tx, {
      actorUserId,
      head,
      targetRevision: input.expectedCurrentRevision + 1,
      proposalDigest,
      decision: input.proposalDecision,
    });
  });
}

export async function readEngineeringIntent(prisma: PrismaClient, intentId: string, organizationId: string, workspaceId: string): Promise<EngineeringIntentReadback> {
  assertIntentId(intentId);
  const client = db(prisma);
  return (client.$transaction as any)((tx: Tx) => readbackInTransaction(tx, intentId, { organizationId, workspaceId }));
}

/**
 * Resolve a fresh session's existing Engineering Intent without creating or
 * mutating anything. A persisted projectRef is an exact binding when present;
 * otherwise the bounded workspace candidate list is intentionally ambiguous
 * until a caller has one deterministic candidate. This keeps fresh-session
 * convenience separate from authority and prevents guessing a Goal/Intent.
 */
export async function resolveFreshSessionWorkContext(
  prisma: PrismaClient,
  input: FreshSessionWorkContextResolutionInput,
): Promise<FreshSessionWorkContextReadback> {
  const client = db(prisma);
  if (!client.engineeringIntent?.findMany) domain("INTENT_RESOLUTION_UNAVAILABLE", "Engineering Intent candidate readback is not configured", 503);

  let rows: any[];
  try {
    const repositoryScope = input.repositoryId
      ? {
        OR: [
          // A draft/unlinked Intent is still a legitimate workspace candidate;
          // keeping it in the set makes the resolver conservative (it becomes
          // ambiguous when a repo-linked candidate also exists) instead of
          // silently selecting a different repository's Goal.
          { goalId: null },
          {
            goal: {
              bindings: {
                some: {
                  organizationId: input.organizationId,
                  workspaceId: input.workspaceId,
                  repositoryId: input.repositoryId,
                },
              },
            },
          },
        ],
      }
      : {};
    rows = await client.engineeringIntent.findMany({
      where: {
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        ...(input.projectRef ? { id: input.projectRef } : {}),
        ...(!input.projectRef ? repositoryScope : {}),
      },
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      // Read one extra row so a large workspace can never be mistaken for a
      // single candidate merely because the response is bounded.
      take: 33,
      select: { id: true, currentRevision: true, currentState: true, goalId: true, updatedAt: true },
    });
  } catch {
    domain("INTENT_RESOLUTION_UNAVAILABLE", "Engineering Intent candidate readback is unavailable", 503);
  }

  if (!Array.isArray(rows)) domain("INTENT_RESOLUTION_UNAVAILABLE", "Engineering Intent candidate readback is unavailable", 503);

  if (input.projectRef && rows.length === 0) {
    return createFreshSessionWorkContextReadback({
      kind: "planloop.fresh-session-work-context-resolution",
      version: 1,
      authority: "CLOUD_AUTHORITATIVE",
      source: "CLOUD_CONTROL_PLANE",
      observedAt: new Date().toISOString(),
      workspaceId: null,
      sessionId: input.sessionId,
      repositoryId: input.repositoryId,
      projectRef: input.projectRef,
      identityClassification: "NEW_ONLY",
      workspaceScope: { completeness: "COMPLETE", returnedCount: 1, truncated: false },
      workspaces: [{ workspaceId: input.workspaceId, displayName: input.workspaceId, intentScope: { completeness: "COMPLETE", returnedCount: 0, truncated: false }, candidates: [] }],
      resolution: "SESSION_PROJECT_REF_UNRESOLVED",
      selected: null,
      selectedIntentId: null,
      executionAuthorized: false,
    });
  }

  const boundedRows = rows.slice(0, 32);
  const candidates = boundedRows.map((row, index) => {
    const updatedAt = row && typeof row === "object"
      ? row.updatedAt instanceof Date
        ? row.updatedAt.toISOString()
        : typeof row.updatedAt === "string" ? row.updatedAt : ""
      : "";
    if (!row || typeof row !== "object" || typeof row.id !== "string" || !INTENT_ID_PATTERN.test(row.id) || !Number.isInteger(row.currentRevision) || row.currentRevision < 1 || typeof row.currentState !== "string" || !(ENGINEERING_INTENT_STATES as readonly string[]).includes(row.currentState) || !updatedAt || !Number.isFinite(Date.parse(updatedAt))) {
      domain("INTENT_CANDIDATE_INVALID", `Engineering Intent candidate ${index + 1} is invalid`, 503);
    }
    return {
      intentId: row.id,
      revision: row.currentRevision,
      state: row.currentState,
      goalLinked: row.goalId !== null && row.goalId !== undefined,
      updatedAt,
    };
  });

  const workspace = {
    workspaceId: input.workspaceId,
    displayName: input.workspaceId,
    intentScope: { completeness: "COMPLETE" as const, returnedCount: candidates.length, truncated: rows.length > 32 },
    candidates,
  };
  const resolution = rows.length === 0
    ? "FIRST_USE_ZERO_INTENT" as const
    : rows.length === 1
      ? "AUTO_BOUND" as const
      : "AMBIGUOUS" as const;
  const selectedIntentId = resolution === "AUTO_BOUND" ? candidates[0]!.intentId : null;
  return createFreshSessionWorkContextReadback({
    kind: "planloop.fresh-session-work-context-resolution",
    version: 1,
    authority: "CLOUD_AUTHORITATIVE",
    source: "CLOUD_CONTROL_PLANE",
    observedAt: new Date().toISOString(),
    workspaceId: selectedIntentId ? input.workspaceId : null,
    sessionId: input.sessionId,
    repositoryId: input.repositoryId,
    projectRef: input.projectRef,
    identityClassification: "NEW_ONLY",
    workspaceScope: { completeness: "COMPLETE", returnedCount: 1, truncated: false },
    workspaces: [workspace],
    resolution,
    selected: selectedIntentId ? { workspaceId: input.workspaceId, intentId: selectedIntentId } : null,
    selectedIntentId,
    executionAuthorized: false,
  });
}

export interface FreshSessionWorkContextDiscoveryInput {
  organizationId: string;
  workspaceId?: string | null;
  repositoryId?: string | null;
  projectRef?: string | null;
  identityResolution: FreshSessionDiscoveryIdentityStatus;
  workspaceCandidates: readonly FreshSessionDiscoveryWorkspaceCandidate[];
  workspaceCandidatesTruncated?: boolean;
  repositoryCandidates?: readonly FreshSessionDiscoveryRepositoryCandidate[];
  repositoryCandidatesTruncated?: boolean;
}

function freshDiscoveryWorkspace(input: FreshSessionWorkContextDiscoveryInput): {
  resolution: "FIRST_USE_ZERO_WORKSPACE" | "AUTO_BOUND_SINGLE_WORKSPACE" | "EXPLICIT_WORKSPACE_SELECTED" | "AMBIGUOUS_WORKSPACES" | "WORKSPACE_SELECTION_UNRESOLVED";
  selectedWorkspaceId: string | null;
  workspaceId: string | null;
  conflicts: string[];
} {
  const requested = input.workspaceId ?? null;
  if (requested !== null) {
    const match = input.workspaceCandidates.find(candidate => candidate.workspaceId === requested);
    if (!match) return { resolution: "WORKSPACE_SELECTION_UNRESOLVED", selectedWorkspaceId: null, workspaceId: null, conflicts: ["WORKSPACE_SELECTION_REQUIRED"] };
    return { resolution: "EXPLICIT_WORKSPACE_SELECTED", selectedWorkspaceId: requested, workspaceId: requested, conflicts: [] };
  }
  if (input.workspaceCandidates.length === 0) return { resolution: "FIRST_USE_ZERO_WORKSPACE", selectedWorkspaceId: null, workspaceId: null, conflicts: [] };
  // A truncated candidate scope never proves uniqueness.  Do not silently
  // bind the first (or only returned) workspace when more candidates may be
  // outside the bounded readback.
  if (input.workspaceCandidatesTruncated) return { resolution: "WORKSPACE_SELECTION_UNRESOLVED", selectedWorkspaceId: null, workspaceId: null, conflicts: ["WORKSPACE_SELECTION_REQUIRED", "SCOPE_INCOMPLETE"] };
  if (input.workspaceCandidates.length === 1) return { resolution: "AUTO_BOUND_SINGLE_WORKSPACE", selectedWorkspaceId: input.workspaceCandidates[0]!.workspaceId, workspaceId: input.workspaceCandidates[0]!.workspaceId, conflicts: [] };
  return { resolution: "AMBIGUOUS_WORKSPACES", selectedWorkspaceId: null, workspaceId: null, conflicts: ["WORKSPACE_AMBIGUOUS"] };
}

function freshDiscoveryRepository(input: {
  workspaceId: string | null;
  repositoryId: string | null;
  repositoryCandidates: readonly FreshSessionDiscoveryRepositoryCandidate[];
  repositoryCandidatesTruncated?: boolean;
}): {
  resolution: FreshSessionDiscoveryRepositoryResolution;
  selectedRepositoryId: string | null;
  conflicts: string[];
} {
  const requested = input.repositoryId;
  if (input.workspaceId === null) {
    return {
      resolution: "REPOSITORY_SELECTION_UNRESOLVED",
      selectedRepositoryId: null,
      conflicts: requested === null ? ["WORKSPACE_SELECTION_REQUIRED"] : ["WORKSPACE_SELECTION_REQUIRED", "REPOSITORY_SELECTION_REQUIRED"],
    };
  }
  if (requested !== null) {
    const match = input.repositoryCandidates.find(candidate => candidate.repositoryId === requested);
    if (!match) return { resolution: "REPOSITORY_SELECTION_UNRESOLVED", selectedRepositoryId: null, conflicts: ["REPOSITORY_SELECTION_REQUIRED"] };
    return { resolution: "EXPLICIT_REPOSITORY_SELECTED", selectedRepositoryId: requested, conflicts: [] };
  }
  if (input.repositoryCandidatesTruncated) return { resolution: "REPOSITORY_SELECTION_UNRESOLVED", selectedRepositoryId: null, conflicts: ["REPOSITORY_SELECTION_REQUIRED", "SCOPE_INCOMPLETE"] };
  if (input.repositoryCandidates.length === 0) return { resolution: "FIRST_USE_ZERO_REPOSITORY", selectedRepositoryId: null, conflicts: [] };
  if (input.repositoryCandidates.length === 1) return { resolution: "AUTO_BOUND_SINGLE_REPOSITORY", selectedRepositoryId: input.repositoryCandidates[0]!.repositoryId, conflicts: [] };
  return { resolution: "AMBIGUOUS_REPOSITORIES", selectedRepositoryId: null, conflicts: ["REPOSITORY_AMBIGUOUS"] };
}

/**
 * Resolve a newly authenticated session without requiring a ControlSession or
 * an Intent id. This is a read-only projection: no Intent, Goal, session,
 * capability, rebind, or execution authority is created here.
 */
export async function resolveFreshSessionWorkContextDiscovery(
  prisma: PrismaClient,
  input: FreshSessionWorkContextDiscoveryInput,
): Promise<FreshSessionWorkContextDiscoveryReadback> {
  if (!UUID_PATTERN.test(input.organizationId)) domain("FRESH_SESSION_SCOPE_INVALID", "authenticated organization scope is invalid", 503);
  if (input.workspaceId !== undefined && input.workspaceId !== null && !UUID_PATTERN.test(input.workspaceId)) domain("FRESH_SESSION_SCOPE_INVALID", "requested workspace scope is invalid", 400);
  if (input.repositoryId !== undefined && input.repositoryId !== null && !UUID_PATTERN.test(input.repositoryId)) domain("FRESH_SESSION_SCOPE_INVALID", "requested repository scope is invalid", 400);
  if (input.projectRef !== undefined && input.projectRef !== null && !INTENT_ID_PATTERN.test(input.projectRef)) domain("FRESH_SESSION_SCOPE_INVALID", "requested project reference is invalid", 400);
  if (!Array.isArray(input.workspaceCandidates) || input.workspaceCandidates.length > 32) domain("WORKSPACE_CANDIDATE_SCOPE_INVALID", "workspace candidate scope exceeds the bounded limit", 503);
  if (input.repositoryCandidates !== undefined && (!Array.isArray(input.repositoryCandidates) || input.repositoryCandidates.length > 32)) domain("REPOSITORY_CANDIDATE_SCOPE_INVALID", "repository candidate scope exceeds the bounded limit", 503);
  const workspaceIds = new Set<string>();
  for (const [index, candidate] of input.workspaceCandidates.entries()) {
    if (candidate.organizationId !== input.organizationId) domain("WORKSPACE_CANDIDATE_SCOPE_INVALID", `workspace candidate ${index + 1} is outside the authenticated organization`, 503);
    if (workspaceIds.has(candidate.workspaceId)) domain("WORKSPACE_CANDIDATE_DUPLICATE", `workspace candidate ${candidate.workspaceId} is duplicated`, 503);
    workspaceIds.add(candidate.workspaceId);
  }
  if (
    (input.identityResolution === "NONE" || input.identityResolution === "AMBIGUOUS" || input.identityResolution === "SAME_USER_DUAL_MATCH")
    && input.workspaceCandidates.length > 0
  ) {
    domain("IDENTITY_WORKSPACE_SCOPE_INVALID", "workspace candidates cannot be exposed without an unambiguous authenticated identity match", 503);
  }

  const workspace = freshDiscoveryWorkspace(input);
  const conflicts = [...workspace.conflicts];
  if (input.identityResolution === "AMBIGUOUS") conflicts.push("IDENTITY_AMBIGUOUS");
  if (input.identityResolution === "SAME_USER_DUAL_MATCH") conflicts.push("SAME_USER_DUAL_MATCH");
  if (input.workspaceCandidatesTruncated) conflicts.push("SCOPE_INCOMPLETE");

  const repositoryCandidates = input.repositoryCandidates ?? [];
  if (workspace.workspaceId === null && repositoryCandidates.length !== 0) {
    domain("REPOSITORY_CANDIDATE_SCOPE_INVALID", "repository candidates require a selected workspace", 503);
  }
  for (const [index, candidate] of repositoryCandidates.entries()) {
    if (candidate.organizationId !== input.organizationId) domain("REPOSITORY_CANDIDATE_SCOPE_INVALID", `repository candidate ${index + 1} is outside the authenticated organization`, 503);
    if (workspace.workspaceId !== null && candidate.workspaceId !== workspace.workspaceId) domain("REPOSITORY_CANDIDATE_SCOPE_INVALID", `repository candidate ${index + 1} is outside the selected workspace`, 503);
  }
  const repository = freshDiscoveryRepository({
    workspaceId: workspace.workspaceId,
    repositoryId: input.repositoryId ?? null,
    repositoryCandidates,
    repositoryCandidatesTruncated: input.repositoryCandidatesTruncated,
  });
  conflicts.push(...repository.conflicts);
  if (input.repositoryCandidatesTruncated) conflicts.push("SCOPE_INCOMPLETE");
  const effectiveRepositoryId = repository.selectedRepositoryId;

  let candidates: Array<{ intentId: string; revision: number; state: EngineeringIntent["state"]; goalLinked: boolean; goalId: string | null; updatedAt: string }> = [];
  let intentResolution: FreshSessionDiscoveryIntentResolution = "FIRST_USE_ZERO_INTENT";
  // An ambiguous repository scope is just as unsafe as an explicitly
  // unresolved selection: querying Intent candidates without a proven Repo
  // would mix work contexts and could auto-bind the wrong execution surface.
  const repositoryScopeUnresolved = repository.resolution === "REPOSITORY_SELECTION_UNRESOLVED" || repository.resolution === "AMBIGUOUS_REPOSITORIES";
  let intentScopeCompleteness: FreshSessionDiscoveryCompleteness = workspace.workspaceId && input.identityResolution !== "AMBIGUOUS" && input.identityResolution !== "SAME_USER_DUAL_MATCH" && !repositoryScopeUnresolved ? "COMPLETE" : "NOT_PROVEN";
  if (workspace.workspaceId && input.identityResolution !== "AMBIGUOUS" && input.identityResolution !== "SAME_USER_DUAL_MATCH" && !repositoryScopeUnresolved) {
    const client = db(prisma);
    if (!client.engineeringIntent?.findMany) domain("INTENT_RESOLUTION_UNAVAILABLE", "Engineering Intent candidate readback is not configured", 503);
    let rows: any[];
    try {
      const repositoryScope = effectiveRepositoryId
        ? { OR: [{ goalId: null }, { goal: { bindings: { some: { organizationId: input.organizationId, workspaceId: workspace.workspaceId, repositoryId: effectiveRepositoryId } } } }] }
        : {};
      rows = await client.engineeringIntent.findMany({
        where: { organizationId: input.organizationId, workspaceId: workspace.workspaceId, ...(input.projectRef ? { id: input.projectRef } : {}), ...repositoryScope },
        orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
        take: 33,
        select: { id: true, currentRevision: true, currentState: true, goalId: true, updatedAt: true },
      });
    } catch {
      domain("INTENT_RESOLUTION_UNAVAILABLE", "Engineering Intent candidate readback is unavailable", 503);
    }
    if (!Array.isArray(rows)) domain("INTENT_RESOLUTION_UNAVAILABLE", "Engineering Intent candidate readback is unavailable", 503);
    if (input.projectRef && rows.length === 0) {
      intentResolution = "SESSION_PROJECT_REF_UNRESOLVED";
      conflicts.push("PROJECT_REF_UNRESOLVED");
    } else {
      if (rows.length > 32) { intentScopeCompleteness = "PARTIAL"; conflicts.push("SCOPE_INCOMPLETE"); }
      candidates = rows.slice(0, 32).map((row, index) => {
        const updatedAt = row?.updatedAt instanceof Date ? row.updatedAt.toISOString() : typeof row?.updatedAt === "string" ? row.updatedAt : "";
        if (!row || typeof row.id !== "string" || !INTENT_ID_PATTERN.test(row.id) || !Number.isInteger(row.currentRevision) || row.currentRevision < 1 || typeof row.currentState !== "string" || !(ENGINEERING_INTENT_STATES as readonly string[]).includes(row.currentState) || !updatedAt || !Number.isFinite(Date.parse(updatedAt))) domain("INTENT_CANDIDATE_INVALID", `Engineering Intent candidate ${index + 1} is invalid`, 503);
        const goalId = row.goalId === null || row.goalId === undefined ? null : String(row.goalId);
        if (goalId !== null && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(goalId)) domain("INTENT_CANDIDATE_INVALID", `Engineering Intent candidate ${index + 1} Goal linkage is invalid`, 503);
        return { intentId: row.id, revision: row.currentRevision, state: row.currentState as EngineeringIntent["state"], goalLinked: goalId !== null, goalId, updatedAt };
      });
      intentResolution = rows.length === 0 ? "FIRST_USE_ZERO_INTENT" : rows.length === 1 ? "AUTO_BOUND_SINGLE_INTENT" : "AMBIGUOUS_INTENTS";
      if (intentResolution === "AMBIGUOUS_INTENTS") conflicts.push("INTENT_AMBIGUOUS");
    }
  } else if (workspace.workspaceId && repositoryScopeUnresolved) {
    intentResolution = "REPOSITORY_SELECTION_UNRESOLVED";
  } else if (workspace.workspaceId === null) {
    intentResolution = input.projectRef ? "SESSION_PROJECT_REF_UNRESOLVED" : "FIRST_USE_ZERO_INTENT";
    if (input.projectRef) conflicts.push("PROJECT_REF_UNRESOLVED");
  }

  return createFreshSessionWorkContextDiscoveryReadback({
    kind: "planloop.fresh-session-work-context-discovery",
    version: 1,
    authority: "CLOUD_AUTHORITATIVE",
    source: "CLOUD_CONTROL_PLANE",
    observedAt: new Date().toISOString(),
    identityResolution: input.identityResolution,
    workspaceResolution: workspace.resolution,
    workspaceCandidates: input.workspaceCandidates,
    selectedWorkspaceId: workspace.selectedWorkspaceId,
    workspaceScopeCompleteness: input.identityResolution === "NONE" || input.identityResolution === "AMBIGUOUS" || input.identityResolution === "SAME_USER_DUAL_MATCH" ? "NOT_PROVEN" : input.workspaceCandidatesTruncated ? "PARTIAL" : "COMPLETE",
    repositoryResolution: repository.resolution,
    repositoryCandidates,
    selectedRepositoryId: repository.selectedRepositoryId,
    repositoryScopeCompleteness: workspace.workspaceId === null || input.identityResolution === "NONE" || input.identityResolution === "AMBIGUOUS" || input.identityResolution === "SAME_USER_DUAL_MATCH" ? "NOT_PROVEN" : input.repositoryCandidatesTruncated ? "PARTIAL" : "COMPLETE",
    repositoryId: effectiveRepositoryId,
    intentResolution,
    candidates,
    selectedIntentId: intentResolution === "AUTO_BOUND_SINGLE_INTENT" ? candidates[0]!.intentId : null,
    intentScopeCompleteness,
    conflicts: [...new Set(conflicts)] as any,
    executionAuthorized: false,
  });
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
