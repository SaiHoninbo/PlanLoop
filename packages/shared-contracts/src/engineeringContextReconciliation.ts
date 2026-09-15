import { createHash } from "node:crypto";
import { canonicalContractBytes } from "./canonical.js";

/** Provider-neutral decisions for a reconnect/resume readback. */
export const ENGINEERING_RECONCILIATION_DECISIONS = [
  "CONTINUE_ALLOWED",
  "RECONCILE_AND_CONTINUE",
  "PM_DECISION_REQUIRED",
] as const;
export type EngineeringReconciliationDecision = typeof ENGINEERING_RECONCILIATION_DECISIONS[number];

export const ENGINEERING_RECONCILIATION_REASON_CODES = [
  "IDENTITY_MATCH",
  "FRESH_RUNTIME_BINDING",
  "COMPATIBLE_HEAD_ADVANCEMENT",
  "BOUNDED_DIRTY_RECONCILIATION",
  "GOAL_IDENTITY_MISMATCH",
  "REPOSITORY_IDENTITY_MISMATCH",
  "REPOSITORY_BINDING_MISMATCH",
  "BRANCH_MISMATCH",
  "WORKTREE_MISMATCH",
  "FILESYSTEM_IDENTITY_CHANGED",
  "FILESYSTEM_IDENTITY_INCOMPLETE",
  "HEAD_LINEAGE_DIVERGED",
  "HEAD_LINEAGE_NOT_PROVEN",
  "DIRTY_STATE_CHANGED",
  "WRITER_CUSTODY_CONFLICT",
  "WRITER_CUSTODY_REFRESHED",
  "AUTHORITY_REVISION_CONFLICT",
  "AUTHORITY_REVISION_REFRESHED",
  "RUNTIME_BINDING_UNAVAILABLE",
  "LOCAL_REPOSITORY_UNAVAILABLE",
  "TERMINAL_WORK_IDENTITY",
  "REQUIRED_FACT_NOT_PROVEN",
] as const;
export type EngineeringReconciliationReasonCode = typeof ENGINEERING_RECONCILIATION_REASON_CODES[number];

export type EngineeringFactStatus = "PROVEN" | "NOT_PROVEN" | "UNAVAILABLE";
export type EngineeringHeadLineage = "SAME" | "COMPATIBLE_ADVANCEMENT" | "DIVERGED" | "NOT_PROVEN";
export type EngineeringDirtyChange = "UNCHANGED" | "BOUNDED" | "MATERIAL" | "NOT_PROVEN";
export type EngineeringCompatibility = "MATCH" | "MISMATCH" | "REFRESHED" | "NOT_PROVEN";

/**
 * Facts are observations, not capabilities.  A missing fact is deliberately
 * represented as null/NOT_PROVEN so a reconnect cannot become authorization.
 */
export interface EngineeringContinuationFacts {
  readonly previousGoalId: string | null;
  readonly currentGoalId: string | null;
  readonly previousGoalVersionId: string | null;
  readonly currentGoalVersionId: string | null;
  readonly previousRepositoryId: string | null;
  readonly currentRepositoryId: string | null;
  readonly previousRepositoryBindingId: string | null;
  readonly currentRepositoryBindingId: string | null;
  readonly previousBranch: string | null;
  readonly currentBranch: string | null;
  readonly previousWorktree: string | null;
  readonly currentWorktree: string | null;
  /** Optional observation-scoped physical worktree identity. */
  readonly previousFilesystemDeviceId?: string | null;
  readonly currentFilesystemDeviceId?: string | null;
  readonly previousFilesystemInode?: string | null;
  readonly currentFilesystemInode?: string | null;
  readonly headLineage: EngineeringHeadLineage;
  readonly previousHead: string | null;
  readonly currentHead: string | null;
  readonly previousDirtyDigest: string | null;
  readonly currentDirtyDigest: string | null;
  readonly dirtyChange: EngineeringDirtyChange;
  readonly writerCustody: EngineeringCompatibility;
  readonly previousWriterLeaseId: string | null;
  readonly currentWriterLeaseId: string | null;
  readonly authorityRevision: EngineeringCompatibility;
  readonly runtimeBinding: EngineeringCompatibility;
  /** Runtime binding is required only for continuations that actually resume runtime work. */
  readonly runtimeRequired?: boolean;
  readonly localRepository: EngineeringFactStatus;
  readonly goalTerminal: boolean | null;
  readonly executionRunTerminal: boolean | null;
  readonly workIdentityTerminal: boolean | null;
}

