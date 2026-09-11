import { describe, expect, it } from "vitest";
import { resolveFreshSessionWorkContextDiscovery } from "../src/engineeringIntentService.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceA = "22222222-2222-4222-8222-222222222222";
const workspaceB = "33333333-3333-4333-8333-333333333333";
const repositoryA = "44444444-4444-4444-8444-444444444444";
const repositoryB = "55555555-5555-4555-8555-555555555555";

function workspace(workspaceId: string, organization = organizationId) {
  return {
    organizationId: organization,
    workspaceId,
    membershipId: null,
    role: "workspace_member",
    status: "ACTIVE" as const,
  };
}

function row(id: string, updatedAt = new Date("2026-09-11T00:00:00.000Z")) {
  return {
    id,
    currentRevision: 1,
    currentState: "INTENT_DRAFT",
    goalId: null,
    updatedAt,
  };
}

function repository(repositoryId: string, workspaceId = workspaceA) {
  return { organizationId, workspaceId, repositoryId, canonicalAlias: repositoryId === repositoryA ? "planloop" : "other", displayName: repositoryId === repositoryA ? "PlanLoop" : "Other", status: "ACTIVE" as const };
}

function prisma(rows: unknown[], seen?: { args?: unknown }) {
  return {
    engineeringIntent: {
      findMany: async (args: unknown) => {
        if (seen) seen.args = args;
        return rows;
      },
    },
  } as any;
}

function input(overrides: Record<string, unknown> = {}) {
  return {
    organizationId,
    identityResolution: "NEW_ONLY" as const,
    workspaceCandidates: [workspace(workspaceA)],
    ...overrides,
  };
}

