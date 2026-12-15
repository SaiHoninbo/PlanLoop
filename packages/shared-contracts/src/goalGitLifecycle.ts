import { createHash } from "node:crypto";
import { canonicalJson } from "./goalBinding.js";
import {
  canonicalGoalGitCustodyObservationV2Bytes,
  parseGoalGitCustodyObservationV2,
  type GoalGitCustodyObservationV2Envelope,
  type GoalGitCustodyObservationV2WriterWorktreeIdentity,
  type GoalGitCustodyObservationV2WorktreeBinding,
} from "./goalGitCustodyObservation.js";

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
  const nonAuthoritativeTerminalClassifications = classifications.filter(item =>
    item.provenance !== "AUTHORITATIVE_EVIDENCE" && item.disposition !== "UNRESOLVED",
  ).length;
  // V1 has no bound source observation. Keep historical records parseable,
  // but never derive a new closeout PASS from caller-supplied classifications.
  const reasons: string[] = ["SOURCE_OBSERVATION_NOT_PROVEN"];
  if (!input.sourceCustodyClosed) reasons.push("SOURCE_CUSTODY_NOT_CLOSED");
  if (currentGoalUnresolvedDirty > 0) reasons.push("CURRENT_GOAL_UNRESOLVED_DIRTY");
  if (unknownOverlappingCustody > 0) reasons.push("UNKNOWN_OVERLAPPING_CUSTODY");
  if (otherGoalUnresolved > 0) reasons.push("OTHER_GOAL_NOT_REBOUND_OR_ISOLATED");
  if (unrelatedUnresolved > 0) reasons.push("UNRELATED_NOT_EXPLICITLY_DISPOSITIONED");
  if (generatedUnresolved > 0) reasons.push("GENERATED_NOT_DISPOSITIONED");
  if (supersededUnresolved > 0) reasons.push("SUPERSEDED_NOT_DISPOSITIONED");
  if (unknownNonOverlappingUnresolved > 0) reasons.push("UNKNOWN_NON_OVERLAPPING_NOT_DURABLE");
  if (nonAuthoritativeTerminalClassifications > 0) reasons.push("PATH_DISPOSITION_NOT_AUTHORITATIVE");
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


export const GOAL_GIT_LIFECYCLE_V2_CONTRACT_VERSION = "GOAL_GIT_LIFECYCLE_V2" as const;
export const GOAL_GIT_LIFECYCLE_V2_MAX_CLASSIFICATIONS = 16_384;
/** Matches the existing five-minute custody/remote-readback freshness window. */
export const GOAL_GIT_LIFECYCLE_V2_MAX_OBSERVATION_AGE_MS = 5 * 60 * 1_000;

export interface GoalGitLifecycleReconciliationV2Input {
  readonly deviceAttestation: GoalGitCustodyObservationV2Envelope;
  readonly classifications: readonly GitPathOwnershipClassification[];
}

export interface GoalGitLifecycleObservationBindingV2 {
  readonly digest: string;
  readonly repositoryBindingId: string;
  readonly goalId: string;
  readonly goalVersionId: string;
  readonly custodyRevision: number;
  readonly writerLeaseId: string;
  readonly writerWorktreeIdentity: GoalGitCustodyObservationV2WriterWorktreeIdentity;
  readonly head: string | null;
  readonly statusDigest: string | null;
  readonly writerBinding: GoalGitCustodyObservationV2WorktreeBinding | null;
}

export interface GoalGitLifecycleReconciliationV2 {
  readonly contractVersion: typeof GOAL_GIT_LIFECYCLE_V2_CONTRACT_VERSION;
  readonly status: "PASS" | "BLOCKED";
  readonly sourceCustodyClosed: boolean;
  readonly observationCompleteness: "COMPLETE" | "PARTIAL";
  readonly evaluatedAt: string;
  readonly observationFreshUntil: string;
  readonly observationBinding: GoalGitLifecycleObservationBindingV2;
  readonly classificationPathSetDigest: string;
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

function lifecycleObject(value: unknown, name: string, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(name + "_MUST_BE_OBJECT");
  const result = value as Record<string, unknown>;
  if (Object.keys(result).length !== keys.length || Object.keys(result).some(key => !keys.includes(key))) fail(name + "_UNKNOWN_OR_MISSING_FIELD");
  return result;
}

function lifecycleNonNegativeInteger(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) fail(name + "_MUST_BE_NON_NEGATIVE_INTEGER");
  return value;
}

