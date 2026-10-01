import { createHash } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { createFreshSessionDiscoveryResolvers } from "../src/freshSessionWorkContextDiscoveryService.js";
import { InMemoryNativeHumanAuthStore, validateNativePlanLoopHumanBearer, type NativeHumanAuthRuntime } from "../src/nativeHumanAuthService.js";
import { CANONICAL_NATIVE_ACCOUNT_EMAIL } from "../src/nativeIdentityConstants.js";
import { bootstrapNativeOwnerPassword, loadNativeOwnerPasswordBootstrapConfig, type NativeOwnerPasswordBootstrapConfig } from "../src/nativeOwnerPasswordBootstrapService.js";
import { verifyPlanLoopPassword } from "../src/passwordAuthService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";
import { PrismaMembershipStore } from "../src/stores/prismaMembershipStore.js";
import { PrismaNativeHumanAuthIdentityStore } from "../src/stores/prismaNativeHumanAuthStore.js";
import { PrismaNativeOwnerPasswordBootstrapStore } from "../src/stores/prismaNativeOwnerPasswordBootstrapStore.js";
import { PrismaPasswordCredentialStore } from "../src/stores/prismaPasswordCredentialStore.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const userId = "33333333-3333-4333-8333-333333333333";
const membershipId = "44444444-4444-4444-8444-444444444444";
const repositoryId = "55555555-5555-4555-8555-555555555555";
const operationId = "66666666-6666-4666-8666-666666666666";
const operatorKey = "native-owner-password-bootstrap-fixture-key-0001";
const password = "local final owner password 2026";
const issuer = "https://planloop.example";
const subjectHashSecret = "native-password-bootstrap-subject-secret-32-bytes";
const config: NativeOwnerPasswordBootstrapConfig = { organizationId, operationId, operatorKeySha256: createHash("sha256").update(operatorKey).digest("hex") };

function matches(row: any, where: any): boolean {
  return Object.entries(where ?? {}).every(([key, value]: [string, any]) => {
    if (key === "OR") return value.some((item: any) => matches(row, item));
    if (value && typeof value === "object" && !(value instanceof Date)) {
      if ("some" in value) return row[key]?.some((item: any) => matches(item, value.some));
      return row[key] !== null && row[key] !== undefined && matches(row[key], value);
    }
    return row[key] === value;
  });
}
function project(row: any, select: any): any {
  if (!row) return null;
  if (!select) return { ...row };
  return Object.fromEntries(Object.entries(select).map(([key, value]: [string, any]) => [key, value === true ? row[key] : Array.isArray(row[key])
    ? row[key].filter((item: any) => matches(item, value.where)).map((item: any) => project(item, value.select)) : project(row[key], value.select)]));
}

/** Production-shaped rows; real Prisma adapters execute against this disposable transactional fixture. */
class OwnerFixture {
  organizations = [{ id: organizationId, active: true, slug: "foodiebro", displayName: "FoodieBro" }];
  workspaces = [{ id: workspaceId, organizationId, active: true, slug: "main", displayName: "Main" }];
  users = [{ id: userId, active: true, emailNormalized: CANONICAL_NATIVE_ACCOUNT_EMAIL as string }];
  memberships = [{ id: membershipId, userId, workspaceId, status: "ACTIVE", role: "workspace_owner", createdAt: new Date() }];
  repositories = [{ id: repositoryId, organizationId, workspaceId, status: "ACTIVE", logicalKey: "planloop", displayName: "PlanLoop", normalizedRemoteIdentity: null, defaultBranch: "main" }];
  aliases = [{ organizationId, workspaceId, repositoryId, kind: "CANONICAL", alias: "planloop", normalizedAlias: "planloop" }];
  assignments = [{ organizationId, workspaceId, membershipId, repositoryId }];
  credentials: any[] = [];
  bindings: any[] = [];
  challenges: any[] = [];
  audits: any[] = [];
  credentialReads: any[] = [];
  transactionOptions: any;
  beforeTransaction?: () => void;
  raceInsert = false;
  auditFailure = false;
  creates = 0;
  upsert = vi.fn(async () => { throw new Error("bootstrap must not upsert"); });