describe("fresh-session work-context discovery resolver", () => {
  it("returns a first-use, non-authoritative result without querying Intent", async () => {
    const seen: { args?: unknown } = {};
    const result = await resolveFreshSessionWorkContextDiscovery(
      prisma([row("intent-should-not-be-read")], seen),
      input({ identityResolution: "NONE", workspaceCandidates: [] }),
    );

    expect(result.identityResolution).toBe("NONE");
    expect(result.workspaceResolution).toBe("FIRST_USE_ZERO_WORKSPACE");
    expect(result.workspaceScopeCompleteness).toBe("NOT_PROVEN");
    expect(result.intentResolution).toBe("FIRST_USE_ZERO_INTENT");
    expect(result.intentScopeCompleteness).toBe("NOT_PROVEN");
    expect(result.executionAuthorized).toBe(false);
    expect(result.candidates).toEqual([]);
    expect(seen.args).toBeUndefined();
  });

  it("selects an explicitly requested workspace and exact project reference", async () => {
    const seen: { args?: any } = {};
    const result = await resolveFreshSessionWorkContextDiscovery(
      prisma([row("intent-1")], seen),
      input({
        workspaceCandidates: [workspace(workspaceA), workspace(workspaceB)],
        workspaceId: workspaceB,
        repositoryId: repositoryA,
        repositoryCandidates: [repository(repositoryA, workspaceB)],
        projectRef: "intent-1",
      }),
    );

    expect(result.workspaceResolution).toBe("EXPLICIT_WORKSPACE_SELECTED");
    expect(result.selectedWorkspaceId).toBe(workspaceB);
    expect(result.intentResolution).toBe("AUTO_BOUND_SINGLE_INTENT");
    expect(result.selectedIntentId).toBe("intent-1");
    expect(result.repositoryResolution).toBe("EXPLICIT_REPOSITORY_SELECTED");
    expect(result.selectedRepositoryId).toBe(repositoryA);
    expect(result.repositoryId).toBe(repositoryA);
    expect(seen.args).toMatchObject({
      where: {
        organizationId,
        workspaceId: workspaceB,
        id: "intent-1",
      },
      take: 33,
    });
  });

  it("does not guess when workspace selection is ambiguous or outside the candidate set", async () => {
    const seen: { args?: unknown } = {};
    const ambiguous = await resolveFreshSessionWorkContextDiscovery(
      prisma([row("intent-1")], seen),
      input({ workspaceCandidates: [workspace(workspaceA), workspace(workspaceB)] }),
    );
    expect(ambiguous.workspaceResolution).toBe("AMBIGUOUS_WORKSPACES");
    expect(ambiguous.selectedWorkspaceId).toBeNull();
    expect(ambiguous.intentScopeCompleteness).toBe("NOT_PROVEN");
    expect(seen.args).toBeUndefined();

    const unresolved = await resolveFreshSessionWorkContextDiscovery(
      prisma([row("intent-1")]),
      input({ workspaceId: "44444444-4444-4444-8444-444444444444" }),
    );
    expect(unresolved.workspaceResolution).toBe("WORKSPACE_SELECTION_UNRESOLVED");
    expect(unresolved.workspaceScopeCompleteness).toBe("COMPLETE");
    expect(unresolved.conflicts).toContain("WORKSPACE_SELECTION_REQUIRED");
    expect(unresolved.executionAuthorized).toBe(false);
  });

  it("marks bounded Intent projection partial instead of treating 33 rows as unique", async () => {
    const result = await resolveFreshSessionWorkContextDiscovery(
      prisma(Array.from({ length: 33 }, (_, index) => row(`intent-${index + 1}`))),
      input(),
    );

    expect(result.intentResolution).toBe("AMBIGUOUS_INTENTS");
    expect(result.selectedIntentId).toBeNull();
    expect(result.candidates).toHaveLength(32);
    expect(result.intentScopeCompleteness).toBe("PARTIAL");
    expect(result.conflicts).toContain("SCOPE_INCOMPLETE");
  });

  it("does not auto-bind a workspace when the bounded workspace scope is truncated", async () => {
    const result = await resolveFreshSessionWorkContextDiscovery(
      prisma([]),
      input({ workspaceCandidates: [workspace(workspaceA)], workspaceCandidatesTruncated: true }),
    );

    expect(result.workspaceResolution).toBe("WORKSPACE_SELECTION_UNRESOLVED");
    expect(result.selectedWorkspaceId).toBeNull();
    expect(result.workspaceScopeCompleteness).toBe("PARTIAL");
    expect(result.intentScopeCompleteness).toBe("NOT_PROVEN");
    expect(result.conflicts).toEqual(expect.arrayContaining(["WORKSPACE_SELECTION_REQUIRED", "SCOPE_INCOMPLETE"]));
  });

  it("resolves repository candidates independently and never guesses an ambiguous repository", async () => {
    const single = await resolveFreshSessionWorkContextDiscovery(
      prisma([]),
      input({ repositoryCandidates: [repository(repositoryA)] }),
    );
    expect(single.repositoryResolution).toBe("AUTO_BOUND_SINGLE_REPOSITORY");
    expect(single.selectedRepositoryId).toBe(repositoryA);

    const seen: { args?: unknown } = {};
    const ambiguous = await resolveFreshSessionWorkContextDiscovery(
      prisma([row("must-not-be-read")], seen),
      input({ repositoryCandidates: [repository(repositoryA), repository(repositoryB)] }),
    );
    expect(ambiguous.repositoryResolution).toBe("AMBIGUOUS_REPOSITORIES");
    expect(ambiguous.selectedRepositoryId).toBeNull();
    expect(ambiguous.conflicts).toContain("REPOSITORY_AMBIGUOUS");
    expect(ambiguous.intentResolution).toBe("REPOSITORY_SELECTION_UNRESOLVED");
    expect(ambiguous.intentScopeCompleteness).toBe("NOT_PROVEN");
    expect(seen.args).toBeUndefined();
  });

  it("does not expose repository or Intent candidates before workspace selection", async () => {
    await expect(resolveFreshSessionWorkContextDiscovery(
      prisma([]),
      input({
        workspaceCandidates: [workspace(workspaceA), workspace(workspaceB)],
        repositoryCandidates: [repository(repositoryA, workspaceA)],
      }),
    )).rejects.toMatchObject({ code: "REPOSITORY_CANDIDATE_SCOPE_INVALID" });
  });

  it("does not claim an Intent scope while an explicit repository selection is unresolved", async () => {
    const seen: { args?: unknown } = {};
    const result = await resolveFreshSessionWorkContextDiscovery(
      prisma([row("must-not-be-read")], seen),
      input({ repositoryId: repositoryA, repositoryCandidates: [] }),
    );
    expect(result.repositoryResolution).toBe("REPOSITORY_SELECTION_UNRESOLVED");
    expect(result.repositoryId).toBeNull();
    expect(result.intentResolution).toBe("REPOSITORY_SELECTION_UNRESOLVED");
    expect(result.intentScopeCompleteness).toBe("NOT_PROVEN");
    expect(seen.args).toBeUndefined();
  });

  it("fails closed for invalid workspace scope and unresolved project references", async () => {
    await expect(resolveFreshSessionWorkContextDiscovery(
      prisma([]),
      input({ workspaceCandidates: [workspace(workspaceA, workspaceB)] }),
    )).rejects.toMatchObject({ code: "WORKSPACE_CANDIDATE_SCOPE_INVALID" });

    const unresolved = await resolveFreshSessionWorkContextDiscovery(
      prisma([]),
      input({ projectRef: "missing-intent" }),
    );
    expect(unresolved.intentResolution).toBe("SESSION_PROJECT_REF_UNRESOLVED");
    expect(unresolved.selectedIntentId).toBeNull();
    expect(unresolved.conflicts).toContain("PROJECT_REF_UNRESOLVED");
    expect(unresolved.executionAuthorized).toBe(false);
  });

  it("rejects workspace data when the identity match is ambiguous", async () => {
    const seen: { args?: unknown } = {};
    await expect(resolveFreshSessionWorkContextDiscovery(
      prisma([row("intent-should-not-be-read")], seen),
      input({ identityResolution: "SAME_USER_DUAL_MATCH" }),
    )).rejects.toMatchObject({ code: "IDENTITY_WORKSPACE_SCOPE_INVALID" });
    expect(seen.args).toBeUndefined();

    const result = await resolveFreshSessionWorkContextDiscovery(
      prisma([row("intent-should-not-be-read")], seen),
      input({ identityResolution: "SAME_USER_DUAL_MATCH", workspaceCandidates: [] }),
    );
    expect(result.workspaceResolution).toBe("FIRST_USE_ZERO_WORKSPACE");
    expect(result.workspaceScopeCompleteness).toBe("NOT_PROVEN");
    expect(result.intentScopeCompleteness).toBe("NOT_PROVEN");
    expect(result.conflicts).toContain("SAME_USER_DUAL_MATCH");
    expect(result.intentResolution).toBe("FIRST_USE_ZERO_INTENT");
    expect(seen.args).toBeUndefined();
  });
});
