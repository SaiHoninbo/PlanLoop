import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { CANONICAL_NATIVE_ACCOUNT_EMAIL } from "../src/nativeAccountActivationService.js";
import { PrismaNativeAccountActivationStore } from "../src/stores/prismaNativeAccountActivationStore.js";
import type { ProviderBindingReconciliationConfig, ProviderBindingReconciliationOperatorIdentity } from "../src/providerBindingReconciliationService.js";

const organizationId = "00000000-0000-4000-8000-000000000101";
const workspaceId = "00000000-0000-4000-8000-000000000102";
const userId = "00000000-0000-4000-8000-000000000103";
const membershipId = "00000000-0000-4000-8000-000000000104";
const operationId = "00000000-0000-4000-8000-000000000106";
const providerId = "00000000-0000-4000-8000-000000000107";
const operatorKey = "store-native-activation-key";

function config(): ProviderBindingReconciliationConfig {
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
  };
}

const operator: ProviderBindingReconciliationOperatorIdentity = {
  subject: "platform-bootstrap-operator",
  normalizedIssuer: "https://bootstrap.example.test/operator",
  organizationId,
  providerBindingId: null,
  authoritySource: "PLATFORM_BOOTSTRAP",
};

type Audit = {
  id: string;
  organizationId: string;
  action: string;
  resourceType: string;
  resourceId: string;
  metadata: Record<string, unknown>;
  createdAt: Date;
};

class FakePrisma {
  organizationRow = { id: organizationId, slug: "foodiebro", active: true };
  workspaceRow = { id: workspaceId, organizationId, active: true };
  users = [{ id: userId, active: true, emailNormalized: null as string | null }];
  memberships = [{ id: membershipId, userId, workspaceId, status: "ACTIVE" }];
  providerBindings = [{ id: providerId, organizationId }];
  humanIdentityBindings: Array<{ userId: string; emailNormalized: string }> = [];
  passwordCredentials: Array<{ userId: string }> = [];
  challenges: Array<{ nativeUserId?: string; nativeMembershipId?: string }> = [];
  audits: Audit[] = [];
  userUpdateCount = 0;
  membershipWriteCount = 0;
  providerWriteCount = 0;
  passwordWriteCount = 0;
  challengeWriteCount = 0;
  failAuditCreate = false;

  readonly organization = {
    findMany: async ({ where }: any) => this.organizationRow.id === where.id && this.organizationRow.slug === where.slug && this.organizationRow.active === where.active ? [{ ...this.organizationRow }] : [],
    findUnique: async ({ where }: any) => where.id === this.organizationRow.id ? { ...this.organizationRow } : null,
  };

  readonly workspace = {
    findMany: async ({ where }: any) => this.workspaceRow.organizationId === where.organizationId && this.workspaceRow.active === where.active ? [{ ...this.workspaceRow }] : [],
    findUnique: async ({ where }: any) => where.id === this.workspaceRow.id ? { ...this.workspaceRow } : null,
  };

  readonly membership = {
    findMany: async ({ where }: any) => this.memberships
      .filter(row => row.workspaceId === where.workspaceId && row.status === where.status && this.users.find(user => user.id === row.userId)?.active === true)
      .map(row => ({ ...row, user: { ...this.users.find(user => user.id === row.userId)! } })),
    findUnique: async ({ where }: any) => this.memberships.find(row => row.id === where.id) ?? null,
    update: async () => { this.membershipWriteCount += 1; throw new Error("membership mutation is forbidden"); },
    updateMany: async () => { this.membershipWriteCount += 1; throw new Error("membership mutation is forbidden"); },
  };

  readonly user = {
    count: async ({ where }: any) => this.users.filter(row => row.emailNormalized === where.emailNormalized).length,
    findUnique: async ({ where }: any) => this.users.find(row => row.id === where.id) ?? null,
    updateMany: async ({ where, data }: any) => {
      const rows = this.users.filter(row => row.id === where.id && row.active === where.active && row.emailNormalized === where.emailNormalized);
      if (rows.length === 1) {
        rows[0]!.emailNormalized = data.emailNormalized;
        this.userUpdateCount += 1;
      }
      return { count: rows.length };
    },
    update: async () => { this.userUpdateCount += 1; throw new Error("unbounded user mutation is forbidden"); },
  };

  readonly humanIdentityBinding = {
    count: async ({ where }: any) => this.humanIdentityBindings.filter(row => row.userId === where.OR[0].userId || row.emailNormalized === where.OR[1].emailNormalized).length,
  };

  readonly passwordCredential = {
    count: async ({ where }: any) => this.passwordCredentials.filter(row => row.userId === where.userId).length,
    create: async () => { this.passwordWriteCount += 1; throw new Error("password credential mutation is forbidden"); },
  };

  readonly humanAuthChallenge = {
    count: async ({ where }: any) => this.challenges.filter(row => row.nativeUserId === where.OR[0].nativeUserId || row.nativeMembershipId === where.OR[1].nativeMembershipId).length,
    create: async () => { this.challengeWriteCount += 1; throw new Error("challenge mutation is forbidden"); },
  };

