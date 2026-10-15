import { createHash, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import {
  ENGINEERING_INTENT_KIND,
  buildProvenDonorEngineeringIntentV2AdmissionRevisionV1,
  canonicalGoalVersionBytes,
  engineeringIntentDigest,
  engineeringIntentToGoalContractPayloadV2,
  GOAL_CONTRACT_SCHEMA_VERSION_V2,
  parseGoalContractPayloadByVersion,
  parseEngineeringIntentByVersion,
  parsePmOperatingContract,
  PM_OPERATING_CONTRACT,
  pmOperatingContractDigest,
  validateEngineeringIntentRevision,
  evaluateEngineeringProposalTransition,
  type EngineeringProposalMateriality,
  type EngineeringProposalPromotionBasis,
  type EngineeringProposalRequestedDisposition,
  type EngineeringIntent,
  type EngineeringIntentPayload,
  type ProvenDonorEngineeringIntentAdmissionRequestV1,
  type GoalContractPayloadV2,
} from "@planloop/shared-contracts";
import {
  pmBootstrapBatonForState,
  pmBootstrapNextActionForState,
  type EngineeringIntentBootstrapContext,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import { createEngineeringExecutionJobForLinkedIntent } from "./engineeringExecutionJobService.js";
import { createGoalVersionInTransaction } from "./goalBindingService.js";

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
  provenDonorAdmission?: ProvenDonorEngineeringIntentAdmissionRequestV1;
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
  actorMembershipId: string;
  expectedCurrentRevision: number;
  goalId: string;
}

export interface EngineeringIntentGoalLinkForExecutionInput extends EngineeringIntentGoalLinkInput {
  requestedPaths: readonly string[];
}

export interface EngineeringIntentGoalVersionCreateInput {
  intentId: string;
  organizationId: string;
  workspaceId: string;
  expectedCurrentRevision: number;
  goalId: string;
}

export interface EngineeringIntentGoalVersionCreateReadback {
  authority: "CLOUD_AUTHORITATIVE";
  intentId: string;
  intentRevision: number;
  organizationId: string;
  workspaceId: string;
  goalId: string;
  goalVersionId: string;
  version: number;
  status: "DRAFT" | "ACTIVE" | "SUPERSEDED" | "ARCHIVED";
  contractSchemaVersion: number;
  contractDigest: string;
  created: boolean;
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
    payload: EngineeringIntentPayload;
    createdAt: string;
    updatedAt: string;
  };
  goal: {
    linkedGoalId: string | null;
    relationship: "NONE" | "LINKED_FROM_INTENT_REVISION";
    authority: "CLOUD_AUTHORITATIVE" | "NOT_PROVEN";
  };
  proposalDecision: EngineeringProposalDecisionReadback | null;
  /** Present only when an executable Goal link materialized or reused a Desktop job. */
  executionJob?: EngineeringIntentExecutionJobReadback;
}

export interface EngineeringIntentExecutionJobReadback {
  jobId: string;
  organizationId: string;
  workspaceId: string;
  intentId: string;
  intentRevisionId: string;
  goalId: string;
  goalVersionId: string;
  repositoryBindingId: string;
  repositoryId: string;
  targetDeviceId: string;
  status: string;
}

const DIGEST_PATTERN = /^[a-f0-9]{64}$/u;
const INTENT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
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

function parsedPayload(input: unknown, expectedDigest: unknown): { payload: EngineeringIntentPayload; digest: string } {
  let payload: EngineeringIntentPayload;
  try { payload = parseEngineeringIntentByVersion(input); } catch { domain("INTENT_PAYLOAD_INVALID", "Engineering Intent payload is invalid", 400); }
  const digest = engineeringIntentDigest(payload);
  if (digest !== assertDigest(expectedDigest, "payloadDigest")) domain("INTENT_DIGEST_MISMATCH", "payloadDigest does not match the canonical Engineering Intent payload", 409);
  return { payload, digest };
}

