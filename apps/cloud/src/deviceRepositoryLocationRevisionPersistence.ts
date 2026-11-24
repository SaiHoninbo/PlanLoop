import type { Prisma } from "@prisma/client";

export interface DeviceRepositoryLocationRevisionSource {
  id: string;
  organizationId: string;
  workspaceId: string;
  membershipId: string;
  deviceId: string;
  repositoryId: string;
  canonicalRepoPathHash: string;
  locationRevision: number;
  observedAt: Date;
}

/** Persist the immutable observation backing any authority record for this location revision. */
export async function recordDeviceRepositoryLocationRevision(
  tx: Pick<Prisma.TransactionClient, "deviceRepositoryLocationRevision">,
  location: DeviceRepositoryLocationRevisionSource,
): Promise<void> {
  await tx.deviceRepositoryLocationRevision.create({
    data: {
      deviceRepositoryLocationId: location.id,
      organizationId: location.organizationId,
      workspaceId: location.workspaceId,
      membershipId: location.membershipId,
      deviceId: location.deviceId,
      repositoryId: location.repositoryId,
      canonicalRepoPathHash: location.canonicalRepoPathHash,
      locationRevision: location.locationRevision,
      observedAt: location.observedAt,
    },
  });
}
