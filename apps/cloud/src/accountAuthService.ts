import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { EncryptJWT, importJWK, jwtDecrypt, jwtVerify, SignJWT, type JWK, type JWTPayload } from "jose";
import type { PrismaClient } from "@prisma/client";
import { normalizeIssuer } from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import { deriveSubjectHash } from "./subjectIdentity.js";
import { JwksResolver } from "./jwksResolver.js";
import type {
  AccountAuthProviderMetadata,
  PublicProviderDiscovery,
  ProviderCandidateStore,
  ValidatedCloudIdentity,
} from "./providerBinding.js";

export const PLANLOOP_AUTH_PROVIDER = "OIDC" as const;
export const PLANLOOP_AUTH_REDIRECT_URI = "com.planloop.desktop://oauth/callback" as const;
export const PLANLOOP_AUTH_TOKEN_ISSUER = "PLANLOOP_CLOUD" as const;
export const PLANLOOP_AUTH_GRANT_TYPE = "authorization_code" as const;

export function planloopAuthCallbackEndpoint(config: Pick<PlanLoopAccountAuthConfig, "tokenEndpoint">): string {
  const endpoint = new URL(config.tokenEndpoint);
  endpoint.pathname = `${endpoint.pathname.replace(/\/$/u, "").replace(/\/token$/u, "")}/callback`;
  endpoint.search = "";
  endpoint.hash = "";
  return endpoint.toString();
}

export function planloopAuthStartEndpoint(config: Pick<PlanLoopAccountAuthConfig, "tokenEndpoint">): string {
  const endpoint = new URL(config.tokenEndpoint);
  endpoint.pathname = `${endpoint.pathname.replace(/\/$/u, "").replace(/\/token$/u, "")}/start`;
  endpoint.search = "";
  endpoint.hash = "";
  return endpoint.toString();
}

export interface PlanLoopAccountAuthRuntimeConfig {
  enabled: true;
  organizationSlug: string;
  tokenEndpoint: string;
  providerBindingId?: string;
  redirectUri: typeof PLANLOOP_AUTH_REDIRECT_URI;
  tokenIssuer: string;
  tokenAudience: string;
  signingSecret: Uint8Array;
  subjectHashSecret: string;
  accessTokenTtlSeconds: number;
  sessionTtlSeconds: number;
  grantTtlSeconds: number;
}

export interface PlanLoopAccountAuthConfig extends PlanLoopAccountAuthRuntimeConfig {
  providerBindingId: string;
  organizationId: string;
  upstream: AccountAuthProviderMetadata;
}

export interface GenericOidcAuthorizationCodeInput {
  code: string;
  codeVerifier: string;
  clientId: string;
  redirectUri: string;
}

export interface GenericOidcVerifiedIdentity {
  normalizedIssuer: string;
  subject: string;
  claims: JWTPayload;
}

export interface GenericOidcCredentialVerifier {
  exchangeAuthorizationCode(input: GenericOidcAuthorizationCodeInput): Promise<GenericOidcVerifiedIdentity>;
}

/**
 * Account Auth is the PlanLoop-owned authority.  It may consume metadata for
 * an upstream OIDC provider, but it must never select itself as that provider.
 * Keep this guard at the resolution boundary so a bad persisted binding fails
 * closed before an authorization URL or token exchange can be created.
 */
function isRecursiveAccountAuthProvider(
  runtimeConfig: PlanLoopAccountAuthRuntimeConfig,
  upstream: AccountAuthProviderMetadata,
): boolean {
  try {
    const localTokenEndpoint = assertSafeHttpsUrl(runtimeConfig.tokenEndpoint, "Account Auth token endpoint");
    const upstreamIssuer = assertSafeHttpsUrl(upstream.normalizedIssuer, "OIDC issuer");
    const upstreamAuthorizationEndpoint = assertSafeHttpsUrl(upstream.authorizationEndpoint, "OIDC authorization endpoint");
    const upstreamTokenEndpoint = assertSafeHttpsUrl(upstream.tokenEndpoint, "OIDC token endpoint");
    const localStartEndpoint = new URL(planloopAuthStartEndpoint(runtimeConfig));
    const localCallbackEndpoint = new URL(planloopAuthCallbackEndpoint(runtimeConfig));

    // Same-origin metadata is PlanLoop Account Auth metadata, not an external
    // trust root.  Exact endpoint checks cover deployments with a distinct
    // issuer path while the origin check covers issuer-only self recursion.
    return upstreamIssuer.origin === localTokenEndpoint.origin
      || upstreamTokenEndpoint.origin === localTokenEndpoint.origin
      || upstreamTokenEndpoint.href === localTokenEndpoint.href
      || upstreamAuthorizationEndpoint.href === localStartEndpoint.href
      || upstreamAuthorizationEndpoint.href === localCallbackEndpoint.href;
  } catch {
    // Resolution must never turn malformed metadata into a usable provider.
    return true;
  }
}

export async function resolvePlanLoopAccountAuthConfig(
  runtimeConfig: PlanLoopAccountAuthRuntimeConfig,
  providerStore: ProviderCandidateStore,
): Promise<PlanLoopAccountAuthConfig> {
  if (!providerStore.findAccountAuthProvider) {
    throw new CloudDomainError("AUTH_PROVIDER_METADATA_UNAVAILABLE", "Account Auth provider metadata is not available", 503);
  }
  const upstream = await providerStore.findAccountAuthProvider({
    organizationSlug: runtimeConfig.organizationSlug,
    providerBindingId: runtimeConfig.providerBindingId,
  });
  if (!upstream) {
    throw new CloudDomainError("AUTH_PROVIDER_METADATA_UNAVAILABLE", "Account Auth provider binding is missing or ambiguous", 503);
  }
  if (isRecursiveAccountAuthProvider(runtimeConfig, upstream)) {
    throw new CloudDomainError("AUTH_PROVIDER_METADATA_UNAVAILABLE", "Account Auth provider binding is recursive", 503);
  }
  return {
    ...runtimeConfig,
    providerBindingId: upstream.providerBindingId,
    organizationId: upstream.organizationId,
    organizationSlug: upstream.organizationSlug,
    upstream,
  };
}

