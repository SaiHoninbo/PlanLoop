import { canonicalContractBytes } from "./canonical.js";

export const AUTHORITY_SNAPSHOT_CONTRACT_VERSION = 1 as const;
export const AUTHORITY_SNAPSHOT_REQUEST_VERSION = 1 as const;

export const AUTHORITY_SNAPSHOT_PURPOSES = [
  "PLAN_IDENTITY_VERIFY",
  "HANDOFF_COMPILE",
  "HANDOFF_CONSUME",
  "EXECUTION_GATE",
  "CLOSURE_INTAKE",
] as const;

export type AuthoritySnapshotPurpose = typeof AUTHORITY_SNAPSHOT_PURPOSES[number];
export type AuthoritySnapshotKind = "ACTIVE_AUTHORITY" | "CLOSURE_TOMBSTONE";
export type AuthoritySnapshotSessionStatus = "ACTIVE" | "CLOSED";
export type AuthoritySnapshotDeviceStatus = "PENDING" | "ACTIVE" | "INACTIVE" | "REVOKED";
export type AuthoritySnapshotClassificationReason =
  | "SESSION_CLOSED"
  | "DEVICE_INACTIVE"
  | "DEVICE_REVOKED"
  | "STALE_AUTHORITY_REVISION"
  | "IDENTITY_INCOMPLETE";

export interface AuthoritySnapshotRequest {
  snapshotRequestVersion: typeof AUTHORITY_SNAPSHOT_REQUEST_VERSION;
  deviceId: string;
  sessionId: string;
  requestId: string;
  runId: string;
  purpose: AuthoritySnapshotPurpose;
  expectedAuthorityRevision: number | null;
  issuedAt: string;
  nonce: string;
  httpMethod: "POST";
  requestPath: string;
  deviceKeySignature: string;
}

export interface ActiveAuthoritySnapshot {
  snapshotVersion: typeof AUTHORITY_SNAPSHOT_CONTRACT_VERSION;
  snapshotKind: "ACTIVE_AUTHORITY";
  requestId: string;
  runId: string;
  purpose: AuthoritySnapshotPurpose;
  sessionId: string;
  workspaceId: string;
  deviceId: string;
  projectId: string;
  repositoryId: string;
  activeGoalRef: string;
  authorityRevision: number;
  expectedAuthorityRevision: number | null;
  sessionStatus: "ACTIVE";
  deviceStatus: "ACTIVE";
  observedAt: string;
  expiresAt: string;
  classificationReasons: readonly [];
}

export interface ClosureTombstoneSnapshot {
  snapshotVersion: typeof AUTHORITY_SNAPSHOT_CONTRACT_VERSION;
  snapshotKind: "CLOSURE_TOMBSTONE";
  requestId: string;
  runId: string;
  purpose: "CLOSURE_INTAKE";
  sessionId: string;
  workspaceId: string;
  deviceId: string;
  projectId: string | null;
  repositoryId: string | null;
  activeGoalRef: string | null;
  authorityRevision: number;
  expectedAuthorityRevision: number | null;
  sessionStatus: AuthoritySnapshotSessionStatus;
  deviceStatus: AuthoritySnapshotDeviceStatus;
  observedAt: string;
  expiresAt: string;
  classificationReasons: readonly [AuthoritySnapshotClassificationReason, ...AuthoritySnapshotClassificationReason[]];
  authorityUsable: false;
  closureSuccessAuthorized: false;
  executionAuthorized: false;
}

export type SessionAuthoritySnapshot = ActiveAuthoritySnapshot | ClosureTombstoneSnapshot;

const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const PROJECT_REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/;
const NONCE_PATTERN = /^[A-Za-z0-9_-]{8,256}$/;
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{86}$/;
const AUTHORITY_REQUEST_PATH_PATTERN = /^\/v1\/control-sessions\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}\/authority-snapshot$/;

const AUTHORITY_REQUEST_KEYS = new Set([
  "snapshotRequestVersion",
  "deviceId",
  "sessionId",
  "requestId",
  "runId",
  "purpose",
  "expectedAuthorityRevision",
  "issuedAt",
  "nonce",
  "httpMethod",
  "requestPath",
  "deviceKeySignature",
]);

const SNAPSHOT_COMMON_KEYS = new Set([
  "snapshotVersion",
  "snapshotKind",
  "requestId",
  "runId",
  "purpose",
  "sessionId",
  "workspaceId",
  "deviceId",
  "projectId",
  "repositoryId",
  "activeGoalRef",
  "authorityRevision",
  "expectedAuthorityRevision",
  "sessionStatus",
  "deviceStatus",
  "observedAt",
  "expiresAt",
  "classificationReasons",
]);

const TOMBSTONE_KEYS = new Set([
  ...SNAPSHOT_COMMON_KEYS,
  "authorityUsable",
  "closureSuccessAuthorized",
  "executionAuthorized",
]);

