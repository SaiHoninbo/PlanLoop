import { describe, expect, it } from "vitest";
import { evaluateFreshSessionWorkContext, resolveFreshSessionWorkContext } from "../src/freshSessionWorkContextService.js";
import type { FreshSessionWorkspaceCandidate } from "@planloop/shared-contracts";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceA = "22222222-2222-4222-8222-222222222222";
const workspaceB = "33333333-3333-4333-8333-333333333333";
const intentA = { intentId: "intent-a", revision: 1, state: "INTENT_READY" as const, goalLinked: false, updatedAt: "2026-09-11T00:00:00.000Z" };
const intentB = { intentId: "intent-b", revision: 2, state: "INTENT_DRAFT" as const, goalLinked: true, updatedAt: "2026-09-10T00:00:00.000Z" };

function workspace(workspaceId: string, candidates: FreshSessionWorkspaceCandidate["candidates"]): FreshSessionWorkspaceCandidate {
  return { workspaceId, displayName: "PlanLoop", intentScope: { completeness: "COMPLETE", returnedCount: candidates.length, truncated: false }, candidates };
}

function evaluate(workspaces: readonly FreshSessionWorkspaceCandidate[], overrides: Record<string, unknown> = {}) {
  return evaluateFreshSessionWorkContext({ organizationId, sessionId: null, repositoryId: null, projectRef: null, identityClassification: "NEW_ONLY", workspaceScope: { completeness: "COMPLETE", returnedCount: workspaces.length, truncated: false }, workspaces, ...overrides } as any);
}

describe("fresh-session WorkContext resolver", () => {
  it.each(["NONE", "NEW_ONLY", "OLD_ONLY"] as const)("keeps identity status %s while resolving", (identityClassification) => {
    const result = evaluateFreshSessionWorkContext({ organizationId, sessionId: null, repositoryId: null, projectRef: null, identityClassification, workspaceScope: { completeness: "COMPLETE", returnedCount: 1, truncated: false }, workspaces: [workspace(workspaceA, [intentA])] });
    expect(result.identityClassification).toBe(identityClassification);
    expect(result.resolution).toBe("AUTO_BOUND");
  });

  it.each(["SAME_USER_DUAL_MATCH", "AMBIGUOUS"] as const)("maps identity %s to CONFLICT", (identityClassification) => {
    const result = evaluate([workspace(workspaceA, [intentA])], { identityClassification });
    expect(result.resolution).toBe("CONFLICT");
    expect(result.selected).toBeNull();
  });

  it("returns zero-workspace first-use only for complete empty discovery", () => {
    const result = evaluate([]);
    expect(result.resolution).toBe("FIRST_USE_ZERO_WORKSPACE");
    expect(result.executionAuthorized).toBe(false);
  });

  it("returns zero-intent when the single applicable Workspace is empty", () => {
    const result = evaluate([workspace(workspaceA, [])]);
    expect(result.resolution).toBe("FIRST_USE_ZERO_INTENT");
  });

  it("returns AMBIGUOUS for multiple contexts and never chooses by order", () => {
    const result = evaluate([workspace(workspaceA, [intentA]), workspace(workspaceB, [intentB])]);
    expect(result.resolution).toBe("AMBIGUOUS");
    expect(result.selected).toBeNull();
  });

  it("uses an exact projectRef and fails closed when it is stale", () => {
    expect(evaluate([workspace(workspaceA, [intentA]), workspace(workspaceB, [intentB])], { projectRef: "intent-b" })).toMatchObject({ resolution: "AUTO_BOUND", workspaceId: workspaceB, selectedIntentId: "intent-b" });
    expect(evaluate([workspace(workspaceA, [intentA])], { projectRef: "missing-intent" }).resolution).toBe("SESSION_PROJECT_REF_UNRESOLVED");
  });

  it("blocks automatic selection when Workspace or Intent scope is partial", () => {
    expect(evaluate([workspace(workspaceA, [intentA])], { workspaceScope: { completeness: "PARTIAL", returnedCount: 1, truncated: true } }).resolution).toBe("NOT_PROVEN");
    expect(evaluate([{ ...workspace(workspaceA, [intentA]), intentScope: { completeness: "PARTIAL", returnedCount: 1, truncated: true } }]).resolution).toBe("NOT_PROVEN");
  });

  it("discovers only active member Workspaces and bounded Intent rows", async () => {
    const prisma: any = {
      workspace: { findMany: async () => [{ id: workspaceA, displayName: "Workspace A" }] },
      engineeringIntent: { findMany: async () => [{ id: "intent-a", currentRevision: 3, currentState: "INTENT_READY", goalId: null, updatedAt: new Date("2026-09-11T00:00:00.000Z") }] },
    };
    const result = await resolveFreshSessionWorkContext(prisma, { organizationId, userId: "44444444-4444-4444-8444-444444444444", identityClassification: "NEW_ONLY", sessionId: null, repositoryId: null, projectRef: null });
    expect(result.resolution).toBe("AUTO_BOUND");
    expect(result.workspaces[0]?.candidates[0]).toMatchObject({ intentId: "intent-a", revision: 3 });
  });

  it("constrains discovery to an authoritative session Workspace when supplied", async () => {
    let workspaceQuery: any;
    const prisma: any = {
      workspace: { findMany: async (query: any) => { workspaceQuery = query; return [{ id: workspaceB, displayName: "Workspace B" }]; } },
      engineeringIntent: { findMany: async () => [] },
    };
    const result = await resolveFreshSessionWorkContext(prisma, { organizationId, userId: "44444444-4444-4444-8444-444444444444", identityClassification: "NEW_ONLY", workspaceId: workspaceB, sessionId: "44444444-4444-4444-8444-444444444444", repositoryId: null, projectRef: null });
    expect(workspaceQuery.where).toMatchObject({ id: workspaceB, organizationId, active: true });
    expect(result.resolution).toBe("FIRST_USE_ZERO_INTENT");
    expect(result.workspaces[0]?.workspaceId).toBe(workspaceB);
  });

  it("turns a bounded overfetch into NOT_PROVEN instead of false AUTO_BOUND", async () => {
    const prisma: any = {
      workspace: { findMany: async () => Array.from({ length: 33 }, (_, index) => ({ id: `${String(index + 1).padStart(8, "0")}-1111-4111-8111-111111111111`, displayName: `Workspace ${index}` })) },
      engineeringIntent: { findMany: async () => [] },
    };
    const result = await resolveFreshSessionWorkContext(prisma, { organizationId, userId: "44444444-4444-4444-8444-444444444444", identityClassification: "NEW_ONLY", sessionId: null, repositoryId: null, projectRef: null });
    expect(result.workspaceScope).toMatchObject({ completeness: "PARTIAL", truncated: true, returnedCount: 32 });
    expect(result.resolution).toBe("NOT_PROVEN");
  });
});