  private workspaceRows() { return this.workspaces.map(row => ({ ...row, organization: this.organizations.find(org => org.id === row.organizationId) })); }
  private membershipRows() { return this.memberships.map(row => ({ ...row, user: this.users.find(user => user.id === row.userId), workspace: this.workspaceRows().find(ws => ws.id === row.workspaceId) })); }
  private userRows() { return this.users.map(row => ({ ...row, memberships: this.membershipRows().filter(member => member.userId === row.id) })); }
  private repositoryRows() { return this.repositories.map(row => ({ ...row, repositoryAliases: this.aliases.filter(alias => alias.repositoryId === row.id), membershipAssignments: this.assignments.filter(assignment => assignment.repositoryId === row.id) })); }
  private model(rows: () => any[]) {
    return {
      count: async ({ where }: any = {}) => rows().filter(row => matches(row, where)).length,
      findMany: async ({ where, select, take }: any = {}) => rows().filter(row => matches(row, where)).slice(0, take).map(row => project(row, select)),
      findUnique: async ({ where, select }: any) => project(rows().find(row => matches(row, where)), select),
      findFirst: async ({ where, select }: any) => project(rows().find(row => matches(row, where)), select),
    };
  }
  organization = this.model(() => this.organizations);
  workspace = this.model(() => this.workspaceRows());
  user = this.model(() => this.userRows());
  membership = this.model(() => this.membershipRows());
  logicalRepository = this.model(() => this.repositoryRows());
  repositoryAlias = this.model(() => this.aliases);
  membershipRepositoryAssignment = this.model(() => this.assignments.map(row => ({ ...row, repository: this.repositoryRows().find(repo => repo.id === row.repositoryId) })));
  humanIdentityBinding = this.model(() => this.bindings);
  humanAuthChallenge = this.model(() => this.challenges);
  device = this.model(() => []);
  controlSession = this.model(() => []);
  passwordCredential = {
    count: async ({ where }: any) => this.credentials.filter(row => matches(row, where)).length,
    findUnique: async (query: any) => {
      this.credentialReads.push(query);
      return project(this.credentials.find(row => matches(row, query.where)), query.select);
    },
    create: async ({ data }: any) => {
      if (this.raceInsert || this.credentials.some(row => row.userId === data.userId)) throw new Prisma.PrismaClientKnownRequestError("fixture unique constraint", { code: "P2002", clientVersion: "6.15.0" });
      this.creates += 1;
      const row = { ...data };
      this.credentials.push(row);
      return row;
    },
    upsert: this.upsert,
    update: async ({ where, data }: any) => { const row = this.credentials.find(item => matches(item, where)); Object.assign(row, data); return row; },
  };
  auditEvent = {
    count: async ({ where }: any) => this.audits.filter(row => matches(row, where)).length,
    create: async ({ data }: any) => {
      if (this.auditFailure) throw new Error("fixture audit unavailable");
      this.audits.push({ ...data });
      return { id: data.id };
    },
  };
  async $transaction<T>(callback: (tx: this) => Promise<T>, options?: any): Promise<T> {
    this.beforeTransaction?.();
    this.transactionOptions = options;
    const before = structuredClone({ credentials: this.credentials, audits: this.audits });
    try { return await callback(this); }
    catch (error) { this.credentials = before.credentials; this.audits = before.audits; throw error; }
  }
  asPrisma(): PrismaClient { return this as unknown as PrismaClient; }
  runtime() { return { config, persistence: new PrismaNativeOwnerPasswordBootstrapStore(this.asPrisma()) }; }
  nativeAuth(): NativeHumanAuthRuntime {
    const passwordStore = new PrismaPasswordCredentialStore(this.asPrisma());
    return {
      config: { enabled: true, organizationId, issuer, audience: "planloop-desktop", subjectHashSecret, signingSecret: "native-password-bootstrap-signing-secret-32-bytes" },
      store: new InMemoryNativeHumanAuthStore(), identityStore: new PrismaNativeHumanAuthIdentityStore(this.asPrisma()),
      passwordAuth: { config: { enabled: true }, store: passwordStore },
      // Deliberately no email delivery, external IdP, or Access runtime.
    };
  }
}

