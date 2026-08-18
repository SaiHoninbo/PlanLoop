import { createDecipheriv, createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { completeBootstrapOauth, startBootstrapOauth, type BootstrapOauthConfig, type BootstrapOauthRuntime } from "../src/bootstrapOauthService.js";

const key = Buffer.from("b".repeat(64), "hex");
const operationId = "00000000-0000-4000-8000-000000000015";
const trustRoot = {
  normalizedIssuer: "https://bootstrap-idp.example",
  canonicalAudience: "planloop-bootstrap",
  resolutionMode: "ISSUER_AUDIENCE_UNIQUE" as const,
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
};

function request() {
  return {
    operationId,
    organizationSlug: "planloop",
    organizationDisplayName: "PlanLoop",
    workspaceSlug: "main",
    workspaceDisplayName: "Main",
  };
}

function decodeCookie(cookieHeader: string): { attemptId: string; state: string; verifier: string; nonce: string } {
  const value = cookieHeader.split(";")[0].slice("planloop_bootstrap_oauth=".length);
  const [noncePart, ciphertextPart, tagPart] = value.split(".");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(noncePart, "base64url"));
  decipher.setAAD(Buffer.from("planloop-bootstrap-oidc-v1", "utf8"));
  decipher.setAuthTag(Buffer.from(tagPart, "base64url"));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(ciphertextPart, "base64url")), decipher.final()]).toString("utf8"));
}

