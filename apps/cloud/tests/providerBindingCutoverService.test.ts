import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  executeProviderBindingCutover,
  PrismaProviderBindingCutoverStore,
  type ProviderBindingCutoverConfig,
} from "../src/providerBindingCutoverService.js";

const organizationId = "00000000-0000-4000-8000-000000000101";
const betaProviderId = "00000000-0000-4000-8000-000000000102";
const productionProviderId = "00000000-0000-4000-8000-000000000103";
const operationId = "00000000-0000-4000-8000-000000000104";
const auditEventId = "00000000-0000-4000-8000-000000000105";
const operatorKey = "provider-cutover-test-operator-key";
const productionIssuer = "https://planloop-prod.cloudflareaccess.com/cdn-cgi/access/sso/oidc/production-client";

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
  resolutionMode: string;
  tenantClaimName: string | null;
  canonicalTenantClaimValue: string | null;
  allowedAlgorithms: string[];
};

function betaRow(overrides: Partial<ProviderRow> = {}): ProviderRow {
  const issuer = "https://planloop-beta.cloudflareaccess.com/cdn-cgi/access/sso/oidc/beta-client";
  return {
    id: betaProviderId,
    organizationId,
    normalizedIssuer: issuer,
    canonicalAudience: "planloop-beta",
    jwksUri: `${issuer}/jwks`,
    authorizationEndpoint: `${issuer}/authorize`,
    tokenEndpoint: `${issuer}/token`,
    oauthClientId: "beta-client",
    oauthScopes: ["openid", "profile"],
    pkceMethod: "S256",
    redirectUri: "com.planloop.desktop://oauth/callback",
    enabled: true,
    resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
    tenantClaimName: null,
    canonicalTenantClaimValue: null,
    allowedAlgorithms: ["RS256"],
    ...overrides,
  };
}

function config(overrides: Partial<ProviderBindingCutoverConfig> = {}): ProviderBindingCutoverConfig {
  return {
    enabled: true,
    operationId,
    operatorKeySha256: createHash("sha256").update(operatorKey).digest("hex"),
    organizationId,
    organizationSlug: "planloop",
    expectedBetaProviderBindingId: betaProviderId,
    production: {
      id: productionProviderId,
      normalizedIssuer: productionIssuer,
      canonicalAudience: "planloop-production",
      jwksUri: `${productionIssuer}/jwks`,
      authorizationEndpoint: `${productionIssuer}/authorize`,
      tokenEndpoint: `${productionIssuer}/token`,
      oauthClientId: "production-client",
      oauthScopes: ["openid", "profile"],
      redirectUri: "com.planloop.desktop://oauth/callback",
    },
    ...overrides,
  };
}

const identity = {
  subject: "operator-subject",
  normalizedIssuer: "https://planloop-beta.cloudflareaccess.com/cdn-cgi/access/sso/oidc/beta-client",
  organizationId,
  providerBindingId: betaProviderId,
  tenantClaimValue: null,
  claims: {},
};

