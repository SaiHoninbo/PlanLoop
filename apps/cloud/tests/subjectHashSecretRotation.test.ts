import { describe, expect, it, vi } from "vitest";
import type {
  SubjectHashRehashPreviewPlan,
  SubjectHashRehashRunner,
  SubjectHashRehashRunnerReport,
  SubjectHashRehashRunnerTarget,
} from "../src/subjectHashRehashRunner.js";
import {
  SubjectHashSecretRotationCoordinator,
  type SubjectHashSecretRetirementProof,
  type SubjectHashSecretRotationContext,
  type SubjectHashSecretRotationControl,
} from "../src/subjectHashSecretRotation.js";

const operationId = "44444444-4444-4444-8444-444444444444";
const now = "2026-08-21T00:00:00.000Z";
const future = "2026-08-21T00:10:00.000Z";
const currentFingerprint = "a".repeat(64);
const nextFingerprint = "b".repeat(64);
const inventoryDigest = "c".repeat(64);
const scopeDigest = "d".repeat(64);
const rehashPlanDigest = "e".repeat(64);
const targetSetDigest = "f".repeat(64);

const context: SubjectHashSecretRotationContext = {
  operationId,
  organizationId: "org-1",
  workspaceId: "workspace-1",
  actorRef: "actor-1",
  configRevision: "config-2",
  currentSecretVersion: "secret-v1",
  nextSecretVersion: "secret-v2",
  currentSecretFingerprint: currentFingerprint,
  nextSecretFingerprint: nextFingerprint,
  targetInventoryRef: "inventory-1",
  targetInventoryDigest: inventoryDigest,
  maxTargets: 10,
};

const target: SubjectHashRehashRunnerTarget = {
  targetRef: "target-1",
  targetFingerprint: nextFingerprint,
  request: {
    operationId,
    workspaceId: "workspace-1",
    identity: {
      normalizedIssuer: "https://issuer.example",
      subject: "opaque-subject",
      organizationId: "org-1",
      providerBindingId: "binding-1",
      tenantClaimValue: null,
      claims: {},
    } as never,
  },
};

function preview(): SubjectHashRehashPreviewPlan {
  return {
    mode: "DRY_RUN",
    operationId,
    scopeDigest,
    targetDigests: ["1".repeat(64)],
    targetSetDigest,
    targetBindingDigests: ["2".repeat(64)],
    statuses: ["OLD_ONLY_PENDING"],
    eligibleCount: 1,
    skippedCount: 0,
    planDigest: rehashPlanDigest,
    createdAt: now,
  };
}

function report(mode: "DRY_RUN" | "EXECUTE"): SubjectHashRehashRunnerReport {
  return {
    mode,
    operationId,
    scopeDigest,
    planDigest: rehashPlanDigest,
    eligibleCount: 1,
    updatedCount: mode === "EXECUTE" ? 1 : 0,
    skippedCount: 0,
    collisionCount: 0,
    casFailureCount: 0,
    authorityFailureCount: 0,
    ...(mode === "EXECUTE" ? { snapshotRef: "snapshot-1", rollbackProcedureRef: "rollback-1", approvalRef: "approval-1", capabilityRef: "capability-1" } : {}),
  };
}

function control(overrides: Partial<SubjectHashSecretRotationControl> = {}): SubjectHashSecretRotationControl {
  return {
    admit: vi.fn(async (input) => ({ mode: input.mode, admissionRef: "admission-1", approvalRef: "approval-1", capabilityRef: "capability-1", operationId: input.operationId, planDigest: input.planDigest, rehashPlanDigest: input.rehashPlanDigest, configRevision: input.configRevision, expiresAt: future })),
    verifyRehash: vi.fn(async () => undefined),
    cutover: vi.fn(async ({ plan }) => ({ cutoverRef: "cutover-1", activeSecretVersion: plan.nextSecretVersion, previousSecretVersion: plan.currentSecretVersion, rollbackRef: "rollback-1" })),
    proveRetirement: vi.fn(async ({ operationId: id, plan }) => ({ proofRef: "proof-1", operationId: id, planDigest: plan.planDigest, targetInventoryRef: plan.targetInventoryRef, targetInventoryDigest: plan.targetInventoryDigest, oldOnlyRemaining: 0, unresolvedCount: 0, observationWindowClosedAt: now, safeToRetire: true as const } satisfies SubjectHashSecretRetirementProof)),
    retirePrevious: vi.fn(async () => ({ retirementRef: "retirement-1" })),
    ...overrides,
  };
}

function runner(): { runner: SubjectHashRehashRunner; run: ReturnType<typeof vi.fn> } {
  const run = vi.fn(async (input: { mode?: "DRY_RUN" | "EXECUTE" }) => input.mode === "EXECUTE" ? { report: report("EXECUTE"), preview: preview() } : { report: report("DRY_RUN"), preview: preview() });
  return { runner: { run } as unknown as SubjectHashRehashRunner, run };
}

