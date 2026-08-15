import {
  parseRepositoryRegistryProjection,
  parseWorkspaceRepoDiscoveryAuthority,
  type RepositoryRegistryEntry,
  type RepositoryRegistryProjection,
  type WorkspaceRepoDiscoveryAuthority,
} from "@planloop/shared-contracts";

export interface WorkspaceRepoDiscoveryExchange {
  authority: WorkspaceRepoDiscoveryAuthority;
  projection: RepositoryRegistryProjection;
}

export function parseDiscoveryExchange(input: unknown): WorkspaceRepoDiscoveryExchange {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid repository discovery response");
  const value = input as Record<string, unknown>;
  for (const key of Object.keys(value)) if (key !== "authority" && key !== "projection") throw new Error("Invalid repository discovery response shape");
  const authority = parseWorkspaceRepoDiscoveryAuthority(value.authority);
  const projection = parseRepositoryRegistryProjection(value.projection);
  if (
    authority.workspaceId !== projection.workspaceId ||
    authority.deviceId !== projection.deviceId ||
    authority.membershipId !== projection.membershipId ||
    authority.projectionDigest !== projection.projectionDigest ||
    authority.authorityRevision !== projection.registryRevision ||
    authority.issuedAt !== projection.issuedAt ||
    authority.expiresAt !== projection.expiresAt
  ) {
    throw new Error("Repository discovery authority and projection are not bound");
  }
  if (!authority.scope.includes("repository:list") || !authority.scope.includes("repository:resolve")) throw new Error("Repository discovery scope is incomplete");
  return { authority, projection };
}

export function resolveExplicitRepository(exchange: WorkspaceRepoDiscoveryExchange, alias: string): RepositoryRegistryEntry {
  const normalized = alias.trim().toLowerCase();
  if (!normalized) throw new Error("Repository alias is required");
  const matches = exchange.projection.repositories.filter(repository => repository.canonicalAlias === normalized || repository.synonyms.includes(normalized));
  if (matches.length === 0) throw new Error("REPOSITORY_ALIAS_NOT_FOUND");
  if (matches.length !== 1) throw new Error("REPOSITORY_ALIAS_AMBIGUOUS");
  return matches[0];
}

export function requireDiscoveryScope(exchange: WorkspaceRepoDiscoveryExchange, scope: { workspaceId: string; deviceId: string; membershipId: string }): void {
  if (exchange.authority.workspaceId !== scope.workspaceId || exchange.authority.deviceId !== scope.deviceId || exchange.authority.membershipId !== scope.membershipId || exchange.projection.workspaceId !== scope.workspaceId || exchange.projection.deviceId !== scope.deviceId || exchange.projection.membershipId !== scope.membershipId) {
    throw new Error("REPOSITORY_DISCOVERY_SCOPE_MISMATCH");
  }
}
