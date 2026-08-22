import { describe, expect, it, vi } from "vitest";
import { PrismaSubjectHashRehashActorAuthority, PrismaSubjectHashSecretRotationControl } from "../src/subjectHashProductionAuthority.js";

const operationId = "00000000-0000-4000-8000-000000000001";
const actorRef = "actor:owner";
const organizationId = "00000000-0000-4000-8000-000000000002";
const workspaceId = "00000000-0000-4000-8000-000000000003";
const configRevision = "config:1";
const planDigest = "a".repeat(64);
const targetSetDigest = "b".repeat(64);
const future = "2099-01-01T00:00:00.000Z";

function prismaWith(events: any[]) {
  return { auditEvent: { findFirst: vi.fn(async ({ where }: any) => events.filter((event) => (!where.organizationId || event.organizationId === where.organizationId) && (!where.action || event.action === where.action) && (!where.resourceId || event.resourceId === where.resourceId)).at(-1) ?? null) } } as any;
}

describe("subject-hash authority rehydration", () => {
  it("requires exact actor operation and config revision", async () => {
    const prisma = prismaWith([{ organizationId, action: "SUBJECT_HASH_REHASH_ACTOR_AUTHORIZED", resourceId: actorRef, metadata: { status: "ACTIVE", actorRef, organizationId, workspaceId, operationId, configRevision, actorUserId: "user-1", actorMembershipId: "membership-1" } }]);
    const authority = new PrismaSubjectHashRehashActorAuthority(prisma);
    await expect(authority.resolveActor({ actorRef, operationId: "00000000-0000-4000-8000-000000000002", organizationId, workspaceId, configRevision })).resolves.toBeNull();
    await expect(authority.resolveActor({ actorRef, operationId, organizationId, workspaceId, configRevision: "config-2" })).resolves.toBeNull();
  });

  it("binds execute admission mode and frozen target set", async () => {
    const prisma = prismaWith([
      { organizationId, action: "SUBJECT_HASH_REHASH_ACTOR_AUTHORIZED", resourceId: actorRef, metadata: { status: "ACTIVE", actorRef, organizationId, workspaceId, operationId, configRevision, actorUserId: "user-1", actorMembershipId: "membership-1" } },
      { organizationId, action: "SUBJECT_HASH_ROTATION_ADMITTED", resourceId: operationId, metadata: { status: "ACTIVE", mode: "DRY_RUN", operationId, actorRef, organizationId, workspaceId, configRevision, planDigest, targetSetDigest, approvalRef: "approval:1", capabilityRef: "capability:1", expiresAt: future } },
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
});
