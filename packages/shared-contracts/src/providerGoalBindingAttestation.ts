import { createHash } from "node:crypto";
import { canonicalContractBytes } from "./canonical.js";

export const PROVIDER_GOAL_BINDING_ATTESTATION_VERSION = 1 as const;
export const PROVIDER_GOAL_BINDING_ATTESTATION_REQUEST_VERSION = 1 as const;
export const PROVIDER_GOAL_BINDING_ATTESTATION_TTL_MS = 10 * 60_000;
export const PROVIDER_GOAL_BINDING_ATTESTATION_PATH = "/v1/provider-goal-binding-attestations" as const;
export const PROVIDER_GOAL_BINDING_ATTESTATION_PROVENANCE = "DEVICE_ATTESTED_PROVIDER_OBSERVATION" as const;

export type ProviderGoalObservedState = "ACTIVE" | "BLOCKED" | "COMPLETE";
export type ProviderGoalBindingAttestationClassification = "VALID" | "PROVIDER_READBACK_DEGRADED";

export interface ProviderGoalReadback {
  providerGoalId: string;
  providerThreadId: string;
  objective: string;
  observedState: ProviderGoalObservedState;
  observedAt: string;
  providerEvidenceDigest: string;
}

export interface ProviderGoalBindingAttestationRequest {
  attestationRequestVersion: typeof PROVIDER_GOAL_BINDING_ATTESTATION_REQUEST_VERSION;
  workspaceId: string;
  sessionId: string;
  deviceId: string;
  requestId: string;
  issuedAt: string;
  nonce: string;
  httpMethod: "POST";
  requestPath: typeof PROVIDER_GOAL_BINDING_ATTESTATION_PATH;
  providerReadback: ProviderGoalReadback | null;
  deviceKeySignature: string;
}

export interface ProviderGoalBindingAttestation {
  attestationId: string;
  organizationId: string;
  workspaceId: string;
  goalId: string;
  goalRepoBindingId: string;
  providerThreadBindingId: string;
  sessionId: string;
  deviceId: string;
  membershipId: string;
  repositoryId: string;
  goalVersionId: string;
  goalVersion: number;
  goalContractDigest: string;
  providerGoalId: string;
  providerThreadId: string;
  objective: string;
  observedState: "ACTIVE";
  observedAt: string;
  expiresAt: string;
  providerEvidenceDigest: string;
  canonicalRemoteIdentity: string;
  branch: string;
  inheritedHead: string;
  inheritedStatusDigest: string;
  authorityRevision: number;
  deviceRepositoryLocationId: string;
  deviceRepositoryLocationRevision: number;
  deviceRepositoryPathDigest: string;
  deviceRepositoryObservedAt: string;
  provenanceKind: typeof PROVIDER_GOAL_BINDING_ATTESTATION_PROVENANCE;
  proofRequestId: string;
  proofIssuedAt: string;
  deviceProofDigest: string;
  attestedByUserId: string;
  createdAt: string;
}

export interface ProviderGoalBindingAttestationReadback {
  classification: ProviderGoalBindingAttestationClassification;
  continueSameGoal: true;
  attestation: ProviderGoalBindingAttestation;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const OFFSET_TIMESTAMP_PATTERN = /(?:Z|[+-][0-9]{2}:[0-9]{2})$/;
const NONCE_PATTERN = /^[A-Za-z0-9_-]{8,256}$/;
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{86}$/;

const REQUEST_KEYS = new Set([
  "attestationRequestVersion",
  "workspaceId",
  "sessionId",
  "deviceId",
  "requestId",
  "issuedAt",
  "nonce",
  "httpMethod",
  "requestPath",
  "providerReadback",
  "deviceKeySignature",
]);
const PROVIDER_READBACK_KEYS = new Set([
  "providerGoalId",
  "providerThreadId",
  "objective",
  "observedState",
  "observedAt",
  "providerEvidenceDigest",
]);
const RESPONSE_KEYS = new Set(["classification", "continueSameGoal", "attestation"]);
const ATTESTATION_KEYS = new Set([
  "attestationId",
  "organizationId",
  "workspaceId",
  "goalId",
  "goalRepoBindingId",
  "providerThreadBindingId",
  "sessionId",
  "deviceId",
  "membershipId",
  "repositoryId",
  "goalVersionId",
  "goalVersion",
  "goalContractDigest",
  "providerGoalId",
  "providerThreadId",
  "objective",
  "observedState",
  "observedAt",
  "expiresAt",
  "providerEvidenceDigest",
  "canonicalRemoteIdentity",
  "branch",
  "inheritedHead",
  "inheritedStatusDigest",
  "authorityRevision",
  "deviceRepositoryLocationId",
  "deviceRepositoryLocationRevision",
  "deviceRepositoryPathDigest",
  "deviceRepositoryObservedAt",
  "provenanceKind",
  "proofRequestId",
  "proofIssuedAt",
  "deviceProofDigest",
  "attestedByUserId",
  "createdAt",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function assertKnownKeys(value: Record<string, unknown>, allowed: ReadonlySet<string>, label: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new Error(`Invalid ${label} shape`);
  }
}

function uuid(value: unknown, field: string): string {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) throw new Error(`Invalid provider attestation field: ${field}`);
  return value.toLowerCase();
}

function boundedText(value: unknown, field: string, max: number): string {
  if (typeof value !== "string") throw new Error(`Invalid provider attestation field: ${field}`);
  const normalized = value.trim();
  if (!normalized || normalized.length > max) throw new Error(`Invalid provider attestation field: ${field}`);
  return normalized;
}

function timestamp(value: unknown, field: string): string {
  if (typeof value !== "string" || !OFFSET_TIMESTAMP_PATTERN.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new Error(`Invalid provider attestation field: ${field}`);
  }
  return new Date(value).toISOString();
}

function positiveInteger(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) throw new Error(`Invalid provider attestation field: ${field}`);
  return value;
}

