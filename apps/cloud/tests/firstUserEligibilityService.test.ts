import { describe, expect, it, vi } from "vitest";
import { PrismaFirstUserEligibilityReader } from "../src/firstUserEligibilityService.js";
import type { PlatformBootstrapFirstUserConfig } from "../src/platformBootstrapService.js";

const operationId = "00000000-0000-4000-8000-000000000101";
const organizationId = "00000000-0000-4000-8000-000000000102";
const workspaceId = "00000000-0000-4000-8000-000000000103";
const providerId = "00000000-0000-4000-8000-000000000104";
const userId = "00000000-0000-4000-8000-000000000105";
const membershipId = "00000000-0000-4000-8000-000000000106";
const guardId = "00000000-0000-4000-8000-000000000107";

const target: PlatformBootstrapFirstUserConfig = {
  enabled: true,
  organizationId,
  organizationSlug: "foodiebro",
  organizationDisplayName: "Foodiebro",
  workspaceSlug: "main",
  workspaceDisplayName: "Main",
};

const expectedProvider = {
  normalizedIssuer: "https://idp.example.test",
  canonicalAudience: "planloop-desktop",
  jwksUri: "https://idp.example.test/.well-known/jwks.json",
  authorizationEndpoint: "https://idp.example.test/authorize",
  tokenEndpoint: "https://idp.example.test/token",
  oauthClientId: "planloop-desktop-upstream",
  oauthScopes: ["openid"],
};

function provider(overrides: Record<string, unknown> = {}) {
  return {
    id: providerId,
    organizationId,
    ...expectedProvider,
    enabled: true,
    allowedAlgorithms: ["RS256"],
    pkceMethod: "S256",
    redirectUri: "com.planloop.desktop://oauth/callback",
    ...overrides,
  };
}

function prismaState(overrides: Record<string, unknown> = {}) {
  const state = {
    counts: { organizations: 0, workspaces: 0, providerBindings: 0, users: 0, memberships: 0 },
    organization: null as unknown,
    workspace: null as unknown,
    providers: [] as unknown[],
    guard: null as unknown,
    audit: null as unknown,
    linkedOrganization: null as unknown,
    linkedWorkspace: null as unknown,
    linkedProvider: null as unknown,
    linkedUser: null as unknown,
    linkedMembership: null as unknown,
    ...overrides,
  };
  const reads = {
    organizationCount: vi.fn(async () => state.counts.organizations),
    workspaceCount: vi.fn(async () => state.counts.workspaces),
    providerCount: vi.fn(async () => state.counts.providerBindings),
    userCount: vi.fn(async () => state.counts.users),
    membershipCount: vi.fn(async () => state.counts.memberships),
  };
  return {
    reads,
    prisma: {
      organization: {
        count: reads.organizationCount,
        findUnique: vi.fn(async ({ where }: any) => where.id === organizationId ? state.organization : state.linkedOrganization),
      },
      workspace: {
        count: reads.workspaceCount,
        findFirst: vi.fn(async ({ where }: any) => where.id ? state.linkedWorkspace : state.workspace),
      },
      organizationIdentityProvider: {
        count: reads.providerCount,
        findMany: vi.fn(async () => state.providers),
        findUnique: vi.fn(async () => state.linkedProvider),
      },
      user: {
        count: reads.userCount,
        findUnique: vi.fn(async () => state.linkedUser),
      },
      membership: {
        count: reads.membershipCount,
        findFirst: vi.fn(async () => state.linkedMembership),
      },
      platformBootstrapGuard: {
        findUnique: vi.fn(async () => state.guard),
      },
      platformBootstrapAuditEvent: {
        findUnique: vi.fn(async () => state.audit),
      },
    },
  };
}

