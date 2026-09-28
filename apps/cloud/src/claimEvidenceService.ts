import { createHash, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import {
  evaluateGoalClosure,
  canonicalJson,
  parseClaim,
  parseClaimEvidenceEdge,
  parseEvidenceItem,
  parseVerification,
  type Claim,
  type ClaimEvidenceEdge,
  type EvidenceItem,
  type GoalClosureEvaluation,
  type Verification,
  type GoalProofObligation,
  parseGoalContractPayloadByVersion,
  type VersionedGoalContractPayload,
  canonicalGoalVersionBytes,
  projectGoalClaimCoverage,
  type GoalClaimCoverageProjection,
  type GoalContractPayloadV2,
  type CanonicalAdmissionResult,
  evaluateGoalClosureAdmission,
  projectResourceLedger,
  parseResourceLedgerEntry,
  type ResourceBalance,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";

type Db = PrismaClient & Record<string, any>;

function domain(code: string, message: string, status = 400): CloudDomainError {
  return new CloudDomainError(code, message, status);
}

function digest(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function iso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : new Date(value as string).toISOString();
}

function claimFromRow(row: any): Claim {
  const { organizationId: _organizationId, workspaceId: _workspaceId, ...semantic } = row;
  return parseClaim({ ...semantic, id: row.id, createdAt: row.createdAt ? iso(row.createdAt) : undefined, updatedAt: row.updatedAt ? iso(row.updatedAt) : undefined });
}

function evidenceFromRow(row: any): EvidenceItem {
  const { organizationId: _organizationId, workspaceId: _workspaceId, ...semantic } = row;
  return parseEvidenceItem({ ...semantic, id: row.id, observedAt: iso(row.observedAt), freshnessExpiresAt: row.freshnessExpiresAt ? iso(row.freshnessExpiresAt) : null });
}

function verificationFromRow(row: any): Verification {
  const { organizationId: _organizationId, workspaceId: _workspaceId, ...semantic } = row;
  return parseVerification({ ...semantic, id: row.id, evaluatedAt: iso(row.evaluatedAt) });
}

function edgeFromRow(row: any): ClaimEvidenceEdge {
  const { organizationId: _organizationId, workspaceId: _workspaceId, ...semantic } = row;
  return parseClaimEvidenceEdge({ ...semantic, createdAt: row.createdAt ? iso(row.createdAt) : undefined });
}

async function scopeGoal(tx: any, goalId: string, organizationId: string, workspaceId: string): Promise<any> {
  const goal = await tx.goal.findUnique({ where: { id: goalId } });
  if (!goal || goal.organizationId !== organizationId || goal.workspaceId !== workspaceId) throw domain("GOAL_NOT_FOUND", "goal is outside the requested scope", 404);
  if (goal.status !== undefined && goal.status !== "ACTIVE") throw domain("GOAL_NOT_ACTIVE", "semantic facts can only be appended to an ACTIVE Goal", 409);
  return goal;
}

export interface GoalClosureAuthorityInput {
  actorUserId: string;
  /** Optional ControlSession authority token for callers that have one. */
  sessionId?: string;
  expectedAuthorityRevision?: number;
  requiredCapability: "goal.close";
}

/**
 * Resolve closure authority inside the closure transaction. A route-level
 * boolean is never accepted as durable authority: organization/workspace,
 * membership role, and an optional session revision are locked and re-read
 * before the Goal row is evaluated.
 */
async function resolveClosureAuthority(tx: any, input: { organizationId: string; workspaceId: string; actorUserId: string; closureAuthority: GoalClosureAuthorityInput }): Promise<void> {
  const authority = input.closureAuthority;
  if (!authority || typeof authority.actorUserId !== "string" || !authority.actorUserId.trim()) throw domain("CLOSURE_AUTHORITY_UNVERIFIED", "transaction-local closure authority is required", 409);
  if (authority.actorUserId !== input.actorUserId) throw domain("CLOSURE_AUTHORITY_INVALID", "closure authority actor does not match the audited actor", 403);
  if (authority.requiredCapability !== "goal.close") throw domain("CLOSURE_AUTHORITY_INVALID", "unsupported closure capability", 403);
  if (authority.expectedAuthorityRevision !== undefined && (!authority.sessionId || !Number.isInteger(authority.expectedAuthorityRevision) || authority.expectedAuthorityRevision < 1)) throw domain("CLOSURE_AUTHORITY_INVALID", "an expected authority revision requires a valid session", 400);
  if (!tx.$queryRaw || !tx.organization?.findUnique || !tx.workspace?.findUnique || !tx.membership?.findFirst) throw domain("CLOSURE_AUTHORITY_UNAVAILABLE", "transaction-local closure authority primitives are not configured", 503);
  await tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id" = ${input.organizationId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "Workspace" WHERE "id" = ${input.workspaceId}::uuid AND "organizationId" = ${input.organizationId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "Membership" WHERE "userId" = ${authority.actorUserId}::uuid AND "workspaceId" = ${input.workspaceId}::uuid FOR UPDATE`;
  const organization = await tx.organization.findUnique({ where: { id: input.organizationId } });
  const workspace = await tx.workspace.findUnique({ where: { id: input.workspaceId } });
  const membership = await tx.membership.findFirst({ where: { userId: authority.actorUserId, workspaceId: input.workspaceId } });
  if (!organization?.active || organization.id !== input.organizationId || !workspace?.active || workspace.organizationId !== input.organizationId || workspace.id !== input.workspaceId) throw domain("CLOSURE_AUTHORITY_INVALID", "organization/workspace authority is not active", 403);
  if (!membership || membership.workspaceId !== input.workspaceId || membership.status !== "ACTIVE" || !["workspace_owner", "workspace_admin"].includes(membership.role)) throw domain("CLOSURE_AUTHORITY_INVALID", "active workspace closure authority is required", 403);
  if (authority.sessionId) {
    if (!tx.controlSession?.findUnique) throw domain("CLOSURE_AUTHORITY_UNAVAILABLE", "ControlSession authority lookup is not configured", 503);
    await tx.$queryRaw`SELECT "id" FROM "ControlSession" WHERE "id" = ${authority.sessionId}::uuid AND "organizationId" = ${input.organizationId}::uuid AND "workspaceId" = ${input.workspaceId}::uuid FOR UPDATE`;
    const session = await tx.controlSession.findUnique({ where: { id: authority.sessionId } });
    if (!session || session.status !== "ACTIVE" || session.organizationId !== input.organizationId || session.workspaceId !== input.workspaceId || session.membershipId !== membership.id) throw domain("CLOSURE_AUTHORITY_INVALID", "the closure authority session is stale", 409);
    if (authority.expectedAuthorityRevision !== undefined && session.authorityRevision !== authority.expectedAuthorityRevision) throw domain("CLOSURE_AUTHORITY_STALE", "the closure authority revision is stale", 409);
  }
}

async function lockGoalForClosure(tx: any, goalId: string, organizationId: string, workspaceId: string): Promise<void> {
  if (!tx.$queryRaw) throw domain("GOAL_SEMANTIC_REVISION_UNAVAILABLE", "closure requires a transaction-local Goal row lock", 503);
  await tx.$queryRaw`SELECT "id" FROM "Goal" WHERE "id" = ${goalId}::uuid AND "organizationId" = ${organizationId}::uuid AND "workspaceId" = ${workspaceId}::uuid FOR UPDATE`;
}

/**
 * Make semantic writes participate in the Goal semantic-head CAS boundary.
 * The revision is a monotonic integer incremented in the same transaction as
 * every append; timestamps remain observability metadata only.
 */
async function touchGoal(tx: any, goalId: string, organizationId: string, workspaceId: string): Promise<void> {
  if (tx.goal?.updateMany) {
    const touched = await tx.goal.updateMany({
      where: { id: goalId, organizationId, workspaceId, status: "ACTIVE" },
      data: { semanticRevision: { increment: 1 }, updatedAt: new Date() },
    });
    if (typeof touched?.count === "number" && touched.count !== 1) throw domain("GOAL_NOT_ACTIVE", "semantic facts can only be appended to an ACTIVE Goal", 409);
    return;
  }
  throw domain("GOAL_SEMANTIC_REVISION_UNAVAILABLE", "Goal semanticRevision CAS is required before semantic append", 409);
}

export interface CreateClaimInput extends Omit<Claim, "id" | "required" | "epistemicState" | "sourceV1State" | "classificationReason" | "createdAt" | "updatedAt"> {
  id?: string;
  required?: boolean;
  epistemicState?: Claim["epistemicState"];
  sourceV1State?: string | null;
  classificationReason?: Claim["classificationReason"];
  organizationId: string;
  workspaceId: string;
}

export async function createGoalClaim(prisma: PrismaClient, input: CreateClaimInput): Promise<Claim> {
  const { organizationId, workspaceId, ...claimInput } = input;
  const parsed = parseClaim({ ...claimInput, id: input.id ?? randomUUID() });
  const db = prisma as Db;
  return db.$transaction(async (tx: any) => {
    await scopeGoal(tx, parsed.goalId, organizationId, workspaceId);
    const created = await tx.claim.create({ data: { id: parsed.id, organizationId, workspaceId, goalId: parsed.goalId, claimKey: parsed.claimKey, proposition: parsed.proposition, scope: parsed.scope, required: parsed.required, criticality: parsed.criticality, applicability: parsed.applicability, epistemicState: parsed.epistemicState, sourceV1State: parsed.sourceV1State, classificationReason: parsed.classificationReason } });
    await touchGoal(tx, parsed.goalId, organizationId, workspaceId);
    return claimFromRow(created);
  });
}

export interface RecordEvidenceInput extends Omit<EvidenceItem, "id"> {
  id?: string;
  organizationId: string;
  workspaceId: string;
}

export async function recordGoalEvidence(prisma: PrismaClient, input: RecordEvidenceInput): Promise<EvidenceItem> {
  const { organizationId, workspaceId, ...evidenceInput } = input;
  const parsed = parseEvidenceItem({ ...evidenceInput, id: input.id ?? randomUUID() });
  const db = prisma as Db;
  return db.$transaction(async (tx: any) => {
    await scopeGoal(tx, parsed.goalId, organizationId, workspaceId);
    const created = await tx.evidenceItem.create({ data: { id: parsed.id, organizationId, workspaceId, goalId: parsed.goalId, evidenceClass: parsed.evidenceClass, payloadDigest: parsed.payloadDigest, observedAt: new Date(parsed.observedAt), freshnessExpiresAt: parsed.freshnessExpiresAt ? new Date(parsed.freshnessExpiresAt) : null, provenance: parsed.provenance, scope: parsed.scope, sourceRef: parsed.sourceRef, artifactRefs: parsed.artifactRefs } });
    await touchGoal(tx, parsed.goalId, organizationId, workspaceId);
    return evidenceFromRow(created);
  });
}

export interface RecordVerificationInput extends Omit<Verification, "id"> {
  id?: string;
  organizationId: string;
  workspaceId: string;
}

export async function recordGoalVerification(prisma: PrismaClient, input: RecordVerificationInput): Promise<Verification> {
  const { organizationId, workspaceId, ...verificationInput } = input;
  const parsed = parseVerification({ ...verificationInput, id: input.id ?? randomUUID() });
  const db = prisma as Db;
  return db.$transaction(async (tx: any) => {
    await scopeGoal(tx, parsed.goalId, organizationId, workspaceId);
    const claim = await tx.claim.findUnique({ where: { id: parsed.claimId } });
    if (!claim || claim.goalId !== parsed.goalId || claim.organizationId !== organizationId || claim.workspaceId !== workspaceId) throw domain("CLAIM_NOT_FOUND", "claim is outside the Goal scope", 404);
    const evidenceRows = parsed.evidenceItemIds.length === 0 || !tx.evidenceItem?.findMany ? [] : await tx.evidenceItem.findMany({ where: { id: { in: [...parsed.evidenceItemIds] }, goalId: parsed.goalId, organizationId, workspaceId } });
    if (evidenceRows.length !== new Set(parsed.evidenceItemIds).size) throw domain("EVIDENCE_NOT_FOUND", "verification references evidence outside the Goal scope", 404);
    const now = Date.parse(parsed.evaluatedAt);
    const stale = evidenceRows.some((row: any) => row.freshnessExpiresAt && Date.parse(iso(row.freshnessExpiresAt)) <= now);
    const fresh = parsed.fresh && !stale;
    const epistemicState = !fresh && parsed.epistemicState === "SUPPORTED" ? "UNVERIFIED" : parsed.epistemicState;
    const classificationReason = !fresh && parsed.epistemicState === "SUPPORTED" ? "STALE_EVIDENCE" : parsed.classificationReason;
    const created = await tx.verification.create({ data: { id: parsed.id, organizationId, workspaceId, goalId: parsed.goalId, claimId: parsed.claimId, epistemicState, classificationReason, sourceV1State: parsed.sourceV1State, evidenceItemIds: parsed.evidenceItemIds, evaluatedAt: new Date(parsed.evaluatedAt), verifierId: parsed.verifierId, verifierVersion: parsed.verifierVersion, independent: parsed.independent, complete: parsed.complete, fresh, obligationIds: parsed.obligationIds } });
    if (tx.claim.update) await tx.claim.update({ where: { id: parsed.claimId }, data: { epistemicState, classificationReason, sourceV1State: parsed.sourceV1State } });
    await touchGoal(tx, parsed.goalId, organizationId, workspaceId);
    return verificationFromRow(created);
  });
}

export async function linkGoalClaimEvidence(prisma: PrismaClient, input: Omit<ClaimEvidenceEdge, "id" | "createdAt"> & { id?: string; organizationId: string; workspaceId: string }): Promise<ClaimEvidenceEdge> {
  const { organizationId, workspaceId, ...edgeInput } = input;
  const parsed = parseClaimEvidenceEdge({ ...edgeInput, id: input.id ?? randomUUID() });
  const db = prisma as Db;
  return db.$transaction(async (tx: any) => {
    await scopeGoal(tx, parsed.goalId, organizationId, workspaceId);
    const [claim, evidence] = await Promise.all([
      tx.claim.findUnique({ where: { id: parsed.claimId } }),
      tx.evidenceItem.findUnique({ where: { id: parsed.evidenceItemId } }),
    ]);
    if (!claim || !evidence || claim.goalId !== parsed.goalId || evidence.goalId !== parsed.goalId || claim.organizationId !== organizationId || evidence.organizationId !== organizationId || claim.workspaceId !== workspaceId || evidence.workspaceId !== workspaceId) throw domain("CLAIM_EVIDENCE_SCOPE_MISMATCH", "claim and evidence must share one Goal scope", 409);
    const created = await tx.claimEvidenceEdge.create({ data: { id: parsed.id, organizationId, workspaceId, goalId: parsed.goalId, claimId: parsed.claimId, evidenceItemId: parsed.evidenceItemId, relation: parsed.relation } });
    await touchGoal(tx, parsed.goalId, organizationId, workspaceId);
    return edgeFromRow(created);
  });
}

export interface GoalClaimGraphReadback {
  goalId: string;
  claims: readonly Claim[];
  evidenceItems: readonly EvidenceItem[];
  verifications: readonly Verification[];
  edges: readonly ClaimEvidenceEdge[];
  goalClaimCoverage: GoalClaimCoverageReadback;
}

export type GoalClaimCoverageReadback =
  | { state: "PROJECTED"; goalVersionId: string; goalVersionDigest: string; semanticRevision: number; projection: GoalClaimCoverageProjection }
  | { state: "NOT_PROVEN"; reason: "ACTIVE_GOAL_VERSION_UNAVAILABLE" | "GOAL_CONTRACT_V2_REQUIRED" | "GOAL_VERSION_SCOPE_MISMATCH" | "GOAL_VERSION_CONTRACT_INVALID" | "GOAL_CLAIM_GRAPH_CONTRACT_MISMATCH" | "GOAL_SEMANTIC_REVISION_CHANGED" | "GOAL_CLAIM_COVERAGE_INVALID"; goalVersionId: string | null; goalVersionDigest: string | null; semanticRevision: number | null; projection: null };

function goalVersionDigest(payload: VersionedGoalContractPayload, schemaVersion: number): string {
  return createHash("sha256").update(canonicalGoalVersionBytes(payload, schemaVersion)).digest("hex");
}

function projectionClaimsFromContract(contract: GoalContractPayloadV2, graphClaims: readonly Claim[]): readonly Claim[] | null {
  const claimIds = contract.acceptanceClaims.map(claim => claim.claimId);
  if (new Set(claimIds).size !== claimIds.length) return null;
  const projected: Claim[] = [];
  for (const accepted of contract.acceptanceClaims) {
    const matching = graphClaims.filter(claim => claim.claimKey === accepted.claimId);
    if (matching.length !== 1) return null;
    const claim = matching[0];
    if (claim.proposition !== accepted.proposition
      || canonicalJson(claim.scope) !== canonicalJson(accepted.scope)
      || claim.required !== accepted.required
      || claim.criticality !== accepted.criticality
      || claim.applicability !== accepted.applicability) return null;
    projected.push(claim);
  }
  return projected;
}

export async function readGoalClaimGraph(prisma: PrismaClient, input: { organizationId: string; workspaceId: string; goalId: string; goalVersionId?: string; now?: Date | string | number }): Promise<GoalClaimGraphReadback> {
  const db = prisma as Db;
  const goal = await db.goal?.findUnique?.({ where: { id: input.goalId } });
  if (!goal || goal.organizationId !== input.organizationId || goal.workspaceId !== input.workspaceId) throw domain("GOAL_NOT_FOUND", "goal is outside the requested scope", 404);
  const [claims, evidenceItems, verifications, edges] = await Promise.all([
    db.claim.findMany({ where: { organizationId: input.organizationId, workspaceId: input.workspaceId, goalId: input.goalId }, orderBy: { createdAt: "asc" } }),
    db.evidenceItem.findMany({ where: { organizationId: input.organizationId, workspaceId: input.workspaceId, goalId: input.goalId }, orderBy: { observedAt: "asc" } }),
    db.verification.findMany({ where: { organizationId: input.organizationId, workspaceId: input.workspaceId, goalId: input.goalId }, orderBy: { evaluatedAt: "asc" } }),
    db.claimEvidenceEdge.findMany({ where: { organizationId: input.organizationId, workspaceId: input.workspaceId, goalId: input.goalId }, orderBy: { createdAt: "asc" } }),
  ]);
  const semanticClaims = claims.map(claimFromRow);
  const semanticEvidence = evidenceItems.map(evidenceFromRow);
  const semanticVerifications = verifications.map(verificationFromRow);
  const semanticEdges = edges.map(edgeFromRow);
  let goalClaimCoverage: GoalClaimCoverageReadback;
  try {
    const version = input.goalVersionId
      ? await db.goalVersion?.findUnique?.({ where: { id: input.goalVersionId } })
      : await db.goalVersion?.findFirst?.({ where: { goalId: input.goalId, organizationId: input.organizationId, workspaceId: input.workspaceId, status: "ACTIVE" }, orderBy: { version: "desc" } });
    if (!version) {
      goalClaimCoverage = { state: "NOT_PROVEN", reason: "ACTIVE_GOAL_VERSION_UNAVAILABLE", goalVersionId: null, goalVersionDigest: null, semanticRevision: Number.isSafeInteger(goal.semanticRevision) ? goal.semanticRevision : null, projection: null };
    } else if (version.goalId !== input.goalId || version.organizationId !== input.organizationId || version.workspaceId !== input.workspaceId) {
      goalClaimCoverage = { state: "NOT_PROVEN", reason: "GOAL_VERSION_SCOPE_MISMATCH", goalVersionId: null, goalVersionDigest: null, semanticRevision: Number.isSafeInteger(goal.semanticRevision) ? goal.semanticRevision : null, projection: null };
    } else if (version.contractSchemaVersion !== 2) {
      goalClaimCoverage = { state: "NOT_PROVEN", reason: "GOAL_CONTRACT_V2_REQUIRED", goalVersionId: version.id, goalVersionDigest: typeof version.contractDigest === "string" ? version.contractDigest : null, semanticRevision: Number.isSafeInteger(goal.semanticRevision) ? goal.semanticRevision : null, projection: null };
    } else {
      const contract = parseGoalContractPayloadByVersion(version.contractPayload, version.contractSchemaVersion);
      if (!("proofObligations" in contract)) {
        goalClaimCoverage = { state: "NOT_PROVEN", reason: "GOAL_CONTRACT_V2_REQUIRED", goalVersionId: version.id, goalVersionDigest: typeof version.contractDigest === "string" ? version.contractDigest : null, semanticRevision: Number.isSafeInteger(goal.semanticRevision) ? goal.semanticRevision : null, projection: null };
      } else if (!/^[a-f0-9]{64}$/i.test(version.contractDigest ?? "") || goalVersionDigest(contract, version.contractSchemaVersion) !== version.contractDigest.toLowerCase()) {
        goalClaimCoverage = { state: "NOT_PROVEN", reason: "GOAL_VERSION_CONTRACT_INVALID", goalVersionId: version.id, goalVersionDigest: typeof version.contractDigest === "string" ? version.contractDigest : null, semanticRevision: Number.isSafeInteger(goal.semanticRevision) ? goal.semanticRevision : null, projection: null };
      } else {
        const goalContract = contract as GoalContractPayloadV2;
        const projectionClaims = projectionClaimsFromContract(goalContract, semanticClaims);
        if (!projectionClaims) {
          goalClaimCoverage = { state: "NOT_PROVEN", reason: "GOAL_CLAIM_GRAPH_CONTRACT_MISMATCH", goalVersionId: version.id, goalVersionDigest: version.contractDigest.toLowerCase(), semanticRevision: Number.isSafeInteger(goal.semanticRevision) ? goal.semanticRevision : null, projection: null };
          return { goalId: input.goalId, claims: semanticClaims, evidenceItems: semanticEvidence, verifications: semanticVerifications, edges: semanticEdges, goalClaimCoverage };
        }
        const latestGoal = await db.goal?.findUnique?.({ where: { id: input.goalId } });
        if (!Number.isSafeInteger(goal.semanticRevision) || latestGoal?.semanticRevision !== goal.semanticRevision) {
          goalClaimCoverage = { state: "NOT_PROVEN", reason: "GOAL_SEMANTIC_REVISION_CHANGED", goalVersionId: version.id, goalVersionDigest: version.contractDigest.toLowerCase(), semanticRevision: Number.isSafeInteger(goal.semanticRevision) ? goal.semanticRevision : null, projection: null };
          return { goalId: input.goalId, claims: semanticClaims, evidenceItems: semanticEvidence, verifications: semanticVerifications, edges: semanticEdges, goalClaimCoverage };
        }
        const proofObligations = contract.proofObligations.map(obligation => ({
          ...obligation,
          claimId: semanticClaims.find(claim => claim.id === obligation.claimId)?.id
            ?? semanticClaims.find(claim => claim.claimKey === obligation.claimId)?.id
            ?? obligation.claimId,
        }));
        const projection = projectGoalClaimCoverage({
          claims: projectionClaims,
          evidenceItems: semanticEvidence,
          verifications: semanticVerifications,
          claimEvidenceEdges: semanticEdges,
          proofObligations,
          now: input.now ?? Date.now(),
        });
        goalClaimCoverage = { state: "PROJECTED", goalVersionId: version.id, goalVersionDigest: version.contractDigest.toLowerCase(), semanticRevision: Number.isSafeInteger(goal.semanticRevision) ? goal.semanticRevision : 0, projection };
      }
    }
  } catch {
    goalClaimCoverage = { state: "NOT_PROVEN", reason: "GOAL_CLAIM_COVERAGE_INVALID", goalVersionId: null, goalVersionDigest: null, semanticRevision: Number.isSafeInteger(goal.semanticRevision) ? goal.semanticRevision : null, projection: null };
  }
  return { goalId: input.goalId, claims: semanticClaims, evidenceItems: semanticEvidence, verifications: semanticVerifications, edges: semanticEdges, goalClaimCoverage };
}

function obligationsFromContract(contract: VersionedGoalContractPayload): readonly GoalProofObligation[] {
  if ("proofObligations" in contract) return contract.proofObligations;
  return contract.acceptanceCriteria.map((criterion) => ({
    obligationId: `${criterion.criterionId}:v1`, claimId: criterion.criterionId,
    acceptableEvidenceClasses: ["VERIFICATION", "TEST", "ARTIFACT"], freshnessRequirement: "REQUIRED", independenceRequirement: "REQUIRED", completenessRequirement: criterion.required ? "REQUIRED" : "OPTIONAL",
  }));
}

export interface GoalClosurePersistenceInput {
  organizationId: string;
  workspaceId: string;
  goalId: string;
  goalVersionId?: string;
  authoritySensitiveState?: "RECONCILED" | "UNRECONCILED" | "UNKNOWN";
  freshRealityJoin?: "MATCH" | "MISMATCH" | "UNKNOWN";
  unknownIrreversibleEffect?: boolean;
  humanApprovalRequired?: boolean;
  humanApprovalSatisfied?: boolean;
  declaredLimitations?: readonly string[];
  now?: Date | string | number;
  actorUserId: string;
  /** Transaction-local action authority; never a caller-supplied boolean. */
  closureAuthority: GoalClosureAuthorityInput;
}

export type GoalClosurePersistenceResult = GoalClosureEvaluation & { closureAdmission: CanonicalAdmissionResult };

async function persistGoalClosureInTransaction(tx: any, input: GoalClosurePersistenceInput): Promise<GoalClosurePersistenceResult> {
  await resolveClosureAuthority(tx, input);
  await lockGoalForClosure(tx, input.goalId, input.organizationId, input.workspaceId);
  const goal = await scopeGoal(tx, input.goalId, input.organizationId, input.workspaceId);
  let obligations: readonly GoalProofObligation[] = [];
  if (input.goalVersionId) {
    const version = await tx.goalVersion.findUnique({ where: { id: input.goalVersionId } });
    if (!version || version.goalId !== input.goalId || version.organizationId !== input.organizationId || version.workspaceId !== input.workspaceId) throw domain("GOAL_VERSION_NOT_FOUND", "GoalVersion is outside the Goal scope", 404);
    try { obligations = obligationsFromContract(parseGoalContractPayloadByVersion(version.contractPayload, version.contractSchemaVersion)); } catch { throw domain("GOAL_VERSION_CONTRACT_INVALID", "GoalVersion contract is invalid", 409); }
  }
  const graph = await readGoalClaimGraph(tx, input);
  let resourceBalances: readonly ResourceBalance[] = [];
  if (tx.resourceLedgerEntry?.findMany) {
    const rows = await tx.resourceLedgerEntry.findMany({ where: { organizationId: input.organizationId, workspaceId: input.workspaceId, goalId: input.goalId }, orderBy: { occurredAt: "asc" } });
    try {
      resourceBalances = projectResourceLedger(rows.map((row: any) => parseResourceLedgerEntry({ ...row, occurredAt: row.occurredAt instanceof Date ? row.occurredAt.toISOString() : row.occurredAt })));
    } catch (error) {
      throw domain("RESOURCE_LEDGER_INVARIANT", error instanceof Error ? error.message : "resource ledger invariant rejected", 409);
    }
  }
  // V2 contract claim IDs are stable semantic keys. Durable Claim rows use
  // database IDs, so resolve either form without changing the contract bytes.
  obligations = obligations.map((obligation) => ({
    ...obligation,
    claimId: graph.claims.find((claim) => claim.id === obligation.claimId)?.id
      ?? graph.claims.find((claim) => claim.claimKey === obligation.claimId)?.id
      ?? obligation.claimId,
  }));
  const result = evaluateGoalClosure({ ...graph, ...input, proofObligations: obligations, resourceBalances });
  const closureAdmission = evaluateGoalClosureAdmission({ goalState: goal.status, closureAuthorityValid: true }, result.accepted);
  if (result.accepted && closureAdmission.decision !== "EXECUTABLE") {
    throw domain("GOAL_CLOSURE_ADMISSION_NOT_EXECUTABLE", `closure admission resolved to ${closureAdmission.decision}`, 409);
  }
  if (result.accepted) {
    // The monotonic semanticRevision is the graph CAS token. Every semantic
    // append increments it before its append-only row is committed.
    if (tx.goal?.updateMany && Number.isInteger(goal.semanticRevision)) {
      const updated = await tx.goal.updateMany({
        where: { id: input.goalId, organizationId: input.organizationId, workspaceId: input.workspaceId, status: "ACTIVE", semanticRevision: goal.semanticRevision },
        data: { status: result.disposition, runtimeDisposition: null, semanticRevision: { increment: 1 }, updatedAt: new Date() },
      });
      if (updated.count !== 1) throw domain("GOAL_CLOSURE_STALE_GRAPH", "Goal facts changed while closure was being evaluated", 409);
    } else {
      // The production schema always exposes the monotonic semantic CAS
      // primitive. A legacy fake/adapter without updateMany must not silently
      // turn closure into a timestamp or blind-write race.
      throw domain("GOAL_SEMANTIC_REVISION_UNAVAILABLE", "Goal semanticRevision CAS is required before closure", 409);
    }
    if (tx.auditEvent?.create) await tx.auditEvent.create({ data: { organizationId: input.organizationId, actorUserId: input.actorUserId, action: "GOAL_CLAIM_GRAPH_CLOSED", resourceType: "GOAL", resourceId: input.goalId, metadata: { disposition: result.disposition, evidenceDigest: digest(graph), reasonCodes: result.reasonCodes, limitations: result.limitations } } });
  }
  return { ...result, closureAdmission };
}

export async function evaluateAndPersistGoalClosure(prisma: PrismaClient, input: GoalClosurePersistenceInput): Promise<GoalClosurePersistenceResult> {
  const db = prisma as Db;
  return db.$transaction(async (tx: any) => persistGoalClosureInTransaction(tx, input));
}
