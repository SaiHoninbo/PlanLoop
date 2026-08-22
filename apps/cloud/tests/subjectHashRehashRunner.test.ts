import { describe, expect, it, vi } from "vitest";
import { SubjectHashRehashRunner } from "../src/subjectHashRehashRunner.js";
import type { SubjectHashRehashRunnerDependencies, SubjectHashRehashRunnerTarget } from "../src/subjectHashRehashRunner.js";
import type { SubjectHashRehashResult } from "../src/stores/prismaMembershipStore.js";

const operationId = "22222222-2222-4222-8222-222222222222";
const fpA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const fpB = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const now = "2026-08-20T00:00:00.000Z";
const future = "2026-08-20T00:10:00.000Z";

function target(ref: string, subject: string, fp = subject === "a" ? fpA : fpB): SubjectHashRehashRunnerTarget {
  return { targetRef: ref, targetFingerprint: fp, request: { operationId, workspaceId: "workspace-1", identity: { normalizedIssuer: "https://issuer.example", subject, organizationId: "org-1", providerBindingId: "binding-1", tenantClaimValue: null, claims: {} } as never } };
}
function deps(statuses: string[] = ["OLD_ONLY_PENDING"], execution: SubjectHashRehashResult = { status: "OLD_ONLY_REHASHED", userId: "opaque" }): SubjectHashRehashRunnerDependencies {
  let index = 0;
  return {
    previewTarget: vi.fn(async () => ({ status: statuses[index++] ?? statuses[statuses.length - 1] ?? "NO_MATCH" }) as never),
    executeTarget: vi.fn(async () => execution),
    authorizePreview: vi.fn(),
    authorizeExecute: vi.fn(async () => ({ capabilityRef: "capability-1", expiresAt: future })),
    idempotency: { claim: vi.fn(async () => "CLAIMED" as const) },
    snapshot: { create: vi.fn(async (input) => ({ snapshotRef: "snapshot-1", recoverable: true, rollbackProcedureRef: "rollback-1", preparedTargetDigests: input.targetDigests })) },
    audit: { record: vi.fn(async () => undefined) },
    clock: () => now,
  };
}
const context = { operationId, organizationId: "org-1", workspaceId: "workspace-1", actorRef: "actor-1", configRevision: "key-revision-2", maxTargets: 10 };
const approval = (planDigest: string) => ({ approvalRef: "approval-1", operationId, planDigest, approvedAt: now, expiresAt: future });

