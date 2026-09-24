import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createFirstUserBootstrapCoordinator } from "../src/firstUserBootstrapService.js";
import type { PlatformBootstrapRuntime } from "../src/platformBootstrapService.js";
import { deriveSubjectHash } from "../src/subjectIdentity.js";

const organizationId = "00000000-0000-4000-8000-000000000010";
const providerId = "00000000-0000-4000-8000-000000000011";
const operationId = "00000000-0000-4000-8000-000000000012";
const subjectHashSecret = "first-user-bootstrap-subject-hash-secret-32-bytes";
const provider = {
  id: providerId,
  normalizedIssuer: "https://idp.example.test",
  canonicalAudience: "planloop-desktop",
  jwksUri: "https://idp.example.test/.well-known/jwks.json",
  authorizationEndpoint: "https://idp.example.test/authorize",
  tokenEndpoint: "https://idp.example.test/token",
  oauthClientId: "planloop-desktop-upstream",
  oauthScopes: ["openid"],
} as const;

function runtime(prisma: any): PlatformBootstrapRuntime {
  return {
    config: {
      enabled: true,
      operationId,
      operatorKeySha256: createHash("sha256").update("unused").digest("hex"),
      trustRoot: {
        normalizedIssuer: "https://bootstrap.example.test",
        canonicalAudience: "planloop-bootstrap",
        resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
        tenantClaimName: null,
        canonicalTenantClaimValue: null,
        jwksUri: "https://bootstrap.example.test/.well-known/jwks.json",
        allowedAlgorithms: ["RS256"],
        authorizationEndpoint: "https://bootstrap.example.test/authorize",
        tokenEndpoint: "https://bootstrap.example.test/token",
        oauthClientId: "bootstrap-client",
        oauthScopes: ["openid"],
        pkceMethod: "S256",
        redirectUri: "https://planloop.example.test/bootstrap/callback",
      },
      firstUser: {
        enabled: true,
        organizationId,
        organizationSlug: "foodiebro",
        organizationDisplayName: "Foodiebro",
        workspaceSlug: "main",
        workspaceDisplayName: "Main",
      },
    },
    prisma,
    jwks: {} as PlatformBootstrapRuntime["jwks"],
    subjectHashSecret,
  };
}

const claimTarget = {
  enabled: true as const,
  operationId: "00000000-0000-4000-8000-000000000013",
  organizationId,
  workspaceId: "00000000-0000-4000-8000-000000000014",
  membershipId: "00000000-0000-4000-8000-000000000015",
  legacyUserId: "00000000-0000-4000-8000-000000000016",
  repositoryId: "00000000-0000-4000-8000-000000000017",
};

function identity(overrides: Record<string, unknown> = {}) {
  return {
    subject: "external-subject",
    normalizedIssuer: provider.normalizedIssuer,
    organizationId,
    providerBindingId: providerId,
    tenantClaimValue: null,
    claims: {},
    ...overrides,
  } as any;
}

function emptyTransaction() {
  const state: Record<string, any> = {
    guard: null,
    operationGuard: null,
    audit: null,
    organizations: [],
    workspaces: [],
    providers: [],
    users: [],
    memberships: [],
  };
  const tx = {
    platformBootstrapGuard: {
      findUnique: vi.fn(async ({ where }: any) => where.operationId ? state.operationGuard : state.guard),
      create: vi.fn(async ({ data }: any) => { state.guard = data; state.operationGuard = data; return data; }),
    },
    platformBootstrapAuditEvent: {
      findUnique: vi.fn(async () => state.audit),
      create: vi.fn(async ({ data }: any) => { state.audit = data; return data; }),
    },
    organization: {
      count: vi.fn(async () => state.organizations.length),
      create: vi.fn(async ({ data }: any) => { state.organizations.push(data); return data; }),
    },
    workspace: {
      count: vi.fn(async () => state.workspaces.length),
      create: vi.fn(async ({ data }: any) => { state.workspaces.push(data); return data; }),
    },
    organizationIdentityProvider: {
      count: vi.fn(async () => state.providers.length),
      create: vi.fn(async ({ data }: any) => { state.providers.push(data); return data; }),
    },
    user: {
      count: vi.fn(async () => state.users.length),
      create: vi.fn(async ({ data }: any) => { state.users.push(data); return data; }),
    },
    membership: {
      count: vi.fn(async () => state.memberships.length),
      create: vi.fn(async ({ data }: any) => { state.memberships.push(data); return data; }),
    },
  };
  return { state, tx };
}

