import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  batchDeleteProjectCards,
  createProject,
  createProjectCard,
  listProjectCards,
  listProjects,
} from "../src/projectsService.js";

const organizationId = "00000000-0000-4000-8000-000000000001";
const workspaceId = "00000000-0000-4000-8000-000000000002";
const ownerUserId = "00000000-0000-4000-8000-000000000003";
const memberUserId = "00000000-0000-4000-8000-000000000004";
const otherWorkspaceId = "00000000-0000-4000-8000-000000000005";

function makeDb() {
  const state: any = {
    organizations: [{ id: organizationId, active: true }],
    workspaces: [
      { id: workspaceId, organizationId, active: true },
      { id: otherWorkspaceId, organizationId, active: true },
    ],
    memberships: [
      { id: randomUUID(), userId: ownerUserId, workspaceId, role: "workspace_owner", status: "ACTIVE" },
      { id: randomUUID(), userId: memberUserId, workspaceId, role: "workspace_member", status: "ACTIVE" },
    ],
    projects: [],
    cards: [],
    audits: [],
  };
  const db: any = {
    organization: {
      findUnique: async ({ where }: any) => state.organizations.find((row: any) => row.id === where.id) ?? null,
    },
    workspace: {
      findUnique: async ({ where }: any) => state.workspaces.find((row: any) => row.id === where.id) ?? null,
    },
    membership: {
      findFirst: async ({ where }: any) => state.memberships.find((row: any) => row.userId === where.userId && row.workspaceId === where.workspaceId && row.status === where.status) ?? null,
    },
    project: {
      create: async ({ data }: any) => {
        const now = new Date();
        const row = { ...data, createdAt: now, updatedAt: now };
        state.projects.push(row);
        return row;
      },
      findFirst: async ({ where }: any) => state.projects.find((row: any) => Object.entries(where).every(([key, value]) => row[key] === value)) ?? null,
      findMany: async ({ where, take }: any) => state.projects.filter((row: any) => Object.entries(where).every(([key, value]) => row[key] === value)).slice(0, take),
    },
    projectCard: {
      create: async ({ data }: any) => {
        const now = new Date();
        const row = { ...data, createdAt: now, updatedAt: now, deletedAt: null };
        state.cards.push(row);
        return row;
      },
      findMany: async ({ where, take }: any) => state.cards.filter((row: any) => {
        if (where.id?.in && !where.id.in.includes(row.id)) return false;
        return Object.entries(where).every(([key, value]) => {
          if (key === "id" || key === "createdByUserId") return true;
          if (value === null) return row[key] === null;
          return row[key] === value;
        });
      }).slice(0, take),
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const row of state.cards) {
          if (where.id?.in && !where.id.in.includes(row.id)) continue;
          if (row.organizationId !== where.organizationId || row.workspaceId !== where.workspaceId || row.projectId !== where.projectId || row.deletedAt !== null) continue;
          Object.assign(row, data);
          count += 1;
        }
        return { count };
      },
    },
    auditEvent: {
      create: async ({ data }: any) => { state.audits.push(data); return data; },
    },
    $transaction: async (callback: (tx: any) => unknown) => callback(db),
    $queryRaw: async () => [],
  };
  return { db, state };
}

