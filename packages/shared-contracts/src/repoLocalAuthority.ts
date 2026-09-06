import { createHash } from "node:crypto";

export const REPO_LOCAL_AUTHORITY_VERSION = 1 as const;

export interface DeclaredRepositoryLocation {
  workspaceId: string;
  membershipId: string;
  deviceId: string;
  logicalRepositoryId: string;
  canonicalAlias: string;
  synonyms: readonly string[];
  displayName: string;
  normalizedRemoteIdentity: string;
  defaultBranch: string;
  deviceRepositoryLocationId: string;
  deviceRepositoryObservedAt: string;
  canonicalRepoPathHash: string;
  locationRevision: number;
  registryRevision: number;
}

export interface RepoLocalAuthorityBinding {
  authorityVersion: typeof REPO_LOCAL_AUTHORITY_VERSION;
  authorityKind: "DEVICE_DECLARED_REPOSITORY";
  bindingId: string;
  workspaceId: string;
  membershipId: string;
  deviceId: string;
  repositoryId: string;
  canonicalAlias: string;
  locationRevision: number;
  registryRevision: number;
  authorityRevision: number;
  issuedAt: string;
  expiresAt: string;
}

export interface RepoLocalDiscoveryResponse {
  discoveryAuthority: unknown;
  projection: unknown;
}

const HASH = /^[a-f0-9]{64}$/i;
const UUID_OR_OPAQUE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const KEYS = new Set([
  "authorityVersion", "authorityKind", "bindingId", "workspaceId", "membershipId", "deviceId",
  "repositoryId", "canonicalAlias", "locationRevision", "registryRevision", "authorityRevision",
  "issuedAt", "expiresAt",
]);

function record(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid repo local authority binding");
  return input as Record<string, unknown>;
}

function id(value: unknown, field: string): string {
  if (typeof value !== "string" || !UUID_OR_OPAQUE.test(value)) throw new Error(`Invalid repo local authority field: ${field}`);
  return value;
}

function positive(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) throw new Error(`Invalid repo local authority field: ${field}`);
  return value;
}

function timestamp(value: unknown, field: string): string {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) throw new Error(`Invalid repo local authority field: ${field}`);
  return value;
}

export function parseRepoLocalAuthorityBinding(input: unknown): RepoLocalAuthorityBinding {
  const value = record(input);
  for (const key of Object.keys(value)) if (!KEYS.has(key)) throw new Error("Invalid repo local authority binding shape");
  if (value.authorityVersion !== REPO_LOCAL_AUTHORITY_VERSION || value.authorityKind !== "DEVICE_DECLARED_REPOSITORY") throw new Error("Unsupported repo local authority binding");
  const issuedAt = timestamp(value.issuedAt, "issuedAt");
  const expiresAt = timestamp(value.expiresAt, "expiresAt");
  if (Date.parse(expiresAt) <= Date.parse(issuedAt)) throw new Error("Invalid repo local authority expiry");
  return {
    authorityVersion: REPO_LOCAL_AUTHORITY_VERSION,
    authorityKind: "DEVICE_DECLARED_REPOSITORY",
    bindingId: id(value.bindingId, "bindingId"),
    workspaceId: id(value.workspaceId, "workspaceId"),
    membershipId: id(value.membershipId, "membershipId"),
    deviceId: id(value.deviceId, "deviceId"),
    repositoryId: id(value.repositoryId, "repositoryId"),
    canonicalAlias: id(value.canonicalAlias, "canonicalAlias"),
    locationRevision: positive(value.locationRevision, "locationRevision"),
    registryRevision: positive(value.registryRevision, "registryRevision"),
    authorityRevision: positive(value.authorityRevision, "authorityRevision"),
    issuedAt,
    expiresAt,
  };
}

export function repoLocalAuthorityDigest(binding: Omit<RepoLocalAuthorityBinding, "authorityVersion">): string {
  return createHash("sha256").update(JSON.stringify([
    binding.authorityKind, binding.bindingId, binding.workspaceId, binding.membershipId,
    binding.deviceId, binding.repositoryId, binding.canonicalAlias, binding.locationRevision,
    binding.registryRevision, binding.authorityRevision, binding.issuedAt, binding.expiresAt,
  ])).digest("hex");
}
