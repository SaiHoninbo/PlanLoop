import { createHash } from "node:crypto";
import { canonicalContractBytes } from "./canonical.js";

/**
 * Claim-scoped evidence and repository lifecycle readback contract.
 *
 * This module is deliberately a projection contract.  It does not grant
 * execution, acquire a writer, delete a branch, or mutate a repository.  A
 * claim can only be reconciled with evidence carrying the exact same claim
 * identity and source domain; observations from another claim are never
 * allowed to substitute for it.
 */
export const ENGINEERING_REALITY_GOVERNANCE_CONTRACT_VERSION = "ENGINEERING_REALITY_GOVERNANCE_V1" as const;

export const ENGINEERING_CLAIM_DOMAINS = ["LOCAL", "REMOTE", "RUNTIME", "CANDIDATE"] as const;
export type EngineeringClaimDomain = typeof ENGINEERING_CLAIM_DOMAINS[number];

export const ENGINEERING_CLAIM_KINDS = ["FACT", "INTERPRETATION", "DECISION"] as const;
export type EngineeringClaimKind = typeof ENGINEERING_CLAIM_KINDS[number];

export const ENGINEERING_CLAIM_STATUSES = ["PROVEN", "PENDING", "NOT_PROVEN", "BLOCKED", "UNAVAILABLE"] as const;
export type EngineeringClaimStatus = typeof ENGINEERING_CLAIM_STATUSES[number];

export const ENGINEERING_CLAIM_RESOLUTION_STATES = [
  "PROVEN",
  "PENDING",
  "NOT_PROVEN",
  "BLOCKED",
  "UNAVAILABLE",
  "CONFLICTED",
] as const;
export type EngineeringClaimResolutionState = typeof ENGINEERING_CLAIM_RESOLUTION_STATES[number];

export const ENGINEERING_CLAIM_EVIDENCE_AUTHORITIES = ["AUTHORITATIVE", "OBSERVATION", "DERIVED", "UNPROVEN"] as const;
export type EngineeringClaimEvidenceAuthority = typeof ENGINEERING_CLAIM_EVIDENCE_AUTHORITIES[number];

export const ENGINEERING_REALITY_GOVERNANCE_REASONS = [
  "CLAIM_EVIDENCE_SELECTED",
  "CLAIM_EVIDENCE_NOT_PROVEN",
  "CLAIM_EVIDENCE_UNAVAILABLE",
  "CLAIM_EVIDENCE_BLOCKED",
  "CLAIM_EVIDENCE_PENDING",
  "NO_CLAIM_EVIDENCE",
  "CROSS_CLAIM_SUBSTITUTION_REJECTED",
  "SOURCE_DOMAIN_MISMATCH",
  "DUPLICATE_EVIDENCE_ID",
  "CONFLICTING_EVIDENCE",
  "IDENTICAL_EVIDENCE_COLLAPSED",
  "PM_DECISION_SUPERSEDES",
  "SUPERSESSION_TARGET_MISSING",
  "SUPERSESSION_TARGET_MISMATCH",
  "SUPERSESSION_NOT_ALLOWED",
  "SUPERSESSION_ORDER_INVALID",
  "PROVEN_REQUIRES_AUTHORITATIVE_SOURCE",
  "LIFECYCLE_ACTIVE",
  "LIFECYCLE_RETIREMENT_CANDIDATE",
  "LIFECYCLE_ORPHAN",
  "LIFECYCLE_AMBIGUOUS",
  "LIFECYCLE_NOT_PROVEN",
  "LIFECYCLE_IDENTITY_INCOMPLETE",
  "LIFECYCLE_DUPLICATE_BRANCH",
  "LIFECYCLE_DUPLICATE_WORKTREE",
  "LIFECYCLE_REPOSITORY_MISMATCH",
  "LIFECYCLE_REVIEW_REQUIRED",
] as const;
export type EngineeringRealityGovernanceReason = typeof ENGINEERING_REALITY_GOVERNANCE_REASONS[number];

