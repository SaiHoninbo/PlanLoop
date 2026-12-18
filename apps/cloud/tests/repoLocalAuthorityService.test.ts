import { describe, expect, it } from "vitest";
import { declareRepositoryForDevice, projectDeclaredRepositoryLocation } from "../src/repoLocalAuthorityService.js";

const base = {
  organizationId: "00000000-0000-4000-8000-000000000001",
  workspaceId: "00000000-0000-4000-8000-000000000002",
  membershipId: "00000000-0000-4000-8000-000000000003",
  deviceId: "00000000-0000-4000-8000-000000000004",
  actorUserId: "00000000-0000-4000-8000-000000000005",
  logicalKey: "planloop",
  displayName: "PlanLoop",
  canonicalAlias: "planloop",
  normalizedRemoteIdentity: "https://github.com/example/planloop.git",
  defaultBranch: "main",
  canonicalRepoPathHash: "a".repeat(64),
};

function declarationFixture(repositoryOverrides: Record<string, unknown> = {}, assigned = true, activeSessions: Record<string, any>[] = []) {
  const repository: Record<string, any> = {
    id: "00000000-0000-4000-8000-000000000007",
    organizationId: base.organizationId,
    workspaceId: base.workspaceId,
    logicalKey: base.logicalKey,
    displayName: base.displayName,
    status: "ACTIVE",
    normalizedRemoteIdentity: "https://github.com/example/planloop",
    defaultBranch: null,
    ...repositoryOverrides,
  };
  const repositoryUpdates: unknown[] = [];
  const locations: Record<string, unknown>[] = [];
  const locationRevisions: Record<string, unknown>[] = [];
  const capabilityRevocations: Record<string, unknown>[] = [];
  const sessionUpdates: Record<string, unknown>[] = [];
  const bindingCreates: Record<string, unknown>[] = [];
  const auditEvents: Record<string, unknown>[] = [];
  const goal = {
    id: "00000000-0000-4000-8000-000000000011",
    organizationId: base.organizationId,
    workspaceId: base.workspaceId,
    codexGoalId: "00000000-0000-4000-8000-000000000012",
    status: "ACTIVE",
    runtimeDisposition: null,
    semanticRevision: 2,
    updatedAt: new Date("2026-10-01T00:00:00.000Z"),
  };
  const goalVersion = {
    id: "00000000-0000-4000-8000-000000000013",
    goalId: goal.id,
    organizationId: base.organizationId,
    workspaceId: base.workspaceId,
    version: 1,
    status: "ACTIVE",
  };
  const formalBindings = new Map<string, Record<string, any>>();
  const sessionById = new Map(activeSessions.map(session => [session.id, session]));
  for (const session of activeSessions) {
    if (session.currentGoalRepoBindingId && session.formalBinding) {
      formalBindings.set(session.currentGoalRepoBindingId, session.formalBinding);
    }
  }
  let aliasMutationCount = 0;
  const aliases: Record<string, unknown>[] = [{
    id: "00000000-0000-4000-8000-000000000008",
    workspaceId: base.workspaceId,
    organizationId: base.organizationId,
    repositoryId: repository.id,
    kind: "CANONICAL",
    alias: "planloop",
    normalizedAlias: "planloop",
  }];
  const now = new Date(Date.now() + 60_000);
  const tx = {
    $queryRaw: async () => [],
    organization: { findUnique: async () => ({ id: base.organizationId, active: true }) },
    workspace: {
      findUnique: async () => ({ id: base.workspaceId, organizationId: base.organizationId, active: true, registryRevision: 4, organization: { active: true } }),
      update: async () => ({ registryRevision: 5 }),
    },
    membership: { findUnique: async () => ({ id: base.membershipId, workspaceId: base.workspaceId, status: "ACTIVE" }) },
    membershipRepositoryAssignment: {
      findUnique: async () => assigned ? { organizationId: base.organizationId, workspaceId: base.workspaceId } : null,
    },
    device: { findUnique: async () => ({ id: base.deviceId, organizationId: base.organizationId, workspaceId: base.workspaceId, membershipId: base.membershipId, status: "ACTIVE", desktopLeaseExpiresAt: now }) },
    logicalRepository: {
      findUnique: async () => repository,
      update: async ({ data }: { data: Record<string, unknown> }) => {
        repositoryUpdates.push(data);
        Object.assign(repository, data);
        return repository;
      },
    },
    repositoryAlias: {
      findMany: async () => aliases,
      deleteMany: async () => { aliasMutationCount++; return { count: 0 }; },
      upsert: async ({ create, update }: { create: Record<string, unknown>; update: Record<string, unknown> }) => {
        aliasMutationCount++;
        return { ...create, ...update };
      },
    },
    deviceRepositoryLocation: {
      findUnique: async () => locations[0] ?? null,
      upsert: async ({ create, update }: { create: Record<string, unknown>; update: Record<string, unknown> }) => {
        const existing = locations[0];
        const location = existing ? Object.assign(existing, update, {
          locationRevision: Number(existing.locationRevision) + 1,
        }) : {
          ...create,
          id: "00000000-0000-4000-8000-000000000009",
          locationRevision: 1,
          observedAt: new Date("2026-10-02T00:00:00.000Z"),
        };
        if (!existing) locations.push(location);
        return location;
      },
    },
    deviceRepositoryLocationRevision: {
      createMany: async ({ data, skipDuplicates }: { data: Record<string, unknown>[]; skipDuplicates: boolean }) => {
        expect(skipDuplicates).toBe(true);
        locationRevisions.push(...data);
        return { count: data.length };
      },
    },
    controlSession: {
      findMany: async () => activeSessions,
      update: async ({ where, data }: { where: { id: string }; data: Record<string, any> }) => {
        const session = sessionById.get(where.id);
        if (!session) throw new Error("missing control session fixture");
        Object.assign(session, data);
        sessionUpdates.push({ id: where.id, ...data });
        return session;
      },
    },
    readonlyCapability: {
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        capabilityRevocations.push({ where, data });
        return { count: 1 };
      },
    },
    goalRepoBinding: {
      findUnique: async ({ where }: { where: { id: string } }) => formalBindings.get(where.id) ?? null,
      create: async ({ data }: { data: Record<string, any> }) => {
        const binding = { ...data };
        bindingCreates.push(binding);
        formalBindings.set(binding.id, binding);
        return binding;
      },
    },
    goal: {
      findUnique: async ({ where }: { where: { id: string } }) => where.id === goal.id ? goal : null,
      updateMany: async ({ where, data }: { where: Record<string, any>; data: Record<string, any> }) => {
        if (where.id !== goal.id || where.semanticRevision !== goal.semanticRevision || goal.status !== "ACTIVE") return { count: 0 };
        goal.semanticRevision += data.semanticRevision.increment;
        goal.updatedAt = data.updatedAt;
        return { count: 1 };
      },
    },
    goalVersion: { findUnique: async ({ where }: { where: { id: string } }) => where.id === goalVersion.id ? goalVersion : null },
    auditEvent: { create: async ({ data }: { data: Record<string, unknown> }) => { auditEvents.push(data); return { id: "00000000-0000-4000-8000-000000000010" }; } },
  };
  const prisma = { $transaction: async (callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx) };
  return { prisma: prisma as never, repository, repositoryUpdates, locations, locationRevisions, aliases, capabilityRevocations, sessionUpdates, bindingCreates, auditEvents, goal, get aliasMutationCount() { return aliasMutationCount; } };
}