  readonly organizationIdentityProvider = {
    count: async ({ where }: any) => this.providerBindings.filter(row => row.organizationId === where.organizationId).length,
    create: async () => { this.providerWriteCount += 1; throw new Error("provider mutation is forbidden"); },
  };

  readonly auditEvent = {
    findFirst: async ({ where }: any) => this.audits.find(row => row.organizationId === where.organizationId && row.action === where.action && row.resourceType === where.resourceType && row.resourceId === where.resourceId) ?? null,
    create: async ({ data, select }: any) => {
      if (this.failAuditCreate) throw new Error("audit append failed");
      const row: Audit = { ...data, createdAt: new Date() };
      this.audits.push(row);
      return select ? { id: row.id } : row;
    },
  };

  async $transaction<T>(callback: (tx: this) => Promise<T>, _options?: unknown): Promise<T> {
    const users = this.users.map(row => ({ ...row }));
    const audits = this.audits.map(row => ({ ...row, metadata: { ...row.metadata } }));
    try {
      return await callback(this);
    } catch (error) {
      this.users = users;
      this.audits = audits;
      throw error;
    }
  }
}

async function targetFor(store: PrismaNativeAccountActivationStore) {
  const [target] = await store.findApprovedNativeActivationTargets({ organizationId, organizationSlug: "foodiebro", canonicalEmail: CANONICAL_NATIVE_ACCOUNT_EMAIL });
  if (!target) throw new Error("test target missing");
  return target;
}

describe("Prisma native account activation store", () => {
  it("updates one existing User and appends only the governed activation audit", async () => {
    const db = new FakePrisma();
    const store = new PrismaNativeAccountActivationStore(db as unknown as PrismaClient);
    const target = await targetFor(store);
    const result = await store.activateNativePrincipal({ config: config(), operator, target, emailNormalized: CANONICAL_NATIVE_ACCOUNT_EMAIL });
    expect(result).toMatchObject({ status: "ACTIVATED", idempotentReplay: false, organizationId, workspaceId, userId, membershipId, emailNormalized: CANONICAL_NATIVE_ACCOUNT_EMAIL, providerBindingCountBefore: 1, providerBindingCountAfter: 1 });
    expect(db.userUpdateCount).toBe(1);
    expect(db.audits).toHaveLength(1);
    expect(db.membershipWriteCount).toBe(0);
    expect(db.providerWriteCount).toBe(0);
    expect(db.passwordWriteCount).toBe(0);
    expect(db.challengeWriteCount).toBe(0);
    expect(db.audits[0]!.metadata).toMatchObject({ operationId, targetUserId: userId, targetMembershipId: membershipId, targetEmail: CANONICAL_NATIVE_ACCOUNT_EMAIL, result: "NATIVE_PRINCIPAL_BOUND" });
  });

  it("replays exact audit evidence without a second User write", async () => {
    const db = new FakePrisma();
    const store = new PrismaNativeAccountActivationStore(db as unknown as PrismaClient);
    const target = await targetFor(store);
    await store.activateNativePrincipal({ config: config(), operator, target, emailNormalized: CANONICAL_NATIVE_ACCOUNT_EMAIL });
    const replayTarget = await targetFor(store);
    const replay = await store.activateNativePrincipal({ config: config(), operator, target: replayTarget, emailNormalized: CANONICAL_NATIVE_ACCOUNT_EMAIL });
    expect(replay).toMatchObject({ status: "ALREADY_ACTIVATED", idempotentReplay: true });
    expect(db.userUpdateCount).toBe(1);
    expect(db.audits).toHaveLength(1);
  });

  it("fails closed when another User already owns the canonical email", async () => {
    const db = new FakePrisma();
    db.users.push({ id: "00000000-0000-4000-8000-000000000108", active: true, emailNormalized: CANONICAL_NATIVE_ACCOUNT_EMAIL });
    const store = new PrismaNativeAccountActivationStore(db as unknown as PrismaClient);
    const target = await targetFor(store);
    await expect(store.activateNativePrincipal({ config: config(), operator, target, emailNormalized: CANONICAL_NATIVE_ACCOUNT_EMAIL })).rejects.toMatchObject({ code: "HUMAN_AUTH_ACTIVATION_TARGET_CONFLICT" });
    expect(db.userUpdateCount).toBe(0);
    expect(db.audits).toHaveLength(0);
  });

  it("rolls back the User bind if the governed audit append fails", async () => {
    const db = new FakePrisma();
    db.failAuditCreate = true;
    const store = new PrismaNativeAccountActivationStore(db as unknown as PrismaClient);
    const target = await targetFor(store);
    await expect(store.activateNativePrincipal({ config: config(), operator, target, emailNormalized: CANONICAL_NATIVE_ACCOUNT_EMAIL })).rejects.toThrow("audit append failed");
    expect(db.users[0]!.emailNormalized).toBeNull();
    expect(db.audits).toHaveLength(0);
  });
});
