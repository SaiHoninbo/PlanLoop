import { describe, expect, it, vi } from "vitest";
import { PrismaControlPlaneStore } from "../src/stores/prismaControlPlaneStore.js";

describe("PrismaControlPlaneStore workspace capability projection", () => {
  it("rechecks selectability and workspace revocation before issuing each runtime policy snapshot", async () => {
    const now = Date.parse("2026-10-21T00:00:00.000Z");
    const sessionId = "00000000-0000-4000-8000-000000000001";
    const workspaceId = "00000000-0000-4000-8000-000000000002";
    const organizationId = "00000000-0000-4000-8000-000000000003";
    const deviceId = "00000000-0000-4000-8000-000000000004";
    const membershipId = "00000000-0000-4000-8000-000000000005";
    const repositoryId = "00000000-0000-4000-8000-000000000006";

    let policyRevision = 8;
    let workspaceOverrides: Array<{ capabilityId: string; effect: "ALLOW" | "RESTRICT" }> = [
      { capabilityId: "LOCAL_REPO_READONLY", effect: "ALLOW" },
      { capabilityId: "CLOUD_SYNC", effect: "ALLOW" },
      { capabilityId: "LOCAL_SOURCE_WRITE", effect: "RESTRICT" },
    ];
    const readWorkspacePolicy = vi.fn(async () => ({
      revision: policyRevision,
      overrides: workspaceOverrides,
    }));

    const prisma = {
      controlSession: {
        findUnique: vi.fn(async () => ({
          id: sessionId,
          organizationId,
          workspaceId,
          deviceId,
          membershipId,
          repositoryId,
          activeGoalRef: "goal-1",
          authorityRevision: 3,
          status: "ACTIVE",
        })),
      },
      logicalRepository: {
        findUnique: vi.fn(async () => ({ id: repositoryId, status: "ACTIVE" })),
      },
      device: {
        findUnique: vi.fn(async () => ({
          status: "ACTIVE",
          membershipId,
          workspaceId,
          organizationId,
          desktopLeaseExpiresAt: new Date(now + 60_000),
        })),
      },
      membership: {
        findUnique: vi.fn(async () => ({
          status: "ACTIVE",
          workspace: {
            registryRevision: 4,
            organizationId,
            active: true,
            organization: { active: true },
          },
        })),
      },
      deviceRepositoryLocation: {
        findUnique: vi.fn(async () => ({
          membershipId,
          workspaceId,
          canonicalRepoPathHash: "a".repeat(64),
          locationRevision: 2,
        })),
      },
      repositoryAlias: {
        findMany: vi.fn(async () => [{ alias: "planloop", normalizedAlias: "planloop" }]),
      },
      workspaceCapabilityPolicy: {
        findUnique: readWorkspacePolicy,
      },
    } as unknown as ConstructorParameters<typeof PrismaControlPlaneStore>[0];
    const isCapabilitySelectable = vi.fn(async (capabilityId: string, checkedAt: number) =>
      capabilityId === "LOCAL_REPO_READONLY" && checkedAt === now,
    );

    const store = new PrismaControlPlaneStore(prisma, isCapabilitySelectable);
    const snapshot = await store.readCapabilityPolicyV2ForSession(sessionId, now);

    expect(snapshot.defaultEffect).toBe("DENY");
    expect(snapshot.capabilities.map(({ capabilityId, effect }) => ({ capabilityId, effect }))).toEqual([
      { capabilityId: "LOCAL_REPO_READONLY", effect: "ALLOW" },
      { capabilityId: "LOCAL_SOURCE_WRITE", effect: "DENY" },
    ]);
    expect(isCapabilitySelectable).toHaveBeenCalledTimes(2);
    expect(isCapabilitySelectable).toHaveBeenNthCalledWith(1, "LOCAL_REPO_READONLY", now);
    expect(isCapabilitySelectable).toHaveBeenNthCalledWith(2, "CLOUD_SYNC", now);

    policyRevision = 9;
    workspaceOverrides = [{ capabilityId: "LOCAL_REPO_READONLY", effect: "RESTRICT" }];
    const revokedSnapshot = await store.readCapabilityPolicyV2ForSession(sessionId, now + 1);

    expect(readWorkspacePolicy).toHaveBeenCalledTimes(2);
    expect(revokedSnapshot.defaultEffect).toBe("DENY");
    expect(revokedSnapshot.capabilities.map(({ capabilityId, effect }) => ({ capabilityId, effect }))).toEqual([
      { capabilityId: "LOCAL_REPO_READONLY", effect: "DENY" },
    ]);
    expect(isCapabilitySelectable).toHaveBeenCalledTimes(2);
  });
});