export interface EngineeringReconciliationResult {
  readonly decision: EngineeringReconciliationDecision;
  readonly reasons: readonly EngineeringReconciliationReasonCode[];
  readonly contentDigest: string;
}

const SHA256 = /^[a-f0-9]{64}$/iu;
const HEAD = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu;

function digest(value: unknown): string {
  return createHash("sha256").update(Buffer.from(canonicalContractBytes("ENGINEERING_RECONCILIATION", [["payload", JSON.stringify(value)]]))).digest("hex");
}

function result(decision: EngineeringReconciliationDecision, reasons: EngineeringReconciliationReasonCode[]): EngineeringReconciliationResult {
  const core = { decision, reasons: [...new Set(reasons)] };
  return { ...core, contentDigest: digest(core) };
}

function mismatch(left: string | null, right: string | null): boolean {
  return left !== null && right !== null && left !== right;
}

function missingPair(left: string | null, right: string | null): boolean {
  return left === null || right === null;
}

/**
 * Decide whether an existing run may be resumed after a fresh readback.
 * This function never grants a lease, execution authority, or mutation.
 */
export function evaluateEngineeringReconciliation(input: EngineeringContinuationFacts): EngineeringReconciliationResult {
  const reasons: EngineeringReconciliationReasonCode[] = [];
  let requiresReconcile = false;

  if (input.goalTerminal === true || input.executionRunTerminal === true || input.workIdentityTerminal === true) {
    return result("PM_DECISION_REQUIRED", ["TERMINAL_WORK_IDENTITY"]);
  }
  if (input.localRepository === "UNAVAILABLE") return result("PM_DECISION_REQUIRED", ["LOCAL_REPOSITORY_UNAVAILABLE"]);

  const identityPairs: Array<[string | null, string | null, EngineeringReconciliationReasonCode]> = [
    [input.previousGoalId, input.currentGoalId, "GOAL_IDENTITY_MISMATCH"],
    [input.previousGoalVersionId, input.currentGoalVersionId, "GOAL_IDENTITY_MISMATCH"],
    [input.previousRepositoryId, input.currentRepositoryId, "REPOSITORY_IDENTITY_MISMATCH"],
    [input.previousRepositoryBindingId, input.currentRepositoryBindingId, "REPOSITORY_BINDING_MISMATCH"],
    [input.previousBranch, input.currentBranch, "BRANCH_MISMATCH"],
    [input.previousWorktree, input.currentWorktree, "WORKTREE_MISMATCH"],
  ];
  for (const [previous, current, reason] of identityPairs) {
    if (mismatch(previous, current)) return result("PM_DECISION_REQUIRED", [reason]);
    if (missingPair(previous, current)) return result("PM_DECISION_REQUIRED", ["REQUIRED_FACT_NOT_PROVEN"]);
  }
  reasons.push("IDENTITY_MATCH");

  const physicalValues = [input.previousFilesystemDeviceId, input.previousFilesystemInode, input.currentFilesystemDeviceId, input.currentFilesystemInode];
  const anyPhysicalIdentity = physicalValues.some(value => value !== undefined);
  if (anyPhysicalIdentity) {
    const previousComplete = input.previousFilesystemDeviceId !== undefined && input.previousFilesystemDeviceId !== null
      && input.previousFilesystemInode !== undefined && input.previousFilesystemInode !== null;
    const currentComplete = input.currentFilesystemDeviceId !== undefined && input.currentFilesystemDeviceId !== null
      && input.currentFilesystemInode !== undefined && input.currentFilesystemInode !== null;
    if (!previousComplete || !currentComplete) return result("PM_DECISION_REQUIRED", ["FILESYSTEM_IDENTITY_INCOMPLETE"]);
    if (input.previousFilesystemDeviceId !== input.currentFilesystemDeviceId || input.previousFilesystemInode !== input.currentFilesystemInode) {
      requiresReconcile = true;
      reasons.push("FILESYSTEM_IDENTITY_CHANGED");
    }
  }

  if (input.headLineage === "DIVERGED") return result("PM_DECISION_REQUIRED", ["HEAD_LINEAGE_DIVERGED"]);
  if (input.headLineage === "NOT_PROVEN") return result("PM_DECISION_REQUIRED", ["HEAD_LINEAGE_NOT_PROVEN"]);
  if (missingPair(input.previousHead, input.currentHead) || typeof input.previousHead !== "string" || typeof input.currentHead !== "string" || !HEAD.test(input.previousHead) || !HEAD.test(input.currentHead)) {
    return result("PM_DECISION_REQUIRED", ["REQUIRED_FACT_NOT_PROVEN"]);
  }
  if (input.headLineage === "COMPATIBLE_ADVANCEMENT") {
    requiresReconcile = true;
    reasons.push("COMPATIBLE_HEAD_ADVANCEMENT");
  }

  if (input.dirtyChange === "MATERIAL" || input.dirtyChange === "NOT_PROVEN") {
    return result("PM_DECISION_REQUIRED", ["DIRTY_STATE_CHANGED"]);
  }
  if (input.dirtyChange === "BOUNDED") {
    requiresReconcile = true;
    reasons.push("BOUNDED_DIRTY_RECONCILIATION");
  }
  if (input.dirtyChange === "UNCHANGED" && input.previousDirtyDigest !== null && input.currentDirtyDigest !== null && input.previousDirtyDigest !== input.currentDirtyDigest) {
    return result("PM_DECISION_REQUIRED", ["DIRTY_STATE_CHANGED"]);
  }

  if (input.writerCustody === "MISMATCH" || input.writerCustody === "NOT_PROVEN") return result("PM_DECISION_REQUIRED", ["WRITER_CUSTODY_CONFLICT"]);
  if (missingPair(input.previousWriterLeaseId, input.currentWriterLeaseId) || input.previousWriterLeaseId !== input.currentWriterLeaseId) return result("PM_DECISION_REQUIRED", ["WRITER_CUSTODY_CONFLICT"]);
  if (input.writerCustody === "REFRESHED") {
    requiresReconcile = true;
    reasons.push("WRITER_CUSTODY_REFRESHED");
  }
  if (input.authorityRevision === "MISMATCH" || input.authorityRevision === "NOT_PROVEN") return result("PM_DECISION_REQUIRED", ["AUTHORITY_REVISION_CONFLICT"]);
  if (input.authorityRevision === "REFRESHED") {
    requiresReconcile = true;
    reasons.push("AUTHORITY_REVISION_REFRESHED");
  }
  if (input.runtimeRequired === true) {
    if (input.runtimeBinding === "MISMATCH" || input.runtimeBinding === "NOT_PROVEN") return result("PM_DECISION_REQUIRED", ["RUNTIME_BINDING_UNAVAILABLE"]);
    if (input.runtimeBinding === "REFRESHED") {
      requiresReconcile = true;
      reasons.push("FRESH_RUNTIME_BINDING");
    }
  }

  return result(requiresReconcile ? "RECONCILE_AND_CONTINUE" : "CONTINUE_ALLOWED", reasons);
}