interface AccountRecord {
  accountId: string;
  userId: string;
  status: "ACTIVE" | "SUSPENDED" | "REVOKED";
  identityId?: string;
}

interface EnsureAccountInput {
  provider: string;
  normalizedIssuer: string;
  subjectHash: string;
}

interface AuthorizationGrantRecord {
  id: string;
  accountId: string;
  identityId: string;
  organizationId: string;
  provider: string;
  clientId: string;
  redirectUri: string;
  codeDigest: string;
  codeChallenge: string;
  stateHash: string;
  status: "ISSUED" | "CONSUMED" | "REVOKED" | "EXPIRED";
  issuedAt: Date;
  expiresAt: Date;
  consumedAt: Date | null;
}

interface AccountIdentityRecord {
  id: string;
  accountId: string;
  provider: string;
  normalizedIssuer: string;
  subjectHash: string;
}

interface SessionInput {
  id: string;
  accountId: string;
  organizationId: string;
  provider: string;
  normalizedIssuer: string;
  subjectHash: string;
  refreshTokenDigest: string;
  refreshGeneration: number;
  expiresAt: Date;
}

interface ConsumeGrantInput {
  codeDigest: string;
  now: Date;
  session: SessionInput;
}

type GrantRecord = AuthorizationGrantRecord;

interface SessionRecord {
  id: string;
  accountId: string;
  organizationId: string;
  provider: string;
  normalizedIssuer: string;
  subjectHash: string;
  refreshTokenDigest: string;
  refreshGeneration: number;
  status: "ACTIVE" | "REVOKED" | "EXPIRED";
  expiresAt: Date;
}

interface RotateSessionInput {
  sessionId: string;
  expectedRefreshTokenDigest: string;
  nextRefreshTokenDigest: string;
  now: Date;
}

interface RotateSessionResult {
  status: "ROTATED" | "REPLAY" | "MISSING" | "INACTIVE";
  session?: SessionRecord;
}

interface AuditInput {
  organizationId: string;
  actorUserId: string | null;
  action: string;
  resourceType: string;
  resourceId: string;
  metadata: Record<string, string | number | boolean | null>;
}

export interface PlanLoopAccountAuthStore {
  findAccountForIdentity(input: EnsureAccountInput): Promise<AccountRecord | null>;
  ensureAccountForIdentity(input: EnsureAccountInput): Promise<AccountRecord>;
  findIdentityById(identityId: string): Promise<AccountIdentityRecord | null>;
  findGrantByCodeDigest(codeDigest: string): Promise<GrantRecord | null>;
  persistAuthorizationGrant(grant: AuthorizationGrantRecord): Promise<void>;
  consumeGrantAndCreateSession(input: ConsumeGrantInput): Promise<{ status: "CONSUMED" | "MISSING" | "REPLAY" | "EXPIRED"; session?: SessionRecord }>;
  findSession(sessionId: string): Promise<SessionRecord | null>;
  rotateSession(input: RotateSessionInput): Promise<RotateSessionResult>;
  revokeSession(sessionId: string, now: Date): Promise<void>;
  recordSecurityAudit(input: AuditInput): Promise<void>;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function hmacHex(secret: Uint8Array, value: string): string {
  return createHmac("sha256", Buffer.from(secret)).update(value, "utf8").digest("hex");
}

function base64Url(value: Uint8Array): string {
  return Buffer.from(value).toString("base64url");
}

function timingSafeStringEqual(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, "utf8");
  const rightBytes = Buffer.from(right, "utf8");
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes);
}

function assertSafeHttpsUrl(value: string, name: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new CloudDomainError("AUTH_CONFIG_INVALID", `${name} is invalid`, 500);
  }
  if (url.protocol !== "https:" || url.username || url.password || url.hash || url.search) {
    throw new CloudDomainError("AUTH_CONFIG_INVALID", `${name} must be a credential-free HTTPS URL`, 500);
  }
  return url;
}

function assertGenericOidcIdentity(value: GenericOidcVerifiedIdentity, config: PlanLoopAccountAuthConfig): void {
  if (value.normalizedIssuer !== config.upstream.normalizedIssuer || !value.subject.trim() || value.subject.length > 512) {
    throw new CloudDomainError("OIDC_IDENTITY_INVALID", "OIDC identity did not satisfy the configured trust root", 401);
  }
}

function refreshTokenDigest(secret: Uint8Array, token: string): string {
  return hmacHex(secret, `refresh\u0000${token}`);
}

function codeDigest(secret: Uint8Array, code: string): string {
  return hmacHex(secret, `authorization-code\u0000${code}`);
}

function stateHash(state: string): string {
  return sha256Hex(`planloop-auth-state\u0000${state}`);
}

function codeChallenge(verifier: string): string {
  return base64Url(createHash("sha256").update(verifier, "utf8").digest());
}

function authStateKey(secret: Uint8Array): Uint8Array {
  return createHash("sha256").update(Buffer.from(secret)).update("planloop-auth-state-key", "utf8").digest();
}

function randomOpaque(random: (size: number) => Uint8Array, size = 32): string {
  return base64Url(random(size));
}

function assertPkceVerifier(value: string): void {
  if (!/^[A-Za-z0-9._~-]{43,128}$/u.test(value)) throw new CloudDomainError("AUTH_PKCE_INVALID", "PKCE verifier is invalid", 400);
}

function assertClientState(value: string): void {
  if (!value.trim() || value.length > 1024) throw new CloudDomainError("AUTH_STATE_REQUIRED", "OAuth state is required", 400);
}

function parseRefreshToken(value: string): { sessionId: string; secret: string } {
  const separator = value.indexOf(".");
  if (separator <= 0 || separator === value.length - 1) throw new CloudDomainError("AUTH_REFRESH_INVALID", "refresh token is invalid", 401);
  const sessionId = value.slice(0, separator);
  const secret = value.slice(separator + 1);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(sessionId) || !/^[A-Za-z0-9_-]{32,256}$/.test(secret)) {
    throw new CloudDomainError("AUTH_REFRESH_INVALID", "refresh token is invalid", 401);
  }
  return { sessionId, secret };
}

function parseJsonRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new CloudDomainError("OIDC_TOKEN_RESPONSE_INVALID", "OIDC token response is invalid", 401);
  return value as Record<string, unknown>;
}

/**
 * The upstream provider is deliberately kept behind this small generic OIDC
 * verifier boundary. The adapter exchanges a code and validates the signed
 * id_token; it never makes the upstream provider's user record the PlanLoop
 * authority and never persists raw tokens.
 */
export class GenericOidcCredentialProvider implements GenericOidcCredentialVerifier {
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly config: PlanLoopAccountAuthConfig,
    private readonly jwks: JwksResolver,
    fetchImpl: typeof fetch = fetch,
  ) {
    this.fetchImpl = fetchImpl;
    const issuerOrigin = assertSafeHttpsUrl(config.upstream.normalizedIssuer, "OIDC issuer").origin;
    for (const [name, value] of [["OIDC JWKS URI", config.upstream.jwksUri], ["OIDC authorization endpoint", config.upstream.authorizationEndpoint], ["OIDC token endpoint", config.upstream.tokenEndpoint]] as const) {
      if (assertSafeHttpsUrl(value, name).origin !== issuerOrigin) throw new CloudDomainError("AUTH_CONFIG_INVALID", `${name} must share the OIDC issuer origin`, 500);
    }
    if (config.signingSecret.byteLength < 32) throw new CloudDomainError("AUTH_CONFIG_INVALID", "PlanLoop auth signing secret is too short", 500);
  }

  async exchangeAuthorizationCode(input: GenericOidcAuthorizationCodeInput): Promise<GenericOidcVerifiedIdentity> {
    if (!input.code.trim() || input.code.length > 8192 || !input.codeVerifier.trim() || input.codeVerifier.length > 512) {
      throw new CloudDomainError("AUTHORIZATION_CODE_INVALID", "authorization code is invalid", 400);
    }
    if (input.clientId !== this.config.upstream.clientId || input.redirectUri !== planloopAuthCallbackEndpoint(this.config)) {
      throw new CloudDomainError("AUTH_CLIENT_BINDING_INVALID", "OAuth client binding is invalid", 401);
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5_000);
    let response: Response;
    try {
      response = await this.fetchImpl(this.config.upstream.tokenEndpoint, {
        method: "POST",
        redirect: "manual",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: new URLSearchParams({
          grant_type: PLANLOOP_AUTH_GRANT_TYPE,
          client_id: this.config.upstream.clientId,
          code: input.code,
          redirect_uri: input.redirectUri,
          code_verifier: input.codeVerifier,
        }).toString(),
        signal: controller.signal,
      });
    } catch {
      throw new CloudDomainError("OIDC_TOKEN_EXCHANGE_FAILED", "OIDC authorization code exchange failed", 401);
    } finally {
      clearTimeout(timeout);
    }
    if (!response.ok || (response.status >= 300 && response.status < 400)) {
      throw new CloudDomainError("OIDC_TOKEN_EXCHANGE_FAILED", "OIDC authorization code exchange failed", 401);
    }

    let payload: Record<string, unknown>;
    try {
      payload = parseJsonRecord(await response.json());
    } catch (error) {
      if (error instanceof CloudDomainError) throw error;
      throw new CloudDomainError("OIDC_TOKEN_RESPONSE_INVALID", "OIDC token response is invalid", 401);
    }
    const idToken = payload.id_token;
    if (typeof idToken !== "string" || !idToken) throw new CloudDomainError("OIDC_TOKEN_RESPONSE_INVALID", "OIDC token response did not contain an id_token", 401);

    let protectedHeader: { alg?: string; kid?: string };
    try {
      const encodedHeader = idToken.split(".")[0];
      protectedHeader = JSON.parse(Buffer.from(encodedHeader, "base64url").toString("utf8")) as { alg?: string; kid?: string };
    } catch {
      throw new CloudDomainError("OIDC_ID_TOKEN_INVALID", "OIDC id_token header is invalid", 401);
    }
    if (protectedHeader.alg !== "RS256" || typeof protectedHeader.kid !== "string" || !protectedHeader.kid) {
      throw new CloudDomainError("OIDC_ID_TOKEN_INVALID", "OIDC id_token algorithm is invalid", 401);
    }

    let key: JWK;
    try {
      const keys = await this.jwks.resolve(this.config.upstream.jwksUri, protectedHeader.kid);
      if (keys.length !== 1) throw new Error("ambiguous OIDC signing key");
      key = keys[0];
    } catch {
      throw new CloudDomainError("OIDC_ID_TOKEN_INVALID", "OIDC signing key could not be resolved", 401);
    }

    try {
      const cryptoKey = await importJWK(key, "RS256");
      const verified = await jwtVerify(idToken, cryptoKey, {
        algorithms: ["RS256"],
        issuer: this.config.upstream.normalizedIssuer,
        audience: this.config.upstream.canonicalAudience,
      });
      if (typeof verified.payload.sub !== "string" || !verified.payload.sub.trim()) throw new Error("subject missing");
      return { normalizedIssuer: normalizeIssuer(this.config.upstream.normalizedIssuer), subject: verified.payload.sub, claims: verified.payload };
    } catch {
      throw new CloudDomainError("OIDC_ID_TOKEN_INVALID", "OIDC id_token verification failed", 401);
    }
  }
}

export class PlanLoopAccountAuthService {
  constructor(
    private readonly config: PlanLoopAccountAuthConfig,
    private readonly store: PlanLoopAccountAuthStore,
    private readonly credentialProvider: GenericOidcCredentialVerifier,
    private readonly now: () => number = Date.now,
    private readonly random: (size: number) => Uint8Array = (size) => randomBytes(size),
  ) {
    if (config.signingSecret.byteLength < 32) throw new CloudDomainError("AUTH_CONFIG_INVALID", "PlanLoop auth signing secret is too short", 500);
    if (!config.subjectHashSecret || config.subjectHashSecret.length < 32) throw new CloudDomainError("AUTH_CONFIG_INVALID", "subject hash secret is required", 500);
  }

