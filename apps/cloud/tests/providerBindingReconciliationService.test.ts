import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import {
  DESKTOP_PROVIDER_PKCE_METHOD,
  DESKTOP_PROVIDER_REDIRECT_URI,
  PrismaProviderBindingReconciliationStore,
  type ProviderBindingReconciliationConfig,
} from "../src/providerBindingReconciliationService.js";

const organizationId = "00000000-0000-4000-8000-000000000001";
const providerId = "00000000-0000-4000-8000-000000000002";
const operationId = "00000000-0000-4000-8000-000000000003";
const operatorKey = "provider-reconciliation-test-key";

type ProviderRow = {
  id: string;
  organizationId: string;
  normalizedIssuer: string;
  canonicalAudience: string;
  jwksUri: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  oauthClientId: string;
  oauthScopes: string[];
  pkceMethod: string;
  redirectUri: string;
  enabled: boolean;
  resolutionMode: "ISSUER_AUDIENCE_UNIQUE";
  tenantClaimName: string | null;
  canonicalTenantClaimValue: string | null;
  allowedAlgorithms: string[];
};

function config(overrides: Partial<ProviderBindingReconciliationConfig> = {}): ProviderBindingReconciliationConfig {
  return {
    enabled: true,
    operationId,
    operatorKeySha256: createHash("sha256").update(operatorKey).digest("hex"),
    organizationId,
    organizationSlug: "foodiebro",
    production: {
      id: providerId,
      normalizedIssuer: "https://tenant.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client",
      canonicalAudience: "planloop-desktop",
      jwksUri: "https://tenant.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client/keys",
      authorizationEndpoint: "https://tenant.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client/authorize",
      tokenEndpoint: "https://tenant.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client/token",
      oauthClientId: "client",
      oauthScopes: ["openid", "profile", "email"],
    },
    ...overrides,
  };
}

function providerRow(overrides: Partial<ProviderRow> = {}): ProviderRow {
  const target = config().production;
  return {
    id: target.id,
    organizationId,
    normalizedIssuer: target.normalizedIssuer,
    canonicalAudience: target.canonicalAudience,
    jwksUri: target.jwksUri,
    authorizationEndpoint: target.authorizationEndpoint,
    tokenEndpoint: target.tokenEndpoint,
    oauthClientId: target.oauthClientId,
    oauthScopes: [...target.oauthScopes],
    pkceMethod: DESKTOP_PROVIDER_PKCE_METHOD,
    redirectUri: DESKTOP_PROVIDER_REDIRECT_URI,
    enabled: true,
    resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
    tenantClaimName: null,
    canonicalTenantClaimValue: null,
    allowedAlgorithms: ["RS256"],
    ...overrides,
  };
}

class FakePrisma {
  readonly providers: ProviderRow[];
  readonly audits: Array<{ id: string; organizationId: string; action: string; resourceType: string; resourceId: string; metadata: Record<string, unknown>; createdAt: Date }> = [];

  constructor(providers: ProviderRow[] = []) {
    this.providers = providers;
  }

  readonly organization = {
    findUnique: async ({ where }: { where: { id: string } }) => where.id === organizationId ? { id: organizationId, slug: "foodiebro", active: true } : null,
  };

  readonly organizationIdentityProvider = {
    findMany: async () => this.providers.map((row) => ({ ...row })),
    create: async ({ data }: { data: ProviderRow }) => {
      this.providers.push({ ...data });
      return data;
    },
  };

  readonly auditEvent = {
    findFirst: async ({ where }: { where: { organizationId: string; action: string; resourceType: string; resourceId: string } }) => this.audits.find((audit) => audit.organizationId === where.organizationId && audit.action === where.action && audit.resourceType === where.resourceType && audit.resourceId === where.resourceId) ?? null,
    create: async ({ data, select }: { data: { id: string; organizationId: string; action: string; resourceType: string; resourceId: string; metadata: Record<string, unknown> }; select: { id: true } }) => {
      const audit = { ...data, createdAt: new Date() };
      this.audits.push(audit);
      return select ? { id: audit.id } : audit;
    },
  };

