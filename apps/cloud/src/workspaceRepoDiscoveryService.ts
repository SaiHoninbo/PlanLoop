import {
  assertWorkspaceRepoDiscoveryScope,
  parseRepositoryRegistryProjection,
  parseWorkspaceRepoDiscoveryAuthority,
  type RepositoryRegistryProjection,
  type WorkspaceRepoDiscoveryAuthority,
  type WorkspaceRepoDiscoveryScope,
} from "@planloop/shared-contracts";
import {
  buildWorkspaceRepoDiscoveryAuthority,
  materializeAssignmentScopedProjection,
  materializeDeviceDeclaredProjection,
  type AssignmentScopedProjectionInput,
  type DeviceDeclaredProjectionInput,
  type DiscoveryAuthorityInput,
} from "./repositoryRegistryContract.js";

export interface WorkspaceRepoDiscoveryExchange {
  authority: WorkspaceRepoDiscoveryAuthority;
  projection: RepositoryRegistryProjection;
}

export function issueWorkspaceRepoDiscoveryExchange(
  authorityInput: DiscoveryAuthorityInput,
  projectionInput: AssignmentScopedProjectionInput,
): WorkspaceRepoDiscoveryExchange {
  if (
    authorityInput.workspaceId !== projectionInput.workspaceId ||
    authorityInput.deviceId !== projectionInput.deviceId ||
    authorityInput.membershipId !== projectionInput.membershipId
  ) {
    throw new Error("Discovery authority and projection scope do not match");
  }
  const projection = materializeAssignmentScopedProjection(projectionInput);
  const authority = buildWorkspaceRepoDiscoveryAuthority(authorityInput, projection);
  return { authority, projection };
}

export function issueDeviceRepoDiscoveryExchange(
  authorityInput: DiscoveryAuthorityInput,
  projectionInput: DeviceDeclaredProjectionInput,
): WorkspaceRepoDiscoveryExchange {
  if (authorityInput.workspaceId !== projectionInput.workspaceId || authorityInput.deviceId !== projectionInput.deviceId || authorityInput.membershipId !== projectionInput.membershipId) {
    throw new Error("Discovery authority and device projection scope do not match");
  }
  const projection = materializeDeviceDeclaredProjection(projectionInput);
  const authority = buildWorkspaceRepoDiscoveryAuthority(authorityInput, projection);
  return { authority, projection };
}

export function parseDiscoveryExchange(input: unknown): WorkspaceRepoDiscoveryExchange {
  const value = input as Record<string, unknown>;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid discovery exchange");
  for (const key of Object.keys(value)) if (key !== "authority" && key !== "projection") throw new Error("Invalid discovery exchange shape");
  const authority = parseWorkspaceRepoDiscoveryAuthority(value.authority);
  const projection = parseRepositoryRegistryProjection(value.projection);
  if (
    authority.workspaceId !== projection.workspaceId ||
    authority.deviceId !== projection.deviceId ||
    authority.membershipId !== projection.membershipId ||
    authority.projectionDigest !== projection.projectionDigest
  ) {
    throw new Error("Discovery exchange scope mismatch");
  }
  return { authority, projection };
}

export function requireDiscoveryScope(
  authority: WorkspaceRepoDiscoveryAuthority,
  scope: WorkspaceRepoDiscoveryScope,
): WorkspaceRepoDiscoveryAuthority {
  assertWorkspaceRepoDiscoveryScope(authority, scope);
  return authority;
}
