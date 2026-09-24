import type { PlatformBootstrapFirstUserClaimConfig } from "./platformBootstrapService.js";
import type { ValidatedCloudIdentity } from "./providerBinding.js";
import type {
  FirstUserMembershipClaimPreflight,
  FirstUserMembershipClaimRequest,
} from "./stores/prismaMembershipStore.js";

export interface FirstUserClaimPreflightRuntime {
  config: PlatformBootstrapFirstUserClaimConfig;
  read(identity: ValidatedCloudIdentity): Promise<FirstUserMembershipClaimPreflight>;
}

export function createFirstUserClaimPreflightRuntime(options: {
  config: PlatformBootstrapFirstUserClaimConfig;
  read: (
    identity: ValidatedCloudIdentity,
    request: FirstUserMembershipClaimRequest,
  ) => Promise<FirstUserMembershipClaimPreflight>;
}): FirstUserClaimPreflightRuntime {
  if (!options.config.enabled) throw new Error("first-user claim preflight requires an enabled claim target");
  return {
    config: options.config,
    read: (identity) => options.read(identity, {
      operationId: options.config.operationId,
      organizationId: options.config.organizationId,
      workspaceId: options.config.workspaceId,
      membershipId: options.config.membershipId,
      legacyUserId: options.config.legacyUserId,
      repositoryId: options.config.repositoryId,
    }),
  };
}
