import { canonicalContractBytes } from "./canonical.js";
import { createHash } from "node:crypto";

export const REPOSITORY_REGISTRY_CONTRACT_VERSION = 1 as const;

export interface DeviceRepositoryLocationProjection {
  workspaceId: string;
  deviceId: string;
  /** Stable persisted DeviceRepositoryLocation identity used by Genesis. */
  deviceRepositoryLocationId: string;
  /** Exact persisted observation timestamp used by Genesis evidence. */
  deviceRepositoryObservedAt: string;
  canonicalRepoPathHash: string;
  locationRevision: number;
}

export interface RepositoryRegistryEntry {
  logicalRepositoryId: string;
  canonicalAlias: string;
  synonyms: readonly string[];
  displayName: string;
  normalizedRemoteIdentity: string;
  defaultBranch: string;
  location: DeviceRepositoryLocationProjection;
}

export interface RepositoryRegistryProjection {
  projectionVersion: typeof REPOSITORY_REGISTRY_CONTRACT_VERSION;
  workspaceId: string;
  deviceId: string;
  membershipId: string;
  registryRevision: number;
  projectionDigest: string;
  issuedAt: string;
  expiresAt: string;
  repositories: readonly RepositoryRegistryEntry[];
}

const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const ALIAS_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const HASH_PATTERN = /^[a-f0-9]{64}$/i;
const BRANCH_PATTERN = /^[^\s]{1,255}$/;
const compareCanonicalString = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

const LOCATION_KEYS = new Set([
  "workspaceId", "deviceId", "deviceRepositoryLocationId", "deviceRepositoryObservedAt",
  "canonicalRepoPathHash", "locationRevision",
]);
const ENTRY_KEYS = new Set([
  "logicalRepositoryId", "canonicalAlias", "synonyms", "displayName",
  "normalizedRemoteIdentity", "defaultBranch", "location",
]);
const PROJECTION_KEYS = new Set([
  "projectionVersion", "workspaceId", "deviceId", "membershipId", "registryRevision",
  "projectionDigest", "issuedAt", "expiresAt", "repositories",
]);

function record(input: unknown, message: string): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error(message);
  return input as Record<string, unknown>;
}

function assertKnownKeys(input: Record<string, unknown>, keys: Set<string>, message: string): void {
  for (const key of Object.keys(input)) if (!keys.has(key)) throw new Error(message);
}

function requiredString(value: unknown, field: string, pattern = IDENTIFIER_PATTERN): string {
  if (typeof value !== "string" || !pattern.test(value)) throw new Error(`Invalid repository registry field: ${field}`);
  return value;
}

function displayName(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > 256) throw new Error("Invalid repository registry field: displayName");
  return value;
}

export function normalizeRepositoryRemoteIdentity(value: unknown): string {
  if (typeof value !== "string") throw new Error("Invalid repository registry field: normalizedRemoteIdentity");
  let normalized = value.trim().toLowerCase();
  if (!normalized || normalized.length > 512 || /[\s\u0000-\u001f\u007f]/.test(normalized)) throw new Error("Invalid repository registry field: normalizedRemoteIdentity");
  while (normalized.endsWith("/")) normalized = normalized.slice(0, -1);
  if (normalized.endsWith(".git")) normalized = normalized.slice(0, -4);
  while (normalized.endsWith("/")) normalized = normalized.slice(0, -1);
  if (normalized.startsWith("https://") || normalized.startsWith("ssh://")) {
    let remote: URL;
    try { remote = new URL(normalized); } catch { throw new Error("Invalid repository registry field: normalizedRemoteIdentity"); }
    if (!remote.hostname || remote.search || remote.hash || remote.password || (remote.protocol === "https:" && remote.username) || (remote.protocol !== "https:" && remote.protocol !== "ssh:") || !remote.pathname || remote.pathname === "/") {
      throw new Error("Invalid repository registry field: normalizedRemoteIdentity");
    }
  } else if (!/^git@[a-z0-9.-]+:[^?#\s]+$/.test(normalized)) {
    throw new Error("Invalid repository registry field: normalizedRemoteIdentity");
  }
  return normalized;
}

function positiveInteger(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) throw new Error(`Invalid repository registry field: ${field}`);
  return value;
}

function timestamp(value: unknown, field: string): string {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) throw new Error(`Invalid repository registry field: ${field}`);
  return value;
}

function stringList(value: unknown, field: string, pattern: RegExp): string[] {
  if (!Array.isArray(value) || value.some(item => typeof item !== "string" || !pattern.test(item))) throw new Error(`Invalid repository registry field: ${field}`);
  const result = value as string[];
  if (new Set(result).size !== result.length) throw new Error(`Duplicate repository registry field: ${field}`);
  return result;
}

function parseLocation(input: unknown, expectedWorkspaceId: string, expectedDeviceId: string): DeviceRepositoryLocationProjection {
  const value = record(input, "Invalid repository registry location");
  assertKnownKeys(value, LOCATION_KEYS, "Invalid repository registry location shape");
  const workspaceId = requiredString(value.workspaceId, "location.workspaceId");
  const deviceId = requiredString(value.deviceId, "location.deviceId");
  if (workspaceId !== expectedWorkspaceId || deviceId !== expectedDeviceId) throw new Error("Repository registry location is outside the projection scope");
  return {
    workspaceId,
    deviceId,
    deviceRepositoryLocationId: requiredString(value.deviceRepositoryLocationId, "location.deviceRepositoryLocationId"),
    deviceRepositoryObservedAt: timestamp(value.deviceRepositoryObservedAt, "location.deviceRepositoryObservedAt"),
    canonicalRepoPathHash: requiredString(value.canonicalRepoPathHash, "location.canonicalRepoPathHash", HASH_PATTERN).toLowerCase(),
    locationRevision: positiveInteger(value.locationRevision, "location.locationRevision"),
  };
}

