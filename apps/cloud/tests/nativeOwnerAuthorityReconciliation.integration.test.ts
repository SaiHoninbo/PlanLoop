import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import {
  CANONICAL_NATIVE_ACCOUNT_EMAIL,
  CANONICAL_NATIVE_REPOSITORY_ALIAS,
} from "../src/nativeIdentityConstants.js";
import {
  PLANLOOP_NATIVE_HUMAN_AUTH_PROVIDER_ID,
  resolveNativeHumanPrincipalByEmail,
  type NativeHumanAuthRuntime,
} from "../src/nativeHumanAuthService.js";
import {
  loadNativeOwnerAuthorityReconciliationConfig,
  reconcileNativeOwnerAuthority,
  type NativeOwnerAuthorityReconciliationConfig,
} from "../src/nativeOwnerAuthorityReconciliationService.js";
import { PrismaNativeOwnerAuthorityReconciliationStore } from "../src/stores/prismaNativeOwnerAuthorityReconciliationStore.js";
import { PrismaNativeHumanAuthIdentityStore } from "../src/stores/prismaNativeHumanAuthStore.js";
import { createFreshSessionDiscoveryResolvers } from "../src/freshSessionWorkContextDiscoveryService.js";
import type { ValidatedCloudIdentity } from "../src/providerBinding.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const userId = "33333333-3333-4333-8333-333333333333";
const membershipId = "44444444-4444-4444-8444-444444444444";
const repositoryId = "55555555-5555-4555-8555-555555555555";
const operationId = "66666666-6666-4666-8666-666666666666";
const operatorKey = "native-owner-reconciliation-local-fixture-key-0001";
const subjectHashSecret = "native-owner-reconciliation-subject-hash-secret-32-bytes";

function config(): NativeOwnerAuthorityReconciliationConfig {
  return {
    operationId,
    organizationId,
    operatorKeySha256: createHash("sha256").update(operatorKey, "utf8").digest("hex"),
  };
}

class PartialProductionFixture {
  organizations = [{ id: organizationId, slug: "foodiebro", active: true }];
  workspaces = [{ id: workspaceId, organizationId, active: true, displayName: "FoodieBro" }];
  users = [{ id: userId, emailNormalized: null as string | null, active: true }];
  memberships = [{ id: membershipId, userId, workspaceId, role: "workspace_owner", status: "ACTIVE" }];
  repositories = [{ id: repositoryId, organizationId, workspaceId, status: "ACTIVE", displayName: "PlanLoop" }];
  aliases: Array<{ id: string; organizationId: string; workspaceId: string; repositoryId: string; kind: string; alias: string; normalizedAlias: string }> = [];
  assignments: Array<{ id: string; organizationId: string; workspaceId: string; membershipId: string; repositoryId: string }> = [];
  humanIdentityBindings: Array<{ userId: string; emailNormalized: string }> = [];
  passwordCredentials: Array<{ userId: string }> = [];
  challenges: Array<{ nativeUserId: string | null; nativeMembershipId: string | null; emailNormalized: string }> = [];
  audits: Array<{ id: string; organizationId: string; action: string; resourceType: string; resourceId: string; metadata: Record<string, unknown>; createdAt: Date }> = [];
  userCreateCount = 0;
  membershipCreateCount = 0;
  repositoryCreateCount = 0;
  passwordCreateCount = 0;
  deviceCreateCount = 0;
  sessionCreateCount = 0;
  transactionIsolation: string | undefined;

  readonly organization = {
    count: async () => this.organizations.length,
    findUnique: async ({ where }: any) => this.organizations.find(row => row.id === where.id) ?? null,
  };

  readonly workspace = {
    findMany: async ({ where }: any) => this.workspaces.filter(row => row.organizationId === where.organizationId),
  };

  readonly membership = {
    findMany: async ({ where }: any) => this.memberships
      .filter(row => (where.workspaceId === undefined || row.workspaceId === where.workspaceId)
        && (where.userId === undefined || row.userId === where.userId)
        && row.status === where.status
        && (where.role === undefined || row.role === where.role)
        && this.users.find(user => user.id === row.userId)?.active === true)
      .map(row => ({ ...row, user: { ...this.users.find(user => user.id === row.userId)! }, workspace: { organizationId, displayName: "FoodieBro", active: true } })),
    findFirst: async ({ where }: any) => this.memberships.find(row => row.userId === where.userId && row.workspaceId === where.workspaceId && row.status === where.status) ?? null,
  };