export const ENGINEERING_EVIDENCE_APPLICABILITY_STATES = ["REUSABLE", "STALE", "INAPPLICABLE", "NOT_PROVEN"] as const;
export type EngineeringEvidenceApplicability = typeof ENGINEERING_EVIDENCE_APPLICABILITY_STATES[number];

export const ENGINEERING_EVIDENCE_APPLICABILITY_REASON_CODES = [
  "DEPENDENCY_METADATA_MISSING",
  "DEPENDENCY_CORRELATION_INCOMPLETE",
  "HEAD_CHANGED_OUTSIDE_DECLARED_DEPENDENCIES",
  "HEAD_CHANGED",
  "DECLARED_SOURCE_PATH_CHANGED",
  "DECLARED_DEPENDENCIES_MATCH",
  "EVIDENCE_EXPIRED",
  "FRESHNESS_METADATA_MISSING",
  "FRESHNESS_AS_OF_MISSING",
  "INVALID_AS_OF",
  "INVALID_OBSERVED_AT",
  "INVALID_EXPIRES_AT",
  "INVALID_MAX_AGE",
  "FRESHNESS_EXPIRY_CONFLICT",
  "OBSERVED_AFTER_AS_OF",
] as const;
export type EngineeringEvidenceApplicabilityReasonCode = typeof ENGINEERING_EVIDENCE_APPLICABILITY_REASON_CODES[number];