  publicProviderDiscovery(): PublicProviderDiscovery {
    return {
      organizationId: this.config.organizationId,
      organizationSlug: this.config.organizationSlug,
      providers: [{
        providerBindingId: this.config.upstream.providerBindingId,
        authorizationIssuer: this.config.upstream.normalizedIssuer,
        canonicalAudience: this.config.upstream.canonicalAudience,
        // Desktop starts at PlanLoop Cloud. The upstream OIDC provider is an
        // internal credential verifier and is never exposed as the callback authority.
        authorizationEndpoint: planloopAuthStartEndpoint(this.config),
        tokenEndpoint: this.config.tokenEndpoint,
        clientId: this.config.upstream.clientId,
        scopes: [...this.config.upstream.scopes],
        pkceMethod: "S256",
        redirectUri: this.config.redirectUri,
      }],
    };
  }

  async startAuthorization(input: {
    clientId: string;
    redirectUri: string;
    state: string;
    codeChallenge: string;
    codeChallengeMethod: string;
    scope?: string;
    audience?: string;
  }): Promise<{ authorizationUrl: string; expiresAt: Date }> {
    if (input.clientId !== this.config.upstream.clientId || input.redirectUri !== this.config.redirectUri) {
      throw new CloudDomainError("AUTH_CLIENT_BINDING_INVALID", "OAuth client binding is invalid", 401);
    }
    assertClientState(input.state);
    if (input.audience !== undefined && input.audience.trim() !== this.config.upstream.canonicalAudience) {
      throw new CloudDomainError("AUTH_CLIENT_BINDING_INVALID", "OAuth audience binding is invalid", 401);
    }
    if (input.scope !== undefined) {
      const requestedScopes = input.scope.split(/\s+/u).filter(Boolean);
      if (!requestedScopes.includes("openid") || requestedScopes.some(scope => !this.config.upstream.scopes.includes(scope))) {
        throw new CloudDomainError("AUTH_SCOPE_INVALID", "OAuth scope is invalid", 400);
      }
    }
    if (input.codeChallengeMethod !== "S256" || !/^[A-Za-z0-9_-]{43,128}$/u.test(input.codeChallenge)) {
      throw new CloudDomainError("AUTH_PKCE_INVALID", "PKCE challenge is invalid", 400);
    }
    const issuedAt = this.now();
    const expiresAt = new Date(issuedAt + this.config.grantTtlSeconds * 1_000);
    const providerCodeVerifier = randomOpaque(this.random, 32);
    const providerState = await new EncryptJWT({
      purpose: "PLANLOOP_OIDC_CALLBACK",
      clientState: input.state,
      clientId: input.clientId,
      redirectUri: input.redirectUri,
      desktopCodeChallenge: input.codeChallenge,
      providerCodeVerifier,
    })
      .setProtectedHeader({ alg: "dir", enc: "A256GCM", typ: "PL_AUTH_STATE" })
      .setIssuer(this.config.tokenIssuer)
      .setAudience(this.config.tokenAudience)
      .setIssuedAt(Math.floor(issuedAt / 1_000))
      .setJti(randomUUID())
      .setExpirationTime(Math.floor(expiresAt.getTime() / 1_000))
      .encrypt(authStateKey(this.config.signingSecret));
    const authorizationUrl = new URL(this.config.upstream.authorizationEndpoint);
    authorizationUrl.searchParams.set("response_type", "code");
    authorizationUrl.searchParams.set("client_id", this.config.upstream.clientId);
    authorizationUrl.searchParams.set("redirect_uri", planloopAuthCallbackEndpoint(this.config));
    authorizationUrl.searchParams.set("scope", input.scope?.trim() || this.config.upstream.scopes.join(" "));
    authorizationUrl.searchParams.set("audience", input.audience?.trim() || this.config.upstream.canonicalAudience);
    authorizationUrl.searchParams.set("state", providerState);
    authorizationUrl.searchParams.set("code_challenge", codeChallenge(providerCodeVerifier));
    authorizationUrl.searchParams.set("code_challenge_method", "S256");
    return { authorizationUrl: authorizationUrl.toString(), expiresAt };
  }

