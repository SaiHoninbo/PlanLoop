import { describe, expect, it } from "vitest";
import {
  createFreshSessionWorkContextDiscoveryReadback,
  parseFreshSessionWorkContextDiscoveryReadback,
} from "../src/freshSessionWorkContextDiscovery.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const repositoryId = "44444444-4444-4444-8444-444444444444";

function workspace(id = workspaceId) {
  return { organizationId, workspaceId: id, membershipId: null, role: "workspace_member", status: "ACTIVE" as const };
}

function intent(intentId: string, goalId: string | null = null) {
  return { intentId, revision: 1, state: "INTENT_DRAFT" as const, goalLinked: goalId !== null, goalId, updatedAt: "2026-09-11T00:00:00.000Z" };
}

function repository(id = repositoryId) {
  return { organizationId, workspaceId, repositoryId: id, canonicalAlias: "planloop", displayName: "PlanLoop", status: "ACTIVE" as const };
}

function readback(overrides: Partial<Parameters<typeof createFreshSessionWorkContextDiscoveryReadback>[0]> = {}) {
  return createFreshSessionWorkContextDiscoveryReadback({
    kind: "planloop.fresh-session-work-context-discovery",
    version: 1,
    authority: "CLOUD_AUTHORITATIVE",
    source: "CLOUD_CONTROL_PLANE",
    observedAt: "2026-09-11T00:00:00.000Z",
    identityResolution: "NEW_ONLY",
    workspaceResolution: "FIRST_USE_ZERO_WORKSPACE",
    workspaceCandidates: [],
    selectedWorkspaceId: null,
    workspaceScopeCompleteness: "COMPLETE",
    repositoryResolution: "FIRST_USE_ZERO_REPOSITORY",
    repositoryCandidates: [],
    selectedRepositoryId: null,
    repositoryScopeCompleteness: "NOT_PROVEN",
    repositoryId: null,
    intentResolution: "FIRST_USE_ZERO_INTENT",
    candidates: [],
    selectedIntentId: null,
    intentScopeCompleteness: "NOT_PROVEN",
    conflicts: [],
    executionAuthorized: false,
    ...overrides,
  });
}