function lifecycleEnum<T extends string>(value: unknown, name: string, allowed: readonly T[]): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) fail(name + "_UNSUPPORTED");
  return value as T;
}

function lifecycleWriterIdentity(value: unknown): GoalGitCustodyObservationV2WriterWorktreeIdentity {
  const root = lifecycleObject(value, "observationBinding.writerWorktreeIdentity", ["pathDigest", "device", "inode"]);
  const device = text(root.device, "observationBinding.writerWorktreeIdentity.device", 32);
  const inode = text(root.inode, "observationBinding.writerWorktreeIdentity.inode", 32);
  if (!/^\d{1,32}$/u.test(device) || !/^\d{1,32}$/u.test(inode)) fail("observationBinding.writerWorktreeIdentity_DEVICE_INODE_INVALID");
  return {
    pathDigest: digest(root.pathDigest, "observationBinding.writerWorktreeIdentity.pathDigest"),
    device,
    inode,
  };
}

function lifecycleV2ObservationBindingDigest(envelope: GoalGitCustodyObservationV2Envelope): string {
  return createHash("sha256").update(canonicalGoalGitCustodyObservationV2Bytes(envelope.facts)).digest("hex");
}

function lifecycleV2ObservationBinding(envelope: GoalGitCustodyObservationV2Envelope): GoalGitLifecycleObservationBindingV2 {
  const facts = envelope.facts;
  const writer = facts.companionInventory.worktrees.find(item => item.canonicalPathDigest === facts.writerWorktreeIdentity.pathDigest
    && item.device === facts.writerWorktreeIdentity.device && item.inode === facts.writerWorktreeIdentity.inode);
  return {
    digest: lifecycleV2ObservationBindingDigest(envelope),
    repositoryBindingId: facts.repositoryBindingId,
    goalId: facts.goalId,
    goalVersionId: facts.goalVersionId,
    custodyRevision: facts.custodyRevision,
    writerLeaseId: facts.writerLeaseId,
    writerWorktreeIdentity: facts.writerWorktreeIdentity,
    head: facts.readObservationAnchors.headAnchor,
    statusDigest: facts.readObservationAnchors.statusDigest,
    writerBinding: writer?.binding ?? null,
  };
}

function lifecycleV2ObservationFreshness(envelope: GoalGitCustodyObservationV2Envelope, nowMs: number): {
  readonly fresh: boolean;
  readonly evaluatedAt: string;
  readonly observationFreshUntil: string;
} {
  const timestamps = [
    Date.parse(envelope.facts.issuedAt),
    Date.parse(envelope.facts.readObservationAnchors.observedAt),
    Date.parse(envelope.facts.companionInventory.observedAt),
  ];
  const valid = timestamps.every(Number.isFinite);
  const minimum = valid ? Math.min(...timestamps) : Number.NaN;
  const maximum = valid ? Math.max(...timestamps) : Number.NaN;
  const fresh = valid
    && timestamps.every(timestamp => timestamp <= nowMs && nowMs - timestamp <= GOAL_GIT_LIFECYCLE_V2_MAX_OBSERVATION_AGE_MS)
    && maximum - minimum <= GOAL_GIT_LIFECYCLE_V2_MAX_OBSERVATION_AGE_MS;
  return {
    fresh,
    evaluatedAt: new Date(nowMs).toISOString(),
    observationFreshUntil: valid ? new Date(minimum + GOAL_GIT_LIFECYCLE_V2_MAX_OBSERVATION_AGE_MS).toISOString() : new Date(0).toISOString(),
  };
}

