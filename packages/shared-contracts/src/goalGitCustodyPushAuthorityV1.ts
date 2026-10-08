import { normalizeRepositoryRemoteIdentity } from "./repositoryRegistry.js";
import { parseGoalGitCustodyIdentity, type GoalGitCustodyIdentity } from "./goalGitCustody.js";

export const GOAL_GIT_CUSTODY_PUSH_AUTHORITY_V1_SCHEMA_VERSION = 1 as const;
export const GOAL_GIT_CUSTODY_PUSH_AUTHORITY_V1_PURPOSE = "GOAL_GIT_CUSTODY_PUSH_AUTHORITY" as const;
/** Keep a push grant shorter-lived than both the remote observation and commit permit windows. */
export const GOAL_GIT_CUSTODY_PUSH_AUTHORITY_V1_MAX_TTL_MS = 15_000;

export interface GoalGitCustodyPushAuthorityV1 {
  schemaVersion: typeof GOAL_GIT_CUSTODY_PUSH_AUTHORITY_V1_SCHEMA_VERSION;
  purpose: typeof GOAL_GIT_CUSTODY_PUSH_AUTHORITY_V1_PURPOSE;
  authorityId: string;
  organizationId: string;
  workspaceId: string;
  repositoryId: string;
  goalGitCustodyId: string;
  deviceId: string;
  sessionId: string;
  /** Reuses the exact custody identity tuple, including writer fencing and accepted-candidate identity. */
  custodyIdentity: GoalGitCustodyIdentity;
  committedReadback: {
    revisionId: string;
    revision: number;
    decisionDigest: string;
  };
  jobId: string;
  executionRunId: string;
  terminalProofDigest: string;
  /** Binds the grant to the exact candidate content; escrow manifest identity is distinct. */
  candidateContentDigest: string;
  commit: {
    sha: string;
    tree: string;
    expectedParent: string;
  };
  remoteObservation: {
    requestId: string;
    observedAt: string;
    bindingDigest: string;
  };
  target: {
    remoteIdentity: string;
    ref: string;
    expectedRemoteHead: string;
  };
  pushPolicy: {
    updateMode: "FAST_FORWARD_ONLY";
    forcePushAllowed: false;
  };
  requestId: string;
  idempotencyKey: string;
  issuedAt: string;
  expiresAt: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const SHA256 = /^[a-f0-9]{64}$/iu;
const COMMIT = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u;
const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/u;

function invalid(field: string): never {
  throw new Error(`GOAL_GIT_CUSTODY_PUSH_AUTHORITY_V1_INVALID:${field}`);
}

function record(value: unknown, field: string, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid(`${field}.object`);
  const result = value as Record<string, unknown>;
  if (Object.keys(result).length !== keys.length || Object.keys(result).some(key => !keys.includes(key))) return invalid(`${field}.keys`);
  return result;
}

function text(value: unknown, field: string, pattern: RegExp, max = 512): string {
  if (typeof value !== "string" || value.length < 1 || value.length > max || value !== value.trim() || !pattern.test(value)) return invalid(field);
  return value;
}

function uuid(value: unknown, field: string): string {
  return text(value, field, UUID, 64).toLowerCase();
}

function digest(value: unknown, field: string): string {
  return text(value, field, SHA256, 64).toLowerCase();
}

function commit(value: unknown, field: string): string {
  return text(value, field, COMMIT, 64).toLowerCase();
}

function timestamp(value: unknown, field: string): { value: string; milliseconds: number } {
  const normalized = text(value, field, RFC3339, 64);
  const milliseconds = Date.parse(normalized);
  if (!Number.isFinite(milliseconds)) return invalid(field);
  const datePart = normalized.slice(0, 10);
  const [year, month, day] = datePart.split("-").map(Number);
  const calendarDate = new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);
  if (calendarDate !== datePart) return invalid(field);
  return { value: normalized, milliseconds };
}

/**
 * Accepts a conservative, Git-safe subset of fully-qualified local branch refs.
 * It deliberately excludes tags, revision expressions, and unusual ref syntax.
 */
function branchRef(value: unknown, field: string): string {
  const ref = text(value, field, /^refs\/heads\/[A-Za-z0-9._/-]{1,240}$/u, 255);
  const branch = ref.slice("refs/heads/".length);
  const components = branch.split("/");
  if (branch.startsWith("/") || branch.endsWith("/") || branch.includes("//") || branch.includes("..") || branch.includes("@{")) return invalid(field);
  if (components.some(component => component.length === 0 || component.startsWith(".") || component.endsWith(".") || component.endsWith(".lock"))) return invalid(field);
  return ref;
}

/**
 * Strictly parses a bounded push-authority fact. This parser checks schema and
 * fixed policy, but it does not authenticate the issuer or itself authorize or
 * perform a Git push; those remain Cloud/runtime responsibilities.
 */