describe("Projects Cloud service", () => {
  it("creates and lists a workspace Project with creator attribution and audit", async () => {
    const { db, state } = makeDb();
    const project = await createProject(db, { organizationId, workspaceId, actorUserId: ownerUserId, name: "  Shared Projects  " });
    expect(project.name).toBe("Shared Projects");
    expect(project.createdByUserId).toBe(ownerUserId);
    expect(await listProjects(db, { organizationId, workspaceId, actorUserId: memberUserId })).toHaveLength(1);
    expect(state.audits).toMatchObject([{ action: "PROJECT_CREATED", actorUserId: ownerUserId, resourceType: "PROJECT" }]);
  });

  it("allows an active member to create a Card and persists attribution", async () => {
    const { db, state } = makeDb();
    const project = await createProject(db, { organizationId, workspaceId, actorUserId: ownerUserId, name: "Cards" });
    const card = await createProjectCard(db, { organizationId, workspaceId, actorUserId: memberUserId, projectId: project.id, title: "  Plain user text  " });
    expect(card.title).toBe("Plain user text");
    expect(card.createdByUserId).toBe(memberUserId);
    expect(state.audits.some((audit: any) => audit.action === "PROJECT_CARD_CREATED" && audit.actorUserId === memberUserId && audit.resourceType === "PROJECT_CARD")).toBe(true);
    expect((await listProjectCards(db, { organizationId, workspaceId, actorUserId: ownerUserId, projectId: project.id })).map((item) => item.id)).toEqual([card.id]);
  });

  it("rejects blank and overlength names/titles before persistence", async () => {
    const { db, state } = makeDb();
    await expect(createProject(db, { organizationId, workspaceId, actorUserId: ownerUserId, name: "   " })).rejects.toMatchObject({ code: "INVALID_PROJECT_NAME" });
    const project = await createProject(db, { organizationId, workspaceId, actorUserId: ownerUserId, name: "Bounded" });
    await expect(createProjectCard(db, { organizationId, workspaceId, actorUserId: memberUserId, projectId: project.id, title: "x".repeat(121) })).rejects.toMatchObject({ code: "INVALID_PROJECT_CARD_TITLE" });
    expect(state.cards).toHaveLength(0);
  });

  it("soft-deletes own Cards, excludes them from list, and audits the batch", async () => {
    const { db, state } = makeDb();
    const project = await createProject(db, { organizationId, workspaceId, actorUserId: ownerUserId, name: "Delete" });
    const first = await createProjectCard(db, { organizationId, workspaceId, actorUserId: memberUserId, projectId: project.id, title: "First" });
    const second = await createProjectCard(db, { organizationId, workspaceId, actorUserId: memberUserId, projectId: project.id, title: "Second" });
    const result = await batchDeleteProjectCards(db, { organizationId, workspaceId, actorUserId: memberUserId, projectId: project.id, cardIds: [first.id, second.id] });
    expect(result.deletedCount).toBe(2);
    expect(state.cards.every((card: any) => card.deletedAt instanceof Date)).toBe(true);
    expect(await listProjectCards(db, { organizationId, workspaceId, actorUserId: memberUserId, projectId: project.id })).toEqual([]);
    expect(state.audits.some((audit: any) => audit.action === "PROJECT_CARD_BATCH_DELETED" && audit.actorUserId === memberUserId && audit.metadata?.projectId === project.id && audit.metadata?.workspaceId === workspaceId && audit.metadata?.deletedCount === 2)).toBe(true);
  });

  it("fails a mixed unauthorized batch atomically and denies cross-workspace access", async () => {
    const { db, state } = makeDb();
    const project = await createProject(db, { organizationId, workspaceId, actorUserId: ownerUserId, name: "Atomic" });
    const own = await createProjectCard(db, { organizationId, workspaceId, actorUserId: memberUserId, projectId: project.id, title: "Own" });
    const other = await createProjectCard(db, { organizationId, workspaceId, actorUserId: ownerUserId, projectId: project.id, title: "Other" });
    await expect(batchDeleteProjectCards(db, { organizationId, workspaceId, actorUserId: memberUserId, projectId: project.id, cardIds: [own.id, other.id] })).rejects.toMatchObject({ code: "PROJECT_CARD_DELETE_FORBIDDEN" });
    expect(state.cards.every((card: any) => card.deletedAt === null)).toBe(true);
    await expect(listProjectCards(db, { organizationId, workspaceId: otherWorkspaceId, actorUserId: memberUserId, projectId: project.id })).rejects.toMatchObject({ code: "MEMBERSHIP_NOT_AUTHORIZED" });
  });

  it("rejects duplicate and oversized batches", async () => {
    const { db, state } = makeDb();
    const project = await createProject(db, { organizationId, workspaceId, actorUserId: ownerUserId, name: "Batch" });
    const card = await createProjectCard(db, { organizationId, workspaceId, actorUserId: ownerUserId, projectId: project.id, title: "Card" });
    await expect(batchDeleteProjectCards(db, { organizationId, workspaceId, actorUserId: ownerUserId, projectId: project.id, cardIds: [card.id, card.id] })).rejects.toMatchObject({ code: "INVALID_PROJECT_CARD_BATCH" });
    await expect(batchDeleteProjectCards(db, { organizationId, workspaceId, actorUserId: ownerUserId, projectId: project.id, cardIds: Array.from({ length: 101 }, () => randomUUID()) })).rejects.toMatchObject({ code: "INVALID_PROJECT_CARD_BATCH" });
    expect(state.cards[0].deletedAt).toBeNull();
  });

  it("keeps project and card reads bounded", async () => {
    const { db } = makeDb();
    const first = await createProject(db, { organizationId, workspaceId, actorUserId: ownerUserId, name: "First" });
    await createProject(db, { organizationId, workspaceId, actorUserId: ownerUserId, name: "Second" });
    expect(await listProjects(db, { organizationId, workspaceId, actorUserId: ownerUserId, limit: 1 })).toHaveLength(1);
    await createProjectCard(db, { organizationId, workspaceId, actorUserId: ownerUserId, projectId: first.id, title: "One" });
    await createProjectCard(db, { organizationId, workspaceId, actorUserId: ownerUserId, projectId: first.id, title: "Two" });
    expect(await listProjectCards(db, { organizationId, workspaceId, actorUserId: ownerUserId, projectId: first.id, limit: 1 })).toHaveLength(1);
    await expect(listProjects(db, { organizationId, workspaceId, actorUserId: ownerUserId, limit: 101 })).rejects.toMatchObject({ code: "INVALID_PROJECT_LIST_LIMIT" });
  });
});
