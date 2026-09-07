import { describe, expect, it } from "vitest";
import { getGoalVclt } from "../src/vcltService.js";

const ids = {
  organizationId: "11111111-1111-4111-8111-111111111111",
  workspaceId: "22222222-2222-4222-8222-222222222222",
  goalId: "33333333-3333-4333-8333-333333333333",
};

const t = (minute: number): string => `2026-09-07T00:${String(minute).padStart(2, "0")}:00.000Z`;

function prisma(custodyRows: any[] = [], includeDefaultAudit = true, auditRowsOverride: any[] = [], lifecycle: { closeout?: any; disposition?: any } = {}) {
  const rows = [
    { id: "audit-execution-start", action: "EXECUTION_STARTED", resourceId: ids.goalId, createdAt: new Date(t(3)), metadata: {} },
    { id: "audit-execution-end", action: "EXECUTION_COMPLETED", resourceId: ids.goalId, createdAt: new Date(t(10)), metadata: {} },
    { id: "audit-verifier-start", action: "VERIFIER_STARTED", resourceId: ids.goalId, createdAt: new Date(t(10)), metadata: {} },
    { id: "audit-verifier-end", action: "VERIFIER_PASSED", resourceId: ids.goalId, createdAt: new Date(t(14)), metadata: {} },
    { id: "audit-pm-start", action: "PM_ACCEPTANCE_STARTED", resourceId: ids.goalId, createdAt: new Date(t(15)), metadata: {} },
    { id: "audit-pm-end", action: "PM_ACCEPTED", resourceId: ids.goalId, createdAt: new Date(t(17)), metadata: { idempotencyKey: "pm-once" } },
    { id: "audit-unrelated", action: "EXECUTION_STARTED", resourceId: "different-goal", createdAt: new Date(t(1)), metadata: {} },
  ];
  const tx: any = {
    goal: { findUnique: async () => ({ id: ids.goalId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, createdAt: new Date(t(0)) }) },
    goalRepoBinding: { findMany: async () => [{ id: "binding-1", goalId: ids.goalId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, boundAt: new Date(t(3)) }] },
    auditEvent: { findMany: async () => includeDefaultAudit ? rows : auditRowsOverride },
    goalLifecycleCloseout: { findFirst: async () => lifecycle.closeout ?? null },
    goalLifecycleDisposition: { findFirst: async () => lifecycle.disposition ?? null },
    goalGitCustodyRevision: { findMany: async () => custodyRows },
  };
  return { $transaction: async (callback: (value: any) => unknown) => callback(tx) } as any;
}

describe("Cloud VCLT PM readback", () => {
  it("derives from existing Goal, binding, and AuditEvent facts without writes", async () => {
    const result = await getGoalVclt(prisma(), ids.goalId, ids.workspaceId);
    expect(result).toMatchObject({
      contractVersion: "VCLT_PM_READBACK_V1",
      authority: "CLOUD_AUTHORITATIVE",
      source: "cloud_control_plane",
      goalId: ids.goalId,
      acceptanceAuthority: "PM_ONLY_OUTSIDE_READBACK",
    });
    expect(result.vclt.totalMs).toBe(17 * 60_000);
    expect(result.vclt.stages.find(stage => stage.stage === "ADMISSION_CONTEXT")).toMatchObject({ durationMs: 3 * 60_000, classification: "DERIVED", provenance: "PROVEN" });
    expect(result.vclt.stages.find(stage => stage.stage === "EXECUTION")?.durationMs).toBe(7 * 60_000);
    expect(result.vclt.stages.find(stage => stage.stage === "PM_ACCEPTANCE")?.durationMs).toBe(2 * 60_000);
    expect(result.vclt.unavailableStages).toContain("TEST_BUILD");
    expect(result.vclt.unavailableStages).toContain("CLOSEOUT_TRANSITION");
    expect(result.vclt.readbackDigest).toMatch(/^[a-f0-9]{64}$/);
  });

  it("fails closed for a goal outside the requested workspace", async () => {
    await expect(getGoalVclt(prisma(), ids.goalId, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")).rejects.toMatchObject({ code: "GOAL_NOT_FOUND" });
  });

  it("uses durable GoalGitCustody proof timestamps for verifier and PM stage ends", async () => {
    const result = await getGoalVclt(prisma([
      { id: "custody-verifier", observedAt: new Date(t(12)), evaluation: { proofs: { verifier: "PASS", pmAcceptance: "ABSENT" } } },
      { id: "custody-pm", observedAt: new Date(t(15)), evaluation: { proofs: { verifier: "ABSENT", pmAcceptance: "VALID" } } },
    ], false, [
      { id: "audit-verifier-start", action: "VERIFIER_STARTED", resourceId: ids.goalId, createdAt: new Date(t(10)), metadata: {} },
      { id: "audit-pm-start", action: "PM_ACCEPTANCE_STARTED", resourceId: ids.goalId, createdAt: new Date(t(13)), metadata: {} },
    ]), ids.goalId, ids.workspaceId);
    expect(result.vclt.stages.find(stage => stage.stage === "INDEPENDENT_VERIFICATION")?.sourceRefs).toContain("GOAL_GIT_CUSTODY");
    expect(result.vclt.stages.find(stage => stage.stage === "PM_ACCEPTANCE")?.sourceRefs).toContain("GOAL_GIT_CUSTODY");
  });

  it("does not publish a VCLT total when PM acceptance is missing", async () => {
    const result = await getGoalVclt(prisma([], false, [
      { id: "audit-verifier-start", action: "VERIFIER_STARTED", resourceId: ids.goalId, createdAt: new Date(t(10)), metadata: {} },
      { id: "audit-verifier-end", action: "VERIFIER_PASSED", resourceId: ids.goalId, createdAt: new Date(t(14)), metadata: {} },
    ]), ids.goalId, ids.workspaceId);
    expect(result.vclt.stages.find(stage => stage.stage === "INDEPENDENT_VERIFICATION")?.durationMs).toBe(4 * 60_000);
    expect(result.vclt.totalMs).toBeNull();
    expect(result.vclt.verifiedCapabilityAt).toBeNull();
  });

  it("derives closeout latency from the existing disposition terminalAt and closeout createdAt", async () => {
    const result = await getGoalVclt(prisma([], true, [], {
      disposition: { id: "disposition-1", terminalAt: new Date(t(18)) },
      closeout: { id: "closeout-1", createdAt: new Date(t(20)) },
    }), ids.goalId, ids.workspaceId);
    expect(result.vclt.stages.find(stage => stage.stage === "CLOSEOUT_TRANSITION")).toMatchObject({ durationMs: 2 * 60_000, provenance: "PROVEN" });
    expect(result.vclt.totalMs).toBe(17 * 60_000);
    expect(result.vclt.verifiedCapabilityAt).toBe(t(17));
  });
});