const CLASSIFICATION_REASONS = new Set<AuthoritySnapshotClassificationReason>([
  "SESSION_CLOSED",
  "DEVICE_INACTIVE",
  "DEVICE_REVOKED",
  "STALE_AUTHORITY_REVISION",
  "IDENTITY_INCOMPLETE",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function requiredString(value: unknown, field: string, pattern = IDENTIFIER_PATTERN): string {
  if (typeof value !== "string" || !pattern.test(value)) {
    throw new Error(`Invalid authority snapshot field: ${field}`);
  }
  return value;
}

function nullableString(value: unknown, field: string, pattern = IDENTIFIER_PATTERN): string | null {
  if (value === null) return null;
  return requiredString(value, field, pattern);
}

function positiveRevision(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new Error(`Invalid authority snapshot field: ${field}`);
  }
  return value;
}

function nullableRevision(value: unknown, field: string): number | null {
  if (value === null) return null;
  return positiveRevision(value, field);
}

function timestamp(value: unknown, field: string): string {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) {
    throw new Error(`Invalid authority snapshot field: ${field}`);
  }
  return value;
}

function assertKnownKeys(input: Record<string, unknown>, keys: Set<string>): void {
  for (const key of Object.keys(input)) {
    if (!keys.has(key)) throw new Error("Invalid authority snapshot shape");
  }
}

function assertPurpose(value: unknown): AuthoritySnapshotPurpose {
  if (typeof value !== "string" || !AUTHORITY_SNAPSHOT_PURPOSES.includes(value as AuthoritySnapshotPurpose)) {
    throw new Error("Invalid authority snapshot purpose");
  }
  return value as AuthoritySnapshotPurpose;
}

function assertReasons(value: unknown, requireNonEmpty: false): [];
function assertReasons(value: unknown, requireNonEmpty: true): [AuthoritySnapshotClassificationReason, ...AuthoritySnapshotClassificationReason[]];
function assertReasons(value: unknown, requireNonEmpty: boolean): AuthoritySnapshotClassificationReason[] {
  if (!Array.isArray(value) || (requireNonEmpty && value.length === 0) || (!requireNonEmpty && value.length !== 0)) {
    throw new Error("Invalid authority snapshot classification reasons");
  }
  const reasons = value.map(reason => {
    if (typeof reason !== "string" || !CLASSIFICATION_REASONS.has(reason as AuthoritySnapshotClassificationReason)) {
      throw new Error("Invalid authority snapshot classification reason");
    }
    return reason as AuthoritySnapshotClassificationReason;
  });
  if (new Set(reasons).size !== reasons.length) throw new Error("Duplicate authority snapshot classification reason");
  return reasons;
}

function assertSnapshotTimes(observedAt: string, expiresAt: string): void {
  if (Date.parse(expiresAt) <= Date.parse(observedAt)) {
    throw new Error("Invalid authority snapshot expiry");
  }
}

export function parseProjectRef(value: unknown): string {
  if (typeof value !== "string") throw new Error("Invalid projectRef");
  const normalized = value.trim();
  if (!PROJECT_REF_PATTERN.test(normalized)) throw new Error("Invalid projectRef");
  return normalized;
}

export function canonicalAuthoritySnapshotRequestBytes(
  request: Omit<AuthoritySnapshotRequest, "deviceKeySignature">,
): Uint8Array {
  return canonicalContractBytes("AUTHORITY_SNAPSHOT_REQUEST", [
    ["snapshot_request_version", String(request.snapshotRequestVersion)],
    ["device_id", request.deviceId],
    ["session_id", request.sessionId],
    ["request_id", request.requestId],
    ["run_id", request.runId],
    ["purpose", request.purpose],
    ["expected_authority_revision", request.expectedAuthorityRevision === null ? "null" : String(request.expectedAuthorityRevision)],
    ["issued_at", request.issuedAt],
    ["nonce", request.nonce],
    ["http_method", request.httpMethod],
    ["request_path", request.requestPath],
  ]);
}

export function parseAuthoritySnapshotRequest(input: unknown): AuthoritySnapshotRequest {
  if (!isRecord(input)) throw new Error("Invalid authority snapshot request");
  assertKnownKeys(input, AUTHORITY_REQUEST_KEYS);
  if (input.snapshotRequestVersion !== AUTHORITY_SNAPSHOT_REQUEST_VERSION) throw new Error("Unsupported authority snapshot request version");
  const request: AuthoritySnapshotRequest = {
    snapshotRequestVersion: AUTHORITY_SNAPSHOT_REQUEST_VERSION,
    deviceId: requiredString(input.deviceId, "deviceId"),
    sessionId: requiredString(input.sessionId, "sessionId"),
    requestId: requiredString(input.requestId, "requestId"),
    runId: requiredString(input.runId, "runId"),
    purpose: assertPurpose(input.purpose),
    expectedAuthorityRevision: nullableRevision(input.expectedAuthorityRevision, "expectedAuthorityRevision"),
    issuedAt: timestamp(input.issuedAt, "issuedAt"),
    nonce: requiredString(input.nonce, "nonce", NONCE_PATTERN),
    httpMethod: input.httpMethod === "POST" ? "POST" : (() => { throw new Error("Invalid authority snapshot method"); })(),
    requestPath: requiredString(input.requestPath, "requestPath", AUTHORITY_REQUEST_PATH_PATTERN),
    deviceKeySignature: requiredString(input.deviceKeySignature, "deviceKeySignature", SIGNATURE_PATTERN),
  };
  return request;
}

