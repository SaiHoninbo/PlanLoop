import { createHash } from "node:crypto";
import { canonicalJson } from "./goalBinding.js";

/**
 * Thin, evidence-only lifecycle contracts layered on top of GoalGitCustody and
 * WorktreeCustodyInventory.  This module never owns a worktree, writes Git, or
 * creates authority.  It only turns already-observed facts into bounded,
 * deterministic lifecycle decisions.
 */
export const GOAL_GIT_LIFECYCLE_CONTRACT_VERSION = "GOAL_GIT_LIFECYCLE_V1" as const;

export const GIT_LIFECYCLE_IDENTITY_STATES = ["ATTACHED", "DETACHED", "NOT_PROVEN"] as const;
export type GitLifecycleIdentityState = typeof GIT_LIFECYCLE_IDENTITY_STATES[number];

export const GIT_LIFECYCLE_IDENTITY_REASONS = [
  "ATTACHED_IDENTITY_PROVEN",
  "DETACHED_IDENTITY_PROVEN",
  "BRANCH_MISSING",
  "DETACHED_FLAG_MISMATCH",
  "HEAD_MISSING",
  "WORKTREE_PATH_DIGEST_MISSING",
  "STATUS_DIGEST_MISSING",
  "EXPECTED_HEAD_MISMATCH",
  "WORKTREE_OBSERVATION_INCOMPLETE",
] as const;
export type GitLifecycleIdentityReason = typeof GIT_LIFECYCLE_IDENTITY_REASONS[number];

export interface GitLifecycleIdentityInput {
  readonly branchRef: string | null;
  readonly detached: boolean;
  readonly head: string | null;
  readonly worktreePathDigest: string | null;
  readonly statusDigest: string | null;
  readonly observationComplete: boolean;
  readonly expectedHead?: string | null;
}

export interface GitLifecycleIdentityResult {
  readonly state: GitLifecycleIdentityState;
  readonly proven: boolean;
  readonly branchRef: string | null;
  readonly head: string | null;
  readonly worktreePathDigest: string | null;
  readonly reason: GitLifecycleIdentityReason;
}

export const GIT_PATH_OWNERSHIP_CLASSES = [
  "CURRENT_GOAL",
  "OTHER_ACTIVE_GOAL",
  "UNRELATED_PROVEN",
  "GENERATED_DISPOSABLE",
  "SUPERSEDED",
  "UNKNOWN_ORPHANED",
] as const;
export type GitPathOwnershipClass = typeof GIT_PATH_OWNERSHIP_CLASSES[number];

export const GIT_PATH_OVERLAP_CLASSES = ["OVERLAPPING_CURRENT_GOAL", "NON_OVERLAPPING", "UNKNOWN"] as const;
export type GitPathOverlapClass = typeof GIT_PATH_OVERLAP_CLASSES[number];

export const GIT_PATH_TERMINAL_DISPOSITIONS = [
  "UNRESOLVED",
  "COMMITTED",
  "ISOLATED",
  "REBIND_TO_PROVEN_CUSTODY",
  "EXPLICITLY_DISPOSITIONED",
  "CLEANED",
  "EXPLICITLY_RETAINED",
  "RETIRED",
  "DURABLE_ORPHAN_RECOVERY",
] as const;
export type GitPathTerminalDisposition = typeof GIT_PATH_TERMINAL_DISPOSITIONS[number];

export interface GitPathOwnershipEvidence {
  readonly path: string;
  readonly ownership: GitPathOwnershipClass;
  readonly overlap: GitPathOverlapClass;
  readonly disposition: GitPathTerminalDisposition;
  readonly evidenceRef: string;
  readonly evidenceDigest: string;
}

export interface GitPathOwnershipClassification extends GitPathOwnershipEvidence {
  readonly provenance: "AUTHORITATIVE_EVIDENCE" | "LOCAL_OBSERVATION_ONLY";
}

export interface GitPathOwnershipReconciliation {
  readonly contractVersion: typeof GOAL_GIT_LIFECYCLE_CONTRACT_VERSION;
  readonly observationDigest: string;
  readonly classifications: readonly GitPathOwnershipClassification[];
  readonly unknownOverlappingPaths: readonly string[];
  readonly scopeBlocking: boolean;
  readonly contentDigest: string;
}