export function parseGoalGitCustodyPushAuthorityV1(value: unknown): GoalGitCustodyPushAuthorityV1 {
  const root = record(value, "authority", [
    "schemaVersion", "purpose", "authorityId", "organizationId", "workspaceId", "repositoryId", "goalGitCustodyId", "deviceId", "sessionId",
    "custodyIdentity", "committedReadback", "jobId", "executionRunId", "terminalProofDigest", "candidateContentDigest", "commit", "remoteObservation", "target", "pushPolicy", "requestId", "idempotencyKey",
    "issuedAt", "expiresAt",
  ]);
  if (root.schemaVersion !== GOAL_GIT_CUSTODY_PUSH_AUTHORITY_V1_SCHEMA_VERSION
    || root.purpose !== GOAL_GIT_CUSTODY_PUSH_AUTHORITY_V1_PURPOSE) return invalid("version_or_purpose");

  const target = record(root.target, "target", ["remoteIdentity", "ref", "expectedRemoteHead"]);
  const readback = record(root.committedReadback, "committedReadback", ["revisionId", "revision", "decisionDigest"]);
  const committed = record(root.commit, "commit", ["sha", "tree", "expectedParent"]);
  const remoteObservation = record(root.remoteObservation, "remoteObservation", ["requestId", "observedAt", "bindingDigest"]);
  const policy = record(root.pushPolicy, "pushPolicy", ["updateMode", "forcePushAllowed"]);
  if (policy.updateMode !== "FAST_FORWARD_ONLY" || policy.forcePushAllowed !== false) return invalid("pushPolicy");

  const issuedAt = timestamp(root.issuedAt, "issuedAt");
  const expiresAt = timestamp(root.expiresAt, "expiresAt");
  const ttl = expiresAt.milliseconds - issuedAt.milliseconds;
  if (ttl <= 0 || ttl > GOAL_GIT_CUSTODY_PUSH_AUTHORITY_V1_MAX_TTL_MS) return invalid("expiry_window");

  let remoteIdentity: string;
  try {
    remoteIdentity = normalizeRepositoryRemoteIdentity(target.remoteIdentity);
  } catch {
    return invalid("target.remoteIdentity");
  }

  return {
    schemaVersion: GOAL_GIT_CUSTODY_PUSH_AUTHORITY_V1_SCHEMA_VERSION,
    purpose: GOAL_GIT_CUSTODY_PUSH_AUTHORITY_V1_PURPOSE,
    authorityId: uuid(root.authorityId, "authorityId"),
    organizationId: uuid(root.organizationId, "organizationId"),
    workspaceId: uuid(root.workspaceId, "workspaceId"),
    repositoryId: uuid(root.repositoryId, "repositoryId"),
    goalGitCustodyId: uuid(root.goalGitCustodyId, "goalGitCustodyId"),
    deviceId: uuid(root.deviceId, "deviceId"),
    sessionId: uuid(root.sessionId, "sessionId"),
    custodyIdentity: parseGoalGitCustodyIdentity(root.custodyIdentity),
    committedReadback: {
      revisionId: uuid(readback.revisionId, "committedReadback.revisionId"),
      revision: Number.isSafeInteger(readback.revision) && (readback.revision as number) > 0
        ? readback.revision as number
        : invalid("committedReadback.revision"),
      decisionDigest: digest(readback.decisionDigest, "committedReadback.decisionDigest"),
    },
    jobId: uuid(root.jobId, "jobId"),
    executionRunId: uuid(root.executionRunId, "executionRunId"),
    terminalProofDigest: digest(root.terminalProofDigest, "terminalProofDigest"),
    candidateContentDigest: digest(root.candidateContentDigest, "candidateContentDigest"),
    commit: {
      sha: commit(committed.sha, "commit.sha"),
      tree: commit(committed.tree, "commit.tree"),
      expectedParent: commit(committed.expectedParent, "commit.expectedParent"),
    },
    remoteObservation: {
      requestId: uuid(remoteObservation.requestId, "remoteObservation.requestId"),
      observedAt: timestamp(remoteObservation.observedAt, "remoteObservation.observedAt").value,
      bindingDigest: digest(remoteObservation.bindingDigest, "remoteObservation.bindingDigest"),
    },
    target: {
      remoteIdentity,
      ref: branchRef(target.ref, "target.ref"),
      expectedRemoteHead: commit(target.expectedRemoteHead, "target.expectedRemoteHead"),
    },
    pushPolicy: { updateMode: "FAST_FORWARD_ONLY", forcePushAllowed: false },
    requestId: text(root.requestId, "requestId", IDENTIFIER, 256),
    idempotencyKey: text(root.idempotencyKey, "idempotencyKey", IDENTIFIER, 256),
    issuedAt: issuedAt.value,
    expiresAt: expiresAt.value,
  };
}

/** Rejects expired and not-yet-issued authority facts before any future consumer uses them. */
export function assertGoalGitCustodyPushAuthorityV1Current(
  value: unknown,
  now = Date.now(),
): GoalGitCustodyPushAuthorityV1 {
  if (!Number.isFinite(now)) return invalid("now");
  const authority = parseGoalGitCustodyPushAuthorityV1(value);
  if (Date.parse(authority.issuedAt) > now) return invalid("not_yet_issued");
  if (Date.parse(authority.expiresAt) <= now) return invalid("expired");
  return authority;
}
