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
  CONTRADICTION_SEARCH_PROOF_VERSION,
  evaluateRequiredContradictionSearches,
  parseContradictionSearchProof,
  requiredContradictionSearchRequirements,
  type ContradictionSearchProof,
  type ContradictionSearchRequirement,
  type RequiredContradictionSearchEvaluation,
  convergeGoalScopedGovernance,
  type GoalScopedClaimGovernanceInput,
  type GoalScopedGovernanceConvergenceProjection,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";

type Db = PrismaClient & Record<string, any>;

export const GOAL_CLAIM_GRAPH_CONTRADICTION_SURFACE_V1 = "cloud.goal-claim-evidence-graph.v1" as const;
export const GOAL_CLAIM_GRAPH_CONTRADICTION_STRATEGY_V1 = "explicit-contradicts-edge-scan.v1" as const;
export const GOAL_CLAIM_GRAPH_CONTRADICTION_EVIDENCE_CLASS_V1 = "CONTRADICTION_SEARCH_PROOF_V1" as const;

const GOAL_CLAIM_GRAPH_CONTRADICTION_VERIFIER_ID = "cloud.goal-claim-evidence.explicit-contradicts-scan.v1";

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
  if (parsed.evidenceClass === GOAL_CLAIM_GRAPH_CONTRADICTION_EVIDENCE_CLASS_V1) {
    throw domain("CONTRADICTION_SEARCH_PROOF_CLOUD_OWNED", "this evidence class is produced only by the Cloud claim-graph scanner", 409);
  }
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
  contradictionSearch: GoalContradictionSearchReadback;
  goalGovernanceConvergence: GoalGovernanceConvergenceReadback;
}

export type GoalGovernanceConvergenceReadback =
  | { state: "PROJECTED"; projection: GoalScopedGovernanceConvergenceProjection }
  | { state: "NOT_PROVEN"; reason: string; projection: null };