export const GIT_ORPHAN_TERMINAL_DISPOSITIONS = ["REBIND_TO_PROVEN_CUSTODY", "DURABLE_ORPHAN_RECOVERY"] as const;
export type GitOrphanTerminalDisposition = typeof GIT_ORPHAN_TERMINAL_DISPOSITIONS[number];

export interface GitDurableOrphanRecoveryRecord {
  readonly contractVersion: typeof GOAL_GIT_LIFECYCLE_CONTRACT_VERSION;
  readonly recoveryId: string;
  readonly repositoryIdentity: string;
  readonly worktreePathDigest: string;
  readonly head: string;
  readonly statusDigest: string;
  readonly changedPathDigest: string;
  readonly pathManifest: readonly string[];
  readonly pathManifestDigest: string;
  readonly observedAt: string;
  readonly recoveryReason: string;
  readonly previousKnownCustody: string | null;
  readonly overlap: "NON_OVERLAPPING";
  readonly terminalDisposition: GitOrphanTerminalDisposition;
  readonly contentDigest: string;
}

export interface GoalGitLifecycleReconciliation {
  readonly contractVersion: typeof GOAL_GIT_LIFECYCLE_CONTRACT_VERSION;
  readonly status: "PASS" | "BLOCKED";
  readonly sourceCustodyClosed: boolean;
  readonly currentGoalUnresolvedDirty: number;
  /** Null means NOT_PROVEN until per-path byte-size evidence is supplied. */
  readonly currentGoalUncommittedBytes: null;
  readonly unknownOverlappingCustody: number;
  readonly otherGoalUnresolved: number;
  readonly unrelatedUnresolved: number;
  readonly generatedUnresolved: number;
  readonly supersededUnresolved: number;
  readonly unknownNonOverlappingUnresolved: number;
  readonly reasons: readonly string[];
  readonly contentDigest: string;
}

const SHA256 = /^[a-f0-9]{64}$/iu;
const COMMIT = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/u;
const PATH = /^[^\u0000\r\n]+$/u;

function fail(message: string): never {
  throw new Error(`GOAL_GIT_LIFECYCLE_INVALID:${message}`);
}

function text(value: unknown, name: string, max = 2048): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > max || !PATH.test(value)) fail(`${name}_REQUIRED`);
  return value;
}

function nullableText(value: unknown, name: string, max = 2048): string | null {
  if (value === null) return null;
  return text(value, name, max);
}

function digest(value: unknown, name: string): string {
  const normalized = text(value, name, 64).toLowerCase();
  if (!SHA256.test(normalized)) fail(`${name}_MUST_BE_SHA256`);
  return normalized;
}

function commit(value: unknown, name: string): string {
  const normalized = text(value, name, 64).toLowerCase();
  if (!COMMIT.test(normalized)) fail(`${name}_MUST_BE_COMMIT`);
  return normalized;
}

function timestamp(value: unknown, name: string): string {
  const normalized = text(value, name, 64);
  if (!/(?:Z|[+-][0-9]{2}:[0-9]{2})$/u.test(normalized) || !Number.isFinite(Date.parse(normalized))) fail(`${name}_MUST_BE_TIMESTAMP`);
  return new Date(normalized).toISOString();
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function contentDigest(value: unknown): string {
  return sha256(canonicalJson(value));
}

function nonNegativeInteger(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) fail(`${name}_MUST_BE_NON_NEGATIVE_INTEGER`);
  return value;
}

function reasons(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 32) fail("reasons_MUST_BE_BOUNDED_ARRAY");
  return value.map((item, index) => text(item, `reasons[${index}]`, 256));
}

