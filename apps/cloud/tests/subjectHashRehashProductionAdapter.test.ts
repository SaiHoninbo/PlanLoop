import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { SubjectHashRehashRunner } from "../src/subjectHashRehashRunner.js";
import { createBoundPrismaSubjectHashRehashExecution, createSubjectHashRehashProductionAdapter } from "../src/subjectHashRehashProductionAdapter.js";
import type { SubjectHashRehashActorContext, SubjectHashRehashRequest, SubjectHashRehashResult } from "../src/stores/prismaMembershipStore.js";
import type { SubjectHashRehashProductionAdapterOptions } from "../src/subjectHashRehashProductionAdapter.js";

const operationId = "33333333-3333-4333-8333-333333333333";
const now = "2026-08-20T00:00:00.000Z";
const future = "2026-08-20T00:10:00.000Z";
const targetFingerprint = "a".repeat(64);
const expectedOldHashFingerprint = "b".repeat(64);

const request: SubjectHashRehashRequest = {
  operationId,
  workspaceId: "workspace-1",
  identity: {
    normalizedIssuer: "https://issuer.example",
    subject: "target-subject",
    organizationId: "org-1",
    providerBindingId: "binding-1",
    tenantClaimValue: null,
    claims: {},
  },
};

const actor: SubjectHashRehashActorContext = {
  actorUserId: "actor-user-1",
  actorMembershipId: "actor-membership-1",
  actorRef: "actor-ref-1",
  organizationId: "org-1",
  workspaceId: "workspace-1",
};

function options(overrides: Partial<SubjectHashRehashProductionAdapterOptions> = {}): SubjectHashRehashProductionAdapterOptions {
  return {
    store: {
      assertSubjectHashRehashActor: vi.fn(async () => undefined),
      previewSubjectHashRehashTarget: vi.fn(async () => ({ status: "OLD_ONLY_PENDING" as const, targetFingerprint })),
      previewSubjectHashRehashTargetBinding: vi.fn(async () => ({ status: "OLD_ONLY_PENDING" as const, targetFingerprint, targetUserId: "target-user-1", expectedOldHashFingerprint, nextHashFingerprint: targetFingerprint })),
    },
    actorAuthority: {
      resolveActor: vi.fn(async () => actor),
      authorizePreview: vi.fn(async () => undefined),
      authorizeExecute: vi.fn(async (input) => ({ capabilityRef: "capability-1", expiresAt: future, operationId: input.operationId, planDigest: input.planDigest, targetSetDigest: input.targetSetDigest, actorRef: input.actorRef, organizationId: input.organizationId, workspaceId: input.workspaceId, configRevision: input.configRevision })),
    },
    execution: {
      executeTarget: vi.fn(async (): Promise<SubjectHashRehashResult> => ({ status: "OLD_ONLY_REHASHED", userId: "opaque" })),
      verifyTarget: vi.fn(async () => ({ status: "NEW_ONLY" as const, targetFingerprint, targetUserId: "target-user-1", nextHashFingerprint: targetFingerprint })),
    },
    idempotency: { claim: vi.fn(async () => "CLAIMED" as const), markCompleted: vi.fn(async () => undefined), markFailed: vi.fn(async () => undefined) },
    snapshot: { create: vi.fn(async (input) => ({ snapshotRef: "snapshot-1", recoverable: true, rollbackProcedureRef: "rollback-1", preparedTargetDigests: input.targetDigests, preparedTargetBindingDigests: input.targetBindings?.map((binding: { bindingDigest: string }) => binding.bindingDigest) ?? [], recoveryMappingRef: "mapping-1" })) },
    audit: { record: vi.fn(async () => undefined) },
    clock: () => now,
    ...overrides,
  };
}

const context = { operationId, organizationId: "org-1", workspaceId: "workspace-1", actorRef: actor.actorRef, configRevision: "subject-hash-config-2", maxTargets: 10 };
const secureContext = { ...context, mode: "EXECUTE" as const, requireStableBindings: true, requireVerification: true, requireDurableState: true, requireCapabilityBinding: true };

