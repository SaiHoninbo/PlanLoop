import { createHash, randomBytes } from "node:crypto";
import { decodeJwt, EncryptJWT, jwtDecrypt, jwtVerify, SignJWT } from "jose";
import { normalizeIssuer } from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import {
  validateCloudHumanAccessToken,
  type ProviderCandidateStore,
  type ValidatedCloudIdentity,
  type ValidateCloudHumanAccessTokenOptions,
} from "./providerBinding.js";
import { DESKTOP_PROVIDER_REDIRECT_URI, type ProviderBindingReconciliationProviderMetadata } from "./providerBindingReconciliationService.js";
import type { EmailOtpConfig, EmailOtpRuntime, HumanIdentityBindingRecord, NativeHumanPrincipalRecord } from "./emailOtpHumanAuthService.js";

/** Public OAuth client contract used by Desktop.  Upstream provider metadata
 * never crosses this boundary. */
export const PLANLOOP_HUMAN_AUTH_CLIENT_ID = "planloop-desktop" as const;
export const PLANLOOP_HUMAN_AUTH_REDIRECT_URI = "com.planloop.desktop://oauth/callback" as const;
export const PLANLOOP_HUMAN_AUTH_TOKEN_TYPE = "Bearer" as const;
export const PLANLOOP_HUMAN_AUTH_TRANSACTION_KIND = "planloop-human-auth-transaction" as const;
export const PLANLOOP_HUMAN_AUTH_TOKEN_KIND = "planloop-human-auth" as const;

export interface FirstPartyHumanAuthConfig {
  enabled: true;
  issuer: string;
  audience: string;
  organizationId: string;
  organizationSlug: string;
  signingSecret: string;
  ttlSeconds: number;
  upstream: ProviderBindingReconciliationProviderMetadata;
  emailOtp?: EmailOtpConfig;
}

export interface FirstPartyHumanAuthRuntime {
  config: FirstPartyHumanAuthConfig;
  upstreamStore: ProviderCandidateStore;
  upstreamValidation?: ValidateCloudHumanAccessTokenOptions;
  emailOtpRuntime?: EmailOtpRuntime;
  now?: () => number;
}

export interface FirstPartyHumanAuthProviderMetadata {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  clientId: typeof PLANLOOP_HUMAN_AUTH_CLIENT_ID;
  audience: string;
  redirectUri: typeof PLANLOOP_HUMAN_AUTH_REDIRECT_URI;
  scopes: readonly ["openid"];
}

export interface HumanAuthorizationRequest {
  responseType: string;
  clientId: string;
  redirectUri: string;
  scope: string;
  audience?: string;
  state: string;
  codeChallenge: string;
  codeChallengeMethod: string;
}

export interface HumanAuthorizationResult {
  authorizationUrl: string;
  state: string;
}

export interface HumanTokenRequest {
  grantType: string;
  clientId: string;
  code: string;
  redirectUri: string;
  codeVerifier: string;
  state: string;
}

export interface HumanTokenResponse {
  access_token: string;
  token_type: typeof PLANLOOP_HUMAN_AUTH_TOKEN_TYPE;
  expires_in: number;
  refresh_token?: never;
  id_token?: never;
}

interface HumanAuthTransactionClaims {
  typ: typeof PLANLOOP_HUMAN_AUTH_TRANSACTION_KIND;
  client_id: typeof PLANLOOP_HUMAN_AUTH_CLIENT_ID;
  redirect_uri: typeof PLANLOOP_HUMAN_AUTH_REDIRECT_URI;
  code_challenge: string;
  upstream_client_id: string;
  upstream_redirect_uri: string;
  upstream_issuer: string;
  upstream_audience: string;
  upstream_token_endpoint: string;
}

interface PlanLoopHumanClaims {
  typ: typeof PLANLOOP_HUMAN_AUTH_TOKEN_KIND;
  pl_org: string;
  pl_identity_sub: string;
  pl_identity_authority?: "PLANLOOP_NATIVE" | "EXTERNAL_PROVIDER";
  pl_user?: string;
  pl_membership?: string;
  pl_provider?: string;
  pl_identity_iss?: string;
}

const MAX_CODE_BYTES = 4_096;
const MAX_VERIFIER_BYTES = 512;

