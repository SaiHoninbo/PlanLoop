import { createHash, randomUUID } from "node:crypto";
import { readCandidateIntegrityEvidenceApplicability } from "./candidateIntegrityEvidenceService.js";
import { CANDIDATE_INTEGRITY_EVIDENCE_CLASS_V1, CANDIDATE_INTEGRITY_VERIFIER_V1, type CandidateIntegrityApprovedRuntimeV1 } from "@planloop/shared-contracts";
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
  ENGINEERING_EVIDENCE_DEPENDENCY_ATTESTATION_V1_KEY,
  createEngineeringEvidenceDependencyAttestationV1,
  parseEngineeringEvidenceDependencyAttestationV1,
  evaluateEngineeringEvidenceApplicability,
  type EngineeringEvidenceDependencyAttestationV1,
  type EngineeringEvidenceApplicabilityResult,
  readGoalExecutableVerifierBindingsV1,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import { readAuthoritativeGoalRepoBindingInTransaction } from "./goalBindingService.js";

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
  if (parsed.evidenceClass === CANDIDATE_INTEGRITY_EVIDENCE_CLASS_V1 || parsed.provenance.kind === CANDIDATE_INTEGRITY_EVIDENCE_CLASS_V1) {
    throw domain("CANDIDATE_INTEGRITY_EVIDENCE_CLOUD_OWNED", "candidate integrity evidence requires the validated producer", 409);
  }
  if (parsed.evidenceClass === GOAL_CLAIM_GRAPH_CONTRADICTION_EVIDENCE_CLASS_V1) {
    throw domain("CONTRADICTION_SEARCH_PROOF_CLOUD_OWNED", "this evidence class is produced only by the Cloud claim-graph scanner", 409);
  }
  if (Object.prototype.hasOwnProperty.call(parsed.provenance, ENGINEERING_EVIDENCE_DEPENDENCY_ATTESTATION_V1_KEY)) {
    throw domain("EVIDENCE_DEPENDENCY_ATTESTATION_CLOUD_OWNED", "dependency attestations require a validated producer path", 409);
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
    const { contract } = await readActiveGoalContractV2(tx, { goalId: parsed.goalId, organizationId, workspaceId });
    const claim = await tx.claim.findUnique({ where: { id: parsed.claimId } });
    if (!claim || claim.goalId !== parsed.goalId || claim.organizationId !== organizationId || claim.workspaceId !== workspaceId) throw domain("CLAIM_NOT_FOUND", "claim is outside the Goal scope", 404);
    if (!tx.claim?.findMany) throw domain("GOAL_CLAIM_GRAPH_CONTRACT_MISMATCH", "persisted claims are required to resolve the active acceptance identity", 409);
    const graphClaimRows = await tx.claim.findMany({ where: { goalId: parsed.goalId, organizationId, workspaceId }, orderBy: { createdAt: "asc" } });
    const authoritativeClaims = projectionClaimsFromContract(contract, graphClaimRows.map(claimFromRow));
    if (!authoritativeClaims) throw domain("GOAL_CLAIM_GRAPH_CONTRACT_MISMATCH", "persisted claims do not exactly project the active GoalContractV2", 409);
    const authoritativeMatches = authoritativeClaims.filter(candidate => candidate.id === claim.id);
    if (authoritativeMatches.length !== 1) throw domain("GOAL_CLAIM_GRAPH_CONTRACT_MISMATCH", "verification claim does not uniquely resolve from the active GoalContractV2", 409);
    const authoritativeClaim = authoritativeMatches[0];

    if (new Set(parsed.obligationIds).size !== parsed.obligationIds.length) {
      throw domain("VERIFICATION_OBLIGATION_BINDING_INVALID", "verification obligation IDs must be unique", 409);
    }
    for (const obligationId of parsed.obligationIds) {
      const obligations = contract.proofObligations.filter(candidate => candidate.obligationId === obligationId);
      if (obligations.length !== 1) throw domain("VERIFICATION_OBLIGATION_BINDING_INVALID", "verification obligation does not resolve uniquely from the active GoalContractV2", 409);
      const obligationClaimMatches = authoritativeClaims.filter(candidate => candidate.id === obligations[0].claimId || candidate.claimKey === obligations[0].claimId);
      if (obligationClaimMatches.length !== 1 || obligationClaimMatches[0].id !== authoritativeClaim.id) {
        throw domain("VERIFICATION_OBLIGATION_CLAIM_MISMATCH", "verification obligation is not bound to the exact authoritative claim", 409);
      }
    }

    let executableVerifierBindings: ReturnType<typeof readGoalExecutableVerifierBindingsV1>;
    try {
      executableVerifierBindings = readGoalExecutableVerifierBindingsV1(contract);
    } catch {
      throw domain("GOAL_VERSION_CONTRACT_INVALID", "active GoalVersion executable verifier bindings are invalid", 409);
    }
    const bindingsByObligation = new Map(executableVerifierBindings?.bindings.map(binding => [binding.obligationId, binding]) ?? []);
    for (const obligationId of parsed.obligationIds) {
      const binding = bindingsByObligation.get(obligationId);
      if (binding && (parsed.verifierId !== binding.verification.verifierId || parsed.verifierVersion !== binding.verification.verifierVersion)) {
        throw domain("VERIFICATION_VERIFIER_BINDING_MISMATCH", "verification verifier identity does not match the active GoalContractV2 binding", 409);
      }
    }

    const evidenceRows = parsed.evidenceItemIds.length === 0 || !tx.evidenceItem?.findMany ? [] : await tx.evidenceItem.findMany({ where: { id: { in: [...parsed.evidenceItemIds] }, goalId: parsed.goalId, organizationId, workspaceId } });
    if (evidenceRows.length !== new Set(parsed.evidenceItemIds).size) throw domain("EVIDENCE_NOT_FOUND", "verification references evidence outside the Goal scope", 404);
    if (evidenceRows.some((row: any) => canonicalJson(evidenceFromRow(row).scope) !== canonicalJson(authoritativeClaim.scope))) {
      throw domain("VERIFICATION_SUBJECT_SCOPE_MISMATCH", "verification evidence scope must exactly match its active acceptance claim subject", 409);
    }
    if (parsed.verifierId === CANDIDATE_INTEGRITY_VERIFIER_V1.verifierId) throw domain("CANDIDATE_INTEGRITY_VERIFICATION_CLOUD_OWNED", "the reserved candidate verifier tuple can only be issued by its validated producer", 409);
    if (evidenceRows.some((row: any) => row.evidenceClass === CANDIDATE_INTEGRITY_EVIDENCE_CLASS_V1)) throw domain("CANDIDATE_INTEGRITY_VERIFICATION_CLOUD_OWNED", "integrity verification is bound by the producer", 409);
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
    if (evidence.evidenceClass === CANDIDATE_INTEGRITY_EVIDENCE_CLASS_V1) throw domain("CANDIDATE_INTEGRITY_EDGE_CLOUD_OWNED", "integrity evidence links are bound by the producer", 409);
    const { contract } = await readActiveGoalContractV2(tx, { goalId: parsed.goalId, organizationId, workspaceId });
    const graphClaimRows = await tx.claim.findMany({ where: { goalId: parsed.goalId, organizationId, workspaceId }, orderBy: { createdAt: "asc" } });
    const authoritativeClaims = projectionClaimsFromContract(contract, graphClaimRows.map(claimFromRow));
    const authoritativeClaim = authoritativeClaims?.find(candidate => candidate.id === claim.id);
    if (!authoritativeClaim) throw domain("GOAL_CLAIM_GRAPH_CONTRACT_MISMATCH", "claim does not uniquely resolve from the active GoalContractV2", 409);
    if (canonicalJson(evidenceFromRow(evidence).scope) !== canonicalJson(authoritativeClaim.scope)) {
      throw domain("CLAIM_EVIDENCE_SUBJECT_SCOPE_MISMATCH", "evidence scope must exactly match its active acceptance claim subject", 409);
    }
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
  evidenceDependencyApplicability: readonly GoalEvidenceDependencyApplicabilityReadback[];
  claimEvidenceApplicability: readonly GoalClaimEvidenceApplicabilityReadback[];
}

