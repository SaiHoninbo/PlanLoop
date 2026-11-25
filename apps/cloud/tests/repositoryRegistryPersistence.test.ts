import { describe, expect, it } from "vitest";
import { upsertRepositoryRegistry } from "../src/repositoryRegistryPersistence.js";

const organizationId = "00000000-0000-4000-8000-000000000001";
const workspaceId = "00000000-0000-4000-8000-000000000002";
const membershipId = "00000000-0000-4000-8000-000000000003";
const deviceId = "00000000-0000-4000-8000-000000000004";
const repositoryId = "00000000-0000-4000-8000-000000000005";
const locationId = "00000000-0000-4000-8000-000000000006";
const actorUserId = "00000000-0000-4000-8000-000000000007";

describe("repository registry persistence", () => {
  it("records an immutable location snapshot in the same transaction as a location revision update", async () => {
    const previousObservedAt = new Date("2026-11-24T16:00:00.000Z");
    const nextObservedAt = new Date("2026-11-24T17:00:00.000Z");
    const previousPathHash = "a".repeat(64);
    const nextPathHash = "b".repeat(64);
    const repository = {
      id: repositoryId,
      organizationId,
      workspaceId,
      status: "ACTIVE",
      normalizedRemoteIdentity: "https://github.com/saihoninbo/planloop",
      defaultBranch: "main",
    };
    const currentLocation = {
      id: locationId,
      organizationId,
      workspaceId,
      membershipId,
      deviceId,
      repositoryId,
      canonicalRepoPathHash: previousPathHash,
      locationRevision: 1,
      observedAt: previousObservedAt,
    };
    const nextLocation = {
      ...currentLocation,
      canonicalRepoPathHash: nextPathHash,
      locationRevision: 2,
      observedAt: nextObservedAt,
    };
    const snapshots: Array<Record<string, unknown>> = [];
    const tx = {
      $queryRaw: async () => [],
      organization: { findUnique: async () => ({ id: organizationId, active: true }) },
      workspace: {
        findUnique: async () => ({ id: workspaceId, organizationId, active: true, registryRevision: 8 }),
        update: async () => ({ registryRevision: 9 }),
      },
      membership: {
        findFirst: async () => ({ id: membershipId, workspaceId, status: "ACTIVE", role: "workspace_owner" }),
        findUnique: async () => ({ id: membershipId, workspaceId, status: "ACTIVE" }),
      },
      device: { findUnique: async () => ({ id: deviceId, organizationId, workspaceId, membershipId, status: "ACTIVE" }) },
      logicalRepository: {
        findUnique: async () => repository,
        update: async ({ data }: { data: Record<string, unknown> }) => Object.assign(repository, data),
      },
      repositoryAlias: {
        findMany: async () => [],
        deleteMany: async () => ({ count: 0 }),
        updateMany: async () => ({ count: 0 }),
        upsert: async ({ create, update }: { create: Record<string, unknown>; update: Record<string, unknown> }) => ({ ...create, ...update }),
      },
      deviceRepositoryLocation: {
        findUnique: async () => currentLocation,
        upsert: async () => nextLocation,
      },
      deviceRepositoryLocationRevision: {
        createMany: async ({ data, skipDuplicates }: { data: Record<string, unknown>[]; skipDuplicates: boolean }) => {
          expect(skipDuplicates).toBe(true);
          snapshots.push(...data);
          return { count: data.length };
        },
      },
      auditEvent: { create: async () => ({ id: "00000000-0000-4000-8000-000000000008" }) },
    };
    const prisma = { $transaction: async (callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx) };

    const result = await upsertRepositoryRegistry(prisma as never, {
      organizationId,
      workspaceId,
      membershipId,
      deviceId,
      repositoryId,
      canonicalAlias: "planloop",
      canonicalRepoPathHash: nextPathHash,
      canonicalRemoteIdentity: repository.normalizedRemoteIdentity,
      defaultBranch: "main",
      observedAt: nextObservedAt,
      expectedRegistryRevision: 8,
      expectedLocationRevision: 1,
      actorUserId,
    });

    expect(result).toMatchObject({ registryRevision: 9, locationRevision: 2, repositoryId });
    expect(snapshots).toEqual([{
      deviceRepositoryLocationId: locationId,
      organizationId,
      workspaceId,
      membershipId,
      deviceId,
      repositoryId,
      canonicalRepoPathHash: nextPathHash,
      locationRevision: 2,
      observedAt: nextObservedAt,
    }]);
  });
});
