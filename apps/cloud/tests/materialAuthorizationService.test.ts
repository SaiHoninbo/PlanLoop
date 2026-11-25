import { describe, expect, it } from "vitest";
import {
  consumeMaterialAuthorization,
  issueMaterialAuthorization,
  readMaterialAuthorization,
  revokeMaterialAuthorization,
  type MaterialAuthorizationGrant,
} from "../src/materialAuthorizationService.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const goalId = "22222222-2222-4222-8222-222222222222";
const actorUserId = "33333333-3333-4333-8333-333333333333";
const operation = "TRUSTED_OPERATOR_RUNTIME_PROVISIONING";
const digests = { scopeDigest: "a".repeat(64), targetDigest: "b".repeat(64), planDigest: "c".repeat(64) };

function ledger() {
  const rows: any[] = [];
  const auditEvent = {
    findMany: async ({ where }: any = {}) => rows.filter(row => (!where.organizationId || row.organizationId === where.organizationId) && (!where.resourceId || row.resourceId === where.resourceId)).slice().sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()),
    create: async ({ data }: any) => { const row = { id: `${rows.length + 1}`, ...data, resourceId: data.resourceId ?? null, createdAt: new Date(`2026-09-20T00:0${rows.length}:00.000Z`) }; rows.push(row); return row; },
  };
  const prisma: any = { auditEvent, $transaction: async (callback: (tx: any) => unknown) => callback(prisma) };
  return { prisma, rows };
}

async function issue(prisma: any, approvalRef = "approval-1234", expiresAt = new Date("2026-09-20T01:00:00.000Z")): Promise<MaterialAuthorizationGrant> {
  return issueMaterialAuthorization(prisma, { organizationId, approvalRef, goalId, operation, ...digests, authorityRevision: 7, approvedAt: new Date("2026-09-20T00:00:00.000Z"), expiresAt, actorUserId });
}

describe("Cloud material authorization ledger", () => {
  it("persists and reads an exact active grant without a second store", async () => {
    const { prisma } = ledger();
    const grant = await issue(prisma);
    expect(grant.status).toBe("ACTIVE");
    const readback = await readMaterialAuthorization(prisma, organizationId, grant.approvalRef, new Date("2026-09-20T00:30:00.000Z"));
    expect(readback).toEqual(grant);
  });

  it("retries a serializable conflict and keeps an idempotent issue append single", async () => {
    const { prisma, rows } = ledger();
    const transaction = prisma.$transaction;
    let attempts = 0;
    prisma.$transaction = async (callback: (tx: any) => unknown, options: unknown) => {
      attempts += 1;
      if (attempts === 1) {
        throw Object.assign(new Error("synthetic PostgreSQL serialization conflict"), { code: "P2034" });
      }
      return transaction(callback, options);
    };

    const grant = await issue(prisma);

    expect(grant.status).toBe("ACTIVE");
    expect(attempts).toBe(2);
    expect(rows.filter(row => row.action === "MATERIAL_AUTHORIZATION_ISSUED")).toHaveLength(1);
  });

  it("derives EXPIRED without mutating the ledger and rejects stale consumption", async () => {
    const { prisma, rows } = ledger();
    await issue(prisma, "approval-expired", new Date("2026-09-20T00:10:00.000Z"));
    const expired = await readMaterialAuthorization(prisma, organizationId, "approval-expired", new Date("2026-09-20T00:11:00.000Z"));
    expect(expired.status).toBe("EXPIRED");
    expect(rows).toHaveLength(1);
    await expect(consumeMaterialAuthorization(prisma, { organizationId, approvalRef: "approval-expired", goalId, operation, ...digests, authorityRevision: 7, consumedBy: actorUserId, consumptionRef: "run-expired", consumedAt: new Date("2026-09-20T00:11:00.000Z") })).rejects.toMatchObject({ code: "MATERIAL_AUTHORIZATION_NOT_ACTIVE" });
  });

  it("consumes exactly once and permits only an idempotent same-identity replay", async () => {
    const { prisma } = ledger();
    await issue(prisma, "approval-consume");
    const consumed = await consumeMaterialAuthorization(prisma, { organizationId, approvalRef: "approval-consume", goalId, operation, ...digests, authorityRevision: 7, consumedBy: actorUserId, consumptionRef: "run-1", consumedAt: new Date("2026-09-20T00:05:00.000Z") });
    expect(consumed.status).toBe("CONSUMED");
    const replay = await consumeMaterialAuthorization(prisma, { organizationId, approvalRef: "approval-consume", goalId, operation, ...digests, authorityRevision: 7, consumedBy: actorUserId, consumptionRef: "run-1", consumedAt: new Date("2026-09-20T00:06:00.000Z") });
    expect(replay.consumptionRef).toBe("run-1");
    await expect(consumeMaterialAuthorization(prisma, { organizationId, approvalRef: "approval-consume", goalId, operation, ...digests, authorityRevision: 7, consumedBy: "44444444-4444-4444-8444-444444444444", consumptionRef: "run-2" })).rejects.toMatchObject({ code: "MATERIAL_AUTHORIZATION_REPLAY" });
  });

  it("rejects exact-scope drift and supports terminal revocation", async () => {
    const { prisma } = ledger();
    await issue(prisma, "approval-revoke");
    await expect(consumeMaterialAuthorization(prisma, { organizationId, approvalRef: "approval-revoke", goalId, operation, scopeDigest: "d".repeat(64), targetDigest: digests.targetDigest, planDigest: digests.planDigest, authorityRevision: 7, consumedBy: actorUserId, consumptionRef: "run-drift" })).rejects.toMatchObject({ code: "MATERIAL_AUTHORIZATION_SCOPE_MISMATCH" });
    const revoked = await revokeMaterialAuthorization(prisma, { organizationId, approvalRef: "approval-revoke", revokedBy: actorUserId, reason: "operator cancelled", revokedAt: new Date("2026-09-20T00:04:00.000Z") });
    expect(revoked.status).toBe("REVOKED");
    await expect(revokeMaterialAuthorization(prisma, { organizationId, approvalRef: "approval-revoke", revokedBy: actorUserId, reason: "again" })).resolves.toMatchObject({ status: "REVOKED" });
  });

  it("fails closed for malformed or cross-organization ledger access", async () => {
    const { prisma, rows } = ledger();
    await issue(prisma, "approval-corrupt");
    rows[0]!.metadata = { ...rows[0]!.metadata, unknown: true };
    await expect(readMaterialAuthorization(prisma, organizationId, "approval-corrupt")).rejects.toMatchObject({ code: "MATERIAL_AUTHORIZATION_CORRUPT" });
    const second = ledger();
    await issue(second.prisma, "approval-other-org");
    await expect(readMaterialAuthorization(second.prisma, "99999999-9999-4999-8999-999999999999", "approval-other-org")).rejects.toMatchObject({ code: "MATERIAL_AUTHORIZATION_NOT_FOUND" });
  });
});