function fakePrisma(initialProviders: ProviderRow[] = [betaRow()]) {
  let providers = initialProviders.map((row) => ({ ...row, oauthScopes: [...row.oauthScopes], allowedAlgorithms: [...row.allowedAlgorithms] }));
  let audits: Array<{ id: string; organizationId: string; action: string; resourceType: string; resourceId: string; metadata: Record<string, unknown> }> = [];
  const organization = { id: organizationId, slug: "planloop", active: true };
  const clone = <T>(value: T): T => structuredClone(value);
  const matches = (row: ProviderRow, where: Record<string, unknown>): boolean => Object.entries(where).every(([key, value]) => row[key as keyof ProviderRow] === value);
  const select = (row: ProviderRow, fields?: Record<string, boolean>): ProviderRow => fields ? Object.fromEntries(Object.keys(fields).map((key) => [key, row[key as keyof ProviderRow]])) as ProviderRow : clone(row);
  const providerModel = {
    findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
      const row = providers.find((candidate) => candidate.id === where.id);
      return row ? clone(row) : null;
    }),
    findMany: vi.fn(async ({ where, select: fields }: { where: Record<string, unknown>; select?: Record<string, boolean> }) => providers.filter((row) => matches(row, where)).map((row) => select(clone(row), fields))),
    create: vi.fn(async ({ data }: { data: ProviderRow }) => {
      const row = { ...data, oauthScopes: [...data.oauthScopes], allowedAlgorithms: [...data.allowedAlgorithms] };
      providers.push(row);
      return clone(row);
    }),
    updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Partial<ProviderRow> }) => {
      let count = 0;
      providers = providers.map((row) => {
        if (!matches(row, where)) return row;
        count += 1;
        return { ...row, ...data };
      });
      return { count };
    }),
  };
  const auditModel = {
    findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => clone(audits.find((audit) => matches(audit as unknown as ProviderRow, where)) ?? null)),
    create: vi.fn(async ({ data }: { data: Omit<(typeof audits)[number], "id"> & { id?: string } }) => {
      const audit = { ...data, id: data.id ?? auditEventId };
      audits.push(audit);
      return clone(audit);
    }),
  };
  const prisma = {
    organization: { findUnique: vi.fn(async () => clone(organization)) },
    organizationIdentityProvider: providerModel,
    auditEvent: auditModel,
    $transaction: vi.fn(async (callback: (tx: typeof prisma) => Promise<unknown>) => {
      const providerSnapshot = clone(providers);
      const auditSnapshot = clone(audits);
      try {
        return await callback(prisma);
      } catch (error) {
        providers = providerSnapshot;
        audits = auditSnapshot;
        throw error;
      }
    }),
  };
  return { prisma, providerModel, auditModel, getProviders: () => clone(providers), getAudits: () => clone(audits) };
}