describe("fresh-session discovery contract", () => {
  it("round-trips zero, single, and ambiguous workspace/Intent states", () => {
    expect(readback().workspaceResolution).toBe("FIRST_USE_ZERO_WORKSPACE");
    const single = readback({
      workspaceCandidates: [workspace()],
      workspaceResolution: "AUTO_BOUND_SINGLE_WORKSPACE",
      selectedWorkspaceId: workspaceId,
      intentResolution: "AUTO_BOUND_SINGLE_INTENT",
      candidates: [intent("intent-1")],
      selectedIntentId: "intent-1",
      intentScopeCompleteness: "COMPLETE",
    });
    expect(parseFreshSessionWorkContextDiscoveryReadback(single).selectedIntentId).toBe("intent-1");
    const ambiguous = readback({
      workspaceCandidates: [workspace(), workspace("33333333-3333-4333-8333-333333333333")],
      workspaceResolution: "AMBIGUOUS_WORKSPACES",
      conflicts: ["WORKSPACE_AMBIGUOUS"],
    });
    expect(parseFreshSessionWorkContextDiscoveryReadback(ambiguous).workspaceResolution).toBe("AMBIGUOUS_WORKSPACES");
  });

  it("rejects authority escalation and tampered content", () => {
    const valid = readback();
    expect(() => parseFreshSessionWorkContextDiscoveryReadback({ ...valid, executionAuthorized: true })).toThrow(/authorize/);
    expect(() => parseFreshSessionWorkContextDiscoveryReadback({ ...valid, contentDigest: "a".repeat(64) })).toThrow(/Digest|digest/);
  });

  it("rejects contradictory selected workspace and candidate scope", () => {
    expect(() => readback({
      workspaceCandidates: [workspace(), workspace("33333333-3333-4333-8333-333333333333")],
      workspaceResolution: "AMBIGUOUS_WORKSPACES",
      selectedWorkspaceId: workspaceId,
    })).toThrow(/workspace selection/i);
  });

  it("rejects workspace candidates attached to an ambiguous identity", () => {
    expect(() => readback({
      identityResolution: "AMBIGUOUS",
      workspaceResolution: "AUTO_BOUND_SINGLE_WORKSPACE",
      workspaceCandidates: [workspace()],
      selectedWorkspaceId: workspaceId,
    })).toThrow(/ambiguous identity/i);
  });

  it("does not claim complete workspace scope when identity resolution is absent", () => {
    expect(() => readback({
      identityResolution: "NONE",
      workspaceScopeCompleteness: "COMPLETE",
    })).toThrow(/complete workspace scope/i);
  });

  it("requires explicit and unresolved workspace resolutions to agree with selection", () => {
    expect(() => readback({
      workspaceResolution: "EXPLICIT_WORKSPACE_SELECTED",
      workspaceCandidates: [workspace()],
      selectedWorkspaceId: null,
    })).toThrow(/explicit workspace/i);
    expect(() => readback({
      workspaceResolution: "EXPLICIT_WORKSPACE_SELECTED",
      workspaceCandidates: [workspace()],
      selectedWorkspaceId: "33333333-3333-4333-8333-333333333333",
    })).toThrow(/explicit workspace/i);
    expect(() => readback({
      workspaceResolution: "WORKSPACE_SELECTION_UNRESOLVED",
      workspaceCandidates: [workspace()],
      selectedWorkspaceId: workspaceId,
    })).toThrow(/unresolved workspace/i);
  });

  it("rejects duplicate workspace candidates", () => {
    expect(() => readback({
      workspaceResolution: "AMBIGUOUS_WORKSPACES",
      workspaceCandidates: [workspace(), workspace()],
      conflicts: ["WORKSPACE_AMBIGUOUS"],
    })).toThrow(/duplicated/i);
  });

  it("rejects duplicate Intent candidates and incomplete automatic binding", () => {
    expect(() => readback({
      intentResolution: "AMBIGUOUS_INTENTS",
      candidates: [intent("intent-1"), intent("intent-1")],
      intentScopeCompleteness: "COMPLETE",
    })).toThrow(/duplicated/i);
    expect(() => readback({
      workspaceCandidates: [workspace()],
      workspaceResolution: "AUTO_BOUND_SINGLE_WORKSPACE",
      selectedWorkspaceId: workspaceId,
      intentResolution: "AUTO_BOUND_SINGLE_INTENT",
      candidates: [intent("intent-1")],
      selectedIntentId: "intent-1",
      intentScopeCompleteness: "PARTIAL",
    })).toThrow(/complete Intent scope/i);
    expect(() => readback({
      intentResolution: "AMBIGUOUS_INTENTS",
      candidates: [intent("intent-1"), intent("intent-2")],
      intentScopeCompleteness: "NOT_PROVEN",
    })).toThrow(/proven or partial Intent scope/i);
    expect(() => readback({
      workspaceCandidates: [workspace()],
      workspaceResolution: "AUTO_BOUND_SINGLE_WORKSPACE",
      selectedWorkspaceId: workspaceId,
      workspaceScopeCompleteness: "PARTIAL",
    })).toThrow(/complete workspace scope/i);
    expect(() => readback({
      workspaceResolution: "AMBIGUOUS_WORKSPACES",
      workspaceCandidates: [workspace(), workspace("33333333-3333-4333-8333-333333333333")],
      workspaceScopeCompleteness: "COMPLETE",
      intentResolution: "FIRST_USE_ZERO_INTENT",
      intentScopeCompleteness: "COMPLETE",
    })).toThrow(/selected workspace/i);
  });

  it("round-trips explicit repository selection and rejects contradictory identity", () => {
    const selected = readback({
      workspaceCandidates: [workspace()],
      workspaceResolution: "AUTO_BOUND_SINGLE_WORKSPACE",
      selectedWorkspaceId: workspaceId,
      repositoryResolution: "EXPLICIT_REPOSITORY_SELECTED",
      repositoryCandidates: [repository()],
      selectedRepositoryId: repositoryId,
      repositoryScopeCompleteness: "COMPLETE",
      repositoryId,
    });
    expect(selected.selectedRepositoryId).toBe(repositoryId);
    expect(() => readback({
      workspaceCandidates: [workspace()],
      workspaceResolution: "AUTO_BOUND_SINGLE_WORKSPACE",
      selectedWorkspaceId: workspaceId,
      repositoryResolution: "EXPLICIT_REPOSITORY_SELECTED",
      repositoryCandidates: [repository()],
      selectedRepositoryId: repositoryId,
      repositoryScopeCompleteness: "COMPLETE",
      repositoryId: "55555555-5555-4555-8555-555555555555",
    })).toThrow(/repositoryId must match/i);
    expect(() => readback({
      workspaceCandidates: [workspace()],
      workspaceResolution: "AUTO_BOUND_SINGLE_WORKSPACE",
      selectedWorkspaceId: workspaceId,
      repositoryResolution: "REPOSITORY_SELECTION_UNRESOLVED",
      repositoryCandidates: [],
      repositoryId,
    })).toThrow(/requires a selectedRepositoryId/i);
  });

  it("rejects repository candidates exposed for an unresolved identity", () => {
    expect(() => readback({
      identityResolution: "AMBIGUOUS",
      repositoryResolution: "AMBIGUOUS_REPOSITORIES",
      repositoryCandidates: [repository(), repository("55555555-5555-4555-8555-555555555555")],
    })).toThrow(/ambiguous identity/i);
  });

  it("does not permit Intent candidates while repository selection is ambiguous", () => {
    const result = readback({
      workspaceCandidates: [workspace()],
      workspaceResolution: "AUTO_BOUND_SINGLE_WORKSPACE",
      selectedWorkspaceId: workspaceId,
      repositoryResolution: "AMBIGUOUS_REPOSITORIES",
      repositoryCandidates: [repository(), { ...repository("55555555-5555-4555-8555-555555555555"), canonicalAlias: "other", displayName: "Other" }],
      repositoryScopeCompleteness: "COMPLETE",
      intentResolution: "REPOSITORY_SELECTION_UNRESOLVED",
      candidates: [],
      intentScopeCompleteness: "NOT_PROVEN",
      conflicts: ["REPOSITORY_AMBIGUOUS"],
    });
    expect(parseFreshSessionWorkContextDiscoveryReadback(result).intentResolution).toBe("REPOSITORY_SELECTION_UNRESOLVED");
  });

  it("rejects Repo and Intent candidates until a workspace is selected", () => {
    expect(() => readback({
      workspaceResolution: "AMBIGUOUS_WORKSPACES",
      workspaceCandidates: [workspace(), workspace("33333333-3333-4333-8333-333333333333")],
      repositoryResolution: "REPOSITORY_SELECTION_UNRESOLVED",
      repositoryCandidates: [repository()],
      repositoryScopeCompleteness: "NOT_PROVEN",
    })).toThrow(/repository candidates require a selected workspace/i);

    expect(() => readback({
      workspaceResolution: "AMBIGUOUS_WORKSPACES",
      workspaceCandidates: [workspace(), workspace("33333333-3333-4333-8333-333333333333")],
      intentResolution: "AMBIGUOUS_INTENTS",
      candidates: [intent("intent-1"), intent("intent-2")],
      intentScopeCompleteness: "PARTIAL",
    })).toThrow(/Intent candidates require a selected workspace/i);
  });
});