export interface EngineeringClaimIdentity {
  readonly claimId: string;
  readonly domain: EngineeringClaimDomain;
  readonly kind: EngineeringClaimKind;
  readonly subject: string;
  readonly goalId: string | null;
  readonly goalVersionId: string | null;
  readonly repositoryBindingId: string | null;
}

export interface EngineeringClaimEvidenceSource {
  readonly domain: EngineeringClaimDomain;
  readonly reference: string;
  readonly revision: string | number | null;
}

export interface EngineeringClaimEvidence {
  readonly evidenceId: string;
  readonly claim: EngineeringClaimIdentity;
  readonly source: EngineeringClaimEvidenceSource;
  readonly authority: EngineeringClaimEvidenceAuthority;
  readonly status: EngineeringClaimStatus;
  readonly observedAt: string;
  readonly payloadDigest: string;
  /** Only a DECISION may explicitly supersede an earlier DECISION. */
  readonly supersedes: readonly string[];
}

export interface EngineeringClaimReconciliationInput {
  readonly claim: EngineeringClaimIdentity;
  readonly evidence: readonly EngineeringClaimEvidence[];
}

export interface EngineeringClaimReconciliation {
  readonly contractVersion: typeof ENGINEERING_REALITY_GOVERNANCE_CONTRACT_VERSION;
  readonly claim: EngineeringClaimIdentity;
  readonly state: EngineeringClaimResolutionState;
  readonly selectedEvidenceId: string | null;
  readonly activeEvidenceIds: readonly string[];
  readonly supersededEvidenceIds: readonly string[];
  readonly reasons: readonly EngineeringRealityGovernanceReason[];
  readonly contentDigest: string;
}

export const ENGINEERING_GIT_LIFECYCLE_STATES = [
  "ACTIVE",
  "RETIREMENT_CANDIDATE",
  "ORPHAN",
  "AMBIGUOUS",
  "NOT_PROVEN",
] as const;
export type EngineeringGitLifecycleState = typeof ENGINEERING_GIT_LIFECYCLE_STATES[number];

export const ENGINEERING_GIT_GOAL_STATES = ["ACTIVE", "TERMINAL", "UNKNOWN"] as const;
export type EngineeringGitGoalState = typeof ENGINEERING_GIT_GOAL_STATES[number];

export const ENGINEERING_GIT_CUSTODY_STATES = ["OPEN", "CLOSED", "UNKNOWN"] as const;
export type EngineeringGitCustodyState = typeof ENGINEERING_GIT_CUSTODY_STATES[number];

export const ENGINEERING_GIT_WRITER_STATES = ["ACTIVE", "RELEASED", "FENCED", "SUPERSEDED", "UNPROVEN"] as const;
export type EngineeringGitWriterState = typeof ENGINEERING_GIT_WRITER_STATES[number];

export const ENGINEERING_GIT_WORKTREE_STATES = ["CLEAN", "DIRTY", "UNKNOWN"] as const;
export type EngineeringGitWorktreeState = typeof ENGINEERING_GIT_WORKTREE_STATES[number];

export interface RepositoryLifecycleObservation {
  readonly observationId: string;
  readonly repositoryId: string;
  readonly branchRef: string | null;
  /** Digest only; raw local paths are intentionally not part of this contract. */
  readonly worktreePathDigest: string | null;
  readonly head: string | null;
  readonly goalId: string | null;
  readonly goalVersionId: string | null;
  readonly goalState: EngineeringGitGoalState;
  readonly custodyState: EngineeringGitCustodyState;
  readonly writerState: EngineeringGitWriterState;
  readonly worktreeState: EngineeringGitWorktreeState;
  readonly uniqueCommits: readonly string[];
}

export interface RepositoryLifecycleClassification {
  readonly observationId: string;
  readonly state: EngineeringGitLifecycleState;
  readonly goalId: string | null;
  readonly branchRef: string | null;
  readonly worktreePathDigest: string | null;
  readonly uniqueCommitCount: number | null;
  readonly reasons: readonly EngineeringRealityGovernanceReason[];
}

export interface RepositoryLifecycleReconciliationInput {
  readonly repositoryId: string;
  readonly observations: readonly RepositoryLifecycleObservation[];
}