/** Strict parser for lifecycle evidence transported through an existing custody record. */
export function parseGoalGitLifecycleReconciliation(value: unknown): GoalGitLifecycleReconciliation {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("lifecycleReconciliation_MUST_BE_OBJECT");
  const root = value as Record<string, unknown>;
  const expectedKeys = [
    "contractVersion", "status", "sourceCustodyClosed", "currentGoalUnresolvedDirty", "currentGoalUncommittedBytes",
    "unknownOverlappingCustody", "otherGoalUnresolved", "unrelatedUnresolved", "generatedUnresolved", "supersededUnresolved",
    "unknownNonOverlappingUnresolved", "reasons", "contentDigest",
  ] as const;
  for (const key of Object.keys(root)) if (!expectedKeys.includes(key as typeof expectedKeys[number])) fail(`lifecycleReconciliation_UNKNOWN_FIELD_${key}`);
  if (root.contractVersion !== GOAL_GIT_LIFECYCLE_CONTRACT_VERSION) fail("lifecycleReconciliation_CONTRACT_VERSION_UNSUPPORTED");
  if (root.status !== "PASS" && root.status !== "BLOCKED") fail("lifecycleReconciliation_STATUS_UNSUPPORTED");
  if (typeof root.sourceCustodyClosed !== "boolean") fail("lifecycleReconciliation_sourceCustodyClosed_MUST_BE_BOOLEAN");
  if (root.currentGoalUncommittedBytes !== null) fail("currentGoalUncommittedBytes_NOT_PROVEN_UNTIL_SIZE_EVIDENCE_EXISTS");
  const base = {
    contractVersion: GOAL_GIT_LIFECYCLE_CONTRACT_VERSION,
    status: root.status,
    sourceCustodyClosed: root.sourceCustodyClosed,
    currentGoalUnresolvedDirty: nonNegativeInteger(root.currentGoalUnresolvedDirty, "currentGoalUnresolvedDirty"),
    currentGoalUncommittedBytes: null,
    unknownOverlappingCustody: nonNegativeInteger(root.unknownOverlappingCustody, "unknownOverlappingCustody"),
    otherGoalUnresolved: nonNegativeInteger(root.otherGoalUnresolved, "otherGoalUnresolved"),
    unrelatedUnresolved: nonNegativeInteger(root.unrelatedUnresolved, "unrelatedUnresolved"),
    generatedUnresolved: nonNegativeInteger(root.generatedUnresolved, "generatedUnresolved"),
    supersededUnresolved: nonNegativeInteger(root.supersededUnresolved, "supersededUnresolved"),
    unknownNonOverlappingUnresolved: nonNegativeInteger(root.unknownNonOverlappingUnresolved, "unknownNonOverlappingUnresolved"),
    reasons: reasons(root.reasons),
  } as const;
  const suppliedDigest = digest(root.contentDigest, "contentDigest");
  const computedDigest = contentDigest(base);
  if (suppliedDigest !== computedDigest) fail("lifecycleReconciliation_CONTENT_DIGEST_MISMATCH");
  return { ...base, contentDigest: suppliedDigest };
}

export function evaluateGitLifecycleIdentity(input: GitLifecycleIdentityInput): GitLifecycleIdentityResult {
  const branchRef = nullableText(input.branchRef, "branchRef", 512);
  const head = input.head === null ? null : commit(input.head, "head");
  const worktreePathDigest = input.worktreePathDigest === null ? null : digest(input.worktreePathDigest, "worktreePathDigest");
  const statusDigest = input.statusDigest === null ? null : digest(input.statusDigest, "statusDigest");
  const expectedHead = input.expectedHead === undefined || input.expectedHead === null ? null : commit(input.expectedHead, "expectedHead");
  const base = { branchRef, head, worktreePathDigest };
  if (!input.observationComplete) return { ...base, state: "NOT_PROVEN", proven: false, reason: "WORKTREE_OBSERVATION_INCOMPLETE" };
  if (!head) return { ...base, state: "NOT_PROVEN", proven: false, reason: "HEAD_MISSING" };
  if (!worktreePathDigest) return { ...base, state: "NOT_PROVEN", proven: false, reason: "WORKTREE_PATH_DIGEST_MISSING" };
  if (!statusDigest) return { ...base, state: "NOT_PROVEN", proven: false, reason: "STATUS_DIGEST_MISSING" };
  if (expectedHead !== null && expectedHead !== head) return { ...base, state: "NOT_PROVEN", proven: false, reason: "EXPECTED_HEAD_MISMATCH" };
  if (branchRef === null && !input.detached) return { ...base, state: "NOT_PROVEN", proven: false, reason: "BRANCH_MISSING" };
  if (branchRef !== null && input.detached) return { ...base, state: "NOT_PROVEN", proven: false, reason: "DETACHED_FLAG_MISMATCH" };
  return branchRef === null
    ? { ...base, state: "DETACHED", proven: true, reason: "DETACHED_IDENTITY_PROVEN" }
    : { ...base, state: "ATTACHED", proven: true, reason: "ATTACHED_IDENTITY_PROVEN" };
}