  async $transaction<T>(callback: (tx: this) => Promise<T>): Promise<T> {
    return callback(this);
  }
}

function actor() {
  return {
    organizationId,
    providerBindingId: "00000000-0000-4000-8000-000000000004",
    authoritySource: "PERSISTED_PROVIDER" as const,
    actorIdentityDigest: "a".repeat(64),
  };
}

describe("provider binding reconciliation", () => {
  it("creates one approved provider from an empty organization and replays idempotently", async () => {
    const db = new FakePrisma();
    const persistence = new PrismaProviderBindingReconciliationStore(db as unknown as PrismaClient);
    const first = await persistence.reconcileProviderBinding({ config: config(), actorUserId: null, actorAttribution: actor() });
    const second = await persistence.reconcileProviderBinding({ config: config(), actorUserId: null, actorAttribution: actor() });

    expect(first.disposition).toBe("CREATED");
    expect(first.idempotentReplay).toBe(false);
    expect(second).toMatchObject({ disposition: "NOOP", idempotentReplay: true, providerBindingId: providerId });
    expect(db.providers).toHaveLength(1);
    expect(db.providers[0]).toMatchObject({ organizationId, enabled: true, allowedAlgorithms: ["RS256"], pkceMethod: "S256", redirectUri: DESKTOP_PROVIDER_REDIRECT_URI });
    expect(db.audits).toHaveLength(1);
  });

  it("treats an exact existing provider as a no-op and records audit evidence", async () => {
    const db = new FakePrisma([providerRow()]);
    const persistence = new PrismaProviderBindingReconciliationStore(db as unknown as PrismaClient);
    const result = await persistence.reconcileProviderBinding({ config: config(), actorUserId: null, actorAttribution: actor() });
    expect(result).toMatchObject({ disposition: "NOOP", idempotentReplay: false, compatibleProviderCount: 1 });
    expect(db.providers).toHaveLength(1);
    expect(db.audits).toHaveLength(1);
  });

  it("fails closed for a conflicting provider, multiple compatible providers, and organization mismatch", async () => {
    const conflicting = providerRow({ id: "00000000-0000-4000-8000-000000000005", canonicalAudience: "other-audience" });
    await expect(new PrismaProviderBindingReconciliationStore(new FakePrisma([conflicting]) as unknown as PrismaClient).reconcileProviderBinding({ config: config(), actorUserId: null, actorAttribution: actor() })).rejects.toMatchObject({ code: "PROVIDER_RECONCILIATION_CONFLICT" });

    const secondCompatible = providerRow({ id: "00000000-0000-4000-8000-000000000005" });
    await expect(new PrismaProviderBindingReconciliationStore(new FakePrisma([providerRow(), secondCompatible]) as unknown as PrismaClient).reconcileProviderBinding({ config: config(), actorUserId: null, actorAttribution: actor() })).rejects.toMatchObject({ code: "PROVIDER_RECONCILIATION_AMBIGUOUS" });

    await expect(new PrismaProviderBindingReconciliationStore(new FakePrisma() as unknown as PrismaClient).reconcileProviderBinding({ config: config({ organizationId: "00000000-0000-4000-8000-000000000006" }), actorUserId: null, actorAttribution: { ...actor(), organizationId: "00000000-0000-4000-8000-000000000006" } })).rejects.toMatchObject({ code: "PROVIDER_RECONCILIATION_ORGANIZATION_MISMATCH" });
  });

  it("rejects a disabled exact target instead of silently re-enabling it", async () => {
    const db = new FakePrisma([providerRow({ enabled: false })]);
    await expect(new PrismaProviderBindingReconciliationStore(db as unknown as PrismaClient).reconcileProviderBinding({ config: config(), actorUserId: null, actorAttribution: actor() })).rejects.toMatchObject({ code: "PROVIDER_RECONCILIATION_TARGET_CONFLICT" });
  });
});
