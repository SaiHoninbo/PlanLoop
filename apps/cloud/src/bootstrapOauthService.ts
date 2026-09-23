import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { CloudDomainError } from "./errors.js";
import { admitPlatformBootstrap, requirePlatformBootstrapOperatorConfig, type PlatformBootstrapRequest, type PlatformBootstrapRuntime, type PlatformBootstrapReadback } from "./platformBootstrapService.js";

export const BOOTSTRAP_OIDC_COOKIE_NAME = "planloop_bootstrap_oauth";
const COOKIE_AAD = Buffer.from("planloop-bootstrap-oidc-v1", "utf8");
const COOKIE_NONCE_BYTES = 12;
const COOKIE_KEY_BYTES = 32;
const MAX_TRANSACTION_TTL_SECONDS = 600;

export interface BootstrapOauthConfig {
  enabled: true;
  cookieKey: Buffer;
  ttlSeconds: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

export interface BootstrapOauthRuntime {
  config: BootstrapOauthConfig;
  prisma: PrismaClient;
  platformBootstrap: PlatformBootstrapRuntime;
}

interface CookiePayload {
  attemptId: string;
  state: string;
  verifier: string;
  nonce: string;
  operatorKey: string;
  request: PlatformBootstrapRequest;
  expiresAt: number;
}

export interface BootstrapOauthStartInput extends PlatformBootstrapRequest {
  operatorKey: string;
}

export interface BootstrapOauthStartResult {
  authorizationUrl: string;
  expiresAt: string;
  cookie: string;
}

export interface BootstrapOauthCallbackInput {
  code?: string;
  state?: string;
  error?: string;
  errorDescription?: string;
  cookieHeader?: string;
}

export interface BootstrapOauthCallbackResult {
  readback: PlatformBootstrapReadback;
  setCookie: string;
}

function base64url(value: Uint8Array): string {
  return Buffer.from(value).toString("base64url");
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function timingSafeStringEqual(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, "utf8");
  const rightBytes = Buffer.from(right, "utf8");
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes);
}

function assertCookieKey(key: Buffer): void {
  if (key.length !== COOKIE_KEY_BYTES) throw new CloudDomainError("BOOTSTRAP_COOKIE_KEY_INVALID", "bootstrap OAuth cookie key is invalid", 500);
}