describe("SubjectHashRehashProductionAdapter", () => {
  it("keeps preview read-only while independently checking actor authority", async () => {
    const deps = options();
    const adapter = createSubjectHashRehashProductionAdapter(deps);
    const result = await new SubjectHashRehashRunner(adapter).run(context, [{ targetRef: "target-ref-1", targetFingerprint, request }]);

    expect(result.report).toMatchObject({ mode: "DRY_RUN", eligibleCount: 1 });
    expect(deps.store.previewSubjectHashRehashTargetBinding).toHaveBeenCalledWith(request, targetFingerprint);
    expect(deps.actorAuthority.resolveActor).toHaveBeenCalled();
    expect(deps.store.assertSubjectHashRehashActor).toHaveBeenCalledWith(actor);
    expect(deps.actorAuthority.authorizePreview).toHaveBeenCalled();
    expect(deps.execution.executeTarget).not.toHaveBeenCalled();
    expect(deps.snapshot.create).not.toHaveBeenCalled();
    expect(deps.idempotency.claim).not.toHaveBeenCalled();
  });

  it("requires a fresh execute capability and preserves actor/target separation", async () => {
    const deps = options();
    const adapter = createSubjectHashRehashProductionAdapter(deps);
    const runner = new SubjectHashRehashRunner(adapter);
    const preview = await runner.run(context, [{ targetRef: "target-ref-1", targetFingerprint, request }]);
    const result = await runner.run(secureContext, [{ targetRef: "target-ref-1", targetFingerprint, request }], {
      approvalRef: "approval-1",
      operationId,
      planDigest: preview.preview.planDigest,
      approvedAt: now,
      expiresAt: future,
    });

    expect(result.report).toMatchObject({ mode: "EXECUTE", updatedCount: 1, snapshotRef: "snapshot-1", rollbackProcedureRef: "rollback-1" });
    expect(deps.actorAuthority.authorizeExecute).toHaveBeenCalled();
    expect(deps.execution.executeTarget).toHaveBeenCalledWith(request, expect.objectContaining({ actorRef: actor.actorRef, capabilityRef: "capability-1", targetFingerprint }));
    expect(deps.store.assertSubjectHashRehashActor).toHaveBeenCalledWith(actor);
  });

  it("fails closed when the secure production adapter is invoked without coordinator gates", async () => {
    const deps = options();
    const adapter = createSubjectHashRehashProductionAdapter(deps);
    const runner = new SubjectHashRehashRunner(adapter);
    const preview = await runner.run(context, [{ targetRef: "target-ref-1", targetFingerprint, request }]);
    await expect(runner.run({ ...context, mode: "EXECUTE" }, [{ targetRef: "target-ref-1", targetFingerprint, request }], {
      approvalRef: "approval-1",
      operationId,
      planDigest: preview.preview.planDigest,
      approvedAt: now,
      expiresAt: future,
    })).rejects.toMatchObject({ code: "RUNNER_AUTHORITY_FAILURE" });
    expect(deps.execution.executeTarget).not.toHaveBeenCalled();
  });

  it("bound Prisma delegate refuses execution without the frozen user and old-hash binding", async () => {
    const rehash = vi.fn(async () => ({ status: "OLD_ONLY_REHASHED" as const, userId: "target-user-1" }));
    const execution = createBoundPrismaSubjectHashRehashExecution({
      rehashSubjectHashForMembershipBound: rehash,
      previewSubjectHashRehashTargetBinding: vi.fn(async () => ({ status: "OLD_ONLY_PENDING" as const, targetFingerprint, targetUserId: "target-user-1", expectedOldHashFingerprint, nextHashFingerprint: targetFingerprint })),
    });
    await expect(execution.executeTarget(request, { ...actor, operationId, configRevision: "subject-hash-config-2", capabilityRef: "capability-1", targetFingerprint, targetRef: "target-ref-1", targetBindingDigest: "c".repeat(64), planDigest: "d".repeat(64), targetSetDigest: "e".repeat(64) })).rejects.toMatchObject({ code: "SUBJECT_HASH_COMPATIBILITY_AUTHORITY_UNRESOLVED" });
    expect(rehash).not.toHaveBeenCalled();
  });

  it("fails closed when the actor resolver cannot prove independent authority", async () => {
    const deps = options({ actorAuthority: {
      resolveActor: vi.fn(async () => null),
      authorizePreview: vi.fn(async () => undefined),
      authorizeExecute: vi.fn(async () => ({ capabilityRef: "capability-1", expiresAt: future })),
    } });
    const adapter = createSubjectHashRehashProductionAdapter(deps);
    await expect(new SubjectHashRehashRunner(adapter).run(context, [{ targetRef: "target-ref-1", targetFingerprint, request }])).rejects.toMatchObject({ code: "SUBJECT_HASH_COMPATIBILITY_AUTHORITY_UNRESOLVED" });
    expect(deps.execution.executeTarget).not.toHaveBeenCalled();
  });

  it("does not expose identity material through adapter evidence", async () => {
    const deps = options();
    const adapter = createSubjectHashRehashProductionAdapter(deps);
    const result = await new SubjectHashRehashRunner(adapter).run(context, [{ targetRef: "private-target-ref", targetFingerprint, request }]);
    expect(result.preview).not.toHaveProperty("targetRef");
    expect(result.preview).not.toHaveProperty("subject");
    expect(result.preview).not.toHaveProperty("claims");
    expect(JSON.stringify(result)).not.toContain(request.identity.subject);
  });

  it("uses a target fingerprint supplied by the provider-bound store, not a raw identity digest", async () => {
    const deps = options();
    const adapter = createSubjectHashRehashProductionAdapter(deps);
    await new SubjectHashRehashRunner(adapter).run(context, [{ targetRef: "target-ref-1", targetFingerprint, request }]);
    const preview = deps.store.previewSubjectHashRehashTargetBinding as unknown as { mock: { calls: unknown[][] } };
    expect(preview.mock.calls[0]?.[1]).toBe(targetFingerprint);
    expect(createHash("sha256").update(request.identity.subject).digest("hex")).not.toBe(targetFingerprint);
  });
});
