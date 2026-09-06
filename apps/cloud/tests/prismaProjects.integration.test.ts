import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import {
  batchDeleteProjectCards,
  createProject,
  createProjectCard,
  listProjectCards,
  listProjects,
} from "../src/projectsService.js";
import { cleanupPrismaFixture, createPrismaFixture, type PrismaFixture } from "./helpers/prismaFixtures.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
let prisma: PrismaClient | null = null;

function db(): PrismaClient {
  if (!prisma) throw new Error("TEST_DATABASE_URL is required for Prisma integration tests");
  return prisma;
}

async function withFixture<T>(callback: (fixture: PrismaFixture) => Promise<T>): Promise<T> {
  const fixture = await createPrismaFixture(db());
  try {
    return await callback(fixture);
  } finally {
    await cleanupPrismaFixture(db(), fixture);
  }
}

describe.skipIf(!databaseUrl)("Projects Prisma persistence integration", () => {
  beforeAll(() => {
    prisma = new PrismaClient({ datasources: { db: { url: databaseUrl! } } });
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    prisma = null;
  });

  it("persists attribution and soft-delete state across a fresh Prisma client", async () => {
    let memberUserId: string | null = null;
    try {
      await withFixture(async (fixture) => {
        memberUserId = randomUUID();
        await db().user.create({ data: { id: memberUserId, subjectHash: `projects-member-${memberUserId}` } });
        await db().membership.create({ data: { id: randomUUID(), userId: memberUserId, workspaceId: fixture.workspaceId, role: "workspace_member", status: "ACTIVE" } });

        const project = await createProject(db(), { organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, actorUserId: fixture.userId, name: "Durable Projects" });
        const memberCard = await createProjectCard(db(), { organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, actorUserId: memberUserId, projectId: project.id, title: "Member-owned card" });
        const ownerCard = await createProjectCard(db(), { organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, actorUserId: fixture.userId, projectId: project.id, title: "Owner-owned card" });
        const secondOwnerCard = await createProjectCard(db(), { organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, actorUserId: fixture.userId, projectId: project.id, title: "Second owner-owned card" });
        const secondMemberCard = await createProjectCard(db(), { organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, actorUserId: memberUserId, projectId: project.id, title: "Second member-owned card" });

        await expect(listProjects(db(), { organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, actorUserId: memberUserId })).resolves.toEqual([expect.objectContaining({ id: project.id, createdByUserId: fixture.userId, name: "Durable Projects" })]);

        const fresh = new PrismaClient({ datasources: { db: { url: databaseUrl! } } });
        try {
          await expect(fresh.project.findUnique({ where: { id: project.id } })).resolves.toMatchObject({ id: project.id, organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, createdByUserId: fixture.userId, name: "Durable Projects" });
          await expect(fresh.projectCard.findMany({ where: { projectId: project.id, deletedAt: null }, orderBy: { createdAt: "asc" } })).resolves.toEqual([
            expect.objectContaining({ id: memberCard.id, createdByUserId: memberUserId, title: "Member-owned card" }),
            expect.objectContaining({ id: ownerCard.id, createdByUserId: fixture.userId, title: "Owner-owned card" }),
            expect.objectContaining({ id: secondOwnerCard.id, createdByUserId: fixture.userId, title: "Second owner-owned card" }),
            expect.objectContaining({ id: secondMemberCard.id, createdByUserId: memberUserId, title: "Second member-owned card" }),
          ]);
        } finally {
          await fresh.$disconnect();
        }

        await expect(batchDeleteProjectCards(db(), { organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, actorUserId: memberUserId, projectId: project.id, cardIds: [memberCard.id, ownerCard.id] })).rejects.toMatchObject({ code: "PROJECT_CARD_DELETE_FORBIDDEN", httpStatus: 403 });
        await expect(db().auditEvent.count({ where: { organizationId: fixture.organizationId, action: "PROJECT_CARD_BATCH_DELETED", resourceId: project.id } })).resolves.toBe(0);
        const cardsAfterFailedMixedBatch = await db().projectCard.findMany({ where: { organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, projectId: project.id, deletedAt: null }, select: { id: true, deletedAt: true } });
        expect(cardsAfterFailedMixedBatch.map((card) => card.id).sort()).toEqual([memberCard.id, ownerCard.id, secondOwnerCard.id, secondMemberCard.id].sort());
        expect(cardsAfterFailedMixedBatch.every((card) => card.deletedAt === null)).toBe(true);
        await expect(listProjectCards(db(), { organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, actorUserId: memberUserId, projectId: project.id })).resolves.toHaveLength(4);

        const ownDeleted = await batchDeleteProjectCards(db(), { organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, actorUserId: memberUserId, projectId: project.id, cardIds: [memberCard.id] });
        expect(ownDeleted).toMatchObject({ deletedCount: 1, cardIds: [memberCard.id] });
        await expect(listProjectCards(db(), { organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, actorUserId: memberUserId, projectId: project.id })).resolves.toHaveLength(3);
        await expect(batchDeleteProjectCards(db(), { organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, actorUserId: memberUserId, projectId: project.id, cardIds: [ownerCard.id] })).rejects.toMatchObject({ code: "PROJECT_CARD_DELETE_FORBIDDEN", httpStatus: 403 });
        await expect(db().auditEvent.count({ where: { organizationId: fixture.organizationId, action: "PROJECT_CARD_BATCH_DELETED", resourceId: project.id } })).resolves.toBe(1);

        const deleted = await batchDeleteProjectCards(db(), { organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, actorUserId: fixture.userId, projectId: project.id, cardIds: [ownerCard.id, secondOwnerCard.id, secondMemberCard.id] });
        expect(deleted).toMatchObject({ projectId: project.id, workspaceId: fixture.workspaceId, deletedCount: 3, cardIds: [ownerCard.id, secondOwnerCard.id, secondMemberCard.id] });
        await expect(listProjectCards(db(), { organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, actorUserId: fixture.userId, projectId: project.id })).resolves.toEqual([]);
        const batchAudits = await db().auditEvent.findMany({
          where: { organizationId: fixture.organizationId, action: "PROJECT_CARD_BATCH_DELETED", resourceId: project.id },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: { actorUserId: true, resourceType: true, resourceId: true, metadata: true },
        });
        const normalizedBatchAudits = batchAudits.map((audit) => ({
          actorUserId: audit.actorUserId,
          resourceType: audit.resourceType,
          resourceId: audit.resourceId,
          metadata: audit.metadata as Record<string, unknown>,
        })).sort((left, right) => Number(left.metadata.deletedCount) - Number(right.metadata.deletedCount));
        expect(normalizedBatchAudits).toEqual([
          { actorUserId: memberUserId, resourceType: "PROJECT_CARD_BATCH", resourceId: project.id, metadata: { workspaceId: fixture.workspaceId, projectId: project.id, deletedCount: 1 } },
          { actorUserId: fixture.userId, resourceType: "PROJECT_CARD_BATCH", resourceId: project.id, metadata: { workspaceId: fixture.workspaceId, projectId: project.id, deletedCount: 3 } },
        ]);
      });
    } finally {
      if (memberUserId) await db().user.delete({ where: { id: memberUserId } }).catch(() => undefined);
    }
  });

  it("fails closed across workspace scope and leaves no partial delete", async () => {
    await withFixture(async (fixture) => {
      const project = await createProject(db(), { organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, actorUserId: fixture.userId, name: "Isolation" });
      const card = await createProjectCard(db(), { organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, actorUserId: fixture.userId, projectId: project.id, title: "Scoped" });
      const wrongWorkspaceId = randomUUID();
      await expect(listProjectCards(db(), { organizationId: fixture.organizationId, workspaceId: wrongWorkspaceId, actorUserId: fixture.userId, projectId: project.id })).rejects.toMatchObject({ code: "WORKSPACE_AUTHORITY_INVALID", httpStatus: 403 });
      await expect(batchDeleteProjectCards(db(), { organizationId: fixture.organizationId, workspaceId: fixture.workspaceId, actorUserId: fixture.userId, projectId: project.id, cardIds: [randomUUID(), card.id] })).rejects.toMatchObject({ code: "PROJECT_CARD_NOT_FOUND", httpStatus: 404 });
      await expect(db().projectCard.findUnique({ where: { id: card.id } })).resolves.toMatchObject({ id: card.id, deletedAt: null });
    });
  });
});
