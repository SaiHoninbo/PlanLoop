import { createHash } from "node:crypto";
import {
  canonicalGoalVersionBytes,
  parseAuthoritativeGoalRepoBindingReadbackV2,
  type AuthoritativeGoalRepoBindingReadbackV2,
} from "./goalBinding.js";
import {
  parseClaim,
  parseClaimEvidenceEdge,
  parseEvidenceItem,
  parseVerification,
  type Claim,
  type ClaimEvidenceEdge,
  type EvidenceItem,
  type GoalClaimCoverageProjection,
  type Verification,
} from "./claimEvidence.js";
import {
  ENGINEERING_EVIDENCE_APPLICABILITY_STATES,
  type EngineeringEvidenceApplicabilityResult,
} from "./engineeringContextReconciliation.js";
import {
  parseEngineeringEvidenceDependencyAttestationV1,
  type EngineeringEvidenceDependencyAttestationV1,
} from "./engineeringEvidenceDependencyAttestationV1.js";
import { parseGoalContractV2Payload, type GoalContractPayloadV2 } from "./goalContractV2.js";

export const GOAL_CONTINUATION_FRESH_READBACK_V1 = 1 as const;

export interface GoalContinuationEvidenceDependencyApplicabilityV1 extends EngineeringEvidenceApplicabilityResult {
  evidenceId: string;
  attestation: EngineeringEvidenceDependencyAttestationV1 | null;
}

export interface GoalContinuationClaimEvidenceApplicabilityV1 extends EngineeringEvidenceApplicabilityResult {
  claimId: string;
  evidenceIds: readonly string[];
  obligationIds: readonly string[];
}

export interface GoalContinuationActiveExecutionScopeApprovalV1 {
  approvalId: string;
  repositoryBindingId: string;
  goalId: string;
  goalVersionId: string;
  planVersionId: string;
  scopeVersion: number;
  planDigest: string;
  scopeDigest: string;
  allowedRelativePaths: readonly string[];
  approvedAt: string;
}

/**
 * One Cloud-authoritative, session-scoped fact snapshot for owner-side
 * continuation composition. This is evidence only: it does not grant
 * execution, writer, verifier, or material authority and it contains no lane
 * decisions.
 */
export interface GoalContinuationFreshReadbackV1 {
  contractVersion: typeof GOAL_CONTINUATION_FRESH_READBACK_V1;
  source: "CLOUD_AUTHORITATIVE";
  readAt: string;
  executionAuthority: false;
  binding: AuthoritativeGoalRepoBindingReadbackV2;
  goalVersion: {
    goalId: string;
    goalVersionId: string;
    status: "ACTIVE";
    contractSchemaVersion: 2;
    contractDigest: string;
    semanticRevision: number;
    contractPayload: GoalContractPayloadV2;
  };
  claimGraph: {
    claims: readonly Claim[];
    evidenceItems: readonly EvidenceItem[];
    verifications: readonly Verification[];
    edges: readonly ClaimEvidenceEdge[];
    coverageIdentity: {
      goalVersionId: string;
      goalVersionDigest: string;
      semanticRevision: number;
    };
    coverage: GoalClaimCoverageProjection;
    evidenceDependencyApplicability: readonly GoalContinuationEvidenceDependencyApplicabilityV1[];
    claimEvidenceApplicability: readonly GoalContinuationClaimEvidenceApplicabilityV1[];
  };
  activeExecutionScopeApproval: GoalContinuationActiveExecutionScopeApprovalV1 | null;
}

type JsonRecord = Record<string, unknown>;

