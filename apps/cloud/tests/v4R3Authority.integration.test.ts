import { afterAll, describe, expect, it } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { bindGoalRepository, createGoalVersion, transitionGoalVersion } from "../src/goalBindingService.js";
import { readAssignedRepositoryRegistry, upsertRepositoryRegistry } from "../src/repositoryRegistryPersistence.js";
import { cleanupPrismaFixture, createPrismaFixture } from "./helpers/prismaFixtures.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
let prisma: PrismaClient | null = null;
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const wait = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

const payload = {
  objective: "r3 authority",
  acceptanceCriteria: [{ criterionId: "r3", description: "r3", required: true, verification: { verifierId: "verifier", verifierVersion: "1", verifierPolicyVersion: "1", typedParameters: {}, expectedResult: {}, freeFormCommand: false } }],
  constraints: [],
  nonGoals: [],
  stopConditions: [],
  verificationPolicy: {},
};

async function setup() {
  if (!prisma) prisma = new PrismaClient({ datasources: { db: { url: databaseUrl! } } });
  const fixture = await createPrismaFixture(prisma);
  const actorUserId = randomUUID();
  const actorMembershipId = randomUUID();
  const deviceId = randomUUID();
  const repositoryId = randomUUID();
  const sessionId = randomUUID();
  const goalId = randomUUID();
  await prisma.user.create({ data: { id: actorUserId, subjectHash: digest(`r3-actor-${actorUserId}`) } });
  await prisma.membership.create({ data: { id: actorMembershipId, userId: actorUserId, workspaceId: fixture.workspaceId, role: "workspace_admin", status: "ACTIVE" } });
  await prisma.device.create({ data: { id: deviceId, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, publicKeyPem: "r3-device", publicKeyHash: digest(deviceId), membershipId: fixture.membershipId, status: "ACTIVE" } });
  await prisma.logicalRepository.create({ data: { id: repositoryId, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, logicalKey: `r3-repository-${repositoryId}`, displayName: "R3", normalizedRemoteIdentity: "https://example.com/r3", defaultBranch: "main", status: "ACTIVE" } });
  await prisma.membershipRepositoryAssignment.create({ data: { id: randomUUID(), organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, membershipId: fixture.membershipId, repositoryId } });
  await prisma.controlSession.create({ data: { id: sessionId, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, deviceId, membershipId: fixture.membershipId, authorityRevision: 1, status: "ACTIVE" } });
  await prisma.goal.create({ data: { id: goalId, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, codexGoalId: `r3-${goalId}`, createdByUserId: fixture.userId } });
  const version = await createGoalVersion(prisma, { goalId, workspaceId: fixture.workspaceId, actorUserId: fixture.userId, version: 1, contractSchemaVersion: 1, contractPayload: payload });
  await transitionGoalVersion(prisma, { goalVersionId: version.id, workspaceId: fixture.workspaceId, actorUserId: fixture.userId, toStatus: "ACTIVE", changeReason: "r3", diffDigest: digest("r3-transition"), evidenceValidityImpact: "none", planInvalidationAssessment: "none" });
  return { fixture, actorUserId, actorMembershipId, deviceId, repositoryId, sessionId, goalId, goalVersionId: version.id };
}

async function cleanup(state: Awaited<ReturnType<typeof setup>>) {
  await prisma!.membership.delete({ where: { id_workspaceId: { id: state.actorMembershipId, workspaceId: state.fixture.workspaceId } } });
  await prisma!.user.delete({ where: { id: state.actorUserId } });
  await cleanupPrismaFixture(prisma!, state.fixture);
}

async function mutateAfterLockedMembership(state: Awaited<ReturnType<typeof setup>>, mutate: { status?: "SUSPENDED" | "REVOKED"; role?: string }, mutation: () => Promise<unknown>) {
  let release!: () => void;
  const releasePromise = new Promise<void>((resolve) => { release = resolve; });
  let locked!: () => void;
  const lockedPromise = new Promise<void>((resolve) => { locked = resolve; });
  const blocker = prisma!.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Membership" WHERE "id" = ${state.actorMembershipId}::uuid AND "workspaceId" = ${state.fixture.workspaceId}::uuid FOR UPDATE`;
    locked();
    await tx.membership.update({ where: { id_workspaceId: { id: state.actorMembershipId, workspaceId: state.fixture.workspaceId } }, data: mutate });
    await releasePromise;
  });
  await lockedPromise;
  const pendingMutation = mutation();
  await wait(40);
  release();
  await blocker;
  return pendingMutation;
}