export interface EngineeringEvidenceDependencies {
  readonly goalVersionId?: string;
  readonly repositoryBindingId?: string;
  readonly head?: string;
  readonly branch?: string;
  readonly worktree?: string;
  readonly deviceId?: string;
  /** Observation-scoped physical worktree identity (never durable Repo identity). */
  readonly filesystemDeviceId?: string;
  readonly filesystemInode?: string;
  readonly environmentId?: string;
  readonly toolchain?: string;
  readonly runtime?: string;
  readonly authorityRevision?: number;
  readonly sourcePaths?: readonly string[];
  /** Optional explicit freshness metadata. Omitted means no age claim. */
  readonly observedAt?: string | null;
  readonly expiresAt?: string | null;
  /** Bounded freshness window, measured from observedAt. */
  readonly maxAgeMs?: number | null;
}

export interface EngineeringCurrentEvidenceContext {
  readonly goalVersionId?: string;
  readonly repositoryBindingId?: string;
  readonly head?: string;
  readonly branch?: string;
  readonly worktree?: string;
  readonly deviceId?: string;
  /** Observation-scoped physical worktree identity (never durable Repo identity). */
  readonly filesystemDeviceId?: string;
  readonly filesystemInode?: string;
  readonly environmentId?: string;
  readonly toolchain?: string;
  readonly runtime?: string;
  readonly authorityRevision?: number;
  readonly changedPaths?: readonly string[];
  /** Deterministic evaluation instant; Date.now() is never consulted. */
  readonly asOf?: string | number | null;
  /** Backward-compatible alias for asOf used by callers that model a clock. */
  readonly now?: string | number | null;
}

export interface EngineeringEvidenceApplicabilityInput {
  readonly evidence: EngineeringEvidenceDependencies;
  readonly current: EngineeringCurrentEvidenceContext;
  /** Deterministic evaluation instant; wall-clock time is never consulted. */
  readonly now?: string | number | null;
}

export interface EngineeringEvidenceApplicabilityResult {
  readonly applicability: EngineeringEvidenceApplicability;
  readonly reasons: readonly string[];
  readonly contentDigest: string;
}

function evidenceResult(applicability: EngineeringEvidenceApplicability, reasons: string[]): EngineeringEvidenceApplicabilityResult {
  const core = { applicability, reasons: [...new Set(reasons)] };
  return { ...core, contentDigest: digest(core) };
}

const MAX_EVIDENCE_MAX_AGE_MS = 31_536_000_000;