function lifecycleV2ObservationComplete(envelope: GoalGitCustodyObservationV2Envelope): boolean {
  const facts = envelope.facts;
  const anchors = facts.readObservationAnchors;
  const inventory = facts.companionInventory;
  const writerMatches = inventory.worktrees.filter(item => item.canonicalPathDigest === facts.writerWorktreeIdentity.pathDigest
    && item.device === facts.writerWorktreeIdentity.device && item.inode === facts.writerWorktreeIdentity.inode);
  if (writerMatches.length !== 1) return false;
  const writer = writerMatches[0];
  const binding = writer?.binding;
  return anchors.gitProbeStatus === "COMPLETE"
    && anchors.observationCoherence === "COHERENT"
    && anchors.worktreeIdentity.status === "PROVEN"
    && anchors.headAnchor !== null
    && anchors.statusDigest !== null
    && inventory.status === "PASS"
    && inventory.completeness === "COMPLETE"
    && inventory.worktrees.every(item => item.statusCompleteness === "COMPLETE"
      && item.rawStatusDigest !== null && item.changedPathDigest !== null)
    && writer?.identityStatus === "PROVEN"
    && writer.statusCompleteness === "COMPLETE"
    && writer.rawStatusDigest !== null
    && writer.changedPathDigest !== null
    && writer.bindingStatus === "MATCHED"
    && binding !== undefined
    && writer.owner === "CURRENT_GOAL"
    && writer.goalId === facts.goalId
    && writer.goalState === "ACTIVE"
    && writer.head === facts.observation.currentHead
    && facts.observation.currentHead !== null
    && writer.canonicalPathDigest === facts.writerWorktreeIdentity.pathDigest
    && writer.device === facts.writerWorktreeIdentity.device
    && writer.inode === facts.writerWorktreeIdentity.inode
    && binding.repositoryBindingId === facts.repositoryBindingId
    && binding.goalId === facts.goalId
    && binding.goalVersionId === facts.goalVersionId
    && binding.custodyRevision === facts.custodyRevision
    && binding.writerLeaseId === facts.writerLeaseId;
}

function lifecycleV2PathSet(paths: readonly string[]): string[] {
  return [...new Set(paths.map(path => text(path, "lifecycleV2Path", 4096)))].sort();
}

function lifecycleV2Classifications(input: readonly GitPathOwnershipClassification[]): GitPathOwnershipClassification[] {
  if (!Array.isArray(input) || input.length > GOAL_GIT_LIFECYCLE_V2_MAX_CLASSIFICATIONS) fail("lifecycleV2_classifications_MUST_BE_BOUNDED_ARRAY");
  return input.map((item, index) => {
    if (!item || typeof item !== "object") fail("lifecycleV2_classifications[" + index + "]_MUST_BE_OBJECT");
    const evidence = parseOwnershipEvidence(item);
    if (item.provenance !== "AUTHORITATIVE_EVIDENCE" && item.provenance !== "LOCAL_OBSERVATION_ONLY") fail("lifecycleV2_classification_provenance_UNSUPPORTED");
    return { ...evidence, provenance: item.provenance };
  });
}