export interface GoalContradictionSearchReadback {
  state: "PROJECTED" | "NOT_REQUIRED" | "NOT_PROVEN";
  reason?: string;
  sourceSnapshot: {
    surfaceId: typeof GOAL_CLAIM_GRAPH_CONTRADICTION_SURFACE_V1;
    strategyId: typeof GOAL_CLAIM_GRAPH_CONTRADICTION_STRATEGY_V1;
    revision: string;
    digest: string;
  } | null;
  evaluations: readonly RequiredContradictionSearchEvaluation[];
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

function unprovenGoalGovernanceConvergence(reason: string): GoalGovernanceConvergenceReadback {
  return { state: "NOT_PROVEN", reason, projection: null };
}

function goalClaimGraphContradictionSource(input: {
  goalId: string;
  goalVersionId: string;
  goalVersionDigest: string;
  claims: readonly Claim[];
  evidenceItems: readonly EvidenceItem[];
  verifications: readonly Verification[];
  edges: readonly ClaimEvidenceEdge[];
}): NonNullable<GoalContradictionSearchReadback["sourceSnapshot"]> {
  const sourceDigest = digest({
    surfaceId: GOAL_CLAIM_GRAPH_CONTRADICTION_SURFACE_V1,
    strategyId: GOAL_CLAIM_GRAPH_CONTRADICTION_STRATEGY_V1,
    goalId: input.goalId,
    goalVersionId: input.goalVersionId,
    goalVersionDigest: input.goalVersionDigest.toLowerCase(),
    claims: [...input.claims].sort((left, right) => left.id.localeCompare(right.id)),
    evidenceItems: input.evidenceItems
      .filter((evidence) => evidence.evidenceClass !== GOAL_CLAIM_GRAPH_CONTRADICTION_EVIDENCE_CLASS_V1)
      .sort((left, right) => left.id.localeCompare(right.id)),
    verifications: [...input.verifications].sort((left, right) => left.id.localeCompare(right.id)),
    edges: [...input.edges].sort((left, right) => left.id.localeCompare(right.id)),
  });
  return {
    surfaceId: GOAL_CLAIM_GRAPH_CONTRADICTION_SURFACE_V1,
    strategyId: GOAL_CLAIM_GRAPH_CONTRADICTION_STRATEGY_V1,
    revision: `goal-claim-graph-v1-${sourceDigest}`,
    digest: sourceDigest,
  };
}

function normalizeContradictionSearchRequirements(
  contract: GoalContractPayloadV2,
  claims: readonly Claim[],
): { requirements: ContradictionSearchRequirement[]; unresolvedRequirementIds: Set<string> } {
  const unresolvedRequirementIds = new Set<string>();
  const requirements = requiredContradictionSearchRequirements(contract).map((requirement) => {
    const matches = claims.filter((claim) => claim.id === requirement.claimId || claim.claimKey === requirement.claimId);
    if (matches.length !== 1) {
      unresolvedRequirementIds.add(requirement.requirementId);
      return requirement;
    }
    return { ...requirement, claimId: matches[0].id };
  });
  return { requirements, unresolvedRequirementIds };
}

function rawContradictionProof(evidence: EvidenceItem): unknown {
  return evidence.provenance.contradictionSearchProof;
}

function contradictionProofsForCurrentGraph(input: {
  evidenceItems: readonly EvidenceItem[];
  requirements: readonly ContradictionSearchRequirement[];
  sourceSnapshot: NonNullable<GoalContradictionSearchReadback["sourceSnapshot"]>;
}): unknown[] {
  const proofEvidence = input.evidenceItems.filter((evidence) => evidence.evidenceClass === GOAL_CLAIM_GRAPH_CONTRADICTION_EVIDENCE_CLASS_V1);
  if (proofEvidence.some((evidence) => !parseContradictionSearchProof(rawContradictionProof(evidence)))) {
    // A malformed reserved proof record makes the projection fail closed.
    return [null];
  }

  const parsed = proofEvidence
    .map((evidence) => parseContradictionSearchProof(rawContradictionProof(evidence)))
    .filter((proof): proof is ContradictionSearchProof => Boolean(proof))
    .filter((proof) => proof.surfaceId === GOAL_CLAIM_GRAPH_CONTRADICTION_SURFACE_V1
      && proof.strategyId === GOAL_CLAIM_GRAPH_CONTRADICTION_STRATEGY_V1
      && proof.verifierId === GOAL_CLAIM_GRAPH_CONTRADICTION_VERIFIER_ID);

  return input.requirements.flatMap((requirement) => {
    const matches = parsed.filter((proof) => proof.requirementId === requirement.requirementId);
    const current = matches.filter((proof) => proof.sourceRevision === input.sourceSnapshot.revision
      && proof.sourceDigest === input.sourceSnapshot.digest);
    if (current.length > 0) return current;
    const latestStale = matches.sort((left, right) => Date.parse(right.executedAt) - Date.parse(left.executedAt)).slice(0, 1);
    return latestStale;
  });
}

function projectGoalContradictionSearch(input: {
  contract: GoalContractPayloadV2;
  goalId: string;
  goalVersionId: string;
  goalVersionDigest: string;
  claims: readonly Claim[];
  evidenceItems: readonly EvidenceItem[];
  verifications: readonly Verification[];
  edges: readonly ClaimEvidenceEdge[];
  now: number;
}): GoalContradictionSearchReadback {
  const { requirements, unresolvedRequirementIds } = normalizeContradictionSearchRequirements(input.contract, input.claims);
  const sourceSnapshot = goalClaimGraphContradictionSource(input);
  if (requirements.length === 0) return { state: "NOT_REQUIRED", sourceSnapshot, evaluations: [] };
  const resolvableRequirements = requirements.filter((requirement) => !unresolvedRequirementIds.has(requirement.requirementId));
  const contradictionEvidenceBindings = input.edges
    .filter((edge) => edge.relation === "CONTRADICTS")
    .map((edge) => ({ evidenceId: edge.evidenceItemId, claimId: edge.claimId, relation: "CONTRADICTS" as const }));
  const evaluated = evaluateRequiredContradictionSearches({
    requirements: resolvableRequirements,
    proofs: contradictionProofsForCurrentGraph({ evidenceItems: input.evidenceItems, requirements: resolvableRequirements, sourceSnapshot }),
    source: sourceSnapshot,
    contradictionEvidenceBindings,
    now: input.now,
  });
  const evaluatedByRequirement = new Map(evaluated.map((evaluation) => [evaluation.requirement.requirementId, evaluation]));
  const evaluations = requirements.map((requirement) => unresolvedRequirementIds.has(requirement.requirementId)
    ? { requirement, state: "NOT_PROVEN" as const, reason: "REQUIRED_PROOF_MISSING" as const, proof: null }
    : evaluatedByRequirement.get(requirement.requirementId)!);
  return {
    state: unresolvedRequirementIds.size > 0 ? "NOT_PROVEN" : "PROJECTED",
    ...(unresolvedRequirementIds.size > 0 ? { reason: "GOAL_CLAIM_GRAPH_CONTRACT_MISMATCH" } : {}),
    sourceSnapshot,
    evaluations,
  };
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
  let contradictionSearch: GoalContradictionSearchReadback = {
    state: "NOT_PROVEN",
    reason: "ACTIVE_GOAL_VERSION_UNAVAILABLE",
    sourceSnapshot: null,
    evaluations: [],
  };
  let goalGovernanceConvergence: GoalGovernanceConvergenceReadback = unprovenGoalGovernanceConvergence("ACTIVE_GOAL_VERSION_UNAVAILABLE");
  try {
    const version = input.goalVersionId
      ? await db.goalVersion?.findUnique?.({ where: { id: input.goalVersionId } })
      : await db.goalVersion?.findFirst?.({ where: { goalId: input.goalId, organizationId: input.organizationId, workspaceId: input.workspaceId, status: "ACTIVE" }, orderBy: { version: "desc" } });
    if (!version) {
      goalClaimCoverage = { state: "NOT_PROVEN", reason: "ACTIVE_GOAL_VERSION_UNAVAILABLE", goalVersionId: null, goalVersionDigest: null, semanticRevision: Number.isSafeInteger(goal.semanticRevision) ? goal.semanticRevision : null, projection: null };
      goalGovernanceConvergence = unprovenGoalGovernanceConvergence("ACTIVE_GOAL_VERSION_UNAVAILABLE");
    } else if (version.goalId !== input.goalId || version.organizationId !== input.organizationId || version.workspaceId !== input.workspaceId) {
      goalClaimCoverage = { state: "NOT_PROVEN", reason: "GOAL_VERSION_SCOPE_MISMATCH", goalVersionId: null, goalVersionDigest: null, semanticRevision: Number.isSafeInteger(goal.semanticRevision) ? goal.semanticRevision : null, projection: null };
      goalGovernanceConvergence = unprovenGoalGovernanceConvergence("GOAL_VERSION_SCOPE_MISMATCH");
    } else if (version.contractSchemaVersion !== 2) {
      goalClaimCoverage = { state: "NOT_PROVEN", reason: "GOAL_CONTRACT_V2_REQUIRED", goalVersionId: version.id, goalVersionDigest: typeof version.contractDigest === "string" ? version.contractDigest : null, semanticRevision: Number.isSafeInteger(goal.semanticRevision) ? goal.semanticRevision : null, projection: null };
      goalGovernanceConvergence = unprovenGoalGovernanceConvergence("GOAL_CONTRACT_V2_REQUIRED");
    } else {
      const contract = parseGoalContractPayloadByVersion(version.contractPayload, version.contractSchemaVersion);
      if (!("proofObligations" in contract)) {
        goalClaimCoverage = { state: "NOT_PROVEN", reason: "GOAL_CONTRACT_V2_REQUIRED", goalVersionId: version.id, goalVersionDigest: typeof version.contractDigest === "string" ? version.contractDigest : null, semanticRevision: Number.isSafeInteger(goal.semanticRevision) ? goal.semanticRevision : null, projection: null };
        goalGovernanceConvergence = unprovenGoalGovernanceConvergence("GOAL_CONTRACT_V2_REQUIRED");
      } else if (!/^[a-f0-9]{64}$/i.test(version.contractDigest ?? "") || goalVersionDigest(contract, version.contractSchemaVersion) !== version.contractDigest.toLowerCase()) {
        goalClaimCoverage = { state: "NOT_PROVEN", reason: "GOAL_VERSION_CONTRACT_INVALID", goalVersionId: version.id, goalVersionDigest: typeof version.contractDigest === "string" ? version.contractDigest : null, semanticRevision: Number.isSafeInteger(goal.semanticRevision) ? goal.semanticRevision : null, projection: null };
        goalGovernanceConvergence = unprovenGoalGovernanceConvergence("GOAL_VERSION_CONTRACT_INVALID");
      } else {
        const goalContract = contract as GoalContractPayloadV2;
        const projectionClaims = projectionClaimsFromContract(goalContract, semanticClaims);
        if (!projectionClaims) {
          goalClaimCoverage = { state: "NOT_PROVEN", reason: "GOAL_CLAIM_GRAPH_CONTRACT_MISMATCH", goalVersionId: version.id, goalVersionDigest: version.contractDigest.toLowerCase(), semanticRevision: Number.isSafeInteger(goal.semanticRevision) ? goal.semanticRevision : null, projection: null };
          contradictionSearch = { state: "NOT_PROVEN", reason: "GOAL_CLAIM_GRAPH_CONTRACT_MISMATCH", sourceSnapshot: null, evaluations: [] };
          goalGovernanceConvergence = unprovenGoalGovernanceConvergence("GOAL_CLAIM_GRAPH_CONTRACT_MISMATCH");
          return { goalId: input.goalId, claims: semanticClaims, evidenceItems: semanticEvidence, verifications: semanticVerifications, edges: semanticEdges, goalClaimCoverage, contradictionSearch, goalGovernanceConvergence };
        }
        const latestGoal = await db.goal?.findUnique?.({ where: { id: input.goalId } });
        if (!Number.isSafeInteger(goal.semanticRevision) || latestGoal?.semanticRevision !== goal.semanticRevision) {
          goalClaimCoverage = { state: "NOT_PROVEN", reason: "GOAL_SEMANTIC_REVISION_CHANGED", goalVersionId: version.id, goalVersionDigest: version.contractDigest.toLowerCase(), semanticRevision: Number.isSafeInteger(goal.semanticRevision) ? goal.semanticRevision : null, projection: null };
          contradictionSearch = { state: "NOT_PROVEN", reason: "GOAL_SEMANTIC_REVISION_CHANGED", sourceSnapshot: null, evaluations: [] };
          goalGovernanceConvergence = unprovenGoalGovernanceConvergence("GOAL_SEMANTIC_REVISION_CHANGED");
          return { goalId: input.goalId, claims: semanticClaims, evidenceItems: semanticEvidence, verifications: semanticVerifications, edges: semanticEdges, goalClaimCoverage, contradictionSearch, goalGovernanceConvergence };
        }
        try {
          contradictionSearch = projectGoalContradictionSearch({
            contract: goalContract,
            goalId: input.goalId,
            goalVersionId: version.id,
            goalVersionDigest: version.contractDigest.toLowerCase(),
            claims: semanticClaims,
            evidenceItems: semanticEvidence,
            verifications: semanticVerifications,
            edges: semanticEdges,
            now: typeof input.now === "number" ? input.now : input.now instanceof Date ? input.now.getTime() : input.now ? Date.parse(input.now) : Date.now(),
          });
        } catch {
          contradictionSearch = { state: "NOT_PROVEN", reason: "CONTRADICTION_SEARCH_PROJECTION_INVALID", sourceSnapshot: null, evaluations: [] };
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
        const governanceClaims: GoalScopedClaimGovernanceInput[] = goalContract.acceptanceClaims.map((accepted) => {
          const claim = projectionClaims.find((candidate) => candidate.claimKey === accepted.claimId)!;
          return {
            claimId: claim.id,
            required: accepted.required,
            criticality: accepted.criticality,
            applicability: accepted.applicability,
            // Cloud does not currently persist or read back strict per-claim
            // EngineeringRealityGovernance evidence. Keep that absence explicit
            // instead of deriving PROVEN from the generic Goal evidence graph.
            governance: null,
            // Evidence applicability is a separate dependency-aware feed and
            // is not inferred from Goal claim coverage.
            evidenceApplicability: null,
          };
        });
        const requiredSearches = normalizeContradictionSearchRequirements(goalContract, semanticClaims).requirements;
        const convergence = convergeGoalScopedGovernance({
          goalId: input.goalId,
          goalVersionId: version.id,
          goalVersionDigest: version.contractDigest.toLowerCase(),
          semanticRevision: goal.semanticRevision,
          claims: governanceClaims,
          coverage: projection,
          requiredContradictionSearches: requiredSearches,
          contradictionSearchEvaluations: contradictionSearch.evaluations,
        });
        goalGovernanceConvergence = { state: "PROJECTED", projection: convergence };
      }
    }
  } catch {
    goalClaimCoverage = { state: "NOT_PROVEN", reason: "GOAL_CLAIM_COVERAGE_INVALID", goalVersionId: null, goalVersionDigest: null, semanticRevision: Number.isSafeInteger(goal.semanticRevision) ? goal.semanticRevision : null, projection: null };
    contradictionSearch = { state: "NOT_PROVEN", reason: "GOAL_CLAIM_GRAPH_READBACK_INVALID", sourceSnapshot: null, evaluations: [] };
    goalGovernanceConvergence = unprovenGoalGovernanceConvergence("GOAL_CLAIM_GRAPH_READBACK_INVALID");
  }
  return { goalId: input.goalId, claims: semanticClaims, evidenceItems: semanticEvidence, verifications: semanticVerifications, edges: semanticEdges, goalClaimCoverage, contradictionSearch, goalGovernanceConvergence };
}

export interface ExecuteGoalClaimGraphContradictionSearchesInput {
  organizationId: string;
  workspaceId: string;
  goalId: string;
  now?: Date | string | number;
}

/**
 * Executes the bounded Cloud search surface: existing explicit CONTRADICTS
 * edges in the exact active Goal claim/evidence graph. The returned negative
 * result never asserts that contradictions do not exist outside this surface.
 */
export async function scanGoalClaimGraphContradictions(
  prisma: PrismaClient,
  input: ExecuteGoalClaimGraphContradictionSearchesInput,
): Promise<GoalClaimGraphReadback> {
  const db = prisma as Db;
  const nowMs = input.now instanceof Date
    ? input.now.getTime()
    : typeof input.now === "number"
      ? input.now
      : input.now
        ? Date.parse(input.now)
        : Date.now();
  if (!Number.isFinite(nowMs)) throw domain("CONTRADICTION_SEARCH_TIME_INVALID", "contradiction search time is invalid", 400);
  const executedAt = new Date(nowMs).toISOString();

  await db.$transaction(async (tx: any) => {
    const goal = await tx.goal?.findUnique?.({ where: { id: input.goalId } });
    if (!goal || goal.organizationId !== input.organizationId || goal.workspaceId !== input.workspaceId) {
      throw domain("GOAL_NOT_FOUND", "goal is outside the requested scope", 404);
    }
    if (goal.status !== "ACTIVE") throw domain("GOAL_NOT_ACTIVE", "contradiction proofs can only be recorded for an ACTIVE Goal", 409);

    const version = await tx.goalVersion?.findFirst?.({
      where: { goalId: input.goalId, organizationId: input.organizationId, workspaceId: input.workspaceId, status: "ACTIVE" },
      orderBy: { version: "desc" },
    });
    if (!version || version.contractSchemaVersion !== 2) {
      throw domain("GOAL_CONTRACT_V2_REQUIRED", "an active GoalContractV2 is required for contradiction search", 409);
    }
    let contract: VersionedGoalContractPayload;
    try {
      contract = parseGoalContractPayloadByVersion(version.contractPayload, version.contractSchemaVersion);
    } catch {
      throw domain("GOAL_VERSION_CONTRACT_INVALID", "the active GoalContractV2 is invalid", 409);
    }
    if (!("proofObligations" in contract)
      || !/^[a-f0-9]{64}$/i.test(version.contractDigest ?? "")
      || goalVersionDigest(contract, version.contractSchemaVersion) !== version.contractDigest.toLowerCase()) {
      throw domain("GOAL_VERSION_CONTRACT_INVALID", "the active GoalContractV2 digest is invalid", 409);
    }
    const goalContract = contract as GoalContractPayloadV2;
    const [claimRows, evidenceRows, verificationRows, edgeRows] = await Promise.all([
      tx.claim.findMany({ where: { organizationId: input.organizationId, workspaceId: input.workspaceId, goalId: input.goalId }, orderBy: { createdAt: "asc" } }),
      tx.evidenceItem.findMany({ where: { organizationId: input.organizationId, workspaceId: input.workspaceId, goalId: input.goalId }, orderBy: { observedAt: "asc" } }),
      tx.verification.findMany({ where: { organizationId: input.organizationId, workspaceId: input.workspaceId, goalId: input.goalId }, orderBy: { evaluatedAt: "asc" } }),
      tx.claimEvidenceEdge.findMany({ where: { organizationId: input.organizationId, workspaceId: input.workspaceId, goalId: input.goalId }, orderBy: { createdAt: "asc" } }),
    ]);
    const claims: Claim[] = claimRows.map((row: any) => claimFromRow(row));
    const evidenceItems: EvidenceItem[] = evidenceRows.map((row: any) => evidenceFromRow(row));
    const verifications: Verification[] = verificationRows.map((row: any) => verificationFromRow(row));
    const edges: ClaimEvidenceEdge[] = edgeRows.map((row: any) => edgeFromRow(row));
    if (!projectionClaimsFromContract(goalContract, claims)) return;

    const { requirements, unresolvedRequirementIds } = normalizeContradictionSearchRequirements(goalContract, claims);
    if (requirements.length === 0 || evidenceItems.some((evidence) =>
      evidence.evidenceClass === GOAL_CLAIM_GRAPH_CONTRADICTION_EVIDENCE_CLASS_V1
      && !parseContradictionSearchProof(rawContradictionProof(evidence)),
    )) return;

    const sourceSnapshot = goalClaimGraphContradictionSource({
      goalId: input.goalId,
      goalVersionId: version.id,
      goalVersionDigest: version.contractDigest.toLowerCase(),
      claims,
      evidenceItems,
      verifications,
      edges,
    });
    const evidenceIds = new Set(evidenceItems.map((evidence) => evidence.id));
    let createdProof = false;
    for (const requirement of requirements) {
      if (unresolvedRequirementIds.has(requirement.requirementId)
        || requirement.surfaceId !== GOAL_CLAIM_GRAPH_CONTRADICTION_SURFACE_V1
        || requirement.strategyId !== GOAL_CLAIM_GRAPH_CONTRADICTION_STRATEGY_V1) continue;
      const existingCurrent = evidenceItems
        .filter((evidence) => evidence.evidenceClass === GOAL_CLAIM_GRAPH_CONTRADICTION_EVIDENCE_CLASS_V1)
        .map((evidence) => parseContradictionSearchProof(rawContradictionProof(evidence)))
        .filter((proof): proof is ContradictionSearchProof => Boolean(proof))
        .filter((proof) => proof.requirementId === requirement.requirementId
          && proof.surfaceId === GOAL_CLAIM_GRAPH_CONTRADICTION_SURFACE_V1
          && proof.strategyId === GOAL_CLAIM_GRAPH_CONTRADICTION_STRATEGY_V1
          && proof.verifierId === GOAL_CLAIM_GRAPH_CONTRADICTION_VERIFIER_ID
          && proof.sourceRevision === sourceSnapshot.revision
          && proof.sourceDigest === sourceSnapshot.digest);
      if (existingCurrent.length > 0) continue;

      const contradictionEvidenceIds = [...new Set(edges
        .filter((edge) => edge.claimId === requirement.claimId
          && edge.relation === "CONTRADICTS"
          && evidenceIds.has(edge.evidenceItemId))
        .map((edge) => edge.evidenceItemId))].sort();
      const proof: ContradictionSearchProof = {
        contractVersion: CONTRADICTION_SEARCH_PROOF_VERSION,
        proofId: randomUUID(),
        requirementId: requirement.requirementId,
        claimId: requirement.claimId,
        surfaceId: GOAL_CLAIM_GRAPH_CONTRADICTION_SURFACE_V1,
        strategyId: GOAL_CLAIM_GRAPH_CONTRADICTION_STRATEGY_V1,
        sourceRevision: sourceSnapshot.revision,
        sourceDigest: sourceSnapshot.digest,
        executedAt,
        verifierId: GOAL_CLAIM_GRAPH_CONTRADICTION_VERIFIER_ID,
        result: contradictionEvidenceIds.length > 0
          ? "FOUND_CONTRADICTION"
          : "NO_CONTRADICTION_FOUND_WITHIN_DECLARED_SURFACE",
        contradictionEvidenceIds,
      };
      await tx.evidenceItem.create({
        data: {
          id: randomUUID(),
          organizationId: input.organizationId,
          workspaceId: input.workspaceId,
          goalId: input.goalId,
          evidenceClass: GOAL_CLAIM_GRAPH_CONTRADICTION_EVIDENCE_CLASS_V1,
          payloadDigest: digest(proof),
          observedAt: new Date(executedAt),
          freshnessExpiresAt: null,
          provenance: { kind: GOAL_CLAIM_GRAPH_CONTRADICTION_EVIDENCE_CLASS_V1, contradictionSearchProof: proof },
          scope: { goalVersionId: version.id, claimId: requirement.claimId, requirementId: requirement.requirementId, sourceDigest: sourceSnapshot.digest },
          sourceRef: null,
          artifactRefs: [],
        },
      });
      createdProof = true;
    }
    if (createdProof) await touchGoal(tx, input.goalId, input.organizationId, input.workspaceId);
  }, { isolationLevel: "Serializable" });

  return readGoalClaimGraph(db, { organizationId: input.organizationId, workspaceId: input.workspaceId, goalId: input.goalId, now: nowMs });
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