describe("repo-local authority service", () => {
  it("attaches the first device location for an assigned repository and preserves aliases", async () => {
    const fixture = declarationFixture();
    fixture.aliases.push({ ...fixture.aliases[0], kind: "SYNONYM", alias: "project", normalizedAlias: "project" });
    const input = { ...base, repositoryId: fixture.repository.id, expectedRegistryRevision: 4, initialLocationOnly: true as const };
    await expect(declareRepositoryForDevice(fixture.prisma, input)).resolves.toMatchObject({
      logicalRepositoryId: fixture.repository.id, synonyms: ["project"], defaultBranch: "main", locationRevision: 1, registryRevision: 5,
    });
    await expect(declareRepositoryForDevice(fixture.prisma, input)).rejects.toMatchObject({ code: "STALE_LOCATION_REVISION" });
    expect(fixture.aliasMutationCount).toBe(0);
    expect(fixture.locations).toHaveLength(1);
    expect(fixture.locationRevisions).toMatchObject([{
      deviceRepositoryLocationId: fixture.locations[0]!.id,
      locationRevision: 1,
      canonicalRepoPathHash: input.canonicalRepoPathHash,
    }]);
  });

  it.each([
    ["a changed path", "b".repeat(64)],
    ["the same path", base.canonicalRepoPathHash],
  ])("creates a successor formal GoalRepoBinding when a declaration advances authority for %s", async (_scenario, previousPathHash) => {
    const sessionId = "00000000-0000-4000-8000-000000000014";
    const previousBindingId = "00000000-0000-4000-8000-000000000015";
    const session: Record<string, any> = {
      id: sessionId,
      organizationId: base.organizationId,
      workspaceId: base.workspaceId,
      membershipId: base.membershipId,
      deviceId: base.deviceId,
      repositoryId: "00000000-0000-4000-8000-000000000007",
      activeGoalRef: "00000000-0000-4000-8000-000000000012",
      authorityRevision: 4,
      status: "ACTIVE",
      currentGoalRepoBindingId: previousBindingId,
      currentGoalRepoBindingOrganizationId: base.organizationId,
      currentGoalRepoBindingWorkspaceId: base.workspaceId,
    };
    const previousBinding = {
      id: previousBindingId,
      organizationId: base.organizationId,
      workspaceId: base.workspaceId,
      sessionId,
      goalId: "00000000-0000-4000-8000-000000000011",
      goalVersionId: "00000000-0000-4000-8000-000000000013",
      goalVersion: 1,
      legacyActiveGoalRef: session.activeGoalRef,
      repositoryId: session.repositoryId,
      canonicalRemoteIdentity: "https://github.com/example/planloop",
      branch: "main",
      inheritedHead: "f".repeat(40),
      inheritedStatusDigest: "e".repeat(64),
      authorityRevision: 4,
      boundAt: new Date("2026-10-01T00:00:00.000Z"),
      boundByUserId: base.actorUserId,
    };
    const fixture = declarationFixture({ defaultBranch: "main" }, true, [{ ...session, formalBinding: previousBinding }]);
    fixture.locations.push({
      id: "00000000-0000-4000-8000-000000000016",
      organizationId: base.organizationId,
      workspaceId: base.workspaceId,
      membershipId: base.membershipId,
      deviceId: base.deviceId,
      repositoryId: session.repositoryId,
      canonicalRepoPathHash: previousPathHash,
      locationRevision: 1,
      observedAt: new Date("2026-10-01T00:00:00.000Z"),
    });

    const readback = await declareRepositoryForDevice(fixture.prisma, {
      ...base,
      repositoryId: session.repositoryId,
      expectedRegistryRevision: 4,
      expectedLocationRevision: 1,
    });

    expect(readback.locationRevision).toBe(2);
    expect(fixture.bindingCreates).toHaveLength(1);
    expect(fixture.bindingCreates[0]).toMatchObject({
      organizationId: base.organizationId,
      workspaceId: base.workspaceId,
      sessionId,
      goalId: previousBinding.goalId,
      goalVersionId: previousBinding.goalVersionId,
      goalVersion: previousBinding.goalVersion,
      legacyActiveGoalRef: previousBinding.legacyActiveGoalRef,
      repositoryId: session.repositoryId,
      canonicalRemoteIdentity: previousBinding.canonicalRemoteIdentity,
      branch: previousBinding.branch,
      inheritedHead: previousBinding.inheritedHead,
      inheritedStatusDigest: previousBinding.inheritedStatusDigest,
      authorityRevision: 5,
      boundByUserId: base.actorUserId,
    });
    expect(fixture.bindingCreates[0]!.id).not.toBe(previousBindingId);
    expect(fixture.sessionUpdates).toEqual([expect.objectContaining({
      id: sessionId,
      currentGoalRepoBindingId: fixture.bindingCreates[0]!.id,
      currentGoalRepoBindingOrganizationId: base.organizationId,
      currentGoalRepoBindingWorkspaceId: base.workspaceId,
      authorityRevision: 5,
    })]);
    expect(fixture.capabilityRevocations).toHaveLength(1);
    expect(fixture.goal.semanticRevision).toBe(3);
    expect(fixture.auditEvents.map(event => event.action))
      .toContain("GOAL_REPO_BINDING_LOCATION_REVISION_ADVANCED");
  });

  it("fails closed when the active formal binding is already stale before a location declaration", async () => {
    const sessionId = "00000000-0000-4000-8000-000000000024";
    const previousBindingId = "00000000-0000-4000-8000-000000000025";
    const session: Record<string, any> = {
      id: sessionId,
      organizationId: base.organizationId,
      workspaceId: base.workspaceId,
      membershipId: base.membershipId,
      deviceId: base.deviceId,
      repositoryId: "00000000-0000-4000-8000-000000000007",
      activeGoalRef: "00000000-0000-4000-8000-000000000012",
      authorityRevision: 5,
      status: "ACTIVE",
      currentGoalRepoBindingId: previousBindingId,
      currentGoalRepoBindingOrganizationId: base.organizationId,
      currentGoalRepoBindingWorkspaceId: base.workspaceId,
    };
    const staleBinding = {
      id: previousBindingId,
      organizationId: base.organizationId,
      workspaceId: base.workspaceId,
      sessionId,
      goalId: "00000000-0000-4000-8000-000000000011",
      goalVersionId: "00000000-0000-4000-8000-000000000013",
      goalVersion: 1,
      legacyActiveGoalRef: session.activeGoalRef,
      repositoryId: session.repositoryId,
      canonicalRemoteIdentity: "https://github.com/example/planloop",
      branch: "main",
      inheritedHead: "f".repeat(40),
      inheritedStatusDigest: "e".repeat(64),
      authorityRevision: 4,
      boundAt: new Date("2026-10-01T00:00:00.000Z"),
      boundByUserId: base.actorUserId,
    };
    const fixture = declarationFixture({ defaultBranch: "main" }, true, [{ ...session, formalBinding: staleBinding }]);
    fixture.locations.push({
      id: "00000000-0000-4000-8000-000000000026",
      organizationId: base.organizationId,
      workspaceId: base.workspaceId,
      membershipId: base.membershipId,
      deviceId: base.deviceId,
      repositoryId: session.repositoryId,
      canonicalRepoPathHash: "b".repeat(64),
      locationRevision: 1,
      observedAt: new Date("2026-10-01T00:00:00.000Z"),
    });

    await expect(declareRepositoryForDevice(fixture.prisma, {
      ...base,
      repositoryId: session.repositoryId,
      expectedRegistryRevision: 4,
      expectedLocationRevision: 1,
    })).rejects.toMatchObject({ code: "ATTESTATION_STALE" });
    expect(fixture.bindingCreates).toEqual([]);
    expect(fixture.sessionUpdates).toEqual([]);
    expect(fixture.auditEvents).toEqual([]);
  });

  it("rejects an initial location unless the assigned repository identity and registry revision match", async () => {
    const fixture = declarationFixture({}, false);
    const input = { ...base, repositoryId: fixture.repository.id, expectedRegistryRevision: 4, initialLocationOnly: true as const };
    await expect(declareRepositoryForDevice(fixture.prisma, input)).rejects.toMatchObject({ code: "REPOSITORY_ASSIGNMENT_REQUIRED" });
    await expect(declareRepositoryForDevice(fixture.prisma, { ...input, expectedRegistryRevision: 3 })).rejects.toMatchObject({ code: "REGISTRY_REVISION_MISMATCH" });
    await expect(declareRepositoryForDevice(fixture.prisma, { ...input, normalizedRemoteIdentity: "https://github.com/example/unrelated" })).rejects.toMatchObject({ code: "REPOSITORY_IDENTITY_MISMATCH" });
    expect(fixture.locations).toHaveLength(0);
    expect(fixture.aliasMutationCount).toBe(0);
  });

  it("rejects invalid local identity before opening a transaction", async () => {
    const prisma = { $transaction: async () => { throw new Error("transaction should not be opened"); } } as never;
    await expect(declareRepositoryForDevice(prisma, { ...base, canonicalAlias: "../escape" })).rejects.toMatchObject({ code: "INVALID_REPOSITORY_ALIAS" });
    await expect(declareRepositoryForDevice(prisma, { ...base, normalizedRemoteIdentity: "file:///secret" })).rejects.toMatchObject({ code: "INVALID_REPOSITORY_REMOTE" });
    await expect(declareRepositoryForDevice(prisma, { ...base, normalizedRemoteIdentity: "https://user:secret@github.com/example/planloop.git" })).rejects.toMatchObject({ code: "INVALID_REPOSITORY_REMOTE" });
    await expect(declareRepositoryForDevice(prisma, { ...base, canonicalRepoPathHash: "not-a-digest" })).rejects.toMatchObject({ code: "INVALID_REPOSITORY_LOCATION" });
  });

  it("accepts a semantically matching mixed-case .git remote and canonicalizes the stored value", async () => {
    const fixture = declarationFixture({ normalizedRemoteIdentity: "https://github.com/SaiHoninbo/PlanLoop.git" });
    const result = await declareRepositoryForDevice(fixture.prisma, {
      ...base,
      normalizedRemoteIdentity: "https://github.com/saihoninbo/planloop",
    });

    expect(fixture.repository).toMatchObject({ normalizedRemoteIdentity: "https://github.com/saihoninbo/planloop", defaultBranch: "main" });
    expect(fixture.repositoryUpdates).toEqual([{ normalizedRemoteIdentity: "https://github.com/saihoninbo/planloop", defaultBranch: "main" }]);
    expect(result).toMatchObject({ normalizedRemoteIdentity: "https://github.com/saihoninbo/planloop", defaultBranch: "main" });
    expect(fixture.locations).toHaveLength(1);
  });

  it("accepts an already canonical remote while filling the unset branch", async () => {
    const fixture = declarationFixture({ normalizedRemoteIdentity: "https://github.com/example/planloop" });
    await expect(declareRepositoryForDevice(fixture.prisma, base)).resolves.toMatchObject({
      normalizedRemoteIdentity: "https://github.com/example/planloop",
      defaultBranch: "main",
    });
    expect(fixture.repositoryUpdates).toEqual([{ normalizedRemoteIdentity: "https://github.com/example/planloop", defaultBranch: "main" }]);
  });

  it("rejects a different repository remote without writing", async () => {
    const fixture = declarationFixture({ normalizedRemoteIdentity: "https://github.com/another-owner/other-repository.git" });
    await expect(declareRepositoryForDevice(fixture.prisma, base)).rejects.toMatchObject({ code: "REPOSITORY_IDENTITY_MISMATCH" });
    expect(fixture.repositoryUpdates).toEqual([]);
    expect(fixture.locations).toEqual([]);
  });

  it("rejects an invalid credential-bearing stored remote without writing", async () => {
    const fixture = declarationFixture({ normalizedRemoteIdentity: "https://user:secret@github.com/example/planloop.git" });
    await expect(declareRepositoryForDevice(fixture.prisma, base)).rejects.toMatchObject({ code: "INVALID_REPOSITORY_REMOTE" });
    expect(fixture.repositoryUpdates).toEqual([]);
    expect(fixture.locations).toEqual([]);
  });

  it("rejects an existing default-branch conflict without writing", async () => {
    const fixture = declarationFixture({ normalizedRemoteIdentity: "https://github.com/example/planloop", defaultBranch: "develop" });
    await expect(declareRepositoryForDevice(fixture.prisma, base)).rejects.toMatchObject({ code: "REPOSITORY_IDENTITY_MISMATCH" });
    expect(fixture.repositoryUpdates).toEqual([]);
    expect(fixture.locations).toEqual([]);
  });

  it("projects persisted location identity and observation timestamp into discovery", () => {
    const projected = projectDeclaredRepositoryLocation({
      id: "00000000-0000-4000-8000-000000000006",
      workspaceId: base.workspaceId,
      membershipId: base.membershipId,
      deviceId: base.deviceId,
      repositoryId: "00000000-0000-4000-8000-000000000007",
      canonicalRepoPathHash: base.canonicalRepoPathHash,
      locationRevision: 3,
      observedAt: new Date("2026-08-09T00:00:00.000Z"),
      repository: {
        displayName: base.displayName,
        normalizedRemoteIdentity: "https://github.com/example/planloop",
        defaultBranch: "main",
        repositoryAliases: [{ kind: "CANONICAL", alias: "planloop" }],
      },
    }, 11);
    expect(projected).toMatchObject({
      deviceRepositoryLocationId: "00000000-0000-4000-8000-000000000006",
      deviceRepositoryObservedAt: "2026-08-09T00:00:00.000Z",
      locationRevision: 3,
      registryRevision: 11,
    });
  });
});
