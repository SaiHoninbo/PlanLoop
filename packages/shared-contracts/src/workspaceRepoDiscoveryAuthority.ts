export const WORKSPACE_REPO_DISCOVERY_AUTHORITY_VERSION = 1 as const;
export const WORKSPACE_REPO_DISCOVERY_SCOPES = ["repository:list", "repository:resolve"] as const;
export type WorkspaceRepoDiscoveryScope = typeof WORKSPACE_REPO_DISCOVERY_SCOPES[number];

export interface WorkspaceRepoDiscoveryAuthority {
  authorityVersion: typeof WORKSPACE_REPO_DISCOVERY_AUTHORITY_VERSION;
  authorityKind: "WORKSPACE_REPO_DISCOVERY";
  authorityId: string;
  workspaceId: string;
  deviceId: string;
  membershipId: string;
  projectionDigest: string;
  scope: readonly WorkspaceRepoDiscoveryScope[];
  authorityRevision: number;
  issuedAt: string;
  expiresAt: string;
}

const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const HASH_PATTERN = /^[a-f0-9]{64}$/i;
const DISCOVERY_SCOPE_PATTERN = /^[A-Za-z]+:[a-z]+$/;
const DISCOVERY_AUTHORITY_KEYS = new Set([
  "authorityVersion", "authorityKind", "authorityId", "workspaceId", "deviceId",
  "membershipId", "projectionDigest", "scope", "authorityRevision", "issuedAt", "expiresAt",
]);

function record(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid workspace repo discovery authority");
  return input as Record<string, unknown>;
}

function requiredString(value: unknown, field: string, pattern = IDENTIFIER_PATTERN): string {
  if (typeof value !== "string" || !pattern.test(value)) throw new Error(`Invalid workspace repo discovery field: ${field}`);
  return value;
}

function positiveInteger(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) throw new Error(`Invalid workspace repo discovery field: ${field}`);
  return value;
}

function timestamp(value: unknown, field: string): string {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) throw new Error(`Invalid workspace repo discovery field: ${field}`);
  return value;
}

export function parseWorkspaceRepoDiscoveryAuthority(input: unknown): WorkspaceRepoDiscoveryAuthority {
  const value = record(input);
  for (const key of Object.keys(value)) if (!DISCOVERY_AUTHORITY_KEYS.has(key)) throw new Error("Invalid workspace repo discovery authority shape");
  if (value.authorityVersion !== WORKSPACE_REPO_DISCOVERY_AUTHORITY_VERSION || value.authorityKind !== "WORKSPACE_REPO_DISCOVERY") throw new Error("Unsupported workspace repo discovery authority");
  if (!Array.isArray(value.scope) || value.scope.some(item => typeof item !== "string" || !DISCOVERY_SCOPE_PATTERN.test(item))) throw new Error("Invalid workspace repo discovery field: scope");
  const scope = value.scope as string[];
  if (scope.length === 0 || new Set(scope).size !== scope.length || scope.some(item => !WORKSPACE_REPO_DISCOVERY_SCOPES.includes(item as WorkspaceRepoDiscoveryScope))) throw new Error("Invalid workspace repo discovery scope");
  const issuedAt = timestamp(value.issuedAt, "issuedAt");
  const expiresAt = timestamp(value.expiresAt, "expiresAt");
  if (Date.parse(expiresAt) <= Date.parse(issuedAt)) throw new Error("Invalid workspace repo discovery expiry");
  return {
    authorityVersion: WORKSPACE_REPO_DISCOVERY_AUTHORITY_VERSION,
    authorityKind: "WORKSPACE_REPO_DISCOVERY",
    authorityId: requiredString(value.authorityId, "authorityId"),
    workspaceId: requiredString(value.workspaceId, "workspaceId"),
    deviceId: requiredString(value.deviceId, "deviceId"),
    membershipId: requiredString(value.membershipId, "membershipId"),
    projectionDigest: requiredString(value.projectionDigest, "projectionDigest", HASH_PATTERN).toLowerCase(),
    scope: scope as WorkspaceRepoDiscoveryScope[],
    authorityRevision: positiveInteger(value.authorityRevision, "authorityRevision"),
    issuedAt,
    expiresAt,
  };
}

export function assertWorkspaceRepoDiscoveryScope(authority: WorkspaceRepoDiscoveryAuthority, requiredScope: WorkspaceRepoDiscoveryScope): void {
  if (!authority.scope.includes(requiredScope)) throw new Error(`Workspace repo discovery scope is missing: ${requiredScope}`);
}