function parseEntry(input: unknown, workspaceId: string, deviceId: string): RepositoryRegistryEntry {
  const value = record(input, "Invalid repository registry entry");
  assertKnownKeys(value, ENTRY_KEYS, "Invalid repository registry entry shape");
  const canonicalAlias = requiredString(value.canonicalAlias, "canonicalAlias", ALIAS_PATTERN);
  const synonyms = stringList(value.synonyms, "synonyms", ALIAS_PATTERN);
  if (synonyms.includes(canonicalAlias)) throw new Error("Repository registry alias is duplicated as a synonym");
  return {
    logicalRepositoryId: requiredString(value.logicalRepositoryId, "logicalRepositoryId"),
    canonicalAlias,
    synonyms,
    displayName: displayName(value.displayName),
    normalizedRemoteIdentity: normalizeRepositoryRemoteIdentity(value.normalizedRemoteIdentity),
    defaultBranch: requiredString(value.defaultBranch, "defaultBranch", BRANCH_PATTERN),
    location: parseLocation(value.location, workspaceId, deviceId),
  };
}

export function parseRepositoryRegistryProjection(input: unknown): RepositoryRegistryProjection {
  const value = record(input, "Invalid repository registry projection");
  assertKnownKeys(value, PROJECTION_KEYS, "Invalid repository registry projection shape");
  if (value.projectionVersion !== REPOSITORY_REGISTRY_CONTRACT_VERSION) throw new Error("Unsupported repository registry projection version");
  const workspaceId = requiredString(value.workspaceId, "workspaceId");
  const deviceId = requiredString(value.deviceId, "deviceId");
  const membershipId = requiredString(value.membershipId, "membershipId");
  if (!Array.isArray(value.repositories)) throw new Error("Invalid repository registry field: repositories");
  const repositories = value.repositories.map(entry => parseEntry(entry, workspaceId, deviceId));
  const logicalIds = repositories.map(repository => repository.logicalRepositoryId);
  const aliases = repositories.flatMap(repository => [repository.canonicalAlias, ...repository.synonyms]);
  if (new Set(logicalIds).size !== logicalIds.length) throw new Error("Duplicate logical repository in projection");
  if (new Set(aliases).size !== aliases.length) throw new Error("Duplicate repository alias in projection");
  const issuedAt = timestamp(value.issuedAt, "issuedAt");
  const expiresAt = timestamp(value.expiresAt, "expiresAt");
  if (Date.parse(expiresAt) <= Date.parse(issuedAt)) throw new Error("Invalid repository registry expiry");
  const projection = {
    projectionVersion: REPOSITORY_REGISTRY_CONTRACT_VERSION,
    workspaceId,
    deviceId,
    membershipId,
    registryRevision: positiveInteger(value.registryRevision, "registryRevision"),
    projectionDigest: requiredString(value.projectionDigest, "projectionDigest", HASH_PATTERN).toLowerCase(),
    issuedAt,
    expiresAt,
    repositories,
  };
  if (projection.projectionDigest !== repositoryRegistryProjectionDigest(projection)) throw new Error("Repository registry projection digest mismatch");
  return projection;
}

export function canonicalRepositoryRegistryProjectionBytes(input: Omit<RepositoryRegistryProjection, "projectionDigest">): Uint8Array {
  const repositories = [...input.repositories]
    .sort((left, right) => compareCanonicalString(left.logicalRepositoryId, right.logicalRepositoryId))
    .map(repository => ({
      logicalRepositoryId: repository.logicalRepositoryId,
      canonicalAlias: repository.canonicalAlias,
      synonyms: [...repository.synonyms].sort(compareCanonicalString),
      displayName: repository.displayName,
      normalizedRemoteIdentity: repository.normalizedRemoteIdentity,
      defaultBranch: repository.defaultBranch,
      location: {
        workspaceId: repository.location.workspaceId,
        deviceId: repository.location.deviceId,
        deviceRepositoryLocationId: repository.location.deviceRepositoryLocationId,
        deviceRepositoryObservedAt: repository.location.deviceRepositoryObservedAt,
        canonicalRepoPathHash: repository.location.canonicalRepoPathHash,
        locationRevision: repository.location.locationRevision,
      },
    }));
  return canonicalContractBytes("REPOSITORY_REGISTRY_PROJECTION", [
    ["projection_version", String(input.projectionVersion)], ["workspace_id", input.workspaceId],
    ["device_id", input.deviceId], ["membership_id", input.membershipId],
    ["registry_revision", String(input.registryRevision)], ["issued_at", input.issuedAt],
    ["expires_at", input.expiresAt], ["repositories", JSON.stringify(repositories)],
  ]);
}

export function repositoryRegistryProjectionDigest(input: Omit<RepositoryRegistryProjection, "projectionDigest">): string {
  return createHash("sha256").update(canonicalRepositoryRegistryProjectionBytes(input)).digest("hex");
}
