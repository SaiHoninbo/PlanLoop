import { createSecretKey } from "node:crypto";
import { SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore, type ProviderCandidate } from "../src/providerBinding.js";

const organizationId = "00000000-0000-4000-8000-000000000001";
const workspaceId = "00000000-0000-4000-8000-000000000002";
const ownerUserId = "00000000-0000-4000-8000-000000000003";
const enrollmentSecret = createSecretKey(Buffer.from("planloop-projects-api-test-secret-32"));
const provider: ProviderCandidate = {
  id: "00000000-0000-4000-8000-000000000010",
  organizationId,
  normalizedIssuer: "https://idp.example",
  canonicalAudience: "planloop-cloud",
  resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
  tenantClaimName: null,
  canonicalTenantClaimValue: null,
  jwksUri: "https://idp.example/.well-known/jwks.json",
  allowedAlgorithms: ["HS256"],
  enabled: true,
  verificationKey: enrollmentSecret,
};

async function token(): Promise<string> {
  return new SignJWT({ sub: "human-subject" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(provider.normalizedIssuer)
    .setAudience(provider.canonicalAudience)
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(enrollmentSecret);
}

function makeDb() {
  const state: any = {
    organizations: [{ id: organizationId, active: true }],
    workspaces: [{ id: workspaceId, organizationId, active: true }],
    memberships: [{ id: "00000000-0000-4000-8000-000000000011", userId: ownerUserId, workspaceId, role: "workspace_owner", status: "ACTIVE" }],
    projects: [],
    cards: [],
    audits: [],
  };
  const db: any = {
    organization: { findUnique: async ({ where }: any) => state.organizations.find((row: any) => row.id === where.id) ?? null },
    workspace: { findUnique: async ({ where }: any) => state.workspaces.find((row: any) => row.id === where.id) ?? null },
    membership: { findFirst: async ({ where }: any) => state.memberships.find((row: any) => row.userId === where.userId && row.workspaceId === where.workspaceId && row.status === where.status) ?? null },
    project: {
      create: async ({ data }: any) => { const now = new Date(); const row = { ...data, createdAt: now, updatedAt: now }; state.projects.push(row); return row; },
      findFirst: async ({ where }: any) => state.projects.find((row: any) => Object.entries(where).every(([key, value]) => row[key] === value)) ?? null,
      findMany: async ({ where }: any) => state.projects.filter((row: any) => Object.entries(where).every(([key, value]) => row[key] === value)),
    },
    projectCard: {
      create: async ({ data }: any) => { const now = new Date(); const row = { ...data, createdAt: now, updatedAt: now, deletedAt: null }; state.cards.push(row); return row; },
      findMany: async ({ where }: any) => state.cards.filter((row: any) => {
        if (where.id?.in && !where.id.in.includes(row.id)) return false;
        return Object.entries(where).every(([key, value]) => {
          if (key === "id") return true;
          if (value === null) return row[key] === null;
          return row[key] === value;
        });
      }),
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
    auditEvent: { create: async ({ data }: any) => { state.audits.push(data); return data; } },
    $transaction: async (callback: (tx: any) => unknown) => callback(db),
  };
  return { db, state };
}

function makeApp(db: any) {
  return buildCloudApp({
    providerStore: new InMemoryProviderCandidateStore([provider]),
    deviceStore: new InMemoryDeviceStore(),
    projectsPrisma: db,
    resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", userId: ownerUserId }),
  });
}

describe("Projects Cloud HTTP API", () => {
  it("creates, reads, cards, and batch-deletes through the authenticated routes", async () => {
    const { db } = makeDb();
    const app = makeApp(db);
    const authorization = `Bearer ${await token()}`;

    const created = await app.inject({ method: "POST", url: "/v1/projects", headers: { authorization }, payload: { workspaceId, name: "Projects API" } });
    expect(created.statusCode).toBe(201);
    const project = created.json();
    expect(project).toMatchObject({ organizationId, workspaceId, name: "Projects API", createdByUserId: ownerUserId });

    const listed = await app.inject({ method: "GET", url: `/v1/projects?workspaceId=${workspaceId}`, headers: { authorization } });
    expect(listed.statusCode).toBe(200);
    expect(listed.json().projects).toHaveLength(1);
    const bounded = await app.inject({ method: "GET", url: `/v1/projects?workspaceId=${workspaceId}&limit=1`, headers: { authorization } });
    expect(bounded.statusCode).toBe(200);
    expect(bounded.json().projects).toHaveLength(1);
    const invalidLimit = await app.inject({ method: "GET", url: `/v1/projects?workspaceId=${workspaceId}&limit=0`, headers: { authorization } });
    expect(invalidLimit.statusCode).toBe(400);

    const cardResponse = await app.inject({ method: "POST", url: `/v1/projects/${project.id}/cards`, headers: { authorization }, payload: { workspaceId, title: "First card" } });
    expect(cardResponse.statusCode).toBe(201);
    const card = cardResponse.json();
    expect(card).toMatchObject({ projectId: project.id, title: "First card", createdByUserId: ownerUserId });

    const cards = await app.inject({ method: "GET", url: `/v1/projects/${project.id}/cards?workspaceId=${workspaceId}`, headers: { authorization } });
    expect(cards.statusCode).toBe(200);
    expect(cards.json().cards).toHaveLength(1);

    const deleted = await app.inject({ method: "POST", url: `/v1/projects/${project.id}/cards/batch-delete`, headers: { authorization }, payload: { workspaceId, cardIds: [card.id] } });
    expect(deleted.statusCode).toBe(200);
    expect(deleted.json()).toMatchObject({ projectId: project.id, workspaceId, deletedCount: 1, cardIds: [card.id] });

    const empty = await app.inject({ method: "GET", url: `/v1/projects/${project.id}/cards?workspaceId=${workspaceId}`, headers: { authorization } });
    expect(empty.statusCode).toBe(200);
    expect(empty.json().cards).toEqual([]);
    await app.close();
  });

  it("rejects blank and overlength card input at the HTTP boundary", async () => {
    const { db } = makeDb();
    const app = makeApp(db);
    const authorization = `Bearer ${await token()}`;
    const blank = await app.inject({ method: "POST", url: "/v1/projects", headers: { authorization }, payload: { workspaceId, name: "   " } });
    expect(blank.statusCode).toBe(400);
    expect(blank.json()).toEqual({ error: "INVALID_REQUEST" });

    const created = await app.inject({ method: "POST", url: "/v1/projects", headers: { authorization }, payload: { workspaceId, name: "Bounded" } });
    const project = created.json();
    const tooLong = await app.inject({ method: "POST", url: `/v1/projects/${project.id}/cards`, headers: { authorization }, payload: { workspaceId, title: "x".repeat(121) } });
    expect(tooLong.statusCode).toBe(400);
    expect(tooLong.json()).toEqual({ error: "INVALID_REQUEST" });
    const duplicate = await app.inject({ method: "POST", url: `/v1/projects/${project.id}/cards/batch-delete`, headers: { authorization }, payload: { workspaceId, cardIds: ["00000000-0000-4000-8000-000000000099", "00000000-0000-4000-8000-000000000099"] } });
    expect(duplicate.statusCode).toBe(400);
    expect(duplicate.json()).toEqual({ error: "INVALID_REQUEST" });
    await app.close();
  });
});