describe.skipIf(!databaseUrl)("V4 R3 commit-time authority revalidation", () => {
  afterAll(async () => { await prisma?.$disconnect(); prisma = null; });

  it("rejects actor role downgrade during GoalVersion mutation without a row or audit", async () => {
    const state = await setup();
    try {
      const before = await prisma!.goalVersion.count({ where: { goalId: state.goalId } });
      await expect(mutateAfterLockedMembership(state, { role: "member" }, () => createGoalVersion(prisma!, { goalId: state.goalId, workspaceId: state.fixture.workspaceId, actorUserId: state.actorUserId, version: 2, contractSchemaVersion: 1, contractPayload: payload }))).rejects.toMatchObject({ code: "MEMBERSHIP_NOT_AUTHORIZED" });
      await expect(prisma!.goalVersion.count({ where: { goalId: state.goalId } })).resolves.toBe(before);
      await expect(prisma!.auditEvent.count({ where: { organizationId: state.fixture.organizationId, action: "GOAL_VERSION_CREATED" } })).resolves.toBe(1);
    } finally { await cleanup(state); }
  });

  it("rejects actor suspension during GoalVersion lifecycle transition without status or audit mutation", async () => {
    const state = await setup();
    try {
      await expect(mutateAfterLockedMembership(state, { status: "SUSPENDED" }, () => transitionGoalVersion(prisma!, { goalVersionId: state.goalVersionId, workspaceId: state.fixture.workspaceId, actorUserId: state.actorUserId, toStatus: "ARCHIVED", changeReason: "r3-suspension", diffDigest: digest("r3-suspension"), evidenceValidityImpact: "none", planInvalidationAssessment: "none" }))).rejects.toMatchObject({ code: "MEMBERSHIP_NOT_AUTHORIZED" });
      await expect(prisma!.goalVersion.findUnique({ where: { id: state.goalVersionId } })).resolves.toMatchObject({ status: "ACTIVE" });
      await expect(prisma!.auditEvent.count({ where: { organizationId: state.fixture.organizationId, action: "GOAL_VERSION_TRANSITIONED" } })).resolves.toBe(1);
    } finally { await cleanup(state); }
  });

  it("rejects actor revocation during GoalRepoBinding without binding, pointer, or revision mutation", async () => {
    const state = await setup();
    try {
      await expect(mutateAfterLockedMembership(state, { status: "REVOKED" }, () => bindGoalRepository(prisma!, state.actorUserId, { workspaceId: state.fixture.workspaceId, sessionId: state.sessionId, goalId: state.goalId, goalVersionId: state.goalVersionId, expectedAuthorityRevision: 1, repositoryId: state.repositoryId, canonicalRemoteIdentity: "https://example.com/r3", branch: "main", inheritedHead: digest("head"), inheritedStatusDigest: digest("status") }))).rejects.toMatchObject({ code: "MEMBERSHIP_NOT_AUTHORIZED" });
      await expect(prisma!.goalRepoBinding.count({ where: { sessionId: state.sessionId } })).resolves.toBe(0);
      await expect(prisma!.controlSession.findUnique({ where: { id: state.sessionId } })).resolves.toMatchObject({ authorityRevision: 1, currentGoalRepoBindingId: null });
    } finally { await cleanup(state); }
  });

  it("rejects actor revocation during Registry mutation without location, revision, alias, or audit mutation", async () => {
    const state = await setup();
    try {
      await expect(mutateAfterLockedMembership(state, { status: "REVOKED" }, () => upsertRepositoryRegistry(prisma!, { organizationId: state.fixture.organizationId, workspaceId: state.fixture.workspaceId, membershipId: state.fixture.membershipId, deviceId: state.deviceId, repositoryId: state.repositoryId, canonicalAlias: "r3", synonyms: [], canonicalRepoPathHash: digest("/r3"), canonicalRemoteIdentity: "https://example.com/r3", defaultBranch: "main", expectedRegistryRevision: 1, actorUserId: state.actorUserId }))).rejects.toMatchObject({ code: "MEMBERSHIP_NOT_AUTHORIZED" });
      await expect(prisma!.workspace.findUnique({ where: { id: state.fixture.workspaceId } })).resolves.toMatchObject({ registryRevision: 1 });
      await expect(prisma!.deviceRepositoryLocation.count({ where: { organizationId: state.fixture.organizationId } })).resolves.toBe(0);
      await expect(prisma!.repositoryAlias.count({ where: { organizationId: state.fixture.organizationId } })).resolves.toBe(0);
    } finally { await cleanup(state); }
  });

  it("rejects an inactive target membership during Registry mutation without persistence", async () => {
    const state = await setup();
    try {
      await prisma!.membership.update({ where: { id_workspaceId: { id: state.fixture.membershipId, workspaceId: state.fixture.workspaceId } }, data: { status: "SUSPENDED" } });
      await expect(upsertRepositoryRegistry(prisma!, { organizationId: state.fixture.organizationId, workspaceId: state.fixture.workspaceId, membershipId: state.fixture.membershipId, deviceId: state.deviceId, repositoryId: state.repositoryId, canonicalAlias: "r3-target", synonyms: [], canonicalRepoPathHash: digest("/r3-target"), canonicalRemoteIdentity: "https://example.com/r3", defaultBranch: "main", expectedRegistryRevision: 1, actorUserId: state.actorUserId })).rejects.toMatchObject({ code: "MEMBERSHIP_AUTHORITY_INVALID" });
      await expect(prisma!.workspace.findUnique({ where: { id: state.fixture.workspaceId } })).resolves.toMatchObject({ registryRevision: 1 });
      await expect(prisma!.deviceRepositoryLocation.count({ where: { organizationId: state.fixture.organizationId } })).resolves.toBe(0);
    } finally {
      await prisma!.membership.update({ where: { id_workspaceId: { id: state.fixture.membershipId, workspaceId: state.fixture.workspaceId } }, data: { status: "ACTIVE" } }).catch(() => undefined);
      await cleanup(state);
    }
  });

  it("rejects inactive workspace and organization before every R3 mutation", async () => {
    const state = await setup();
    try {
      await prisma!.workspace.update({ where: { id: state.fixture.workspaceId }, data: { active: false } });
      await expect(createGoalVersion(prisma!, { goalId: state.goalId, workspaceId: state.fixture.workspaceId, actorUserId: state.fixture.userId, version: 2, contractSchemaVersion: 1, contractPayload: payload })).rejects.toMatchObject({ code: "WORKSPACE_AUTHORITY_INVALID" });
      await expect(upsertRepositoryRegistry(prisma!, { organizationId: state.fixture.organizationId, workspaceId: state.fixture.workspaceId, membershipId: state.fixture.membershipId, deviceId: state.deviceId, repositoryId: state.repositoryId, canonicalAlias: "r3", synonyms: [], canonicalRepoPathHash: digest("/r3"), canonicalRemoteIdentity: "https://example.com/r3", defaultBranch: "main", expectedRegistryRevision: 1, actorUserId: state.fixture.userId })).rejects.toMatchObject({ code: "REGISTRY_AUTHORITY_INVALID" });
      await prisma!.workspace.update({ where: { id: state.fixture.workspaceId }, data: { active: true } });
      await prisma!.organization.update({ where: { id: state.fixture.organizationId }, data: { active: false } });
      await expect(transitionGoalVersion(prisma!, { goalVersionId: state.goalVersionId, workspaceId: state.fixture.workspaceId, actorUserId: state.fixture.userId, toStatus: "ARCHIVED", changeReason: "inactive", diffDigest: digest("inactive"), evidenceValidityImpact: "none", planInvalidationAssessment: "none" })).rejects.toMatchObject({ code: "WORKSPACE_AUTHORITY_INVALID" });
      await expect(upsertRepositoryRegistry(prisma!, { organizationId: state.fixture.organizationId, workspaceId: state.fixture.workspaceId, membershipId: state.fixture.membershipId, deviceId: state.deviceId, repositoryId: state.repositoryId, canonicalAlias: "r3", synonyms: [], canonicalRepoPathHash: digest("/r3"), canonicalRemoteIdentity: "https://example.com/r3", defaultBranch: "main", expectedRegistryRevision: 1, actorUserId: state.fixture.userId })).rejects.toMatchObject({ code: "REGISTRY_AUTHORITY_INVALID" });
      await expect(prisma!.goalVersion.count({ where: { goalId: state.goalId } })).resolves.toBe(1);
      await expect(prisma!.workspace.findUnique({ where: { id: state.fixture.workspaceId } })).resolves.toMatchObject({ registryRevision: 1 });
    } finally {
      await prisma!.organization.update({ where: { id: state.fixture.organizationId }, data: { active: true } }).catch(() => undefined);
      await prisma!.workspace.update({ where: { id: state.fixture.workspaceId }, data: { active: true } }).catch(() => undefined);
      await cleanup(state);
    }
  });
});