function sha256(value: unknown, field: string): string {
  if (typeof value !== "string" || !SHA256_PATTERN.test(value)) throw new Error(`Invalid provider attestation field: ${field}`);
  return value;
}

function patternedText(value: unknown, field: string, pattern: RegExp): string {
  if (typeof value !== "string" || !pattern.test(value)) throw new Error(`Invalid provider attestation field: ${field}`);
  return value;
}

function observedState(value: unknown): ProviderGoalObservedState {
  if (value !== "ACTIVE" && value !== "BLOCKED" && value !== "COMPLETE") throw new Error("Invalid provider attestation field: observedState");
  return value;
}

function parseProviderReadback(input: unknown): ProviderGoalReadback {
  if (!isRecord(input)) throw new Error("Invalid provider readback");
  assertKnownKeys(input, PROVIDER_READBACK_KEYS, "provider readback");
  return {
    providerGoalId: boundedText(input.providerGoalId, "providerGoalId", 256),
    providerThreadId: boundedText(input.providerThreadId, "providerThreadId", 512),
    objective: boundedText(input.objective, "objective", 4096),
    observedState: observedState(input.observedState),
    observedAt: timestamp(input.observedAt, "observedAt"),
    providerEvidenceDigest: sha256(input.providerEvidenceDigest, "providerEvidenceDigest"),
  };
}

export function canonicalProviderGoalReadbackBytes(
  readback: Omit<ProviderGoalReadback, "providerEvidenceDigest">,
): Uint8Array {
  return canonicalContractBytes("PROVIDER_GOAL_READBACK", [
    ["provider_goal_id", readback.providerGoalId],
    ["provider_thread_id", readback.providerThreadId],
    ["objective", readback.objective],
    ["observed_state", readback.observedState],
    ["observed_at", readback.observedAt],
  ]);
}

export function digestProviderGoalReadback(
  readback: Omit<ProviderGoalReadback, "providerEvidenceDigest">,
): string {
  return createHash("sha256").update(canonicalProviderGoalReadbackBytes(readback)).digest("hex");
}

export function canonicalProviderGoalBindingAttestationRequestBytes(
  request: Omit<ProviderGoalBindingAttestationRequest, "deviceKeySignature">,
): Uint8Array {
  const fields: [string, string][] = [
    ["attestation_request_version", String(request.attestationRequestVersion)],
    ["workspace_id", request.workspaceId],
    ["session_id", request.sessionId],
    ["device_id", request.deviceId],
    ["request_id", request.requestId],
    ["issued_at", request.issuedAt],
    ["nonce", request.nonce],
    ["http_method", request.httpMethod],
    ["request_path", request.requestPath],
  ];
  if (request.providerReadback === null) {
    fields.push(["provider_readback", "null"]);
  } else {
    fields.push(
      ["provider_goal_id", request.providerReadback.providerGoalId],
      ["provider_thread_id", request.providerReadback.providerThreadId],
      ["objective", request.providerReadback.objective],
      ["observed_state", request.providerReadback.observedState],
      ["observed_at", request.providerReadback.observedAt],
      ["provider_evidence_digest", request.providerReadback.providerEvidenceDigest],
    );
  }
  return canonicalContractBytes("PROVIDER_GOAL_BINDING_ATTESTATION_REQUEST", fields);
}

export function parseProviderGoalBindingAttestationRequest(input: unknown): ProviderGoalBindingAttestationRequest {
  if (!isRecord(input)) throw new Error("Invalid provider Goal binding attestation request");
  assertKnownKeys(input, REQUEST_KEYS, "provider Goal binding attestation request");
  if (input.attestationRequestVersion !== PROVIDER_GOAL_BINDING_ATTESTATION_REQUEST_VERSION) {
    throw new Error("Unsupported provider Goal binding attestation request version");
  }
  return {
    attestationRequestVersion: PROVIDER_GOAL_BINDING_ATTESTATION_REQUEST_VERSION,
    workspaceId: uuid(input.workspaceId, "workspaceId"),
    sessionId: uuid(input.sessionId, "sessionId"),
    deviceId: uuid(input.deviceId, "deviceId"),
    requestId: uuid(input.requestId, "requestId"),
    issuedAt: timestamp(input.issuedAt, "issuedAt"),
    nonce: patternedText(input.nonce, "nonce", NONCE_PATTERN),
    httpMethod: input.httpMethod === "POST" ? "POST" : (() => { throw new Error("Invalid provider attestation method"); })(),
    requestPath: input.requestPath === PROVIDER_GOAL_BINDING_ATTESTATION_PATH
      ? PROVIDER_GOAL_BINDING_ATTESTATION_PATH
      : (() => { throw new Error("Invalid provider attestation path"); })(),
    providerReadback: input.providerReadback === null ? null : parseProviderReadback(input.providerReadback),
    deviceKeySignature: patternedText(input.deviceKeySignature, "deviceKeySignature", SIGNATURE_PATTERN),
  };
}

