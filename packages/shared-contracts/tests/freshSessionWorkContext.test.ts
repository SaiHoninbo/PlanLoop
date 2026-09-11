import { describe, expect, it } from "vitest";
import {
  createFreshSessionWorkContextReadback,
  parseFreshSessionWorkContextReadback,
  type FreshSessionWorkContextReadback,
} from "../src/freshSessionWorkContext.js";

const workspaceA = "11111111-1111-4111-8111-111111111111";
const workspaceB = "22222222-2222-4222-8222-222222222222";
const base = {
  kind: "planloop.fresh-session-work-context-resolution" as const,
  version: 1 as const,
  authority: "CLOUD_AUTHORITATIVE" as const,
  source: "CLOUD_CONTROL_PLANE" as const,
  observedAt: "2026-09-11T00:00:00.000Z",
  sessionId: null,
  repositoryId: null,
  projectRef: null,
  identityClassification: "NEW_ONLY" as const,
  workspaceScope: { completeness: "COMPLETE" as const, returnedCount: 1, truncated: false },
  workspaces: [{
    workspaceId: workspaceA,
    displayName: "PlanLoop",
    intentScope: { completeness: "COMPLETE" as const, returnedCount: 1, truncated: false },
    candidates: [{ intentId: "intent-a", revision: 1, state: "INTENT_READY" as const, goalLinked: false, updatedAt: "2026-09-11T00:00:00.000Z" }],
  }],
  resolution: "AUTO_BOUND" as const,
  selected: { workspaceId: workspaceA, intentId: "intent-a" },
  workspaceId: workspaceA,
  selectedIntentId: "intent-a",
  executionAuthorized: false as const,
};

function readback(overrides: Partial<Omit<FreshSessionWorkContextReadback, "contentDigest">> = {}) {
  return createFreshSessionWorkContextReadback({ ...base, ...overrides });
}

describe("fresh session WorkContext contract", () => {
  it("round-trips a complete deterministic single WorkContext", () => {
    const value = readback();
    expect(parseFreshSessionWorkContextReadback(value)).toEqual(value);
    expect(value.executionAuthorized).toBe(false);
  });

  it("represents zero Workspace without implying organizational first use", () => {
    const value = readback({ workspaceScope: { completeness: "COMPLETE", returnedCount: 0, truncated: false }, workspaces: [], resolution: "FIRST_USE_ZERO_WORKSPACE", selected: null, workspaceId: null, selectedIntentId: null });
    expect(value.resolution).toBe("FIRST_USE_ZERO_WORKSPACE");
    expect(value.workspaces).toHaveLength(0);
  });

  it("preserves identity conflict and rejects an authority-escalating payload", () => {
    const value = readback({ identityClassification: "SAME_USER_DUAL_MATCH", resolution: "CONFLICT", selected: null, workspaceId: null, selectedIntentId: null });
    expect(value.resolution).toBe("CONFLICT");
    expect(() => parseFreshSessionWorkContextReadback({ ...value, executionAuthorized: true })).toThrow(/authorize execution/i);
  });

  it("rejects truncated scopes from AUTO_BOUND and keeps candidates bounded", () => {
    const value = readback({ workspaceScope: { completeness: "PARTIAL", returnedCount: 1, truncated: true }, resolution: "NOT_PROVEN", selected: null, workspaceId: null, selectedIntentId: null });
    expect(value.resolution).toBe("NOT_PROVEN");
    expect(() => parseFreshSessionWorkContextReadback({ ...value, resolution: "AUTO_BOUND", selected: base.selected, workspaceId: workspaceA, selectedIntentId: "intent-a" })).toThrow(/AUTO_BOUND/i);
    expect(workspaceB).toHaveLength(36);
  });

  it("rejects unknown fields and digest tampering", () => {
    const value = readback();
    expect(() => parseFreshSessionWorkContextReadback({ ...value, unknown: true })).toThrow(/unknown field/i);
    expect(() => parseFreshSessionWorkContextReadback({ ...value, contentDigest: "0".repeat(64) })).toThrow(/digest/i);
  });
});