export interface GoalEvidenceDependencyApplicabilityReadback extends EngineeringEvidenceApplicabilityResult {
  evidenceId: string;
  attestation: EngineeringEvidenceDependencyAttestationV1 | null;
}

export interface GoalClaimEvidenceApplicabilityReadback extends EngineeringEvidenceApplicabilityResult {
  claimId: string;
  evidenceIds: readonly string[];
  obligationIds: readonly string[];
}

function claimDependencyResult(claimId: string, evidenceIds: readonly string[], obligationIds: readonly string[], applicability: EngineeringEvidenceApplicabilityResult["applicability"], reasons: readonly string[]): GoalClaimEvidenceApplicabilityReadback {
  const core = { applicability, reasons: [...new Set(reasons)].sort() };
  return { claimId, evidenceIds: [...evidenceIds].sort(), obligationIds: [...obligationIds].sort(), ...core, contentDigest: digest(core) };
}

/** Consume only evidence correlated by the existing verifier/obligation graph.
 * A reusable contradiction search is not a substitute for a required TEST. */
function projectClaimEvidenceApplicability(input: {
  claims: readonly Claim[];
  obligations: readonly GoalProofObligation[];
  verifications: readonly Verification[];
  evidenceItems: readonly EvidenceItem[];
  coverage: GoalClaimCoverageProjection;
  dependencies: readonly GoalEvidenceDependencyApplicabilityReadback[];
}): GoalClaimEvidenceApplicabilityReadback[] {
  return input.claims.map(claim => {
    const obligations = input.obligations.filter(obligation => obligation.claimId === claim.id);
    const obligationIds = obligations.map(obligation => obligation.obligationId);
    const verifications = input.verifications.filter(verification => verification.claimId === claim.id)
      .sort((left, right) => Date.parse(right.evaluatedAt) - Date.parse(left.evaluatedAt));
    const latest = verifications[0];
    const evidenceIds = latest?.evidenceItemIds ?? [];
    const latestEvidenceIds = latest
      ? verifications.filter(verification => verification.evaluatedAt === latest.evaluatedAt).flatMap(verification => verification.evidenceItemIds)
      : [];
    const unproven = (reason: string) => claimDependencyResult(claim.id, evidenceIds, obligationIds, "NOT_PROVEN", [reason]);
    if (latest && latestEvidenceIds.length > 0) {
      if (latestEvidenceIds.some(id => input.evidenceItems.filter(evidence => evidence.id === id).length !== 1)) return unproven("PROOF_EVIDENCE_CORRELATION_INVALID");
      const proofEvidence = [...new Set(latestEvidenceIds)].map(id => input.evidenceItems.find(evidence => evidence.id === id)!);
      if (proofEvidence.some(evidence => canonicalJson(evidence.scope) !== canonicalJson(claim.scope))) {
        return claimDependencyResult(claim.id, evidenceIds, obligationIds, "INAPPLICABLE", ["PROOF_EVIDENCE_SUBJECT_SCOPE_MISMATCH"]);
      }
    }
    if (!obligations.length) return unproven("PROOF_OBLIGATION_CORRELATION_MISSING");
    if (!latest || evidenceIds.length === 0) return unproven("REQUIRED_PROOF_EVIDENCE_MISSING");
    if (verifications.filter(verification => verification.evaluatedAt === latest.evaluatedAt).length !== 1) return unproven("PROOF_VERIFICATION_CORRELATION_AMBIGUOUS");
    if (new Set(evidenceIds).size !== evidenceIds.length) return unproven("PROOF_EVIDENCE_CORRELATION_INVALID");
    if (latest.epistemicState !== "SUPPORTED" || obligations.some(obligation => input.coverage.unresolvedObligationIds.includes(obligation.obligationId))) return unproven("REQUIRED_PROOF_OBLIGATION_NOT_PROVEN");
    const results = evidenceIds.map(id => input.dependencies.filter(result => result.evidenceId === id));
    if (results.some(matches => matches.length !== 1)) return unproven("PROOF_EVIDENCE_DEPENDENCY_FEED_MISSING");
    const matched = results.map(matches => matches[0]);
    if (matched.some(result => result.applicability === "NOT_PROVEN")) return unproven("REQUIRED_PROOF_EVIDENCE_DEPENDENCY_NOT_PROVEN");
    const inapplicable = matched.filter(result => result.applicability === "INAPPLICABLE");
    if (inapplicable.length) return claimDependencyResult(claim.id, evidenceIds, obligationIds, "INAPPLICABLE", inapplicable.flatMap(result => result.reasons));
    const stale = matched.filter(result => result.applicability === "STALE");
    if (stale.length) return claimDependencyResult(claim.id, evidenceIds, obligationIds, "STALE", stale.flatMap(result => result.reasons));
    return claimDependencyResult(claim.id, evidenceIds, obligationIds, "REUSABLE", ["EXACT_PROOF_EVIDENCE_DEPENDENCIES_MATCH"]);
  });
}

