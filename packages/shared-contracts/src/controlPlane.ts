export const CONTROL_PLANE_CONTRACT_VERSION = 1 as const;
export const CONTROL_ACCESS_EXCHANGE_VERSION = 1 as const;
export const READONLY_CAPABILITY_SCOPE = "readonly_filesystem" as const;

export type ControlSessionStatus = "ACTIVE" | "CLOSED";
export type LogicalRepositoryStatus = "ACTIVE" | "INACTIVE";
export type ReadonlyCapabilityScope = typeof READONLY_CAPABILITY_SCOPE;

export interface ControlAccessExchangeRequest {
  exchangeVersion: typeof CONTROL_ACCESS_EXCHANGE_VERSION;
  endpointIdentity: string;
}

export interface ControlAccessExchangeResponse {
  exchangeVersion: typeof CONTROL_ACCESS_EXCHANGE_VERSION;
  capabilityToken: string;
  expiresAt: string;
}

export interface ControlAuthoritySnapshot {
  snapshotVersion: typeof CONTROL_PLANE_CONTRACT_VERSION;
  sessionId: string;
  workspaceId: string;
  deviceId: string;
  repositoryId: string;
  activeGoalRef: string;
  authorityRevision: number;
  scope: readonly [ReadonlyCapabilityScope];
  expiresAt: string;
}

const SNAPSHOT_KEYS = new Set([
  "snapshotVersion",
  "sessionId",
  "workspaceId",
  "deviceId",
  "repositoryId",
  "activeGoalRef",
  "authorityRevision",
  "scope",
  "expiresAt",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Invalid control authority snapshot field: ${field}`);
  }
  return value;
}

function requiredOpaqueString(value: unknown, field: string): string {
  const result = requiredString(value, field);
  if (!/^[A-Za-z0-9_-]{16,256}$/.test(result)) {
    throw new Error(`Invalid control access exchange field: ${field}`);
  }
  return result;
}

function assertStrictKeys(input: Record<string, unknown>, keys: ReadonlySet<string>, message: string): void {
  for (const key of Object.keys(input)) {
    if (!keys.has(key)) throw new Error(message);
  }
}

const EXCHANGE_REQUEST_KEYS = new Set(["exchangeVersion", "endpointIdentity"]);
const EXCHANGE_RESPONSE_KEYS = new Set(["exchangeVersion", "capabilityToken", "expiresAt"]);

export function parseControlAccessExchangeRequest(input: unknown): ControlAccessExchangeRequest {
  if (!isRecord(input)) throw new Error("Invalid control access exchange request");
  assertStrictKeys(input, EXCHANGE_REQUEST_KEYS, "Invalid control access exchange request shape");
  if (input.exchangeVersion !== CONTROL_ACCESS_EXCHANGE_VERSION) {
    throw new Error("Unsupported control access exchange version");
  }
  return {
    exchangeVersion: CONTROL_ACCESS_EXCHANGE_VERSION,
    endpointIdentity: requiredOpaqueString(input.endpointIdentity, "endpointIdentity"),
  };
}

export function parseControlAccessExchangeResponse(input: unknown): ControlAccessExchangeResponse {
  if (!isRecord(input)) throw new Error("Invalid control access exchange response");
  assertStrictKeys(input, EXCHANGE_RESPONSE_KEYS, "Invalid control access exchange response shape");
  if (input.exchangeVersion !== CONTROL_ACCESS_EXCHANGE_VERSION) {
    throw new Error("Unsupported control access exchange version");
  }
  const capabilityToken = requiredOpaqueString(input.capabilityToken, "capabilityToken");
  const expiresAt = requiredString(input.expiresAt, "expiresAt");
  if (!Number.isFinite(Date.parse(expiresAt))) throw new Error("Invalid control access exchange expiry");
  return {
    exchangeVersion: CONTROL_ACCESS_EXCHANGE_VERSION,
    capabilityToken,
    expiresAt,
  };
}

export function parseControlAuthoritySnapshot(input: unknown): ControlAuthoritySnapshot {
  if (!isRecord(input)) throw new Error("Invalid control authority snapshot");
  for (const key of Object.keys(input)) {
    if (!SNAPSHOT_KEYS.has(key)) throw new Error("Invalid control authority snapshot shape");
  }
  if (input.snapshotVersion !== CONTROL_PLANE_CONTRACT_VERSION) {
    throw new Error("Unsupported control authority snapshot version");
  }
  if (!Array.isArray(input.scope) || input.scope.length !== 1 || input.scope[0] !== READONLY_CAPABILITY_SCOPE) {
    throw new Error("Invalid control authority snapshot scope");
  }
  if (typeof input.authorityRevision !== "number" || !Number.isInteger(input.authorityRevision) || input.authorityRevision < 1) {
    throw new Error("Invalid control authority snapshot revision");
  }
  const expiresAt = requiredString(input.expiresAt, "expiresAt");
  if (!Number.isFinite(Date.parse(expiresAt))) throw new Error("Invalid control authority snapshot expiry");

  return {
    snapshotVersion: CONTROL_PLANE_CONTRACT_VERSION,
    sessionId: requiredString(input.sessionId, "sessionId"),
    workspaceId: requiredString(input.workspaceId, "workspaceId"),
    deviceId: requiredString(input.deviceId, "deviceId"),
    repositoryId: requiredString(input.repositoryId, "repositoryId"),
    activeGoalRef: requiredString(input.activeGoalRef, "activeGoalRef"),
    authorityRevision: input.authorityRevision,
    scope: [READONLY_CAPABILITY_SCOPE],
    expiresAt,
  };
}