export interface RepositoryLifecycleReconciliation {
  readonly contractVersion: typeof ENGINEERING_REALITY_GOVERNANCE_CONTRACT_VERSION;
  readonly repositoryId: string;
  readonly entries: readonly RepositoryLifecycleClassification[];
  readonly summary: {
    readonly active: number;
    readonly retirementCandidates: number;
    readonly orphans: number;
    readonly ambiguous: number;
    readonly notProven: number;
  };
  readonly nextAction: "CONTINUE_ALLOWED" | "REVIEW_REPOSITORY_LIFECYCLE" | "PM_DECISION_REQUIRED";
  readonly contentDigest: string;
}

export interface EngineeringRealityGovernanceProjectionInput {
  readonly claimReconciliation?: EngineeringClaimReconciliation | null;
  readonly repositoryLifecycle?: RepositoryLifecycleReconciliation | null;
}

/**
 * Runtime/readback inputs for the bounded producer.  Callers provide already
 * collected facts; reconciliation remains the single normalization owner.
 * Omitted or malformed inputs are deliberately left NOT_PROVEN.
 */
export interface EngineeringRealityGovernanceRuntimeInput {
  readonly claim?: EngineeringClaimReconciliationInput | null;
  readonly repositoryLifecycle?: RepositoryLifecycleReconciliationInput | null;
}

export interface EngineeringRealityGovernanceProjection {
  readonly contractVersion: typeof ENGINEERING_REALITY_GOVERNANCE_CONTRACT_VERSION;
  readonly state: "PROVEN" | "PARTIAL" | "NOT_PROVEN" | "CONFLICTED";
  readonly claimReconciliation: EngineeringClaimReconciliation | null;
  readonly repositoryLifecycle: RepositoryLifecycleReconciliation | null;
  readonly blockers: readonly string[];
  readonly nextAction: "CONTINUE_ALLOWED" | "REVIEW_REPOSITORY_LIFECYCLE" | "PM_DECISION_REQUIRED" | "NOT_PROVEN";
  readonly projectionAuthority: { readonly canGrantExecution: false };
  readonly contentDigest: string;
}

const SHA256 = /^[a-f0-9]{64}$/iu;
const COMMIT = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu;

function fail(message: string): never {
  throw new Error(`ENGINEERING_REALITY_GOVERNANCE_INVALID:${message}`);
}

function record(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(`${name}_MUST_BE_OBJECT`);
  return value as Record<string, unknown>;
}

function exact(value: Record<string, unknown>, keys: readonly string[], name: string): void {
  const allowed = new Set(keys);
  for (const key of Object.keys(value)) if (!allowed.has(key)) fail(`${name}_UNKNOWN_FIELD_${key}`);
  for (const key of keys) if (!Object.prototype.hasOwnProperty.call(value, key)) fail(`${name}_MISSING_FIELD_${key}`);
}

function text(value: unknown, name: string): string {
  if (typeof value !== "string" || value.trim().length === 0) fail(`${name}_REQUIRED`);
  return value.trim();
}

function nullableText(value: unknown, name: string): string | null {
  if (value === null) return null;
  return text(value, name);
}

function enumValue<T extends string>(value: unknown, values: readonly T[], name: string): T {
  if (typeof value !== "string" || !values.includes(value as T)) fail(`${name}_UNSUPPORTED`);
  return value as T;
}

function nullableRevision(value: unknown, name: string): string | number | null {
  if (value === null) return null;
  if (typeof value === "string") return text(value, name);
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return value;
  fail(`${name}_INVALID`);
}

function digestValue(value: unknown, name: string): string {
  const normalized = text(value, name).toLowerCase();
  if (!SHA256.test(normalized)) fail(`${name}_MUST_BE_SHA256`);
  return normalized;
}

function commitValue(value: unknown, name: string): string {
  const normalized = text(value, name).toLowerCase();
  if (!COMMIT.test(normalized)) fail(`${name}_MUST_BE_COMMIT`);
  return normalized;
}