interface GoalEvidenceContextSelector {
  organizationId: string;
  workspaceId: string;
  goalId: string;
  /** Selects existing authority; no caller-supplied dependency values. */
  sessionId?: string;
  /** Injected by the authenticated route, never accepted from its body. */
  actorMembershipId?: string;
}

interface VerifiedGoalEvidenceContext {
  goalVersionId: string;
  repositoryBindingId: string;
}

function attestGraphProof(input: GoalEvidenceContextSelector, context: VerifiedGoalEvidenceContext, evidenceId: string, proof: ContradictionSearchProof, observedAt: string): EngineeringEvidenceDependencyAttestationV1 {
  return createEngineeringEvidenceDependencyAttestationV1({
    organizationId: input.organizationId, workspaceId: input.workspaceId, goalId: input.goalId,
    evidenceId, payloadDigest: digest(proof), producerId: GOAL_CLAIM_GRAPH_CONTRADICTION_VERIFIER_ID,
    observedAt, sourceRevision: proof.sourceRevision, sourceDigest: proof.sourceDigest,
    dependencies: context,
    dependencySources: {
      goalVersionId: { kind: "CLOUD_GOAL_AUTHORITY", sourceRef: `GoalVersion:${context.goalVersionId}` },
      repositoryBindingId: { kind: "CLOUD_REPOSITORY_BINDING", sourceRef: `GoalRepoBinding:${context.repositoryBindingId}` },
    },
  });
}

async function readVerifiedGoalEvidenceContext(tx: any, input: GoalEvidenceContextSelector): Promise<VerifiedGoalEvidenceContext | null> {
  if (!input.sessionId && !input.actorMembershipId) return null;
  if (!input.sessionId || !input.actorMembershipId) throw domain("EVIDENCE_DEPENDENCY_SESSION_REQUIRED", "exact session and authenticated membership are required", 403);
  const session = await tx.controlSession.findUnique({ where: { id: input.sessionId } });
  if (!session || session.id !== input.sessionId || session.organizationId !== input.organizationId
    || session.workspaceId !== input.workspaceId || session.membershipId !== input.actorMembershipId) {
    throw domain("EVIDENCE_DEPENDENCY_SESSION_MISMATCH", "the selected session is outside authenticated membership scope", 403);
  }
  const authority = await readAuthoritativeGoalRepoBindingInTransaction(tx, input.sessionId, 2);
  if (authority.goal.goalId !== input.goalId) throw domain("EVIDENCE_DEPENDENCY_GOAL_MISMATCH", "the session is bound to a different Goal", 409);
  return { goalVersionId: authority.goalVersion.goalVersionId, repositoryBindingId: authority.binding.bindingId };
}

function unprovenEvidenceDependency(evidenceId: string, reason: string, applicability: "NOT_PROVEN" | "STALE" = "NOT_PROVEN"): GoalEvidenceDependencyApplicabilityReadback {
  const core = { applicability, reasons: [reason] };
  return { evidenceId, attestation: null, ...core, contentDigest: digest(core) };
}

