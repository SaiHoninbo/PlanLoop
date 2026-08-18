import { PrismaClient } from "@prisma/client";
import { createHash } from "node:crypto";
import { exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { completeBootstrapOauth, startBootstrapOauth, type BootstrapOauthRuntime } from "../src/bootstrapOauthService.js";

const run = process.env.TEST_DATABASE_URL ? describe : describe.skip;
const operationIds = {
  persistence: "00000000-0000-4000-8000-000000000016",
  concurrent: "00000000-0000-4000-8000-000000000017",
  expiry: "00000000-0000-4000-8000-000000000018",
  positive: "00000000-0000-4000-8000-000000000019",
  nonceMismatch: "00000000-0000-4000-8000-000000000020",
  denial: "00000000-0000-4000-8000-000000000021",
  missingIat: "00000000-0000-4000-8000-000000000022",
  multiAudienceNoAzp: "00000000-0000-4000-8000-000000000023",
  wrongAzp: "00000000-0000-4000-8000-000000000024",
  untrustedExtraAudience: "00000000-0000-4000-8000-000000000025",
  canonicalAudienceOnly: "00000000-0000-4000-8000-000000000026",
  staleIat: "00000000-0000-4000-8000-000000000027",
  futureIat: "00000000-0000-4000-8000-000000000028",
  invalidIat: "00000000-0000-4000-8000-000000000029",
} as const;
const trustRoot = {
  normalizedIssuer: "https://bootstrap-idp.example",
  canonicalAudience: "planloop-bootstrap-resource",
  resolutionMode: "ISSUER_AUDIENCE_UNIQUE" as const,
  tenantClaimName: null,
  canonicalTenantClaimValue: null,
  jwksUri: "https://bootstrap-idp.example/.well-known/jwks.json",
  allowedAlgorithms: ["RS256"],
  authorizationEndpoint: "https://bootstrap-idp.example/authorize",
  tokenEndpoint: "https://bootstrap-idp.example/token",
  oauthClientId: "planloop-bootstrap-client",
  oauthScopes: ["openid", "profile"],
  pkceMethod: "S256",
  redirectUri: "https://planloop.example/bootstrap/callback",
};

run("bootstrap OAuth durable transaction integration", () => {
  // Vitest still evaluates a skipped suite's registration callback while
  // collecting tests. Do not construct Prisma with an undefined datasource
  // in the no-database run; the suite remains genuinely skipped at runtime.
  const prisma = process.env.TEST_DATABASE_URL
    ? new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL } } })
    : null;
  const runtime = (operationId: string, overrides: { fetchImpl?: typeof fetch; jwks?: JWK[] } = {}): BootstrapOauthRuntime => ({
    config: {
      enabled: true,
      cookieKey: Buffer.from("c".repeat(64), "hex"),
      ttlSeconds: 300,
      fetchImpl: overrides.fetchImpl ?? (async () => new Response(JSON.stringify({ id_token: "not-a-jwt" }), { status: 200, headers: { "content-type": "application/json" } })),
    },
    prisma: prisma!,
    platformBootstrap: {
      config: { enabled: true, operationId, operatorKeySha256: createHash("sha256").update("operator-key").digest("hex"), trustRoot },
      prisma: prisma!,
      jwks: { resolve: async () => overrides.jwks ?? [] } as any,
      subjectHashSecret: "12345678901234567890123456789012",
    },
  });
  const request = (operationId: string) => ({ operationId, organizationSlug: "integration", organizationDisplayName: "Integration", workspaceSlug: "main", workspaceDisplayName: "Main" });
  const signBootstrapToken = async (privateKey: any, claims: Record<string, unknown>, includeIat = true): Promise<string> => {
    let builder = new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: "bootstrap-key" })
      .setIssuer(trustRoot.normalizedIssuer)
      .setSubject("integration-owner")
      .setExpirationTime("5m");
    if (includeIat) builder = builder.setIssuedAt();
    return builder.sign(privateKey);
  };

  beforeAll(async () => { await expect(prisma!.bootstrapOidcTransaction.count()).resolves.toBe(0); });
  afterAll(async () => { await prisma?.$disconnect(); });

  it("persists state/challenge bindings without plaintext verifier material", async () => {
    const started = await startBootstrapOauth(runtime(operationIds.persistence), { ...request(operationIds.persistence), operatorKey: "operator-key" });
    const row = await prisma!.bootstrapOidcTransaction.findFirstOrThrow({ where: { operationId: operationIds.persistence } });
    const url = new URL(started.authorizationUrl);
    expect(row.status).toBe("PENDING");
    expect(row.stateHash).toHaveLength(64);
    expect(row.nonceHash).toHaveLength(64);
    expect(row.codeChallenge).toHaveLength(43);
    expect(row.redirectUri).toBe(trustRoot.redirectUri);
    expect(started.cookie).not.toContain(row.codeChallenge);
    expect(url.searchParams.get("code_challenge")).toBe(row.codeChallenge);
    await expect(prisma!.bootstrapOidcTransaction.update({ where: { id: row.id }, data: { issuer: "https://attacker.example" } })).rejects.toThrow(/immutable|transition/i);
    await expect(prisma!.bootstrapOidcTransaction.delete({ where: { id: row.id } })).rejects.toThrow(/immutable/i);
  });

  it("allows exactly one concurrent callback consumer and rejects the replay", async () => {
    const started = await startBootstrapOauth(runtime(operationIds.concurrent), { ...request(operationIds.concurrent), operatorKey: "operator-key" });
    const state = new URL(started.authorizationUrl).searchParams.get("state")!;
    const results = await Promise.allSettled([
      completeBootstrapOauth(runtime(operationIds.concurrent), { code: "one-time-code", state, cookieHeader: started.cookie }),
      completeBootstrapOauth(runtime(operationIds.concurrent), { code: "one-time-code", state, cookieHeader: started.cookie }),
    ]);
    const codes = results.map(result => result.status === "rejected" ? (result.reason as { code?: string }).code : "unexpected-success");
    expect(codes).toContain("BOOTSTRAP_CALLBACK_REPLAY");
    expect(codes).toContain("INVALID_ACCESS_TOKEN");
    await expect(prisma!.bootstrapOidcTransaction.count({ where: { status: "CONSUMED" } })).resolves.toBe(1);
  });

  it("marks an expired attempt and rejects it before token exchange", async () => {
    const started = await startBootstrapOauth(runtime(operationIds.expiry), { ...request(operationIds.expiry), operatorKey: "operator-key" });
    const state = new URL(started.authorizationUrl).searchParams.get("state")!;
    const row = await prisma!.bootstrapOidcTransaction.findFirstOrThrow({ where: { operationId: operationIds.expiry } });
    await prisma!.$executeRawUnsafe('ALTER TABLE "BootstrapOidcTransaction" DISABLE TRIGGER "BootstrapOidcTransaction_transition_guard"');
    await prisma!.$executeRaw`UPDATE "BootstrapOidcTransaction" SET "createdAt" = (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') - INTERVAL '2 seconds', "expiresAt" = (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') - INTERVAL '1 second' WHERE "id" = ${row.id}::uuid`;
    await prisma!.$executeRawUnsafe('ALTER TABLE "BootstrapOidcTransaction" ENABLE TRIGGER "BootstrapOidcTransaction_transition_guard"');
    await expect(completeBootstrapOauth(runtime(operationIds.expiry), { code: "code", state, cookieHeader: started.cookie })).rejects.toMatchObject({ code: "BOOTSTRAP_STATE_EXPIRED" });
    await expect(prisma!.bootstrapOidcTransaction.count({ where: { operationId: operationIds.expiry, status: "EXPIRED" } })).resolves.toBe(1);
  });

  it("binds denial state before revoking a pending attempt", async () => {
    const started = await startBootstrapOauth(runtime(operationIds.denial), { ...request(operationIds.denial), operatorKey: "operator-key" });
    const state = new URL(started.authorizationUrl).searchParams.get("state")!;
    await expect(completeBootstrapOauth(runtime(operationIds.denial), { error: "access_denied", cookieHeader: started.cookie })).rejects.toMatchObject({ code: "BOOTSTRAP_AUTHORIZATION_DENIED" });
    await expect(completeBootstrapOauth(runtime(operationIds.denial), { error: "access_denied", state: "forged-state", cookieHeader: started.cookie })).rejects.toMatchObject({ code: "BOOTSTRAP_AUTHORIZATION_DENIED" });
    await expect(prisma!.bootstrapOidcTransaction.count({ where: { operationId: operationIds.denial, status: "PENDING" } })).resolves.toBe(1);
    await expect(completeBootstrapOauth(runtime(operationIds.denial), { error: "access_denied", state, cookieHeader: started.cookie })).rejects.toMatchObject({ code: "BOOTSTRAP_AUTHORIZATION_DENIED" });
    await expect(prisma!.bootstrapOidcTransaction.count({ where: { operationId: operationIds.denial, status: "REVOKED" } })).resolves.toBe(1);
  });

  it("hands a signed OIDC id_token through the callback and enforces its nonce", async () => {
    const pair = await generateKeyPair("RS256");
    const publicJwk = await exportJWK(pair.publicKey);
    let expectedNonce = "";
    const fetchImpl: typeof fetch = async () => {
      const token = await signBootstrapToken(pair.privateKey, { nonce: expectedNonce, aud: [trustRoot.oauthClientId, trustRoot.canonicalAudience], azp: trustRoot.oauthClientId });
      return new Response(JSON.stringify({ id_token: token }), { status: 200, headers: { "content-type": "application/json" } });
    };
    const started = await startBootstrapOauth(runtime(operationIds.positive, { fetchImpl, jwks: [publicJwk] }), { ...request(operationIds.positive), operatorKey: "operator-key" });
    const authorization = new URL(started.authorizationUrl);
    expectedNonce = authorization.searchParams.get("nonce")!;
    const result = await completeBootstrapOauth(runtime(operationIds.positive, { fetchImpl, jwks: [publicJwk] }), { code: "signed-code", state: authorization.searchParams.get("state")!, cookieHeader: started.cookie });
    expect(result.readback.created).toBe(true);
    await expect(prisma!.organization.count()).resolves.toBe(1);

    let wrongNonce = "wrong-nonce";
    const wrongFetch: typeof fetch = async () => {
      const token = await signBootstrapToken(pair.privateKey, { nonce: wrongNonce, aud: trustRoot.oauthClientId });
      return new Response(JSON.stringify({ id_token: token }), { status: 200, headers: { "content-type": "application/json" } });
    };
    const mismatch = await startBootstrapOauth(runtime(operationIds.nonceMismatch, { fetchImpl: wrongFetch, jwks: [publicJwk] }), { ...request(operationIds.nonceMismatch), operatorKey: "operator-key" });
    const mismatchUrl = new URL(mismatch.authorizationUrl);
    await expect(completeBootstrapOauth(runtime(operationIds.nonceMismatch, { fetchImpl: wrongFetch, jwks: [publicJwk] }), { code: "wrong-nonce-code", state: mismatchUrl.searchParams.get("state")!, cookieHeader: mismatch.cookie })).rejects.toMatchObject({ code: "ACCESS_TOKEN_NOT_AUTHORIZED" });
    await expect(prisma!.organization.count()).resolves.toBe(1);
  });

  it("rejects missing iat, invalid audiences, and invalid multi-audience azp claims", async () => {
    const pair = await generateKeyPair("RS256");
    const publicJwk = await exportJWK(pair.publicKey);
    const cases: Array<{ operationId: string; claims: (nonce: string) => Record<string, unknown>; includeIat?: boolean }> = [
      { operationId: operationIds.missingIat, includeIat: false, claims: nonce => ({ nonce, aud: trustRoot.oauthClientId }) },
      { operationId: operationIds.multiAudienceNoAzp, claims: nonce => ({ nonce, aud: [trustRoot.oauthClientId, trustRoot.canonicalAudience] }) },
      { operationId: operationIds.wrongAzp, claims: nonce => ({ nonce, aud: [trustRoot.oauthClientId, trustRoot.canonicalAudience], azp: "untrusted-client" }) },
      { operationId: operationIds.untrustedExtraAudience, claims: nonce => ({ nonce, aud: [trustRoot.oauthClientId, "untrusted-audience"], azp: trustRoot.oauthClientId }) },
      { operationId: operationIds.canonicalAudienceOnly, claims: nonce => ({ nonce, aud: trustRoot.canonicalAudience }) },
      { operationId: operationIds.staleIat, includeIat: false, claims: nonce => ({ nonce, aud: trustRoot.oauthClientId, iat: Math.floor(Date.now() / 1_000) - 601 }) },
      { operationId: operationIds.futureIat, includeIat: false, claims: nonce => ({ nonce, aud: trustRoot.oauthClientId, iat: Math.floor(Date.now() / 1_000) + 601 }) },
      { operationId: operationIds.invalidIat, includeIat: false, claims: nonce => ({ nonce, aud: trustRoot.oauthClientId, iat: "not-a-number" }) },
    ];

    for (const testCase of cases) {
      let expectedNonce = "";
      const fetchImpl: typeof fetch = async () => {
        const token = await signBootstrapToken(pair.privateKey, testCase.claims(expectedNonce), testCase.includeIat !== false);
        return new Response(JSON.stringify({ id_token: token }), { status: 200, headers: { "content-type": "application/json" } });
      };
      const started = await startBootstrapOauth(runtime(testCase.operationId, { fetchImpl, jwks: [publicJwk] }), { ...request(testCase.operationId), operatorKey: "operator-key" });
      const authorization = new URL(started.authorizationUrl);
      expectedNonce = authorization.searchParams.get("nonce")!;
      await expect(completeBootstrapOauth(runtime(testCase.operationId, { fetchImpl, jwks: [publicJwk] }), { code: "invalid-claims-code", state: authorization.searchParams.get("state")!, cookieHeader: started.cookie })).rejects.toMatchObject({ code: "ACCESS_TOKEN_NOT_AUTHORIZED" });
    }
  });
});
