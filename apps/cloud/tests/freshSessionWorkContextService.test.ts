import { describe, expect, it } from "vitest";
import type { ControlPlaneStore, ControlSessionRecord } from "../src/controlPlaneService.js";
import { readFreshSessionWorkContext } from "../src/freshSessionWorkContextService.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const sessionId = "33333333-3333-4333-8333-333333333333";
const deviceId = "44444444-4444-4444-8444-444444444444";
const repositoryId = "55555555-5555-4555-8555-555555555555";
const intentId = "intent-aaaaaaaa";

function session(projectRef: string | null = null): ControlSessionRecord {
  return { id: sessionId, organizationId, workspaceId, deviceId, membershipId: null, projectRef, repositoryId, activeGoalRef: "provider-goal", authorityRevision: 3, status: "ACTIVE", createdByUserId: null, closedAt: null };
}

function dependencies(options: { projectRef?: string | null; rows?: any[]; workspace?: any } = {}) {
  const current = session(options.projectRef ?? null);
  const store = { getSession: async () => current } as unknown as ControlPlaneStore;
  const prisma = {
    workspace: { findUnique: async () => options.workspace ?? { id: workspaceId, organizationId, displayName: "PlanLoop", active: true } },
    engineeringIntent: { findMany: async () => options.rows ?? [{ id: intentId, currentRevision: 2, currentState: "INTENT_READY", goalId: null, updatedAt: new Date("2026-09-20T00:00:00.000Z") }] },
  } as any;
  return { controlPlaneStore: store, engineeringIntentPrisma: prisma };
}

describe("fresh Cloud session work-context projection", () => {
  it("auto-binds the sole Intent and remains execution-inert", async () => {
    const readback = await readFreshSessionWorkContext({ organizationId, workspaceId, sessionId, deviceId }, dependencies());
    expect(readback.resolution).toBe("AUTO_BOUND");
    expect(readback.selected).toEqual({ workspaceId, intentId });
    expect(readback.executionAuthorized).toBe(false);
    expect(readback.authority).toBe("CLOUD_AUTHORITATIVE");
  });

  it("uses an exact immutable projectRef when several Intents exist", async () => {
    const readback = await readFreshSessionWorkContext({ organizationId, workspaceId, sessionId, deviceId }, dependencies({ projectRef: "intent-bbbbbbbb", rows: [
      { id: intentId, currentRevision: 1, currentState: "INTENT_DRAFT", goalId: null, updatedAt: new Date("2026-09-19T00:00:00.000Z") },
      { id: "intent-bbbbbbbb", currentRevision: 4, currentState: "INTENT_READY", goalId: "66666666-6666-4666-8666-666666666666", updatedAt: new Date("2026-09-20T00:00:00.000Z") },
    ] }));
    expect(readback.resolution).toBe("AUTO_BOUND");
    expect(readback.selectedIntentId).toBe("intent-bbbbbbbb");
  });

  it("does not guess when multiple Intents have no session projectRef", async () => {
    const readback = await readFreshSessionWorkContext({ organizationId, workspaceId, sessionId, deviceId }, dependencies({ rows: [
      { id: intentId, currentRevision: 1, currentState: "INTENT_DRAFT", goalId: null, updatedAt: new Date() },
      { id: "intent-bbbbbbbb", currentRevision: 1, currentState: "NEEDS_HUMAN_DECISION", goalId: null, updatedAt: new Date() },
    ] }));
    expect(readback.resolution).toBe("AMBIGUOUS");
    expect(readback.selected).toBeNull();
  });

  it("returns first-use zero intent only for a proven empty Cloud scope", async () => {
    const readback = await readFreshSessionWorkContext({ organizationId, workspaceId, sessionId, deviceId }, dependencies({ rows: [] }));
    expect(readback.resolution).toBe("FIRST_USE_ZERO_INTENT");
    expect(readback.workspaces[0]?.candidates).toHaveLength(0);
  });

  it("fails closed for truncated or cross-organization workspace state", async () => {
    const rows = Array.from({ length: 33 }, (_, index) => ({ id: `intent-${String(index).padStart(2, "0")}`, currentRevision: 1, currentState: "INTENT_DRAFT", goalId: null, updatedAt: new Date() }));
    const partial = await readFreshSessionWorkContext({ organizationId, workspaceId, sessionId, deviceId }, dependencies({ rows }));
    expect(partial.resolution).toBe("NOT_PROVEN");
    await expect(readFreshSessionWorkContext({ organizationId, workspaceId, sessionId, deviceId }, dependencies({ workspace: { id: workspaceId, organizationId: "99999999-9999-4999-8999-999999999999", displayName: "wrong", active: true } }))).rejects.toMatchObject({ code: "WORK_CONTEXT_NOT_PROVEN" });
  });
});