  async completeAuthorizationCallback(input: {
    code?: string;
    state?: string;
    error?: string;
    errorDescription?: string;
  }): Promise<{ redirectUri: string }> {
    if (input.error) throw new CloudDomainError("AUTHORIZATION_DENIED", "authorization was denied", 401);
    if (!input.code?.trim() || !input.state?.trim()) throw new CloudDomainError("AUTH_CALLBACK_INVALID", "authorization callback is invalid", 400);
    let payload: JWTPayload;
    try {
      const decrypted = await jwtDecrypt(input.state, authStateKey(this.config.signingSecret), {
        issuer: this.config.tokenIssuer,
        audience: this.config.tokenAudience,
        keyManagementAlgorithms: ["dir"],
        contentEncryptionAlgorithms: ["A256GCM"],
        currentDate: new Date(this.now()),
      });
      payload = decrypted.payload;
    } catch {
      throw new CloudDomainError("AUTH_CALLBACK_STATE_INVALID", "authorization callback state is invalid or expired", 401);
    }
    if (payload.purpose !== "PLANLOOP_OIDC_CALLBACK") throw new CloudDomainError("AUTH_CALLBACK_STATE_INVALID", "authorization callback state is invalid", 401);
    const clientId = typeof payload.clientId === "string" ? payload.clientId : "";
    const redirectUri = typeof payload.redirectUri === "string" ? payload.redirectUri : "";
    const clientState = typeof payload.clientState === "string" ? payload.clientState : "";
    const desktopCodeChallenge = typeof payload.desktopCodeChallenge === "string" ? payload.desktopCodeChallenge : "";
    const providerCodeVerifier = typeof payload.providerCodeVerifier === "string" ? payload.providerCodeVerifier : "";
    if (clientId !== this.config.upstream.clientId || redirectUri !== this.config.redirectUri || !clientState || !desktopCodeChallenge || !providerCodeVerifier) {
      throw new CloudDomainError("AUTH_CALLBACK_STATE_INVALID", "authorization callback binding is invalid", 401);
    }
    const verified = await this.credentialProvider.exchangeAuthorizationCode({
      code: input.code,
      codeVerifier: providerCodeVerifier,
      clientId,
      redirectUri: planloopAuthCallbackEndpoint(this.config),
    });
    assertGenericOidcIdentity(verified, this.config);
    const subjectHash = deriveSubjectHash(verified.normalizedIssuer, verified.subject, this.config.subjectHashSecret);
    const account = await this.store.ensureAccountForIdentity({ provider: PLANLOOP_AUTH_PROVIDER, normalizedIssuer: verified.normalizedIssuer, subjectHash });
    if (account.status !== "ACTIVE" || !account.identityId) throw new CloudDomainError("ACCOUNT_NOT_ACTIVE", "PlanLoop account is not active", 403);
    const planloopCode = randomOpaque(this.random, 32);
    const now = this.now();
    const grant: AuthorizationGrantRecord = {
      id: randomUUID(),
      accountId: account.accountId,
      identityId: account.identityId,
      organizationId: this.config.organizationId,
      provider: PLANLOOP_AUTH_PROVIDER,
      clientId,
      redirectUri,
      codeDigest: codeDigest(this.config.signingSecret, planloopCode),
      codeChallenge: desktopCodeChallenge,
      stateHash: stateHash(clientState),
      status: "ISSUED",
      issuedAt: new Date(now),
      expiresAt: new Date(now + this.config.grantTtlSeconds * 1_000),
      consumedAt: null,
    };
    try {
      await this.store.persistAuthorizationGrant(grant);
    } catch {
      throw new CloudDomainError("AUTHORIZATION_GRANT_FAILED", "PlanLoop authorization grant could not be issued", 503);
    }
    const callback = new URL(redirectUri);
    callback.searchParams.set("code", planloopCode);
    callback.searchParams.set("state", clientState);
    return { redirectUri: callback.toString() };
  }

  async exchangeAuthorizationCode(input: {
    code: string;
    codeVerifier: string;
    clientId: string;
    redirectUri: string;
    state: string;
  }): Promise<{ accessToken: string; tokenType: "Bearer"; expiresIn: number; refreshToken: string }> {
    if (input.clientId !== this.config.upstream.clientId || input.redirectUri !== this.config.redirectUri) {
      throw new CloudDomainError("AUTH_CLIENT_BINDING_INVALID", "OAuth client binding is invalid", 401);
    }
    assertClientState(input.state);
    if (!input.code.trim() || input.code.length > 8192) {
      throw new CloudDomainError("AUTHORIZATION_CODE_INVALID", "authorization code is invalid", 400);
    }
    const digest = codeDigest(this.config.signingSecret, input.code);
    const grant = await this.store.findGrantByCodeDigest(digest);
    if (!grant) throw new CloudDomainError("AUTHORIZATION_CODE_INVALID", "authorization code is invalid", 401);
    if (grant.status === "CONSUMED" || grant.status === "REVOKED") throw new CloudDomainError("AUTHORIZATION_CODE_REPLAYED", "authorization code has already been consumed", 401);
    const now = this.now();
    if (grant.status === "EXPIRED" || grant.expiresAt.getTime() <= now) throw new CloudDomainError("AUTHORIZATION_CODE_EXPIRED", "authorization code has expired", 401);
    if (grant.clientId !== input.clientId || grant.redirectUri !== input.redirectUri || !timingSafeStringEqual(grant.stateHash, stateHash(input.state))) {
      throw new CloudDomainError("AUTH_CLIENT_BINDING_INVALID", "OAuth grant binding is invalid", 401);
    }
    assertPkceVerifier(input.codeVerifier);
    if (!timingSafeStringEqual(grant.codeChallenge, codeChallenge(input.codeVerifier))) throw new CloudDomainError("AUTH_PKCE_INVALID", "PKCE verifier does not match authorization grant", 401);
    const identity = await this.store.findIdentityById(grant.identityId);
    if (!identity || identity.accountId !== grant.accountId || identity.provider !== grant.provider) throw new CloudDomainError("AUTH_IDENTITY_INVALID", "authorization grant identity is invalid", 401);
    const account = await this.store.findAccountForIdentity({ provider: identity.provider, normalizedIssuer: identity.normalizedIssuer, subjectHash: identity.subjectHash });
    if (!account || account.accountId !== grant.accountId || account.identityId !== grant.identityId) throw new CloudDomainError("AUTH_IDENTITY_INVALID", "authorization grant identity is invalid", 401);
    if (account.status !== "ACTIVE") throw new CloudDomainError("ACCOUNT_NOT_ACTIVE", "PlanLoop account is not active", 403);

    const sessionId = randomUUID();
    const refreshSecret = base64Url(this.random(32));
    const refreshToken = `${sessionId}.${refreshSecret}`;
    const sessionExpiresAt = new Date(now + this.config.sessionTtlSeconds * 1_000);
    const session: SessionInput = {
      id: sessionId,
      accountId: account.accountId,
      organizationId: this.config.organizationId,
      provider: PLANLOOP_AUTH_PROVIDER,
      normalizedIssuer: identity.normalizedIssuer,
      subjectHash: identity.subjectHash,
      refreshTokenDigest: refreshTokenDigest(this.config.signingSecret, refreshToken),
      refreshGeneration: 0,
      expiresAt: sessionExpiresAt,
    };
    try {
      const consumed = await this.store.consumeGrantAndCreateSession({ codeDigest: digest, now: new Date(now), session });
      if (consumed.status === "REPLAY") throw new CloudDomainError("AUTHORIZATION_CODE_REPLAYED", "authorization code has already been consumed", 401);
      if (consumed.status === "EXPIRED") throw new CloudDomainError("AUTHORIZATION_CODE_EXPIRED", "authorization code has expired", 401);
      if (consumed.status !== "CONSUMED") throw new CloudDomainError("AUTHORIZATION_CODE_INVALID", "authorization code is invalid", 401);
    } catch (error) {
      if (error instanceof CloudDomainError) throw error;
      throw new CloudDomainError("AUTHORIZATION_CODE_INVALID", "authorization code could not be consumed", 401);
    }

    const accessToken = await this.issueAccessToken(session, account.userId, now);
    return { accessToken, tokenType: "Bearer", expiresIn: this.config.accessTokenTtlSeconds, refreshToken };
  }