function signingKey(secret: string): Uint8Array {
  // Domain separation lets the existing deployment custody secret be reused
  // without making the subject-hash digest itself a bearer or token key.
  return createHash("sha256").update("planloop-human-auth-signing-v1\u0000", "utf8").update(secret, "utf8").digest();
}

function transactionKey(secret: string): Uint8Array {
  // Keep the browser-visible transaction opaque.  The broker still binds the
  // encrypted claims to its server-side configuration, while the same
  // deployment-custodied secret provides a separately domain-separated JWE
  // key for the short-lived authorization transaction.
  return createHash("sha256").update("planloop-human-auth-transaction-v1\u0000", "utf8").update(secret, "utf8").digest();
}

function nowMs(runtime: FirstPartyHumanAuthRuntime): number {
  return runtime.now?.() ?? Date.now();
}

function assertEnabled(runtime: FirstPartyHumanAuthRuntime): void {
  if (!runtime.config.enabled) throw new CloudDomainError("HUMAN_AUTH_DISABLED", "first-party human authentication is disabled", 404);
}

function assertSafeText(value: unknown, name: string, maxBytes: number): string {
  if (typeof value !== "string" || value.length === 0 || Buffer.byteLength(value, "utf8") > maxBytes || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new CloudDomainError("HUMAN_AUTH_REQUEST_INVALID", `${name} is invalid`, 400);
  }
  return value;
}

function assertHttps(value: string, name: string): void {
  let url: URL;
  try { url = new URL(value); } catch { throw new CloudDomainError("HUMAN_AUTH_CONFIGURATION_INVALID", `${name} is invalid`, 500); }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new CloudDomainError("HUMAN_AUTH_CONFIGURATION_INVALID", `${name} is invalid`, 500);
  }
}

function assertRequest(request: HumanAuthorizationRequest, expectedAudience: string): void {
  if (request.responseType !== "code" || request.clientId !== PLANLOOP_HUMAN_AUTH_CLIENT_ID || request.redirectUri !== PLANLOOP_HUMAN_AUTH_REDIRECT_URI || request.codeChallengeMethod !== "S256") {
    throw new CloudDomainError("HUMAN_AUTH_REQUEST_INVALID", "the first-party OAuth contract is invalid", 400);
  }
  if (request.audience !== undefined && request.audience !== expectedAudience) {
    throw new CloudDomainError("HUMAN_AUTH_REQUEST_INVALID", "the first-party OAuth audience is invalid", 400);
  }
  assertSafeText(request.state, "state", 2_048);
  assertSafeText(request.codeChallenge, "code_challenge", 512);
  if (!/^[A-Za-z0-9_-]+$/u.test(request.codeChallenge)) throw new CloudDomainError("HUMAN_AUTH_REQUEST_INVALID", "code_challenge is invalid", 400);
  if (!request.scope.split(/\s+/u).includes("openid")) throw new CloudDomainError("HUMAN_AUTH_REQUEST_INVALID", "openid scope is required", 400);
}

function assertTokenRequest(request: HumanTokenRequest): void {
  if (request.grantType !== "authorization_code" || request.clientId !== PLANLOOP_HUMAN_AUTH_CLIENT_ID || request.redirectUri !== PLANLOOP_HUMAN_AUTH_REDIRECT_URI) {
    throw new CloudDomainError("HUMAN_AUTH_TOKEN_REQUEST_INVALID", "the first-party token contract is invalid", 400);
  }
  assertSafeText(request.code, "code", MAX_CODE_BYTES);
  assertSafeText(request.codeVerifier, "code_verifier", MAX_VERIFIER_BYTES);
  assertSafeText(request.state, "state", 8_192);
}

function assertConfiguredUpstream(runtime: FirstPartyHumanAuthRuntime): void {
  assertHttps(runtime.config.issuer, "issuer");
  assertHttps(runtime.config.upstream.authorizationEndpoint, "upstream.authorizationEndpoint");
  assertHttps(runtime.config.upstream.tokenEndpoint, "upstream.tokenEndpoint");
  if (!runtime.config.signingSecret || Buffer.byteLength(runtime.config.signingSecret, "utf8") < 32) {
    throw new CloudDomainError("HUMAN_AUTH_CONFIGURATION_INVALID", "first-party signing custody is not configured", 500);
  }
}

