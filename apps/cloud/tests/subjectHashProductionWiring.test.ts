import { describe, expect, it } from "vitest";
import { PrismaSubjectHashRehashDurableStore } from "../src/subjectHashProductionWiring.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const operationId = "33333333-3333-4333-8333-333333333333";
const planDigest = "a".repeat(64);
const scopeDigest = "b".repeat(64);
const targetDigest = "c".repeat(64);
const bindingDigest = "d".repeat(64);

function prismaFixture() {
  const rows: any[] = [];
  const auditEvent = {
    findFirst: async ({ where }: any) => rows.find((row) => Object.entries(where).every(([key, value]) => row[key] === value)) ?? null,
    create: async ({ data }: any) => {
      const row = { id: `audit-${rows.length + 1}`, createdAt: new Date(), ...data };
      rows.push(row);
      return row;
    },
    update: async ({ where, data }: any) => {
      const row = rows.find((candidate) => candidate.id === where.id);
      if (!row) throw new Error("missing audit row");
      Object.assign(row, data);
      return row;
    },
  };
  const prisma: any = { auditEvent, $transaction: async (callback: any) => callback(prisma) };
  return { prisma, rows };
}

describe("Prisma Subject Hash durable execution sinks", () => {
  it("claims once and rejects a conflicting replay", async () => {
    const { prisma } = prismaFixture();
    const store = new PrismaSubjectHashRehashDurableStore(prisma, () => "2026-08-22T00:00:00.000Z");
    const input = { operationId, planDigest, actorRef: "actor-1", organizationId, workspaceId };
    await expect(store.claim(input)).resolves.toBe("CLAIMED");
    await expect(store.claim(input)).resolves.toBe("REPLAY");
    await expect(store.claim({ ...input, planDigest: "e".repeat(64) })).resolves.toBe("CONFLICT");
  });

  it("persists only opaque snapshot metadata and returns deterministic recovery refs", async () => {
    const { prisma, rows } = prismaFixture();
    const store = new PrismaSubjectHashRehashDurableStore(prisma, () => "2026-08-22T00:00:00.000Z");
    const result = await store.create({
      operationId,
      planDigest,
      scopeDigest,
      organizationId,
      workspaceId,
      targetCount: 1,
      targetDigests: [targetDigest],
      targetRequests: [{ operationId, workspaceId, identity: { normalizedIssuer: "secret-issuer", subject: "secret-subject", organizationId, providerBindingId: "provider", tenantClaimValue: null, claims: { raw: "secret" } } } as any],
      targetBindings: [{ targetRef: "target-ref", bindingDigest, targetFingerprint: targetDigest, targetUserId: "opaque-user", expectedOldHashFingerprint: "e".repeat(64) }],
      recoverableMappingRequired: true,
    });
    expect(result.recoverable).toBe(true);
    expect(result.preparedTargetDigests).toEqual([targetDigest]);
    expect(result.preparedTargetBindingDigests).toEqual([bindingDigest]);
    const snapshot = rows.find((row) => row.action === "SUBJECT_HASH_REHASH_SNAPSHOT_CREATED");
    expect(snapshot.metadata.targetBindings).toEqual([{ targetRef: "target-ref", bindingDigest, targetFingerprint: targetDigest, targetUserId: "opaque-user", expectedOldHashFingerprint: "e".repeat(64) }]);
    expect(JSON.stringify(rows)).not.toContain("secret-subject");
    expect(JSON.stringify(rows)).not.toContain("secret-issuer");
    const replay = await store.create({
      operationId,
      planDigest,
      scopeDigest,
      organizationId,
      workspaceId,
      targetCount: 1,
      targetDigests: [targetDigest],
      targetRequests: [],
      targetBindings: [{ targetRef: "target-ref", bindingDigest, targetFingerprint: targetDigest, targetUserId: "opaque-user", expectedOldHashFingerprint: "e".repeat(64) }],
      recoverableMappingRequired: true,
    });
    expect(replay).toEqual(result);
    await expect(store.create({
      operationId,
      planDigest,
      scopeDigest,
      organizationId,
      workspaceId: "99999999-9999-4999-8999-999999999999",
      targetCount: 1,
      targetDigests: [targetDigest],
      targetRequests: [],
      targetBindings: [{ targetRef: "target-ref", bindingDigest, targetFingerprint: targetDigest, targetUserId: "opaque-user", expectedOldHashFingerprint: "e".repeat(64) }],
      recoverableMappingRequired: true,
    })).rejects.toThrow("snapshot conflicts");
  });

  it("binds completion audit to the organization from the durable claim", async () => {
    const { prisma, rows } = prismaFixture();
    const store = new PrismaSubjectHashRehashDurableStore(prisma, () => "2026-08-22T00:00:00.000Z");
    await store.claim({ operationId, planDigest, actorRef: "actor-1", organizationId, workspaceId });
    await store.record({ operationId, organizationId, workspaceId, mode: "EXECUTE", outcome: "COMPLETED", scopeDigest, planDigest, eligibleCount: 1, updatedCount: 1, skippedCount: 0, collisionCount: 0, casFailureCount: 0, authorityFailureCount: 0, snapshotRef: "snapshot-ref", rollbackProcedureRef: "rollback-ref" });
    const audit = rows.find((row) => row.action === "SUBJECT_HASH_REHASH_EXECUTION_COMPLETED");
    expect(audit.organizationId).toBe(organizationId);
    expect(audit.metadata.updatedCount).toBe(1);
  });

  it("fails closed when a duplicate operation id is presented from another tenant", async () => {
    const { prisma, rows } = prismaFixture();
    const store = new PrismaSubjectHashRehashDurableStore(prisma, () => "2026-08-22T00:00:00.000Z");
    await store.claim({ operationId, planDigest, actorRef: "actor-1", organizationId, workspaceId });
    const otherOrganizationId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const otherWorkspaceId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    await expect(store.markCompleted({ operationId, planDigest, organizationId: otherOrganizationId, workspaceId: otherWorkspaceId, updatedCount: 1 })).rejects.toThrow("claim is unresolved");
    await expect(store.record({ operationId, organizationId: otherOrganizationId, workspaceId: otherWorkspaceId, mode: "EXECUTE", outcome: "COMPLETED", scopeDigest, planDigest, eligibleCount: 1, updatedCount: 1, skippedCount: 0, collisionCount: 0, casFailureCount: 0, authorityFailureCount: 0 })).rejects.toThrow("claim is unresolved");
    expect(rows.filter((row) => row.organizationId === otherOrganizationId)).toHaveLength(0);
  });
});