  async refresh(refreshToken: string, clientId = this.config.upstream.clientId): Promise<{ accessToken: string; tokenType: "Bearer"; expiresIn: number; refreshToken: string }> {
    if (clientId !== this.config.upstream.clientId) throw new CloudDomainError("AUTH_CLIENT_BINDING_INVALID", "OAuth client binding is invalid", 401);
    const parsed = parseRefreshToken(refreshToken);
    const now = new Date(this.now());
    const expectedDigest = refreshTokenDigest(this.config.signingSecret, refreshToken);
    const nextSecret = base64Url(this.random(32));
    const nextToken = `${parsed.sessionId}.${nextSecret}`;
    const rotated = await this.store.rotateSession({
      sessionId: parsed.sessionId,
      expectedRefreshTokenDigest: expectedDigest,
      nextRefreshTokenDigest: refreshTokenDigest(this.config.signingSecret, nextToken),
      now,
    });
    if (rotated.status === "REPLAY") {
      try {
        await this.store.recordSecurityAudit({
          organizationId: this.config.organizationId,
          actorUserId: null,
          action: "PLANLOOP_AUTH_REFRESH_REPLAYED",
          resourceType: "PLANLOOP_AUTH_SESSION",
          resourceId: parsed.sessionId,
          metadata: { schemaVersion: 1, sessionId: parsed.sessionId, disposition: "REVOKED" },
        });
      } catch {
        throw new CloudDomainError("AUTH_REFRESH_REPLAY_AUDIT_FAILED", "refresh replay was blocked but could not be audited", 503);
      }
      throw new CloudDomainError("AUTH_REFRESH_REPLAYED", "refresh token replay revoked the session", 401);
    }
    if (rotated.status !== "ROTATED" || !rotated.session) throw new CloudDomainError("AUTH_REFRESH_INVALID", "refresh token is invalid or expired", 401);
    const account = await this.store.findAccountForIdentity({ provider: rotated.session.provider, normalizedIssuer: rotated.session.normalizedIssuer, subjectHash: rotated.session.subjectHash });
    if (!account || account.accountId !== rotated.session.accountId || account.status !== "ACTIVE") throw new CloudDomainError("AUTH_SESSION_INVALID", "auth session account is not active", 401);
    const accessToken = await this.issueAccessToken(rotated.session, account.userId, now.getTime());
    return { accessToken, tokenType: "Bearer", expiresIn: this.config.accessTokenTtlSeconds, refreshToken: nextToken };
  }

  async validateAccessToken(token: string): Promise<ValidatedCloudIdentity> {
    if (!token.trim()) throw new CloudDomainError("INVALID_ACCESS_TOKEN", "access token is invalid", 401);
    let payload: JWTPayload;
    try {
      const result = await jwtVerify(token, this.config.signingSecret, {
        algorithms: ["HS256"],
        issuer: this.config.tokenIssuer,
        audience: this.config.tokenAudience,
        currentDate: new Date(this.now()),
      });
      payload = result.payload;
    } catch {
      throw new CloudDomainError("INVALID_ACCESS_TOKEN", "PlanLoop access token is invalid", 401);
    }
    const sessionId = typeof payload.sid === "string" ? payload.sid : "";
    const userId = typeof payload.sub === "string" ? payload.sub : "";
    const accountId = typeof payload.account_id === "string" ? payload.account_id : "";
    const organizationId = typeof payload.organization_id === "string" ? payload.organization_id : "";
    if (!sessionId || !userId || !accountId || organizationId !== this.config.organizationId) throw new CloudDomainError("INVALID_ACCESS_TOKEN", "PlanLoop access token claims are incomplete", 401);
    const session = await this.store.findSession(sessionId);
    const now = this.now();
    if (!session || session.status !== "ACTIVE" || session.expiresAt.getTime() <= now || session.accountId !== accountId || session.organizationId !== organizationId) {
      throw new CloudDomainError("AUTH_SESSION_INVALID", "PlanLoop auth session is not active", 401);
    }
    const account = await this.store.findAccountForIdentity({ provider: session.provider, normalizedIssuer: session.normalizedIssuer, subjectHash: session.subjectHash });
    if (!account || account.accountId !== accountId || account.userId !== userId || account.status !== "ACTIVE") throw new CloudDomainError("AUTH_SESSION_INVALID", "PlanLoop account is not active", 401);
    return {
      subject: userId,
      normalizedIssuer: session.normalizedIssuer,
      organizationId,
      providerBindingId: this.config.providerBindingId,
      tenantClaimValue: null,
      claims: payload,
    };
  }

  async revokeAccessToken(token: string): Promise<void> {
    const identity = await this.validateAccessToken(token);
    const sessionId = typeof identity.claims.sid === "string" ? identity.claims.sid : "";
    if (!sessionId) throw new CloudDomainError("AUTH_SESSION_INVALID", "PlanLoop auth session is invalid", 401);
    await this.store.revokeSession(sessionId, new Date(this.now()));
  }

  private async issueAccessToken(session: SessionInput | SessionRecord, userId: string, now: number): Promise<string> {
    return new SignJWT({
      account_id: session.accountId,
      organization_id: session.organizationId,
      provider: session.provider,
      subject_hash: session.subjectHash,
      sid: session.id,
    })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setIssuer(this.config.tokenIssuer)
      .setAudience(this.config.tokenAudience)
      .setSubject(userId)
      .setJti(randomUUID())
      .setIssuedAt(Math.floor(now / 1_000))
      .setExpirationTime(Math.floor(now / 1_000) + this.config.accessTokenTtlSeconds)
      .sign(this.config.signingSecret);
  }
}