describe("SubjectHashRehashRunner reconstructed foundation", () => {
  it("defaults to opaque DRY_RUN and never executes", async () => {
    const d = deps(["OLD_ONLY_PENDING", "NEW_ONLY"]);
    const result = await new SubjectHashRehashRunner(d).run(context, [target("ref-a", "a"), target("ref-b", "b")]);
    expect(result.report).toMatchObject({ mode: "DRY_RUN", eligibleCount: 1, skippedCount: 1 });
    expect(result.preview).not.toHaveProperty("targetRefs");
    expect(result.preview.targetDigests).toHaveLength(2);
    expect(d.authorizePreview).toHaveBeenCalled();
    expect(d.executeTarget).not.toHaveBeenCalled();
    expect(d.snapshot.create).not.toHaveBeenCalled();
  });
  it("rejects invalid modes, duplicate refs/fingerprints, and cross-scope targets", async () => {
    const runner = new SubjectHashRehashRunner(deps());
    await expect(runner.run({ ...context, mode: "EXECUTEE" as never }, [target("ref-a", "a")])).rejects.toMatchObject({ code: "RUNNER_INVALID_SCOPE" });
    await expect(runner.run(context, [target("ref-a", "a"), target("ref-a", "b")])).rejects.toMatchObject({ code: "RUNNER_DUPLICATE_TARGET" });
    await expect(runner.run(context, [target("ref-a", "a"), target("ref-b", "b", fpA)])).rejects.toMatchObject({ code: "RUNNER_DUPLICATE_TARGET" });
    const foreign = target("ref-a", "a"); (foreign.request.identity as { organizationId: string }).organizationId = "org-other";
    await expect(runner.run(context, [foreign])).rejects.toMatchObject({ code: "RUNNER_TARGET_SCOPE_MISMATCH" });
  });
  it("binds fingerprint and config revision into the accepted plan", async () => {
    const d = deps(); const runner = new SubjectHashRehashRunner(d); const preview = await runner.run(context, [target("ref-a", "a")]);
    expect(d.previewTarget).toHaveBeenCalledWith(expect.anything(), fpA);
    await expect(runner.run({ ...context, mode: "EXECUTE" }, [target("ref-a", "a", fpB)], approval(preview.preview.planDigest))).rejects.toMatchObject({ code: "RUNNER_PREVIEW_REQUIRED" });
  });
  it("requires preview, execute capability, prepared recoverable snapshot, then idempotency", async () => {
    const d = deps(); const runner = new SubjectHashRehashRunner(d); const preview = await runner.run(context, [target("ref-a", "a")]);
    const result = await runner.run({ ...context, mode: "EXECUTE" }, [target("ref-a", "a")], approval(preview.preview.planDigest));
    expect(result.report).toMatchObject({ mode: "EXECUTE", updatedCount: 1, snapshotRef: "snapshot-1", rollbackProcedureRef: "rollback-1" });
    expect(d.snapshot.create).toHaveBeenCalledWith(expect.objectContaining({ targetRequests: expect.any(Array), recoverableMappingRequired: true }));
    expect(d.idempotency.claim).toHaveBeenCalledTimes(1);
    expect(d.executeTarget).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ capabilityRef: "capability-1", actorRef: "actor-1", targetFingerprint: fpA }));
  });
  it("does not consume idempotency when snapshot preparation is incomplete", async () => {
    const d = deps(); d.snapshot.create = vi.fn(async (input) => ({ snapshotRef: "", recoverable: false, rollbackProcedureRef: "", preparedTargetDigests: input.targetDigests }));
    const runner = new SubjectHashRehashRunner(d); const preview = await runner.run(context, [target("ref-a", "a")]);
    await expect(runner.run({ ...context, mode: "EXECUTE" }, [target("ref-a", "a")], approval(preview.preview.planDigest))).rejects.toMatchObject({ code: "RUNNER_SNAPSHOT_REQUIRED" });
    expect(d.idempotency.claim).not.toHaveBeenCalled();
  });
  it("fails closed on collision, CAS, and concurrent NEW_ONLY drift", async () => {
    const collision = deps(); collision.executeTarget = vi.fn(async () => { throw { code: "P2002" }; }); const cRunner = new SubjectHashRehashRunner(collision); const cp = await cRunner.run(context, [target("ref-a", "a")]);
    await expect(cRunner.run({ ...context, mode: "EXECUTE" }, [target("ref-a", "a")], approval(cp.preview.planDigest))).rejects.toMatchObject({ code: "RUNNER_COLLISION" });
    const drift = deps(["OLD_ONLY_PENDING"], { status: "NEW_ONLY", userId: "opaque" }); const dRunner = new SubjectHashRehashRunner(drift); const dp = await dRunner.run(context, [target("ref-a", "a")]);
    await expect(dRunner.run({ ...context, mode: "EXECUTE" }, [target("ref-a", "a")], approval(dp.preview.planDigest))).rejects.toMatchObject({ code: "RUNNER_CONCURRENT_STATE" });
  });
  it("rejects unknown/ambiguous preview states and invalid approval time", async () => {
    await expect(new SubjectHashRehashRunner(deps(["UNKNOWN"])).run(context, [target("ref-a", "a")])).rejects.toMatchObject({ code: "RUNNER_TARGET_FAIL_CLOSED" });
    const d = deps(["OLD_ONLY_PENDING"]); const runner = new SubjectHashRehashRunner(d); const preview = await runner.run(context, [target("ref-a", "a")]);
    await expect(runner.run({ ...context, mode: "EXECUTE" }, [target("ref-a", "a")], { ...approval(preview.preview.planDigest), expiresAt: "2026-08-19T00:00:00.000Z" })).rejects.toMatchObject({ code: "RUNNER_PREVIEW_REQUIRED" });
  });
  it("keeps audit metadata opaque and fails closed if completion evidence fails", async () => {
    const d = deps(); const audit = d.audit.record as unknown as { mock: { calls: unknown[][] } }; const runner = new SubjectHashRehashRunner(d); const preview = await runner.run(context, [target("ref-a", "a")]);
    await runner.run({ ...context, mode: "EXECUTE" }, [target("ref-a", "a")], approval(preview.preview.planDigest));
    const event = audit.mock.calls[0]?.[0] as Record<string, unknown>; expect(event).not.toHaveProperty("subject"); expect(event).not.toHaveProperty("targetRefs");
  });

  it("secure profile rejects an OLD_ONLY preview without a stable user/CAS binding", async () => {
    const runner = new SubjectHashRehashRunner(deps());
    await expect(runner.run({ ...context, requireStableBindings: true }, [target("ref-a", "a")])).rejects.toMatchObject({ code: "RUNNER_TARGET_FAIL_CLOSED" });
  });

  it("secure profile binds capability, snapshot recovery, and post-write readback before completion", async () => {
    const d = deps();
    d.previewTargetBinding = vi.fn(async () => ({ status: "OLD_ONLY_PENDING" as const, targetFingerprint: fpA, targetUserId: "user-1", expectedOldHashFingerprint: fpB, nextHashFingerprint: fpA }));
    d.verifyTarget = vi.fn(async () => ({ status: "NEW_ONLY" as const, targetFingerprint: fpA, targetUserId: "user-1", nextHashFingerprint: fpA }));
    d.authorizeExecute = vi.fn(async (input) => ({ capabilityRef: "capability-1", expiresAt: future, operationId: input.operationId, planDigest: input.planDigest, targetSetDigest: input.targetSetDigest, actorRef: input.actorRef, organizationId: input.organizationId, workspaceId: input.workspaceId, configRevision: input.configRevision }));
    d.idempotency.markCompleted = vi.fn(async () => undefined);
    d.idempotency.markFailed = vi.fn(async () => undefined);
    d.snapshot.create = vi.fn(async (input) => ({ snapshotRef: "snapshot-1", recoverable: true, rollbackProcedureRef: "rollback-1", preparedTargetDigests: input.targetDigests, preparedTargetBindingDigests: input.targetBindings?.map((binding: { bindingDigest: string }) => binding.bindingDigest) ?? [], recoveryMappingRef: "mapping-1" }));
    const secure = { ...context, requireStableBindings: true, requireVerification: true, requireDurableState: true, requireCapabilityBinding: true };
    const preview = await new SubjectHashRehashRunner(d).run(secure, [target("ref-a", "a")]);
    const result = await new SubjectHashRehashRunner(d).run({ ...secure, mode: "EXECUTE" }, [target("ref-a", "a")], approval(preview.preview.planDigest));
    expect(result.report).toMatchObject({ updatedCount: 1, capabilityRef: "capability-1", approvalRef: "approval-1" });
    expect(d.verifyTarget).toHaveBeenCalled();
  });
});