export function parseSessionAuthoritySnapshot(input: unknown): SessionAuthoritySnapshot {
  if (!isRecord(input)) throw new Error("Invalid session authority snapshot");
  if (input.snapshotKind === "ACTIVE_AUTHORITY") {
    assertKnownKeys(input, SNAPSHOT_COMMON_KEYS);
    const observedAt = timestamp(input.observedAt, "observedAt");
    const expiresAt = timestamp(input.expiresAt, "expiresAt");
    assertSnapshotTimes(observedAt, expiresAt);
    const purpose = assertPurpose(input.purpose);
    const reasons = assertReasons(input.classificationReasons, false);
    if (input.snapshotVersion !== AUTHORITY_SNAPSHOT_CONTRACT_VERSION || input.sessionStatus !== "ACTIVE" || input.deviceStatus !== "ACTIVE") throw new Error("Invalid active authority snapshot state");
    if (input.projectId === null || input.repositoryId === null || input.activeGoalRef === null) throw new Error("Active authority identity is incomplete");
    return {
      snapshotVersion: AUTHORITY_SNAPSHOT_CONTRACT_VERSION,
      snapshotKind: "ACTIVE_AUTHORITY",
      requestId: requiredString(input.requestId, "requestId"),
      runId: requiredString(input.runId, "runId"),
      purpose,
      sessionId: requiredString(input.sessionId, "sessionId"),
      workspaceId: requiredString(input.workspaceId, "workspaceId"),
      deviceId: requiredString(input.deviceId, "deviceId"),
      projectId: parseProjectRef(input.projectId),
      repositoryId: requiredString(input.repositoryId, "repositoryId"),
      activeGoalRef: requiredString(input.activeGoalRef, "activeGoalRef"),
      authorityRevision: positiveRevision(input.authorityRevision, "authorityRevision"),
      expectedAuthorityRevision: nullableRevision(input.expectedAuthorityRevision, "expectedAuthorityRevision"),
      sessionStatus: "ACTIVE",
      deviceStatus: "ACTIVE",
      observedAt,
      expiresAt,
      classificationReasons: reasons,
    };
  }

  if (input.snapshotKind !== "CLOSURE_TOMBSTONE") throw new Error("Invalid session authority snapshot kind");
  assertKnownKeys(input, TOMBSTONE_KEYS);
  const observedAt = timestamp(input.observedAt, "observedAt");
  const expiresAt = timestamp(input.expiresAt, "expiresAt");
  assertSnapshotTimes(observedAt, expiresAt);
  if (
    input.snapshotVersion !== AUTHORITY_SNAPSHOT_CONTRACT_VERSION ||
    input.purpose !== "CLOSURE_INTAKE" ||
    input.authorityUsable !== false ||
    input.closureSuccessAuthorized !== false ||
    input.executionAuthorized !== false
  ) throw new Error("Invalid closure tombstone state");
  const reasons = assertReasons(input.classificationReasons, true);
  return {
    snapshotVersion: AUTHORITY_SNAPSHOT_CONTRACT_VERSION,
    snapshotKind: "CLOSURE_TOMBSTONE",
    requestId: requiredString(input.requestId, "requestId"),
    runId: requiredString(input.runId, "runId"),
    purpose: "CLOSURE_INTAKE",
    sessionId: requiredString(input.sessionId, "sessionId"),
    workspaceId: requiredString(input.workspaceId, "workspaceId"),
    deviceId: requiredString(input.deviceId, "deviceId"),
    projectId: input.projectId === null ? null : parseProjectRef(input.projectId),
    repositoryId: nullableString(input.repositoryId, "repositoryId"),
    activeGoalRef: nullableString(input.activeGoalRef, "activeGoalRef"),
    authorityRevision: positiveRevision(input.authorityRevision, "authorityRevision"),
    expectedAuthorityRevision: nullableRevision(input.expectedAuthorityRevision, "expectedAuthorityRevision"),
    sessionStatus: input.sessionStatus === "ACTIVE" || input.sessionStatus === "CLOSED" ? input.sessionStatus : (() => { throw new Error("Invalid tombstone session status"); })(),
    deviceStatus: input.deviceStatus === "PENDING" || input.deviceStatus === "ACTIVE" || input.deviceStatus === "INACTIVE" || input.deviceStatus === "REVOKED" ? input.deviceStatus : (() => { throw new Error("Invalid tombstone device status"); })(),
    observedAt,
    expiresAt,
    classificationReasons: reasons,
    authorityUsable: false,
    closureSuccessAuthorized: false,
    executionAuthorized: false,
  };
}