  readonly logicalRepository = {
    findMany: async ({ where }: any) => this.repositories.filter(row => row.organizationId === where.organizationId && row.workspaceId === where.workspaceId),
  };

  readonly user = {
    count: async ({ where }: any) => this.users.filter(row => row.emailNormalized === where.emailNormalized).length,
    findUnique: async ({ where }: any) => this.users.find(row => row.id === where.id) ?? null,
    findMany: async ({ where }: any) => this.users
      .filter(row => row.emailNormalized === where.emailNormalized && row.active === true)
      .map(row => ({
        id: row.id,
        emailNormalized: row.emailNormalized,
        active: row.active,
        memberships: this.memberships
          .filter(membership => membership.userId === row.id && membership.status === "ACTIVE")
          .map(membership => ({ id: membership.id, workspace: { organizationId } })),
      })),
    updateMany: async ({ where, data }: any) => {
      const matches = this.users.filter(row => row.id === where.id && row.active === where.active && row.emailNormalized === where.emailNormalized);
      if (matches.length === 1) matches[0]!.emailNormalized = data.emailNormalized;
      return { count: matches.length };
    },
    create: async () => { this.userCreateCount += 1; throw new Error("creating a User is forbidden in this fixture"); },
  };

  readonly humanIdentityBinding = {
    count: async ({ where }: any) => this.humanIdentityBindings.filter(row => row.userId === where.OR[0].userId || row.emailNormalized === where.OR[1].emailNormalized).length,
  };

  readonly passwordCredential = {
    count: async ({ where }: any) => this.passwordCredentials.filter(row => row.userId === where.userId).length,
    create: async () => { this.passwordCreateCount += 1; throw new Error("creating a PasswordCredential is forbidden in this fixture"); },
  };

  readonly humanAuthChallenge = {
    count: async ({ where }: any) => this.challenges.filter(row => row.nativeUserId === where.OR[0].nativeUserId || row.nativeMembershipId === where.OR[1].nativeMembershipId || row.emailNormalized === where.OR[2].emailNormalized).length,
  };

  readonly repositoryAlias = {
    count: async () => this.aliases.length,
    findMany: async ({ where }: any) => this.aliases.filter(row => row.workspaceId === where.workspaceId && row.kind === where.kind),
    create: async ({ data }: any) => { this.aliases.push({ ...data }); return data; },
  };

  readonly membershipRepositoryAssignment = {
    count: async () => this.assignments.length,
    findMany: async ({ where }: any) => this.assignments
      .filter(row => row.organizationId === where.organizationId && row.workspaceId === where.workspaceId && row.membershipId === where.membershipId)
      .map(row => ({ ...row, repository: { ...this.repositories.find(repository => repository.id === row.repositoryId)!, repositoryAliases: this.aliases.filter(alias => alias.repositoryId === row.repositoryId && alias.kind === "CANONICAL") } })),
    create: async ({ data }: any) => { this.assignments.push({ ...data }); return data; },
  };

  readonly auditEvent = {
    findFirst: async ({ where }: any) => this.audits.find(row => row.organizationId === where.organizationId && row.action === where.action && row.resourceType === where.resourceType && row.resourceId === where.resourceId) ?? null,
    findMany: async ({ where }: any) => this.audits.filter(row => row.organizationId === where.organizationId && row.action === where.action && row.resourceType === where.resourceType && row.resourceId === where.resourceId),
    create: async ({ data, select }: any) => {
      const row = { ...data, createdAt: new Date() };
      this.audits.push(row);
      return select ? { id: row.id } : row;
    },
  };

  readonly device = { create: async () => { this.deviceCreateCount += 1; throw new Error("creating a Device is forbidden in this fixture"); } };
  readonly controlSession = { create: async () => { this.sessionCreateCount += 1; throw new Error("creating a Session is forbidden in this fixture"); } };