/** Prisma implementation keeps the persistence boundary narrow and explicit. */
export class PrismaPlanLoopAccountAuthStore implements PlanLoopAccountAuthStore {
  constructor(private readonly prisma: PrismaClient) {}

  async findAccountForIdentity(input: EnsureAccountInput): Promise<AccountRecord | null> {
    const row = await (this.prisma as any).planLoopAccountIdentity.findUnique({
      where: { provider_normalizedIssuer_subjectHash: { provider: input.provider, normalizedIssuer: input.normalizedIssuer, subjectHash: input.subjectHash } },
      include: { account: true },
    });
    return row ? { accountId: row.accountId, userId: row.account.userId, status: row.account.status, identityId: row.id } : null;
  }

  async ensureAccountForIdentity(input: EnsureAccountInput): Promise<AccountRecord> {
    return this.prisma.$transaction(async (tx) => {
      const client = tx as any;
      const existingIdentity = await client.planLoopAccountIdentity.findUnique({
        where: { provider_normalizedIssuer_subjectHash: { provider: input.provider, normalizedIssuer: input.normalizedIssuer, subjectHash: input.subjectHash } },
        include: { account: { include: { user: true } } },
      });
      if (existingIdentity) return { accountId: existingIdentity.accountId, userId: existingIdentity.account.userId, status: existingIdentity.account.status, identityId: existingIdentity.id };

      const existingUser = await client.user.findUnique({ where: { subjectHash: input.subjectHash }, include: { planLoopAccount: true } });
      let account;
      if (existingUser?.planLoopAccount) {
        throw new CloudDomainError("AUTH_IDENTITY_LINK_REQUIRED", "external identity is not linked to this PlanLoop account", 409);
      } else if (existingUser) {
        account = await client.planLoopAccount.create({ data: { id: randomUUID(), userId: existingUser.id, status: "ACTIVE" } });
      } else {
        const user = await client.user.create({ data: { id: randomUUID(), subjectHash: input.subjectHash } });
        account = await client.planLoopAccount.create({ data: { id: randomUUID(), userId: user.id, status: "ACTIVE" } });
      }
      const identity = await client.planLoopAccountIdentity.create({ data: { id: randomUUID(), accountId: account.id, provider: input.provider, normalizedIssuer: input.normalizedIssuer, subjectHash: input.subjectHash } });
      return { accountId: account.id, userId: account.userId, status: account.status, identityId: identity.id };
    });
  }

  async findGrantByCodeDigest(codeDigestValue: string): Promise<GrantRecord | null> {
    const row = await (this.prisma as any).planLoopAuthGrant.findUnique({ where: { codeDigest: codeDigestValue } });
    return row ? { id: row.id, accountId: row.accountId, identityId: row.identityId, organizationId: row.organizationId, provider: row.provider, clientId: row.clientId, redirectUri: row.redirectUri, codeDigest: row.codeDigest, codeChallenge: row.codeChallenge, stateHash: row.stateHash, status: row.status, issuedAt: row.issuedAt, expiresAt: row.expiresAt, consumedAt: row.consumedAt } : null;
  }

  async findIdentityById(identityId: string): Promise<AccountIdentityRecord | null> {
    const row = await (this.prisma as any).planLoopAccountIdentity.findUnique({ where: { id: identityId } });
    return row ? { id: row.id, accountId: row.accountId, provider: row.provider, normalizedIssuer: row.normalizedIssuer, subjectHash: row.subjectHash } : null;
  }

  async persistAuthorizationGrant(grant: AuthorizationGrantRecord): Promise<void> {
    await (this.prisma as any).planLoopAuthGrant.create({ data: { ...grant, status: "ISSUED", consumedAt: null } });
  }

  async consumeGrantAndCreateSession(input: ConsumeGrantInput): Promise<{ status: "CONSUMED" | "MISSING" | "REPLAY" | "EXPIRED"; session?: SessionRecord }> {
    return this.prisma.$transaction(async (tx) => {
      const client = tx as any;
      const updated = await client.planLoopAuthGrant.updateMany({ where: { codeDigest: input.codeDigest, status: "ISSUED", consumedAt: null, expiresAt: { gt: input.now } }, data: { status: "CONSUMED", consumedAt: input.now } });
      if (updated.count !== 1) {
        const row = await client.planLoopAuthGrant.findUnique({ where: { codeDigest: input.codeDigest } });
        if (!row) return { status: "MISSING" as const };
        if (row.status === "ISSUED" && row.expiresAt.getTime() <= input.now.getTime()) {
          await client.planLoopAuthGrant.updateMany({ where: { id: row.id, status: "ISSUED" }, data: { status: "EXPIRED" } });
          return { status: "EXPIRED" as const };
        }
        return { status: "REPLAY" as const };
      }
      await client.planLoopAuthSession.create({ data: { ...input.session, status: "ACTIVE" } });
      return { status: "CONSUMED" as const, session: { ...input.session, status: "ACTIVE" as const } };
    });
  }

  async findSession(sessionId: string): Promise<SessionRecord | null> {
    const row = await (this.prisma as any).planLoopAuthSession.findUnique({ where: { id: sessionId } });
    return row ? {
      id: row.id, accountId: row.accountId, organizationId: row.organizationId, provider: row.provider,
      normalizedIssuer: row.normalizedIssuer, subjectHash: row.subjectHash, refreshTokenDigest: row.refreshTokenDigest,
      refreshGeneration: row.refreshGeneration, status: row.status, expiresAt: row.expiresAt,
    } : null;
  }

