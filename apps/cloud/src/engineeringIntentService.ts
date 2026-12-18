import { createHash, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import {
  ENGINEERING_INTENT_KIND,
  ENGINEERING_INTENT_VERSION_V3,
  canonicalGoalVersionBytes,
  computePayloadDigest,
  createGoalContinuationOrphanSuccessorIntentV3,
  createGoalContinuationSuccessorIntentV3,
  engineeringIntentDigest,
  engineeringIntentToGoalContractPayloadV2,
  evaluateGoalContinuationSuccessorAuthorizationV1,
  evaluateGoalContinuationOrphanAuthorizationV2,
  goalContinuationOrphanAuthorizationDigestV2,
  goalContinuationSuccessorAuthorizationDigestV1,
  goalContinuationSuccessorPlanDigestV1,
  GOAL_CONTRACT_SCHEMA_VERSION_V2,
  parseGoalContractPayloadByVersion,
  predecessorAnchorFromVerificationPolicy,
  parseEngineeringIntentByVersion,
  parseGoalContinuationSuccessorLineageV1,
  parseOrphanGoalContinuationLineageV2,
  readGoalContinuationOrphanAuthorizationFromGoalContractV2,
  readGoalContinuationOrphanAuthorizationFromScopeV2,
  readGoalContinuationSuccessorAuthorizationFromGoalContractV1,
  readGoalContinuationSuccessorAuthorizationV1,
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
  type GoalContractPayloadV2,
} from "@planloop/shared-contracts";
import {
  pmBootstrapBatonForState,
  pmBootstrapNextActionForState,
  type EngineeringIntentBootstrapContext,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import { validateLinkedIntentScopeProposal } from "./linkedIntentScopeProposalValidation.js";
import { createEngineeringExecutionJobForLinkedIntent } from "./engineeringExecutionJobService.js";
import { verifyStoredAppliedOrphanDispositionV1 } from "./orphanExecutionDispositionService.js";
import { assertAuthoritativePredecessorAnchor } from "./goalGitCustodyService.js";
import { verifyOrphanGoalRepoBindingV1ToV2SuccessorEdgeV2 } from "./goalRepoBindingSuccessorEvidence.js";
import { canonicalizeApprovedRelativePaths, canonicalizeExecutionPlanPayload, executionPlanDigest, executionScopeDigest } from "./executionScopeApprovalService.js";
import { readWriterLeaseCustody, type WriterLeaseCustodyStore } from "./writerLeaseRecoveryService.js";
import type { GoalContinuationSuccessorCandidateReadbackV1 } from "./goalContinuationDagReevaluationV1.js";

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

/** An idempotent retry may reuse only the exact immutable child payload.
 * Stable lineage identity alone deliberately omits the changing READY plan,
 * so its dispatch digest and full payload digest must also match. */
export function assertExistingGoalContinuationSuccessorContentV1(
  existingPayload: EngineeringIntentPayload,
  expectedPayload: EngineeringIntentPayload,
): void {
  if (existingPayload.version !== ENGINEERING_INTENT_VERSION_V3
    || expectedPayload.version !== ENGINEERING_INTENT_VERSION_V3
    || !existingPayload.successorV1 || !expectedPayload.successorV1
    || existingPayload.intentId !== expectedPayload.intentId
    || existingPayload.successorV1.successorIdentityDigest !== expectedPayload.successorV1.successorIdentityDigest
    || existingPayload.successorV1.dispatchDigest !== expectedPayload.successorV1.dispatchDigest
    || engineeringIntentDigest(existingPayload) !== engineeringIntentDigest(expectedPayload)) {
    domain("SUCCESSOR_INTENT_IDENTITY_CONFLICT", "the deterministic successor Intent is already bound to different immutable dispatch content", 409);
  }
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

/**
 * Product-contract projection for the sole candidate V1→V2 orphan edge.
 * The immutable GoalVersion digest still covers both governance fields; this
 * helper only compares the Intent-derived product semantics after the caller
 * separately validates the predecessor anchor and V2 authorization.
 */
export function goalVersionV2IntentProjectionDigest(contractPayload: unknown): string | null {
  try {
    const parsed = parseGoalContractPayloadByVersion(contractPayload, GOAL_CONTRACT_SCHEMA_VERSION_V2);
    const policy = { ...parsed.verificationPolicy };
    if (!Object.hasOwn(policy, "predecessorAnchor") || !Object.hasOwn(policy, "orphanContinuationV2")) return null;
    delete policy.predecessorAnchor;
    delete policy.orphanContinuationV2;
    const projection = parseGoalContractPayloadByVersion({ ...parsed, verificationPolicy: policy }, GOAL_CONTRACT_SCHEMA_VERSION_V2);
    return createHash("sha256").update(canonicalGoalVersionBytes(projection, GOAL_CONTRACT_SCHEMA_VERSION_V2)).digest("hex");
  } catch { return null; }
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
  intentPayload: EngineeringIntentPayload,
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
    if (expectedDigest !== currentVersion.contractDigest) {
      // The contractDigest remains over the complete stored V2 contract. Only
      // Intent-vs-product comparison projects the two separately verified
      // governance fields away.
      const projectedDigest = goalVersionV2IntentProjectionDigest(storedGoalContract);
      if (currentVersion.version !== 2 || currentVersion.contractSchemaVersion !== GOAL_CONTRACT_SCHEMA_VERSION_V2
        || projectedDigest !== expectedDigest) {
        domain("INTENT_GOAL_CONTRACT_MISMATCH", "active GoalVersion V2 does not match the current ready Intent revision", 409);
      }
      let anchor: ReturnType<typeof predecessorAnchorFromVerificationPolicy>;
      try { anchor = predecessorAnchorFromVerificationPolicy(storedGoalContract.verificationPolicy); }
      catch { domain("INTENT_GOAL_PREDECESSOR_ANCHOR_INVALID", "the V2 GoalVersion predecessor anchor is invalid", 409); }
      const orphanAuthorization = readGoalContinuationOrphanAuthorizationFromGoalContractV2(storedGoalContract, currentVersion.contractSchemaVersion);
      if (!anchor || orphanAuthorization.mode !== "SAME_GOAL_ORPHAN_DISPOSITION") {
        domain("INTENT_GOAL_CONTRACT_MISMATCH", "only a V2 GoalVersion with an explicit same-Goal orphan continuation anchor may extend the Intent projection", 409);
      }
      const sourceVersion = await tx.goalVersion.findUnique({ where: { id: anchor.predecessorGoalVersionId } });
      if (!sourceVersion || sourceVersion.goalId !== goal.id || sourceVersion.version !== 1
        || !["SUPERSEDED", "ARCHIVED"].includes(sourceVersion.status)
        || !Number.isInteger(sourceVersion.contractSchemaVersion) || sourceVersion.contractSchemaVersion < 1
        || !anchor.predecessorGoalRepoBindingId) {
        domain("INTENT_GOAL_PREDECESSOR_ANCHOR_INVALID", "the V2 GoalVersion does not anchor the exact numeric V1 predecessor", 409);
      }
      await assertAuthoritativePredecessorAnchor(tx, goal.id, anchor);
    }
  } else if (currentVersion.contractSchemaVersion !== 1 || !allowExistingLegacyV1) {
    domain("INTENT_GOAL_V2_REQUIRED", "a new Intent-to-Goal linkage requires an active GoalVersion V2", 409);
  }
  const policy = storedGoalContract.verificationPolicy;
  if (policy.source !== ENGINEERING_INTENT_KIND) domain("INTENT_GOAL_PROVENANCE_INVALID", "linked GoalVersion provenance does not reference an Engineering Intent", 503);
  if (intentPayload.version === ENGINEERING_INTENT_VERSION_V3 && intentPayload.successorV1) {
    const lineage = intentPayload.successorV1;
    if (lineage.goalId !== goal.id || lineage.goalVersionId !== currentVersion.id || currentVersion.version !== 2
      || lineage.goalVersionDigest.toLowerCase() !== currentVersion.contractDigest.toLowerCase()
      || lineage.rootIntentId !== policy.intentId || lineage.rootIntentRevisionId !== policy.intentRevisionId
      || goalContinuationSuccessorAuthorizationDigestV1(intentPayload.successorExecutionV1) !== lineage.authorizationDigest) {
      domain("SUCCESSOR_INTENT_LINEAGE_MISMATCH", "successor Intent lineage does not match the exact active GoalVersion", 409);
    }
    if (!tx.engineeringIntent?.findUnique || !tx.engineeringIntentRevision?.findUnique) domain("SUCCESSOR_INTENT_ROOT_UNAVAILABLE", "the root Intent lineage cannot be verified", 503);
    const [rootHead, rootRevision] = await Promise.all([
      tx.engineeringIntent.findUnique({ where: { id: lineage.rootIntentId } }),
      tx.engineeringIntentRevision.findUnique({ where: { id: lineage.rootIntentRevisionId } }),
    ]);
    if (!rootHead || !rootRevision || rootHead.id !== lineage.rootIntentId || rootHead.goalId !== goal.id
      || rootHead.organizationId !== head.organizationId || rootHead.workspaceId !== head.workspaceId
      || rootRevision.id !== lineage.rootIntentRevisionId || rootRevision.intentId !== rootHead.id
      || rootRevision.organizationId !== head.organizationId || rootRevision.workspaceId !== head.workspaceId
      || rootRevision.payloadDigest !== lineage.rootIntentPayloadDigest) {
      domain("SUCCESSOR_INTENT_ROOT_MISMATCH", "successor Intent does not reference the exact linked root Intent revision", 409);
    }
    let rootPayload: EngineeringIntentPayload;
    try { rootPayload = parseEngineeringIntentByVersion(rootRevision.payload); } catch { domain("SUCCESSOR_INTENT_ROOT_INVALID", "the root Intent payload is invalid", 409); }
    if (rootHead.currentRevision !== rootRevision.revisionNumber || rootPayload.intentId !== rootHead.id
      || rootPayload.version !== ENGINEERING_INTENT_VERSION_V3 || rootPayload.successorV1 || rootPayload.orphanSuccessorV2
      || rootPayload.revisionIdentity.revisionId !== rootRevision.id
      || engineeringIntentDigest(rootPayload) !== lineage.rootIntentPayloadDigest
      || goalContinuationSuccessorAuthorizationDigestV1(rootPayload.successorExecutionV1) !== lineage.authorizationDigest) {
      domain("SUCCESSOR_INTENT_ROOT_MISMATCH", "root Intent no longer authorizes the exact successor lineage", 409);
    }
    const rootContract = engineeringIntentToGoalContractPayloadV2(rootPayload);
    const rootContractDigest = createHash("sha256").update(canonicalGoalVersionBytes(rootContract, GOAL_CONTRACT_SCHEMA_VERSION_V2)).digest("hex");
    if (rootContractDigest !== currentVersion.contractDigest.toLowerCase()) {
      domain("SUCCESSOR_INTENT_GOAL_CONTRACT_MISMATCH", "successor Intent semantics differ from the exact GoalVersion", 409);
    }
  } else if (intentPayload.version === ENGINEERING_INTENT_VERSION_V3 && intentPayload.orphanSuccessorV2) {
    const lineage = parseOrphanGoalContinuationLineageV2(intentPayload.orphanSuccessorV2);
    const orphanAuthorization = readGoalContinuationOrphanAuthorizationFromGoalContractV2(storedGoalContract, currentVersion.contractSchemaVersion);
    const [successorBinding, predecessorBinding, sourceGoalVersion, successorScope] = await Promise.all([
      tx.goalRepoBinding.findUnique({ where: { id: lineage.successorBindingId }, include: { goalVersionRecord: true } }),
      tx.goalRepoBinding.findUnique({ where: { id: lineage.predecessorBindingId } }),
      tx.goalVersion.findUnique({ where: { id: lineage.sourceGoalVersionId } }),
      tx.executionScopeApprovalVersion.findUnique({ where: { id: lineage.executionScopeApprovalId } }),
    ]);
    const successorSession = successorBinding ? await tx.controlSession.findUnique({ where: { id: successorBinding.sessionId } }) : null;
    const successorDevice = successorSession ? await tx.device.findUnique({ where: { id: successorSession.deviceId } }) : null;
    const successorMembership = successorSession?.membershipId
      ? await tx.membership.findUnique({ where: { id: successorSession.membershipId } })
      : null;
    if (lineage.successorIntentId !== head.id || lineage.goalId !== goal.id || lineage.goalVersionId !== currentVersion.id
      || currentVersion.version !== 2 || lineage.goalVersion !== 2 || lineage.goalVersion !== currentVersion.version
      || lineage.goalVersionDigest.toLowerCase() !== currentVersion.contractDigest.toLowerCase()
      || !sourceGoalVersion || sourceGoalVersion.id !== lineage.sourceGoalVersionId || sourceGoalVersion.goalId !== goal.id
      || sourceGoalVersion.organizationId !== head.organizationId || sourceGoalVersion.workspaceId !== head.workspaceId
      || sourceGoalVersion.version !== 1 || sourceGoalVersion.version !== lineage.sourceGoalVersion
      || !["SUPERSEDED", "ARCHIVED"].includes(sourceGoalVersion.status)
      || !Number.isInteger(sourceGoalVersion.contractSchemaVersion) || sourceGoalVersion.contractSchemaVersion < 1
      || sourceGoalVersion.contractSchemaVersion !== lineage.sourceContractSchemaVersion
      || sourceGoalVersion.contractDigest?.toLowerCase() !== lineage.sourceGoalVersionDigest.toLowerCase()
      || lineage.rootIntentId !== policy.intentId || lineage.rootIntentRevisionId !== policy.intentRevisionId
      || goalContinuationOrphanAuthorizationDigestV2(orphanAuthorization) !== lineage.authorizationDigest
      || orphanAuthorization.mode !== "SAME_GOAL_ORPHAN_DISPOSITION"
      || !successorBinding || successorBinding.id !== lineage.successorBindingId
      || successorBinding.organizationId !== head.organizationId || successorBinding.workspaceId !== head.workspaceId
      || successorBinding.goalId !== goal.id || successorBinding.goalVersionId !== currentVersion.id
      || successorBinding.goalVersion !== currentVersion.version || successorBinding.goalVersionRecord?.id !== currentVersion.id
      || successorBinding.goalVersionRecord?.contractDigest?.toLowerCase() !== currentVersion.contractDigest?.toLowerCase()
      || successorBinding.repositoryId !== lineage.repositoryId || successorBinding.authorityRevision !== lineage.authorityRevision
      || !successorSession || successorSession.status !== "ACTIVE" || successorSession.projectRef !== lineage.rootIntentId
      || successorSession.currentGoalRepoBindingId !== successorBinding.id || successorSession.authorityRevision !== lineage.authorityRevision
      || successorSession.repositoryId !== lineage.repositoryId || !successorDevice || successorDevice.status !== "ACTIVE"
      || successorDevice.organizationId !== head.organizationId || successorDevice.workspaceId !== head.workspaceId
      || successorDevice.membershipId !== successorSession.membershipId || !successorMembership || successorMembership.status !== "ACTIVE"
      || successorMembership.workspaceId !== head.workspaceId
      || !predecessorBinding || predecessorBinding.goalVersionId !== sourceGoalVersion.id
      || predecessorBinding.goalVersion !== sourceGoalVersion.version
      || !successorScope || successorScope.id !== lineage.executionScopeApprovalId || successorScope.status !== "ACTIVE"
      || successorScope.organizationId !== head.organizationId || successorScope.workspaceId !== head.workspaceId
      || successorScope.goalId !== goal.id || successorScope.goalVersionId !== currentVersion.id
      || successorScope.repositoryBindingId !== successorBinding.id || successorScope.scopeDigest !== lineage.scopeDigest
      || goalContinuationOrphanAuthorizationDigestV2(readGoalContinuationOrphanAuthorizationFromScopeV2(successorScope.planPayload)) !== lineage.authorizationDigest) {
      domain("ORPHAN_SUCCESSOR_INTENT_LINEAGE_MISMATCH", "orphan successor lineage does not match its exact current GoalVersion, Binding, Session and Scope", 409);
    }
    if (!await verifyOrphanGoalRepoBindingV1ToV2SuccessorEdgeV2({ tx, organizationId: head.organizationId, workspaceId: head.workspaceId,
      session: successorSession, predecessor: predecessorBinding, successor: successorBinding, lineage })) {
      domain("ORPHAN_SUCCESSOR_BINDING_EDGE_NOT_PROVEN", "orphan successor Binding is not the exact anchored V1-to-V2 location-change successor", 409);
    }
    if (!tx.engineeringIntent?.findUnique || !tx.engineeringIntentRevision?.findUnique) domain("ORPHAN_SUCCESSOR_ROOT_UNAVAILABLE", "the orphan successor root Intent lineage cannot be verified", 503);
    const [rootHead, rootRevision] = await Promise.all([
      tx.engineeringIntent.findUnique({ where: { id: lineage.rootIntentId } }),
      tx.engineeringIntentRevision.findUnique({ where: { id: lineage.rootIntentRevisionId } }),
    ]);
    if (!rootHead || !rootRevision || rootHead.id !== lineage.rootIntentId || rootHead.goalId !== goal.id
      || rootHead.organizationId !== head.organizationId || rootHead.workspaceId !== head.workspaceId
      || rootRevision.id !== lineage.rootIntentRevisionId || rootRevision.intentId !== rootHead.id
      || rootRevision.organizationId !== head.organizationId || rootRevision.workspaceId !== head.workspaceId
      || rootRevision.payloadDigest !== lineage.rootIntentPayloadDigest || rootHead.currentRevision !== rootRevision.revisionNumber) {
      domain("ORPHAN_SUCCESSOR_ROOT_MISMATCH", "orphan successor Intent does not reference the exact current root Intent revision", 409);
    }
    let rootPayload: EngineeringIntentPayload;
    try { rootPayload = parseEngineeringIntentByVersion(rootRevision.payload); } catch { domain("ORPHAN_SUCCESSOR_ROOT_INVALID", "the orphan successor root Intent payload is invalid", 409); }
    if (rootPayload.version !== ENGINEERING_INTENT_VERSION_V3 || rootPayload.successorV1 || rootPayload.orphanSuccessorV2
      || rootPayload.intentId !== rootHead.id || engineeringIntentDigest(rootPayload) !== lineage.rootIntentPayloadDigest) {
      domain("ORPHAN_SUCCESSOR_ROOT_MISMATCH", "orphan successor lineage is not rooted at an unbranched same-Goal Intent", 409);
    }
  } else if (policy.intentId !== head.id || policy.intentRevisionId !== revision.id) {
    domain("INTENT_GOAL_PROVENANCE_INVALID", "linked GoalVersion provenance does not reference the current Intent revision", 503);
  }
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
    await assertLinkedGoalVersion(tx, head, revision, goal, expectedContractV2, parsed, true);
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
  if (payload.version === ENGINEERING_INTENT_VERSION_V3 && (payload.successorV1 || payload.orphanSuccessorV2)) {
    domain("SUCCESSOR_INTENT_CLOUD_AUTHORED_ONLY", "successor lineage can only be created by the authorized Cloud continuation producer", 403);
  }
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
  if (payload.version === ENGINEERING_INTENT_VERSION_V3 && (payload.successorV1 || payload.orphanSuccessorV2)) {
    domain("SUCCESSOR_INTENT_CLOUD_AUTHORED_ONLY", "successor lineage is immutable and can only be created by the authorized Cloud continuation producer", 403);
  }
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

/** Local review of a persisted proposal. All authority-bearing inputs are
 * loaded in the same transaction. This does not append a revision or grant
 * execution, and is deliberately absent from admission and scope approval. */
export async function readLinkedIntentScopeProposalEvidence(prisma: PrismaClient, input: {
  organizationId: string;
  workspaceId: string;
  intentId: string;
  goalId: string;
  goalVersionId: string;
  jobId: string;
  expectedRunId: string | null;
  expectedWriterLeaseId: string | null;
  decisionId: string;
  proposedPayload: unknown;
}) {
  const client = db(prisma);
  return (client.$transaction as any)(async (tx: Tx) => {
    const head = await lockHead(tx, assertIntentId(input.intentId));
    if (!head) domain("INTENT_NOT_FOUND", "Engineering Intent was not found", 404);
    assertScope(head, input.organizationId, input.workspaceId);
    if (head.currentRevision !== 2 || head.currentState !== "INTENT_READY" || head.goalId !== input.goalId
      || !head.frozenScopeDigest) domain("LINKED_SCOPE_ROOT_MISMATCH", "the pinned root Intent is unavailable", 409);
    const root = await readbackInTransaction(tx, head.id, input);
    const [goalVersion, currentGoalVersion, job, decision] = await Promise.all([
      tx.goalVersion.findUnique({ where: { id: input.goalVersionId } }),
      tx.goalVersion.findFirst({
        where: { goalId: input.goalId, organizationId: input.organizationId, workspaceId: input.workspaceId, status: "ACTIVE" },
        orderBy: { version: "desc" },
      }),
      tx.engineeringExecutionJob.findUnique({ where: { id: input.jobId } }),
      tx.engineeringProposalDecision.findUnique({ where: { id: input.decisionId } }),
    ]);
    if (!goalVersion || !job || !decision) {
      domain("LINKED_SCOPE_READBACK_MISMATCH", "proposal evidence is unavailable", 409);
    }
    const decisionEvidenceReferences = Array.isArray(decision.evidenceReferences)
      && decision.evidenceReferences.every((reference: unknown) => typeof reference === "string")
      ? decision.evidenceReferences as string[]
      : null;
    if ([goalVersion, job, decision].some(row => row.organizationId !== input.organizationId || row.workspaceId !== input.workspaceId)) {
      domain("LINKED_SCOPE_READBACK_MISMATCH", "proposal evidence is outside the requested workspace", 409);
    }
    if (goalVersion.status !== "ACTIVE" || goalVersion.goalId !== input.goalId || currentGoalVersion?.id !== goalVersion.id
      || job.goalId !== input.goalId || job.goalVersionId !== goalVersion.id
      || job.intentId !== head.id || job.intentRevisionId !== root.intent.revisionId
      || decision.intentId !== head.id || decision.baseRevision !== head.currentRevision
      || decision.intentRevision !== head.currentRevision + 1 || decision.frozenScopeDigest !== head.frozenScopeDigest
      || !decisionEvidenceReferences?.length) {
      domain("LINKED_SCOPE_READBACK_MISMATCH", "proposal evidence does not match the pinned Goal and Job", 409);
    }
    const decisionAudits = await tx.auditEvent.findMany({
      where: { organizationId: head.organizationId, resourceType: "EngineeringIntent", resourceId: head.id, action: "ENGINEERING_PROPOSAL_DECISION_RECORDED" },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
    const matchingAudits = decisionAudits.filter((event: any) => {
      const metadata = event.metadata as Record<string, unknown> | null;
      return metadata?.intentRevision === decision.intentRevision
        && metadata.proposalDigest === decision.proposalDigest
        && metadata.frozenScopeDigest === decision.frozenScopeDigest
        && metadata.disposition === decision.disposition
        && metadata.promotionBasis === decision.promotionBasis
        && metadata.policyVersion === decision.policyVersion
        && JSON.stringify(metadata.evidenceReferences) === JSON.stringify(decision.evidenceReferences);
    });
    const matchingAudit = matchingAudits.length === 1 ? matchingAudits[0] : null;
    if (!matchingAudit?.actorUserId) domain("LINKED_SCOPE_DECISION_AUDIT_MISSING", "proposal decision has no unique matching Owner/Admin audit event", 409);
    const [decisionActor, actorMembership, evidenceEvents] = await Promise.all([
      tx.user.findUnique({ where: { id: matchingAudit.actorUserId } }),
      tx.membership.findFirst({ where: { userId: matchingAudit.actorUserId, workspaceId: input.workspaceId } }),
      tx.auditEvent.findMany({
        where: { id: { in: decisionEvidenceReferences }, organizationId: head.organizationId, resourceType: "EngineeringIntent", resourceId: head.id },
        take: decisionEvidenceReferences.length,
      }),
    ]);
    const promotionActions = decision.promotionBasis ? PROMOTION_EVENT_ACTIONS[decision.promotionBasis as EngineeringProposalPromotionBasis] : undefined;
    if (!decisionActor?.active || actorMembership?.status !== "ACTIVE"
      || !["workspace_owner", "workspace_admin"].includes(actorMembership?.role ?? "")
      || !promotionActions || evidenceEvents.length !== decisionEvidenceReferences.length
      || evidenceEvents.some((event: any) => !promotionActions.includes(event.action))) {
      domain("LINKED_SCOPE_DECISION_AUTHORITY_INVALID", "proposal decision lacks active Owner/Admin authority or qualifying evidence", 409);
    }
    const evidence = validateLinkedIntentScopeProposal({
      rootPayload: root.intent.payload, rootPayloadDigest: root.intent.payloadDigest,
      proposedPayload: input.proposedPayload, goalVersion: goalVersion,
      expectedGoalId: input.goalId,
      decision: { ...decision, evidenceReferences: decisionEvidenceReferences },
      frozenScopeDigest: head.frozenScopeDigest, job, expectedJobId: input.jobId,
      expectedRunId: input.expectedRunId, expectedWriterLeaseId: input.expectedWriterLeaseId,
    });
    return { ...evidence, intentId: head.id, rootRevisionId: root.intent.revisionId,
      goalId: input.goalId, goalVersionId: goalVersion.id, jobId: job.id, decisionId: decision.id };
  });
}

export async function linkEngineeringIntentGoal(prisma: PrismaClient, actorUserId: string, input: EngineeringIntentGoalLinkInput): Promise<EngineeringIntentReadback> {
  const client = db(prisma);
  return (client.$transaction as any)((tx: Tx) => linkEngineeringIntentGoalInTransaction(
    tx, actorUserId, input, { revisionNumber: input.expectedCurrentRevision },
  ));
}

/** The authenticated Genesis operation can link its newly created Goal in the
 * same transaction. Both entry points pin the current authoritative revision. */
export async function linkEngineeringIntentGoalInTransaction(
  txValue: unknown,
  actorUserId: string,
  input: Omit<EngineeringIntentGoalLinkInput, "expectedCurrentRevision">,
  expectedRevision: { revisionNumber: number } | { revisionId: string },
): Promise<EngineeringIntentReadback> {
  const tx = txValue as Tx;
  const head = await lockHead(tx, assertIntentId(input.intentId));
  if (!head) domain("INTENT_NOT_FOUND", "Engineering Intent was not found", 404);
  assertScope(head, input.organizationId, input.workspaceId);
  if ("revisionNumber" in expectedRevision && head.currentRevision !== expectedRevision.revisionNumber) domain("INTENT_REVISION_CONFLICT", "Engineering Intent head is stale; Goal linkage was not changed", 409);
  const revision = await tx.engineeringIntentRevision.findUnique({ where: { intentId_revisionNumber: { intentId: head.id, revisionNumber: head.currentRevision } } });
  if (!revision) domain("INTENT_READBACK_CONTRADICTION", "current Engineering Intent revision is missing", 503);
  if ("revisionId" in expectedRevision && revision.id !== expectedRevision.revisionId) domain("INTENT_REVISION_CONFLICT", "Engineering Intent head is stale; Goal linkage was not changed", 409);
  const parsed = parsedPayload(revision.payload, revision.payloadDigest).payload;
  if (parsed.state !== "INTENT_READY") domain("INTENT_NOT_READY", "Goal linkage requires INTENT_READY", 409);
  if (head.goalId && head.goalId !== input.goalId) domain("INTENT_GOAL_LINK_CONFLICT", "Engineering Intent is already linked to a different Goal", 409);
  const goal = await tx.goal.findUnique({ where: { id: input.goalId } });
  if (!goal) domain("GOAL_NOT_FOUND", "linked Goal was not found", 404);
  const linkedGoal = goal as any;
  assertScope(linkedGoal, input.organizationId, input.workspaceId, "GOAL_SCOPE_MISMATCH");
  let contract: GoalContractPayloadV2;
  try { contract = engineeringIntentToGoalContractPayloadV2(parsed); } catch { domain("INTENT_GOAL_PROVENANCE_INVALID", "Intent cannot be linked because its Goal contract is invalid", 409); }
  if (parsed.version === ENGINEERING_INTENT_VERSION_V3 && (parsed.successorV1 || parsed.orphanSuccessorV2)) {
    domain("SUCCESSOR_INTENT_CLOUD_AUTHORED_ONLY", "successor Intent lineage cannot be linked through the public Intent API", 403);
  }
  await assertLinkedGoalVersion(tx, head, revision, linkedGoal, contract, parsed, head.goalId === linkedGoal.id);
  const policy = contract.verificationPolicy;
  if (policy.source !== ENGINEERING_INTENT_KIND || policy.intentId !== head.id || policy.intentRevisionId !== revision.id) domain("INTENT_GOAL_PROVENANCE_INVALID", "GoalVersion provenance does not reference this Intent revision", 409);
  const requestedPaths = parsed.requestedPaths;
  if (!requestedPaths?.length) domain("EXECUTION_JOB_REQUESTED_PATHS_REQUIRED", "an execution Job requires a bounded per-run requested path set", 409);
  // Record the Goal linkage once. A retry can still create its Job after
  // provider adoption has established the runnable binding.
  if (head.goalId !== linkedGoal.id) {
    await tx.engineeringIntent.update({ where: { id: head.id }, data: { goalId: linkedGoal.id, updatedAt: new Date() } });
    await appendAudit(tx, actorUserId, head.organizationId, head.id, "ENGINEERING_INTENT_GOAL_LINKED", { revision: head.currentRevision, revisionId: revision.id, goalId: linkedGoal.id });
  }
  // The Job's repository binding is immutable. Provider adoption replaces
  // the Genesis binding, so create the Job only after that transition.
  if (linkedGoal.codexGoalId) {
    await createEngineeringExecutionJobForLinkedIntent(tx, {
      organizationId: head.organizationId,
      workspaceId: head.workspaceId,
      actorMembershipId: input.actorMembershipId,
      intentId: head.id,
      intentRevisionId: revision.id,
      goalId: linkedGoal.id,
      requestedPaths,
    });
  }
  return readbackInTransaction(tx, head.id, input);
}

export async function createGoalContinuationSuccessorIntentJobInTransaction(
  txValue: unknown,
  input: {
    organizationId: string;
    workspaceId: string;
    actorUserId: string;
    actorMembershipId: string;
    sessionId: string;
    deviceId: string;
    rootIntentId: string;
    candidate: GoalContinuationSuccessorCandidateReadbackV1;
    writerLeaseCustody: Pick<WriterLeaseCustodyStore, "listEvents">;
    now?: Date;
  },
): Promise<{ state: "CREATED" | "REUSED"; intent: EngineeringIntentReadback; job: Record<string, unknown> }> {
  const tx = txValue as Tx;
  const candidate = input.candidate;
  if (candidate.state !== "READY" || candidate.executionAuthority !== "NONE" || !candidate.lineage) {
    domain("SUCCESSOR_CANDIDATE_NOT_READY", "only a Cloud-compiled READY candidate can materialize a successor Job", 409);
  }
  const lineage = parseGoalContinuationSuccessorLineageV1(candidate.lineage);
  if (candidate.sourceGraphDigest !== lineage.sourceGraphDigest
    || candidate.authorizationDigest !== lineage.authorizationDigest
    || candidate.dispatchPlanDigest !== lineage.dispatchPlanDigest
    || goalContinuationSuccessorPlanDigestV1(candidate.readyLanes) !== lineage.dispatchPlanDigest
    || input.rootIntentId !== lineage.rootIntentId
    || candidate.scope.organizationId !== input.organizationId
    || candidate.scope.workspaceId !== input.workspaceId
    || candidate.scope.sessionId !== input.sessionId
    || candidate.scope.membershipId !== input.actorMembershipId
    || candidate.scope.deviceId !== input.deviceId
    || candidate.scope.goalId !== lineage.goalId
    || candidate.scope.goalVersionId !== lineage.goalVersionId
    || candidate.scope.repositoryId !== lineage.repositoryId
    || candidate.scope.repositoryBindingId !== lineage.repositoryBindingId
    || candidate.scope.authorityRevision !== lineage.authorityRevision
    || candidate.scope.jobId !== lineage.predecessorJobId
    || candidate.scope.executionRunId !== lineage.predecessorRunId
    || candidate.scope.terminalProofDigest !== lineage.predecessorTerminalProofDigest) {
    domain("SUCCESSOR_CANDIDATE_LINEAGE_MISMATCH", "the candidate readback does not match its deterministic successor lineage", 409);
  }

  await tx.$queryRaw`SELECT "id" FROM "EngineeringIntent" WHERE "id" = ${lineage.rootIntentId} AND "organizationId" = ${input.organizationId}::uuid AND "workspaceId" = ${input.workspaceId}::uuid FOR UPDATE`;
  const rootHead = await tx.engineeringIntent.findUnique({ where: { id: lineage.rootIntentId } });
  if (!rootHead || rootHead.organizationId !== input.organizationId || rootHead.workspaceId !== input.workspaceId
    || rootHead.currentState !== "INTENT_READY" || rootHead.goalId !== lineage.goalId) {
    domain("SUCCESSOR_ROOT_INTENT_NOT_ACTIVE", "the exact root Intent is no longer active for this Goal", 409);
  }
  const rootRevision = await tx.engineeringIntentRevision.findUnique({ where: { intentId_revisionNumber: { intentId: rootHead.id, revisionNumber: rootHead.currentRevision } } });
  if (!rootRevision || rootRevision.id !== lineage.rootIntentRevisionId || rootRevision.payloadDigest !== lineage.rootIntentPayloadDigest) {
    domain("SUCCESSOR_ROOT_INTENT_REVISION_MISMATCH", "the root Intent revision changed after the successor candidate was compiled", 409);
  }
  const rootPayload = parsedPayload(rootRevision.payload, rootRevision.payloadDigest).payload;
  if (rootPayload.version !== ENGINEERING_INTENT_VERSION_V3 || rootPayload.successorV1 || rootPayload.orphanSuccessorV2
    || rootPayload.intentId !== rootHead.id || rootPayload.revisionIdentity.revisionId !== rootRevision.id
    || goalContinuationSuccessorAuthorizationDigestV1(rootPayload.successorExecutionV1) !== lineage.authorizationDigest) {
    domain("SUCCESSOR_ROOT_INTENT_AUTHORITY_INVALID", "the root Intent does not carry the exact enabled continuation policy", 409);
  }
  await readbackInTransaction(tx, rootHead.id, { organizationId: input.organizationId, workspaceId: input.workspaceId });

  const [goal, goalVersion, binding, session, membership, device, predecessorJob, scopeApproval] = await Promise.all([
    tx.goal.findUnique({ where: { id: lineage.goalId } }),
    tx.goalVersion.findUnique({ where: { id: lineage.goalVersionId } }),
    tx.goalRepoBinding.findUnique({ where: { id: lineage.repositoryBindingId } }),
    tx.controlSession.findUnique({ where: { id: input.sessionId } }),
    tx.membership.findFirst({ where: { userId: input.actorUserId, workspaceId: input.workspaceId } }),
    tx.device.findUnique({ where: { id: input.deviceId } }),
    tx.engineeringExecutionJob.findUnique({ where: { id: lineage.predecessorJobId } }),
    tx.executionScopeApprovalVersion.findUnique({ where: { id: lineage.executionScopeApprovalId } }),
  ]);
  if (!goal || goal.id !== lineage.goalId || goal.organizationId !== input.organizationId || goal.workspaceId !== input.workspaceId
    || goal.status !== "ACTIVE" || goal.runtimeDisposition != null) domain("SUCCESSOR_GOAL_NOT_ACTIVE", "the root Goal is not eligible for continuation", 409);
  if (!goalVersion || goalVersion.id !== lineage.goalVersionId || goalVersion.goalId !== goal.id
    || goalVersion.status !== "ACTIVE" || goalVersion.contractSchemaVersion !== GOAL_CONTRACT_SCHEMA_VERSION_V2
    || typeof goalVersion.contractDigest !== "string" || goalVersion.contractDigest.toLowerCase() !== lineage.goalVersionDigest.toLowerCase()) {
    domain("SUCCESSOR_GOAL_VERSION_STALE", "the exact authorized GoalVersion is no longer active", 409);
  }
  const goalContract = parseGoalContractPayloadByVersion(goalVersion.contractPayload, goalVersion.contractSchemaVersion);
  if (createHash("sha256").update(canonicalGoalVersionBytes(goalContract, GOAL_CONTRACT_SCHEMA_VERSION_V2)).digest("hex") !== lineage.goalVersionDigest.toLowerCase()) {
    domain("SUCCESSOR_GOAL_VERSION_DIGEST_MISMATCH", "the active GoalVersion contract digest is invalid", 409);
  }
  const goalAuthorization = readGoalContinuationSuccessorAuthorizationFromGoalContractV1(goalContract, goalVersion.contractSchemaVersion);
  if (goalAuthorization.mode !== "SAME_GOAL_BOUNDED"
    || goalContinuationSuccessorAuthorizationDigestV1(goalAuthorization) !== lineage.authorizationDigest) {
    domain("SUCCESSOR_GOAL_VERSION_AUTHORITY_INVALID", "the active GoalVersion does not authorize this successor", 403);
  }
  if (!binding || binding.id !== lineage.repositoryBindingId || binding.organizationId !== input.organizationId
    || binding.workspaceId !== input.workspaceId || binding.goalId !== goal.id || binding.goalVersionId !== goalVersion.id
    || binding.repositoryId !== lineage.repositoryId || binding.sessionId !== input.sessionId || binding.authorityRevision !== lineage.authorityRevision) {
    domain("SUCCESSOR_REPOSITORY_BINDING_MISMATCH", "successor lineage does not match the exact current RepoBinding", 409);
  }
  if (!session || session.id !== input.sessionId || session.status !== "ACTIVE" || session.organizationId !== input.organizationId
    || session.workspaceId !== input.workspaceId || session.deviceId !== input.deviceId || session.membershipId !== input.actorMembershipId
    || session.membershipId !== membership?.id || session.projectRef !== lineage.rootIntentId
    || session.repositoryId !== lineage.repositoryId || session.currentGoalRepoBindingId !== binding.id
    || session.authorityRevision !== lineage.authorityRevision) {
    domain("SUCCESSOR_SESSION_BINDING_MISMATCH", "the original Session must remain bound to the root Intent and exact RepoBinding", 409);
  }
  if (!membership || membership.status !== "ACTIVE" || membership.workspaceId !== input.workspaceId
    || !device || device.status !== "ACTIVE" || device.id !== input.deviceId || device.organizationId !== input.organizationId
    || device.workspaceId !== input.workspaceId || device.membershipId !== input.actorMembershipId) {
    domain("SUCCESSOR_SESSION_AUTHORITY_INVALID", "the original Desktop membership or Device is not active", 403);
  }
  if (!scopeApproval || scopeApproval.id !== lineage.executionScopeApprovalId || scopeApproval.status !== "ACTIVE"
    || scopeApproval.organizationId !== input.organizationId || scopeApproval.workspaceId !== input.workspaceId
    || scopeApproval.goalId !== goal.id || scopeApproval.goalVersionId !== goalVersion.id
    || scopeApproval.repositoryBindingId !== binding.id || scopeApproval.scopeDigest !== lineage.scopeDigest) {
    domain("SUCCESSOR_SCOPE_APPROVAL_STALE", "the exact authorized scope approval is no longer active", 409);
  }
  const scopeAuthorization = readGoalContinuationSuccessorAuthorizationV1(scopeApproval.planPayload);
  if (scopeAuthorization.mode !== "SAME_GOAL_BOUNDED"
    || goalContinuationSuccessorAuthorizationDigestV1(scopeAuthorization) !== lineage.authorizationDigest) {
    domain("SUCCESSOR_SCOPE_AUTHORITY_MISMATCH", "the Scope Approval does not match the GoalVersion continuation authorization", 403);
  }
  const approvedPaths = canonicalizeApprovedRelativePaths(scopeApproval.allowedRelativePaths);
  const canonicalPlan = canonicalizeExecutionPlanPayload(scopeApproval.planPayload);
  if (JSON.stringify(approvedPaths) !== JSON.stringify(scopeApproval.allowedRelativePaths)
    || executionPlanDigest(canonicalPlan.bytes) !== scopeApproval.planDigest
    || executionScopeDigest({ organizationId: scopeApproval.organizationId, workspaceId: scopeApproval.workspaceId,
      goalId: scopeApproval.goalId, goalVersionId: scopeApproval.goalVersionId, repositoryBindingId: scopeApproval.repositoryBindingId,
      planVersionId: scopeApproval.planVersionId, planDigest: scopeApproval.planDigest,
      scopeVersion: scopeApproval.scopeVersion, allowedRelativePaths: approvedPaths }) !== scopeApproval.scopeDigest) {
    domain("SUCCESSOR_SCOPE_INTEGRITY_FAILURE", "the persisted scope approval no longer matches its digest", 409);
  }

  const terminalValue = predecessorJob?.terminalResult;
  const terminal = terminalValue && typeof terminalValue === "object" && !Array.isArray(terminalValue)
    ? terminalValue as Record<string, unknown> : null;
  if (!predecessorJob || predecessorJob.id !== lineage.predecessorJobId || predecessorJob.status !== "COMPLETED"
    || predecessorJob.organizationId !== input.organizationId || predecessorJob.workspaceId !== input.workspaceId
    || predecessorJob.goalId !== goal.id || predecessorJob.goalVersionId !== goalVersion.id
    || predecessorJob.repositoryId !== lineage.repositoryId || predecessorJob.repositoryBindingId !== binding.id
    || predecessorJob.targetDeviceId !== input.deviceId
    || predecessorJob.executionRunId !== lineage.predecessorRunId || !predecessorJob.writerLeaseId
    || !terminal || terminal.terminalProofDigest !== lineage.predecessorTerminalProofDigest
    || terminal.jobId !== predecessorJob.id || terminal.executionRunId !== lineage.predecessorRunId
    || terminal.deviceId !== input.deviceId || terminal.repositoryId !== lineage.repositoryId
    || terminal.repositoryBindingId !== binding.id || terminal.status !== "COMPLETED"
    || terminal.candidateContentDigest !== candidate.scope.candidateContentDigest) {
    domain("SUCCESSOR_TERMINAL_PROOF_MISMATCH", "the predecessor Job does not contain the exact immutable terminal proof", 409);
  }
  const predecessorIntent = await tx.engineeringIntent.findUnique({ where: { id: predecessorJob.intentId } });
  const predecessorRevision = await tx.engineeringIntentRevision.findUnique({ where: { id: predecessorJob.intentRevisionId } });
  if (!predecessorIntent || !predecessorRevision || predecessorIntent.goalId !== goal.id
    || predecessorRevision.id !== predecessorJob.intentRevisionId || predecessorRevision.intentId !== predecessorJob.intentId) {
    domain("SUCCESSOR_PREDECESSOR_INTENT_MISMATCH", "the predecessor Job Intent is outside the root Goal lineage", 409);
  }
  const predecessorPayload = parsedPayload(predecessorRevision.payload, predecessorRevision.payloadDigest).payload;
  const predecessorRootIntentId = predecessorPayload.version === ENGINEERING_INTENT_VERSION_V3
    ? predecessorPayload.successorV1?.rootIntentId ?? predecessorPayload.orphanSuccessorV2?.rootIntentId ?? predecessorPayload.intentId
    : predecessorPayload.intentId;
  if (predecessorRootIntentId !== rootHead.id) domain("SUCCESSOR_PREDECESSOR_INTENT_MISMATCH", "the terminal Job is not in the same root Intent lineage", 409);

  const leaseCustody = await readWriterLeaseCustody(input.writerLeaseCustody, {
    organizationId: input.organizationId,
    workspaceId: input.workspaceId,
    repositoryBindingId: binding.id,
  }, (input.now ?? new Date()).getTime());
  if (leaseCustody.resolutionStatus !== "FENCED" || leaseCustody.writerAuthority !== "RELEASED" || leaseCustody.reason !== "LEASE_RELEASED"
    || !leaseCustody.lease || leaseCustody.lease.leaseId !== predecessorJob.writerLeaseId
    || leaseCustody.lease.executionRunId !== predecessorJob.executionRunId
    || candidate.scope.writerLeaseId !== leaseCustody.lease.leaseId
    || candidate.scope.writerEpoch !== leaseCustody.lease.epoch
    || candidate.scope.writerFencingToken !== leaseCustody.lease.fencingToken) {
    domain("SUCCESSOR_PREDECESSOR_LEASE_NOT_CLOSED", "the predecessor Writer Lease must be released or fenced before successor dispatch", 409);
  }
  const terminalEvents = await input.writerLeaseCustody.listEvents({ organizationId: input.organizationId,
    workspaceId: input.workspaceId, repositoryBindingId: binding.id });
  if (!terminalEvents.some(event => event.action === "WRITER_LEASE_RELEASED"
    && event.lease.leaseId === predecessorJob.writerLeaseId && event.lease.executionRunId === predecessorJob.executionRunId
    && event.lease.ownerId === input.deviceId && event.lease.epoch === candidate.scope.writerEpoch
    && event.lease.fencingToken === candidate.scope.writerFencingToken
    && event.terminal?.terminalProofDigest === lineage.predecessorTerminalProofDigest
    && event.terminal?.candidateContentDigest === candidate.scope.candidateContentDigest
    && event.terminal?.changedPathsDigest === terminal.changedPathsDigest
    && event.terminal?.canonicalHead === terminal.finalHead
    && event.terminal?.executionStatus === "completed")) {
    domain("SUCCESSOR_TERMINAL_LEDGER_MISMATCH", "the predecessor terminal result is not bound to its custody ledger", 409);
  }

  const requestedPaths = canonicalizeApprovedRelativePaths(lineage.dispatchPlan.flatMap(lane => lane.scope));
  const requiredCapabilities = [...new Set(lineage.dispatchPlan.flatMap(lane => lane.requiredCapabilities))];
  const authorizationDecision = evaluateGoalContinuationSuccessorAuthorizationV1({
    authorization: goalAuthorization,
    now: input.now ?? new Date(),
    existingSuccessorJobs: 0,
    approvedRelativePaths: approvedPaths,
    requestedRelativePaths: requestedPaths,
    requiredCapabilities,
    materialGate: lineage.dispatchPlan.some(lane => lane.materialGate),
    predecessorLeaseStatus: "RELEASED",
  });
  if (authorizationDecision.state !== "AUTHORIZED") domain(`SUCCESSOR_${authorizationDecision.reason}`, "the successor is outside its explicit GoalVersion, scope, capability, expiry, or lease boundary", 403);

  const successorPayload = createGoalContinuationSuccessorIntentV3(rootPayload, lineage);
  const successorDigest = engineeringIntentDigest(successorPayload);
  const existingIntent = await tx.engineeringIntent.findUnique({ where: { id: successorPayload.intentId } });
  if (existingIntent) {
    if (existingIntent.organizationId !== input.organizationId || existingIntent.workspaceId !== input.workspaceId || existingIntent.goalId !== goal.id) {
      domain("SUCCESSOR_INTENT_IDENTITY_CONFLICT", "the deterministic successor Intent ID is already bound to another identity", 409);
    }
    const existingRevision = await tx.engineeringIntentRevision.findUnique({ where: { intentId_revisionNumber: { intentId: successorPayload.intentId, revisionNumber: existingIntent.currentRevision } } });
    if (!existingRevision || existingRevision.intentId !== successorPayload.intentId
      || existingIntent.currentRevision !== 1 || existingRevision.revisionNumber !== 1
      || existingRevision.revisionNumber !== existingIntent.currentRevision) {
      domain("SUCCESSOR_INTENT_IDENTITY_CONFLICT", "the deterministic successor Intent revision is corrupt or mismatched", 409);
    }
    let existingPayload: EngineeringIntentPayload;
    try { existingPayload = parsedPayload(existingRevision.payload, existingRevision.payloadDigest).payload; }
    catch { domain("SUCCESSOR_INTENT_IDENTITY_CONFLICT", "the deterministic successor Intent revision is corrupt or mismatched", 409); }
    if (existingPayload.intentId !== successorPayload.intentId || existingPayload.revisionIdentity.revisionId !== existingRevision.id
      || existingRevision.payloadDigest !== successorDigest || existingIntent.frozenScopeDigest !== successorDigest) {
      domain("SUCCESSOR_INTENT_IDENTITY_CONFLICT", "the deterministic successor Intent revision is already bound to different immutable content", 409);
    }
    assertExistingGoalContinuationSuccessorContentV1(existingPayload, successorPayload);
    const existingJob = await tx.engineeringExecutionJob.findUnique({ where: { intentId: successorPayload.intentId } });
    if (!existingJob || existingJob.organizationId !== input.organizationId || existingJob.workspaceId !== input.workspaceId
      || existingJob.goalId !== goal.id || existingJob.goalVersionId !== goalVersion.id || existingJob.repositoryBindingId !== binding.id
      || existingJob.repositoryId !== binding.repositoryId || existingJob.targetDeviceId !== input.deviceId
      || existingJob.intentRevisionId !== existingRevision.id) {
      domain("SUCCESSOR_INTENT_JOB_IDEMPOTENCY_CONTRADICTION", "the deterministic successor Intent has no matching durable Job", 503);
    }
    return { state: "REUSED", intent: await readbackInTransaction(tx, successorPayload.intentId, { organizationId: input.organizationId, workspaceId: input.workspaceId }), job: existingJob };
  }

  const countRows = await tx.$queryRaw`
    SELECT COUNT(*)::bigint AS "successorCount"
    FROM "EngineeringIntentRevision" AS revision
    JOIN "EngineeringIntent" AS intent
      ON intent."id" = revision."intentId"
      AND intent."organizationId" = revision."organizationId"
      AND intent."workspaceId" = revision."workspaceId"
    WHERE intent."goalId" = ${goal.id}::uuid
      AND revision."payload"->'successorV1'->>'rootIntentId' = ${rootHead.id}
      AND revision."payload"->'successorV1'->>'authorizationDigest' = ${lineage.authorizationDigest}
  ` as Array<{ successorCount: number | bigint }>;
  const existingSuccessorJobs = Number(countRows[0]?.successorCount ?? -1);
  if (!Number.isSafeInteger(existingSuccessorJobs) || existingSuccessorJobs < 0) domain("SUCCESSOR_COUNT_READBACK_INVALID", "the durable successor count is unavailable", 503);
  if (existingSuccessorJobs >= goalAuthorization.maxSuccessorJobs!) domain("SUCCESSOR_LIMIT_REACHED", "the human-approved successor-job limit has been reached", 409);

  const now = input.now ?? new Date();
  await tx.engineeringIntent.create({ data: {
    id: successorPayload.intentId,
    organizationId: input.organizationId,
    workspaceId: input.workspaceId,
    currentRevision: 1,
    currentState: successorPayload.state,
    frozenScopeDigest: successorDigest,
    goalId: goal.id,
    createdByUserId: input.actorUserId,
    createdAt: now,
    updatedAt: now,
  } as any });
  await tx.engineeringIntentRevision.create({ data: {
    id: successorPayload.revisionIdentity.revisionId,
    intentId: successorPayload.intentId,
    organizationId: input.organizationId,
    workspaceId: input.workspaceId,
    revisionNumber: 1,
    payload: successorPayload as any,
    payloadDigest: successorDigest,
    reason: successorPayload.revisionIdentity.reason,
    recordedByUserId: input.actorUserId,
    createdAt: now,
  } });
  await appendAudit(tx, input.actorUserId, input.organizationId, successorPayload.intentId, "ENGINEERING_SUCCESSOR_INTENT_CREATED", {
    rootIntentId: rootHead.id,
    predecessorJobId: predecessorJob.id,
    executionRunId: predecessorJob.executionRunId,
    terminalProofDigest: lineage.predecessorTerminalProofDigest,
    goalVersionId: goalVersion.id,
    repositoryBindingId: binding.id,
    scopeDigest: scopeApproval.scopeDigest,
    authorizationDigest: lineage.authorizationDigest,
    dispatchPlanDigest: lineage.dispatchPlanDigest,
    successorIntentId: successorPayload.intentId,
  });
  const job = await createEngineeringExecutionJobForLinkedIntent(tx, {
    organizationId: input.organizationId,
    workspaceId: input.workspaceId,
    actorMembershipId: input.actorMembershipId,
    intentId: successorPayload.intentId,
    intentRevisionId: successorPayload.revisionIdentity.revisionId,
    requestedPaths: successorPayload.requestedPaths ?? requestedPaths,
    goalId: goal.id,
    continuationRootIntentId: rootHead.id,
  });
  if (!job) domain("SUCCESSOR_JOB_PERSISTENCE_UNAVAILABLE", "the successor Intent could not be bound to one authorized Desktop Job", 503);
  return { state: "CREATED", intent: await readbackInTransaction(tx, successorPayload.intentId, { organizationId: input.organizationId, workspaceId: input.workspaceId }), job };
}

export async function createGoalContinuationOrphanSuccessorIntentJobInTransaction(
  txValue: unknown,
  input: {
    organizationId: string; workspaceId: string; actorUserId: string; actorMembershipId: string;
    sessionId: string; deviceId: string; rootIntentId: string; sourceJobId: string;
    lineage: unknown; supervisorVerifier: import("./orphanDispositionSupervisorVerifier.js").OrphanDispositionSupervisorVerifier | null;
    writerLeaseCustody: Pick<WriterLeaseCustodyStore, "listEvents">; now?: Date;
  },
): Promise<{ state: "CREATED" | "REUSED"; successorIntentId: string; job: Record<string, unknown> }> {
  const tx = txValue as Tx;
  const lineage = parseOrphanGoalContinuationLineageV2(input.lineage);
  const now = input.now ?? new Date();
  if (input.rootIntentId !== lineage.rootIntentId || lineage.successorBindingId === lineage.predecessorBindingId) {
    domain("ORPHAN_SUCCESSOR_LINEAGE_MISMATCH", "orphan successor must preserve one root while binding a distinct current repository Binding", 409);
  }
  await tx.$queryRaw`SELECT "id" FROM "EngineeringIntent" WHERE "id" = ${lineage.rootIntentId} AND "organizationId" = ${input.organizationId}::uuid AND "workspaceId" = ${input.workspaceId}::uuid FOR UPDATE`;
  const [rootHead, rootRevision, goal, goalVersion, sourceGoalVersion, newBinding, session, membership, device, predecessorJob, oldBinding, scope] = await Promise.all([
    tx.engineeringIntent.findUnique({ where: { id: lineage.rootIntentId } }),
    tx.engineeringIntentRevision.findUnique({ where: { id: lineage.rootIntentRevisionId } }),
    tx.goal.findUnique({ where: { id: lineage.goalId } }),
    tx.goalVersion.findUnique({ where: { id: lineage.goalVersionId } }),
    tx.goalVersion.findUnique({ where: { id: lineage.sourceGoalVersionId } }),
    tx.goalRepoBinding.findUnique({ where: { id: lineage.successorBindingId } }),
    tx.controlSession.findUnique({ where: { id: input.sessionId } }),
    tx.membership.findFirst({ where: { userId: input.actorUserId, workspaceId: input.workspaceId } }),
    tx.device.findUnique({ where: { id: input.deviceId } }),
    tx.engineeringExecutionJob.findUnique({ where: { id: input.sourceJobId } }),
    tx.goalRepoBinding.findUnique({ where: { id: lineage.predecessorBindingId } }),
    tx.executionScopeApprovalVersion.findUnique({ where: { id: lineage.executionScopeApprovalId } }),
  ]);
  if (!rootHead || rootHead.id !== lineage.rootIntentId || rootHead.organizationId !== input.organizationId || rootHead.workspaceId !== input.workspaceId
    || rootHead.goalId !== lineage.goalId || rootHead.currentState !== "INTENT_READY" || rootHead.currentRevision !== rootRevision?.revisionNumber
    || !rootRevision || rootRevision.id !== lineage.rootIntentRevisionId || rootRevision.intentId !== rootHead.id
    || rootRevision.payloadDigest !== lineage.rootIntentPayloadDigest
    || !goal || goal.id !== lineage.goalId || goal.organizationId !== input.organizationId || goal.workspaceId !== input.workspaceId
    || goal.status !== "ACTIVE" || goal.runtimeDisposition !== null
    || !goalVersion || goalVersion.id !== lineage.goalVersionId || goalVersion.goalId !== goal.id
    || goalVersion.organizationId !== input.organizationId || goalVersion.workspaceId !== input.workspaceId
    || goalVersion.version !== 2 || goalVersion.version !== lineage.goalVersion
    || goalVersion.contractSchemaVersion !== GOAL_CONTRACT_SCHEMA_VERSION_V2
    || goalVersion.contractSchemaVersion !== lineage.contractSchemaVersion || goalVersion.status !== "ACTIVE"
    || typeof goalVersion.contractDigest !== "string" || goalVersion.contractDigest.toLowerCase() !== lineage.goalVersionDigest.toLowerCase()
    || !sourceGoalVersion || sourceGoalVersion.id !== lineage.sourceGoalVersionId || sourceGoalVersion.goalId !== goal.id
    || sourceGoalVersion.organizationId !== input.organizationId || sourceGoalVersion.workspaceId !== input.workspaceId
    || sourceGoalVersion.version !== 1 || sourceGoalVersion.version !== lineage.sourceGoalVersion
    || !["SUPERSEDED", "ARCHIVED"].includes(sourceGoalVersion.status)
    || !Number.isInteger(sourceGoalVersion.contractSchemaVersion) || sourceGoalVersion.contractSchemaVersion < 1
    || sourceGoalVersion.contractSchemaVersion !== lineage.sourceContractSchemaVersion
    || typeof sourceGoalVersion.contractDigest !== "string" || sourceGoalVersion.contractDigest.toLowerCase() !== lineage.sourceGoalVersionDigest.toLowerCase()
    || !session || session.id !== input.sessionId || session.organizationId !== input.organizationId || session.workspaceId !== input.workspaceId
    || session.status !== "ACTIVE" || session.deviceId !== input.deviceId || session.membershipId !== input.actorMembershipId
    || session.projectRef !== lineage.rootIntentId || session.currentGoalRepoBindingId !== lineage.successorBindingId
    || session.authorityRevision !== lineage.authorityRevision || !membership || membership.id !== input.actorMembershipId
    || membership.userId !== input.actorUserId || membership.status !== "ACTIVE"
    || !device || device.id !== input.deviceId || device.status !== "ACTIVE" || device.organizationId !== input.organizationId
    || device.workspaceId !== input.workspaceId || device.membershipId !== input.actorMembershipId
    || !newBinding || newBinding.id !== lineage.successorBindingId || newBinding.organizationId !== input.organizationId
    || newBinding.workspaceId !== input.workspaceId || newBinding.sessionId !== session.id || newBinding.goalId !== goal.id
    || newBinding.goalVersionId !== goalVersion.id || newBinding.goalVersion !== goalVersion.version || newBinding.repositoryId !== lineage.repositoryId
    || newBinding.authorityRevision !== lineage.authorityRevision
    || !oldBinding || oldBinding.id !== lineage.predecessorBindingId || oldBinding.organizationId !== input.organizationId
    || oldBinding.workspaceId !== input.workspaceId || oldBinding.goalId !== goal.id || oldBinding.goalVersionId !== sourceGoalVersion.id
    || oldBinding.goalVersion !== sourceGoalVersion.version || oldBinding.repositoryId !== lineage.repositoryId
    || !predecessorJob || predecessorJob.id !== lineage.predecessorJobId || predecessorJob.organizationId !== input.organizationId
    || predecessorJob.workspaceId !== input.workspaceId || predecessorJob.goalId !== goal.id || predecessorJob.goalVersionId !== sourceGoalVersion.id
    || predecessorJob.repositoryId !== lineage.repositoryId || predecessorJob.repositoryBindingId !== lineage.predecessorBindingId
    || predecessorJob.executionRunId !== lineage.predecessorRunId || predecessorJob.writerLeaseId !== lineage.predecessorLeaseId
    || predecessorJob.status !== "RUNNING" || predecessorJob.terminalResult !== null || predecessorJob.terminalAt !== null
    || !scope || scope.id !== lineage.executionScopeApprovalId || scope.organizationId !== input.organizationId
    || scope.workspaceId !== input.workspaceId || scope.goalId !== goal.id || scope.goalVersionId !== goalVersion.id
    || scope.repositoryBindingId !== newBinding.id || scope.status !== "ACTIVE" || scope.scopeDigest !== lineage.scopeDigest) {
    domain("ORPHAN_SUCCESSOR_AUTHORITY_MISMATCH", "same-Goal orphan continuation no longer matches its exact current Session, Binding, Scope or predecessor", 409);
  }
  if (!await verifyOrphanGoalRepoBindingV1ToV2SuccessorEdgeV2({ tx, organizationId: input.organizationId, workspaceId: input.workspaceId,
    session, predecessor: oldBinding, successor: newBinding, lineage })) {
    domain("ORPHAN_SUCCESSOR_BINDING_EDGE_NOT_PROVEN", "the current Repo Binding is not the exact anchored V1-to-V2 location-change successor of the orphan Binding", 409);
  }
  let rootPayload: EngineeringIntentPayload;
  try { rootPayload = parsedPayload(rootRevision.payload, rootRevision.payloadDigest).payload; }
  catch { domain("ORPHAN_SUCCESSOR_ROOT_INVALID", "root Intent revision is invalid", 409); }
  if (rootPayload.version !== ENGINEERING_INTENT_VERSION_V3 || rootPayload.successorV1 || rootPayload.orphanSuccessorV2
    || rootPayload.intentId !== rootHead.id || engineeringIntentDigest(rootPayload) !== lineage.rootIntentPayloadDigest) {
    domain("ORPHAN_SUCCESSOR_ROOT_MISMATCH", "orphan continuation is not rooted at the exact unbranched Intent revision", 409);
  }
  const goalContract = parseGoalContractPayloadByVersion(goalVersion.contractPayload, goalVersion.contractSchemaVersion);
  if (createHash("sha256").update(canonicalGoalVersionBytes(goalContract, goalVersion.contractSchemaVersion)).digest("hex") !== lineage.goalVersionDigest.toLowerCase()) {
    domain("ORPHAN_SUCCESSOR_GOAL_VERSION_DIGEST_MISMATCH", "the target GoalVersion contract digest is invalid", 409);
  }
  const sourceContract = parseGoalContractPayloadByVersion(sourceGoalVersion.contractPayload, sourceGoalVersion.contractSchemaVersion);
  if (createHash("sha256").update(canonicalGoalVersionBytes(sourceContract, sourceGoalVersion.contractSchemaVersion)).digest("hex") !== lineage.sourceGoalVersionDigest.toLowerCase()) {
    domain("ORPHAN_SUCCESSOR_SOURCE_GOAL_VERSION_DIGEST_MISMATCH", "the historical source GoalVersion contract digest is invalid", 409);
  }
  const goalAuthorization = readGoalContinuationOrphanAuthorizationFromGoalContractV2(goalContract, goalVersion.contractSchemaVersion);
  const scopeAuthorization = readGoalContinuationOrphanAuthorizationFromScopeV2(scope.planPayload);
  if (goalAuthorization.mode !== "SAME_GOAL_ORPHAN_DISPOSITION" || scopeAuthorization.mode !== "SAME_GOAL_ORPHAN_DISPOSITION"
    || goalContinuationOrphanAuthorizationDigestV2(goalAuthorization) !== lineage.authorizationDigest
    || goalContinuationOrphanAuthorizationDigestV2(scopeAuthorization) !== lineage.authorizationDigest) {
    domain("ORPHAN_SUCCESSOR_AUTHORIZATION_MISMATCH", "both the exact GoalVersion and Scope must explicitly authorize orphan continuation", 403);
  }
  const orphanRecord = await verifyStoredAppliedOrphanDispositionV1({ tx, job: predecessorJob, supervisorVerifier: input.supervisorVerifier });
  if (!orphanRecord || orphanRecord.goalVersionId !== lineage.sourceGoalVersionId
    || orphanRecord.writerEpoch !== lineage.sourceWriterEpoch || orphanRecord.writerFencingToken !== lineage.sourceWriterFencingToken
    || orphanRecord.currentEpoch !== lineage.sourceCurrentEpoch || orphanRecord.currentFencingToken !== lineage.sourceCurrentFencingToken
    || orphanRecord.dispositionId !== lineage.dispositionId || orphanRecord.dispositionDigest !== lineage.dispositionDigest
    || orphanRecord.fenceRecoveryId !== lineage.fenceRecoveryId || orphanRecord.fenceEventDigest !== lineage.fenceEventDigest) {
    domain("ORPHAN_SUCCESSOR_DISPOSITION_NOT_VERIFIED", "the original Job has no exact independently verified orphan disposition", 409);
  }
  const oldEvents = await input.writerLeaseCustody.listEvents({ organizationId: input.organizationId, workspaceId: input.workspaceId, repositoryBindingId: oldBinding.id });
  const fence = oldEvents.find(event => event.action === "WRITER_LEASE_FENCED" && event.lease.leaseId === predecessorJob.writerLeaseId
    && event.lease.executionRunId === predecessorJob.executionRunId && event.recovery?.recoveryId === lineage.fenceRecoveryId);
  if (!fence || computePayloadDigest(fence) !== lineage.fenceEventDigest) {
    domain("ORPHAN_SUCCESSOR_FENCE_READBACK_MISMATCH", "the original Writer fence event differs from the immutable disposition", 409);
  }
  const custody = await readWriterLeaseCustody(input.writerLeaseCustody, { organizationId: input.organizationId, workspaceId: input.workspaceId, repositoryBindingId: oldBinding.id }, now.getTime());
  if (custody.resolutionStatus !== "FENCED" || custody.writerAuthority !== "RELEASED" || custody.lease?.leaseId !== predecessorJob.writerLeaseId
    || custody.lease?.executionRunId !== predecessorJob.executionRunId || custody.currentEpoch !== orphanRecord.currentEpoch
    || custody.currentFencingToken !== orphanRecord.currentFencingToken) domain("ORPHAN_SUCCESSOR_CUSTODY_NOT_CLOSED", "the predecessor Writer custody is not exactly fenced", 409);

  const approvedPaths = canonicalizeApprovedRelativePaths(scope.allowedRelativePaths);
  if (JSON.stringify(approvedPaths) !== JSON.stringify(scope.allowedRelativePaths)) domain("ORPHAN_SUCCESSOR_SCOPE_PATHS_INVALID", "approved paths are not canonical", 409);
  const plan = canonicalizeExecutionPlanPayload(scope.planPayload);
  if (executionPlanDigest(plan.bytes) !== scope.planDigest
    || executionScopeDigest({ organizationId: scope.organizationId, workspaceId: scope.workspaceId, goalId: scope.goalId,
      goalVersionId: scope.goalVersionId, repositoryBindingId: scope.repositoryBindingId, planVersionId: scope.planVersionId,
      planDigest: scope.planDigest, scopeVersion: scope.scopeVersion, allowedRelativePaths: approvedPaths }) !== scope.scopeDigest) {
    domain("ORPHAN_SUCCESSOR_SCOPE_DIGEST_INVALID", "the active Scope Approval digest is invalid", 409);
  }
  const writer = lineage.dispatchPlan.filter(lane => lane.mode === "WRITER");
  const requestedPaths = canonicalizeApprovedRelativePaths(lineage.dispatchPlan.flatMap(lane => lane.scope));
  const rootRequestedPaths = canonicalizeApprovedRelativePaths(rootPayload.requestedPaths ?? []);
  const requiredCapabilities = [...new Set(lineage.dispatchPlan.flatMap(lane => lane.requiredCapabilities))];
  if (writer.length !== 1 || writer[0]?.laneId !== "writer:goal" || lineage.dispatchPlan.some(lane => lane.materialGate)
    || requestedPaths.some(path => !rootRequestedPaths.some(allowed => path === allowed || path.startsWith(`${allowed}/`)))) {
    domain("ORPHAN_SUCCESSOR_PLAN_INVALID", "orphan continuation dispatch plan is not the exact bounded writer slice", 409);
  }
  const countRows = await tx.$queryRaw`
    SELECT COUNT(*)::bigint AS "successorCount"
    FROM "EngineeringIntentRevision" AS revision
    JOIN "EngineeringIntent" AS intent ON intent."id" = revision."intentId"
      AND intent."organizationId" = revision."organizationId" AND intent."workspaceId" = revision."workspaceId"
    WHERE intent."goalId" = ${goal.id}::uuid
      AND revision."payload"->'orphanSuccessorV2'->>'rootIntentId' = ${rootHead.id}
      AND revision."payload"->'orphanSuccessorV2'->>'authorizationDigest' = ${lineage.authorizationDigest}
  ` as Array<{ successorCount: number | bigint }>;
  const existingSuccessorJobs = Number(countRows[0]?.successorCount ?? -1);
  const expected = createGoalContinuationOrphanSuccessorIntentV3(rootPayload, lineage);
  const existing = await tx.engineeringIntent.findUnique({ where: { id: expected.intentId } });
  const existingForAuthorization = existing ? existingSuccessorJobs - 1 : existingSuccessorJobs;
  const decision = evaluateGoalContinuationOrphanAuthorizationV2({ authorization: goalAuthorization, now,
    existingSuccessorJobs: existingForAuthorization, approvedRelativePaths: approvedPaths, requestedRelativePaths: requestedPaths,
    requiredCapabilities, materialGate: false, orphanDispositionApplied: true });
  if (decision.state !== "AUTHORIZED") domain(`ORPHAN_SUCCESSOR_${decision.reason}`, "orphan continuation exceeds its V2 GoalVersion or Scope boundary", 403);
  if (existing) {
    if (existing.organizationId !== input.organizationId || existing.workspaceId !== input.workspaceId || existing.goalId !== goal.id) domain("ORPHAN_SUCCESSOR_IDENTITY_CONFLICT", "deterministic orphan successor Intent is already bound elsewhere", 409);
    const existingRevision = await tx.engineeringIntentRevision.findUnique({ where: { intentId_revisionNumber: { intentId: expected.intentId, revisionNumber: existing.currentRevision } } });
    const existingPayload = existingRevision ? parsedPayload(existingRevision.payload, existingRevision.payloadDigest).payload : null;
    if (!existingRevision || existingRevision.intentId !== expected.intentId || existingRevision.revisionNumber !== 1
      || existing.frozenScopeDigest !== engineeringIntentDigest(expected) || existingRevision.payloadDigest !== engineeringIntentDigest(expected)
      || existingPayload?.version !== ENGINEERING_INTENT_VERSION_V3 || existingPayload.orphanSuccessorV2?.dispatchDigest !== lineage.dispatchDigest) {
      domain("ORPHAN_SUCCESSOR_IDEMPOTENCY_CONFLICT", "deterministic orphan successor content changed", 409);
    }
    const existingJob = await tx.engineeringExecutionJob.findUnique({ where: { intentId: expected.intentId } });
    if (!existingJob || existingJob.goalId !== goal.id || existingJob.goalVersionId !== goalVersion.id
      || existingJob.repositoryBindingId !== newBinding.id || existingJob.repositoryId !== lineage.repositoryId
      || existingJob.targetDeviceId !== device.id || existingJob.intentRevisionId !== existingRevision.id
      || existingJob.executionRunId !== null || existingJob.writerLeaseId !== null) domain("ORPHAN_SUCCESSOR_JOB_IDEMPOTENCY_CONTRADICTION", "the exact pending orphan successor Job is missing or already has authority", 503);
    const openJobsForReuse = await tx.engineeringExecutionJob.findMany({ where: { organizationId: input.organizationId, workspaceId: input.workspaceId,
      repositoryId: lineage.repositoryId, status: { in: ["PENDING", "CLAIMED", "RUNNING"] } }, take: 257, select: { id: true } });
    if (!Array.isArray(openJobsForReuse) || openJobsForReuse.length !== 2
      || !openJobsForReuse.some((row: any) => row.id === predecessorJob.id) || !openJobsForReuse.some((row: any) => row.id === existingJob.id)) {
      domain("ORPHAN_SUCCESSOR_COMPETING_JOB", "the source and deterministic orphan successor are not the only open Repo Jobs", 409);
    }
    return { state: "REUSED", successorIntentId: expected.intentId, job: existingJob };
  }
  const openJobs = await tx.engineeringExecutionJob.findMany({ where: { organizationId: input.organizationId, workspaceId: input.workspaceId,
    repositoryId: lineage.repositoryId, status: { in: ["PENDING", "CLAIMED", "RUNNING"] } }, take: 257, select: { id: true } });
  if (!Array.isArray(openJobs) || openJobs.length !== 1 || openJobs[0]?.id !== predecessorJob.id) domain("ORPHAN_SUCCESSOR_COMPETING_JOB", "the orphan predecessor is not the only open Job for this Repo", 409);

  const payloadDigest = engineeringIntentDigest(expected);
  await tx.engineeringIntent.create({ data: { id: expected.intentId, organizationId: input.organizationId, workspaceId: input.workspaceId,
    currentRevision: 1, currentState: expected.state, frozenScopeDigest: payloadDigest, goalId: goal.id,
    createdByUserId: input.actorUserId, createdAt: now, updatedAt: now } as any });
  await tx.engineeringIntentRevision.create({ data: { id: expected.revisionIdentity.revisionId, intentId: expected.intentId,
    organizationId: input.organizationId, workspaceId: input.workspaceId, revisionNumber: 1, payload: expected as any,
    payloadDigest, reason: expected.revisionIdentity.reason, recordedByUserId: input.actorUserId, createdAt: now } });
  await tx.auditEvent.create({ data: { id: randomUUID(), organizationId: input.organizationId, actorUserId: input.actorUserId,
    action: "ENGINEERING_ORPHAN_SUCCESSOR_INTENT_CREATED", resourceType: "ENGINEERING_INTENT", resourceId: expected.intentId,
    metadata: { workspaceId: input.workspaceId, goalId: goal.id, rootIntentId: rootHead.id, predecessorJobId: predecessorJob.id,
      dispositionId: orphanRecord.dispositionId, dispositionDigest: orphanRecord.dispositionDigest,
      successorIntentId: expected.intentId, executionAuthority: false } } });
  const job = await createEngineeringExecutionJobForLinkedIntent(tx, { organizationId: input.organizationId, workspaceId: input.workspaceId,
    actorMembershipId: input.actorMembershipId, intentId: expected.intentId, intentRevisionId: expected.revisionIdentity.revisionId,
    requestedPaths, goalId: goal.id, continuationRootIntentId: rootHead.id });
  if (!job) domain("ORPHAN_SUCCESSOR_JOB_PERSISTENCE_UNAVAILABLE", "a single PENDING orphan successor Job could not be materialized", 503);
  if (job.executionRunId !== null || job.writerLeaseId !== null || job.status !== "PENDING") domain("ORPHAN_SUCCESSOR_JOB_AUTHORITY_INVALID", "orphan successor materialization must not issue Run or Writer authority", 500);
  return { state: "CREATED", successorIntentId: expected.intentId, job };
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