function buildUpstreamAuthorizationUrl(runtime: FirstPartyHumanAuthRuntime, upstreamState: string, request: HumanAuthorizationRequest): string {
  const upstream = runtime.config.upstream;
  const url = new URL(upstream.authorizationEndpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", upstream.oauthClientId);
  url.searchParams.set("audience", upstream.canonicalAudience);
  url.searchParams.set("redirect_uri", DESKTOP_PROVIDER_REDIRECT_URI);
  url.searchParams.set("scope", upstream.oauthScopes.join(" "));
  url.searchParams.set("state", upstreamState);
  url.searchParams.set("code_challenge", request.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

export function firstPartyHumanAuthProviderMetadata(baseURL: URL, audience = "planloop-desktop"): FirstPartyHumanAuthProviderMetadata {
  const origin = new URL(baseURL.toString());
  return {
    authorizationEndpoint: new URL("/v1/auth/human/authorize", origin).toString(),
    tokenEndpoint: new URL("/v1/auth/human/token", origin).toString(),
    clientId: PLANLOOP_HUMAN_AUTH_CLIENT_ID,
    audience,
    redirectUri: PLANLOOP_HUMAN_AUTH_REDIRECT_URI,
    scopes: ["openid"],
  };
}

export async function startFirstPartyHumanAuthorization(
  runtime: FirstPartyHumanAuthRuntime,
  request: HumanAuthorizationRequest,
): Promise<HumanAuthorizationResult> {
  assertEnabled(runtime);
  assertConfiguredUpstream(runtime);
  assertRequest(request, runtime.config.audience);
  const now = nowMs(runtime);
  const transaction = await new EncryptJWT({
    typ: PLANLOOP_HUMAN_AUTH_TRANSACTION_KIND,
    client_id: PLANLOOP_HUMAN_AUTH_CLIENT_ID,
    redirect_uri: PLANLOOP_HUMAN_AUTH_REDIRECT_URI,
    code_challenge: request.codeChallenge,
    upstream_client_id: runtime.config.upstream.oauthClientId,
    upstream_redirect_uri: DESKTOP_PROVIDER_REDIRECT_URI,
    upstream_issuer: runtime.config.upstream.normalizedIssuer,
    upstream_audience: runtime.config.upstream.canonicalAudience,
    upstream_token_endpoint: runtime.config.upstream.tokenEndpoint,
  } satisfies HumanAuthTransactionClaims)
    .setProtectedHeader({ alg: "dir", enc: "A256GCM", typ: "JWT" })
    .setIssuer(runtime.config.issuer)
    .setAudience(runtime.config.audience)
    .setSubject(request.state)
    .setJti(Buffer.from(randomBytes(18)).toString("base64url"))
    .setIssuedAt(Math.floor(now / 1_000))
    .setExpirationTime(Math.floor(now / 1_000) + runtime.config.ttlSeconds)
    .encrypt(transactionKey(runtime.config.signingSecret));
  // Preserve the Desktop-generated CSRF state as a prefix while binding the
  // server-side transaction in a signed suffix. The broker callback therefore
  // returns a state Desktop can validate and the token endpoint can verify.
  const upstreamState = `${request.state}.${transaction}`;
  return { authorizationUrl: buildUpstreamAuthorizationUrl(runtime, upstreamState, request), state: upstreamState };
}

async function verifyTransaction(runtime: FirstPartyHumanAuthRuntime, state: string): Promise<HumanAuthTransactionClaims> {
  try {
    const stateParts = state.split(".");
    // A compact JWE has five dot-separated segments.  The desktop CSRF state
    // is preserved as the prefix, so only the final five segments are the
    // broker transaction regardless of dots in the caller-provided state.
    const transaction = stateParts.length >= 6 ? stateParts.slice(-5).join(".") : state;
    const result = await jwtDecrypt(transaction, transactionKey(runtime.config.signingSecret), {
      keyManagementAlgorithms: ["dir"],
      contentEncryptionAlgorithms: ["A256GCM"],
      issuer: runtime.config.issuer,
      audience: runtime.config.audience,
      currentDate: new Date(nowMs(runtime)),
    });
    const claims = result.payload as Partial<HumanAuthTransactionClaims>;
    if (claims.typ !== PLANLOOP_HUMAN_AUTH_TRANSACTION_KIND || claims.client_id !== PLANLOOP_HUMAN_AUTH_CLIENT_ID || claims.redirect_uri !== PLANLOOP_HUMAN_AUTH_REDIRECT_URI || typeof claims.code_challenge !== "string" || typeof claims.upstream_client_id !== "string" || typeof claims.upstream_redirect_uri !== "string" || typeof claims.upstream_issuer !== "string" || typeof claims.upstream_audience !== "string" || typeof claims.upstream_token_endpoint !== "string") throw new Error("invalid transaction claims");
    return claims as HumanAuthTransactionClaims;
  } catch {
    throw new CloudDomainError("HUMAN_AUTH_STATE_INVALID", "first-party OAuth state is invalid or expired", 401);
  }
}

function assertPkce(verifier: string, challenge: string): void {
  const actual = createHash("sha256").update(verifier, "ascii").digest("base64url");
  if (actual !== challenge) throw new CloudDomainError("HUMAN_AUTH_PKCE_INVALID", "first-party OAuth PKCE binding is invalid", 401);
}

async function exchangeUpstreamCode(runtime: FirstPartyHumanAuthRuntime, transaction: HumanAuthTransactionClaims, request: HumanTokenRequest): Promise<ValidatedCloudIdentity> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5_000);
  let response: Response;
  try {
    response = await (runtime.upstreamValidation?.fetchImpl ?? fetch)(transaction.upstream_token_endpoint, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({ grant_type: "authorization_code", code: request.code, client_id: transaction.upstream_client_id, redirect_uri: transaction.upstream_redirect_uri, code_verifier: request.codeVerifier }).toString(),
      signal: controller.signal,
    });
  } catch {
    throw new CloudDomainError("HUMAN_AUTH_UPSTREAM_TOKEN_EXCHANGE_FAILED", "upstream authorization code exchange failed", 401);
  } finally {
    clearTimeout(timeout);
  }
  if (!response.ok || (response.status >= 300 && response.status < 400)) throw new CloudDomainError("HUMAN_AUTH_UPSTREAM_TOKEN_EXCHANGE_FAILED", "upstream authorization code exchange failed", 401);
  let payload: unknown;
  try { payload = await response.json(); } catch { throw new CloudDomainError("HUMAN_AUTH_UPSTREAM_TOKEN_INVALID", "upstream token response was invalid", 401); }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new CloudDomainError("HUMAN_AUTH_UPSTREAM_TOKEN_INVALID", "upstream token response was invalid", 401);
  const record = payload as { access_token?: unknown };
  if (typeof record.access_token !== "string" || !record.access_token) throw new CloudDomainError("HUMAN_AUTH_UPSTREAM_TOKEN_INVALID", "upstream access token was missing", 401);
  try {
    const identity = await validateCloudHumanAccessToken(record.access_token, runtime.upstreamStore, nowMs(runtime), runtime.upstreamValidation);
    if (identity.organizationId !== runtime.config.organizationId) throw new Error("upstream organization mismatch");
    return identity;
  } catch {
    throw new CloudDomainError("HUMAN_AUTH_UPSTREAM_IDENTITY_INVALID", "upstream identity did not validate for this organization", 401);
  }
}