function parseTimestamp(value: string | number | null | undefined): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || value.trim().length === 0) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function evaluateEvidenceFreshness(input: EngineeringEvidenceApplicabilityInput): EngineeringEvidenceApplicabilityResult | null {
  const evidence = input.evidence;
  const current = input.current;
  const hasFreshnessMetadata = Object.prototype.hasOwnProperty.call(evidence, "observedAt")
    || Object.prototype.hasOwnProperty.call(evidence, "expiresAt")
    || Object.prototype.hasOwnProperty.call(evidence, "maxAgeMs");
  if (!hasFreshnessMetadata) return null;

  const observedAt = evidence.observedAt === undefined || evidence.observedAt === null ? null : parseTimestamp(evidence.observedAt);
  if (evidence.observedAt !== undefined && evidence.observedAt !== null && observedAt === null) return evidenceResult("NOT_PROVEN", ["INVALID_OBSERVED_AT"]);
  const asOfValue = input.now ?? current.asOf ?? current.now;
  const asOf = parseTimestamp(asOfValue);
  if (asOf === null) return evidenceResult("NOT_PROVEN", [asOfValue === undefined || asOfValue === null ? "FRESHNESS_AS_OF_MISSING" : "INVALID_AS_OF"]);
  if (observedAt !== null && asOf < observedAt) return evidenceResult("NOT_PROVEN", ["OBSERVED_AFTER_AS_OF"]);

  let expiresAt: number | null = null;
  if (evidence.expiresAt !== undefined && evidence.expiresAt !== null) {
    expiresAt = parseTimestamp(evidence.expiresAt);
    if (expiresAt === null) return evidenceResult("NOT_PROVEN", ["INVALID_EXPIRES_AT"]);
    if (observedAt !== null && expiresAt <= observedAt) return evidenceResult("NOT_PROVEN", ["INVALID_EXPIRES_AT"]);
  }
  if (evidence.maxAgeMs !== undefined && evidence.maxAgeMs !== null) {
    if (!Number.isInteger(evidence.maxAgeMs) || evidence.maxAgeMs <= 0 || evidence.maxAgeMs > MAX_EVIDENCE_MAX_AGE_MS) {
      return evidenceResult("NOT_PROVEN", ["INVALID_MAX_AGE"]);
    }
    if (observedAt === null) return evidenceResult("NOT_PROVEN", ["FRESHNESS_METADATA_MISSING"]);
    const maxAgeExpiry = observedAt + evidence.maxAgeMs;
    // Multiple freshness constraints compose conservatively: the earliest
    // deadline is authoritative (for example, a Cloud expiry can be earlier
    // than a local verifier max-age window).
    expiresAt = expiresAt === null ? maxAgeExpiry : Math.min(expiresAt, maxAgeExpiry);
  }
  if (expiresAt === null) return evidenceResult("NOT_PROVEN", ["FRESHNESS_METADATA_MISSING"]);
  if (asOf >= expiresAt) return evidenceResult("STALE", ["EVIDENCE_EXPIRED"]);
  return null;
}

/**
 * Compare only proven evidence dependencies. payloadDigest is intentionally
 * not a dependency: an unchanged payload cannot prove unchanged reality.
 */