async function plannedRun(coordinator: SubjectHashSecretRotationCoordinator) {
  return coordinator.run(context, [target]);
}

describe("SubjectHashSecretRotationCoordinator", () => {
  it("freezes a DRY_RUN plan without invoking production control", async () => {
    const fake = runner();
    const ctl = control();
    const result = await plannedRun(new SubjectHashSecretRotationCoordinator(fake.runner, ctl, () => now));

    expect(result.state).toBe("PLANNED");
    expect(result.plan.eligibleCount).toBe(1);
    expect(ctl.admit).not.toHaveBeenCalled();
    expect(ctl.cutover).not.toHaveBeenCalled();
    expect(fake.run).toHaveBeenCalledWith(expect.objectContaining({ mode: "DRY_RUN" }), [target]);
  });

  it("rejects a frozen-plan context change before admission", async () => {
    const fake = runner();
    const ctl = control();
    const coordinator = new SubjectHashSecretRotationCoordinator(fake.runner, ctl, () => now);
    const planned = await plannedRun(coordinator);

    await expect(coordinator.run({ ...context, nextSecretVersion: "secret-v3" }, [target], planned.plan, {
      approvalRef: "approval-1",
      operationId,
      planDigest: planned.plan.rehashPlanDigest,
      approvedAt: now,
      expiresAt: future,
    })).rejects.toMatchObject({ code: "ROTATION_PLAN_MISMATCH" });
    expect(ctl.admit).not.toHaveBeenCalled();
  });

  it("binds admission references into the runner before execute", async () => {
    const fake = runner();
    const ctl = control();
    const coordinator = new SubjectHashSecretRotationCoordinator(fake.runner, ctl, () => now);
    const planned = await plannedRun(coordinator);
    const result = await coordinator.run({ ...context, mode: "EXECUTE" }, [target], planned.plan, {
      approvalRef: "approval-1",
      operationId,
      planDigest: planned.plan.rehashPlanDigest,
      approvedAt: now,
      expiresAt: future,
    });

    expect(result.state).toBe("COMPLETED");
    expect(fake.run).toHaveBeenLastCalledWith(expect.objectContaining({ mode: "EXECUTE", expectedApprovalRef: "approval-1", expectedCapabilityRef: "capability-1", expectedScopeDigest: planned.plan.scopeDigest, expectedTargetSetDigest: planned.plan.targetSetDigest }), [target], expect.objectContaining({ approvalRef: "approval-1" }));
    expect(ctl.verifyRehash).toHaveBeenCalled();
    expect(ctl.cutover).toHaveBeenCalledWith(expect.objectContaining({ rollbackRef: "rollback-1" }));
    expect(ctl.retirePrevious).toHaveBeenCalled();
  });

  it("stops retirement when the proof is stale or incomplete", async () => {
    const fake = runner();
    const ctl = control({
      proveRetirement: vi.fn(async ({ operationId: id, plan }) => ({ proofRef: "proof-1", operationId: id, planDigest: plan.planDigest, targetInventoryRef: plan.targetInventoryRef, targetInventoryDigest: plan.targetInventoryDigest, oldOnlyRemaining: 1, unresolvedCount: 0, observationWindowClosedAt: now, safeToRetire: true as const })),
    });
    const coordinator = new SubjectHashSecretRotationCoordinator(fake.runner, ctl, () => now);
    const planned = await plannedRun(coordinator);

    await expect(coordinator.run({ ...context, mode: "EXECUTE" }, [target], planned.plan, {
      approvalRef: "approval-1",
      operationId,
      planDigest: planned.plan.rehashPlanDigest,
      approvedAt: now,
      expiresAt: future,
    })).rejects.toMatchObject({ code: "ROTATION_RETIREMENT_UNSAFE" });
    expect(ctl.retirePrevious).not.toHaveBeenCalled();
  });

  it("surfaces cutover failures as state uncertainty", async () => {
    const fake = runner();
    const ctl = control({ cutover: vi.fn(async () => { throw new Error("control unavailable"); }) });
    const coordinator = new SubjectHashSecretRotationCoordinator(fake.runner, ctl, () => now);
    const planned = await plannedRun(coordinator);

    await expect(coordinator.run({ ...context, mode: "EXECUTE" }, [target], planned.plan, {
      approvalRef: "approval-1",
      operationId,
      planDigest: planned.plan.rehashPlanDigest,
      approvedAt: now,
      expiresAt: future,
    })).rejects.toMatchObject({ code: "ROTATION_STATE_UNCERTAIN" });
    expect(ctl.proveRetirement).not.toHaveBeenCalled();
  });

  it("rejects a non-integral target bound", async () => {
    const fake = runner();
    const ctl = control();
    await expect(new SubjectHashSecretRotationCoordinator(fake.runner, ctl, () => now).run({ ...context, maxTargets: 1.5 }, [target])).rejects.toMatchObject({ code: "ROTATION_INVALID_SCOPE" });
    expect(fake.run).not.toHaveBeenCalled();
  });
});