/** V2 requires one complete signed observation before a clean empty path set can pass. */
export function evaluateGoalGitLifecycleReconciliationV2(input: GoalGitLifecycleReconciliationV2Input): GoalGitLifecycleReconciliationV2 {
  const envelope = parseGoalGitCustodyObservationV2(input.deviceAttestation);
  const facts = envelope.facts;
  const inventory = facts.companionInventory;
  const classifications = lifecycleV2Classifications(input.classifications);
  const expectedPaths = lifecycleV2PathSet(inventory.worktrees.flatMap(item => item.changedPaths));
  const actualPaths = classifications.map(item => item.path).sort();
  const duplicateClassificationPaths = new Set(actualPaths).size !== actualPaths.length;
  const pathSetMatches = !duplicateClassificationPaths
    && expectedPaths.length === actualPaths.length
    && expectedPaths.every((path, index) => path === actualPaths[index]);
  const reasons: string[] = [];
  const evaluatedAtMs = Date.now();
  const freshness = lifecycleV2ObservationFreshness(envelope, evaluatedAtMs);
  const observationCompleteness = lifecycleV2ObservationComplete(envelope) ? "COMPLETE" as const : "PARTIAL" as const;
  if (observationCompleteness !== "COMPLETE") reasons.push("SOURCE_OBSERVATION_NOT_COMPLETE");
  if (!freshness.fresh) reasons.push("SOURCE_OBSERVATION_NOT_FRESH");
  if (!pathSetMatches) reasons.push("CLASSIFICATION_PATH_SET_MISMATCH");
  const pathOccurrences = new Map<string, number>();
  for (const item of inventory.worktrees) for (const path of item.changedPaths) {
    pathOccurrences.set(path, (pathOccurrences.get(path) ?? 0) + 1);
  }
  if (classifications.some(item => pathOccurrences.get(item.path)! > 1 && item.overlap === "NON_OVERLAPPING")) {
    reasons.push("OVERLAPPING_PATH_MISCLASSIFIED");
  }
  if (expectedPaths.length === 0 && inventory.worktrees.some(item => item.cleanliness !== "CLEAN"
    || item.stagedPaths.length > 0 || item.unstagedPaths.length > 0 || item.untrackedPaths.length > 0)) {
    reasons.push("EMPTY_CLASSIFICATIONS_WITH_DIRTY_INVENTORY");
  }
  const currentGoalUnresolvedDirty = classifications.filter(item => item.ownership === "CURRENT_GOAL" && item.disposition !== "COMMITTED").length;
  const currentGoalUncommittedBytes = null;
  const unknownOverlappingCustody = classifications.filter(item => item.ownership === "UNKNOWN_ORPHANED" && item.overlap !== "NON_OVERLAPPING").length;
  const otherGoalUnresolved = classifications.filter(item => item.ownership === "OTHER_ACTIVE_GOAL" && !["REBIND_TO_PROVEN_CUSTODY", "ISOLATED"].includes(item.disposition)).length;
  const unrelatedUnresolved = classifications.filter(item => item.ownership === "UNRELATED_PROVEN" && item.disposition !== "EXPLICITLY_DISPOSITIONED").length;
  const generatedUnresolved = classifications.filter(item => item.ownership === "GENERATED_DISPOSABLE" && !["CLEANED", "EXPLICITLY_RETAINED"].includes(item.disposition)).length;
  const supersededUnresolved = classifications.filter(item => item.ownership === "SUPERSEDED" && !["RETIRED", "EXPLICITLY_RETAINED"].includes(item.disposition)).length;
  const unknownNonOverlappingUnresolved = classifications.filter(item => item.ownership === "UNKNOWN_ORPHANED" && item.overlap === "NON_OVERLAPPING" && !["REBIND_TO_PROVEN_CUSTODY", "DURABLE_ORPHAN_RECOVERY"].includes(item.disposition)).length;
  const nonAuthoritativeTerminalClassifications = classifications.filter(item =>
    item.provenance !== "AUTHORITATIVE_EVIDENCE" && item.disposition !== "UNRESOLVED",
  ).length;
  if (currentGoalUnresolvedDirty > 0) reasons.push("CURRENT_GOAL_UNRESOLVED_DIRTY");
  if (unknownOverlappingCustody > 0) reasons.push("UNKNOWN_OVERLAPPING_CUSTODY");
  if (otherGoalUnresolved > 0) reasons.push("OTHER_GOAL_NOT_REBOUND_OR_ISOLATED");
  if (unrelatedUnresolved > 0) reasons.push("UNRELATED_NOT_EXPLICITLY_DISPOSITIONED");
  if (generatedUnresolved > 0) reasons.push("GENERATED_NOT_DISPOSITIONED");
  if (supersededUnresolved > 0) reasons.push("SUPERSEDED_NOT_DISPOSITIONED");
  if (unknownNonOverlappingUnresolved > 0) reasons.push("UNKNOWN_NON_OVERLAPPING_NOT_DURABLE");
  if (nonAuthoritativeTerminalClassifications > 0) reasons.push("PATH_DISPOSITION_NOT_AUTHORITATIVE");
  const sourceCustodyClosed = observationCompleteness === "COMPLETE" && reasons.length === 0;
  const base = {
    contractVersion: GOAL_GIT_LIFECYCLE_V2_CONTRACT_VERSION,
    status: sourceCustodyClosed ? "PASS" as const : "BLOCKED" as const,
    sourceCustodyClosed,
    observationCompleteness,
    evaluatedAt: freshness.evaluatedAt,
    observationFreshUntil: freshness.observationFreshUntil,
    observationBinding: lifecycleV2ObservationBinding(envelope),
    classificationPathSetDigest: contentDigest(actualPaths),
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

function parseLifecycleV2Binding(value: unknown): GoalGitLifecycleObservationBindingV2 {
  const root = lifecycleObject(value, "lifecycleV2.observationBinding", [
    "digest", "repositoryBindingId", "goalId", "goalVersionId", "custodyRevision", "writerLeaseId", "writerWorktreeIdentity",
    "head", "statusDigest", "writerBinding",
  ]);
  const writerBinding = root.writerBinding === null ? null : (() => {
    const b = lifecycleObject(root.writerBinding, "lifecycleV2.observationBinding.writerBinding", [
      "repositoryBindingId", "goalId", "goalVersionId", "custodyRevision", "writerLeaseId", "writerEpoch", "writerFencingToken", "authorityDigest",
    ]);
    return {
      repositoryBindingId: text(b.repositoryBindingId, "lifecycleV2.observationBinding.writerBinding.repositoryBindingId", 256),
      goalId: text(b.goalId, "lifecycleV2.observationBinding.writerBinding.goalId", 256),
      goalVersionId: text(b.goalVersionId, "lifecycleV2.observationBinding.writerBinding.goalVersionId", 256),
      custodyRevision: nonNegativeInteger(b.custodyRevision, "lifecycleV2.observationBinding.writerBinding.custodyRevision"),
      writerLeaseId: text(b.writerLeaseId, "lifecycleV2.observationBinding.writerBinding.writerLeaseId", 128),
      writerEpoch: nonNegativeInteger(b.writerEpoch, "lifecycleV2.observationBinding.writerBinding.writerEpoch"),
      writerFencingToken: nonNegativeInteger(b.writerFencingToken, "lifecycleV2.observationBinding.writerBinding.writerFencingToken"),
      authorityDigest: digest(b.authorityDigest, "lifecycleV2.observationBinding.writerBinding.authorityDigest"),
    };
  })();
  return {
    digest: digest(root.digest, "lifecycleV2.observationBinding.digest"),
    repositoryBindingId: text(root.repositoryBindingId, "lifecycleV2.observationBinding.repositoryBindingId", 256),
    goalId: text(root.goalId, "lifecycleV2.observationBinding.goalId", 256),
    goalVersionId: text(root.goalVersionId, "lifecycleV2.observationBinding.goalVersionId", 256),
    custodyRevision: nonNegativeInteger(root.custodyRevision, "lifecycleV2.observationBinding.custodyRevision"),
    writerLeaseId: text(root.writerLeaseId, "lifecycleV2.observationBinding.writerLeaseId", 128),
    writerWorktreeIdentity: lifecycleWriterIdentity(root.writerWorktreeIdentity),
    head: root.head === null ? null : commit(root.head, "lifecycleV2.observationBinding.head"),
    statusDigest: root.statusDigest === null ? null : digest(root.statusDigest, "lifecycleV2.observationBinding.statusDigest"),
    writerBinding,
  };
}

export function parseGoalGitLifecycleReconciliationV2(value: unknown): GoalGitLifecycleReconciliationV2 {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("lifecycleV2_MUST_BE_OBJECT");
  const root = value as Record<string, unknown>;
  const expectedKeys = [
    "contractVersion", "status", "sourceCustodyClosed", "observationCompleteness", "evaluatedAt", "observationFreshUntil", "observationBinding", "classificationPathSetDigest",
    "currentGoalUnresolvedDirty", "currentGoalUncommittedBytes", "unknownOverlappingCustody", "otherGoalUnresolved", "unrelatedUnresolved",
    "generatedUnresolved", "supersededUnresolved", "unknownNonOverlappingUnresolved", "reasons", "contentDigest",
  ] as const;
  for (const key of Object.keys(root)) if (!expectedKeys.includes(key as typeof expectedKeys[number])) fail("lifecycleV2_UNKNOWN_FIELD_" + key);
  if (root.contractVersion !== GOAL_GIT_LIFECYCLE_V2_CONTRACT_VERSION) fail("lifecycleV2_CONTRACT_VERSION_UNSUPPORTED");
  if (root.status !== "PASS" && root.status !== "BLOCKED") fail("lifecycleV2_STATUS_UNSUPPORTED");
  if (typeof root.sourceCustodyClosed !== "boolean") fail("lifecycleV2_sourceCustodyClosed_MUST_BE_BOOLEAN");
  const status = root.status;
  const sourceCustodyClosed = root.sourceCustodyClosed;
  const observationCompleteness = lifecycleEnum(root.observationCompleteness, "lifecycleV2.observationCompleteness", ["COMPLETE", "PARTIAL"] as const);
  const evaluatedAt = timestamp(root.evaluatedAt, "lifecycleV2.evaluatedAt");
  const observationFreshUntil = timestamp(root.observationFreshUntil, "lifecycleV2.observationFreshUntil");
  const observationBinding = parseLifecycleV2Binding(root.observationBinding);
  if (status === "PASS" && Date.parse(observationFreshUntil) <= Date.parse(evaluatedAt)) fail("lifecycleV2_FRESHNESS_WINDOW_INVALID");
  if (status === "PASS" && (!sourceCustodyClosed || observationCompleteness !== "COMPLETE")) fail("lifecycleV2_PASS_REQUIRES_COMPLETE_OBSERVATION");
  if (status === "BLOCKED" && sourceCustodyClosed) fail("lifecycleV2_BLOCKED_CUSTODY_MUST_REMAIN_OPEN");
  if (root.currentGoalUncommittedBytes !== null) fail("lifecycleV2_CURRENT_GOAL_BYTES_NOT_PROVEN");
  const base = {
    contractVersion: GOAL_GIT_LIFECYCLE_V2_CONTRACT_VERSION,
    status,
    sourceCustodyClosed,
    observationCompleteness,
    evaluatedAt,
    observationFreshUntil,
    observationBinding,
    classificationPathSetDigest: digest(root.classificationPathSetDigest, "lifecycleV2.classificationPathSetDigest"),
    currentGoalUnresolvedDirty: nonNegativeInteger(root.currentGoalUnresolvedDirty, "lifecycleV2.currentGoalUnresolvedDirty"),
    currentGoalUncommittedBytes: null,
    unknownOverlappingCustody: nonNegativeInteger(root.unknownOverlappingCustody, "lifecycleV2.unknownOverlappingCustody"),
    otherGoalUnresolved: nonNegativeInteger(root.otherGoalUnresolved, "lifecycleV2.otherGoalUnresolved"),
    unrelatedUnresolved: nonNegativeInteger(root.unrelatedUnresolved, "lifecycleV2.unrelatedUnresolved"),
    generatedUnresolved: nonNegativeInteger(root.generatedUnresolved, "lifecycleV2.generatedUnresolved"),
    supersededUnresolved: nonNegativeInteger(root.supersededUnresolved, "lifecycleV2.supersededUnresolved"),
    unknownNonOverlappingUnresolved: nonNegativeInteger(root.unknownNonOverlappingUnresolved, "lifecycleV2.unknownNonOverlappingUnresolved"),
    reasons: reasons(root.reasons),
  } as const;
  const suppliedDigest = digest(root.contentDigest, "lifecycleV2.contentDigest");
  if (suppliedDigest !== contentDigest(base)) fail("lifecycleV2_CONTENT_DIGEST_MISMATCH");
  if (status === "PASS" && base.reasons.length !== 0) fail("lifecycleV2_PASS_HAS_REASONS");
  return { ...base, contentDigest: suppliedDigest };
}

export function goalGitLifecycleReconciliationV2MatchesObservation(
  reconciliation: GoalGitLifecycleReconciliationV2,
  observation: GoalGitCustodyObservationV2Envelope,
): boolean {
  try {
    const parsedResult = parseGoalGitLifecycleReconciliationV2(reconciliation);
    const parsedObservation = parseGoalGitCustodyObservationV2(observation);
    const facts = parsedObservation.facts;
    const evaluationTime = Date.parse(parsedResult.evaluatedAt);
    const now = Date.now();
    const expectedFreshness = lifecycleV2ObservationFreshness(parsedObservation, evaluationTime);
    const expectedBinding = lifecycleV2ObservationBinding(parsedObservation);
    const inventoryPaths = lifecycleV2PathSet(facts.companionInventory.worktrees.flatMap(item => item.changedPaths));
    const emptyInventoryIsClean = facts.companionInventory.worktrees.every(item => item.cleanliness === "CLEAN"
      && item.stagedPaths.length === 0 && item.unstagedPaths.length === 0 && item.untrackedPaths.length === 0
      && item.changedPaths.length === 0);
    const left = parsedResult.observationBinding;
    return expectedFreshness.fresh
      && expectedFreshness.observationFreshUntil === parsedResult.observationFreshUntil
      && now >= evaluationTime && now <= Date.parse(parsedResult.observationFreshUntil)
      && parsedResult.observationCompleteness === "COMPLETE"
      && lifecycleV2ObservationComplete(parsedObservation)
      && parsedResult.status === "PASS"
      && parsedResult.sourceCustodyClosed
      && parsedResult.classificationPathSetDigest === contentDigest(inventoryPaths)
      && (inventoryPaths.length > 0 || emptyInventoryIsClean)
      && parsedResult.currentGoalUnresolvedDirty === 0
      && parsedResult.unknownOverlappingCustody === 0
      && parsedResult.otherGoalUnresolved === 0
      && parsedResult.unrelatedUnresolved === 0
      && parsedResult.generatedUnresolved === 0
      && parsedResult.supersededUnresolved === 0
      && parsedResult.unknownNonOverlappingUnresolved === 0
      && left.digest === expectedBinding.digest
      && left.repositoryBindingId === expectedBinding.repositoryBindingId
      && left.goalId === expectedBinding.goalId
      && left.goalVersionId === expectedBinding.goalVersionId
      && left.custodyRevision === expectedBinding.custodyRevision
      && left.writerLeaseId === expectedBinding.writerLeaseId
      && left.writerWorktreeIdentity.pathDigest === facts.writerWorktreeIdentity.pathDigest
      && left.writerWorktreeIdentity.device === facts.writerWorktreeIdentity.device
      && left.writerWorktreeIdentity.inode === facts.writerWorktreeIdentity.inode
      && left.head === expectedBinding.head
      && left.statusDigest === expectedBinding.statusDigest
      && JSON.stringify(left.writerBinding) === JSON.stringify(expectedBinding.writerBinding);
  } catch {
    return false;
  }
}

/** V1 results remain parseable but have no observation binding and cannot close custody. */
export function assertGoalGitLifecycleCloseout(input: GoalGitLifecycleReconciliation): never {
  void input;
  throw new Error("GOAL_GIT_LIFECYCLE_CLOSEOUT_BLOCKED:V1_OBSERVATION_BINDING_NOT_PROVEN");
}

/** This assertion requires the same V2 envelope used to generate the lifecycle result. */
export function assertGoalGitLifecycleCloseoutV2(
  input: GoalGitLifecycleReconciliationV2,
  observation: GoalGitCustodyObservationV2Envelope,
): void {
  const parsed = parseGoalGitLifecycleReconciliationV2(input);
  if (!goalGitLifecycleReconciliationV2MatchesObservation(parsed, observation)) {
    throw new Error("GOAL_GIT_LIFECYCLE_CLOSEOUT_BLOCKED:OBSERVATION_BINDING_MISMATCH");
  }
  if (parsed.status !== "PASS" || !parsed.sourceCustodyClosed) {
    throw new Error("GOAL_GIT_LIFECYCLE_CLOSEOUT_BLOCKED:" + (parsed.reasons.join(",") || "RECONCILIATION_NOT_PROVEN"));
  }
}