function parseAttestation(input: unknown): ProviderGoalBindingAttestation {
  if (!isRecord(input)) throw new Error("Invalid provider Goal binding attestation");
  assertKnownKeys(input, ATTESTATION_KEYS, "provider Goal binding attestation");
  if (input.observedState !== "ACTIVE") throw new Error("Invalid provider attestation field: observedState");
  const observedAt = timestamp(input.observedAt, "observedAt");
  const expiresAt = timestamp(input.expiresAt, "expiresAt");
  if (Date.parse(expiresAt) - Date.parse(observedAt) !== PROVIDER_GOAL_BINDING_ATTESTATION_TTL_MS) {
    throw new Error("Invalid provider attestation expiry");
  }
  const createdAt = timestamp(input.createdAt, "createdAt");
  return {
    attestationId: uuid(input.attestationId, "attestationId"),
    organizationId: uuid(input.organizationId, "organizationId"),
    workspaceId: uuid(input.workspaceId, "workspaceId"),
    goalId: uuid(input.goalId, "goalId"),
    goalRepoBindingId: uuid(input.goalRepoBindingId, "goalRepoBindingId"),
    providerThreadBindingId: uuid(input.providerThreadBindingId, "providerThreadBindingId"),
    sessionId: uuid(input.sessionId, "sessionId"),
    deviceId: uuid(input.deviceId, "deviceId"),
    membershipId: uuid(input.membershipId, "membershipId"),
    repositoryId: uuid(input.repositoryId, "repositoryId"),
    goalVersionId: uuid(input.goalVersionId, "goalVersionId"),
    goalVersion: positiveInteger(input.goalVersion, "goalVersion"),
    goalContractDigest: sha256(input.goalContractDigest, "goalContractDigest"),
    providerGoalId: boundedText(input.providerGoalId, "providerGoalId", 256),
    providerThreadId: boundedText(input.providerThreadId, "providerThreadId", 512),
    objective: boundedText(input.objective, "objective", 4096),
    observedState: "ACTIVE",
    observedAt,
    expiresAt,
    providerEvidenceDigest: sha256(input.providerEvidenceDigest, "providerEvidenceDigest"),
    canonicalRemoteIdentity: boundedText(input.canonicalRemoteIdentity, "canonicalRemoteIdentity", 1024),
    branch: boundedText(input.branch, "branch", 255),
    inheritedHead: boundedText(input.inheritedHead, "inheritedHead", 256),
    inheritedStatusDigest: sha256(input.inheritedStatusDigest, "inheritedStatusDigest"),
    authorityRevision: positiveInteger(input.authorityRevision, "authorityRevision"),
    deviceRepositoryLocationId: uuid(input.deviceRepositoryLocationId, "deviceRepositoryLocationId"),
    deviceRepositoryLocationRevision: positiveInteger(input.deviceRepositoryLocationRevision, "deviceRepositoryLocationRevision"),
    deviceRepositoryPathDigest: sha256(input.deviceRepositoryPathDigest, "deviceRepositoryPathDigest"),
    deviceRepositoryObservedAt: timestamp(input.deviceRepositoryObservedAt, "deviceRepositoryObservedAt"),
    provenanceKind: input.provenanceKind === PROVIDER_GOAL_BINDING_ATTESTATION_PROVENANCE
      ? PROVIDER_GOAL_BINDING_ATTESTATION_PROVENANCE
      : (() => { throw new Error("Invalid provider attestation provenance"); })(),
    proofRequestId: uuid(input.proofRequestId, "proofRequestId"),
    proofIssuedAt: timestamp(input.proofIssuedAt, "proofIssuedAt"),
    deviceProofDigest: sha256(input.deviceProofDigest, "deviceProofDigest"),
    attestedByUserId: uuid(input.attestedByUserId, "attestedByUserId"),
    createdAt,
  };
}

export function parseProviderGoalBindingAttestationReadback(input: unknown): ProviderGoalBindingAttestationReadback {
  if (!isRecord(input)) throw new Error("Invalid provider Goal binding attestation readback");
  assertKnownKeys(input, RESPONSE_KEYS, "provider Goal binding attestation readback");
  if (input.classification !== "VALID" && input.classification !== "PROVIDER_READBACK_DEGRADED") {
    throw new Error("Invalid provider attestation classification");
  }
  if (input.continueSameGoal !== true) throw new Error("Invalid provider attestation continuation authority");
  return {
    classification: input.classification,
    continueSameGoal: true,
    attestation: parseAttestation(input.attestation),
  };
}
