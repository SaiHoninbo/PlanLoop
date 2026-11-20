import { parseControlAuthoritySnapshotV2, type ControlAuthoritySnapshotV2 } from "./capabilityPolicy.js";

export const CONTROL_PLANE_CONTRACT_VERSION = 1 as const;
export const CONTROL_ACCESS_EXCHANGE_VERSION = 1 as const;
export const READONLY_CAPABILITY_SCOPE = "readonly_filesystem" as const;
export const MANAGED_REPOSITORY_CAPABILITY_HEADER = "x-planloop-repository-capability";
export const MANAGED_REPOSITORY_TOOLS = [
  "list_dir", "read_file", "read_files", "search_text",
  "repo_git_snapshot_get", "planloop_engineering_work_status_get",
] as const;
export type ManagedRepositoryTool = typeof MANAGED_REPOSITORY_TOOLS[number];

export function isManagedRepositoryTool(value: unknown): value is ManagedRepositoryTool {
  return (MANAGED_REPOSITORY_TOOLS as readonly unknown[]).includes(value);
}

export type ControlSessionStatus = "ACTIVE" | "CLOSED";
export type LogicalRepositoryStatus = "ACTIVE" | "INACTIVE";
export type ReadonlyCapabilityScope = typeof READONLY_CAPABILITY_SCOPE;

export interface ControlAccessExchangeRequest {
  exchangeVersion: typeof CONTROL_ACCESS_EXCHANGE_VERSION;
  endpointIdentity: string;
  /** Explicit repository selection for public request-scoped routing. */
  repositoryAlias?: string;
  includeCapabilityPolicyV2?: true;
}

export interface ControlAccessExchangeResponse {
  exchangeVersion: typeof CONTROL_ACCESS_EXCHANGE_VERSION;
  capabilityToken: string;
  expiresAt: string;
  capabilityPolicyV2?: ControlAuthoritySnapshotV2;
}

export interface ControlAuthoritySnapshot {
  snapshotVersion: typeof CONTROL_PLANE_CONTRACT_VERSION;
  sessionId: string;
  workspaceId: string;
  deviceId: string;
  repositoryId: string;
  canonicalAlias: string;
  canonicalRepoPathHash: string;
  locationRevision: number;
  registryRevision: number;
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
  "canonicalAlias",
  "canonicalRepoPathHash",
  "locationRevision",
  "registryRevision",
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

function requiredPositiveInteger(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new Error(`Invalid control authority snapshot field: ${field}`);
  }
  return value;
}

function requiredCanonicalAlias(value: unknown): string {
  const result = requiredString(value, "canonicalAlias").toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(result)) {
    throw new Error("Invalid control authority snapshot field: canonicalAlias");
  }
  return result;
}

function requiredRepositoryAlias(value: unknown): string {
  const result = requiredString(value, "repositoryAlias").toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(result)) {
    throw new Error("Invalid control access exchange field: repositoryAlias");
  }
  return result;
}

function requiredSha256(value: unknown, field: string): string {
  const result = requiredString(value, field).toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(result)) {
    throw new Error(`Invalid control authority snapshot field: ${field}`);
  }
  return result;
}

function assertStrictKeys(input: Record<string, unknown>, keys: ReadonlySet<string>, message: string): void {
  for (const key of Object.keys(input)) {
    if (!keys.has(key)) throw new Error(message);
  }
}

const EXCHANGE_REQUEST_KEYS = new Set(["exchangeVersion", "endpointIdentity", "repositoryAlias", "includeCapabilityPolicyV2"]);
const EXCHANGE_RESPONSE_KEYS = new Set(["exchangeVersion", "capabilityToken", "expiresAt", "capabilityPolicyV2"]);

export function parseControlAccessExchangeRequest(input: unknown): ControlAccessExchangeRequest {
  if (!isRecord(input)) throw new Error("Invalid control access exchange request");
  assertStrictKeys(input, EXCHANGE_REQUEST_KEYS, "Invalid control access exchange request shape");
  if (input.exchangeVersion !== CONTROL_ACCESS_EXCHANGE_VERSION) {
    throw new Error("Unsupported control access exchange version");
  }
  if (input.includeCapabilityPolicyV2 !== undefined && input.includeCapabilityPolicyV2 !== true) {
    throw new Error("Invalid capability policy request");
  }
  return {
    exchangeVersion: CONTROL_ACCESS_EXCHANGE_VERSION,
    endpointIdentity: requiredOpaqueString(input.endpointIdentity, "endpointIdentity"),
    ...(input.repositoryAlias === undefined
      ? {}
      : { repositoryAlias: requiredRepositoryAlias(input.repositoryAlias) }),
    ...(input.includeCapabilityPolicyV2 === true ? { includeCapabilityPolicyV2: true } : {}),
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
  const policy = input.capabilityPolicyV2 === undefined ? undefined : parseControlAuthoritySnapshotV2(input.capabilityPolicyV2);
  if (policy && Date.parse(policy.expiresAt) > Date.parse(expiresAt)) throw new Error("Capability policy outlives its exchange");
  return {
    exchangeVersion: CONTROL_ACCESS_EXCHANGE_VERSION,
    capabilityToken,
    expiresAt,
    ...(policy ? { capabilityPolicyV2: policy } : {}),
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
  const authorityRevision = requiredPositiveInteger(input.authorityRevision, "authorityRevision");
  const expiresAt = requiredString(input.expiresAt, "expiresAt");
  if (!Number.isFinite(Date.parse(expiresAt))) throw new Error("Invalid control authority snapshot expiry");

  return {
    snapshotVersion: CONTROL_PLANE_CONTRACT_VERSION,
    sessionId: requiredString(input.sessionId, "sessionId"),
    workspaceId: requiredString(input.workspaceId, "workspaceId"),
    deviceId: requiredString(input.deviceId, "deviceId"),
    repositoryId: requiredString(input.repositoryId, "repositoryId"),
    canonicalAlias: requiredCanonicalAlias(input.canonicalAlias),
    canonicalRepoPathHash: requiredSha256(input.canonicalRepoPathHash, "canonicalRepoPathHash"),
    locationRevision: requiredPositiveInteger(input.locationRevision, "locationRevision"),
    registryRevision: requiredPositiveInteger(input.registryRevision, "registryRevision"),
    activeGoalRef: requiredString(input.activeGoalRef, "activeGoalRef"),
    authorityRevision,
    scope: [READONLY_CAPABILITY_SCOPE],
    expiresAt,
  };
}
