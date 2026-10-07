import {
  evaluateCapabilityPolicyV2,
  projectCloudAdminSourcesV1,
  projectWebPmSourcesV1,
  type CapabilityPolicyRequestV2,
  type ControlAuthoritySnapshotV2,
  type ExistingSourceAuthorizationV1,
  type SourceRecordV1,
  type SourceProjectionSurfaceV1,
} from "@planloop/shared-contracts";
import { assertAdminActor, type CloudAdministrationActor } from "./cloudAdministrationService.js";
import { CloudDomainError } from "./errors.js";
import type { ValidatedCloudIdentity } from "./providerBinding.js";

export interface CloudSourcesRuntimeV1 {
  /** Read an existing, current authority snapshot for this workspace member. */
  resolveAuthority(
    identity: ValidatedCloudIdentity,
    input: { workspaceId: string; membershipId: string; userId: string; sessionId: string },
  ): Promise<{
    capabilityRequest: CapabilityPolicyRequestV2;
    authoritySnapshot: ControlAuthoritySnapshotV2;
  }>;
  /** The store must scope its read by both workspace and active membership. */
  listForMembership(input: { workspaceId: string; membershipId: string }): Promise<readonly SourceRecordV1[]>;
}

export interface CloudSourcesMembershipV1 {
  readonly active: boolean;
  readonly membershipId: string | null;
  readonly userId: string | null;
  readonly role: string;
}

export async function readCloudSourcesProjectionV1(input: {
  readonly runtime: CloudSourcesRuntimeV1;
  readonly identity: ValidatedCloudIdentity;
  readonly workspaceId: string;
  readonly membership: CloudSourcesMembershipV1;
  readonly sessionId: string;
  readonly surface: SourceProjectionSurfaceV1;
  readonly query?: string;
  readonly now?: number;
}) {
  const { identity, workspaceId, membership, runtime, surface } = input;
  if (!membership.active || !membership.membershipId || !membership.userId) {
    throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "an active workspace membership is required", 403);
  }

  if (surface === "CLOUD_ADMIN") {
    const adminActor: CloudAdministrationActor = {
      organizationId: identity.organizationId,
      userId: membership.userId,
      membershipId: membership.membershipId,
      role: membership.role,
    };
    assertAdminActor(adminActor);
  }

  const authority = await runtime.resolveAuthority(identity, {
    workspaceId,
    membershipId: membership.membershipId,
    userId: membership.userId,
    sessionId: input.sessionId,
  });
  const authorization: ExistingSourceAuthorizationV1 = {
    membershipId: membership.membershipId,
    membershipAuthorized: true,
    capabilityRequest: authority.capabilityRequest,
    authoritySnapshot: authority.authoritySnapshot,
  };
  const now = input.now ?? Date.now();
  const capabilityDecision = evaluateCapabilityPolicyV2(
    authorization.authoritySnapshot,
    authorization.capabilityRequest,
    now,
  );
  if (
    !Number.isFinite(now)
    || authorization.capabilityRequest.capabilityId !== "EXTERNAL_MCP_CONNECTORS"
    || authorization.capabilityRequest.workspaceId !== workspaceId
    || authorization.authoritySnapshot.workspaceId !== workspaceId
    || !capabilityDecision.allowed
    || capabilityDecision.capabilityId !== authorization.capabilityRequest.capabilityId
  ) {
    throw new CloudDomainError("SOURCE_ACCESS_NOT_AUTHORIZED", "current source access authority is required", 403);
  }

  const records = await runtime.listForMembership({
    workspaceId,
    membershipId: membership.membershipId,
  });
  const projectionInput = {
    authorization,
    records,
    purpose: surface === "CLOUD_ADMIN" ? "ADMIN_READ" : "PM_READ",
    query: input.query,
    now,
  };
  return surface === "CLOUD_ADMIN"
    ? projectCloudAdminSourcesV1(projectionInput)
    : projectWebPmSourcesV1(projectionInput);
}
