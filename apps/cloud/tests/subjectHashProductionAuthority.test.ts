import { describe, expect, it, vi } from "vitest";
import { PrismaSubjectHashRehashActorAuthority, PrismaSubjectHashSecretRotationControl } from "../src/subjectHashProductionAuthority.js";

const operationId = "00000000-0000-4000-8000-000000000001";
const actorRef = "actor:owner";
const organizationId = "00000000-0000-4000-8000-000000000002";
const workspaceId = "00000000-0000-4000-8000-000000000003";
const configRevision = "config:1";
const planDigest = "a".repeat(64);
const rehashPlanDigest = "d".repeat(64);
const targetSetDigest = "b".repeat(64);
const future = "2099-01-01T00:00:00.000Z";

function prismaWith(events: any[]) {
  return { auditEvent: { findFirst: vi.fn(async ({ where }: any) => events.filter((event) => (!where.organizationId || event.organizationId === where.organizationId) && (!where.action || event.action === where.action) && (!where.resourceId || event.resourceId === where.resourceId)).at(-1) ?? null) } } as any;
}

describe("subject-hash authority rehydration", () => {
  it("requires exact actor operation and config revision", async () => {
    const prisma = prismaWith([{ organizationId, action: "SUBJECT_HASH_REHASH_ACTOR_AUTHORIZED", resourceType: "SUBJECT_HASH_REHASH", resourceId: actorRef, metadata: { status: "ACTIVE", actorRef, organizationId, workspaceId, operationId, configRevision, actorUserId: "user-1", actorMembershipId: "membership-1", expiresAt: future } }]);
    const authority = new PrismaSubjectHashRehashActorAuthority(prisma);
    await expect(authority.resolveActor({ actorRef, operationId: "00000000-0000-4000-8000-000000000002", organizationId, workspaceId, configRevision })).resolves.toBeNull();
    await expect(authority.resolveActor({ actorRef, operationId, organizationId, workspaceId, configRevision: "config-2" })).resolves.toBeNull();
  });

  it("binds execute admission mode and frozen target set", async () => {
    const prisma = prismaWith([
      { organizationId, action: "SUBJECT_HASH_REHASH_ACTOR_AUTHORIZED", resourceType: "SUBJECT_HASH_REHASH", resourceId: actorRef, metadata: { status: "ACTIVE", actorRef, organizationId, workspaceId, operationId, configRevision, actorUserId: "user-1", actorMembershipId: "membership-1", expiresAt: future } },
      { organizationId, action: "SUBJECT_HASH_ROTATION_ADMITTED", resourceType: "SUBJECT_HASH_REHASH", resourceId: operationId, metadata: { status: "ACTIVE", mode: "DRY_RUN", operationId, actorRef, organizationId, workspaceId, configRevision, planDigest, targetSetDigest, approvalRef: "approval:1", capabilityRef: "capability:1", expiresAt: future } },
    ]);
    const authority = new PrismaSubjectHashRehashActorAuthority(prisma, () => "2026-08-22T00:00:00.000Z");
    const actor = await authority.resolveActor({ actorRef, operationId, organizationId, workspaceId, configRevision });
    await expect(authority.authorizeExecute({ operationId, mode: "EXECUTE", actorRef, organizationId, workspaceId, configRevision, targetDigests: ["target:1"], targetSetDigest, planDigest, approvalRef: "approval:1" }, actor!)).rejects.toMatchObject({ code: "SUBJECT_HASH_COMPATIBILITY_AUTHORITY_UNRESOLVED" });
  });

  it("fails closed without tenant-scoped retirement evidence", async () => {
    const control = new PrismaSubjectHashSecretRotationControl(prismaWith([]));
    const plan = { organizationId, workspaceId, actorRef, configRevision, targetInventoryRef: "inventory:1", planDigest, targetInventoryDigest: "c".repeat(64) } as any;
    await expect(control.cutover({ operationId, plan, admission: {} as any, rollbackRef: "rollback:1" })).rejects.toMatchObject({ code: "SUBJECT_HASH_COMPATIBILITY_AUTHORITY_UNRESOLVED" });
  });

  it("requires actor grants to carry a live expiry", async () => {
    const prisma = prismaWith([{ organizationId, action: "SUBJECT_HASH_REHASH_ACTOR_AUTHORIZED", resourceType: "SUBJECT_HASH_REHASH", resourceId: actorRef, metadata: { status: "ACTIVE", actorRef, organizationId, workspaceId, operationId, configRevision, actorUserId: "user-1", actorMembershipId: "membership-1" } }]);
    const authority = new PrismaSubjectHashRehashActorAuthority(prisma, () => "2026-08-22T00:00:00.000Z");
    await expect(authority.resolveActor({ actorRef, operationId, organizationId, workspaceId, configRevision })).resolves.toBeNull();
  });

  it("keeps the outer rotation digest distinct from the rehash execution digest", async () => {
    const prisma = prismaWith([
      { organizationId, action: "SUBJECT_HASH_REHASH_ACTOR_AUTHORIZED", resourceType: "SUBJECT_HASH_REHASH", resourceId: actorRef, metadata: { status: "ACTIVE", actorRef, organizationId, workspaceId, operationId, configRevision, actorUserId: "user-1", actorMembershipId: "membership-1", expiresAt: future } },
      { organizationId, action: "SUBJECT_HASH_ROTATION_ADMITTED", resourceType: "SUBJECT_HASH_REHASH", resourceId: operationId, metadata: { status: "ACTIVE", mode: "EXECUTE", operationId, actorRef, organizationId, workspaceId, configRevision, planDigest, rehashPlanDigest, targetSetDigest, targetInventoryRef: "inventory:1", targetInventoryDigest: "c".repeat(64), currentSecretVersion: "secret-v1", nextSecretVersion: "secret-v2", admissionRef: "admission:1", approvalRef: "approval:1", capabilityRef: "capability:1", expiresAt: future } },
    ]);
    const control = new PrismaSubjectHashSecretRotationControl(prisma, () => "2026-08-22T00:00:00.000Z");
    const admission = await control.admit({ mode: "EXECUTE", operationId, organizationId, workspaceId, actorRef, configRevision, planDigest, rehashPlanDigest, targetInventoryRef: "inventory:1", targetInventoryDigest: "c".repeat(64), currentSecretVersion: "secret-v1", nextSecretVersion: "secret-v2" });
    expect(admission).toMatchObject({ planDigest, rehashPlanDigest });

    const authority = new PrismaSubjectHashRehashActorAuthority(prisma, () => "2026-08-22T00:00:00.000Z");
    const actor = await authority.resolveActor({ actorRef, operationId, organizationId, workspaceId, configRevision });
    await expect(authority.authorizeExecute({ operationId, mode: "EXECUTE", actorRef, organizationId, workspaceId, configRevision, targetDigests: ["target:1"], targetSetDigest, planDigest: rehashPlanDigest, approvalRef: "approval:1" }, actor!)).resolves.toMatchObject({ planDigest: rehashPlanDigest, capabilityRef: "capability:1" });
  });
});