function parseOwnershipEvidence(value: GitPathOwnershipEvidence): GitPathOwnershipEvidence {
  const path = text(value.path, "path", 4096);
  if (!GIT_PATH_OWNERSHIP_CLASSES.includes(value.ownership)) fail("ownership_UNSUPPORTED");
  if (!GIT_PATH_OVERLAP_CLASSES.includes(value.overlap)) fail("overlap_UNSUPPORTED");
  if (!GIT_PATH_TERMINAL_DISPOSITIONS.includes(value.disposition)) fail("disposition_UNSUPPORTED");
  return { path, ownership: value.ownership, overlap: value.overlap, disposition: value.disposition, evidenceRef: text(value.evidenceRef, "evidenceRef"), evidenceDigest: digest(value.evidenceDigest, "evidenceDigest") };
}

export function reconcileGitPathOwnership(input: {
  readonly changedPaths: readonly string[];
  readonly observationDigest: string;
  readonly evidence?: readonly GitPathOwnershipEvidence[];
}): GitPathOwnershipReconciliation {
  const observationDigest = digest(input.observationDigest, "observationDigest");
  const paths = [...new Set(input.changedPaths.map(path => text(path, "changedPath", 4096)))].sort();
  const changedSet = new Set(paths);
  const evidence = new Map<string, GitPathOwnershipEvidence>();
  for (const raw of input.evidence ?? []) {
    const parsed = parseOwnershipEvidence(raw);
    if (!changedSet.has(parsed.path)) fail("evidence_PATH_NOT_CHANGED");
    if (evidence.has(parsed.path)) fail("evidence_DUPLICATE_PATH");
    evidence.set(parsed.path, parsed);
  }
  const classifications = paths.map(path => {
    const current = evidence.get(path);
    return current
      ? { ...current, provenance: "AUTHORITATIVE_EVIDENCE" as const }
      : {
          path,
          ownership: "UNKNOWN_ORPHANED" as const,
          overlap: "UNKNOWN" as const,
          disposition: "UNRESOLVED" as const,
          evidenceRef: `local-observation:${observationDigest}`,
          evidenceDigest: observationDigest,
          provenance: "LOCAL_OBSERVATION_ONLY" as const,
        };
  });
  const unknownOverlappingPaths = classifications.filter(item => item.ownership === "UNKNOWN_ORPHANED" && item.overlap !== "NON_OVERLAPPING").map(item => item.path);
  const result = { contractVersion: GOAL_GIT_LIFECYCLE_CONTRACT_VERSION, observationDigest, classifications, unknownOverlappingPaths, scopeBlocking: unknownOverlappingPaths.length > 0 };
  return { ...result, contentDigest: contentDigest(result) };
}

export function createGitDurableOrphanRecoveryRecord(input: Omit<GitDurableOrphanRecoveryRecord, "contractVersion" | "pathManifestDigest" | "contentDigest">): GitDurableOrphanRecoveryRecord {
  const recoveryId = text(input.recoveryId, "recoveryId", 256);
  const repositoryIdentity = text(input.repositoryIdentity, "repositoryIdentity");
  const worktreePathDigest = digest(input.worktreePathDigest, "worktreePathDigest");
  const head = commit(input.head, "head");
  const statusDigest = digest(input.statusDigest, "statusDigest");
  const changedPathDigest = digest(input.changedPathDigest, "changedPathDigest");
  const pathManifest = [...new Set(input.pathManifest.map(path => text(path, "pathManifest.path", 4096)))].sort();
  const observedAt = timestamp(input.observedAt, "observedAt");
  const recoveryReason = text(input.recoveryReason, "recoveryReason", 2048);
  const previousKnownCustody = nullableText(input.previousKnownCustody, "previousKnownCustody", 512);
  if (input.overlap !== "NON_OVERLAPPING") fail("orphan_OVERLAP_NOT_PROVEN_NON_OVERLAPPING");
  if (!GIT_ORPHAN_TERMINAL_DISPOSITIONS.includes(input.terminalDisposition)) fail("orphan_TERMINAL_DISPOSITION_UNSUPPORTED");
  const base = {
    contractVersion: GOAL_GIT_LIFECYCLE_CONTRACT_VERSION,
    recoveryId,
    repositoryIdentity,
    worktreePathDigest,
    head,
    statusDigest,
    changedPathDigest,
    pathManifest,
    pathManifestDigest: sha256(pathManifest.join("\u0000")),
    observedAt,
    recoveryReason,
    previousKnownCustody,
    overlap: "NON_OVERLAPPING" as const,
    terminalDisposition: input.terminalDisposition,
  };
  return { ...base, contentDigest: contentDigest(base) };
}