describe("first-user eligibility readback", () => {
  it("classifies an empty graph without invoking any writer", async () => {
    const state = prismaState();
    const reader = new PrismaFirstUserEligibilityReader(state.prisma as any, target, operationId, expectedProvider);
    const result = await reader.read();

    expect(result.classification).toBe("EMPTY_ELIGIBLE_GRAPH");
    expect(result.writesPerformed).toBe(0);
    expect(result.globalRowCardinality).toEqual({ organizations: "NONE", workspaces: "NONE", providerBindings: "NONE", users: "NONE", memberships: "NONE" });
    expect(state.prisma).not.toHaveProperty("$transaction");
  });

  it("recognizes the complete canonical graph from the existing audit join", async () => {
    const state = prismaState({
      counts: { organizations: 1, workspaces: 1, providerBindings: 1, users: 1, memberships: 1 },
      organization: { id: organizationId, slug: "foodiebro", active: true },
      workspace: { id: workspaceId, organizationId, slug: "main", displayName: "Main", active: true },
      providers: [provider()],
      guard: { id: guardId, platformKey: "PLANLOOP_PLATFORM_AUTHORITY_GENESIS_V1", operationId, requestDigest: "request", resultDigest: "result", status: "CONSUMED", consumedAt: new Date().toISOString() },
      audit: { id: "00000000-0000-4000-8000-000000000108", guardId, operationId, organizationId, workspaceId, providerId, userId, membershipId, action: "PLATFORM_AUTHORITY_BOOTSTRAPPED", requestDigest: "request", resultDigest: "result", auditDigest: "audit" },
      linkedOrganization: { id: organizationId, slug: "foodiebro", active: true },
      linkedWorkspace: { id: workspaceId, organizationId, slug: "main", active: true },
      linkedProvider: provider(),
      linkedUser: { id: userId, active: true },
      linkedMembership: { id: membershipId, userId, workspaceId, role: "workspace_owner", status: "ACTIVE" },
    });
    const result = await new PrismaFirstUserEligibilityReader(state.prisma as any, target, operationId, expectedProvider).read();
    expect(result.classification).toBe("EXISTING_CANONICAL_GRAPH");
    expect(result.components).toEqual({ organization: "PRESENT", workspace: "PRESENT", providerBinding: "PRESENT", platformGuard: "PRESENT", bootstrapAudit: "PRESENT", user: "PRESENT", membership: "PRESENT" });
  });

  it("distinguishes partial authority state from an empty graph", async () => {
    const state = prismaState({
      counts: { organizations: 1, workspaces: 0, providerBindings: 0, users: 0, memberships: 0 },
      organization: { id: organizationId, slug: "foodiebro", active: true },
    });
    const result = await new PrismaFirstUserEligibilityReader(state.prisma as any, target, operationId, expectedProvider).read();
    expect(result.classification).toBe("PLATFORM_PARTIAL_STATE");
    expect(result.reasonCodes).toContain("PLATFORM_AUTHORITY_ROWS_PRESENT_WITHOUT_BOOTSTRAP_GUARD");
  });

  it("fails closed on provider metadata mismatch without exposing provider values", async () => {
    const state = prismaState({
      counts: { organizations: 1, workspaces: 1, providerBindings: 1, users: 0, memberships: 0 },
      providers: [provider({ canonicalAudience: "unexpected-audience" })],
    });
    const result = await new PrismaFirstUserEligibilityReader(state.prisma as any, target, operationId, expectedProvider).read();
    expect(result.classification).toBe("AUTH_PROVIDER_MISMATCH");
    expect(JSON.stringify(result)).not.toContain("unexpected-audience");
  });

  it("reports invalid target configuration as configuration-inconsistent", async () => {
    const state = prismaState();
    const invalidTarget = { ...target, organizationId: "not-a-uuid" } as PlatformBootstrapFirstUserConfig;
    const result = await new PrismaFirstUserEligibilityReader(state.prisma as any, invalidTarget, operationId, expectedProvider).read();
    expect(result.classification).toBe("CONFIGURATION_INCONSISTENT");
    expect(result.reasonCodes).toContain("TARGET_ORGANIZATION_ID_INVALID");
  });
});