function timestamp(value: unknown, name: string): string {
  const normalized = text(value, name);
  if (!Number.isFinite(Date.parse(normalized))) fail(`${name}_MUST_BE_TIMESTAMP`);
  return normalized;
}

function sha256(value: unknown): string {
  return createHash("sha256")
    .update(Buffer.from(canonicalContractBytes("ENGINEERING_REALITY_GOVERNANCE", [["payload", JSON.stringify(value)]])))
    .digest("hex");
}

function sameClaim(left: EngineeringClaimIdentity, right: EngineeringClaimIdentity): boolean {
  return left.claimId === right.claimId
    && left.domain === right.domain
    && left.kind === right.kind
    && left.subject === right.subject
    && left.goalId === right.goalId
    && left.goalVersionId === right.goalVersionId
    && left.repositoryBindingId === right.repositoryBindingId;
}

function claimCore(value: EngineeringClaimIdentity): EngineeringClaimIdentity {
  return {
    claimId: text(value.claimId, "claim.claimId"),
    domain: enumValue(value.domain, ENGINEERING_CLAIM_DOMAINS, "claim.domain"),
    kind: enumValue(value.kind, ENGINEERING_CLAIM_KINDS, "claim.kind"),
    subject: text(value.subject, "claim.subject"),
    goalId: nullableText(value.goalId, "claim.goalId"),
    goalVersionId: nullableText(value.goalVersionId, "claim.goalVersionId"),
    repositoryBindingId: nullableText(value.repositoryBindingId, "claim.repositoryBindingId"),
  };
}

export function parseEngineeringClaimIdentity(value: unknown): EngineeringClaimIdentity {
  const root = record(value, "claim");
  exact(root, ["claimId", "domain", "kind", "subject", "goalId", "goalVersionId", "repositoryBindingId"], "claim");
  return claimCore(root as unknown as EngineeringClaimIdentity);
}

export function parseEngineeringClaimEvidence(value: unknown): EngineeringClaimEvidence {
  const root = record(value, "evidence");
  exact(root, ["evidenceId", "claim", "source", "authority", "status", "observedAt", "payloadDigest", "supersedes"], "evidence");
  const source = record(root.source, "evidence.source");
  exact(source, ["domain", "reference", "revision"], "evidence.source");
  if (!Array.isArray(root.supersedes) || root.supersedes.length > 32) fail("evidence.supersedes_MUST_BE_BOUNDED_ARRAY");
  const supersedes = root.supersedes.map((item, index) => text(item, `evidence.supersedes[${index}]`));
  if (new Set(supersedes).size !== supersedes.length) fail("evidence.supersedes_MUST_BE_UNIQUE");
  const evidenceId = text(root.evidenceId, "evidence.evidenceId");
  if (supersedes.includes(evidenceId)) fail("evidence.supersedes_SELF_REFERENCE");
  return {
    evidenceId,
    claim: parseEngineeringClaimIdentity(root.claim),
    source: {
      domain: enumValue(source.domain, ENGINEERING_CLAIM_DOMAINS, "evidence.source.domain"),
      reference: text(source.reference, "evidence.source.reference"),
      revision: nullableRevision(source.revision, "evidence.source.revision"),
    },
    authority: enumValue(root.authority, ENGINEERING_CLAIM_EVIDENCE_AUTHORITIES, "evidence.authority"),
    status: enumValue(root.status, ENGINEERING_CLAIM_STATUSES, "evidence.status"),
    observedAt: timestamp(root.observedAt, "evidence.observedAt"),
    payloadDigest: digestValue(root.payloadDigest, "evidence.payloadDigest"),
    supersedes,
  };
}

export function engineeringClaimReconciliationDigest(value: EngineeringClaimReconciliation): string {
  const { contentDigest: _ignored, ...core } = value;
  return sha256(core);
}

function evidenceFingerprint(value: EngineeringClaimEvidence): string {
  return JSON.stringify({ authority: value.authority, status: value.status, payloadDigest: value.payloadDigest });
}