describe("native canonical owner first-password bootstrap", () => {
  it("creates one credential and follows the same native identity through HTTP login, account, admin and repository readback without email", async () => {
    const db = new OwnerFixture();
    const secret = { value: password };
    const readPassword = vi.fn(async () => secret);
    const logs = [vi.spyOn(console, "log").mockImplementation(() => undefined), vi.spyOn(console, "error").mockImplementation(() => undefined), vi.spyOn(console, "warn").mockImplementation(() => undefined)];
    try {
      const result = await bootstrapNativeOwnerPassword(db.runtime(), operatorKey, readPassword);
      expect(result).toMatchObject({ status: "PASSWORD_CREDENTIAL_CREATED", organizationId, workspaceId, userId, membershipId, repositoryId, credentialExists: true, active: true, failedAttempts: 0, lockedUntil: null });
      expect(result.passwordChangedAt).toMatch(/^\d{4}-/u);
      expect(secret.value).toBe("");
      expect(db.credentials).toHaveLength(1);
      expect(db.credentials[0].mustChangePassword).toBe(false);
      expect(db.credentials[0].passwordHash).toMatch(/^scrypt-v1\$/u);
      expect(await verifyPlanLoopPassword(password, db.credentials[0].passwordHash)).toBe(true);
      expect(db.upsert).not.toHaveBeenCalled();
      expect(db.transactionOptions.isolationLevel).toBe("Serializable");
      expect(db.credentialReads).toEqual([{ where: { userId }, select: { userId: true, active: true, failedAttempts: true, lockedUntil: true, passwordChangedAt: true, mustChangePassword: true } }]);
      expect(db.audits).toHaveLength(1);
      expect(db.audits[0]).toMatchObject({ action: "NATIVE_OWNER_PASSWORD_BOOTSTRAP", resourceId: operationId, metadata: { operationId, organizationId, workspaceId, userId, membershipId, actorKind: "TRUSTED_SERVER_COMMAND", result: "PASSWORD_CREDENTIAL_CREATED" } });
      const native = db.nativeAuth();
      const discovery = createFreshSessionDiscoveryResolvers({ prisma: db.asPrisma(), subjectHashSecret });
      const memberships = new PrismaMembershipStore(db.asPrisma(), subjectHashSecret);
      const app = buildCloudApp({ providerStore: new InMemoryProviderCandidateStore([]), deviceStore: new InMemoryDeviceStore(), nativeHumanAuth: native, humanAuthMode: "NATIVE_ONLY", cloudAdministrationPrisma: db.asPrisma(), ...discovery, resolveMembership: (identity, id) => memberships.resolveMembership(identity, id) });
      try {
        expect((await app.inject({ method: "GET", url: "/v1/account" })).statusCode).toBe(401);
        expect((await app.inject({ method: "GET", url: "/v1/account", headers: { authorization: "Bearer invalid-token" } })).statusCode).toBe(401);
        expect((await app.inject({ method: "POST", url: "/v1/operator/native-owner-password-bootstrap" })).statusCode).toBe(404);
        const verifier = "B".repeat(43);
        const redirectUri = `${issuer}/admin/callback`;
        const query = new URLSearchParams({ response_type: "code", client_id: "planloop-cloud-admin", redirect_uri: redirectUri, scope: "openid", state: "bootstrap-admin", code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256" });
        const start = await app.inject({ method: "GET", url: `/v1/auth/human/authorize?${query}` });
        expect(start.statusCode).toBe(302);
        const verification = new URL(start.headers.location!);
        const login = await app.inject({ method: "POST", url: "/v1/auth/human/password", headers: { accept: "application/json" }, payload: { transaction_id: verification.searchParams.get("transaction_id"), state: "bootstrap-admin", email: CANONICAL_NATIVE_ACCOUNT_EMAIL, password } });
        expect(login.statusCode).toBe(200);
        const authorization = login.json();
        expect(authorization.code).toBeTypeOf("string");
        const token = await app.inject({ method: "POST", url: "/v1/auth/human/token", payload: { grant_type: "authorization_code", client_id: "planloop-cloud-admin", code: authorization.code, redirect_uri: redirectUri, code_verifier: verifier, state: authorization.state } });
        expect(token.statusCode).toBe(200);
        const identity = await validateNativePlanLoopHumanBearer(token.json().access_token, native);
        expect(identity.claims).toMatchObject({ pl_user: userId, pl_membership: membershipId, pl_org: organizationId });
        const headers = { authorization: `Bearer ${token.json().access_token}` };
        const account = await app.inject({ method: "GET", url: "/v1/account", headers });
        expect(account.statusCode).toBe(200);
        expect(account.headers["cache-control"]).toBe("no-store");
        expect(account.json()).toEqual({ account: { userId, membershipId, organizationId, email: CANONICAL_NATIVE_ACCOUNT_EMAIL } });
        const workspaces = await app.inject({ method: "GET", url: "/v1/admin/workspaces", headers });
        expect(workspaces.statusCode).toBe(200);
        expect(workspaces.json()).toMatchObject({ account: { userId }, workspaces: [{ workspaceId, membershipId, role: "workspace_owner", status: "ACTIVE" }] });
        const admin = await app.inject({ method: "GET", url: `/v1/admin/workspaces/${workspaceId}`, headers });
        expect(admin.statusCode).toBe(200);
        expect(admin.json()).toMatchObject({ account: { userId, email: CANONICAL_NATIVE_ACCOUNT_EMAIL }, actor: { membershipId, role: "workspace_owner" }, repositories: [{ id: repositoryId, assignedMembershipIds: [membershipId] }] });
        const repositories = await discovery.resolveFreshSessionRepositories(identity, workspaceId);
        expect(repositories.repositories).toMatchObject([{ repositoryId, canonicalAlias: "planloop" }]);
        for (const page of ["/account", "/admin"]) expect((await app.inject({ method: "GET", url: page })).statusCode).toBe(200);
        for (const output of [JSON.stringify(result), JSON.stringify(db.audits), account.body, admin.body, JSON.stringify(logs.map(log => log.mock.calls))]) {
          expect(output).not.toContain(password);
          expect(output).not.toContain(operatorKey);
          expect(output).not.toContain(db.credentials[0].passwordHash);
          expect(output).not.toMatch(/passwordHash|scrypt-v1|"salt"/u);
        }
        db.memberships[0]!.status = "SUSPENDED";
        const suspended = await app.inject({ method: "GET", url: "/v1/account", headers });
        expect(suspended.statusCode).toBe(401);
        expect(suspended.json().error).toBe("ACCESS_TOKEN_NOT_AUTHORIZED");
      } finally { await app.close(); }
    } finally { for (const log of logs) log.mockRestore(); }
  });

  it("rejects repeat execution without asking for a password or replacing the first credential", async () => {
    const db = new OwnerFixture();
    await bootstrapNativeOwnerPassword(db.runtime(), operatorKey, async () => ({ value: password }));
    const hash = db.credentials[0].passwordHash;
    const read = vi.fn(async () => ({ value: "another final password 2026" }));
    await expect(bootstrapNativeOwnerPassword(db.runtime(), operatorKey, read)).rejects.toMatchObject({ code: "NATIVE_OWNER_PASSWORD_BOOTSTRAP_ALREADY_PROVISIONED" });
    expect(read).not.toHaveBeenCalled();
    expect(db.credentials[0].passwordHash).toBe(hash);
    expect(db.creates).toBe(1);
    expect(db.audits).toHaveLength(1);
  });

  it("uses only purpose-bound configuration and rejects a wrong key before inspecting or reading secrets", async () => {
    expect(loadNativeOwnerPasswordBootstrapConfig({ PLANLOOP_NATIVE_OWNER_RECONCILIATION_ENABLED: "true" })).toBeNull();
    expect(loadNativeOwnerPasswordBootstrapConfig({ PLANLOOP_NATIVE_OWNER_PASSWORD_BOOTSTRAP_ENABLED: "true", PLANLOOP_NATIVE_OWNER_PASSWORD_BOOTSTRAP_OPERATION_ID: operationId, PLANLOOP_NATIVE_OWNER_PASSWORD_BOOTSTRAP_ORGANIZATION_ID: organizationId, PLANLOOP_NATIVE_OWNER_PASSWORD_BOOTSTRAP_OPERATOR_KEY_SHA256: config.operatorKeySha256 })).toEqual(config);
    expect(() => loadNativeOwnerPasswordBootstrapConfig({ PLANLOOP_NATIVE_OWNER_PASSWORD_BOOTSTRAP_ENABLED: "true" })).toThrow();
    const db = new OwnerFixture();
    const runtime = db.runtime();
    const inspect = vi.spyOn(runtime.persistence, "inspect");
    const read = vi.fn(async () => ({ value: password }));
    await expect(bootstrapNativeOwnerPassword(runtime, "wrong-purpose-operator-key-000000000", read)).rejects.toMatchObject({ code: "NATIVE_OWNER_PASSWORD_BOOTSTRAP_OPERATOR_REJECTED" });
    expect(inspect).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(db.credentials).toHaveLength(0);
  });

  it.each(["wrongEmail", "inactiveUser", "inactiveWorkspace", "wrongRole", "revokedMembership", "duplicateOwner", "duplicateEmail", "duplicateWorkspace", "duplicateRepository", "missingAlias", "ambiguousAlias", "wrongAlias", "missingAssignment", "crossRepositoryAssignment", "conflictingIdentity", "pendingChallenge", "wrongOrganization"])("fails closed before input for %s", async (state) => {
    const db = new OwnerFixture();
    if (state === "wrongEmail") db.users[0]!.emailNormalized = "other@example.test";
    if (state === "inactiveUser") db.users[0]!.active = false;
    if (state === "inactiveWorkspace") db.workspaces[0]!.active = false;
    if (state === "wrongRole") db.memberships[0]!.role = "workspace_admin";
    if (state === "revokedMembership") db.memberships[0]!.status = "REVOKED";
    if (state === "duplicateOwner") db.memberships.push({ ...db.memberships[0]!, id: "77777777-7777-4777-8777-777777777777" });
    if (state === "duplicateEmail") db.users.push({ ...db.users[0]!, id: "77777777-7777-4777-8777-777777777777" });
    if (state === "duplicateWorkspace") db.workspaces.push({ ...db.workspaces[0]!, id: "77777777-7777-4777-8777-777777777777" });
    if (state === "duplicateRepository") db.repositories.push({ ...db.repositories[0]!, id: "77777777-7777-4777-8777-777777777777" });
    if (state === "missingAlias") db.aliases = [];
    if (state === "ambiguousAlias") db.aliases.push({ ...db.aliases[0]! });
    if (state === "wrongAlias") db.aliases[0]!.normalizedAlias = "other";
    if (state === "missingAssignment") db.assignments = [];
    if (state === "crossRepositoryAssignment") db.assignments[0]!.repositoryId = "77777777-7777-4777-8777-777777777777";
    if (state === "conflictingIdentity") db.bindings.push({ userId, emailNormalized: CANONICAL_NATIVE_ACCOUNT_EMAIL });
    if (state === "pendingChallenge") db.challenges.push({ nativeUserId: userId, emailNormalized: CANONICAL_NATIVE_ACCOUNT_EMAIL });
    const runtime = db.runtime();
    if (state === "wrongOrganization") runtime.config = { ...config, organizationId: "88888888-8888-4888-8888-888888888888" };
    const read = vi.fn(async () => ({ value: password }));
    await expect(bootstrapNativeOwnerPassword(runtime, operatorKey, read)).rejects.toMatchObject({ code: "NATIVE_OWNER_PASSWORD_BOOTSTRAP_STATE_CONFLICT" });
    expect(read).not.toHaveBeenCalled();
    expect(db.credentials).toHaveLength(0);
    expect(db.audits).toHaveLength(0);
  });

  it("rechecks the pinned target after secret input and clears the secret on drift", async () => {
    const db = new OwnerFixture();
    const secret = { value: password };
    await expect(bootstrapNativeOwnerPassword(db.runtime(), operatorKey, async () => {
      db.memberships[0]!.id = "77777777-7777-4777-8777-777777777777";
      db.assignments[0]!.membershipId = db.memberships[0]!.id;
      return secret;
    })).rejects.toMatchObject({ code: "NATIVE_OWNER_PASSWORD_BOOTSTRAP_STATE_CONFLICT" });
    expect(secret.value).toBe("");
    expect(db.credentials).toHaveLength(0);
  });

  it("never falls back to upsert when a concurrent credential wins", async () => {
    const db = new OwnerFixture();
    db.raceInsert = true;
    const secret = { value: password };
    await expect(bootstrapNativeOwnerPassword(db.runtime(), operatorKey, async () => secret)).rejects.toMatchObject({ code: "PASSWORD_CREDENTIAL_ALREADY_EXISTS" });
    expect(db.upsert).not.toHaveBeenCalled();
    expect(db.credentials).toHaveLength(0);
    expect(db.audits).toHaveLength(0);
    expect(secret.value).toBe("");
  });

  it("rolls back credential creation when the audit cannot be written", async () => {
    const db = new OwnerFixture();
    db.auditFailure = true;
    const secret = { value: password };
    await expect(bootstrapNativeOwnerPassword(db.runtime(), operatorKey, async () => secret)).rejects.toThrow("fixture audit unavailable");
    expect(db.credentials).toHaveLength(0);
    expect(db.audits).toHaveLength(0);
    expect(secret.value).toBe("");
  });
});