function encryptCookie(payload: CookiePayload, key: Buffer): string {
  assertCookieKey(key);
  const nonce = randomBytes(COOKIE_NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(COOKIE_AAD);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${base64url(nonce)}.${base64url(ciphertext)}.${base64url(tag)}`;
}

function decryptCookie(value: string, key: Buffer): CookiePayload {
  assertCookieKey(key);
  const parts = value.split(".");
  if (parts.length !== 3) throw new CloudDomainError("BOOTSTRAP_COOKIE_INVALID", "bootstrap OAuth cookie is invalid", 400);
  try {
    const nonce = Buffer.from(parts[0], "base64url");
    const ciphertext = Buffer.from(parts[1], "base64url");
    const tag = Buffer.from(parts[2], "base64url");
    if (nonce.length !== COOKIE_NONCE_BYTES || tag.length !== 16 || ciphertext.length === 0) throw new Error("invalid cookie encoding");
    const decipher = createDecipheriv("aes-256-gcm", key, nonce);
    decipher.setAAD(COOKIE_AAD);
    decipher.setAuthTag(tag);
    const parsed = JSON.parse(Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8")) as CookiePayload;
    if (!parsed || typeof parsed !== "object" || typeof parsed.attemptId !== "string" || typeof parsed.state !== "string" || typeof parsed.verifier !== "string" || typeof parsed.nonce !== "string" || typeof parsed.operatorKey !== "string" || typeof parsed.expiresAt !== "number" || !parsed.request) throw new Error("invalid cookie payload");
    return parsed;
  } catch {
    throw new CloudDomainError("BOOTSTRAP_COOKIE_INVALID", "bootstrap OAuth cookie is invalid", 400);
  }
}

function cookieHeader(value: string, maxAge: number): string {
  return `${BOOTSTRAP_OIDC_COOKIE_NAME}=${value}; Max-Age=${maxAge}; Path=/v1/operator/bootstrap/oauth; HttpOnly; Secure; SameSite=Lax`;
}

function clearCookieHeader(): string {
  return cookieHeader("", 0);
}

function readCookie(header: string | undefined): string {
  if (!header) throw new CloudDomainError("BOOTSTRAP_COOKIE_REQUIRED", "bootstrap OAuth cookie is required", 400);
  const entry = header.split(";").map(value => value.trim()).find(value => value.startsWith(`${BOOTSTRAP_OIDC_COOKIE_NAME}=`));
  if (!entry) throw new CloudDomainError("BOOTSTRAP_COOKIE_REQUIRED", "bootstrap OAuth cookie is required", 400);
  const value = entry.slice(BOOTSTRAP_OIDC_COOKIE_NAME.length + 1);
  if (!value) throw new CloudDomainError("BOOTSTRAP_COOKIE_INVALID", "bootstrap OAuth cookie is invalid", 400);
  return value;
}

function assertRequest(input: PlatformBootstrapRequest, expectedOperationId: string): void {
  if (input.operationId !== expectedOperationId) throw new CloudDomainError("OPERATOR_OPERATION_ID_INVALID", "bootstrap operation id is not authorized", 403);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.operationId)) throw new CloudDomainError("OPERATOR_OPERATION_ID_INVALID", "bootstrap operation id is invalid", 403);
  for (const [name, value, max] of [["organizationSlug", input.organizationSlug, 64], ["workspaceSlug", input.workspaceSlug, 64], ["organizationDisplayName", input.organizationDisplayName, 256], ["workspaceDisplayName", input.workspaceDisplayName, 256]] as const) {
    if (!value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) throw new CloudDomainError("INVALID_REQUEST", `${name} is invalid`, 400);
  }
  for (const [name, value] of [["organizationSlug", input.organizationSlug], ["workspaceSlug", input.workspaceSlug]] as const) {
    if (!/^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$/.test(value.trim().toLowerCase())) throw new CloudDomainError("INVALID_REQUEST", `${name} is invalid`, 400);
  }
}

function assertS256(runtime: BootstrapOauthRuntime): void {
  if (requirePlatformBootstrapOperatorConfig(runtime.platformBootstrap.config).trustRoot.pkceMethod !== "S256") throw new CloudDomainError("BOOTSTRAP_PKCE_METHOD_INVALID", "bootstrap OAuth requires PKCE S256", 500);
}

function operatorKeyMatches(value: string, expectedHexDigest: string): boolean {
  const actual = createHash("sha256").update(value, "utf8").digest();
  const expected = Buffer.from(expectedHexDigest, "hex");
  return expected.length === actual.length && timingSafeEqual(actual, expected);
}

function randomPkceVerifier(): { verifier: string; challenge: string } {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const verifier = base64url(randomBytes(32));
    const challenge = base64url(createHash("sha256").update(verifier, "ascii").digest());
    // Cloudflare requires the challenge to begin with an alphanumeric byte.
    if (/^[A-Za-z0-9]/.test(challenge)) return { verifier, challenge };
  }
  throw new CloudDomainError("BOOTSTRAP_PKCE_GENERATION_FAILED", "bootstrap PKCE challenge could not be generated", 500);
}

function buildAuthorizationUrl(runtime: BootstrapOauthRuntime, redirectUri: string, state: string, challenge: string, nonce: string): string {
  const root = requirePlatformBootstrapOperatorConfig(runtime.platformBootstrap.config).trustRoot;
  const url = new URL(root.authorizationEndpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", root.oauthClientId);
  url.searchParams.set("audience", root.canonicalAudience);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("scope", root.oauthScopes.join(" "));
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("nonce", nonce);
  return url.toString();
}

export async function startBootstrapOauth(runtime: BootstrapOauthRuntime, input: BootstrapOauthStartInput): Promise<BootstrapOauthStartResult> {
  if (!runtime.config.enabled || !runtime.platformBootstrap.config.enabled) throw new CloudDomainError("PLATFORM_BOOTSTRAP_DISABLED", "platform bootstrap is disabled", 404);
  assertS256(runtime);
  assertRequest(input, runtime.platformBootstrap.config.operationId);
  const operator = requirePlatformBootstrapOperatorConfig(runtime.platformBootstrap.config);
  if (!input.operatorKey) throw new CloudDomainError("OPERATOR_KEY_REQUIRED", "operator key is required", 403);
  if (!operatorKeyMatches(input.operatorKey, operator.operatorKeySha256)) throw new CloudDomainError("OPERATOR_KEY_INVALID", "bootstrap operator key is not authorized", 403);
  const ttlSeconds = Math.min(runtime.config.ttlSeconds, MAX_TRANSACTION_TTL_SECONDS);
  const now = runtime.config.now?.() ?? Date.now();
  const expiresAt = now + ttlSeconds * 1_000;
  const attemptId = randomUUID();
  const state = base64url(randomBytes(32));
  const { verifier, challenge } = randomPkceVerifier();
  const nonce = base64url(randomBytes(32));
  const root = operator.trustRoot;
  await runtime.prisma.bootstrapOidcTransaction.create({
    data: {
      id: randomUUID(),
      attemptId,
      operationId: input.operationId,
      stateHash: sha256(state),
      nonceHash: sha256(nonce),
      issuer: root.normalizedIssuer,
      audience: root.canonicalAudience,
      clientId: root.oauthClientId,
      redirectUri: root.redirectUri,
      codeChallenge: challenge,
      createdAt: new Date(now),
      expiresAt: new Date(expiresAt),
      status: "PENDING",
    },
  }).catch((error: unknown) => {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new CloudDomainError("BOOTSTRAP_ATTEMPT_EXISTS", "bootstrap OAuth operation already has an authorization attempt", 409);
    throw error;
  });
  const cookie = encryptCookie({ attemptId, state, verifier, nonce, operatorKey: input.operatorKey, request: { operationId: input.operationId, organizationSlug: input.organizationSlug, organizationDisplayName: input.organizationDisplayName, workspaceSlug: input.workspaceSlug, workspaceDisplayName: input.workspaceDisplayName }, expiresAt }, runtime.config.cookieKey);
  return { authorizationUrl: buildAuthorizationUrl(runtime, root.redirectUri, state, challenge, nonce), expiresAt: new Date(expiresAt).toISOString(), cookie: cookieHeader(cookie, ttlSeconds) };
}

async function exchangeCode(runtime: BootstrapOauthRuntime, code: string, verifier: string): Promise<string> {
  const root = requirePlatformBootstrapOperatorConfig(runtime.platformBootstrap.config).trustRoot;
  const fetchImpl = runtime.config.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5_000);
  let response: Response;
  try {
    response = await fetchImpl(root.tokenEndpoint, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, client_id: root.oauthClientId, redirect_uri: root.redirectUri, code_verifier: verifier }).toString(),
      signal: controller.signal,
    });
  } catch {
    throw new CloudDomainError("BOOTSTRAP_TOKEN_EXCHANGE_FAILED", "bootstrap authorization code exchange failed", 401);
  } finally {
    clearTimeout(timeout);
  }
  if (!response.ok || (response.status >= 300 && response.status < 400)) throw new CloudDomainError("BOOTSTRAP_TOKEN_EXCHANGE_FAILED", "bootstrap authorization code exchange failed", 401);
  let payload: unknown;
  try { payload = await response.json(); } catch { throw new CloudDomainError("BOOTSTRAP_TOKEN_EXCHANGE_FAILED", "bootstrap token response was invalid", 401); }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new CloudDomainError("BOOTSTRAP_TOKEN_EXCHANGE_FAILED", "bootstrap token response did not contain a token", 401);
  const record = payload as { access_token?: unknown; id_token?: unknown };
  // Bootstrap is an OIDC flow. The existing boundary validates the signed ID
  // token; an opaque OAuth access token is not an acceptable identity proof.
  if (typeof record.id_token !== "string" || !record.id_token) throw new CloudDomainError("BOOTSTRAP_TOKEN_EXCHANGE_FAILED", "bootstrap token response did not contain an OIDC id_token", 401);
  return record.id_token;
}

export async function completeBootstrapOauth(runtime: BootstrapOauthRuntime, input: BootstrapOauthCallbackInput): Promise<BootstrapOauthCallbackResult> {
  if (!runtime.config.enabled || !runtime.platformBootstrap.config.enabled) throw new CloudDomainError("PLATFORM_BOOTSTRAP_DISABLED", "platform bootstrap is disabled", 404);
  assertS256(runtime);
  if (input.error) {
    // OAuth providers return the denial state just like a successful callback.
    // Do not let a forged top-level denial request revoke a real pending
    // attempt merely because the browser supplied the authenticated cookie.
    if (!input.state) throw new CloudDomainError("BOOTSTRAP_AUTHORIZATION_DENIED", "bootstrap authorization was denied", 401);
    // A denied authorization is terminal for this one-time attempt. Revoke it
    // when the authenticated cookie is available so the operation cannot be
    // silently replayed during the remaining TTL.
    let cookie: CookiePayload;
    try {
      cookie = decryptCookie(readCookie(input.cookieHeader), runtime.config.cookieKey);
    } catch {
      throw new CloudDomainError("BOOTSTRAP_AUTHORIZATION_DENIED", "bootstrap authorization was denied", 401);
    }
    if (!timingSafeStringEqual(cookie.state, input.state)) {
      throw new CloudDomainError("BOOTSTRAP_AUTHORIZATION_DENIED", "bootstrap authorization was denied", 401);
    }
    try {
      const now = runtime.config.now?.() ?? Date.now();
      await runtime.prisma.$transaction(async (tx) => {
        const row = await tx.bootstrapOidcTransaction.findUnique({ where: { attemptId: cookie.attemptId } });
        if (!row || row.status !== "PENDING" || row.stateHash !== sha256(input.state!) || row.operationId !== runtime.platformBootstrap.config.operationId) return;
        const status = row.expiresAt.getTime() <= now ? "EXPIRED" : "REVOKED";
        await tx.bootstrapOidcTransaction.update({ where: { id: row.id }, data: { status, consumedAt: new Date(now), consumedBy: status === "EXPIRED" ? "oauth-callback-expired" : "oauth-callback-denied" } });
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch {
      // Denial remains fail-closed even if cleanup races with expiry or a
      // concurrent callback; no token exchange is attempted.
    }
    throw new CloudDomainError("BOOTSTRAP_AUTHORIZATION_DENIED", "bootstrap authorization was denied", 401);
  }
  if (!input.code || !input.state) throw new CloudDomainError("BOOTSTRAP_CALLBACK_INVALID", "bootstrap callback requires code and state", 400);
  const operator = requirePlatformBootstrapOperatorConfig(runtime.platformBootstrap.config);
  const root = operator.trustRoot;
  const cookie = decryptCookie(readCookie(input.cookieHeader), runtime.config.cookieKey);
  const now = runtime.config.now?.() ?? Date.now();
  if (cookie.expiresAt <= now || !timingSafeStringEqual(cookie.state, input.state)) throw new CloudDomainError("BOOTSTRAP_STATE_INVALID", "bootstrap OAuth state is invalid or expired", 401);
  const stateHash = sha256(input.state);
  let consumed: any;
  try {
    consumed = await runtime.prisma.$transaction(async (tx) => {
      const row = await tx.bootstrapOidcTransaction.findUnique({ where: { attemptId: cookie.attemptId } });
      if (!row || row.stateHash !== stateHash || row.nonceHash !== sha256(cookie.nonce) || row.operationId !== runtime.platformBootstrap.config.operationId || row.issuer !== root.normalizedIssuer || row.audience !== root.canonicalAudience || row.clientId !== root.oauthClientId || row.redirectUri !== root.redirectUri) throw new CloudDomainError("BOOTSTRAP_STATE_INVALID", "bootstrap OAuth state is invalid", 401);
      if (row.status !== "PENDING") throw new CloudDomainError("BOOTSTRAP_CALLBACK_REPLAY", "bootstrap OAuth callback was already consumed", 409);
      if (row.expiresAt.getTime() <= now) {
        // Commit the terminal EXPIRED transition before returning the
        // domain error. Throwing inside the transaction would roll the
        // transition back and leave a replayable PENDING row behind.
        return tx.bootstrapOidcTransaction.update({ where: { id: row.id }, data: { status: "EXPIRED", consumedAt: new Date(now), consumedBy: "oauth-callback-expired" } });
      }
      const result = await tx.bootstrapOidcTransaction.updateMany({ where: { id: row.id, status: "PENDING", expiresAt: { gt: new Date(now) } }, data: { status: "CONSUMED", consumedAt: new Date(now), consumedBy: "oauth-callback" } });
      if (result.count !== 1) throw new CloudDomainError("BOOTSTRAP_CALLBACK_REPLAY", "bootstrap OAuth callback was already consumed", 409);
      return row;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  } catch (error) {
    if (error instanceof CloudDomainError) throw error;
    if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === "P2002" || error.code === "P2034")) {
      throw new CloudDomainError("BOOTSTRAP_CALLBACK_REPLAY", "bootstrap OAuth callback was already consumed", 409);
    }
    throw error;
  }
  if (consumed.status === "EXPIRED") throw new CloudDomainError("BOOTSTRAP_STATE_EXPIRED", "bootstrap OAuth state has expired", 401);
  if (consumed.codeChallenge !== base64url(createHash("sha256").update(cookie.verifier, "ascii").digest())) throw new CloudDomainError("BOOTSTRAP_PKCE_BINDING_INVALID", "bootstrap PKCE verifier does not match the authorization attempt", 401);
  const providerToken = await exchangeCode(runtime, input.code, cookie.verifier);
  const readback = await admitPlatformBootstrap(runtime.platformBootstrap, cookie.request, cookie.operatorKey, providerToken, cookie.nonce);
  return { readback, setCookie: clearCookieHeader() };
}