function reconciliationResult(
  claim: EngineeringClaimIdentity,
  state: EngineeringClaimResolutionState,
  selectedEvidenceId: string | null,
  activeEvidenceIds: readonly string[],
  supersededEvidenceIds: readonly string[],
  reasons: readonly EngineeringRealityGovernanceReason[],
): EngineeringClaimReconciliation {
  const core = {
    contractVersion: ENGINEERING_REALITY_GOVERNANCE_CONTRACT_VERSION,
    claim,
    state,
    selectedEvidenceId,
    activeEvidenceIds: [...activeEvidenceIds],
    supersededEvidenceIds: [...supersededEvidenceIds],
    reasons: [...new Set(reasons)],
  } as const;
  return { ...core, contentDigest: sha256(core) };
}

/**
 * Reconcile one exact claim.  Evidence for another claim, even if newer or
 * more authoritative-looking, is retained only as a rejection reason and can
 * never satisfy this claim.
 */
export function reconcileEngineeringClaim(input: EngineeringClaimReconciliationInput): EngineeringClaimReconciliation {
  const claim = parseEngineeringClaimIdentity(input.claim);
  if (!Array.isArray(input.evidence) || input.evidence.length > 128) fail("evidence_MUST_BE_BOUNDED_ARRAY");
  const reasons: EngineeringRealityGovernanceReason[] = [];
  const byId = new Map<string, EngineeringClaimEvidence>();
  const matching: EngineeringClaimEvidence[] = [];
  let duplicateEvidence = false;

  for (const raw of input.evidence) {
    const evidence = parseEngineeringClaimEvidence(raw);
    if (byId.has(evidence.evidenceId)) {
      duplicateEvidence = true;
      reasons.push("DUPLICATE_EVIDENCE_ID");
      continue;
    }
    byId.set(evidence.evidenceId, evidence);
    if (!sameClaim(evidence.claim, claim)) {
      reasons.push("CROSS_CLAIM_SUBSTITUTION_REJECTED");
      continue;
    }
    if (evidence.source.domain !== claim.domain) {
      reasons.push("SOURCE_DOMAIN_MISMATCH");
      continue;
    }
    matching.push(evidence);
  }

  const superseded = new Set<string>();
  let invalidSupersession = false;
  for (const evidence of matching) {
    if (evidence.supersedes.length === 0) continue;
    if (claim.kind !== "DECISION") {
      invalidSupersession = true;
      reasons.push("SUPERSESSION_NOT_ALLOWED");
      continue;
    }
    for (const targetId of evidence.supersedes) {
      const target = byId.get(targetId);
      if (!target) {
        invalidSupersession = true;
        reasons.push("SUPERSESSION_TARGET_MISSING");
        continue;
      }
      if (!sameClaim(target.claim, claim) || target.claim.kind !== "DECISION") {
        invalidSupersession = true;
        reasons.push("SUPERSESSION_TARGET_MISMATCH");
        continue;
      }
      if (Date.parse(evidence.observedAt) <= Date.parse(target.observedAt)) {
        invalidSupersession = true;
        reasons.push("SUPERSESSION_ORDER_INVALID");
        continue;
      }
      superseded.add(targetId);
      reasons.push("PM_DECISION_SUPERSEDES");
    }
  }

  const active = matching.filter(item => !superseded.has(item.evidenceId));
  const activeIds = active.map(item => item.evidenceId).sort();
  const supersededIds = [...superseded].sort();
  if (duplicateEvidence || invalidSupersession) {
    return reconciliationResult(claim, "NOT_PROVEN", null, activeIds, supersededIds, reasons);
  }
  if (active.length === 0) {
    return reconciliationResult(claim, "NOT_PROVEN", null, [], supersededIds, [ ...reasons, "NO_CLAIM_EVIDENCE" ]);
  }

  const fingerprints = new Set(active.map(evidenceFingerprint));
  if (fingerprints.size > 1) {
    return reconciliationResult(claim, "CONFLICTED", null, activeIds, supersededIds, [ ...reasons, "CONFLICTING_EVIDENCE" ]);
  }
  if (active.length > 1) reasons.push("IDENTICAL_EVIDENCE_COLLAPSED");
  const selected = [...active].sort((left, right) => Date.parse(right.observedAt) - Date.parse(left.observedAt))[0];
  if (selected.status === "PROVEN" && selected.authority !== "AUTHORITATIVE") {
    return reconciliationResult(claim, "NOT_PROVEN", null, activeIds, supersededIds, [ ...reasons, "PROVEN_REQUIRES_AUTHORITATIVE_SOURCE" ]);
  }
  const state: EngineeringClaimResolutionState = selected.status;
  const reason = state === "PROVEN"
    ? "CLAIM_EVIDENCE_SELECTED"
    : state === "PENDING"
      ? "CLAIM_EVIDENCE_PENDING"
      : state === "BLOCKED"
        ? "CLAIM_EVIDENCE_BLOCKED"
        : state === "UNAVAILABLE"
          ? "CLAIM_EVIDENCE_UNAVAILABLE"
          : "CLAIM_EVIDENCE_NOT_PROVEN";
  return reconciliationResult(claim, state, selected.evidenceId, activeIds, supersededIds, [ ...reasons, reason ]);
}