export async function completeFirstPartyHumanToken(
  runtime: FirstPartyHumanAuthRuntime,
  request: HumanTokenRequest,
): Promise<HumanTokenResponse> {
  assertEnabled(runtime);
  assertConfiguredUpstream(runtime);
  assertTokenRequest(request);
  const transaction = await verifyTransaction(runtime, request.state);
  assertPkce(request.codeVerifier, transaction.code_challenge);
  if (transaction.upstream_client_id !== runtime.config.upstream.oauthClientId || transaction.upstream_redirect_uri !== DESKTOP_PROVIDER_REDIRECT_URI || transaction.upstream_token_endpoint !== runtime.config.upstream.tokenEndpoint || transaction.upstream_issuer !== runtime.config.upstream.normalizedIssuer || transaction.upstream_audience !== runtime.config.upstream.canonicalAudience) {
    throw new CloudDomainError("HUMAN_AUTH_STATE_INVALID", "first-party OAuth state no longer matches server authority", 401);
  }
  const identity = await exchangeUpstreamCode(runtime, transaction, request);
  if (!identity.providerBindingId) throw new CloudDomainError("HUMAN_AUTH_UPSTREAM_IDENTITY_INVALID", "upstream identity did not include a provider binding", 401);
  const now = nowMs(runtime);
  const expiresIn = runtime.config.ttlSeconds;
  const token = await new SignJWT({
    typ: PLANLOOP_HUMAN_AUTH_TOKEN_KIND,
    pl_org: runtime.config.organizationId,
    pl_identity_authority: "EXTERNAL_PROVIDER",
    pl_provider: identity.providerBindingId,
    pl_identity_iss: identity.normalizedIssuer,
    pl_identity_sub: identity.subject,
  } satisfies PlanLoopHumanClaims)
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setIssuer(runtime.config.issuer)
    .setAudience(runtime.config.audience)
    .setSubject(identity.subject)
    .setJti(Buffer.from(randomBytes(18)).toString("base64url"))
    .setIssuedAt(Math.floor(now / 1_000))
    .setExpirationTime(Math.floor(now / 1_000) + expiresIn)
    .sign(signingKey(runtime.config.signingSecret));
  return { access_token: token, token_type: PLANLOOP_HUMAN_AUTH_TOKEN_TYPE, expires_in: expiresIn };
}