  async rotateSession(input: RotateSessionInput): Promise<RotateSessionResult> {
    return this.prisma.$transaction(async (tx) => {
      const client = tx as any;
      const row = await client.planLoopAuthSession.findUnique({ where: { id: input.sessionId } });
      if (!row) return { status: "MISSING" as const };
      if (row.status !== "ACTIVE" || row.expiresAt.getTime() <= input.now.getTime()) return { status: "INACTIVE" as const };
      if (!timingSafeStringEqual(row.refreshTokenDigest, input.expectedRefreshTokenDigest)) {
        await client.planLoopAuthSession.update({ where: { id: row.id }, data: { status: "REVOKED", revokedAt: input.now, lastSeenAt: input.now } });
        return { status: "REPLAY" as const };
      }
      // Make the compare-and-rotate one conditional database write. A second
      // concurrent request holding the same old token must not be able to
      // rotate after the first request has replaced the digest.
      const updatedCount = await client.planLoopAuthSession.updateMany({
        where: { id: row.id, status: "ACTIVE", refreshTokenDigest: input.expectedRefreshTokenDigest },
        data: { refreshTokenDigest: input.nextRefreshTokenDigest, refreshGeneration: row.refreshGeneration + 1, lastSeenAt: input.now },
      });
      if (updatedCount.count !== 1) {
        await client.planLoopAuthSession.updateMany({
          where: { id: row.id, status: "ACTIVE" },
          data: { status: "REVOKED", revokedAt: input.now, lastSeenAt: input.now },
        });
        return { status: "REPLAY" as const };
      }
      return { status: "ROTATED" as const, session: { id: row.id, accountId: row.accountId, organizationId: row.organizationId, provider: row.provider, normalizedIssuer: row.normalizedIssuer, subjectHash: row.subjectHash, refreshTokenDigest: input.nextRefreshTokenDigest, refreshGeneration: row.refreshGeneration + 1, status: row.status, expiresAt: row.expiresAt } };
    });
  }

  async revokeSession(sessionId: string, now: Date): Promise<void> {
    await (this.prisma as any).planLoopAuthSession.updateMany({ where: { id: sessionId, status: "ACTIVE" }, data: { status: "REVOKED", revokedAt: now, lastSeenAt: now } });
  }

  async recordSecurityAudit(input: AuditInput): Promise<void> {
    await (this.prisma as any).auditEvent.create({
      data: {
        organizationId: input.organizationId,
        actorUserId: input.actorUserId,
        action: input.action,
        resourceType: input.resourceType,
        resourceId: input.resourceId,
        metadata: input.metadata,
      },
    });
  }
}

/** Deterministic in-memory store used by contract tests; it mirrors the fail-closed semantics. */
export class InMemoryPlanLoopAccountAuthStore implements PlanLoopAccountAuthStore {
  readonly accounts = new Map<string, AccountRecord>();
  readonly identities = new Map<string, AccountRecord>();
  readonly identityRecords = new Map<string, AccountIdentityRecord>();
  readonly grants = new Map<string, GrantRecord>();
  readonly sessions = new Map<string, SessionRecord>();
  readonly audits: AuditInput[] = [];

  async findAccountForIdentity(input: EnsureAccountInput): Promise<AccountRecord | null> {
    return this.identities.get(`${input.provider}\u0000${input.normalizedIssuer}\u0000${input.subjectHash}`) ?? null;
  }

  async ensureAccountForIdentity(input: EnsureAccountInput): Promise<AccountRecord> {
    const key = `${input.provider}\u0000${input.normalizedIssuer}\u0000${input.subjectHash}`;
    const existing = this.identities.get(key);
    if (existing) return existing;
    const account: AccountRecord = { accountId: randomUUID(), userId: randomUUID(), status: "ACTIVE" };
    const identityId = randomUUID();
    account.identityId = identityId;
    this.accounts.set(account.accountId, account);
    this.identities.set(key, account);
    this.identityRecords.set(identityId, { id: identityId, accountId: account.accountId, provider: input.provider, normalizedIssuer: input.normalizedIssuer, subjectHash: input.subjectHash });
    return account;
  }

  async findIdentityById(identityId: string): Promise<AccountIdentityRecord | null> {
    return this.identityRecords.get(identityId) ?? null;
  }

  async findGrantByCodeDigest(codeDigestValue: string): Promise<GrantRecord | null> {
    return this.grants.get(codeDigestValue) ?? null;
  }

  async persistAuthorizationGrant(grant: AuthorizationGrantRecord): Promise<void> {
    if (this.grants.has(grant.codeDigest)) throw new CloudDomainError("AUTHORIZATION_GRANT_FAILED", "authorization grant already exists", 503);
    this.grants.set(grant.codeDigest, { ...grant });
  }

  async consumeGrantAndCreateSession(input: ConsumeGrantInput): Promise<{ status: "CONSUMED" | "MISSING" | "REPLAY" | "EXPIRED"; session?: SessionRecord }> {
    const grant = this.grants.get(input.codeDigest);
    if (!grant) return { status: "MISSING" };
    if (grant.status !== "ISSUED" || grant.consumedAt) return { status: "REPLAY" };
    if (grant.expiresAt.getTime() <= input.now.getTime()) {
      grant.status = "EXPIRED";
      return { status: "EXPIRED" };
    }
    grant.status = "CONSUMED";
    grant.consumedAt = input.now;
    const session = { ...input.session, status: "ACTIVE" as const };
    this.sessions.set(session.id, session);
    return { status: "CONSUMED", session };
  }

  async findSession(sessionId: string): Promise<SessionRecord | null> {
    return this.sessions.get(sessionId) ?? null;
  }

  async rotateSession(input: RotateSessionInput): Promise<RotateSessionResult> {
    const row = this.sessions.get(input.sessionId);
    if (!row) return { status: "MISSING" };
    if (row.status !== "ACTIVE" || row.expiresAt.getTime() <= input.now.getTime()) return { status: "INACTIVE" };
    if (!timingSafeStringEqual(row.refreshTokenDigest, input.expectedRefreshTokenDigest)) {
      row.status = "REVOKED";
      return { status: "REPLAY" };
    }
    row.refreshTokenDigest = input.nextRefreshTokenDigest;
    row.refreshGeneration += 1;
    return { status: "ROTATED", session: { ...row } };
  }

  async revokeSession(sessionId: string, _now: Date): Promise<void> {
    const row = this.sessions.get(sessionId);
    if (row?.status === "ACTIVE") row.status = "REVOKED";
  }

  async recordSecurityAudit(input: AuditInput): Promise<void> {
    this.audits.push({ ...input, metadata: { ...input.metadata } });
  }
}