function parseObservation(value: RepositoryLifecycleObservation): RepositoryLifecycleObservation {
  const root = record(value, "observation");
  exact(root, ["observationId", "repositoryId", "branchRef", "worktreePathDigest", "head", "goalId", "goalVersionId", "goalState", "custodyState", "writerState", "worktreeState", "uniqueCommits"], "observation");
  if (!Array.isArray(root.uniqueCommits) || root.uniqueCommits.length > 256) fail("observation.uniqueCommits_MUST_BE_BOUNDED_ARRAY");
  const uniqueCommits = root.uniqueCommits.map((item, index) => commitValue(item, `observation.uniqueCommits[${index}]`));
  if (new Set(uniqueCommits).size !== uniqueCommits.length) fail("observation.uniqueCommits_MUST_BE_UNIQUE");
  const branchRef = nullableText(root.branchRef, "observation.branchRef");
  const worktreePathDigest = root.worktreePathDigest === null ? null : digestValue(root.worktreePathDigest, "observation.worktreePathDigest");
  const head = root.head === null ? null : commitValue(root.head, "observation.head");
  const goalId = nullableText(root.goalId, "observation.goalId");
  const goalVersionId = nullableText(root.goalVersionId, "observation.goalVersionId");
  if ((goalId === null) !== (goalVersionId === null)) fail("observation.goal_identity_MUST_BE_COMPLETE");
  return {
    observationId: text(root.observationId, "observation.observationId"),
    repositoryId: text(root.repositoryId, "observation.repositoryId"),
    branchRef,
    worktreePathDigest,
    head,
    goalId,
    goalVersionId,
    goalState: enumValue(root.goalState, ENGINEERING_GIT_GOAL_STATES, "observation.goalState"),
    custodyState: enumValue(root.custodyState, ENGINEERING_GIT_CUSTODY_STATES, "observation.custodyState"),
    writerState: enumValue(root.writerState, ENGINEERING_GIT_WRITER_STATES, "observation.writerState"),
    worktreeState: enumValue(root.worktreeState, ENGINEERING_GIT_WORKTREE_STATES, "observation.worktreeState"),
    uniqueCommits,
  };
}

function lifecycleClassification(
  observation: RepositoryLifecycleObservation,
  state: EngineeringGitLifecycleState,
  reasons: readonly EngineeringRealityGovernanceReason[],
): RepositoryLifecycleClassification {
  return {
    observationId: observation.observationId,
    state,
    goalId: observation.goalId,
    branchRef: observation.branchRef,
    worktreePathDigest: observation.worktreePathDigest,
    uniqueCommitCount: observation.head === null ? null : observation.uniqueCommits.length,
    reasons: [...new Set(reasons)],
  };
}

