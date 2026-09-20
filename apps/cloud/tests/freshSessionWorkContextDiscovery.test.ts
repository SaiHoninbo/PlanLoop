import { describe, expect, it } from "vitest";
import { createFreshSessionDiscoveryResolvers, resolveFreshSessionWorkContextDiscovery } from "../src/freshSessionWorkContextDiscoveryService.js";
import { deriveSubjectHash } from "../src/subjectIdentity.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const repositoryId = "33333333-3333-4333-8333-333333333333";

const workspace = { organizationId, workspaceId, membershipId: "44444444-4444-4444-8444-444444444444", role: "workspace_member", status: "ACTIVE" as const, displayName: "PlanLoop" };
const repository = { organizationId, workspaceId, repositoryId, canonicalAlias: "planloop", displayName: "PlanLoop", status: "ACTIVE" as const };

function prisma(rows: unknown[]) {
  return { engineeringIntent: { findMany: async () => rows } } as any;
}

describe("pre-ControlSession fresh-session discovery", () => {
  it("resolves the authenticated active membership and assigned canonical repository without mutation", async () => {
    const userId = "77777777-7777-4777-8777-777777777777";
    const membershipId = "44444444-4444-4444-8444-444444444444";
    const secret = "fresh-session-discovery-test-secret-32-bytes";
    const subject = "subject-1";
    const issuer = "https://issuer.example";
    const subjectHash = deriveSubjectHash(issuer, subject, secret);
    const db = {
      user: {
        findMany: async () => [{ id: userId, subjectHash }],
        findUnique: async () => ({ id: userId, active: true }),
      },
      membership: {
        findMany: async () => [{ id: membershipId, role: "workspace_member", workspaceId, workspace: { organizationId, displayName: "PlanLoop", active: true } }],
        findFirst: async () => ({ id: membershipId }),
      },
      membershipRepositoryAssignment: {
        findMany: async () => [{ repositoryId, repository: { id: repositoryId, organizationId, workspaceId, displayName: "PlanLoop", status: "ACTIVE", repositoryAliases: [{ alias: "planloop", normalizedAlias: "planloop" }] } }],
      },
    } as any;
    const resolvers = createFreshSessionDiscoveryResolvers({ prisma: db, subjectHashSecret: secret });
    const identity = {
      subject,
      normalizedIssuer: issuer,
      organizationId,
      providerBindingId: "provider-1",
      tenantClaimValue: null,
      claims: {},
    } as any;
    const workspaces = await resolvers.resolveFreshSessionWorkspaces(identity);
    expect(workspaces.identityResolution).toBe("NEW_ONLY");
    expect(workspaces.workspaces).toEqual([workspace]);
    const repositories = await resolvers.resolveFreshSessionRepositories(identity, workspaceId);
    expect(repositories.repositories).toEqual([repository]);
  });

  it("resolves a Native identity through real Prisma-shaped rows and preserves explicit zero-to-one Genesis", async () => {
    const nativeUserId = "77777777-7777-4777-8777-777777777777";
    const nativeMembershipId = "44444444-4444-4444-8444-444444444444";
    const db = {
      user: {
        findUnique: async () => ({ id: nativeUserId, active: true }),
        findMany: async () => [],
      },
      membership: {
        findMany: async () => [{ id: nativeMembershipId, role: "workspace_owner", workspaceId, workspace: { organizationId, displayName: "PlanLoop", active: true } }],
        findFirst: async () => ({ id: nativeMembershipId }),
      },
      membershipRepositoryAssignment: {
        findMany: async () => [],
      },
      engineeringIntent: {
        findMany: async () => [],
      },
    } as any;
    const resolvers = createFreshSessionDiscoveryResolvers({ prisma: db, subjectHashSecret: "unused-native-subject-hash-secret-32" });
    const identity = {
      subject: `planloop-native-user:${nativeUserId}`,
      normalizedIssuer: "https://planloop.example",
      organizationId,
      providerBindingId: "planloop-native-human",
      tenantClaimValue: null,
      claims: {
        pl_identity_authority: "PLANLOOP_NATIVE",
        pl_org: organizationId,
        pl_user: nativeUserId,
        pl_membership: nativeMembershipId,
      },
    } as any;
    const workspaces = await resolvers.resolveFreshSessionWorkspaces(identity);
    expect(workspaces.identityResolution).toBe("NEW_ONLY");
    expect(workspaces.workspaces).toEqual([{ ...workspace, membershipId: nativeMembershipId, role: "workspace_owner" }]);
    const repositories = await resolvers.resolveFreshSessionRepositories(identity, workspaceId);
    expect(repositories.repositories).toEqual([]);
    const readback = await resolveFreshSessionWorkContextDiscovery(db, {
      organizationId,
      identityResolution: workspaces.identityResolution,
      workspaceCandidates: workspaces.workspaces,
      repositoryCandidates: repositories.repositories,
    });
    expect(readback.intentResolution).toBe("FIRST_USE_ZERO_INTENT");
    expect(readback.selectedIntentId).toBeNull();
    expect(readback.executionAuthorized).toBe(false);
  });

  it("fails closed on malformed Native claims instead of falling back to subject-hash identity", async () => {
    let legacyLookupCount = 0;
    const db = {
      user: {
        findUnique: async () => ({ id: "77777777-7777-4777-8777-777777777777", active: true }),
        findMany: async () => { legacyLookupCount += 1; return []; },
      },
      membership: { findMany: async () => [] },
    } as any;
    const resolvers = createFreshSessionDiscoveryResolvers({ prisma: db, subjectHashSecret: "unused-native-subject-hash-secret-32" });
    const identity = {
      subject: "planloop-native-user:77777777-7777-4777-8777-777777777777",
      normalizedIssuer: "https://planloop.example",
      organizationId,
      providerBindingId: "planloop-native-human",
      tenantClaimValue: null,
      claims: {
        pl_identity_authority: "PLANLOOP_NATIVE",
        pl_org: "wrong-organization",
        pl_user: "77777777-7777-4777-8777-777777777777",
        pl_membership: "44444444-4444-4444-8444-444444444444",
      },
    } as any;
    await expect(resolvers.resolveFreshSessionWorkspaces(identity)).resolves.toEqual({ identityResolution: "NONE", userId: null, workspaces: [], truncated: false });
    expect(legacyLookupCount).toBe(0);
  });

  it("projects one existing workspace/repository/Intent without authorizing execution", async () => {
    const result = await resolveFreshSessionWorkContextDiscovery(prisma([{ id: "intent-1", currentRevision: 2, currentState: "INTENT_READY", goalId: null, updatedAt: new Date("2026-09-20T00:00:00.000Z") }]), {
      organizationId,
      identityResolution: "NEW_ONLY",
      workspaceCandidates: [workspace],
      repositoryCandidates: [repository],
    });
    expect(result.workspaceResolution).toBe("AUTO_BOUND_SINGLE_WORKSPACE");
    expect(result.repositoryResolution).toBe("AUTO_BOUND_SINGLE_REPOSITORY");
    expect(result.intentResolution).toBe("AUTO_BOUND_SINGLE_INTENT");
    expect(result.selectedWorkspaceId).toBe(workspaceId);
    expect(result.selectedRepositoryId).toBe(repositoryId);
    expect(result.selectedIntentId).toBe("intent-1");
    expect(result.executionAuthorized).toBe(false);
  });

  it("fails closed on ambiguous workspace scope and does not query Intent rows", async () => {
    let queried = false;
    const persistence = { engineeringIntent: { findMany: async () => { queried = true; return []; } } } as any;
    const result = await resolveFreshSessionWorkContextDiscovery(persistence, {
      organizationId,
      identityResolution: "NEW_ONLY",
      workspaceCandidates: [workspace, { ...workspace, workspaceId: "55555555-5555-4555-8555-555555555555" }],
    });
    expect(result.workspaceResolution).toBe("AMBIGUOUS_WORKSPACES");
    expect(result.selectedWorkspaceId).toBeNull();
    expect(result.intentScopeCompleteness).toBe("NOT_PROVEN");
    expect(queried).toBe(false);
  });

  it("binds an exact projectRef without guessing among multiple Intents", async () => {
    const result = await resolveFreshSessionWorkContextDiscovery(prisma([
      { id: "intent-a", currentRevision: 1, currentState: "INTENT_DRAFT", goalId: null, updatedAt: new Date("2026-09-19T00:00:00.000Z") },
      { id: "intent-b", currentRevision: 3, currentState: "INTENT_READY", goalId: "66666666-6666-4666-8666-666666666666", updatedAt: new Date("2026-09-20T00:00:00.000Z") },
    ]), { organizationId, workspaceId, repositoryId, projectRef: "intent-b", identityResolution: "OLD_ONLY", workspaceCandidates: [workspace], repositoryCandidates: [repository] });
    expect(result.intentResolution).toBe("AUTO_BOUND_SINGLE_INTENT");
    expect(result.selectedIntentId).toBe("intent-b");
  });
});
