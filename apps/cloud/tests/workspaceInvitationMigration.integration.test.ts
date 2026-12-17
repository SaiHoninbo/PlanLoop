import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";

const databaseUrl = process.env.TEST_DATABASE_URL;
let admin: PrismaClient | null = null;
let legacy: PrismaClient | null = null;
let legacyDatabaseName: string | null = null;
let legacyOrganizationId: string;
let legacyWorkspaceId: string;
let legacyInvitationIds: Record<string, string>;

async function executeStatements(client: PrismaClient, sql: string): Promise<void> {
  for (const statement of sql.split(";").map((part) => part.trim()).filter(Boolean)) {
    await client.$executeRawUnsafe(statement);
  }
}

describe.skipIf(!databaseUrl)("PostgreSQL workspace invitation 0041 upgrade", () => {
  beforeAll(async () => {
    admin = new PrismaClient({ datasources: { db: { url: databaseUrl! } } });
    legacyDatabaseName = `planloop_invitation_upgrade_${randomUUID().replaceAll("-", "")}`;
    await admin.$executeRawUnsafe(`CREATE DATABASE "${legacyDatabaseName}"`);
    const legacyUrl = new URL(databaseUrl!);
    legacyUrl.pathname = `/${legacyDatabaseName}`;
    legacy = new PrismaClient({ datasources: { db: { url: legacyUrl.toString() } } });
    await legacy.$connect();

    await executeStatements(legacy, `
      CREATE TYPE "MembershipStatus" AS ENUM ('ACTIVE', 'INVITED', 'SUSPENDED', 'REVOKED');
      CREATE TABLE "Organization" ("id" UUID NOT NULL PRIMARY KEY);
      CREATE TABLE "Workspace" (
        "id" UUID NOT NULL PRIMARY KEY,
        "organizationId" UUID NOT NULL REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE
      );
      CREATE TABLE "User" ("id" UUID NOT NULL PRIMARY KEY);
      CREATE TABLE "Invitation" (
        "id" UUID NOT NULL PRIMARY KEY,
        "organizationId" UUID NOT NULL REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
        "workspaceId" UUID NOT NULL REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
        "inviteeEmailHash" TEXT NOT NULL,
        "invitedUserId" UUID REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE,
        "status" "MembershipStatus" NOT NULL DEFAULT 'INVITED',
        "expiresAt" TIMESTAMP(3) NOT NULL,
        "acceptedAt" TIMESTAMP(3),
        "revokedAt" TIMESTAMP(3),
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX "Invitation_workspaceId_status_expiresAt_idx" ON "Invitation"("workspaceId", "status", "expiresAt");
    `);

    legacyOrganizationId = randomUUID();
    legacyWorkspaceId = randomUUID();
    const userId = randomUUID();
    await legacy.$executeRawUnsafe('INSERT INTO "Organization" ("id") VALUES ($1::uuid)', legacyOrganizationId);
    await legacy.$executeRawUnsafe('INSERT INTO "Workspace" ("id", "organizationId") VALUES ($1::uuid, $2::uuid)', legacyWorkspaceId, legacyOrganizationId);
    await legacy.$executeRawUnsafe('INSERT INTO "User" ("id") VALUES ($1::uuid)', userId);
    const createdAt = new Date("2026-12-01T00:00:00.000Z");
    const fixtures = [
      { id: randomUUID(), status: "INVITED", invitedUserId: null },
      { id: randomUUID(), status: "ACTIVE", invitedUserId: userId },
      { id: randomUUID(), status: "SUSPENDED", invitedUserId: null },
      { id: randomUUID(), status: "REVOKED", invitedUserId: null },
    ];
    legacyInvitationIds = Object.fromEntries(fixtures.map((fixture) => [fixture.status, fixture.id]));
    for (const fixture of fixtures) {
      await legacy.$executeRawUnsafe(
        'INSERT INTO "Invitation" ("id", "organizationId", "workspaceId", "inviteeEmailHash", "invitedUserId", "status", "expiresAt", "createdAt") VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5::uuid, $6::"MembershipStatus", $7, $8)',
        fixture.id, legacyOrganizationId, legacyWorkspaceId, `hash-${fixture.id}`, fixture.invitedUserId, fixture.status, new Date("2027-01-01T00:00:00.000Z"), createdAt,
      );
    }

    const migration = await readFile(new URL("../prisma/migrations/0041_workspace_invitation_lifecycle/migration.sql", import.meta.url), "utf8");
    await executeStatements(legacy, migration);
  }, 30_000);

  afterAll(async () => {
    await legacy?.$disconnect();
    if (admin && legacyDatabaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${legacyDatabaseName}"`);
    await admin?.$disconnect();
  });

  it("expires legacy unverified invitations and preserves accepted/revoked history", async () => {
    const rows = await legacy!.$queryRawUnsafe<Array<{
      id: string;
      status: string;
      createdAt: Date;
      acceptedAt: Date | null;
      revokedAt: Date | null;
      inviteeEmailHint: string;
      role: string;
      acceptanceTokenHash: string | null;
      invitedByUserId: string | null;
    }>>('SELECT "id"::TEXT AS "id", "status"::TEXT AS "status", "createdAt", "acceptedAt", "revokedAt", "inviteeEmailHint", "role", "acceptanceTokenHash", "invitedByUserId"::TEXT AS "invitedByUserId" FROM "Invitation" ORDER BY "createdAt", "id"');
    expect(rows).toHaveLength(4);
    const byId = new Map(rows.map((row) => [row.id, row]));
    const expired = byId.get(legacyInvitationIds.INVITED)!;
    const accepted = byId.get(legacyInvitationIds.ACTIVE)!;
    const suspended = byId.get(legacyInvitationIds.SUSPENDED)!;
    const revoked = byId.get(legacyInvitationIds.REVOKED)!;
    expect(expired).toMatchObject({ status: "EXPIRED", acceptedAt: null, revokedAt: null, inviteeEmailHint: "[redacted]", role: "workspace_member", acceptanceTokenHash: null, invitedByUserId: null });
    expect(accepted).toMatchObject({ status: "ACCEPTED", revokedAt: null, inviteeEmailHint: "[redacted]", role: "workspace_member", acceptanceTokenHash: null, invitedByUserId: null });
    expect(accepted.acceptedAt?.getTime()).toBe(accepted.createdAt.getTime());
    expect(suspended).toMatchObject({ status: "REVOKED", acceptedAt: null, inviteeEmailHint: "[redacted]", role: "workspace_member", acceptanceTokenHash: null, invitedByUserId: null });
    expect(suspended.revokedAt?.getTime()).toBe(suspended.createdAt.getTime());
    expect(revoked).toMatchObject({ status: "REVOKED", acceptedAt: null, inviteeEmailHint: "[redacted]", role: "workspace_member", acceptanceTokenHash: null, invitedByUserId: null });
    expect(revoked.revokedAt?.getTime()).toBe(revoked.createdAt.getTime());

    await expect(legacy!.$executeRawUnsafe(
      'INSERT INTO "Invitation" ("id", "organizationId", "workspaceId", "inviteeEmailHash", "status", "expiresAt", "role") VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5::"InvitationStatus", $6, $7)',
      randomUUID(), legacyOrganizationId, legacyWorkspaceId, "bad-role-test", "PENDING", new Date(Date.now() + 60_000), "platform_admin",
    )).rejects.toThrow();
  }, 20_000);
});