export function classifyRepositoryLifecycleObservation(input: RepositoryLifecycleObservation): RepositoryLifecycleClassification {
  const observation = parseObservation(input);
  const identityComplete = observation.branchRef !== null && observation.worktreePathDigest !== null && observation.head !== null;
  if (!identityComplete || observation.goalState === "UNKNOWN" || observation.custodyState === "UNKNOWN" || observation.worktreeState === "UNKNOWN") {
    return lifecycleClassification(observation, "NOT_PROVEN", ["LIFECYCLE_NOT_PROVEN", "LIFECYCLE_IDENTITY_INCOMPLETE"]);
  }
  if (observation.goalId === null) {
    if (observation.custodyState === "CLOSED" && observation.writerState === "RELEASED" && observation.worktreeState === "CLEAN" && observation.uniqueCommits.length === 0) {
      return lifecycleClassification(observation, "ORPHAN", ["LIFECYCLE_ORPHAN"]);
    }
    return lifecycleClassification(observation, "AMBIGUOUS", ["LIFECYCLE_AMBIGUOUS"]);
  }
  if (observation.goalState === "TERMINAL" && observation.custodyState === "CLOSED" && observation.writerState === "RELEASED" && observation.worktreeState === "CLEAN" && observation.uniqueCommits.length === 0) {
    return lifecycleClassification(observation, "RETIREMENT_CANDIDATE", ["LIFECYCLE_RETIREMENT_CANDIDATE"]);
  }
  if (observation.goalState === "ACTIVE" || observation.custodyState === "OPEN" || observation.writerState === "ACTIVE") {
    return lifecycleClassification(observation, "ACTIVE", ["LIFECYCLE_ACTIVE"]);
  }
  return lifecycleClassification(observation, "NOT_PROVEN", ["LIFECYCLE_NOT_PROVEN"]);
}

function lifecycleDigest(value: unknown): string {
  return sha256(value);
}

export function repositoryLifecycleReconciliationDigest(value: RepositoryLifecycleReconciliation): string {
  const { contentDigest: _ignored, ...core } = value;
  return lifecycleDigest(core);
}

/**
 * Inventory is read-only.  Duplicate branch/worktree identities are surfaced
 * as AMBIGUOUS; no deletion or retirement operation is implied.
 */
export function reconcileRepositoryLifecycle(input: RepositoryLifecycleReconciliationInput): RepositoryLifecycleReconciliation {
  const repositoryId = text(input.repositoryId, "repositoryId");
  if (!Array.isArray(input.observations) || input.observations.length > 256) fail("observations_MUST_BE_BOUNDED_ARRAY");
  const observations = input.observations.map(parseObservation);
  const entries = observations.map(classifyRepositoryLifecycleObservation);
  const byBranch = new Map<string, number[]>();
  const byWorktree = new Map<string, number[]>();
  observations.forEach((observation, index) => {
    if (observation.repositoryId !== repositoryId) {
      entries[index] = lifecycleClassification(observation, "AMBIGUOUS", ["LIFECYCLE_REPOSITORY_MISMATCH", "LIFECYCLE_AMBIGUOUS"]);
    }
    if (observation.branchRef) byBranch.set(observation.branchRef, [...(byBranch.get(observation.branchRef) ?? []), index]);
    if (observation.worktreePathDigest) byWorktree.set(observation.worktreePathDigest, [...(byWorktree.get(observation.worktreePathDigest) ?? []), index]);
  });
  const ambiguous = new Set<number>();
  for (const indexes of byBranch.values()) if (indexes.length > 1) indexes.forEach(index => ambiguous.add(index));
  for (const indexes of byWorktree.values()) if (indexes.length > 1) indexes.forEach(index => ambiguous.add(index));
  for (const index of ambiguous) {
    const reasons = [ ...entries[index].reasons, "LIFECYCLE_AMBIGUOUS" as const ];
    if (observations.filter(item => item.branchRef === observations[index].branchRef).length > 1) reasons.push("LIFECYCLE_DUPLICATE_BRANCH");
    if (observations.filter(item => item.worktreePathDigest === observations[index].worktreePathDigest).length > 1) reasons.push("LIFECYCLE_DUPLICATE_WORKTREE");
    entries[index] = lifecycleClassification(observations[index], "AMBIGUOUS", reasons);
  }
  const summary = {
    active: entries.filter(entry => entry.state === "ACTIVE").length,
    retirementCandidates: entries.filter(entry => entry.state === "RETIREMENT_CANDIDATE").length,
    orphans: entries.filter(entry => entry.state === "ORPHAN").length,
    ambiguous: entries.filter(entry => entry.state === "AMBIGUOUS").length,
    notProven: entries.filter(entry => entry.state === "NOT_PROVEN").length,
  } as const;
  const nextAction = summary.ambiguous > 0 || summary.notProven > 0
    ? "PM_DECISION_REQUIRED" as const
    : summary.retirementCandidates > 0 || summary.orphans > 0
      ? "REVIEW_REPOSITORY_LIFECYCLE" as const
      : "CONTINUE_ALLOWED" as const;
  const core = {
    contractVersion: ENGINEERING_REALITY_GOVERNANCE_CONTRACT_VERSION,
    repositoryId,
    entries,
    summary,
    nextAction,
  } as const;
  return { ...core, contentDigest: lifecycleDigest(core) };
}

