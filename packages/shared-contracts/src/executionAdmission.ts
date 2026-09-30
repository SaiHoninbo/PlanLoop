import { canonicalBytesWithHeader } from "./canonical.js";

export const EXECUTION_ADMISSION_OBSERVATION_V1_DOMAIN = "PLANLOOP_EXECUTION_ADMISSION_OBSERVATION_V1" as const;
export const EXECUTION_ADMISSION_OBSERVATION_V1_PURPOSE = "EXECUTION_ADMISSION" as const;
export const EXECUTION_ADMISSION_OBSERVATION_V1_METHOD = "POST" as const;
export const EXECUTION_ADMISSION_OBSERVATION_V1_PATH = "/v1/execution-admissions" as const;
export const EXECUTION_ADMISSION_OBSERVATION_V1_REQUEST_VERSION = 1 as const;
const EXECUTION_ADMISSION_REQUEST_KEYS = new Set(["requestVersion", "purpose", "facts", "signature"]);
const EXECUTION_ADMISSION_FACT_KEYS = new Set([
  "organizationId", "workspaceId", "sessionId", "deviceId", "intentId", "repositoryId", "goalId",
  "goalVersionId", "repositoryBindingId", "branch", "head", "statusDigest", "worktreeIdentity",
  "requestId", "nonce", "issuedAt",
]);
const EXECUTION_ADMISSION_WORKTREE_KEYS = new Set(["pathDigest", "device", "inode", "locationRevision"]);
const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u;
const NONCE_PATTERN = /^[A-Za-z0-9_-]{8,256}$/u;
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const HEAD_PATTERN = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{86}$/u;

export interface ExecutionAdmissionRequestV1 {
  requestVersion: typeof EXECUTION_ADMISSION_OBSERVATION_V1_REQUEST_VERSION;
  purpose: typeof EXECUTION_ADMISSION_OBSERVATION_V1_PURPOSE;
  facts: ExecutionAdmissionObservationV1ProofPayload;
  signature: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: Set<string>): boolean {
  return Object.keys(value).length === keys.size && [...keys].every(key => Object.prototype.hasOwnProperty.call(value, key));
}

function rejectAdmissionRequest(): never {
  throw new Error("EXECUTION_ADMISSION_REQUEST_INVALID");
}

/** Strictly parses the bounded observation envelope. It carries no authority fields. */
export function parseExecutionAdmissionRequestV1(value: unknown): ExecutionAdmissionRequestV1 {
  if (!isRecord(value) || !hasExactKeys(value, EXECUTION_ADMISSION_REQUEST_KEYS)) return rejectAdmissionRequest();
  if (value.requestVersion !== EXECUTION_ADMISSION_OBSERVATION_V1_REQUEST_VERSION || value.purpose !== EXECUTION_ADMISSION_OBSERVATION_V1_PURPOSE) return rejectAdmissionRequest();
  if (typeof value.signature !== "string" || !SIGNATURE_PATTERN.test(value.signature)) return rejectAdmissionRequest();
  if (!isRecord(value.facts) || !hasExactKeys(value.facts, EXECUTION_ADMISSION_FACT_KEYS)) return rejectAdmissionRequest();
  const facts = value.facts;
  if (!isRecord(facts.worktreeIdentity) || !hasExactKeys(facts.worktreeIdentity, EXECUTION_ADMISSION_WORKTREE_KEYS)) return rejectAdmissionRequest();
  const worktree = facts.worktreeIdentity;
  const requiredIdentifiers = [
    facts.organizationId, facts.workspaceId, facts.sessionId, facts.deviceId, facts.intentId,
    facts.repositoryId, facts.goalId, facts.goalVersionId, facts.repositoryBindingId, facts.requestId,
  ];
  if (requiredIdentifiers.some(item => typeof item !== "string" || !IDENTIFIER_PATTERN.test(item))) return rejectAdmissionRequest();
  if (typeof facts.branch !== "string" || facts.branch.length === 0 || facts.branch.length > 256 || /[\u0000-\u001f\u007f]/u.test(facts.branch)) return rejectAdmissionRequest();
  if (typeof facts.head !== "string" || !HEAD_PATTERN.test(facts.head)) return rejectAdmissionRequest();
  if (typeof facts.statusDigest !== "string" || !SHA256_PATTERN.test(facts.statusDigest)) return rejectAdmissionRequest();
  if (typeof facts.nonce !== "string" || !NONCE_PATTERN.test(facts.nonce)) return rejectAdmissionRequest();
  if (typeof facts.issuedAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(facts.issuedAt) || !Number.isFinite(Date.parse(facts.issuedAt)) || new Date(Date.parse(facts.issuedAt)).toISOString() !== facts.issuedAt) return rejectAdmissionRequest();
  if (
    typeof worktree.pathDigest !== "string" || !SHA256_PATTERN.test(worktree.pathDigest)
    || typeof worktree.device !== "string" || !/^\d{1,32}$/u.test(worktree.device)
    || typeof worktree.inode !== "string" || !/^\d{1,32}$/u.test(worktree.inode)
    || typeof worktree.locationRevision !== "number" || !Number.isSafeInteger(worktree.locationRevision) || worktree.locationRevision < 1
  ) return rejectAdmissionRequest();

  return {
    requestVersion: EXECUTION_ADMISSION_OBSERVATION_V1_REQUEST_VERSION,
    purpose: EXECUTION_ADMISSION_OBSERVATION_V1_PURPOSE,
    facts: facts as unknown as ExecutionAdmissionObservationV1ProofPayload,
    signature: value.signature,
  };
}