  async $transaction<T>(callback: (tx: this) => Promise<T>, options?: { isolationLevel?: string }): Promise<T> {
    this.transactionIsolation = options?.isolationLevel;
    return callback(this);
  }
}

function nativeAuthRuntime(db: PartialProductionFixture): NativeHumanAuthRuntime {
  return {
    config: {
      enabled: true,
      issuer: "https://auth.planloop.example",
      audience: "planloop-desktop",
      organizationId,
      subjectHashSecret,
      signingSecret: "native-auth-test-signing-secret-32-bytes",
    },
    store: {
      createChallengeWithRateLimit: async () => ({ allowed: false, record: null }),
      findChallengeByTransaction: async () => null,
      consumeChallenge: async () => null,
      authorizeWithPassword: async () => null,
      consumeAuthorizationCode: async () => null,
    } as any,
    identityStore: new PrismaNativeHumanAuthIdentityStore(db as unknown as PrismaClient),
  };
}

describe("native owner authority reconciliation integration", () => {
  it("loads only the dedicated command scope and fails before reading state when the key is wrong", async () => {
    expect(loadNativeOwnerAuthorityReconciliationConfig({ NODE_ENV: "test" })).toBeNull();
    const loaded = loadNativeOwnerAuthorityReconciliationConfig({
      PLANLOOP_NATIVE_OWNER_RECONCILIATION_ENABLED: "true",
      PLANLOOP_NATIVE_OWNER_RECONCILIATION_OPERATION_ID: operationId,
      PLANLOOP_NATIVE_OWNER_RECONCILIATION_ORGANIZATION_ID: organizationId,
      PLANLOOP_NATIVE_OWNER_RECONCILIATION_OPERATOR_KEY_SHA256: config().operatorKeySha256,
    });
    expect(loaded).toEqual(config());
    expect(() => loadNativeOwnerAuthorityReconciliationConfig({
      PLANLOOP_NATIVE_OWNER_RECONCILIATION_ENABLED: "true",
      PLANLOOP_NATIVE_OWNER_RECONCILIATION_OPERATION_ID: operationId,
      PLANLOOP_NATIVE_OWNER_RECONCILIATION_ORGANIZATION_ID: organizationId,
      PLANLOOP_NATIVE_OWNER_RECONCILIATION_OPERATOR_KEY_SHA256: "not-a-digest",
    })).toThrowError("PLANLOOP_NATIVE_OWNER_RECONCILIATION_OPERATOR_KEY_SHA256");

    let inspections = 0;
    const runtime = {
      config: config(),
      persistence: {
        inspect: async () => { inspections += 1; throw new Error("inspection must not run for an invalid key"); },
        reconcile: async () => { throw new Error("reconcile must not run for an invalid key"); },
      },
    };
    await expect(reconcileNativeOwnerAuthority(runtime, "wrong-native-owner-key-fixture-value"))
      .rejects.toMatchObject({ code: "NATIVE_OWNER_RECONCILIATION_OPERATOR_KEY_INVALID" });
    expect(inspections).toBe(0);
  });

  it("reconciles the existing owner, resolves that native principal, and discovers the assigned canonical repository", async () => {
    const db = new PartialProductionFixture();
    const runtime = { config: config(), persistence: new PrismaNativeOwnerAuthorityReconciliationStore(db as unknown as PrismaClient) };

    const result = await reconcileNativeOwnerAuthority(runtime, operatorKey);
    expect(result).toMatchObject({
      status: "RECONCILED",
      idempotentReplay: false,
      organizationId,
      workspaceId,
      userId,
      membershipId,
      repositoryId,
      canonicalEmailBound: true,
      canonicalAlias: CANONICAL_NATIVE_REPOSITORY_ALIAS,
      repositoryAssignedToExistingOwner: true,
      createdUser: false,
      createdMembership: false,
      createdRepository: false,
      createdCanonicalAlias: true,
      createdMembershipRepositoryAssignment: true,
      createdPasswordCredential: false,
      createdDevice: false,
      createdSession: false,
    });
    expect(db.transactionIsolation).toBe("Serializable");
    expect(db.users).toHaveLength(1);
    expect(db.memberships).toHaveLength(1);
    expect(db.repositories).toHaveLength(1);
    expect(db.aliases).toEqual([{
      id: expect.any(String),
      organizationId,
      workspaceId,
      repositoryId,
      kind: "CANONICAL",
      alias: "planloop",
      normalizedAlias: "planloop",
    }]);
    expect(db.assignments).toEqual([{
      id: expect.any(String),
      organizationId,
      workspaceId,
      membershipId,
      repositoryId,
    }]);
    expect(db.userCreateCount).toBe(0);
    expect(db.membershipCreateCount).toBe(0);
    expect(db.repositoryCreateCount).toBe(0);
    expect(db.passwordCreateCount).toBe(0);
    expect(db.deviceCreateCount).toBe(0);
    expect(db.sessionCreateCount).toBe(0);
    expect(db.audits).toHaveLength(1);
    expect(JSON.stringify(db.audits[0]!.metadata)).not.toContain(operatorKey);

    const principal = await resolveNativeHumanPrincipalByEmail(nativeAuthRuntime(db), CANONICAL_NATIVE_ACCOUNT_EMAIL);
    expect(principal).toMatchObject({ organizationId, userId, membershipId, emailNormalized: CANONICAL_NATIVE_ACCOUNT_EMAIL });
    const nativeIdentity = {
      subject: `planloop-native-user:${userId}`,
      normalizedIssuer: "https://auth.planloop.example",
      organizationId,
      providerBindingId: PLANLOOP_NATIVE_HUMAN_AUTH_PROVIDER_ID,
      tenantClaimValue: null,
      claims: {
        pl_identity_authority: "PLANLOOP_NATIVE",
        pl_org: organizationId,
        pl_user: principal!.userId,
        pl_membership: principal!.membershipId,
      },
    } as unknown as ValidatedCloudIdentity;

    const resolvers = createFreshSessionDiscoveryResolvers({ prisma: db as unknown as PrismaClient, subjectHashSecret });
    const workspaces = await resolvers.resolveFreshSessionWorkspaces(nativeIdentity);
    expect(workspaces).toMatchObject({
      identityResolution: "NEW_ONLY",
      userId,
      workspaces: [{ organizationId, workspaceId, membershipId, role: "workspace_owner", status: "ACTIVE", displayName: "FoodieBro" }],
      truncated: false,
    });
    const repositories = await resolvers.resolveFreshSessionRepositories(nativeIdentity, workspaceId);
    expect(repositories).toEqual({
      repositories: [{ organizationId, workspaceId, repositoryId, canonicalAlias: "planloop", displayName: "PlanLoop", status: "ACTIVE" }],
      truncated: false,
    });
    expect(repositories.repositories).toHaveLength(1);

    const replay = await reconcileNativeOwnerAuthority(runtime, operatorKey);
    expect(replay.status).toBe("ALREADY_RECONCILED");
    expect(replay.idempotentReplay).toBe(true);
    expect(db.aliases).toHaveLength(1);
    expect(db.assignments).toHaveLength(1);
    expect(db.audits).toHaveLength(1);
  });

  it("fails closed when a prior alias or assignment makes the zero-state preflight false", async () => {
    const db = new PartialProductionFixture();
    db.aliases.push({ id: "alias-existing", organizationId, workspaceId, repositoryId, kind: "CANONICAL", alias: "planloop", normalizedAlias: "planloop" });
    db.assignments.push({ id: "assignment-existing", organizationId, workspaceId, membershipId, repositoryId });
    const runtime = { config: config(), persistence: new PrismaNativeOwnerAuthorityReconciliationStore(db as unknown as PrismaClient) };

    await expect(reconcileNativeOwnerAuthority(runtime, operatorKey)).rejects.toMatchObject({ code: "NATIVE_OWNER_RECONCILIATION_STATE_CONFLICT" });
    expect(db.users[0]!.emailNormalized).toBeNull();
    expect(db.assignments).toHaveLength(1);
    expect(db.audits).toHaveLength(0);
  });
});