function makeRuntime(overrides: Partial<BootstrapOauthConfig> = {}): { runtime: BootstrapOauthRuntime; tx: Record<string, any> } {
  const tx: Record<string, any> = {
    bootstrapOidcTransaction: {
      create: vi.fn().mockResolvedValue(undefined),
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
  };
  const prisma = {
    bootstrapOidcTransaction: tx.bootstrapOidcTransaction,
    $transaction: vi.fn(async (callback: (value: any) => Promise<unknown>) => callback(tx)),
  } as any;
  const platformBootstrap = {
    config: { enabled: true as const, operationId, operatorKeySha256: createHash("sha256").update("one-time-operator-key").digest("hex"), trustRoot },
    prisma,
    jwks: {} as any,
    subjectHashSecret: "12345678901234567890123456789012",
  };
  return {
    tx,
    runtime: {
      config: { enabled: true, cookieKey: key, ttlSeconds: 300, ...overrides },
      prisma,
      platformBootstrap,
    },
  };
}

describe("bootstrap OAuth callback transport", () => {
  it("creates a bounded durable attempt and an S256 authorization URL without exposing verifier material", async () => {
    const { runtime, tx } = makeRuntime();
    const started = await startBootstrapOauth(runtime, { ...request(), operatorKey: "one-time-operator-key" });
    const url = new URL(started.authorizationUrl);
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("audience")).toBe(trustRoot.canonicalAudience);
    expect(url.searchParams.get("nonce")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(url.searchParams.get("state")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(url.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(tx.bootstrapOidcTransaction.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ operationId, status: "PENDING" }) }));
    const cookie = decodeCookie(started.cookie);
    expect(started.cookie).not.toContain(cookie.verifier);
    expect(started.cookie).not.toContain(cookie.state);
  });

  it("rejects wrong state before touching the transaction ledger", async () => {
    const { runtime, tx } = makeRuntime();
    const started = await startBootstrapOauth(runtime, { ...request(), operatorKey: "one-time-operator-key" });
    await expect(completeBootstrapOauth(runtime, { code: "code", state: "wrong-state", cookieHeader: started.cookie })).rejects.toMatchObject({ code: "BOOTSTRAP_STATE_INVALID" });
    expect(tx.bootstrapOidcTransaction.findUnique).not.toHaveBeenCalled();
  });

  it("rejects a consumed callback replay deterministically", async () => {
    const { runtime, tx } = makeRuntime();
    const started = await startBootstrapOauth(runtime, { ...request(), operatorKey: "one-time-operator-key" });
    const cookie = decodeCookie(started.cookie);
    const state = new URL(started.authorizationUrl).searchParams.get("state")!;
    tx.bootstrapOidcTransaction.findUnique.mockResolvedValue({ id: "guard", attemptId: cookie.attemptId, operationId, stateHash: createHash("sha256").update(state).digest("hex"), nonceHash: createHash("sha256").update(cookie.nonce).digest("hex"), issuer: trustRoot.normalizedIssuer, audience: trustRoot.canonicalAudience, clientId: trustRoot.oauthClientId, redirectUri: trustRoot.redirectUri, status: "CONSUMED", expiresAt: new Date(Date.now() + 1000) });
    await expect(completeBootstrapOauth(runtime, { code: "code", state, cookieHeader: started.cookie })).rejects.toMatchObject({ code: "BOOTSTRAP_CALLBACK_REPLAY" });
  });

  it("marks an expired pending attempt terminal and rejects it", async () => {
    const { runtime, tx } = makeRuntime();
    const started = await startBootstrapOauth(runtime, { ...request(), operatorKey: "one-time-operator-key" });
    const cookie = decodeCookie(started.cookie);
    const state = new URL(started.authorizationUrl).searchParams.get("state")!;
    const pending = { id: "pending", attemptId: cookie.attemptId, operationId, stateHash: createHash("sha256").update(state).digest("hex"), nonceHash: createHash("sha256").update(cookie.nonce).digest("hex"), issuer: trustRoot.normalizedIssuer, audience: trustRoot.canonicalAudience, clientId: trustRoot.oauthClientId, redirectUri: trustRoot.redirectUri, status: "PENDING", expiresAt: new Date(Date.now() - 1000) };
    tx.bootstrapOidcTransaction.findUnique.mockResolvedValue(pending);
    tx.bootstrapOidcTransaction.update.mockResolvedValue({ ...pending, status: "EXPIRED", consumedAt: new Date(), consumedBy: "oauth-callback-expired" });
    await expect(completeBootstrapOauth(runtime, { code: "code", state, cookieHeader: started.cookie })).rejects.toMatchObject({ code: "BOOTSTRAP_STATE_EXPIRED" });
    expect(tx.bootstrapOidcTransaction.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "EXPIRED", consumedBy: "oauth-callback-expired" }) }));
  });

  it("rejects a denied callback without state before touching the transaction ledger", async () => {
    const { runtime, tx } = makeRuntime();
    const started = await startBootstrapOauth(runtime, { ...request(), operatorKey: "one-time-operator-key" });
    await expect(completeBootstrapOauth(runtime, { error: "access_denied", cookieHeader: started.cookie })).rejects.toMatchObject({ code: "BOOTSTRAP_AUTHORIZATION_DENIED" });
    expect(tx.bootstrapOidcTransaction.findUnique).not.toHaveBeenCalled();
    expect(tx.bootstrapOidcTransaction.update).not.toHaveBeenCalled();
  });

  it("rejects a forged denied callback state without revoking the valid pending attempt", async () => {
    const { runtime, tx } = makeRuntime();
    const started = await startBootstrapOauth(runtime, { ...request(), operatorKey: "one-time-operator-key" });
    const cookie = decodeCookie(started.cookie);
    const pending = { id: "pending-denial", attemptId: cookie.attemptId, operationId, stateHash: createHash("sha256").update(cookie.state).digest("hex"), nonceHash: createHash("sha256").update(cookie.nonce).digest("hex"), issuer: trustRoot.normalizedIssuer, audience: trustRoot.canonicalAudience, clientId: trustRoot.oauthClientId, redirectUri: trustRoot.redirectUri, status: "PENDING", expiresAt: new Date(Date.now() + 1000) };
    tx.bootstrapOidcTransaction.findUnique.mockResolvedValue(pending);
    await expect(completeBootstrapOauth(runtime, { error: "access_denied", state: "forged-state", cookieHeader: started.cookie })).rejects.toMatchObject({ code: "BOOTSTRAP_AUTHORIZATION_DENIED" });
    expect(tx.bootstrapOidcTransaction.findUnique).not.toHaveBeenCalled();
    expect(tx.bootstrapOidcTransaction.update).not.toHaveBeenCalled();
    expect(pending.status).toBe("PENDING");
  });

  it("revokes a denied pending attempt before returning the denial", async () => {
    const { runtime, tx } = makeRuntime();
    const started = await startBootstrapOauth(runtime, { ...request(), operatorKey: "one-time-operator-key" });
    const cookie = decodeCookie(started.cookie);
    const state = new URL(started.authorizationUrl).searchParams.get("state")!;
    tx.bootstrapOidcTransaction.findUnique.mockResolvedValue({ id: "denied", attemptId: cookie.attemptId, operationId, stateHash: createHash("sha256").update(state).digest("hex"), nonceHash: createHash("sha256").update(cookie.nonce).digest("hex"), issuer: trustRoot.normalizedIssuer, audience: trustRoot.canonicalAudience, clientId: trustRoot.oauthClientId, redirectUri: trustRoot.redirectUri, status: "PENDING", expiresAt: new Date(Date.now() + 1000) });
    tx.bootstrapOidcTransaction.update.mockResolvedValue({ status: "REVOKED" });
    await expect(completeBootstrapOauth(runtime, { error: "access_denied", state, cookieHeader: started.cookie })).rejects.toMatchObject({ code: "BOOTSTRAP_AUTHORIZATION_DENIED" });
    expect(tx.bootstrapOidcTransaction.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "REVOKED", consumedBy: "oauth-callback-denied" }) }));
  });
});
