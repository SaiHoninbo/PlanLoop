import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it, beforeAll, afterAll, beforeEach } from "vitest";
import { exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import { PrismaClient } from "@prisma/client";
import { admitPlatformBootstrap, PLATFORM_BOOTSTRAP_KEY, type PlatformBootstrapConfig, type PlatformBootstrapRuntime } from "../src/platformBootstrapService.js";
import { JwksResolver } from "../src/jwksResolver.js";
import { PrismaMembershipStore } from "../src/stores/prismaMembershipStore.js";

const run = process.env.TEST_DATABASE_URL ? describe : describe.skip;
const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL ?? "postgresql://invalid" } } });

run("platform authority bootstrap integration", () => {
  let privateKey: Awaited<ReturnType<typeof generateKeyPair>>["privateKey"];
  let publicJwk: JWK;
  const issuer = "https://bootstrap-idp.example";
  const audience = "planloop-bootstrap";
  const operatorKey = "platform-bootstrap-operator-key";
  const subjectHashSecret = "platform-bootstrap-subject-hash-secret-32-bytes";

  const config = (operationId: string): PlatformBootstrapConfig => ({
    enabled: true,
    operationId,
    operatorKeySha256: createHash("sha256").update(operatorKey).digest("hex"),
    trustRoot: {
      normalizedIssuer: issuer,
      canonicalAudience: audience,
      resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
      tenantClaimName: null,
      canonicalTenantClaimValue: null,
      jwksUri: "https://bootstrap-idp.example/.well-known/jwks.json",
      allowedAlgorithms: ["RS256"],
      authorizationEndpoint: "https://bootstrap-idp.example/authorize",
      tokenEndpoint: "https://bootstrap-idp.example/token",
      oauthClientId: "planloop-bootstrap",
      oauthScopes: ["openid", "profile"],
      pkceMethod: "S256",
      redirectUri: "https://planloop.example/bootstrap/callback",
    },
  });

  const token = async (subject = "real-owner-subject", options: { issuer?: string; audience?: string; expirationTime?: string | number } = {}): Promise<string> => new SignJWT({})
    .setProtectedHeader({ alg: "RS256", kid: "bootstrap-key" })
    .setIssuer(options.issuer ?? issuer)
    .setAudience(options.audience ?? audience)
    .setSubject(subject)
    .setIssuedAt()
    .setExpirationTime(options.expirationTime ?? "10m")
    .sign(privateKey);

  const runtime = (operationId: string): PlatformBootstrapRuntime => ({
    config: config(operationId),
    prisma: db,
    jwks: { resolve: async () => [publicJwk] } as unknown as JwksResolver,
    subjectHashSecret,
  });

  const request = (operationId: string, workspaceDisplayName = "PlanLoop Workspace") => ({
    operationId,
    organizationSlug: "planloop",
    organizationDisplayName: "PlanLoop",
    workspaceSlug: "main",
    workspaceDisplayName,
  });

  const reset = async (): Promise<void> => {
    await db.$executeRawUnsafe(`TRUNCATE TABLE "Organization", "User", "PlatformBootstrapGuard" CASCADE`);
  };

  beforeAll(async () => {
    const pair = await generateKeyPair("RS256");
    privateKey = pair.privateKey;
    publicJwk = await exportJWK(pair.publicKey);
  });

  beforeEach(async () => {
    await reset();
  });

  afterAll(async () => {
    await reset();
    await db.$disconnect();
  });

  it("creates the complete platform authority chain from an empty database", async () => {
    const operationId = randomUUID();
    const result = await admitPlatformBootstrap(runtime(operationId), request(operationId), operatorKey, await token());
    expect(result.created).toBe(true);
    expect(result.status).toBe("CONSUMED");
    expect(result.organizationId).toBeTruthy();
    expect(await db.organization.count()).toBe(1);
    expect(await db.workspace.count()).toBe(1);
    expect(await db.organizationIdentityProvider.count()).toBe(1);
    expect(await db.user.count()).toBe(1);
    expect(await db.membership.count()).toBe(1);
    expect(await db.membership.findFirst()).toMatchObject({ role: "workspace_owner", status: "ACTIVE" });
    const membershipStore = new PrismaMembershipStore(db, subjectHashSecret);
    await expect(membershipStore.resolveMembership({ subject: "real-owner-subject", normalizedIssuer: issuer, organizationId: result.organizationId, providerBindingId: result.providerId, tenantClaimValue: null, claims: {} }, result.workspaceId)).resolves.toMatchObject({ membershipActive: true, role: "workspace_owner", membershipId: result.membershipId });
  });

  it("supports exact replay, rejects conflicts, and fails closed after initialization", async () => {
    const operationId = randomUUID();
    const first = await admitPlatformBootstrap(runtime(operationId), request(operationId), operatorKey, await token());
    const replay = await admitPlatformBootstrap(runtime(operationId), request(operationId), operatorKey, await token());
    expect(replay.created).toBe(false);
    expect(replay.guardId).toBe(first.guardId);
    await expect(admitPlatformBootstrap(runtime(operationId), request(operationId, "Different"), operatorKey, await token())).rejects.toMatchObject({ code: "PLATFORM_BOOTSTRAP_IDEMPOTENCY_CONFLICT" });
    const otherOperation = randomUUID();
    await expect(admitPlatformBootstrap(runtime(otherOperation), request(otherOperation), operatorKey, await token())).rejects.toMatchObject({ code: "PLATFORM_ALREADY_INITIALIZED" });
  });

  it("rejects invalid operator or provider credentials without rows", async () => {
    const operationId = randomUUID();
    await expect(admitPlatformBootstrap(runtime(operationId), request(operationId), "wrong", await token())).rejects.toMatchObject({ code: "OPERATOR_KEY_INVALID" });
    await expect(admitPlatformBootstrap(runtime(operationId), request(operationId), operatorKey, "not-a-jwt")).rejects.toMatchObject({ code: "INVALID_ACCESS_TOKEN" });
    await expect(admitPlatformBootstrap(runtime(operationId), request(operationId), operatorKey, await token("owner", { audience: "untrusted-audience" }))).rejects.toMatchObject({ code: "ACCESS_TOKEN_NOT_AUTHORIZED" });
    await expect(admitPlatformBootstrap(runtime(operationId), request(operationId), operatorKey, await token("owner", { issuer: "https://untrusted-idp.example" }))).rejects.toMatchObject({ code: "ACCESS_TOKEN_NOT_AUTHORIZED" });
    await expect(admitPlatformBootstrap(runtime(operationId), request(operationId), operatorKey, await token("owner", { expirationTime: Math.floor(Date.now() / 1000) - 60 }))).rejects.toMatchObject({ code: "ACCESS_TOKEN_NOT_AUTHORIZED" });
    expect(await db.organization.count()).toBe(0);
    expect(await db.platformBootstrapGuard.count()).toBe(0);
  });

  it("allows exactly one concurrent winner", async () => {
    const firstOperation = randomUUID();
    const secondOperation = randomUUID();
    const [first, second] = await Promise.allSettled([
      admitPlatformBootstrap(runtime(firstOperation), request(firstOperation), operatorKey, await token("owner-a")),
      admitPlatformBootstrap(runtime(secondOperation), request(secondOperation), operatorKey, await token("owner-b")),
    ]);
    const fulfilled = [first, second].filter((item): item is PromiseFulfilledResult<Awaited<ReturnType<typeof admitPlatformBootstrap>>> => item.status === "fulfilled");
    const rejected = [first, second].filter((item): item is PromiseRejectedResult => item.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0].reason as { code?: string }).code).toMatch(/PLATFORM_BOOTSTRAP_CONCURRENT_CONFLICT|PLATFORM_ALREADY_INITIALIZED/);
  });

  it("rejects partial platform state before creating any bootstrap rows", async () => {
    await db.organization.create({ data: { id: randomUUID(), slug: "partial", displayName: "Partial" } });
    const operationId = randomUUID();
    await expect(admitPlatformBootstrap(runtime(operationId), request(operationId), operatorKey, await token())).rejects.toMatchObject({ code: "PLATFORM_PARTIAL_STATE" });
    expect(await db.platformBootstrapGuard.count()).toBe(0);
  });

  it("rejects immutable audit update and delete attempts", async () => {
    const operationId = randomUUID();
    const result = await admitPlatformBootstrap(runtime(operationId), request(operationId), operatorKey, await token());
    await expect(db.platformBootstrapAuditEvent.update({ where: { guardId: result.guardId }, data: { action: "TAMPERED" } })).rejects.toThrow();
    await expect(db.platformBootstrapAuditEvent.delete({ where: { guardId: result.guardId } })).rejects.toThrow();
  });
});