export function projectEngineeringRealityGovernance(
  input: EngineeringRealityGovernanceProjectionInput = {},
): EngineeringRealityGovernanceProjection {
  const claim = input.claimReconciliation ?? null;
  const lifecycle = input.repositoryLifecycle ?? null;
  const blockers: string[] = [];
  if (!claim) blockers.push("CLAIM_RECONCILIATION_NOT_PROVEN");
  else if (claim.state === "CONFLICTED") blockers.push("CLAIM_EVIDENCE_CONFLICTED");
  else if (claim.state !== "PROVEN") blockers.push("CLAIM_EVIDENCE_NOT_PROVEN");
  if (!lifecycle) blockers.push("REPOSITORY_LIFECYCLE_NOT_PROVEN");
  else if (lifecycle.summary.ambiguous > 0) blockers.push("REPOSITORY_LIFECYCLE_AMBIGUOUS");
  else if (lifecycle.summary.notProven > 0) blockers.push("REPOSITORY_LIFECYCLE_NOT_PROVEN");
  const state: EngineeringRealityGovernanceProjection["state"] = blockers.some(reason => reason.includes("CONFLICTED"))
    ? "CONFLICTED"
    : blockers.length === 0
      ? "PROVEN"
      : claim || lifecycle
        ? "PARTIAL"
        : "NOT_PROVEN";
  const nextAction = state === "CONFLICTED"
    ? "PM_DECISION_REQUIRED"
    : lifecycle?.nextAction === "PM_DECISION_REQUIRED"
      ? "PM_DECISION_REQUIRED"
      : lifecycle?.nextAction === "REVIEW_REPOSITORY_LIFECYCLE"
        ? "REVIEW_REPOSITORY_LIFECYCLE"
        : blockers.length > 0
          ? "NOT_PROVEN"
          : "CONTINUE_ALLOWED";
  const core = {
    contractVersion: ENGINEERING_REALITY_GOVERNANCE_CONTRACT_VERSION,
    state,
    claimReconciliation: claim,
    repositoryLifecycle: lifecycle,
    blockers,
    nextAction,
    projectionAuthority: { canGrantExecution: false as const },
  } as const;
  return { ...core, contentDigest: sha256(core) };
}

/**
 * Produce the PM-facing governance projection from bounded runtime/readback
 * inputs. Each source is reconciled independently so one malformed or missing
 * source cannot erase an otherwise valid source, and neither source grants
 * execution authority.
 */
export function reconcileEngineeringRealityGovernance(
  input: EngineeringRealityGovernanceRuntimeInput = {},
): EngineeringRealityGovernanceProjection {
  let claimReconciliation: EngineeringClaimReconciliation | null = null;
  let repositoryLifecycle: RepositoryLifecycleReconciliation | null = null;
  if (input.claim) {
    try {
      claimReconciliation = reconcileEngineeringClaim(input.claim);
    } catch {
      claimReconciliation = null;
    }
  }
  if (input.repositoryLifecycle) {
    try {
      repositoryLifecycle = reconcileRepositoryLifecycle(input.repositoryLifecycle);
    } catch {
      repositoryLifecycle = null;
    }
  }
  return projectEngineeringRealityGovernance({ claimReconciliation, repositoryLifecycle });
}