function record(value: unknown, name: string): JsonRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${name} must be an object`);
  return value as JsonRecord;
}

function exactKeys(value: JsonRecord, keys: readonly string[], name: string): void {
  const allowed = new Set(keys);
  if (Object.keys(value).some(key => !allowed.has(key)) || keys.some(key => !Object.prototype.hasOwnProperty.call(value, key))) {
    throw new Error(`${name} fields are invalid`);
  }
}

function text(value: unknown, name: string, max = 512): string {
  if (typeof value !== "string") throw new Error(`${name} must be text`);
  const result = value.trim();
  if (!result || result.length > max || /[\u0000-\u001f\u007f]/u.test(result)) throw new Error(`${name} is invalid`);
  return result;
}

function digest(value: unknown, name: string): string {
  const result = text(value, name, 64).toLowerCase();
  if (!/^[a-f0-9]{64}$/u.test(result)) throw new Error(`${name} must be a SHA-256 digest`);
  return result;
}

function timestamp(value: unknown, name: string): string {
  const result = text(value, name, 64);
  if (!Number.isFinite(Date.parse(result))) throw new Error(`${name} must be an ISO timestamp`);
  return new Date(result).toISOString();
}

function stringList(value: unknown, name: string, max = 512): string[] {
  if (!Array.isArray(value) || value.length > max) throw new Error(`${name} must be a bounded array`);
  const result = value.map((entry, index) => text(entry, `${name}[${index}]`, 2048));
  if (new Set(result).size !== result.length) throw new Error(`${name} must not contain duplicates`);
  return result;
}

function ratio(value: unknown, name: string): number | null {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) throw new Error(`${name} is invalid`);
  return value;
}

function nonNegativeInteger(value: unknown, name: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error(`${name} is invalid`);
  return value as number;
}

function parseCoverage(value: unknown): GoalClaimCoverageProjection {
  const root = record(value, "claimGraph.coverage");
  const keys = [
    "coverageNumerator", "coverageDenominator", "coverageRatio", "coverageState",
    "unresolvedRequiredClaimIds", "conflictedRequiredClaimIds", "requiredObligationCount",
    "satisfiedObligationCount", "obligationCoverageRatio", "unresolvedObligationIds",
    "conflictedCriticalClaimIds", "closureCoverageState",
  ] as const;
  exactKeys(root, keys, "claimGraph.coverage");
  const states = ["COMPLETE", "PARTIAL", "CONFLICTED", "NOT_APPLICABLE"] as const;
  if (typeof root.coverageState !== "string" || !states.includes(root.coverageState as typeof states[number])
    || typeof root.closureCoverageState !== "string" || !states.includes(root.closureCoverageState as typeof states[number])) {
    throw new Error("claimGraph.coverage state is invalid");
  }
  const coverageNumerator = nonNegativeInteger(root.coverageNumerator, "coverageNumerator");
  const coverageDenominator = nonNegativeInteger(root.coverageDenominator, "coverageDenominator");
  const requiredObligationCount = nonNegativeInteger(root.requiredObligationCount, "requiredObligationCount");
  const satisfiedObligationCount = nonNegativeInteger(root.satisfiedObligationCount, "satisfiedObligationCount");
  if (coverageNumerator > coverageDenominator || satisfiedObligationCount > requiredObligationCount) throw new Error("claimGraph.coverage counts are inconsistent");
  return {
    coverageNumerator,
    coverageDenominator,
    coverageRatio: ratio(root.coverageRatio, "coverageRatio"),
    coverageState: root.coverageState as GoalClaimCoverageProjection["coverageState"],
    unresolvedRequiredClaimIds: stringList(root.unresolvedRequiredClaimIds, "unresolvedRequiredClaimIds"),
    conflictedRequiredClaimIds: stringList(root.conflictedRequiredClaimIds, "conflictedRequiredClaimIds"),
    requiredObligationCount,
    satisfiedObligationCount,
    obligationCoverageRatio: ratio(root.obligationCoverageRatio, "obligationCoverageRatio"),
    unresolvedObligationIds: stringList(root.unresolvedObligationIds, "unresolvedObligationIds"),
    conflictedCriticalClaimIds: stringList(root.conflictedCriticalClaimIds, "conflictedCriticalClaimIds"),
    closureCoverageState: root.closureCoverageState as GoalClaimCoverageProjection["closureCoverageState"],
  };
}

function parseApplicability(value: unknown, name: string): EngineeringEvidenceApplicabilityResult {
  const root = record(value, name);
  exactKeys(root, ["applicability", "reasons", "contentDigest"], name);
  if (typeof root.applicability !== "string" || !(ENGINEERING_EVIDENCE_APPLICABILITY_STATES as readonly string[]).includes(root.applicability)) {
    throw new Error(`${name}.applicability is invalid`);
  }
  const reasons = stringList(root.reasons, `${name}.reasons`, 64);
  return {
    applicability: root.applicability as EngineeringEvidenceApplicabilityResult["applicability"],
    reasons,
    contentDigest: digest(root.contentDigest, `${name}.contentDigest`),
  };
}

function parseActiveApproval(value: unknown, binding: AuthoritativeGoalRepoBindingReadbackV2): GoalContinuationActiveExecutionScopeApprovalV1 | null {
  if (value === null) return null;
  const root = record(value, "activeExecutionScopeApproval");
  exactKeys(root, ["approvalId", "repositoryBindingId", "goalId", "goalVersionId", "planVersionId", "scopeVersion", "planDigest", "scopeDigest", "allowedRelativePaths", "approvedAt"], "activeExecutionScopeApproval");
  const result: GoalContinuationActiveExecutionScopeApprovalV1 = {
    approvalId: text(root.approvalId, "approvalId"),
    repositoryBindingId: text(root.repositoryBindingId, "repositoryBindingId"),
    goalId: text(root.goalId, "approval.goalId"),
    goalVersionId: text(root.goalVersionId, "approval.goalVersionId"),
    planVersionId: text(root.planVersionId, "approval.planVersionId"),
    scopeVersion: nonNegativeInteger(root.scopeVersion, "approval.scopeVersion"),
    planDigest: digest(root.planDigest, "approval.planDigest"),
    scopeDigest: digest(root.scopeDigest, "approval.scopeDigest"),
    allowedRelativePaths: stringList(root.allowedRelativePaths, "approval.allowedRelativePaths", 512),
    approvedAt: timestamp(root.approvedAt, "approval.approvedAt"),
  };
  if (result.repositoryBindingId !== binding.binding.bindingId || result.goalId !== binding.goal.goalId || result.goalVersionId !== binding.goalVersion.goalVersionId) {
    throw new Error("execution scope approval is outside the current GoalRepoBinding");
  }
  return result;
}

/** Parse and identity-bind the single Cloud snapshot before owner-side composition. */
export function parseGoalContinuationFreshReadbackV1(input: unknown): GoalContinuationFreshReadbackV1 {
  const root = record(input, "continuationFreshReadback");
  exactKeys(root, ["contractVersion", "source", "readAt", "executionAuthority", "binding", "goalVersion", "claimGraph", "activeExecutionScopeApproval"], "continuationFreshReadback");
  if (root.contractVersion !== GOAL_CONTINUATION_FRESH_READBACK_V1 || root.source !== "CLOUD_AUTHORITATIVE" || root.executionAuthority !== false) {
    throw new Error("continuation fresh readback envelope is invalid");
  }
  const readAt = timestamp(root.readAt, "readAt");
  const binding = parseAuthoritativeGoalRepoBindingReadbackV2(root.binding);

  const goalVersionRoot = record(root.goalVersion, "goalVersion");
  exactKeys(goalVersionRoot, ["goalId", "goalVersionId", "status", "contractSchemaVersion", "contractDigest", "semanticRevision", "contractPayload"], "goalVersion");
  if (goalVersionRoot.status !== "ACTIVE" || goalVersionRoot.contractSchemaVersion !== 2) throw new Error("continuation readback requires the active GoalContractV2");
  const contractPayload = parseGoalContractV2Payload(goalVersionRoot.contractPayload);
  const goalVersion = {
    goalId: text(goalVersionRoot.goalId, "goalVersion.goalId"),
    goalVersionId: text(goalVersionRoot.goalVersionId, "goalVersion.goalVersionId"),
    status: "ACTIVE" as const,
    contractSchemaVersion: 2 as const,
    contractDigest: digest(goalVersionRoot.contractDigest, "goalVersion.contractDigest"),
    semanticRevision: nonNegativeInteger(goalVersionRoot.semanticRevision, "goalVersion.semanticRevision"),
    contractPayload,
  };
  const expectedContractDigest = createHash("sha256").update(canonicalGoalVersionBytes(contractPayload, 2)).digest("hex");
  if (goalVersion.goalId !== binding.goal.goalId || goalVersion.goalVersionId !== binding.goalVersion.goalVersionId
    || goalVersion.contractDigest !== binding.goalVersion.contractDigest || goalVersion.contractDigest !== expectedContractDigest) {
    throw new Error("GoalVersion identity or digest does not match the authoritative binding");
  }

  const graphRoot = record(root.claimGraph, "claimGraph");
  exactKeys(graphRoot, ["claims", "evidenceItems", "verifications", "edges", "coverageIdentity", "coverage", "evidenceDependencyApplicability", "claimEvidenceApplicability"], "claimGraph");
  const claims = parseRows(graphRoot.claims, "claimGraph.claims", parseClaim);
  const evidenceItems = parseRows(graphRoot.evidenceItems, "claimGraph.evidenceItems", parseEvidenceItem);
  const verifications = parseRows(graphRoot.verifications, "claimGraph.verifications", parseVerification);
  const edges = parseRows(graphRoot.edges, "claimGraph.edges", parseClaimEvidenceEdge);
  assertUniqueRows(claims, row => row.id, "claimGraph.claims");
  assertUniqueRows(evidenceItems, row => row.id, "claimGraph.evidenceItems");
  assertUniqueRows(verifications, row => row.id, "claimGraph.verifications");
  assertUniqueRows(edges, row => row.id, "claimGraph.edges");
  const goalId = binding.goal.goalId;
  if ([...claims, ...evidenceItems, ...verifications, ...edges].some(row => row.goalId !== goalId)) throw new Error("claim graph contains a fact outside the bound Goal");
  const claimIds = new Set(claims.map(row => row.id));
  const evidenceIds = new Set(evidenceItems.map(row => row.id));
  if (edges.some(edge => !claimIds.has(edge.claimId) || !evidenceIds.has(edge.evidenceItemId))
    || verifications.some(verification => !claimIds.has(verification.claimId) || verification.evidenceItemIds.some(id => !evidenceIds.has(id)))) {
    throw new Error("claim graph references a missing claim or evidence item");
  }

  const coverageIdentityRoot = record(graphRoot.coverageIdentity, "claimGraph.coverageIdentity");
  exactKeys(coverageIdentityRoot, ["goalVersionId", "goalVersionDigest", "semanticRevision"], "coverageIdentity");
  const coverageIdentity = {
    goalVersionId: text(coverageIdentityRoot.goalVersionId, "coverageIdentity.goalVersionId"),
    goalVersionDigest: digest(coverageIdentityRoot.goalVersionDigest, "coverageIdentity.goalVersionDigest"),
    semanticRevision: nonNegativeInteger(coverageIdentityRoot.semanticRevision, "coverageIdentity.semanticRevision"),
  };
  if (coverageIdentity.goalVersionId !== goalVersion.goalVersionId || coverageIdentity.goalVersionDigest !== goalVersion.contractDigest
    || coverageIdentity.semanticRevision !== goalVersion.semanticRevision) throw new Error("coverage identity is stale or mismatched");

  const evidenceDependencyApplicability = parseRows(graphRoot.evidenceDependencyApplicability, "evidenceDependencyApplicability", (raw, index) => {
    const row = record(raw, `evidenceDependencyApplicability[${index}]`);
    exactKeys(row, ["evidenceId", "attestation", "applicability", "reasons", "contentDigest"], `evidenceDependencyApplicability[${index}]`);
    const attestation = row.attestation === null ? null : parseEngineeringEvidenceDependencyAttestationV1(row.attestation);
    return { evidenceId: text(row.evidenceId, "evidenceDependencyApplicability.evidenceId"), attestation, ...parseApplicability({ applicability: row.applicability, reasons: row.reasons, contentDigest: row.contentDigest }, "evidenceDependencyApplicability") };
  });
  assertUniqueRows(evidenceDependencyApplicability, row => row.evidenceId, "evidenceDependencyApplicability");
  if (evidenceDependencyApplicability.some(row => !evidenceIds.has(row.evidenceId))) throw new Error("evidence applicability references missing evidence");

  const claimEvidenceApplicability = parseRows(graphRoot.claimEvidenceApplicability, "claimEvidenceApplicability", (raw, index) => {
    const row = record(raw, `claimEvidenceApplicability[${index}]`);
    exactKeys(row, ["claimId", "evidenceIds", "obligationIds", "applicability", "reasons", "contentDigest"], `claimEvidenceApplicability[${index}]`);
    const evidenceIdsForClaim = stringList(row.evidenceIds, "claimEvidenceApplicability.evidenceIds");
    return {
      claimId: text(row.claimId, "claimEvidenceApplicability.claimId"),
      evidenceIds: evidenceIdsForClaim,
      obligationIds: stringList(row.obligationIds, "claimEvidenceApplicability.obligationIds"),
      ...parseApplicability({ applicability: row.applicability, reasons: row.reasons, contentDigest: row.contentDigest }, "claimEvidenceApplicability"),
    };
  });
  assertUniqueRows(claimEvidenceApplicability, row => row.claimId, "claimEvidenceApplicability");
  if (claimEvidenceApplicability.some(row => !claimIds.has(row.claimId) || row.evidenceIds.some(id => !evidenceIds.has(id)))) {
    throw new Error("claim applicability references missing facts");
  }

  const activeExecutionScopeApproval = parseActiveApproval(root.activeExecutionScopeApproval, binding);
  return {
    contractVersion: GOAL_CONTINUATION_FRESH_READBACK_V1,
    source: "CLOUD_AUTHORITATIVE",
    readAt,
    executionAuthority: false,
    binding,
    goalVersion,
    claimGraph: {
      claims,
      evidenceItems,
      verifications,
      edges,
      coverageIdentity,
      coverage: parseCoverage(graphRoot.coverage),
      evidenceDependencyApplicability,
      claimEvidenceApplicability,
    },
    activeExecutionScopeApproval,
  };
}

function parseRows<T>(value: unknown, name: string, parser: (value: unknown, index: number) => T): T[] {
  if (!Array.isArray(value) || value.length > 20_000) throw new Error(`${name} must be a bounded array`);
  return value.map(parser);
}

function assertUniqueRows<T>(values: readonly T[], identity: (value: T) => string, name: string): void {
  const ids = values.map(identity);
  if (ids.some(id => !id) || new Set(ids).size !== ids.length) throw new Error(`${name} contains duplicate or empty identities`);
}