export function evaluateEngineeringEvidenceApplicability(input: EngineeringEvidenceApplicabilityInput): EngineeringEvidenceApplicabilityResult {
  const evidence = input.evidence;
  const current = input.current;
  const dependencyKeys = ["goalVersionId", "repositoryBindingId", "head", "branch", "worktree", "deviceId", "filesystemDeviceId", "filesystemInode", "environmentId", "toolchain", "runtime", "authorityRevision"] as const;
  if (Object.keys(evidence).length === 0) return evidenceResult("NOT_PROVEN", ["DEPENDENCY_METADATA_MISSING"]);
  if ((evidence.filesystemDeviceId === undefined) !== (evidence.filesystemInode === undefined)
    || (current.filesystemDeviceId === undefined) !== (current.filesystemInode === undefined)) {
    return evidenceResult("NOT_PROVEN", ["DEPENDENCY_CORRELATION_INCOMPLETE"]);
  }

  // Applicability is claim-specific in the authoritative evidence record. In
  // this provider-neutral projection we require at least one correlation
  // identity, then compare only dependencies that the evidence actually
  // declares. A payload digest by itself is never a correlation identity.
  const declaredCorrelation = ["goalVersionId", "repositoryBindingId", "head", "branch", "worktree"] as const;
  if (evidence.goalVersionId === undefined || evidence.repositoryBindingId === undefined) return evidenceResult("NOT_PROVEN", ["DEPENDENCY_METADATA_MISSING"]);
  if (declaredCorrelation.some(key => evidence[key] !== undefined && current[key] === undefined)) return evidenceResult("NOT_PROVEN", ["DEPENDENCY_CORRELATION_INCOMPLETE"]);

  for (const key of ["deviceId", "filesystemDeviceId", "filesystemInode", "environmentId", "toolchain", "runtime"] as const) {
    if (evidence[key] !== undefined && current[key] !== undefined && evidence[key] !== current[key]) return evidenceResult("INAPPLICABLE", [`${key.toUpperCase()}_MISMATCH`]);
  }
  for (const key of ["goalVersionId", "repositoryBindingId", "branch", "worktree", "authorityRevision"] as const) {
    if (evidence[key] !== undefined && current[key] !== undefined && evidence[key] !== current[key]) return evidenceResult("STALE", [`${key.toUpperCase()}_CHANGED`]);
  }
  if (evidence.sourcePaths !== undefined && current.changedPaths !== undefined) {
    const changedSet = new Set(current.changedPaths);
    if (evidence.sourcePaths.some(path => changedSet.has(path))) return evidenceResult("STALE", ["DECLARED_SOURCE_PATH_CHANGED"]);
  }
  let headChangedOutsideDeclaredDependencies = false;
  if (evidence.head !== undefined && current.head !== undefined && evidence.head !== current.head) {
    const declared = evidence.sourcePaths;
    const changed = current.changedPaths;
    if (declared !== undefined && changed !== undefined) {
      const changedSet = new Set(changed);
      const affected = declared.some(path => changedSet.has(path));
      if (!affected) headChangedOutsideDeclaredDependencies = true;
      else return evidenceResult("STALE", ["HEAD_CHANGED"]);
    } else {
      return evidenceResult("STALE", ["HEAD_CHANGED"]);
    }
  }

  const missing = dependencyKeys.some(key => evidence[key] !== undefined && current[key] === undefined);
  if (missing) return evidenceResult("NOT_PROVEN", ["DEPENDENCY_CORRELATION_INCOMPLETE"]);
  const freshnessResult = evaluateEvidenceFreshness(input);
  if (freshnessResult !== null) return freshnessResult;
  if (headChangedOutsideDeclaredDependencies) return evidenceResult("REUSABLE", ["HEAD_CHANGED_OUTSIDE_DECLARED_DEPENDENCIES"]);
  return evidenceResult("REUSABLE", ["DECLARED_DEPENDENCIES_MATCH"]);
}

export function engineeringReconciliationDigest(value: EngineeringReconciliationResult): string {
  const { contentDigest: _digest, ...core } = value;
  return digest(core);
}

export function engineeringEvidenceApplicabilityDigest(value: EngineeringEvidenceApplicabilityResult): string {
  const { contentDigest: _digest, ...core } = value;
  return digest(core);
}

export function parseEngineeringReconciliationResult(value: unknown): EngineeringReconciliationResult {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid reconciliation result");
  const input = value as Record<string, unknown>;
  const keys = Object.keys(input);
  if (keys.some(key => !["decision", "reasons", "contentDigest"].includes(key))) throw new Error("Reconciliation result contains unknown field");
  if (!(ENGINEERING_RECONCILIATION_DECISIONS as readonly unknown[]).includes(input.decision)) throw new Error("Invalid reconciliation decision");
  if (!Array.isArray(input.reasons) || input.reasons.some(reason => !(ENGINEERING_RECONCILIATION_REASON_CODES as readonly unknown[]).includes(reason))) throw new Error("Invalid reconciliation reasons");
  if (typeof input.contentDigest !== "string" || !SHA256.test(input.contentDigest)) throw new Error("Invalid reconciliation digest");
  if (engineeringReconciliationDigest(input as unknown as EngineeringReconciliationResult) !== input.contentDigest) throw new Error("Reconciliation digest mismatch");
  return input as unknown as EngineeringReconciliationResult;
}