/** Issues a PlanLoop-native bearer without fabricating an external provider.
 * The native principal is already resolved against the organization and active
 * membership by the password/OTP persistence layer. */
export async function issuePlanLoopNativeHumanBearer(
  runtime: FirstPartyHumanAuthRuntime,
  principal: NativeHumanPrincipalRecord,
): Promise<HumanTokenResponse> {
  assertEnabled(runtime);
  if (
    principal.organizationId !== runtime.config.organizationId ||
    !principal.userActive ||
    !principal.membershipActive ||
    principal.subject !== `planloop-native-user:${principal.userId}`
  ) {
    throw new CloudDomainError("HUMAN_AUTH_IDENTITY_NOT_AUTHORIZED", "native identity is not authorized", 401);
  }
  const now = nowMs(runtime);
  const expiresIn = runtime.config.ttlSeconds;
  const token = await new SignJWT({
    typ: PLANLOOP_HUMAN_AUTH_TOKEN_KIND,
    pl_org: runtime.config.organizationId,
    pl_identity_authority: "PLANLOOP_NATIVE",
    pl_user: principal.userId,
    pl_membership: principal.membershipId,
    pl_identity_sub: principal.subject,
  } satisfies PlanLoopHumanClaims)
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setIssuer(runtime.config.issuer)
    .setAudience(runtime.config.audience)
    .setSubject(principal.subject)
    .setJti(Buffer.from(randomBytes(18)).toString("base64url"))
    .setIssuedAt(Math.floor(now / 1_000))
    .setExpirationTime(Math.floor(now / 1_000) + expiresIn)
    .sign(signingKey(runtime.config.signingSecret));
  return { access_token: token, token_type: PLANLOOP_HUMAN_AUTH_TOKEN_TYPE, expires_in: expiresIn };
}

/** Issue the product-owned bearer after legacy external-provider identity
 * verification. The binding preserves the existing provider id and
 * subject-hash lineage so the membership/device/session authority remains
 * unchanged. Native principals use issuePlanLoopNativeHumanBearer instead. */
export async function issuePlanLoopHumanBearerForBinding(
  runtime: FirstPartyHumanAuthRuntime,
  binding: HumanIdentityBindingRecord,
): Promise<HumanTokenResponse> {
  assertEnabled(runtime);
  const providerBindingActive = runtime.emailOtpRuntime
    ? await runtime.emailOtpRuntime.persistence.isProviderBindingActive(binding.providerBindingId, runtime.config.organizationId)
    : false;
  if (!runtime.config.emailOtp || binding.organizationId !== runtime.config.organizationId || binding.status !== "ACTIVE" || binding.providerBindingId !== runtime.config.upstream.id || !providerBindingActive) {
    throw new CloudDomainError("HUMAN_AUTH_IDENTITY_NOT_AUTHORIZED", "identity binding is not authorized", 401);
  }
  const now = nowMs(runtime);
  const expiresIn = runtime.config.ttlSeconds;
  const token = await new SignJWT({
    typ: PLANLOOP_HUMAN_AUTH_TOKEN_KIND,
    pl_org: runtime.config.organizationId,
    pl_identity_authority: "EXTERNAL_PROVIDER",
    pl_provider: binding.providerBindingId,
    pl_identity_iss: binding.subjectHashIssuer,
    pl_identity_sub: binding.subjectHashSubject,
  } satisfies PlanLoopHumanClaims)
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setIssuer(runtime.config.issuer)
    .setAudience(runtime.config.audience)
    .setSubject(binding.subjectHashSubject)
    .setJti(Buffer.from(randomBytes(18)).toString("base64url"))
    .setIssuedAt(Math.floor(now / 1_000))
    .setExpirationTime(Math.floor(now / 1_000) + expiresIn)
    .sign(signingKey(runtime.config.signingSecret));
  return { access_token: token, token_type: PLANLOOP_HUMAN_AUTH_TOKEN_TYPE, expires_in: expiresIn };
}