/**
 * Device-signed current repository facts for one Cloud execution-admission
 * request. The client carries observations only; Cloud resolves the active
 * approved scope and creates all WriterLease authority fields.
 */
export interface ExecutionAdmissionObservationV1ProofPayload {
  organizationId: string;
  workspaceId: string;
  sessionId: string;
  deviceId: string;
  intentId: string;
  repositoryId: string;
  goalId: string;
  goalVersionId: string;
  repositoryBindingId: string;
  branch: string;
  head: string;
  statusDigest: string;
  worktreeIdentity: {
    pathDigest: string;
    device: string;
    inode: string;
    locationRevision: number;
  };
  requestId: string;
  nonce: string;
  issuedAt: string;
}

/**
 * The explicit domain, purpose, method, and path make this proof unusable for
 * Work Status or any other endpoint. Keep field ordering stable across Swift
 * and TypeScript mirrors.
 */
export function canonicalExecutionAdmissionObservationV1Bytes(
  payload: ExecutionAdmissionObservationV1ProofPayload,
): Uint8Array {
  if (!payload.worktreeIdentity || typeof payload.worktreeIdentity !== "object") {
    throw new Error("EXECUTION_ADMISSION_OBSERVATION_V1_WORKTREE_PROJECTION_REQUIRED");
  }
  return canonicalBytesWithHeader(EXECUTION_ADMISSION_OBSERVATION_V1_DOMAIN, [
    ["request_version", String(EXECUTION_ADMISSION_OBSERVATION_V1_REQUEST_VERSION)],
    ["purpose", EXECUTION_ADMISSION_OBSERVATION_V1_PURPOSE],
    ["organization_id", payload.organizationId],
    ["workspace_id", payload.workspaceId],
    ["session_id", payload.sessionId],
    ["device_id", payload.deviceId],
    ["intent_id", payload.intentId],
    ["repository_id", payload.repositoryId ?? "null"],
    ["goal_id", payload.goalId ?? "null"],
    ["goal_version_id", payload.goalVersionId ?? "null"],
    ["repository_binding_id", payload.repositoryBindingId ?? "null"],
    ["branch", payload.branch ?? "null"],
    ["head", payload.head ?? "null"],
    ["status_digest", payload.statusDigest ?? "null"],
    ["worktree_path_digest", payload.worktreeIdentity.pathDigest ?? "null"],
    ["worktree_device", payload.worktreeIdentity.device ?? "null"],
    ["worktree_inode", payload.worktreeIdentity.inode ?? "null"],
    ["worktree_location_revision", payload.worktreeIdentity.locationRevision === null ? "null" : String(payload.worktreeIdentity.locationRevision)],
    ["request_id", payload.requestId],
    ["nonce", payload.nonce],
    ["issued_at", payload.issuedAt],
    ["http_method", EXECUTION_ADMISSION_OBSERVATION_V1_METHOD],
    ["request_path", EXECUTION_ADMISSION_OBSERVATION_V1_PATH],
  ]);
}
