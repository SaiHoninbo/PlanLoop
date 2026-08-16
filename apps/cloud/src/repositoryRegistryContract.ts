import {
  parseRepositoryRegistryProjection,
  parseWorkspaceRepoDiscoveryAuthority,
  normalizeRepositoryRemoteIdentity,
  repositoryRegistryProjectionDigest,
  type DeviceRepositoryLocationProjection,
  type RepositoryRegistryEntry,
  type RepositoryRegistryProjection,
  type WorkspaceRepoDiscoveryAuthority,
  type WorkspaceRepoDiscoveryScope,
} from "@planloop/shared-contracts";

export interface RegistrySourceRepository {
  logicalRepositoryId: string;
  canonicalAlias: string;
  synonyms: readonly string[];
  displayName: string;
  normalizedRemoteIdentity: string;
  defaultBranch: string;
  assignedMembershipIds?: readonly string[];
  active: boolean;
  locations: readonly DeviceRepositoryLocationProjection[];
}

export interface DeviceDeclaredProjectionInput {
  workspaceId: string;
  deviceId: string;
  membershipId: string;
  registryRevision: number;
  issuedAt: string;
  expiresAt: string;
  repositories: readonly RegistrySourceRepository[];
}

export interface AssignmentScopedProjectionInput {
  workspaceId: string;
  deviceId: string;
  membershipId: string;
  registryRevision: number;
  issuedAt: string;
  expiresAt: string;
  repositories: readonly RegistrySourceRepository[];
}

export interface DiscoveryAuthorityInput {
  authorityId: string;
  workspaceId: string;
  deviceId: string;
  membershipId: string;
  authorityRevision: number;
  issuedAt: string;
  expiresAt: string;
  scope?: readonly WorkspaceRepoDiscoveryScope[];
}

/**
 * Materializes only the membership-assigned repositories with a location for
 * this exact workspace/device. The full registry and other device locations
 * never enter the launcher projection.
 */
export function materializeAssignmentScopedProjection(input: AssignmentScopedProjectionInput): RepositoryRegistryProjection {
  const repositories: RepositoryRegistryEntry[] = [];
  for (const source of input.repositories) {
    if (!source.active || !(source.assignedMembershipIds ?? []).includes(input.membershipId)) continue;
    const location = source.locations.find(candidate => candidate.workspaceId === input.workspaceId && candidate.deviceId === input.deviceId);
    if (!location) continue;
    repositories.push({
      logicalRepositoryId: source.logicalRepositoryId,
      canonicalAlias: source.canonicalAlias,
      synonyms: [...source.synonyms],
      displayName: source.displayName,
      normalizedRemoteIdentity: normalizeRepositoryRemoteIdentity(source.normalizedRemoteIdentity),
      defaultBranch: source.defaultBranch,
      location,
    });
  }
  const projectionWithoutDigest: Omit<RepositoryRegistryProjection, "projectionDigest"> = {
    projectionVersion: 1,
    workspaceId: input.workspaceId,
    deviceId: input.deviceId,
    membershipId: input.membershipId,
    registryRevision: input.registryRevision,
    issuedAt: input.issuedAt,
    expiresAt: input.expiresAt,
    repositories,
  };
  return parseRepositoryRegistryProjection({
    ...projectionWithoutDigest,
    projectionDigest: repositoryRegistryProjectionDigest(projectionWithoutDigest),
  });
}

/**
 * Materializes only repositories declared on this exact active device. The
 * legacy MembershipRepositoryAssignment table is intentionally not consulted.
 */
export function materializeDeviceDeclaredProjection(input: DeviceDeclaredProjectionInput): RepositoryRegistryProjection {
  const repositories: RepositoryRegistryEntry[] = [];
  for (const source of input.repositories) {
    if (!source.active) continue;
    const location = source.locations.find(candidate => candidate.workspaceId === input.workspaceId && candidate.deviceId === input.deviceId);
    if (!location) continue;
    repositories.push({
      logicalRepositoryId: source.logicalRepositoryId,
      canonicalAlias: source.canonicalAlias,
      synonyms: [...source.synonyms],
      displayName: source.displayName,
      normalizedRemoteIdentity: normalizeRepositoryRemoteIdentity(source.normalizedRemoteIdentity),
      defaultBranch: source.defaultBranch,
      location,
    });
  }
  const projectionWithoutDigest: Omit<RepositoryRegistryProjection, "projectionDigest"> = {
    projectionVersion: 1,
    workspaceId: input.workspaceId,
    deviceId: input.deviceId,
    membershipId: input.membershipId,
    registryRevision: input.registryRevision,
    issuedAt: input.issuedAt,
    expiresAt: input.expiresAt,
    repositories,
  };
  return parseRepositoryRegistryProjection({
    ...projectionWithoutDigest,
    projectionDigest: repositoryRegistryProjectionDigest(projectionWithoutDigest),
  });
}

/**
 * Issues the unbound discovery authority used before a repository is selected.
 * It intentionally has no repositoryId or activeGoalRef field.
 */
export function buildWorkspaceRepoDiscoveryAuthority(
  input: DiscoveryAuthorityInput,
  projection: RepositoryRegistryProjection,
): WorkspaceRepoDiscoveryAuthority {
  return parseWorkspaceRepoDiscoveryAuthority({
    authorityVersion: 1,
    authorityKind: "WORKSPACE_REPO_DISCOVERY",
    authorityId: input.authorityId,
    workspaceId: input.workspaceId,
    deviceId: input.deviceId,
    membershipId: input.membershipId,
    projectionDigest: projection.projectionDigest,
    scope: input.scope ?? ["repository:list", "repository:resolve"],
    authorityRevision: input.authorityRevision,
    issuedAt: input.issuedAt,
    expiresAt: input.expiresAt,
  });
}