export interface GoalGitLifecycleReconciliationInput {
  readonly sourceCustodyClosed: boolean;
  readonly classifications: readonly GitPathOwnershipClassification[];
}

export function evaluateGoalGitLifecycleReconciliation(input: GoalGitLifecycleReconciliationInput): GoalGitLifecycleReconciliation {
  const classifications = input.classifications;
  const currentGoalUnresolvedDirty = classifications.filter(item => item.ownership === "CURRENT_GOAL" && item.disposition !== "COMMITTED").length;
  // Classifications carry no file sizes, so a path count cannot prove bytes.
  const currentGoalUncommittedBytes = null;
  const unknownOverlappingCustody = classifications.filter(item => item.ownership === "UNKNOWN_ORPHANED" && item.overlap !== "NON_OVERLAPPING").length;
  const otherGoalUnresolved = classifications.filter(item => item.ownership === "OTHER_ACTIVE_GOAL" && !["REBIND_TO_PROVEN_CUSTODY", "ISOLATED"].includes(item.disposition)).length;
  const unrelatedUnresolved = classifications.filter(item => item.ownership === "UNRELATED_PROVEN" && item.disposition !== "EXPLICITLY_DISPOSITIONED").length;
  const generatedUnresolved = classifications.filter(item => item.ownership === "GENERATED_DISPOSABLE" && !["CLEANED", "EXPLICITLY_RETAINED"].includes(item.disposition)).length;
  const supersededUnresolved = classifications.filter(item => item.ownership === "SUPERSEDED" && !["RETIRED", "EXPLICITLY_RETAINED"].includes(item.disposition)).length;
  const unknownNonOverlappingUnresolved = classifications.filter(item => item.ownership === "UNKNOWN_ORPHANED" && item.overlap === "NON_OVERLAPPING" && !["REBIND_TO_PROVEN_CUSTODY", "DURABLE_ORPHAN_RECOVERY"].includes(item.disposition)).length;
  // V1 classifications carry no complete observation or path-set binding.
  // An empty list, or locally supplied dispositions, cannot prove closeout.
  const reasons: string[] = ["SOURCE_OBSERVATION_NOT_PROVEN"];
  if (!input.sourceCustodyClosed) reasons.push("SOURCE_CUSTODY_NOT_CLOSED");
  if (currentGoalUnresolvedDirty > 0) reasons.push("CURRENT_GOAL_UNRESOLVED_DIRTY");
  if (unknownOverlappingCustody > 0) reasons.push("UNKNOWN_OVERLAPPING_CUSTODY");
  if (otherGoalUnresolved > 0) reasons.push("OTHER_GOAL_NOT_REBOUND_OR_ISOLATED");
  if (unrelatedUnresolved > 0) reasons.push("UNRELATED_NOT_EXPLICITLY_DISPOSITIONED");
  if (generatedUnresolved > 0) reasons.push("GENERATED_NOT_DISPOSITIONED");
  if (supersededUnresolved > 0) reasons.push("SUPERSEDED_NOT_DISPOSITIONED");
  if (unknownNonOverlappingUnresolved > 0) reasons.push("UNKNOWN_NON_OVERLAPPING_NOT_DURABLE");
  const base = {
    contractVersion: GOAL_GIT_LIFECYCLE_CONTRACT_VERSION,
    status: reasons.length === 0 ? "PASS" as const : "BLOCKED" as const,
    sourceCustodyClosed: false,
    currentGoalUnresolvedDirty,
    currentGoalUncommittedBytes,
    unknownOverlappingCustody,
    otherGoalUnresolved,
    unrelatedUnresolved,
    generatedUnresolved,
    supersededUnresolved,
    unknownNonOverlappingUnresolved,
    reasons,
  };
  return { ...base, contentDigest: contentDigest(base) };
}

/** Closeout requires both source custody and lifecycle reconciliation. */
export function assertGoalGitLifecycleCloseout(input: GoalGitLifecycleReconciliation): void {
  if (input.status !== "PASS" || !input.sourceCustodyClosed) throw new Error(`GOAL_GIT_LIFECYCLE_CLOSEOUT_BLOCKED:${input.reasons.join(",") || "RECONCILIATION_NOT_PROVEN"}`);
  // Historical V1 PASS records remain parseable, but cannot prove a complete,
  // bound source observation for a new closeout.
  throw new Error("GOAL_GIT_LIFECYCLE_CLOSEOUT_BLOCKED:SOURCE_OBSERVATION_NOT_PROVEN");
}