describe("first-user bootstrap coordinator", () => {
  it("reuses an existing active canonical user and does not write", async () => {
    const prisma = {
      user: {
        findUnique: vi.fn().mockResolvedValue({ id: "user-1", active: true, memberships: [{ id: "membership-1" }] }),
      },
      $transaction: vi.fn(),
    };
    const coordinator = createFirstUserBootstrapCoordinator({ runtime: runtime(prisma), prisma: prisma as any, provider });
    await expect(coordinator.ensureCanonicalIdentity(identity())).resolves.toBeNull();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("materializes the first graph through the canonical platform writer", async () => {
    const transaction = emptyTransaction();
    const prisma = {
      user: { findUnique: vi.fn().mockResolvedValue(null) },
      $transaction: vi.fn(async (callback: (tx: any) => Promise<unknown>) => callback(transaction.tx)),
    };
    const result = await createFirstUserBootstrapCoordinator({ runtime: runtime(prisma), prisma: prisma as any, provider }).ensureCanonicalIdentity(identity());
    expect(result?.created).toBe(true);
    expect(transaction.state.organizations).toHaveLength(1);
    expect(transaction.state.workspaces).toHaveLength(1);
    expect(transaction.state.providers).toHaveLength(1);
    expect(transaction.state.users).toHaveLength(1);
    expect(transaction.state.memberships).toHaveLength(1);
    expect(transaction.state.organizations[0].id).toBe(organizationId);
    expect(transaction.state.providers[0].id).toBe(providerId);
    expect(transaction.state.memberships[0].role).toBe("workspace_owner");
    expect(transaction.state.users[0].subjectHash).toBe(deriveSubjectHash(provider.normalizedIssuer, "external-subject", subjectHashSecret));
  });

  it("fails closed when the validated identity is outside the configured target", async () => {
    const prisma = {
      user: { findUnique: vi.fn().mockResolvedValue(null) },
      $transaction: vi.fn(),
    };
    const coordinator = createFirstUserBootstrapCoordinator({ runtime: runtime(prisma), prisma: prisma as any, provider });
    await expect(coordinator.ensureCanonicalIdentity(identity({ organizationId: "00000000-0000-4000-8000-000000000099" }))).rejects.toMatchObject({ code: "FIRST_USER_BOOTSTRAP_IDENTITY_INVALID" });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("maps an already initialized graph to a non-enumerating identity failure", async () => {
    const transaction = emptyTransaction();
    transaction.state.guard = {
      id: "00000000-0000-4000-8000-000000000020",
      platformKey: "PLANLOOP_PLATFORM_AUTHORITY_GENESIS_V1",
      status: "CONSUMED",
    };
    const prisma = {
      user: { findUnique: vi.fn().mockResolvedValue(null) },
      $transaction: vi.fn(async (callback: (tx: any) => Promise<unknown>) => callback(transaction.tx)),
    };
    const coordinator = createFirstUserBootstrapCoordinator({ runtime: runtime(prisma), prisma: prisma as any, provider });
    await expect(coordinator.ensureCanonicalIdentity(identity())).rejects.toMatchObject({ code: "HUMAN_AUTH_IDENTITY_NOT_PROVISIONED" });
  });

  it("bridges an initialized graph through the exact preservation-first claim capability", async () => {
    const transaction = emptyTransaction();
    transaction.state.organizations.push({ id: organizationId });
    const prisma = {
      user: { findUnique: vi.fn().mockResolvedValue(null) },
      $transaction: vi.fn(async (callback: (tx: any) => Promise<unknown>) => callback(transaction.tx)),
    };
    const claimExistingMembership = vi.fn().mockResolvedValue({
      membershipActive: true,
      role: "workspace_owner",
      membershipId: claimTarget.membershipId,
      userId: "00000000-0000-4000-8000-000000000099",
    });
    const configuredRuntime = runtime(prisma);
    configuredRuntime.config.firstUser!.claim = claimTarget;
    const coordinator = createFirstUserBootstrapCoordinator({
      runtime: configuredRuntime,
      prisma: prisma as any,
      provider,
      claimExistingMembership,
    });

    await expect(coordinator.ensureCanonicalIdentity(identity())).resolves.toBeNull();
    expect(claimExistingMembership).toHaveBeenCalledWith(identity(), {
      operationId: claimTarget.operationId,
      organizationId: claimTarget.organizationId,
      workspaceId: claimTarget.workspaceId,
      membershipId: claimTarget.membershipId,
      legacyUserId: claimTarget.legacyUserId,
      repositoryId: claimTarget.repositoryId,
    });
  });

  it("keeps the initialized graph fail-closed when the exact claim does not apply", async () => {
    const transaction = emptyTransaction();
    transaction.state.organizations.push({ id: organizationId });
    const prisma = {
      user: { findUnique: vi.fn().mockResolvedValue(null) },
      $transaction: vi.fn(async (callback: (tx: any) => Promise<unknown>) => callback(transaction.tx)),
    };
    const configuredRuntime = runtime(prisma);
    configuredRuntime.config.firstUser!.claim = claimTarget;
    const coordinator = createFirstUserBootstrapCoordinator({
      runtime: configuredRuntime,
      prisma: prisma as any,
      provider,
      claimExistingMembership: vi.fn().mockResolvedValue(null),
    });

    await expect(coordinator.ensureCanonicalIdentity(identity())).rejects.toMatchObject({ code: "HUMAN_AUTH_IDENTITY_NOT_PROVISIONED" });
  });
});