async function assertLinkedGoalVersion(
  tx: Tx,
  head: any,
  revision: any,
  goal: any,
  expectedContractV2: GoalContractPayloadV2,
  allowExistingLegacyV1: boolean,
): Promise<void> {
  const currentVersion = await tx.goalVersion?.findFirst?.({
    where: { goalId: goal.id, organizationId: head.organizationId, workspaceId: head.workspaceId, status: "ACTIVE" },
    orderBy: { version: "desc" },
  });
  if (!currentVersion) domain("INTENT_GOAL_LINK_CORRUPT", "linked Goal has no active GoalVersion", 503);
  let storedGoalContract: ReturnType<typeof parseGoalContractPayloadByVersion>;
  try { storedGoalContract = parseGoalContractPayloadByVersion(currentVersion.contractPayload, currentVersion.contractSchemaVersion); } catch { domain("INTENT_GOAL_LINK_CORRUPT", "linked GoalVersion contract is invalid", 503); }
  const storedGoalDigest = createHash("sha256").update(canonicalGoalVersionBytes(storedGoalContract, currentVersion.contractSchemaVersion)).digest("hex");
  if (storedGoalDigest !== currentVersion.contractDigest) domain("INTENT_GOAL_LINK_CORRUPT", "linked GoalVersion contract digest is invalid", 503);
  if (currentVersion.contractSchemaVersion === GOAL_CONTRACT_SCHEMA_VERSION_V2) {
    const expectedDigest = createHash("sha256").update(canonicalGoalVersionBytes(expectedContractV2, GOAL_CONTRACT_SCHEMA_VERSION_V2)).digest("hex");
    if (expectedDigest !== currentVersion.contractDigest) domain("INTENT_GOAL_CONTRACT_MISMATCH", "active GoalVersion V2 does not match the current ready Intent revision", 409);
  } else if (currentVersion.contractSchemaVersion !== 1 || !allowExistingLegacyV1) {
    domain("INTENT_GOAL_V2_REQUIRED", "a new Intent-to-Goal linkage requires an active GoalVersion V2", 409);
  }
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
    let expectedContractV2: GoalContractPayloadV2;
    try { expectedContractV2 = engineeringIntentToGoalContractPayloadV2(parsed); } catch { domain("INTENT_GOAL_PROVENANCE_INVALID", "linked Intent cannot be converted to its Goal contract", 503); }
    await assertLinkedGoalVersion(tx, head, revision, goal, expectedContractV2, true);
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
  if (payload.version === 2 && (payload.provenDonorAdmissions?.length ?? 0) > 0) {
    domain("INTENT_DONOR_ADMISSION_CONTEXT_REQUIRED", "donor admission decisions must be made against an existing Intent revision", 400);
  }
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
  const parsedDraft = parsedPayload(input.payload, input.payloadDigest);
  let payload = parsedDraft.payload;
  let digest = parsedDraft.digest;
  if (payload.intentId !== intentId) domain("INTENT_ID_MISMATCH", "revision payload intentId does not match the requested Intent", 409);
  if (input.provenDonorAdmission && payload.version !== 2) {
    domain("INTENT_DONOR_ADMISSION_V2_REQUIRED", "proven donor admission requires an EngineeringIntent V2 revision draft", 400);
  }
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
    if (input.provenDonorAdmission) {
      try {
        payload = buildProvenDonorEngineeringIntentV2AdmissionRevisionV1({
          previousIntent: previous,
          revisionDraft: parsedDraft.payload,
          provenDonorAdmission: input.provenDonorAdmission,
        });
        digest = engineeringIntentDigest(payload);
      } catch {
        domain("INTENT_DONOR_ADMISSION_INVALID", "proven donor admission must include a complete, current, explicit decision for each target semantic candidate", 400);
      }
    } else {
      const previousAdmissions = previous.version === 2 ? previous.provenDonorAdmissions ?? [] : [];
      const nextAdmissions = payload.version === 2 ? payload.provenDonorAdmissions ?? [] : [];
      if (JSON.stringify(previousAdmissions) !== JSON.stringify(nextAdmissions)) {
        domain("INTENT_DONOR_ADMISSION_CONTEXT_REQUIRED", "new donor admission decisions require the validated donor profile and explicit ACCEPT/REJECT request context", 400);
      }
    }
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

export async function createEngineeringIntentGoalVersion(
  prisma: PrismaClient,
  actorUserId: string,
  input: EngineeringIntentGoalVersionCreateInput,
): Promise<EngineeringIntentGoalVersionCreateReadback> {
  const intentId = assertIntentId(input.intentId);
  if (!Number.isInteger(input.expectedCurrentRevision) || input.expectedCurrentRevision < 1) domain("INTENT_REVISION_INVALID", "expectedCurrentRevision must be positive", 400);
  const client = db(prisma);
  return (client.$transaction as any)(async (tx: Tx) => {
    const head = await lockHead(tx, intentId);
    if (!head) domain("INTENT_NOT_FOUND", "Engineering Intent was not found", 404);
    assertScope(head, input.organizationId, input.workspaceId);
    if (head.currentRevision !== input.expectedCurrentRevision) domain("INTENT_REVISION_CONFLICT", "Engineering Intent head is stale; GoalVersion was not created", 409);
    if (head.goalId && head.goalId !== input.goalId) domain("INTENT_GOAL_LINK_CONFLICT", "Engineering Intent is already linked to a different Goal", 409);
    const revision = await tx.engineeringIntentRevision.findUnique({ where: { intentId_revisionNumber: { intentId: head.id, revisionNumber: head.currentRevision } } });
    if (!revision) domain("INTENT_READBACK_CONTRADICTION", "current Engineering Intent revision is missing", 503);
    const parsed = parsedPayload(revision.payload, revision.payloadDigest).payload;
    if (parsed.state !== "INTENT_READY") domain("INTENT_NOT_READY", "GoalVersion creation requires INTENT_READY", 409);
    if (parsed.version !== 2) domain("INTENT_GOAL_V2_REQUIRED", "donor-admitted GoalVersion creation requires EngineeringIntent V2", 409);
    const goal = await tx.goal.findUnique({ where: { id: input.goalId } });
    if (!goal) domain("GOAL_NOT_FOUND", "Goal was not found in workspace", 404);
    assertScope(goal, input.organizationId, input.workspaceId, "GOAL_SCOPE_MISMATCH");
    let contract: GoalContractPayloadV2;
    try { contract = engineeringIntentToGoalContractPayloadV2(parsed); }
    catch { domain("INTENT_GOAL_PROVENANCE_INVALID", "Intent cannot be compiled into its canonical Goal contract", 409); }
    const policy = contract.verificationPolicy;
    if (policy.source !== ENGINEERING_INTENT_KIND || policy.intentId !== head.id || policy.intentRevisionId !== revision.id) {
      domain("INTENT_GOAL_PROVENANCE_INVALID", "compiled GoalVersion provenance does not reference the current Intent revision", 409);
    }
    const result = await createGoalVersionInTransaction(tx, {
      goalId: input.goalId,
      workspaceId: input.workspaceId,
      actorUserId,
      version: "NEXT",
      contractPayload: contract,
      contractSchemaVersion: GOAL_CONTRACT_SCHEMA_VERSION_V2,
      status: "DRAFT",
      reuseMatchingContract: true,
    });
    const goalVersion = result.goalVersion as any;
    return {
      authority: "CLOUD_AUTHORITATIVE",
      intentId: head.id,
      intentRevision: head.currentRevision,
      organizationId: head.organizationId,
      workspaceId: head.workspaceId,
      goalId: goal.id,
      goalVersionId: goalVersion.id,
      version: goalVersion.version,
      status: goalVersion.status,
      contractSchemaVersion: goalVersion.contractSchemaVersion,
      contractDigest: goalVersion.contractDigest,
      created: result.created,
    };
  });
}

async function linkEngineeringIntentGoalInternal(
  prisma: PrismaClient,
  actorUserId: string,
  input: EngineeringIntentGoalLinkInput | EngineeringIntentGoalLinkForExecutionInput,
  createExecutionJob: boolean,
): Promise<EngineeringIntentReadback> {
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
    let contract: GoalContractPayloadV2;
    try { contract = engineeringIntentToGoalContractPayloadV2(parsed); } catch { domain("INTENT_GOAL_PROVENANCE_INVALID", "Intent cannot be linked because its Goal contract is invalid", 409); }
    await assertLinkedGoalVersion(tx, head, revision, linkedGoal, contract, head.goalId === linkedGoal.id);
    const policy = contract.verificationPolicy;
    if (policy.source !== ENGINEERING_INTENT_KIND || policy.intentId !== head.id || policy.intentRevisionId !== revision.id) domain("INTENT_GOAL_PROVENANCE_INVALID", "GoalVersion provenance does not reference this Intent revision", 409);
    let executionRequestedPaths: readonly string[] = [];
    if (createExecutionJob) {
      const requestedPaths = "requestedPaths" in input ? input.requestedPaths : [];
      if (!Array.isArray(requestedPaths) || requestedPaths.length === 0) {
        domain("EXECUTION_JOB_REQUESTED_PATHS_REQUIRED", "an execution Job requires a non-empty requested path set", 400);
      }
      const authoritativeRequestedPaths = parsed.requestedPaths ?? [];
      const sortedRequestedPaths = [...requestedPaths].sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
      if (sortedRequestedPaths.length !== authoritativeRequestedPaths.length
        || sortedRequestedPaths.some((path, index) => path !== authoritativeRequestedPaths[index])) {
        domain("EXECUTION_JOB_REQUESTED_PATHS_MISMATCH", "execution Job requested paths must match the authoritative Intent revision", 409);
      }
      executionRequestedPaths = requestedPaths;
    }
    // Re-linking the same Goal is a validated no-op.  This keeps the linkage
    // operation idempotent instead of advancing head timestamps or emitting
    // duplicate audit evidence for an already-authoritative relationship.
    if (head.goalId !== linkedGoal.id) {
      await tx.engineeringIntent.update({ where: { id: head.id }, data: { goalId: linkedGoal.id, updatedAt: new Date() } });
      await appendAudit(tx, actorUserId, head.organizationId, head.id, "ENGINEERING_INTENT_GOAL_LINKED", { revision: head.currentRevision, revisionId: revision.id, goalId: linkedGoal.id });
    }
    let executionJob: EngineeringIntentExecutionJobReadback | undefined;
    if (createExecutionJob) {
      const job = await createEngineeringExecutionJobForLinkedIntent(tx, {
        organizationId: head.organizationId,
        workspaceId: head.workspaceId,
        actorMembershipId: input.actorMembershipId,
        intentId: head.id,
        intentRevisionId: revision.id,
        goalId: linkedGoal.id,
        requestedPaths: executionRequestedPaths,
      });
      if (!job) domain("EXECUTION_JOB_TARGET_UNAVAILABLE", "the linked Goal did not materialize an execution job", 503);
      const jobReadback = {
        jobId: job.id,
        organizationId: job.organizationId,
        workspaceId: job.workspaceId,
        intentId: job.intentId,
        intentRevisionId: job.intentRevisionId,
        goalId: job.goalId,
        goalVersionId: job.goalVersionId,
        repositoryBindingId: job.repositoryBindingId,
        repositoryId: job.repositoryId,
        targetDeviceId: job.targetDeviceId,
        status: job.status,
      };
      if (Object.values(jobReadback).some(value => typeof value !== "string" || value.trim().length === 0)
        || jobReadback.organizationId !== head.organizationId
        || jobReadback.workspaceId !== head.workspaceId
        || jobReadback.intentId !== head.id
        || jobReadback.intentRevisionId !== revision.id
        || jobReadback.goalId !== linkedGoal.id) {
        domain("EXECUTION_JOB_IDENTITY_CONFLICT", "the materialized execution job does not match the authoritative Intent and Goal", 409);
      }
      executionJob = jobReadback as EngineeringIntentExecutionJobReadback;
    }
    const readback = await readbackInTransaction(tx, head.id, input);
    return executionJob ? { ...readback, executionJob } : readback;
  });
}

export async function linkEngineeringIntentGoal(prisma: PrismaClient, actorUserId: string, input: EngineeringIntentGoalLinkForExecutionInput): Promise<EngineeringIntentReadback> {
  return linkEngineeringIntentGoalInternal(prisma, actorUserId, input, true);
}

/** PM semantic admission links a fully verified active GoalVersion without requiring a Desktop execution target. */
export async function admitEngineeringIntentGoal(prisma: PrismaClient, actorUserId: string, input: EngineeringIntentGoalLinkInput): Promise<EngineeringIntentReadback> {
  return linkEngineeringIntentGoalInternal(prisma, actorUserId, input, false);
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