/** Validate only PlanLoop-issued human credentials. External provider tokens
 * cannot satisfy this path because issuer, audience and HMAC signature are
 * all bound to the Cloud-owned contract. */
export async function validatePlanLoopHumanBearer(
  token: string,
  runtime: FirstPartyHumanAuthRuntime,
): Promise<ValidatedCloudIdentity> {
  assertEnabled(runtime);
  try {
    const claims = decodeJwt(token);
    if (claims.iss !== runtime.config.issuer) throw new Error("not first-party issuer");
    const result = await jwtVerify(token, signingKey(runtime.config.signingSecret), {
      algorithms: ["HS256"],
      issuer: runtime.config.issuer,
      audience: runtime.config.audience,
      currentDate: new Date(nowMs(runtime)),
    });
    const payload = result.payload as Partial<PlanLoopHumanClaims>;
    if (payload.typ !== PLANLOOP_HUMAN_AUTH_TOKEN_KIND || typeof result.payload.sub !== "string" || typeof payload.pl_org !== "string" || payload.pl_org !== runtime.config.organizationId || typeof payload.pl_identity_sub !== "string") throw new Error("invalid first-party claims");
    if (payload.pl_identity_authority === "PLANLOOP_NATIVE") {
      if (typeof payload.pl_user !== "string" || typeof payload.pl_membership !== "string" || payload.pl_identity_sub !== `planloop-native-user:${payload.pl_user}` || payload.pl_provider !== undefined || payload.pl_identity_iss !== undefined || result.payload.sub !== payload.pl_identity_sub) throw new Error("invalid native claims");
      const principal = runtime.emailOtpRuntime?.persistence.findNativePrincipal
        ? await runtime.emailOtpRuntime.persistence.findNativePrincipal({ userId: payload.pl_user, membershipId: payload.pl_membership, organizationId: runtime.config.organizationId })
        : null;
      if (!principal || !principal.userActive || !principal.membershipActive || principal.subject !== payload.pl_identity_sub) throw new Error("native principal is not active");
      return {
        subject: payload.pl_identity_sub,
        normalizedIssuer: runtime.config.issuer,
        organizationId: payload.pl_org,
        providerBindingId: null,
        authorityKind: "PLANLOOP_NATIVE",
        nativeUserId: payload.pl_user,
        nativeMembershipId: payload.pl_membership,
        tenantClaimValue: null,
        claims: result.payload,
      };
    }
    if (payload.pl_identity_authority !== undefined && payload.pl_identity_authority !== "EXTERNAL_PROVIDER") throw new Error("unknown identity authority");
    if (payload.pl_provider !== runtime.config.upstream.id || typeof payload.pl_identity_iss !== "string" || payload.pl_identity_iss !== runtime.config.upstream.normalizedIssuer) throw new Error("invalid external claims");
    const identityIssuer = normalizeIssuer(payload.pl_identity_iss);
    return {
      subject: payload.pl_identity_sub,
      normalizedIssuer: runtime.config.issuer,
      organizationId: payload.pl_org,
      providerBindingId: payload.pl_provider,
      authorityKind: "EXTERNAL_PROVIDER",
      tenantClaimValue: null,
      subjectHashIssuer: identityIssuer,
      subjectHashSubject: payload.pl_identity_sub,
      claims: result.payload,
    };
  } catch {
    throw new CloudDomainError("ACCESS_TOKEN_NOT_AUTHORIZED", "PlanLoop human credential was not accepted", 401);
  }
}