/** Interpret only this supported Cloud producer, after revalidating its source. */
function projectAttestedGraphEvidence(input: {
  scope: GoalEvidenceContextSelector;
  context: VerifiedGoalEvidenceContext | null;
  evidenceItems: readonly EvidenceItem[];
  evidenceRows: readonly any[];
  edges: readonly ClaimEvidenceEdge[];
  contradictionSearch: GoalContradictionSearchReadback;
  now: number;
}): GoalEvidenceDependencyApplicabilityReadback[] {
  return input.evidenceItems.map(evidence => {
    const raw = evidence.provenance[ENGINEERING_EVIDENCE_DEPENDENCY_ATTESTATION_V1_KEY];
    if (!Object.prototype.hasOwnProperty.call(evidence.provenance, ENGINEERING_EVIDENCE_DEPENDENCY_ATTESTATION_V1_KEY)) return unprovenEvidenceDependency(evidence.id, "DEPENDENCY_ATTESTATION_MISSING");
    if (!input.context) return unprovenEvidenceDependency(evidence.id, "DEPENDENCY_AUTHORITY_CONTEXT_REQUIRED");
    try {
      const attestation = parseEngineeringEvidenceDependencyAttestationV1(raw);
      const proof = parseContradictionSearchProof(rawContradictionProof(evidence));
      const row = input.evidenceRows.find(row => row.id === evidence.id);
      if (evidence.evidenceClass !== GOAL_CLAIM_GRAPH_CONTRADICTION_EVIDENCE_CLASS_V1
        || evidence.provenance.kind !== GOAL_CLAIM_GRAPH_CONTRADICTION_EVIDENCE_CLASS_V1
        || attestation.producerId !== GOAL_CLAIM_GRAPH_CONTRADICTION_VERIFIER_ID
        || !proof || proof.verifierId !== attestation.producerId
        || proof.surfaceId !== GOAL_CLAIM_GRAPH_CONTRADICTION_SURFACE_V1
        || proof.strategyId !== GOAL_CLAIM_GRAPH_CONTRADICTION_STRATEGY_V1
        || attestation.organizationId !== input.scope.organizationId || attestation.workspaceId !== input.scope.workspaceId
        || attestation.goalId !== input.scope.goalId || evidence.goalId !== input.scope.goalId
        || row?.organizationId !== input.scope.organizationId || row?.workspaceId !== input.scope.workspaceId
        || attestation.evidenceId !== evidence.id || attestation.payloadDigest !== evidence.payloadDigest
        || digest(proof) !== evidence.payloadDigest || proof.executedAt !== evidence.observedAt
        || Date.parse(attestation.observedAt) < Date.parse(proof.executedAt) || Date.parse(attestation.observedAt) > input.now
        || proof.sourceRevision !== attestation.sourceRevision
        || proof.sourceDigest !== attestation.sourceDigest
        || Object.keys(attestation.dependencies).length !== 2
        || attestation.dependencySources.goalVersionId.kind !== "CLOUD_GOAL_AUTHORITY"
        || attestation.dependencySources.goalVersionId.sourceRef !== `GoalVersion:${attestation.dependencies.goalVersionId}`
        || attestation.dependencySources.repositoryBindingId.kind !== "CLOUD_REPOSITORY_BINDING"
        || attestation.dependencySources.repositoryBindingId.sourceRef !== `GoalRepoBinding:${attestation.dependencies.repositoryBindingId}`
        || (evidence.scope as any)?.goalVersionId !== attestation.dependencies.goalVersionId
        || (evidence.scope as any)?.claimId !== proof.claimId || (evidence.scope as any)?.requirementId !== proof.requirementId
        || (evidence.scope as any)?.sourceDigest !== attestation.sourceDigest) {
        return unprovenEvidenceDependency(evidence.id, "DEPENDENCY_ATTESTATION_INVALID");
      }
      const applicability = evaluateEngineeringEvidenceApplicability({ evidence: attestation.dependencies, current: input.context });
      if (applicability.applicability !== "REUSABLE") return { evidenceId: evidence.id, attestation, ...applicability };
      const source = input.contradictionSearch.sourceSnapshot;
      if (!source || input.contradictionSearch.state !== "PROJECTED") return unprovenEvidenceDependency(evidence.id, "DEPENDENCY_SOURCE_NOT_PROVEN");
      if (source.revision !== attestation.sourceRevision || source.digest !== attestation.sourceDigest) return unprovenEvidenceDependency(evidence.id, "DEPENDENCY_SOURCE_CHANGED", "STALE");
      const evaluation = input.contradictionSearch.evaluations.find(evaluation => evaluation.requirement.requirementId === proof.requirementId);
      const evidenceIds = new Set(input.evidenceItems.map(item => item.id));
      const expectedContradictions = [...new Set(input.edges.filter(edge => edge.claimId === proof.claimId && edge.relation === "CONTRADICTS" && evidenceIds.has(edge.evidenceItemId)).map(edge => edge.evidenceItemId))].sort();
      if (!evaluation || evaluation.state === "NOT_PROVEN" || evaluation.proof?.proofId !== proof.proofId
        || canonicalJson(expectedContradictions) !== canonicalJson(proof.contradictionEvidenceIds)
        || proof.result !== (expectedContradictions.length ? "FOUND_CONTRADICTION" : "NO_CONTRADICTION_FOUND_WITHIN_DECLARED_SURFACE")) {
        return unprovenEvidenceDependency(evidence.id, "DEPENDENCY_PRODUCER_PROOF_NOT_PROVEN");
      }
      return { evidenceId: evidence.id, attestation, ...applicability };
    } catch {
      return unprovenEvidenceDependency(evidence.id, "DEPENDENCY_ATTESTATION_INVALID");
    }
  });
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

async function readActiveGoalContractV2(tx: any, scope: { goalId: string; organizationId: string; workspaceId: string }): Promise<{ version: any; contract: GoalContractPayloadV2 }> {
  if (!tx.goalVersion?.findFirst) throw domain("ACTIVE_GOAL_VERSION_UNAVAILABLE", "active GoalVersion lookup is required to resolve acceptance identity", 503);
  const version = await tx.goalVersion.findFirst({
    where: { goalId: scope.goalId, organizationId: scope.organizationId, workspaceId: scope.workspaceId, status: "ACTIVE" },
    orderBy: { version: "desc" },
  });
  if (!version) throw domain("ACTIVE_GOAL_VERSION_UNAVAILABLE", "an active GoalVersion is required to resolve acceptance identity", 409);
  if (version.goalId !== scope.goalId || version.organizationId !== scope.organizationId || version.workspaceId !== scope.workspaceId || version.status !== "ACTIVE") {
    throw domain("GOAL_VERSION_SCOPE_MISMATCH", "active GoalVersion is outside the Goal scope", 409);
  }
  if (version.contractSchemaVersion !== 2) throw domain("GOAL_CONTRACT_V2_REQUIRED", "acceptance identity requires GoalContractV2", 409);
  let parsed: VersionedGoalContractPayload;
  try {
    parsed = parseGoalContractPayloadByVersion(version.contractPayload, version.contractSchemaVersion);
  } catch {
    throw domain("GOAL_VERSION_CONTRACT_INVALID", "active GoalVersion contract is invalid", 409);
  }
  if (!("proofObligations" in parsed)) throw domain("GOAL_CONTRACT_V2_REQUIRED", "acceptance identity requires GoalContractV2", 409);
  if (!/^[a-f0-9]{64}$/i.test(version.contractDigest ?? "") || goalVersionDigest(parsed, version.contractSchemaVersion) !== version.contractDigest.toLowerCase()) {
    throw domain("GOAL_VERSION_CONTRACT_INVALID", "active GoalVersion contract digest is invalid", 409);
  }
  return { version, contract: parsed as GoalContractPayloadV2 };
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

/** Preserve the newest history row so a rejected proof cannot expose an older
 * SUPPORTED fallback. Only this dedicated class consumes its producer readback. */
function qualifyCandidateIntegrityVerifications(verifications: readonly Verification[], evidence: readonly EvidenceItem[], dependencies: readonly GoalEvidenceDependencyApplicabilityReadback[]): Verification[] {
  return verifications.map(verification => {
    const candidateIds = verification.evidenceItemIds.filter(id => evidence.some(item => item.id === id && item.evidenceClass === CANDIDATE_INTEGRITY_EVIDENCE_CLASS_V1));
    if (!candidateIds.some(id => dependencies.filter(value => value.evidenceId === id && value.applicability === "REUSABLE").length !== 1)) return verification;
    return { ...verification, epistemicState: "UNVERIFIED", classificationReason: "INSUFFICIENT_EVIDENCE", fresh: false };
  });
}

type ReadGoalClaimGraphInput = GoalEvidenceContextSelector & { goalVersionId?: string; now?: Date | string | number;
  jobId?: string; executionRunId?: string; candidateIntegrityApprovedRuntime?: CandidateIntegrityApprovedRuntimeV1 | null };

export async function readGoalClaimGraph(prisma: PrismaClient, input: ReadGoalClaimGraphInput): Promise<GoalClaimGraphReadback> {
  const db = prisma as Db;
  if (input.sessionId || input.actorMembershipId) {
    return db.$transaction(async (tx: any) => readGoalClaimGraphSnapshot(tx, input, await readVerifiedGoalEvidenceContext(tx, input)), { isolationLevel: "Serializable" });
  }
  return readGoalClaimGraphSnapshot(db, input, null);
}

async function readGoalClaimGraphSnapshot(db: any, input: ReadGoalClaimGraphInput, context: VerifiedGoalEvidenceContext | null): Promise<GoalClaimGraphReadback> {
  const goal = await db.goal?.findUnique?.({ where: { id: input.goalId } });
  if (!goal || goal.organizationId !== input.organizationId || goal.workspaceId !== input.workspaceId) throw domain("GOAL_NOT_FOUND", "goal is outside the requested scope", 404);
  const [claims, evidenceItems, verifications, edges] = await Promise.all([
    db.claim.findMany({ where: { organizationId: input.organizationId, workspaceId: input.workspaceId, goalId: input.goalId }, orderBy: { createdAt: "asc" } }),
    db.evidenceItem.findMany({ where: { organizationId: input.organizationId, workspaceId: input.workspaceId, goalId: input.goalId }, orderBy: { observedAt: "asc" } }),
    db.verification.findMany({ where: { organizationId: input.organizationId, workspaceId: input.workspaceId, goalId: input.goalId }, orderBy: { evaluatedAt: "asc" } }),
    db.claimEvidenceEdge.findMany({ where: { organizationId: input.organizationId, workspaceId: input.workspaceId, goalId: input.goalId }, orderBy: { createdAt: "asc" } }),
  ]);
  const semanticClaims: Claim[] = claims.map(claimFromRow);
  const semanticEvidence: EvidenceItem[] = evidenceItems.map(evidenceFromRow);
  const semanticVerifications: Verification[] = verifications.map(verificationFromRow);
  const semanticEdges: ClaimEvidenceEdge[] = edges.map(edgeFromRow);
  let evidenceDependencyApplicability: readonly GoalEvidenceDependencyApplicabilityReadback[] = semanticEvidence.map((evidence: EvidenceItem) =>
    unprovenEvidenceDependency(evidence.id, evidence.provenance[ENGINEERING_EVIDENCE_DEPENDENCY_ATTESTATION_V1_KEY] ? "DEPENDENCY_SOURCE_NOT_PROVEN" : "DEPENDENCY_ATTESTATION_MISSING"));
  let claimEvidenceApplicability: readonly GoalClaimEvidenceApplicabilityReadback[] = semanticClaims.map(claim => claimDependencyResult(claim.id, [], [], "NOT_PROVEN", ["PROOF_DEPENDENCY_CONTEXT_NOT_PROVEN"]));
  let goalClaimCoverage: GoalClaimCoverageReadback;
  let contradictionSearch: GoalContradictionSearchReadback = {
    state: "NOT_PROVEN",
    reason: "ACTIVE_GOAL_VERSION_UNAVAILABLE",
    sourceSnapshot: null,
    evaluations: [],
  };
  let goalGovernanceConvergence: GoalGovernanceConvergenceReadback = unprovenGoalGovernanceConvergence("ACTIVE_GOAL_VERSION_UNAVAILABLE");
  try {
    const requestedVersionConflictsWithBinding = Boolean(context && input.goalVersionId && input.goalVersionId !== context.goalVersionId);
    const requestedGoalVersionId = context?.goalVersionId ?? input.goalVersionId;
    const version = requestedVersionConflictsWithBinding ? null : requestedGoalVersionId
      ? await db.goalVersion?.findUnique?.({ where: { id: requestedGoalVersionId } })
      : await db.goalVersion?.findFirst?.({ where: { goalId: input.goalId, organizationId: input.organizationId, workspaceId: input.workspaceId, status: "ACTIVE" }, orderBy: { version: "desc" } });
    if (!version) {
      goalClaimCoverage = { state: "NOT_PROVEN", reason: "ACTIVE_GOAL_VERSION_UNAVAILABLE", goalVersionId: null, goalVersionDigest: null, semanticRevision: Number.isSafeInteger(goal.semanticRevision) ? goal.semanticRevision : null, projection: null };
      goalGovernanceConvergence = unprovenGoalGovernanceConvergence("ACTIVE_GOAL_VERSION_UNAVAILABLE");
    } else if (version.goalId !== input.goalId || version.organizationId !== input.organizationId || version.workspaceId !== input.workspaceId) {
      goalClaimCoverage = { state: "NOT_PROVEN", reason: "GOAL_VERSION_SCOPE_MISMATCH", goalVersionId: null, goalVersionDigest: null, semanticRevision: Number.isSafeInteger(goal.semanticRevision) ? goal.semanticRevision : null, projection: null };
      goalGovernanceConvergence = unprovenGoalGovernanceConvergence("GOAL_VERSION_SCOPE_MISMATCH");
    } else if (version.status !== "ACTIVE") {
      goalClaimCoverage = { state: "NOT_PROVEN", reason: "ACTIVE_GOAL_VERSION_UNAVAILABLE", goalVersionId: null, goalVersionDigest: null, semanticRevision: Number.isSafeInteger(goal.semanticRevision) ? goal.semanticRevision : null, projection: null };
      goalGovernanceConvergence = unprovenGoalGovernanceConvergence("ACTIVE_GOAL_VERSION_UNAVAILABLE");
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
          return { goalId: input.goalId, claims: semanticClaims, evidenceItems: semanticEvidence, verifications: semanticVerifications, edges: semanticEdges, goalClaimCoverage, contradictionSearch, goalGovernanceConvergence, evidenceDependencyApplicability, claimEvidenceApplicability };
        }
        const latestGoal = await db.goal?.findUnique?.({ where: { id: input.goalId } });
        if (!Number.isSafeInteger(goal.semanticRevision) || latestGoal?.semanticRevision !== goal.semanticRevision) {
          goalClaimCoverage = { state: "NOT_PROVEN", reason: "GOAL_SEMANTIC_REVISION_CHANGED", goalVersionId: version.id, goalVersionDigest: version.contractDigest.toLowerCase(), semanticRevision: Number.isSafeInteger(goal.semanticRevision) ? goal.semanticRevision : null, projection: null };
          contradictionSearch = { state: "NOT_PROVEN", reason: "GOAL_SEMANTIC_REVISION_CHANGED", sourceSnapshot: null, evaluations: [] };
          goalGovernanceConvergence = unprovenGoalGovernanceConvergence("GOAL_SEMANTIC_REVISION_CHANGED");
          return { goalId: input.goalId, claims: semanticClaims, evidenceItems: semanticEvidence, verifications: semanticVerifications, edges: semanticEdges, goalClaimCoverage, contradictionSearch, goalGovernanceConvergence, evidenceDependencyApplicability, claimEvidenceApplicability };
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
        evidenceDependencyApplicability = projectAttestedGraphEvidence({ scope: input, context, evidenceItems: semanticEvidence, evidenceRows: evidenceItems, edges: semanticEdges, contradictionSearch,
          now: typeof input.now === "number" ? input.now : input.now instanceof Date ? input.now.getTime() : input.now ? Date.parse(input.now) : Date.now() });
        evidenceDependencyApplicability = await Promise.all(evidenceDependencyApplicability.map(async projection => {
          const row = evidenceItems.find((item: any) => item.id === projection.evidenceId);
          if (row?.evidenceClass !== CANDIDATE_INTEGRITY_EVIDENCE_CLASS_V1) return projection;
          return readCandidateIntegrityEvidenceApplicability(db, { ...input, context, row,
            approvedRuntime: input.candidateIntegrityApprovedRuntime,
            now: typeof input.now === "number" ? input.now : input.now instanceof Date ? input.now.getTime() : input.now ? Date.parse(input.now) : Date.now() });
        }));
        const proofObligations = contract.proofObligations.map(obligation => ({
          ...obligation,
          claimId: semanticClaims.find(claim => claim.id === obligation.claimId)?.id
            ?? semanticClaims.find(claim => claim.claimKey === obligation.claimId)?.id
            ?? obligation.claimId,
        }));
        const qualifiedVerifications = qualifyCandidateIntegrityVerifications(semanticVerifications, semanticEvidence, evidenceDependencyApplicability);
        const projection = projectGoalClaimCoverage({
          claims: projectionClaims,
          evidenceItems: semanticEvidence,
          verifications: qualifiedVerifications,
          claimEvidenceEdges: semanticEdges,
          proofObligations,
          now: input.now ?? Date.now(),
        });
        goalClaimCoverage = { state: "PROJECTED", goalVersionId: version.id, goalVersionDigest: version.contractDigest.toLowerCase(), semanticRevision: Number.isSafeInteger(goal.semanticRevision) ? goal.semanticRevision : 0, projection };
        claimEvidenceApplicability = projectClaimEvidenceApplicability({ claims: projectionClaims, obligations: proofObligations, verifications: qualifiedVerifications,
          evidenceItems: semanticEvidence, coverage: projection, dependencies: evidenceDependencyApplicability });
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
            // Exact proof-evidence applicability is a dependency-aware feed.
            // It supplies no claim governance or execution authority.
            evidenceApplicability: claimEvidenceApplicability.find(result => result.claimId === claim.id)?.applicability ?? null,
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
    evidenceDependencyApplicability = semanticEvidence.map((evidence: EvidenceItem) => unprovenEvidenceDependency(evidence.id, "DEPENDENCY_SOURCE_NOT_PROVEN"));
    claimEvidenceApplicability = semanticClaims.map(claim => claimDependencyResult(claim.id, [], [], "NOT_PROVEN", ["PROOF_DEPENDENCY_CONTEXT_NOT_PROVEN"]));
  }
  return { goalId: input.goalId, claims: semanticClaims, evidenceItems: semanticEvidence, verifications: semanticVerifications, edges: semanticEdges, goalClaimCoverage, contradictionSearch, goalGovernanceConvergence, evidenceDependencyApplicability, claimEvidenceApplicability };
}

export interface ExecuteGoalClaimGraphContradictionSearchesInput extends GoalEvidenceContextSelector {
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
    const dependencyContext = await readVerifiedGoalEvidenceContext(tx, input);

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
    if (dependencyContext && dependencyContext.goalVersionId !== version.id) throw domain("EVIDENCE_DEPENDENCY_GOAL_VERSION_MISMATCH", "the selected session does not bind the current active GoalVersion", 409);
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
      const contradictionEvidenceIds = [...new Set(edges
        .filter((edge) => edge.claimId === requirement.claimId
          && edge.relation === "CONTRADICTS"
          && evidenceIds.has(edge.evidenceItemId))
        .map((edge) => edge.evidenceItemId))].sort();
      const existingCurrent = evidenceItems
        .filter((evidence) => evidence.evidenceClass === GOAL_CLAIM_GRAPH_CONTRADICTION_EVIDENCE_CLASS_V1)
        .map(evidence => ({ evidence, proof: parseContradictionSearchProof(rawContradictionProof(evidence)) }))
        .filter((entry): entry is { evidence: EvidenceItem; proof: ContradictionSearchProof } => Boolean(entry.proof))
        .filter(({ proof }) => proof.requirementId === requirement.requirementId
          && proof.surfaceId === GOAL_CLAIM_GRAPH_CONTRADICTION_SURFACE_V1
          && proof.strategyId === GOAL_CLAIM_GRAPH_CONTRADICTION_STRATEGY_V1
          && proof.verifierId === GOAL_CLAIM_GRAPH_CONTRADICTION_VERIFIER_ID
          && proof.sourceRevision === sourceSnapshot.revision
          && proof.sourceDigest === sourceSnapshot.digest);
      if (existingCurrent.length > 0) {
        if (!dependencyContext || existingCurrent.length !== 1) continue;
        const { evidence, proof } = existingCurrent[0];
        const row = evidenceRows.find((row: any) => row.id === evidence.id);
        // A fresh scan re-attests today's verified binding. It does not rewrite
        // the historical proof/payload/time or create duplicate search proofs.
        if (row?.organizationId !== input.organizationId || row?.workspaceId !== input.workspaceId || evidence.goalId !== input.goalId
          || evidence.provenance.kind !== GOAL_CLAIM_GRAPH_CONTRADICTION_EVIDENCE_CLASS_V1
          || digest(proof) !== evidence.payloadDigest || proof.executedAt !== evidence.observedAt || Date.parse(proof.executedAt) > nowMs
          || proof.claimId !== requirement.claimId || (evidence.scope as any)?.goalVersionId !== version.id
          || (evidence.scope as any)?.claimId !== proof.claimId || (evidence.scope as any)?.requirementId !== proof.requirementId
          || (evidence.scope as any)?.sourceDigest !== sourceSnapshot.digest
          || canonicalJson(proof.contradictionEvidenceIds) !== canonicalJson(contradictionEvidenceIds)
          || proof.result !== (contradictionEvidenceIds.length ? "FOUND_CONTRADICTION" : "NO_CONTRADICTION_FOUND_WITHIN_DECLARED_SURFACE")) continue;
        if (Object.prototype.hasOwnProperty.call(evidence.provenance, ENGINEERING_EVIDENCE_DEPENDENCY_ATTESTATION_V1_KEY)) {
          const projected = projectAttestedGraphEvidence({ scope: input, context: dependencyContext, evidenceItems, evidenceRows, edges,
            contradictionSearch: projectGoalContradictionSearch({ contract: goalContract, goalId: input.goalId, goalVersionId: version.id, goalVersionDigest: version.contractDigest.toLowerCase(), claims, evidenceItems, verifications, edges, now: nowMs }), now: nowMs })
            .find(item => item.evidenceId === evidence.id)!;
          if (projected.applicability === "REUSABLE" || projected.applicability === "NOT_PROVEN") continue;
        }
        const attestation = attestGraphProof(input, dependencyContext, evidence.id, proof, executedAt);
        const updated = await tx.evidenceItem.updateMany({
          where: { id: evidence.id, organizationId: input.organizationId, workspaceId: input.workspaceId, goalId: input.goalId,
            payloadDigest: evidence.payloadDigest, provenance: { equals: evidence.provenance } },
          data: { provenance: { ...evidence.provenance, [ENGINEERING_EVIDENCE_DEPENDENCY_ATTESTATION_V1_KEY]: attestation } },
        });
        if (updated.count !== 1) throw domain("EVIDENCE_DEPENDENCY_SOURCE_CHANGED", "the existing producer record changed during attestation", 409);
        createdProof = true;
        continue;
      }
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
      const evidenceId = randomUUID();
      const payloadDigest = digest(proof);
      const attestation = dependencyContext ? attestGraphProof(input, dependencyContext, evidenceId, proof, executedAt) : null;
      await tx.evidenceItem.create({
        data: {
          id: evidenceId,
          organizationId: input.organizationId,
          workspaceId: input.workspaceId,
          goalId: input.goalId,
          evidenceClass: GOAL_CLAIM_GRAPH_CONTRADICTION_EVIDENCE_CLASS_V1,
          payloadDigest,
          observedAt: new Date(executedAt),
          freshnessExpiresAt: null,
          provenance: { kind: GOAL_CLAIM_GRAPH_CONTRADICTION_EVIDENCE_CLASS_V1, contradictionSearchProof: proof,
            ...(attestation ? { [ENGINEERING_EVIDENCE_DEPENDENCY_ATTESTATION_V1_KEY]: attestation } : {}) },
          scope: { goalVersionId: version.id, claimId: requirement.claimId, requirementId: requirement.requirementId, sourceDigest: sourceSnapshot.digest },
          sourceRef: null,
          artifactRefs: [],
        },
      });
      createdProof = true;
    }
    if (createdProof) await touchGoal(tx, input.goalId, input.organizationId, input.workspaceId);
  }, { isolationLevel: "Serializable" });

  return readGoalClaimGraph(db, { ...input, now: nowMs });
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
  const { version: activeVersion, contract } = await readActiveGoalContractV2(tx, input);
  if (input.goalVersionId && input.goalVersionId !== activeVersion.id) throw domain("GOAL_VERSION_NOT_ACTIVE", "closure must use the current active GoalVersion", 409);
  let obligations: readonly GoalProofObligation[] = contract.proofObligations;
  const closureGoalVersionId = activeVersion.id;
  const graph = await readGoalClaimGraph(tx, { ...input, goalVersionId: closureGoalVersionId });
  if (graph.goalClaimCoverage.state !== "PROJECTED"
    || graph.goalClaimCoverage.goalVersionId !== activeVersion.id
    || graph.goalClaimCoverage.goalVersionDigest !== activeVersion.contractDigest.toLowerCase()) {
    throw domain("GOAL_CLAIM_GRAPH_CONTRACT_MISMATCH", "closure requires the exact validated active GoalContractV2 claim projection", 409);
  }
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
  const evaluation = evaluateGoalClosure({ ...input, ...graph, claimEvidenceEdges: graph.edges,
    verifications: qualifyCandidateIntegrityVerifications(graph.verifications, graph.evidenceItems, graph.evidenceDependencyApplicability),
    proofObligations: obligations, resourceBalances });
  const closureRelevantClaimIds = new Set(graph.claims
    .filter(claim => claim.applicability === "APPLICABLE" && (claim.required || claim.criticality === "CRITICAL"))
    .map(claim => claim.id));
  const hasSubjectScopeMismatch = graph.claimEvidenceApplicability.some(result =>
    closureRelevantClaimIds.has(result.claimId) && result.reasons.includes("PROOF_EVIDENCE_SUBJECT_SCOPE_MISMATCH"));
  const result: GoalClosureEvaluation = hasSubjectScopeMismatch
    ? { ...evaluation, disposition: "CLOSED_NOT_ACHIEVED", accepted: false,
      reasonCodes: [...new Set([...evaluation.reasonCodes, "PROOF_EVIDENCE_SUBJECT_SCOPE_MISMATCH"])].sort() }
    : evaluation;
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