describe("provider binding cutover", () => {
  it("rejects an unauthorized operation or operator key before persistence", async () => {
    const persistence = { cutoverProviderBinding: vi.fn() };
    const runtime = { config: config(), persistence };

    await expect(executeProviderBindingCutover(runtime, { operationId: "00000000-0000-4000-8000-000000000199", operatorKey, identity })).rejects.toMatchObject({ code: "OPERATOR_OPERATION_ID_INVALID" });
    await expect(executeProviderBindingCutover(runtime, { operationId, operatorKey: "wrong", identity })).rejects.toMatchObject({ code: "OPERATOR_KEY_INVALID" });
    await expect(executeProviderBindingCutover(runtime, { operationId, operatorKey, identity: { ...identity, organizationId: "00000000-0000-4000-8000-000000000199" } })).rejects.toMatchObject({ code: "PROVIDER_CUTOVER_ORGANIZATION_MISMATCH" });
    expect(persistence.cutoverProviderBinding).not.toHaveBeenCalled();
  });

  it("atomically disables Beta, enables Production, appends bounded audit, and replays idempotently", async () => {
    const store = fakePrisma();
    const persistence = new PrismaProviderBindingCutoverStore(store.prisma as never);
    const runtime = { config: config(), persistence };

    const first = await executeProviderBindingCutover(runtime, { operationId, operatorKey, identity });
    expect(first).toMatchObject({
      organizationId,
      organizationSlug: "planloop",
      previousProviderBindingId: betaProviderId,
      previousProviderDisposition: "DISABLED",
      activeProductionProviderBindingId: productionProviderId,
      productionProviderDisposition: "ENABLED",
      compatibleProviderCount: 1,
      operationId,
      auditEventId,
      actorOrganizationId: organizationId,
      actorProviderBindingId: betaProviderId,
      idempotentReplay: false,
    });
    expect(first.actorIdentityDigest).toMatch(/^[a-f0-9]{64}$/u);
    expect(store.getProviders().find((row) => row.id === betaProviderId)?.enabled).toBe(false);
    expect(store.getProviders().find((row) => row.id === productionProviderId)?.enabled).toBe(true);
    expect(store.getAudits()).toHaveLength(1);
    expect(store.getAudits()[0]?.metadata).toMatchObject({
      actorOrganizationId: organizationId,
      actorProviderBindingId: betaProviderId,
      actorIdentityDigest: first.actorIdentityDigest,
    });
    expect(JSON.stringify(store.getAudits())).not.toContain(operatorKey);

    const replay = await executeProviderBindingCutover(runtime, { operationId, operatorKey, identity: { ...identity, subject: "different-operator", providerBindingId: "00000000-0000-4000-8000-000000000107" } });
    expect(replay).toMatchObject({ ...first, idempotentReplay: true });
    expect(store.getAudits()).toHaveLength(1);
    expect(JSON.stringify(store.getAudits())).not.toContain("operator-subject");
  });

  it("fails closed and rolls back when another compatible provider is enabled", async () => {
    const duplicate = betaRow({ id: "00000000-0000-4000-8000-000000000106", oauthClientId: "another-client" });
    const store = fakePrisma([betaRow(), duplicate]);
    const persistence = new PrismaProviderBindingCutoverStore(store.prisma as never);

    await expect(executeProviderBindingCutover({ config: config(), persistence }, { operationId, operatorKey, identity })).rejects.toMatchObject({ code: "PROVIDER_CUTOVER_AMBIGUOUS" });
    expect(store.getProviders().map((row) => [row.id, row.enabled])).toEqual([[betaProviderId, true], [duplicate.id, true]]);
    expect(store.getAudits()).toHaveLength(0);
  });

  it("rejects a missing or stale expected Beta binding without changing provider state", async () => {
    const store = fakePrisma();
    const persistence = new PrismaProviderBindingCutoverStore(store.prisma as never);

    await expect(executeProviderBindingCutover({ config: config({ expectedBetaProviderBindingId: "00000000-0000-4000-8000-000000000107" }), persistence }, { operationId, operatorKey, identity })).rejects.toMatchObject({ code: "PROVIDER_CUTOVER_EXPECTED_PROVIDER_MISSING" });
    expect(store.getProviders().find((row) => row.id === betaProviderId)?.enabled).toBe(true);

    store.providerModel.updateMany.mockImplementationOnce(async () => ({ count: 0 }));
    await expect(executeProviderBindingCutover({ config: config(), persistence }, { operationId, operatorKey, identity })).rejects.toMatchObject({ code: "PROVIDER_CUTOVER_PRECONDITION_CHANGED" });
    expect(store.getProviders().find((row) => row.id === betaProviderId)?.enabled).toBe(true);
    expect(store.getProviders().some((row) => row.id === productionProviderId)).toBe(false);
    expect(store.getAudits()).toHaveLength(0);
  });

  it("rejects unsafe production metadata without touching persistence", async () => {
    const persistence = { cutoverProviderBinding: vi.fn() };
    const runtime = { config: config({ production: { ...config().production, jwksUri: "http://attacker.example/jwks" } }), persistence };

    await expect(executeProviderBindingCutover(runtime, { operationId, operatorKey, identity })).rejects.toMatchObject({ code: "PROVIDER_CUTOVER_METADATA_INVALID" });
    expect(persistence.cutoverProviderBinding).not.toHaveBeenCalled();
  });

  it("rejects operation-id reuse with different approved metadata", async () => {
    const store = fakePrisma();
    const persistence = new PrismaProviderBindingCutoverStore(store.prisma as never);
    await executeProviderBindingCutover({ config: config(), persistence }, { operationId, operatorKey, identity });

    const changedConfig = config({ production: { ...config().production, canonicalAudience: "different-audience" } });
    await expect(executeProviderBindingCutover({ config: changedConfig, persistence }, { operationId, operatorKey, identity })).rejects.toMatchObject({ code: "PROVIDER_CUTOVER_OPERATION_CONFLICT" });
    expect(store.getAudits()).toHaveLength(1);
  });
});
