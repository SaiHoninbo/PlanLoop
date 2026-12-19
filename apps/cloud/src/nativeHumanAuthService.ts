import { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { EncryptJWT, jwtDecrypt, jwtVerify, SignJWT, type JWTPayload } from "jose";
import { CloudDomainError } from "./errors.js";
import {
  changePlanLoopPassword,
  createOrReplacePlanLoopPasswordCredential,
  passwordAuthLockSeconds,
  passwordAuthMaxAttempts,
  type PasswordAuthRuntime,
  type PasswordCredentialLifecycleRuntime,
  validatePasswordInput,
  verifyPlanLoopPassword,
} from "./passwordAuthService.js";
import type { PublicProviderMetadata, ValidatedCloudIdentity } from "./providerBinding.js";
import {
  CHATGPT_PM_CLIENT_ID,
  type NativePmClientId,
  NATIVE_PM_CONSENT_PATH,
  NATIVE_PM_OAUTH_SCOPE,
  NATIVE_PM_REFRESH_TTL_SECONDS,
  NATIVE_PM_RENEWABLE_SCOPE,
  WORKSPACE_MCP_OAUTH_SCOPE,
  type NativeMcpGrant,
  type NativeMcpScope,
  isNativePmScope,
  isNativePmClientId,
  isNativePmClientRedirect,
  requestsPmOfflineAccess,
  verifyNativePmClientMetadata,
} from "./nativePmOAuth.js";

type OperatorRole = "platform_operator" | "workspace_owner" | "workspace_admin";

interface AuthenticatedOperatorPrincipal {
  authenticated: true;
  source: "CLOUD_OPERATOR_CHANNEL" | "VALIDATED_HUMAN_BEARER";
  subject: string;
  organizationId: string;
  userId: string;
  role: OperatorRole;
}

/** PlanLoop is the normal human identity authority; provider paths are separate compatibility routes. */
export const PLANLOOP_NATIVE_HUMAN_AUTH_PROVIDER_ID = "planloop-native-human" as const;
/** Historical public name retained for the encrypted authorization-code kind. */
export const PLANLOOP_NATIVE_HUMAN_AUTH_TRANSACTION_KIND = "planloop-native-human-auth-code" as const;
export const PLANLOOP_NATIVE_HUMAN_AUTH_TOKEN_KIND = "planloop-native-human-bearer" as const;
export const PLANLOOP_NATIVE_HUMAN_AUTH_CLIENT_ID = "planloop-desktop" as const;
export const PLANLOOP_NATIVE_HUMAN_AUTH_REDIRECT_URI = "com.planloop.desktop://oauth/callback" as const;
export const PLANLOOP_NATIVE_HUMAN_AUTH_WEB_CLIENT_ID = "planloop-cloud-admin" as const;
export const PLANLOOP_NATIVE_HUMAN_AUTH_WEB_REDIRECT_PATH = "/admin/callback" as const;
export const PLANLOOP_NATIVE_HUMAN_AUTH_TOKEN_TYPE = "Bearer" as const;
export const PLANLOOP_NATIVE_HUMAN_AUTH_VERIFICATION_PATH = "/v1/auth/human/verify" as const;

const NATIVE_AUTHORIZATION_TRANSACTION_KIND = "planloop-native-human-authorization-transaction" as const;
const NATIVE_PM_BEARER_KIND = "planloop-native-pm-bearer";
const NATIVE_PM_REFRESH_KIND = "planloop-native-pm-refresh";
const NATIVE_HUMAN_REFRESH_KIND = "planloop-native-human-refresh";
const NATIVE_HUMAN_REFRESH_RECEIPT_KIND = "planloop-native-human-refresh-receipt-v1";
const NATIVE_IDENTITY_AUTHORITY = "PLANLOOP_NATIVE" as const;
const NATIVE_HUMAN_REFRESH_TTL_SECONDS = NATIVE_PM_REFRESH_TTL_SECONDS;
const EMAIL_MAX_BYTES = 320;
const STATE_MAX_BYTES = 2_048;
const TRANSACTION_MAX_BYTES = 1_024;
const CODE_MAX_BYTES = 64;
const CODE_VERIFIER_MAX_BYTES = 512;
const DEFAULT_CHALLENGE_TTL_SECONDS = 600;
const DEFAULT_AUTHORIZATION_CODE_TTL_SECONDS = 300;
const DEFAULT_BEARER_TTL_SECONDS = 3_600;
const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_RATE_LIMIT_WINDOW_SECONDS = 900;
const DEFAULT_MAX_CHALLENGES_PER_SUBJECT = 3;
const DEFAULT_MAX_CHALLENGES_PER_SOURCE = 20;

/** Existing, active User + Membership pair. User.subjectHash is not native identity authority. */
export interface NativeHumanPrincipal {
  userId: string;
  membershipId: string;
  organizationId: string;
  emailNormalized: string;
}

/** Exact native branch of the live HumanAuthChallenge durable model (0024–0026). */
export interface NativeHumanAuthTransactionRecord {
  id: string;
  organizationId: string;
  authorityKind: typeof NATIVE_IDENTITY_AUTHORITY;
  purpose: "LOGIN" | "RECOVERY";
  identityBindingId: null;
  nativeUserId: string;
  nativeMembershipId: string;
  emailNormalized: string;
  /** sourceDigest.transactionDigest; both are keyed opaque digests. */
  transactionHash: string;
  otpHash: string;
  codeChallenge: string;
  redirectUri: string;
  clientId: string;
  stateHash: string;
  expiresAt: number;
  attemptCount: number;
  maxAttempts: number;
  consumedAt: number | null;
  authorizationCodeHash: string | null;
  authorizationCodeExpiresAt: number | null;
  authorizationCodeConsumedAt: number | null;
  createdAt: number;
}

export interface NativeHumanAuthStore {
  createChallengeWithRateLimit(input: {
    id: string;
    organizationId: string;
    transactionDigest: string;
    sourceDigest: string;
    nativeUserId: string;
    nativeMembershipId: string;
    emailNormalized: string;
    purpose?: "LOGIN" | "RECOVERY";
    otpHash: string;
    codeChallenge: string;
    stateHash: string;
    redirectUri?: string;
    clientId?: string;
    expiresAt: number;
    maxAttempts: number;
    createdAt: number;
    now: number;
    windowMs: number;
    subjectLimit: number;
    sourceLimit: number;
  }): Promise<NativeHumanAuthTransactionRecord>;
  findChallengeByTransaction(input: {
    organizationId: string;
    transactionDigest: string;
    nativeUserId: string;
    nativeMembershipId: string;
    emailNormalized: string;
    purpose?: "LOGIN" | "RECOVERY";
  }): Promise<NativeHumanAuthTransactionRecord | null>;
  /** Also durably records a failed attempt before returning an error. */
  consumeChallenge(input: {
    id: string;
    organizationId: string;
    transactionDigest: string;
    otpHash: string;
    purpose?: "LOGIN" | "RECOVERY";
    authorizationCodeHash?: string;
    authorizationCodeExpiresAt?: number;
    now: number;
  }): Promise<NativeHumanAuthTransactionRecord>;
  /** Password success creates the same native HumanAuthChallenge, never a second session store. */
  authorizeWithPassword(input: {
    id: string;
    organizationId: string;
    transactionDigest: string;
    sourceDigest: string;
    nativeUserId: string;
    nativeMembershipId: string;
    emailNormalized: string;
    redirectUri?: string;
    clientId?: string;
    otpHash: string;
    codeChallenge: string;
    stateHash: string;
    authorizationCodeHash: string;
    authorizationCodeExpiresAt: number;
    now: number;
  }): Promise<NativeHumanAuthTransactionRecord>;
  consumeAuthorizationCode(input: {
    authorizationCodeHash: string;
    now: number;
  }): Promise<NativeHumanAuthTransactionRecord>;
}

export interface NativeHumanAuthIdentityStore {
  findNativePrincipalsByEmail(input: {
    organizationId: string;
    emailNormalized: string;
  }): Promise<readonly NativeHumanPrincipal[]>;
  findNativePrincipal(input: {
    organizationId: string;
    userId: string;
    membershipId: string;
  }): Promise<NativeHumanPrincipal | null>;
}

export interface NativeHumanAuthVerificationDelivery {
  sendVerificationCode(input: { recipientEmail: string; code: string; expiresAt: string }): Promise<void>;
}

export interface NativeHumanAuthConfig {
  enabled: true;
  issuer: string;
  audience: string;
  organizationId: string;
  /** Retained for surrounding runtime compatibility; native lookup never derives it. */
  subjectHashSecret: string;
  signingSecret: string;
  pmOAuthResource?: string;
  workspaceMcpOAuthResource?: string;
  challengeTtlSeconds?: number;
  authorizationCodeTtlSeconds?: number;
  bearerTtlSeconds?: number;
  maxAttempts?: number;
  rateLimitWindowSeconds?: number;
  maxChallengesPerSubject?: number;
  maxChallengesPerSource?: number;
}

export interface NativeHumanAuthRuntime {
  config: NativeHumanAuthConfig;
  store: NativeHumanAuthStore;
  identityStore: NativeHumanAuthIdentityStore;
  delivery?: NativeHumanAuthVerificationDelivery;
  now?: () => number;
  generateVerificationCode?: () => string;
  passwordAuth?: PasswordAuthRuntime;
  passwordCredentialLifecycle?: PasswordCredentialLifecycleRuntime;
  humanTokenRevocations?: NativeHumanTokenRevocations;
  pmTokenRevocations?: NativePmTokenRevocations;
  pmClientMetadataFetch?: typeof fetch;
}

type NativePmTokenReceipt = { tokenId: string; organizationId: string; userId: string };

export interface NativeHumanTokenRevocations {
  isRevoked(tokenId: string): Promise<boolean>;
  revoke(input: NativePmTokenReceipt & { kind?: "grant" }): Promise<void>;
  /** Returns false when this refresh-token ID has already been consumed. */
  consumeRefresh(input: NativePmTokenReceipt & { grantId: string }): Promise<boolean>;
  consumeRefreshWithReceipt(input: NativePmTokenReceipt & {
    grantId: string;
    requestDigest: string | null;
    receiptCiphertext: string | null;
  }): Promise<NativeHumanRefreshConsumptionReadback>;
}

export interface NativeHumanRefreshConsumptionReadback {
  created: boolean;
  receipt?: {
    action: string;
    organizationId: string;
    actorUserId: string | null;
    resourceType: string;
    resourceId: string | null;
    metadata: unknown;
  } | null;
}

export interface NativePmTokenRevocations {
  isRevoked(tokenId: string): Promise<boolean>;
  revoke(input: NativePmTokenReceipt & { kind?: "grant" }): Promise<void>;
  /** Returns false when the receipt for this refresh token already exists. */
  consumeRefresh(input: NativePmTokenReceipt & { grantId: string }): Promise<boolean>;
}

/** Public Desktop contract for the same Native runtime that owns authorize/token. */
export function readNativeHumanProviderMetadata(runtime: NativeHumanAuthRuntime): PublicProviderMetadata {
  assertConfigured(runtime);
  return {
    providerBindingId: PLANLOOP_NATIVE_HUMAN_AUTH_PROVIDER_ID,
    authorizationIssuer: runtime.config.issuer,
    canonicalAudience: runtime.config.audience,
    authorizationEndpoint: new URL("/v1/auth/human/authorize", runtime.config.issuer).toString(),
    tokenEndpoint: new URL("/v1/auth/human/token", runtime.config.issuer).toString(),
    clientId: PLANLOOP_NATIVE_HUMAN_AUTH_CLIENT_ID,
    scopes: ["openid", ...(runtime.humanTokenRevocations ? ["offline_access"] : [])],
    pkceMethod: "S256",
    redirectUri: PLANLOOP_NATIVE_HUMAN_AUTH_REDIRECT_URI,
  };
}

export interface NativeHumanAuthMembershipResolver {
  resolveMembership(identity: ValidatedCloudIdentity, workspaceId: string): Promise<{
    membershipActive: boolean;
    role: string;
    userId?: string | null;
  }>;
}

export interface NativeHumanAuthorizationRequest {
  responseType: string;
  clientId: string;
  redirectUri: string;
  scope: string;
  audience?: string;
  resource?: string;
  state: string;
  codeChallenge: string;
  codeChallengeMethod: string;
}
export interface NativeHumanAuthorizationResult {
  authorizationUrl: string;
  state: string;
  transactionId: string;
  expiresAt: string;
}
export interface NativeHumanVerificationRequest {
  transactionId: string;
  state: string;
  email: string;
  sourceKey?: string;
  purpose?: "LOGIN" | "RECOVERY";
}
export interface NativeHumanVerificationResult {
  transactionId: string;
  status: "CODE_SENT";
  expiresAt: string;
}
export interface NativeHumanChallengeVerificationRequest {
  transactionId: string;
  state: string;
  email: string;
  code: string;
}
export interface NativeHumanChallengeVerificationResult {
  code: string;
  state: string;
  redirectUri: string;
  expiresAt: string;
  issuer?: string;
}
export interface NativeHumanPasswordVerificationRequest {
  transactionId: string;
  state: string;
  email: string;
  password: string;
  pmConsent?: boolean;
  pmRenewal?: boolean;
}
export interface NativeHumanPasswordChangeRequest {
  userId: string;
  currentPassword: string;
  newPassword: string;
}
export interface NativeHumanPasswordProvisionRequest {
  userId: string;
  password: string;
  mustChangePassword?: boolean;
}
export interface NativeHumanTokenRequest {
  grantType: string;
  clientId: string;
  code: string;
  redirectUri: string;
  codeVerifier: string;
  state: string;
}
export interface NativeHumanTokenResponse {
  access_token: string;
  token_type: typeof PLANLOOP_NATIVE_HUMAN_AUTH_TOKEN_TYPE;
  expires_in: number;
  scope?: NativeMcpGrant;
  refresh_token?: string;
  id_token?: never;
}

interface NativeHumanAuthorizationTransactionClaims extends JWTPayload {
  typ: typeof NATIVE_AUTHORIZATION_TRANSACTION_KIND;
  pl_org: string;
  state_hash: string;
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  pm_resource?: string;
  pm_offline_access?: true;
  human_offline_access?: true;
}
interface NativeHumanAuthorizationCodeClaims extends JWTPayload {
  typ: typeof PLANLOOP_NATIVE_HUMAN_AUTH_TRANSACTION_KIND;
  challenge_id: string;
  pl_org: string;
  native_user_id: string;
  native_membership_id: string;
  state_hash: string;
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  pm_resource?: string;
  pm_password_changed_at?: number | null;
  pm_renewal_scope?: NativeMcpGrant;
  workspace_password_changed_at?: number | null;
  human_offline_access?: true;
}
interface NativeHumanBearerClaims extends JWTPayload {
  typ: typeof PLANLOOP_NATIVE_HUMAN_AUTH_TOKEN_KIND | typeof NATIVE_PM_BEARER_KIND;
  pl_org: string;
  pl_provider: typeof PLANLOOP_NATIVE_HUMAN_AUTH_PROVIDER_ID;
  pl_identity_authority: typeof NATIVE_IDENTITY_AUTHORITY;
  pl_identity_iss: string;
  pl_identity_sub: string;
  pl_user: string;
  pl_membership: string;
  scope?: NativeMcpScope;
  pm_grant_id?: string;
  /** Absent only on pre-client-bound ChatGPT bearer tokens. */
  pm_client_id?: NativePmClientId;
  workspace_password_changed_at?: number | null;
  human_client_id?: typeof PLANLOOP_NATIVE_HUMAN_AUTH_CLIENT_ID;
  human_grant_id?: string;
  human_password_changed_at?: number | null;
}

interface NativePmRefreshClaims extends JWTPayload {
  typ: typeof NATIVE_PM_REFRESH_KIND;
  client_id: NativePmClientId;
  pl_org: string;
  pl_user: string;
  pl_membership: string;
  aud: string;
  scope: NativeMcpGrant;
  grant_id: string;
  password_changed_at: number | null;
  jti: string;
  exp: number;
}

interface NativeHumanRefreshClaims extends JWTPayload {
  typ: typeof NATIVE_HUMAN_REFRESH_KIND;
  client_id: typeof PLANLOOP_NATIVE_HUMAN_AUTH_CLIENT_ID;
  pl_org: string;
  pl_user: string;
  pl_membership: string;
  grant_id: string;
  password_changed_at: number | null;
  jti: string;
  exp: number;
}

type NativePmRenewalConsent = { scope: NativeMcpGrant; passwordChangedAt: number | null };
type NativePmRenewal = NativePmRenewalConsent & { id: string; expiresAt: number };
type NativeHumanRenewal = { id: string; expiresAt: number; passwordChangedAt: number | null };

function nowMs(runtime: NativeHumanAuthRuntime): number {
  return runtime.now?.() ?? Date.now();
}
function isUuid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value);
}
function nativeSubject(userId: string): string {
  return `planloop-native-user:${userId}`;
}
function assertEnabled(runtime: { config: Pick<NativeHumanAuthConfig, "enabled"> }): void {
  if (!runtime.config.enabled) throw new CloudDomainError("HUMAN_AUTH_DISABLED", "native human authentication is disabled", 404);
}
function boundedPositive(value: number | undefined, fallback: number, name: string, maximum: number): number {
  const result = value ?? fallback;
  if (!Number.isSafeInteger(result) || result < 1 || result > maximum) throw new CloudDomainError("HUMAN_AUTH_CONFIGURATION_INVALID", `${name} is outside its bounded range`, 500);
  return result;
}
function configValue(runtime: NativeHumanAuthRuntime, name: keyof NativeHumanAuthConfig): number {
  switch (name) {
    case "challengeTtlSeconds": return boundedPositive(runtime.config.challengeTtlSeconds, DEFAULT_CHALLENGE_TTL_SECONDS, name, 900);
    case "authorizationCodeTtlSeconds": return boundedPositive(runtime.config.authorizationCodeTtlSeconds, DEFAULT_AUTHORIZATION_CODE_TTL_SECONDS, name, 600);
    case "bearerTtlSeconds": return boundedPositive(runtime.config.bearerTtlSeconds, DEFAULT_BEARER_TTL_SECONDS, name, 86_400);
    case "maxAttempts": return boundedPositive(runtime.config.maxAttempts, DEFAULT_MAX_ATTEMPTS, name, 10);
    case "rateLimitWindowSeconds": return boundedPositive(runtime.config.rateLimitWindowSeconds, DEFAULT_RATE_LIMIT_WINDOW_SECONDS, name, 86_400);
    case "maxChallengesPerSubject": return boundedPositive(runtime.config.maxChallengesPerSubject, DEFAULT_MAX_CHALLENGES_PER_SUBJECT, name, 100);
    case "maxChallengesPerSource": return boundedPositive(runtime.config.maxChallengesPerSource, DEFAULT_MAX_CHALLENGES_PER_SOURCE, name, 1_000);
    default: throw new CloudDomainError("HUMAN_AUTH_CONFIGURATION_INVALID", `${String(name)} is not numeric configuration`, 500);
  }
}
function assertConfigured(runtime: NativeHumanAuthRuntime): void {
  let issuer: URL;
  try { issuer = new URL(runtime.config.issuer); } catch { throw new CloudDomainError("HUMAN_AUTH_CONFIGURATION_INVALID", "native issuer is invalid", 500); }
  if (issuer.protocol !== "https:" || issuer.username || issuer.password || issuer.search || issuer.hash || !runtime.config.organizationId.trim() || Buffer.byteLength(runtime.config.signingSecret, "utf8") < 32) {
    throw new CloudDomainError("HUMAN_AUTH_CONFIGURATION_INVALID", "native human auth custody is incomplete", 500);
  }
  if (
    !runtime.store
    || typeof runtime.store.createChallengeWithRateLimit !== "function"
    || typeof runtime.store.findChallengeByTransaction !== "function"
    || typeof runtime.store.consumeChallenge !== "function"
    || typeof runtime.store.authorizeWithPassword !== "function"
    || typeof runtime.store.consumeAuthorizationCode !== "function"
    || !runtime.identityStore
    || typeof runtime.identityStore.findNativePrincipalsByEmail !== "function"
    || typeof runtime.identityStore.findNativePrincipal !== "function"
  ) throw new CloudDomainError("HUMAN_AUTH_PERSISTENCE_UNAVAILABLE", "native human auth persistence/identity dependencies are unavailable", 503);
  configValue(runtime, "challengeTtlSeconds");
  configValue(runtime, "authorizationCodeTtlSeconds");
  configValue(runtime, "bearerTtlSeconds");
  configValue(runtime, "maxAttempts");
  configValue(runtime, "rateLimitWindowSeconds");
  configValue(runtime, "maxChallengesPerSubject");
  configValue(runtime, "maxChallengesPerSource");
  if (runtime.passwordAuth) {
    if (!runtime.passwordAuth.config.enabled || !runtime.passwordAuth.store || typeof runtime.passwordAuth.store.findByUserId !== "function" || typeof runtime.passwordAuth.store.recordFailure !== "function" || typeof runtime.passwordAuth.store.recordSuccessfulLogin !== "function") {
      throw new CloudDomainError("PASSWORD_AUTH_PERSISTENCE_UNAVAILABLE", "password authentication is not configured with a credential store", 503);
    }
    passwordAuthMaxAttempts(runtime.passwordAuth.config);
    passwordAuthLockSeconds(runtime.passwordAuth.config);
  }
}
function assertSafeText(value: unknown, label: string, maxBytes: number): string {
  if (typeof value !== "string" || value.length === 0 || Buffer.byteLength(value, "utf8") > maxBytes || /[\u0000-\u001f\u007f]/u.test(value)) throw new CloudDomainError("HUMAN_AUTH_REQUEST_INVALID", `${label} is invalid`, 400);
  return value;
}
function nativeWebRedirectUri(runtime: NativeHumanAuthRuntime): string {
  return new URL(PLANLOOP_NATIVE_HUMAN_AUTH_WEB_REDIRECT_PATH, new URL(runtime.config.issuer).origin).toString();
}
function isNativeClientRedirect(runtime: NativeHumanAuthRuntime, clientId: string, redirectUri: string): boolean {
  return (clientId === PLANLOOP_NATIVE_HUMAN_AUTH_CLIENT_ID && redirectUri === PLANLOOP_NATIVE_HUMAN_AUTH_REDIRECT_URI)
    || (clientId === PLANLOOP_NATIVE_HUMAN_AUTH_WEB_CLIENT_ID && redirectUri === nativeWebRedirectUri(runtime));
}
function scopeForMcpResource(runtime: NativeHumanAuthRuntime, resource: unknown): NativeMcpScope | undefined {
  if (typeof resource !== "string") return undefined;
  if (resource === runtime.config.pmOAuthResource) return NATIVE_PM_OAUTH_SCOPE;
  if (resource === runtime.config.workspaceMcpOAuthResource) return WORKSPACE_MCP_OAUTH_SCOPE;
  return undefined;
}

function isBoundPmClient(runtime: NativeHumanAuthRuntime, clientId: string, redirectUri: string, resource: unknown): boolean {
  return Boolean(runtime.passwordAuth && runtime.pmTokenRevocations
    && scopeForMcpResource(runtime, resource)
    && isNativePmClientRedirect(clientId, redirectUri));
}

function isBoundAuthorization(runtime: NativeHumanAuthRuntime, clientId: string, redirectUri: string, resource: unknown): boolean {
  return resource === undefined
    ? isNativeClientRedirect(runtime, clientId, redirectUri)
    : isBoundPmClient(runtime, clientId, redirectUri, resource);
}

function assertAuthorizationRequest(request: NativeHumanAuthorizationRequest, runtime: NativeHumanAuthRuntime): void {
  if (request.responseType !== "code" || !isBoundAuthorization(runtime, request.clientId, request.redirectUri, request.resource) || request.codeChallengeMethod !== "S256" || (request.audience !== undefined && request.audience !== runtime.config.audience)) {
    throw new CloudDomainError("HUMAN_AUTH_REQUEST_INVALID", "the native OAuth contract is invalid", 400);
  }
  assertSafeText(request.state, "state", STATE_MAX_BYTES);
  assertSafeText(request.codeChallenge, "code_challenge", 128);
  const requestedScopes = request.scope.split(/\s+/u).filter(Boolean);
  const scopeAccepted = request.resource === undefined
    ? requestedScopes.includes("openid")
      && new Set(requestedScopes).size === requestedScopes.length
      && requestedScopes.every(scope => scope === "openid"
        || (request.clientId === PLANLOOP_NATIVE_HUMAN_AUTH_CLIENT_ID && scope === "offline_access"))
      && (!requestedScopes.includes("offline_access") || Boolean(runtime.humanTokenRevocations))
    : isNativePmScope(request.scope, scopeForMcpResource(runtime, request.resource));
  if (!/^[A-Za-z0-9_-]{43,128}$/u.test(request.codeChallenge) || !scopeAccepted) throw new CloudDomainError("HUMAN_AUTH_REQUEST_INVALID", "the native OAuth contract is invalid", 400);
}
function assertTokenRequest(request: NativeHumanTokenRequest, runtime: NativeHumanAuthRuntime): void {
  if (request.grantType !== "authorization_code" || !isNativeClientRedirect(runtime, request.clientId, request.redirectUri)) throw new CloudDomainError("HUMAN_AUTH_TOKEN_REQUEST_INVALID", "the native token contract is invalid", 400);
  assertSafeText(request.code, "code", 4_096);
  assertSafeText(request.codeVerifier, "code_verifier", CODE_VERIFIER_MAX_BYTES);
  assertSafeText(request.state, "state", STATE_MAX_BYTES);
}

/** Canonical email policy: NFKC, trim, lowercase, no provider-specific rewriting. */
export function normalizeCanonicalHumanEmail(value: string): string {
  const normalized = typeof value === "string" ? value.normalize("NFKC").trim().toLowerCase() : "";
  if (Buffer.byteLength(normalized, "utf8") > EMAIL_MAX_BYTES || /[\u0000-\u001f\u007f\s]/u.test(normalized) || normalized.split("@").length !== 2) throw new CloudDomainError("HUMAN_AUTH_EMAIL_INVALID", "email address is invalid", 400);
  const [local, domain] = normalized.split("@");
  if (!local || Buffer.byteLength(local, "utf8") > 64 || !domain || Buffer.byteLength(domain, "utf8") > 255 || !domain.includes(".")) throw new CloudDomainError("HUMAN_AUTH_EMAIL_INVALID", "email address is invalid", 400);
  return normalized;
}
function timingSafeStringEqual(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, "utf8");
  const rightBytes = Buffer.from(right, "utf8");
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes);
}
function keyedHash(secret: string, domain: string, value: string): string {
  return createHmac("sha256", secret).update(`${domain}\u0000${value}`, "utf8").digest("base64url");
}
function stateHash(runtime: NativeHumanAuthRuntime, state: string): string {
  return keyedHash(runtime.config.signingSecret, "planloop-native-human-state-v2", state);
}
function transactionDigest(runtime: NativeHumanAuthRuntime, transactionId: string): string {
  return keyedHash(runtime.config.signingSecret, "planloop-native-human-transaction-v2", transactionId);
}
function sourceDigest(runtime: NativeHumanAuthRuntime, source: string): string {
  return keyedHash(runtime.config.signingSecret, "planloop-native-human-rate-source-v2", source);
}
function challengeHash(runtime: NativeHumanAuthRuntime, code: string): string {
  return keyedHash(runtime.config.signingSecret, "planloop-native-human-challenge-v2", code);
}
function authorizationCodeHash(runtime: NativeHumanAuthRuntime, code: string): string {
  return keyedHash(runtime.config.signingSecret, "planloop-native-human-code-v2", code);
}
function passwordPlaceholderHash(runtime: NativeHumanAuthRuntime, challengeId: string): string {
  return keyedHash(runtime.config.signingSecret, "planloop-native-human-password-placeholder-v2", challengeId);
}
function keyFor(runtime: NativeHumanAuthRuntime, purpose: string): Uint8Array {
  return createHash("sha256").update(`planloop-native-human-${purpose}-key-v2\u0000`, "utf8").update(runtime.config.signingSecret, "utf8").digest();
}
function verificationCode(runtime: NativeHumanAuthRuntime): string {
  const code = runtime.generateVerificationCode?.() ?? randomInt(0, 1_000_000).toString().padStart(6, "0");
  if (!/^\d{6}$/u.test(code)) throw new CloudDomainError("HUMAN_AUTH_CONFIGURATION_INVALID", "verification code generator returned an invalid code", 500);
  return code;
}
function verificationUrl(runtime: NativeHumanAuthRuntime, transactionId: string, state: string, pm: boolean): string {
  const url = new URL(pm ? NATIVE_PM_CONSENT_PATH : PLANLOOP_NATIVE_HUMAN_AUTH_VERIFICATION_PATH, runtime.config.issuer);
  url.searchParams.set("transaction_id", transactionId);
  url.searchParams.set("state", state);
  return url.toString();
}

async function createAuthorizationTransaction(runtime: NativeHumanAuthRuntime, request: NativeHumanAuthorizationRequest, now: number, expiresAt: number): Promise<string> {
  return new EncryptJWT({
    typ: NATIVE_AUTHORIZATION_TRANSACTION_KIND,
    pl_org: runtime.config.organizationId,
    state_hash: stateHash(runtime, request.state),
    client_id: request.clientId,
    redirect_uri: request.redirectUri,
    code_challenge: request.codeChallenge,
    ...(request.resource === undefined ? {} : { pm_resource: request.resource }),
    ...(request.resource !== undefined && requestsPmOfflineAccess(request.scope) ? { pm_offline_access: true } : {}),
    ...(request.resource === undefined && request.clientId === PLANLOOP_NATIVE_HUMAN_AUTH_CLIENT_ID
      && request.scope.split(/\s+/u).includes("offline_access") ? { human_offline_access: true } : {}),
  } satisfies NativeHumanAuthorizationTransactionClaims)
    .setProtectedHeader({ alg: "dir", enc: "A256GCM", typ: "JWT" })
    .setIssuer(runtime.config.issuer).setAudience(runtime.config.audience).setSubject(randomUUID()).setJti(randomUUID())
    .setIssuedAt(Math.floor(now / 1_000)).setExpirationTime(Math.floor(expiresAt / 1_000))
    .encrypt(keyFor(runtime, "transaction"));
}
async function decodeAuthorizationTransaction(runtime: NativeHumanAuthRuntime, transactionId: string): Promise<NativeHumanAuthorizationTransactionClaims> {
  try {
    const result = await jwtDecrypt(transactionId, keyFor(runtime, "transaction"), {
      keyManagementAlgorithms: ["dir"], contentEncryptionAlgorithms: ["A256GCM"],
      issuer: runtime.config.issuer, audience: runtime.config.audience, currentDate: new Date(nowMs(runtime)),
    });
    const payload = result.payload as Partial<NativeHumanAuthorizationTransactionClaims>;
    if (payload.typ !== NATIVE_AUTHORIZATION_TRANSACTION_KIND || payload.pl_org !== runtime.config.organizationId
        || typeof payload.state_hash !== "string" || typeof payload.client_id !== "string"
        || typeof payload.redirect_uri !== "string" || !isBoundAuthorization(runtime, payload.client_id, payload.redirect_uri, payload.pm_resource)
        || typeof payload.code_challenge !== "string"
        || (payload.human_offline_access !== undefined
          && (payload.human_offline_access !== true || payload.client_id !== PLANLOOP_NATIVE_HUMAN_AUTH_CLIENT_ID || payload.pm_resource !== undefined))) {
      throw new Error("invalid transaction");
    }
    return payload as NativeHumanAuthorizationTransactionClaims;
  } catch {
    throw new CloudDomainError("HUMAN_AUTH_TRANSACTION_INVALID", "human auth transaction is invalid or expired", 401);
  }
}
function assertTransactionState(runtime: NativeHumanAuthRuntime, transaction: NativeHumanAuthorizationTransactionClaims, state: string): void {
  if (!timingSafeStringEqual(transaction.state_hash, stateHash(runtime, state))) throw new CloudDomainError("HUMAN_AUTH_STATE_INVALID", "human auth state is invalid", 401);
}
function principalIsCanonical(principal: NativeHumanPrincipal, organizationId: string, email?: string): boolean {
  return isUuid(principal.userId) && isUuid(principal.membershipId) && principal.organizationId === organizationId && typeof principal.emailNormalized === "string" && (email === undefined || principal.emailNormalized === email);
}
async function resolveUniqueNativePrincipal(runtime: NativeHumanAuthRuntime, emailNormalized: string): Promise<NativeHumanPrincipal | null> {
  const principals = await runtime.identityStore.findNativePrincipalsByEmail({ organizationId: runtime.config.organizationId, emailNormalized });
  if (principals.length !== 1) return null;
  const principal = principals[0]!;
  return principalIsCanonical(principal, runtime.config.organizationId, emailNormalized) ? principal : null;
}

/** Read-only lookup used after a native auth boundary; never creates an identity or membership. */
export async function resolveNativeHumanPrincipalByEmail(runtime: NativeHumanAuthRuntime, email: string): Promise<NativeHumanPrincipal | null> {
  assertEnabled(runtime);
  assertConfigured(runtime);
  return resolveUniqueNativePrincipal(runtime, normalizeCanonicalHumanEmail(email));
}

export async function startNativeHumanAuthorization(runtime: NativeHumanAuthRuntime, request: NativeHumanAuthorizationRequest): Promise<NativeHumanAuthorizationResult> {
  assertEnabled(runtime);
  assertConfigured(runtime);
  assertAuthorizationRequest(request, runtime);
  if (request.resource !== undefined) await verifyNativePmClientMetadata(request.clientId, request.redirectUri, runtime.pmClientMetadataFetch);
  const now = nowMs(runtime);
  const expiresAt = now + configValue(runtime, "challengeTtlSeconds") * 1_000;
  const transactionId = await createAuthorizationTransaction(runtime, request, now, expiresAt);
  return { authorizationUrl: verificationUrl(runtime, transactionId, request.state, request.resource !== undefined), state: request.state, transactionId, expiresAt: new Date(expiresAt).toISOString() };
}

export async function assertNativePmConsentTransaction(runtime: NativeHumanAuthRuntime, transactionId: string, state: string): Promise<{
  clientId: NativePmClientId;
  redirectUri: string;
  offlineAccess: boolean;
  scope: NativeMcpScope;
}> {
  assertEnabled(runtime);
  assertConfigured(runtime);
  const transaction = await decodeAuthorizationTransaction(runtime, assertSafeText(transactionId, "transaction_id", TRANSACTION_MAX_BYTES));
  assertTransactionState(runtime, transaction, assertSafeText(state, "state", STATE_MAX_BYTES));
  const scope = scopeForMcpResource(runtime, transaction.pm_resource);
  if (!scope || !isNativePmClientId(transaction.client_id)) throw new CloudDomainError("HUMAN_AUTH_TRANSACTION_INVALID", "a PlanLoop MCP OAuth transaction is required", 401);
  return { clientId: transaction.client_id, redirectUri: transaction.redirect_uri, offlineAccess: transaction.pm_offline_access === true, scope };
}

export async function requestNativeHumanVerificationCode(runtime: NativeHumanAuthRuntime, request: NativeHumanVerificationRequest): Promise<NativeHumanVerificationResult> {
  assertEnabled(runtime);
  assertConfigured(runtime);
  if (!runtime.delivery) throw new CloudDomainError("HUMAN_AUTH_DELIVERY_UNAVAILABLE", "human verification delivery is not configured", 503);
  const transactionId = assertSafeText(request.transactionId, "transaction_id", TRANSACTION_MAX_BYTES);
  const state = assertSafeText(request.state, "state", STATE_MAX_BYTES);
  const email = normalizeCanonicalHumanEmail(request.email);
  const transaction = await decodeAuthorizationTransaction(runtime, transactionId);
  assertTransactionState(runtime, transaction, state);
  if (transaction.pm_resource !== undefined) throw new CloudDomainError("HUMAN_AUTH_REQUEST_INVALID", "PM consent uses the native password form", 400);
  const now = nowMs(runtime);
  const expiresAt = now + configValue(runtime, "challengeTtlSeconds") * 1_000;
  const principal = await resolveUniqueNativePrincipal(runtime, email);
  if (!principal) {
    // 0026 requires an exact native principal, so do not create a synthetic
    // challenge for an unknown account; retain request-time non-disclosure.
    return { transactionId, status: "CODE_SENT", expiresAt: new Date(expiresAt).toISOString() };
  }
  const source = request.sourceKey === undefined ? "unknown" : assertSafeText(request.sourceKey, "source", 256);
  const code = verificationCode(runtime);
  await runtime.store.createChallengeWithRateLimit({
    id: randomUUID(), organizationId: runtime.config.organizationId,
    transactionDigest: transactionDigest(runtime, transactionId), sourceDigest: sourceDigest(runtime, source),
    nativeUserId: principal.userId, nativeMembershipId: principal.membershipId, emailNormalized: email,
    purpose: request.purpose ?? "LOGIN", clientId: transaction.client_id, redirectUri: transaction.redirect_uri,
    otpHash: challengeHash(runtime, code), codeChallenge: transaction.code_challenge, stateHash: transaction.state_hash,
    expiresAt, maxAttempts: configValue(runtime, "maxAttempts"), createdAt: now, now,
    windowMs: configValue(runtime, "rateLimitWindowSeconds") * 1_000,
    subjectLimit: configValue(runtime, "maxChallengesPerSubject"),
    sourceLimit: configValue(runtime, "maxChallengesPerSource"),
  });
  try {
    await runtime.delivery.sendVerificationCode({ recipientEmail: email, code, expiresAt: new Date(expiresAt).toISOString() });
  } catch {
    throw new CloudDomainError("HUMAN_AUTH_DELIVERY_FAILED", "human verification delivery failed", 503);
  }
  return { transactionId, status: "CODE_SENT", expiresAt: new Date(expiresAt).toISOString() };
}

export interface NativeHumanPasswordRecoveryStartResult {
  transactionId: string;
  state: string;
  status: "CODE_SENT";
  expiresAt: string;
}

/** Starts the existing rate-limited native email challenge for set/reset. */
export async function startNativeHumanPasswordRecovery(
  runtime: NativeHumanAuthRuntime,
  input: { email: string; sourceKey?: string },
): Promise<NativeHumanPasswordRecoveryStartResult> {
  const state = randomBytes(32).toString("base64url");
  const codeChallenge = randomBytes(32).toString("base64url");
  const transaction = await startNativeHumanAuthorization(runtime, {
    responseType: "code",
    clientId: PLANLOOP_NATIVE_HUMAN_AUTH_WEB_CLIENT_ID,
    redirectUri: nativeWebRedirectUri(runtime),
    scope: "openid",
    state,
    codeChallenge,
    codeChallengeMethod: "S256",
  });
  const result = await requestNativeHumanVerificationCode(runtime, {
    transactionId: transaction.transactionId,
    state,
    email: input.email,
    sourceKey: input.sourceKey,
    purpose: "RECOVERY",
  });
  return { transactionId: transaction.transactionId, state, status: result.status, expiresAt: result.expiresAt };
}

async function createNativeAuthorizationCode(
  runtime: NativeHumanAuthRuntime,
  transaction: NativeHumanAuthorizationTransactionClaims,
  challengeId: string,
  principal: NativeHumanPrincipal,
  now: number,
  expiresAt: number,
  pmRenewal?: NativePmRenewalConsent,
  workspacePasswordChangedAt?: number | null,
): Promise<string> {
  return new EncryptJWT({
    typ: PLANLOOP_NATIVE_HUMAN_AUTH_TRANSACTION_KIND,
    challenge_id: challengeId, pl_org: runtime.config.organizationId,
    native_user_id: principal.userId, native_membership_id: principal.membershipId,
    state_hash: transaction.state_hash, client_id: transaction.client_id,
    redirect_uri: transaction.redirect_uri, code_challenge: transaction.code_challenge,
    ...(transaction.pm_resource === undefined ? {} : { pm_resource: transaction.pm_resource }),
    ...(pmRenewal ? { pm_password_changed_at: pmRenewal.passwordChangedAt, pm_renewal_scope: pmRenewal.scope } : {}),
    ...(workspacePasswordChangedAt === undefined ? {} : { workspace_password_changed_at: workspacePasswordChangedAt }),
    ...(transaction.human_offline_access === true ? { human_offline_access: true } : {}),
  } satisfies NativeHumanAuthorizationCodeClaims)
    .setProtectedHeader({ alg: "dir", enc: "A256GCM", typ: "JWT" })
    .setIssuer(runtime.config.issuer).setAudience(runtime.config.audience).setSubject(nativeSubject(principal.userId)).setJti(randomUUID())
    .setIssuedAt(Math.floor(now / 1_000)).setExpirationTime(Math.floor(expiresAt / 1_000))
    .encrypt(keyFor(runtime, "code"));
}

async function verifyNativeHumanChallengeForPurpose(
  runtime: NativeHumanAuthRuntime,
  request: NativeHumanChallengeVerificationRequest,
  purpose: "LOGIN" | "RECOVERY",
): Promise<NativeHumanChallengeVerificationResult> {
  assertEnabled(runtime);
  assertConfigured(runtime);
  const transactionId = assertSafeText(request.transactionId, "transaction_id", TRANSACTION_MAX_BYTES);
  const state = assertSafeText(request.state, "state", STATE_MAX_BYTES);
  assertSafeText(request.code, "code", CODE_MAX_BYTES);
  if (!/^\d{6}$/u.test(request.code)) throw new CloudDomainError("HUMAN_AUTH_CODE_INVALID", "verification code is invalid", 401);
  const email = normalizeCanonicalHumanEmail(request.email);
  const transaction = await decodeAuthorizationTransaction(runtime, transactionId);
  assertTransactionState(runtime, transaction, state);
  if (transaction.pm_resource !== undefined) throw new CloudDomainError("HUMAN_AUTH_REQUEST_INVALID", "PM consent uses the native password form", 400);
  const principal = await resolveUniqueNativePrincipal(runtime, email);
  if (!principal) throw new CloudDomainError("HUMAN_AUTH_VERIFICATION_INVALID", "human verification could not be completed", 401);
  const digest = transactionDigest(runtime, transactionId);
  const challenge = await runtime.store.findChallengeByTransaction({
    organizationId: runtime.config.organizationId, transactionDigest: digest,
    nativeUserId: principal.userId, nativeMembershipId: principal.membershipId, emailNormalized: email,
    purpose,
  });
  if (!challenge) throw new CloudDomainError("HUMAN_AUTH_VERIFICATION_INVALID", "human verification could not be completed", 401);
  const now = nowMs(runtime);
  const currentPrincipal = await runtime.identityStore.findNativePrincipal({
    organizationId: runtime.config.organizationId, userId: challenge.nativeUserId, membershipId: challenge.nativeMembershipId,
  });
  if (!currentPrincipal || !principalIsCanonical(currentPrincipal, runtime.config.organizationId, email)) {
    await runtime.store.consumeChallenge({ id: challenge.id, organizationId: runtime.config.organizationId, transactionDigest: digest, otpHash: challengeHash(runtime, request.code), purpose, now });
    throw new CloudDomainError("HUMAN_AUTH_VERIFICATION_INVALID", "human verification could not be completed", 401);
  }
  if (purpose === "RECOVERY") {
    await runtime.store.consumeChallenge({
      id: challenge.id,
      organizationId: runtime.config.organizationId,
      transactionDigest: digest,
      otpHash: challengeHash(runtime, request.code),
      purpose,
      now,
    });
    return { code: "", state, redirectUri: transaction.redirect_uri, expiresAt: new Date(Math.min(challenge.expiresAt, now + configValue(runtime, "authorizationCodeTtlSeconds") * 1_000)).toISOString() };
  }
  const authorizationCodeExpiresAt = Math.min(challenge.expiresAt, now + configValue(runtime, "authorizationCodeTtlSeconds") * 1_000);
  const code = await createNativeAuthorizationCode(runtime, transaction, challenge.id, currentPrincipal, now, authorizationCodeExpiresAt);
  await runtime.store.consumeChallenge({
    id: challenge.id, organizationId: runtime.config.organizationId, transactionDigest: digest, otpHash: challengeHash(runtime, request.code),
    purpose, authorizationCodeHash: authorizationCodeHash(runtime, code), authorizationCodeExpiresAt, now,
  });
  return { code, state, redirectUri: transaction.redirect_uri, expiresAt: new Date(authorizationCodeExpiresAt).toISOString() };
}

export async function verifyNativeHumanChallenge(runtime: NativeHumanAuthRuntime, request: NativeHumanChallengeVerificationRequest): Promise<NativeHumanChallengeVerificationResult> {
  return verifyNativeHumanChallengeForPurpose(runtime, request, "LOGIN");
}

export async function completeNativeHumanPasswordRecovery(
  runtime: NativeHumanAuthRuntime,
  input: NativeHumanChallengeVerificationRequest & { newPassword: string },
): Promise<{ status: "PASSWORD_READY" }> {
  assertEnabled(runtime);
  assertConfigured(runtime);
  if (!runtime.passwordCredentialLifecycle) throw new CloudDomainError("PASSWORD_AUTH_DISABLED", "password lifecycle is not configured", 404);
  await verifyNativeHumanChallengeForPurpose(runtime, input, "RECOVERY");
  const principal = await resolveUniqueNativePrincipal(runtime, normalizeCanonicalHumanEmail(input.email));
  if (!principal) throw new CloudDomainError("HUMAN_AUTH_VERIFICATION_INVALID", "human verification could not be completed", 401);
  await createOrReplacePlanLoopPasswordCredential(runtime.passwordCredentialLifecycle, {
    userId: principal.userId,
    password: input.newPassword,
  });
  return { status: "PASSWORD_READY" };
}

/** Password uses the same native durable challenge and PKCE code flow as OTP. */
export async function verifyNativeHumanPassword(runtime: NativeHumanAuthRuntime, request: NativeHumanPasswordVerificationRequest): Promise<NativeHumanChallengeVerificationResult> {
  assertEnabled(runtime);
  assertConfigured(runtime);
  if (!runtime.passwordAuth) throw new CloudDomainError("PASSWORD_AUTH_DISABLED", "password authentication is not configured", 404);
  const transactionId = assertSafeText(request.transactionId, "transaction_id", TRANSACTION_MAX_BYTES);
  const state = assertSafeText(request.state, "state", STATE_MAX_BYTES);
  const email = normalizeCanonicalHumanEmail(request.email);
  const password = validatePasswordInput(request.password);
  const transaction = await decodeAuthorizationTransaction(runtime, transactionId);
  assertTransactionState(runtime, transaction, state);
  if ((transaction.pm_resource !== undefined && request.pmConsent !== true)
      || (request.pmRenewal === true && transaction.pm_resource === undefined)) {
    throw new CloudDomainError("HUMAN_AUTH_REQUEST_INVALID", "explicit PM consent is required", 400);
  }
  const now = nowMs(runtime);
  const principal = await resolveUniqueNativePrincipal(runtime, email);
  const credential = principal ? await runtime.passwordAuth.store.findByUserId(principal.userId) : null;
  const locked = credential?.lockedUntil !== null && credential?.lockedUntil !== undefined && credential.lockedUntil > now;
  const valid = Boolean(credential?.active && !locked && await verifyPlanLoopPassword(password, credential.passwordHash));
  if (!principal || !credential || !valid) {
    let failureLocked = false;
    if (principal && credential && credential.active && !locked) {
      const failed = await runtime.passwordAuth.store.recordFailure({
        userId: principal.userId, now,
        maxAttempts: passwordAuthMaxAttempts(runtime.passwordAuth.config),
        lockSeconds: passwordAuthLockSeconds(runtime.passwordAuth.config),
      });
      failureLocked = failed.lockedUntil !== null && failed.lockedUntil !== undefined && failed.lockedUntil > now;
    }
    throw new CloudDomainError(locked || failureLocked ? "PASSWORD_AUTH_LOCKED" : "PASSWORD_AUTH_INVALID", "email or password was not accepted", 401);
  }
  await runtime.passwordAuth.store.recordSuccessfulLogin({ userId: principal.userId, now });
  const challengeId = randomUUID();
  const authorizationCodeExpiresAt = Math.min(
    now + configValue(runtime, "challengeTtlSeconds") * 1_000,
    now + configValue(runtime, "authorizationCodeTtlSeconds") * 1_000,
  );
  const mcpScope = scopeForMcpResource(runtime, transaction.pm_resource);
  const pmRenewal: NativePmRenewalConsent | undefined = mcpScope !== undefined
      && (transaction.pm_offline_access === true || request.pmRenewal === true) && !credential.mustChangePassword
    ? {
      passwordChangedAt: credential.passwordChangedAt,
      scope: transaction.pm_offline_access === true ? `${mcpScope} offline_access` : mcpScope,
    }
    : undefined;
  const code = await createNativeAuthorizationCode(
    runtime, transaction, challengeId, principal, now, authorizationCodeExpiresAt, pmRenewal,
    mcpScope === WORKSPACE_MCP_OAUTH_SCOPE ? credential.passwordChangedAt : undefined,
  );
  await runtime.store.authorizeWithPassword({
    id: challengeId, organizationId: runtime.config.organizationId,
    transactionDigest: transactionDigest(runtime, transactionId), sourceDigest: sourceDigest(runtime, `password:${principal.userId}`),
    nativeUserId: principal.userId, nativeMembershipId: principal.membershipId, emailNormalized: email,
    clientId: transaction.client_id, redirectUri: transaction.redirect_uri,
    otpHash: passwordPlaceholderHash(runtime, challengeId), codeChallenge: transaction.code_challenge, stateHash: transaction.state_hash,
    authorizationCodeHash: authorizationCodeHash(runtime, code), authorizationCodeExpiresAt, now,
  });
  return {
    code, state, redirectUri: transaction.redirect_uri, expiresAt: new Date(authorizationCodeExpiresAt).toISOString(),
    ...(transaction.pm_resource === undefined ? {} : { issuer: runtime.config.issuer }),
  };
}

export async function changeNativeHumanPassword(runtime: NativeHumanAuthRuntime, request: NativeHumanPasswordChangeRequest): Promise<{ status: "PASSWORD_CHANGED" }> {
  assertEnabled(runtime);
  assertConfigured(runtime);
  if (!runtime.passwordCredentialLifecycle) throw new CloudDomainError("PASSWORD_AUTH_DISABLED", "password lifecycle is not configured", 404);
  await changePlanLoopPassword(runtime.passwordCredentialLifecycle, request);
  return { status: "PASSWORD_CHANGED" };
}
/** Provisioning uses only the existing password lifecycle, not OAuth or email delivery. */
export interface NativeHumanPasswordProvisionRuntime {
  config: Pick<NativeHumanAuthConfig, "enabled">;
  passwordCredentialLifecycle?: PasswordCredentialLifecycleRuntime;
}

/** Bounded operator/admin wiring seam; caller must establish authority. Never a public signup API. */
export async function provisionNativeHumanPassword(runtime: NativeHumanPasswordProvisionRuntime, request: NativeHumanPasswordProvisionRequest): Promise<{ status: "PASSWORD_PROVISIONED" }> {
  assertEnabled(runtime);
  if (!runtime.passwordCredentialLifecycle) throw new CloudDomainError("PASSWORD_AUTH_DISABLED", "password lifecycle is not configured", 404);
  if (!runtime.passwordCredentialLifecycle.config.enabled || typeof runtime.passwordCredentialLifecycle.store?.createOrReplace !== "function") {
    throw new CloudDomainError("PASSWORD_AUTH_PERSISTENCE_UNAVAILABLE", "password lifecycle is not configured with a credential store", 503);
  }
  await createOrReplacePlanLoopPasswordCredential(runtime.passwordCredentialLifecycle, request);
  return { status: "PASSWORD_PROVISIONED" };
}
function assertPkce(codeVerifier: string, expectedChallenge: string): void {
  const actual = createHash("sha256").update(codeVerifier, "ascii").digest("base64url");
  if (!timingSafeStringEqual(actual, expectedChallenge)) throw new CloudDomainError("HUMAN_AUTH_PKCE_INVALID", "PKCE verifier does not match the authorization request", 401);
}
async function decodeNativeAuthorizationCode(runtime: NativeHumanAuthRuntime, code: string): Promise<NativeHumanAuthorizationCodeClaims> {
  try {
    const result = await jwtDecrypt(code, keyFor(runtime, "code"), {
      keyManagementAlgorithms: ["dir"], contentEncryptionAlgorithms: ["A256GCM"],
      issuer: runtime.config.issuer, audience: runtime.config.audience, currentDate: new Date(nowMs(runtime)),
    });
    const payload = result.payload as Partial<NativeHumanAuthorizationCodeClaims>;
    if (
      payload.typ !== PLANLOOP_NATIVE_HUMAN_AUTH_TRANSACTION_KIND || !isUuid(payload.challenge_id) || payload.pl_org !== runtime.config.organizationId
      || !isUuid(payload.native_user_id) || !isUuid(payload.native_membership_id) || typeof payload.state_hash !== "string"
      || typeof payload.client_id !== "string" || typeof payload.redirect_uri !== "string" || !isBoundAuthorization(runtime, payload.client_id, payload.redirect_uri, payload.pm_resource)
      || typeof payload.code_challenge !== "string" || payload.sub !== nativeSubject(payload.native_user_id)
      || (payload.human_offline_access !== undefined
        && (payload.human_offline_access !== true || payload.client_id !== PLANLOOP_NATIVE_HUMAN_AUTH_CLIENT_ID || payload.pm_resource !== undefined))
    ) throw new Error("invalid code");
    return payload as NativeHumanAuthorizationCodeClaims;
  } catch {
    throw new CloudDomainError("HUMAN_AUTH_CODE_INVALID", "authorization code is invalid or expired", 401);
  }
}
function assertChallengeMatchesCode(challenge: NativeHumanAuthTransactionRecord, claims: NativeHumanAuthorizationCodeClaims): void {
  if (
    challenge.authorityKind !== NATIVE_IDENTITY_AUTHORITY || challenge.identityBindingId !== null || challenge.purpose !== "LOGIN"
    || challenge.id !== claims.challenge_id || challenge.organizationId !== claims.pl_org || challenge.nativeUserId !== claims.native_user_id
    || challenge.nativeMembershipId !== claims.native_membership_id || !timingSafeStringEqual(challenge.stateHash, claims.state_hash)
    || challenge.clientId !== claims.client_id || challenge.redirectUri !== claims.redirect_uri || !timingSafeStringEqual(challenge.codeChallenge, claims.code_challenge)
  ) throw new CloudDomainError("HUMAN_AUTH_CODE_INVALID", "authorization code binding is invalid", 401);
}
export async function completeNativeHumanToken(runtime: NativeHumanAuthRuntime, request: NativeHumanTokenRequest): Promise<NativeHumanTokenResponse> {
  assertEnabled(runtime);
  assertConfigured(runtime);
  assertTokenRequest(request, runtime);
  return exchangeNativeAuthorizationCode(runtime, request);
}

type NativePmTokenRequest = Omit<NativeHumanTokenRequest, "state"> & { resource: string };

export async function completeNativePmToken(runtime: NativeHumanAuthRuntime, request: NativePmTokenRequest): Promise<NativeHumanTokenResponse> {
  assertEnabled(runtime);
  assertConfigured(runtime);
  if (request.grantType !== "authorization_code" || !isBoundPmClient(runtime, request.clientId, request.redirectUri, request.resource)) {
    throw new CloudDomainError("HUMAN_AUTH_TOKEN_REQUEST_INVALID", "the PM token contract is invalid", 400);
  }
  assertSafeText(request.code, "code", 4096);
  assertSafeText(request.codeVerifier, "code_verifier", CODE_VERIFIER_MAX_BYTES);
  return exchangeNativeAuthorizationCode(runtime, request);
}

async function exchangeNativeAuthorizationCode(
  runtime: NativeHumanAuthRuntime,
  request: Omit<NativeHumanTokenRequest, "state"> & { state?: string; resource?: string },
): Promise<NativeHumanTokenResponse> {
  const claims = await decodeNativeAuthorizationCode(runtime, request.code);
  if (claims.client_id !== request.clientId || claims.redirect_uri !== request.redirectUri || claims.pm_resource !== request.resource) {
    throw new CloudDomainError("HUMAN_AUTH_CODE_INVALID", "authorization code binding is invalid", 401);
  }
  if (request.state !== undefined && !timingSafeStringEqual(claims.state_hash, stateHash(runtime, request.state))) {
    throw new CloudDomainError("HUMAN_AUTH_STATE_INVALID", "human auth state is invalid", 401);
  }
  assertPkce(request.codeVerifier, claims.code_challenge);
  const now = nowMs(runtime);
  const challenge = await runtime.store.consumeAuthorizationCode({ authorizationCodeHash: authorizationCodeHash(runtime, request.code), now });
  assertChallengeMatchesCode(challenge, claims);
  const principal = await runtime.identityStore.findNativePrincipal({
    organizationId: runtime.config.organizationId, userId: claims.native_user_id, membershipId: claims.native_membership_id,
  });
  if (!principal || !principalIsCanonical(principal, runtime.config.organizationId) || principal.userId !== claims.native_user_id || principal.membershipId !== claims.native_membership_id) {
    throw new CloudDomainError("HUMAN_AUTH_CODE_INVALID", "authorization code identity is invalid", 401);
  }
  let renewal: NativePmRenewal | undefined;
  if (request.resource !== undefined && claims.pm_password_changed_at !== undefined) {
    await assertPmPasswordVersion(runtime, principal.userId, claims.pm_password_changed_at);
    renewal = {
      id: randomUUID(), expiresAt: Math.floor(now / 1_000) + NATIVE_PM_REFRESH_TTL_SECONDS,
      passwordChangedAt: claims.pm_password_changed_at,
      // Codes created before the consent option was added only supported the offline scope.
      scope: claims.pm_renewal_scope ?? NATIVE_PM_RENEWABLE_SCOPE,
    };
  }
  let humanRenewal: NativeHumanRenewal | undefined;
  if (claims.human_offline_access === true) {
    if (request.resource !== undefined || claims.client_id !== PLANLOOP_NATIVE_HUMAN_AUTH_CLIENT_ID
        || !runtime.humanTokenRevocations) {
      throw new CloudDomainError("HUMAN_AUTH_TOKEN_REQUEST_INVALID", "desktop refresh authorization is not configured", 503);
    }
    humanRenewal = {
      id: randomUUID(),
      expiresAt: Math.floor(now / 1_000) + NATIVE_HUMAN_REFRESH_TTL_SECONDS,
      passwordChangedAt: await readNativeHumanPasswordVersion(runtime, principal.userId),
    };
  }
  return issueNativeToken(runtime, principal, now, request.resource, renewal, claims.workspace_password_changed_at, claims.client_id, humanRenewal);
}

async function assertPmPasswordVersion(runtime: NativeHumanAuthRuntime, userId: string, changedAt: number | null): Promise<void> {
  const credential = await runtime.passwordAuth?.store.findByUserId(userId).catch(() => {
    throw new CloudDomainError("RUNTIME_NOT_READY", "PM credential status could not be read", 503);
  });
  if (!credential?.active || credential.mustChangePassword || credential.passwordChangedAt !== changedAt) {
    throw new CloudDomainError("ACCESS_TOKEN_NOT_AUTHORIZED", "PM password validity changed", 401);
  }
}

async function issueNativeToken(
  runtime: NativeHumanAuthRuntime,
  principal: NativeHumanPrincipal,
  now: number,
  resource?: string,
  renewal?: NativePmRenewal,
  workspacePasswordChangedAt?: number | null,
  clientId?: string,
  humanRenewal?: NativeHumanRenewal,
  humanRefreshTokenOverride?: string,
): Promise<NativeHumanTokenResponse> {
  const nowSeconds = Math.floor(now / 1_000);
  const bearerTtl = configValue(runtime, "bearerTtlSeconds");
  const expiresIn = resource === undefined ? bearerTtl : Math.min(bearerTtl, 3_600, (renewal?.expiresAt ?? Infinity) - nowSeconds);
  if (expiresIn <= 0) throw new CloudDomainError("ACCESS_TOKEN_NOT_AUTHORIZED", "PM consent has expired", 401);
  const pm = resource !== undefined;
  const scope = scopeForMcpResource(runtime, resource);
  const pmClientId: NativePmClientId | undefined = pm && isNativePmClientId(clientId) ? clientId : undefined;
  if (pm && (!scope || !isNativePmClientId(pmClientId) || (renewal && !isNativePmScope(renewal.scope, scope)))) {
    throw new CloudDomainError("ACCESS_TOKEN_NOT_AUTHORIZED", "MCP consent does not match the configured resource", 401);
  }
  if (scope === WORKSPACE_MCP_OAUTH_SCOPE) {
    const version = renewal ? renewal.passwordChangedAt : workspacePasswordChangedAt;
    if (version === undefined) throw new CloudDomainError("ACCESS_TOKEN_NOT_AUTHORIZED", "MCP consent lacks a current password version", 401);
    await assertPmPasswordVersion(runtime, principal.userId, version);
    workspacePasswordChangedAt = version;
  }
  const isRevocableDesktopCredential = resource === undefined
    && clientId === PLANLOOP_NATIVE_HUMAN_AUTH_CLIENT_ID
    && runtime.humanTokenRevocations !== undefined;
  const humanPasswordChangedAt = isRevocableDesktopCredential
    ? humanRenewal?.passwordChangedAt ?? await readNativeHumanPasswordVersion(runtime, principal.userId)
    : undefined;
  const subject = nativeSubject(principal.userId);
  const token = await new SignJWT({
    typ: pm ? NATIVE_PM_BEARER_KIND : PLANLOOP_NATIVE_HUMAN_AUTH_TOKEN_KIND, pl_org: runtime.config.organizationId,
    pl_provider: PLANLOOP_NATIVE_HUMAN_AUTH_PROVIDER_ID, pl_identity_authority: NATIVE_IDENTITY_AUTHORITY,
    pl_identity_iss: runtime.config.issuer, pl_identity_sub: subject, pl_user: principal.userId, pl_membership: principal.membershipId,
    ...(scope ? { scope } : {}),
    ...(pmClientId ? { pm_client_id: pmClientId } : {}),
    ...(renewal ? { pm_grant_id: renewal.id } : {}),
    ...(scope === WORKSPACE_MCP_OAUTH_SCOPE ? { workspace_password_changed_at: workspacePasswordChangedAt } : {}),
    ...(isRevocableDesktopCredential
      ? { human_client_id: PLANLOOP_NATIVE_HUMAN_AUTH_CLIENT_ID, human_password_changed_at: humanPasswordChangedAt ?? null }
      : {}),
    ...(humanRenewal ? {
      human_grant_id: humanRenewal.id,
    } : {}),
  } satisfies NativeHumanBearerClaims)
    .setProtectedHeader({ alg: "HS256", typ: "JWT" }).setIssuer(runtime.config.issuer).setAudience(resource ?? runtime.config.audience)
    .setSubject(subject).setJti(randomUUID()).setIssuedAt(nowSeconds).setExpirationTime(nowSeconds + expiresIn)
    .sign(keyFor(runtime, pm ? "pm-bearer" : "bearer"));
  const response: NativeHumanTokenResponse = {
    access_token: token, token_type: PLANLOOP_NATIVE_HUMAN_AUTH_TOKEN_TYPE, expires_in: expiresIn,
    ...(scope ? { scope } : {}),
  };
  if (humanRenewal) {
    if (resource !== undefined || clientId !== PLANLOOP_NATIVE_HUMAN_AUTH_CLIENT_ID || !runtime.humanTokenRevocations) {
      throw new CloudDomainError("HUMAN_AUTH_TOKEN_REQUEST_INVALID", "desktop refresh grant binding is invalid", 503);
    }
    return {
      ...response,
      refresh_token: humanRefreshTokenOverride ?? await issueNativeHumanRefreshToken(runtime, principal, humanRenewal, now),
    };
  }
  if (resource === undefined || !renewal) return response;

  const refreshToken = await new EncryptJWT({
    typ: NATIVE_PM_REFRESH_KIND, client_id: pmClientId!, pl_org: principal.organizationId,
    pl_user: principal.userId, pl_membership: principal.membershipId, scope: renewal.scope,
    grant_id: renewal.id, password_changed_at: renewal.passwordChangedAt,
  })
    .setProtectedHeader({ alg: "dir", enc: "A256GCM", typ: "JWT" })
    .setIssuer(runtime.config.issuer).setAudience(resource).setSubject(subject)
    .setJti(randomUUID()).setIssuedAt(nowSeconds).setExpirationTime(renewal.expiresAt)
    .encrypt(keyFor(runtime, "pm-refresh"));
  return { ...response, scope: renewal.scope, refresh_token: refreshToken };
}

async function readNativeHumanPasswordVersion(runtime: NativeHumanAuthRuntime, userId: string): Promise<number | null> {
  if (!runtime.passwordAuth) return null;
  const credential = await runtime.passwordAuth.store.findByUserId(userId).catch(() => {
    throw new CloudDomainError("RUNTIME_NOT_READY", "native human credential status could not be read", 503);
  });
  if (!credential) return null;
  if (!credential.active) {
    throw new CloudDomainError("ACCESS_TOKEN_NOT_AUTHORIZED", "native human password is not active", 401);
  }
  return credential.passwordChangedAt;
}

async function assertNativeHumanPasswordVersion(runtime: NativeHumanAuthRuntime, userId: string, changedAt: number | null): Promise<void> {
  if (!runtime.passwordAuth) {
    if (changedAt !== null) throw new CloudDomainError("ACCESS_TOKEN_NOT_AUTHORIZED", "native human password binding is unavailable", 401);
    return;
  }
  const current = await readNativeHumanPasswordVersion(runtime, userId);
  if (current !== changedAt) throw new CloudDomainError("ACCESS_TOKEN_NOT_AUTHORIZED", "native human credential predates the current password", 401);
}

async function assertNativeHumanRefreshPasswordVersion(runtime: NativeHumanAuthRuntime, userId: string, changedAt: number | null): Promise<void> {
  if (!runtime.passwordAuth) {
    if (changedAt !== null) throw new CloudDomainError("ACCESS_TOKEN_NOT_AUTHORIZED", "native human password binding is unavailable", 401);
    return;
  }
  const credential = await runtime.passwordAuth.store.findByUserId(userId).catch(() => {
    throw new CloudDomainError("RUNTIME_NOT_READY", "native human credential status could not be read", 503);
  });
  if (!credential?.active || credential.mustChangePassword || credential.passwordChangedAt !== changedAt) {
    throw new CloudDomainError("ACCESS_TOKEN_NOT_AUTHORIZED", "native human refresh grant no longer matches password state", 401);
  }
}

async function issueNativeHumanRefreshToken(
  runtime: NativeHumanAuthRuntime,
  principal: NativeHumanPrincipal,
  renewal: NativeHumanRenewal,
  now: number,
  tokenId = randomUUID(),
): Promise<string> {
  return new EncryptJWT({
    typ: NATIVE_HUMAN_REFRESH_KIND,
    client_id: PLANLOOP_NATIVE_HUMAN_AUTH_CLIENT_ID,
    pl_org: principal.organizationId,
    pl_user: principal.userId,
    pl_membership: principal.membershipId,
    grant_id: renewal.id,
    password_changed_at: renewal.passwordChangedAt,
  })
    .setProtectedHeader({ alg: "dir", enc: "A256GCM", typ: "JWT" })
    .setIssuer(runtime.config.issuer).setAudience(runtime.config.audience).setSubject(nativeSubject(principal.userId))
    .setJti(tokenId).setIssuedAt(Math.floor(now / 1_000)).setExpirationTime(renewal.expiresAt)
    .encrypt(keyFor(runtime, "human-refresh"));
}

async function encryptNativeHumanRefreshReceipt(
  runtime: NativeHumanAuthRuntime,
  claims: NativeHumanRefreshClaims,
  requestDigest: string,
  rotatedRefreshToken: string,
  now: number,
): Promise<string> {
  return new EncryptJWT({
    typ: NATIVE_HUMAN_REFRESH_RECEIPT_KIND,
    refresh_token_id: claims.jti,
    grant_id: claims.grant_id,
    client_id: claims.client_id,
    pl_org: claims.pl_org,
    pl_user: claims.pl_user,
    pl_membership: claims.pl_membership,
    request_digest: requestDigest,
    refresh_token: rotatedRefreshToken,
  })
    .setProtectedHeader({ alg: "dir", enc: "A256GCM", typ: "JWT" })
    .setIssuer(runtime.config.issuer).setAudience(runtime.config.audience).setSubject(nativeSubject(claims.pl_user))
    .setJti(claims.jti).setIssuedAt(Math.floor(now / 1_000)).setExpirationTime(claims.exp)
    .encrypt(keyFor(runtime, "human-refresh-receipt"));
}

async function readNativeHumanRefreshReceipt(
  runtime: NativeHumanAuthRuntime,
  ciphertext: string,
  claims: NativeHumanRefreshClaims,
  requestDigest: string,
): Promise<string> {
  const { payload } = await jwtDecrypt(ciphertext, keyFor(runtime, "human-refresh-receipt"), {
    keyManagementAlgorithms: ["dir"], contentEncryptionAlgorithms: ["A256GCM"],
    issuer: runtime.config.issuer, audience: runtime.config.audience, subject: nativeSubject(claims.pl_user),
    currentDate: new Date(nowMs(runtime)), requiredClaims: ["jti", "iat", "exp"],
  });
  if (payload.typ !== NATIVE_HUMAN_REFRESH_RECEIPT_KIND
      || payload.jti !== claims.jti || payload.refresh_token_id !== claims.jti
      || payload.grant_id !== claims.grant_id || payload.client_id !== claims.client_id
      || payload.pl_org !== claims.pl_org || payload.pl_user !== claims.pl_user
      || payload.pl_membership !== claims.pl_membership || payload.request_digest !== requestDigest
      || typeof payload.refresh_token !== "string" || payload.exp !== claims.exp) {
    throw new Error("invalid native human refresh receipt");
  }
  return payload.refresh_token;
}

async function readNativeHumanRefresh(runtime: NativeHumanAuthRuntime, token: string): Promise<NativeHumanRefreshClaims> {
  try {
    const { payload } = await jwtDecrypt(token, keyFor(runtime, "human-refresh"), {
      keyManagementAlgorithms: ["dir"], contentEncryptionAlgorithms: ["A256GCM"],
      issuer: runtime.config.issuer, audience: runtime.config.audience, currentDate: new Date(nowMs(runtime)),
      requiredClaims: ["jti", "iat", "exp"],
    });
    if (payload.typ !== NATIVE_HUMAN_REFRESH_KIND || payload.client_id !== PLANLOOP_NATIVE_HUMAN_AUTH_CLIENT_ID
        || payload.pl_org !== runtime.config.organizationId || !isUuid(payload.pl_user) || !isUuid(payload.pl_membership)
        || !isUuid(payload.grant_id) || !isUuid(payload.jti) || payload.sub !== nativeSubject(payload.pl_user)
        || typeof payload.exp !== "number"
        || !(payload.password_changed_at === null || (typeof payload.password_changed_at === "number" && Number.isSafeInteger(payload.password_changed_at)))) {
      throw new Error("invalid human refresh token");
    }
    return payload as NativeHumanRefreshClaims;
  } catch {
    throw new CloudDomainError("ACCESS_TOKEN_NOT_AUTHORIZED", "PlanLoop refresh credential was not accepted", 401);
  }
}

export async function refreshNativeHumanToken(runtime: NativeHumanAuthRuntime, request: {
  clientId: string;
  refreshToken: string;
  idempotencyKey?: string;
}): Promise<NativeHumanTokenResponse> {
  assertEnabled(runtime);
  assertConfigured(runtime);
  if (request.clientId !== PLANLOOP_NATIVE_HUMAN_AUTH_CLIENT_ID) {
    throw new CloudDomainError("HUMAN_AUTH_TOKEN_REQUEST_INVALID", "the native refresh client is invalid", 400);
  }
  if (request.idempotencyKey !== undefined && !isUuid(request.idempotencyKey)) {
    throw new CloudDomainError("HUMAN_AUTH_TOKEN_REQUEST_INVALID", "the native refresh idempotency key is invalid", 400);
  }
  const revocations = runtime.humanTokenRevocations;
  if (!revocations) throw new CloudDomainError("HUMAN_AUTH_PERSISTENCE_UNAVAILABLE", "native refresh persistence is not configured", 503);
  const claims = await readNativeHumanRefresh(runtime, request.refreshToken);
  if (claims.client_id !== request.clientId) throw new CloudDomainError("ACCESS_TOKEN_NOT_AUTHORIZED", "refresh credential client binding is invalid", 401);
  const principal = await runtime.identityStore.findNativePrincipal({
    organizationId: claims.pl_org, userId: claims.pl_user, membershipId: claims.pl_membership,
  });
  if (!principal || !principalIsCanonical(principal, claims.pl_org)
      || principal.userId !== claims.pl_user || principal.membershipId !== claims.pl_membership) {
    throw new CloudDomainError("ACCESS_TOKEN_NOT_AUTHORIZED", "refresh credential membership is no longer active", 401);
  }
  await assertNativeHumanRefreshPasswordVersion(runtime, principal.userId, claims.password_changed_at);
  const grantRevoked = await revocations.isRevoked(claims.grant_id).catch(() => {
    throw new CloudDomainError("RUNTIME_NOT_READY", "native refresh status could not be read", 503);
  });
  if (grantRevoked) throw new CloudDomainError("ACCESS_TOKEN_NOT_AUTHORIZED", "refresh credential was revoked", 401);

  const now = nowMs(runtime);
  const renewal = {
    id: claims.grant_id,
    expiresAt: claims.exp,
    passwordChangedAt: claims.password_changed_at,
  };
  const rotated = await issueNativeToken(runtime, principal, now, undefined, undefined, undefined, request.clientId, {
    ...renewal,
  });
  const requestDigest = request.idempotencyKey
    ? keyedHash(runtime.config.signingSecret, "planloop-native-human-refresh-idempotency-v1", request.idempotencyKey)
    : null;
  const receiptCiphertext = requestDigest && rotated.refresh_token
    ? await encryptNativeHumanRefreshReceipt(runtime, claims, requestDigest, rotated.refresh_token, now)
    : null;
  const receipt = { tokenId: claims.jti, grantId: claims.grant_id, organizationId: claims.pl_org, userId: claims.pl_user };
  let consumed: NativeHumanRefreshConsumptionReadback;
  try {
    consumed = await revocations.consumeRefreshWithReceipt({
      ...receipt,
      requestDigest,
      receiptCiphertext,
    });
  } catch (error) {
    if (error instanceof CloudDomainError) throw error;
    throw new CloudDomainError("RUNTIME_NOT_READY", "native refresh rotation could not be persisted", 503);
  }

  if (consumed.created) return rotated;
  const storedMetadata = consumed.receipt?.metadata && typeof consumed.receipt.metadata === "object" && !Array.isArray(consumed.receipt.metadata)
    ? consumed.receipt.metadata as Record<string, unknown>
    : {};
  const matchesOriginalReceipt = Boolean(
    requestDigest
      && consumed.receipt?.action === "NATIVE_HUMAN_OAUTH_REFRESH_CONSUMED"
      && consumed.receipt.organizationId === claims.pl_org
      && consumed.receipt.actorUserId === claims.pl_user
      && consumed.receipt.resourceType === "OAUTH_REFRESH_GRANT"
      && consumed.receipt.resourceId === claims.grant_id
      && storedMetadata.schemaVersion === 1
      && storedMetadata.requestDigest === requestDigest
      && typeof storedMetadata.receiptCiphertext === "string"
      && storedMetadata.receiptCiphertext.length <= 16_384,
  );
  if (matchesOriginalReceipt) {
    try {
      const cachedRefreshToken = await readNativeHumanRefreshReceipt(
        runtime,
        storedMetadata.receiptCiphertext as string,
        claims,
        requestDigest!,
      );
      const cachedClaims = await readNativeHumanRefresh(runtime, cachedRefreshToken);
      if (cachedClaims.grant_id !== claims.grant_id
          || cachedClaims.pl_org !== claims.pl_org
          || cachedClaims.pl_user !== claims.pl_user
          || cachedClaims.pl_membership !== claims.pl_membership
          || cachedClaims.password_changed_at !== claims.password_changed_at) {
        throw new Error("refresh receipt identity mismatch");
      }
      const cachedChildRevoked = await revocations.isRevoked(cachedClaims.jti).catch(() => {
        throw new CloudDomainError("RUNTIME_NOT_READY", "native refresh receipt status could not be read", 503);
      });
      if (cachedChildRevoked) {
        throw new CloudDomainError("NATIVE_REFRESH_RECEIPT_STALE", "the refresh retry is no longer current", 401);
      }
      // Access credentials are short-lived and can safely be reissued for a
      // retry. Reuse only the exact encrypted refresh child recorded by the
      // first consume, so the same pending request never creates a second grant.
      return await issueNativeToken(runtime, principal, now, undefined, undefined, undefined, request.clientId, renewal, cachedRefreshToken);
    } catch (error) {
      if (error instanceof CloudDomainError && (error.code === "NATIVE_REFRESH_RECEIPT_STALE" || error.httpStatus >= 500)) throw error;
      await revocations.revoke({ tokenId: claims.grant_id, organizationId: claims.pl_org, userId: claims.pl_user, kind: "grant" }).catch(() => {
        throw new CloudDomainError("RUNTIME_NOT_READY", "native refresh replay revocation could not be persisted", 503);
      });
      throw new CloudDomainError("ACCESS_TOKEN_NOT_AUTHORIZED", "native refresh receipt could not be recovered", 401);
    }
  }
  await revocations.revoke({ tokenId: claims.grant_id, organizationId: claims.pl_org, userId: claims.pl_user, kind: "grant" }).catch(() => {
    throw new CloudDomainError("RUNTIME_NOT_READY", "native refresh replay revocation could not be persisted", 503);
  });
  throw new CloudDomainError("ACCESS_TOKEN_NOT_AUTHORIZED", "refresh credential replay was rejected", 401);

}

export async function revokeNativeHumanToken(runtime: NativeHumanAuthRuntime, request: {
  clientId: string;
  token: string;
}): Promise<void> {
  if (request.clientId !== PLANLOOP_NATIVE_HUMAN_AUTH_CLIENT_ID) return;
  const revocations = runtime.humanTokenRevocations;
  if (!revocations) throw new CloudDomainError("HUMAN_AUTH_PERSISTENCE_UNAVAILABLE", "native token revocation is not configured", 503);
  let receipt: NativePmTokenReceipt & { kind?: "grant" };
  try {
    if (request.token.split(".").length === 5) {
      const claims = await readNativeHumanRefresh(runtime, request.token);
      if (claims.client_id !== request.clientId) return;
      receipt = { tokenId: claims.grant_id, organizationId: claims.pl_org, userId: claims.pl_user, kind: "grant" };
    } else {
      const identity = await readNativeHumanBearer(request.token, runtime);
      const claims = identity.claims as NativeHumanBearerClaims;
      if (claims.human_client_id !== request.clientId) return;
      const grantId = claims.human_grant_id;
      receipt = {
        tokenId: isUuid(grantId) ? grantId : claims.jti as string,
        organizationId: identity.organizationId,
        userId: claims.pl_user as string,
        ...(isUuid(grantId) ? { kind: "grant" as const } : {}),
      };
    }
  } catch (error) {
    if (error instanceof CloudDomainError && error.httpStatus < 500) return;
    throw error;
  }
  await revocations.revoke(receipt).catch(() => {
    throw new CloudDomainError("RUNTIME_NOT_READY", "native token revocation could not be persisted", 503);
  });
}

async function readNativePmRefresh(runtime: NativeHumanAuthRuntime, token: string, resources: string[]): Promise<NativePmRefreshClaims> {
  try {
    const { payload } = await jwtDecrypt(token, keyFor(runtime, "pm-refresh"), {
      keyManagementAlgorithms: ["dir"], contentEncryptionAlgorithms: ["A256GCM"],
      issuer: runtime.config.issuer, audience: resources, currentDate: new Date(nowMs(runtime)),
      requiredClaims: ["jti", "iat", "exp"],
    });
    const scope = scopeForMcpResource(runtime, payload.aud);
    if (payload.typ !== NATIVE_PM_REFRESH_KIND || !isNativePmClientId(payload.client_id)
        || payload.pl_org !== runtime.config.organizationId || !scope || typeof payload.aud !== "string" || !resources.includes(payload.aud)
        || (payload.scope !== scope && payload.scope !== `${scope} offline_access`)
        || !isUuid(payload.jti) || !isUuid(payload.grant_id)
        || !isUuid(payload.pl_user) || !isUuid(payload.pl_membership)
        || payload.sub !== nativeSubject(payload.pl_user) || typeof payload.exp !== "number"
        || !(payload.password_changed_at === null || Number.isSafeInteger(payload.password_changed_at))) {
      throw new Error("invalid PM refresh token");
    }
    return payload as NativePmRefreshClaims;
  } catch {
    throw new CloudDomainError("ACCESS_TOKEN_NOT_AUTHORIZED", "PM refresh credential was not accepted", 401);
  }
}

export async function refreshNativePmToken(
  runtime: NativeHumanAuthRuntime,
  request: { clientId: string; resource?: string; refreshToken: string; scope?: string },
): Promise<NativeHumanTokenResponse> {
  assertEnabled(runtime);
  assertConfigured(runtime);
  const { resources, revocations } = requirePmBearerConfiguration(runtime);
  if (!isNativePmClientId(request.clientId) || (request.resource !== undefined && !resources.includes(request.resource))) {
    throw new CloudDomainError("HUMAN_AUTH_TOKEN_REQUEST_INVALID", "the PM refresh request is invalid", 400);
  }
  const claims = await readNativePmRefresh(runtime, request.refreshToken, request.resource ? [request.resource] : resources);
  if (claims.client_id !== request.clientId) {
    throw new CloudDomainError("ACCESS_TOKEN_NOT_AUTHORIZED", "PM refresh credential was not issued to this client", 401);
  }
  if (request.scope !== undefined && (!isNativePmScope(request.scope, scopeForMcpResource(runtime, claims.aud))
      || (requestsPmOfflineAccess(request.scope) && !requestsPmOfflineAccess(claims.scope)))) {
    throw new CloudDomainError("HUMAN_AUTH_TOKEN_REQUEST_INVALID", "the requested scope was not granted", 400);
  }
  const principal = await runtime.identityStore.findNativePrincipal({
    organizationId: claims.pl_org, userId: claims.pl_user, membershipId: claims.pl_membership,
  });
  if (!principal || !principalIsCanonical(principal, claims.pl_org)
      || principal.userId !== claims.pl_user || principal.membershipId !== claims.pl_membership) {
    throw new CloudDomainError("ACCESS_TOKEN_NOT_AUTHORIZED", "PM consent no longer has an active membership", 401);
  }
  await assertPmPasswordVersion(runtime, claims.pl_user, claims.password_changed_at);
  const receipt = { tokenId: claims.jti, grantId: claims.grant_id, organizationId: claims.pl_org, userId: claims.pl_user };
  try {
    if (!(await revocations.isRevoked(claims.grant_id))) {
      if (await revocations.consumeRefresh(receipt)) {
        return await issueNativeToken(runtime, principal, nowMs(runtime), claims.aud, {
          id: claims.grant_id, expiresAt: claims.exp, passwordChangedAt: claims.password_changed_at,
          scope: claims.scope,
        }, undefined, claims.client_id);
      }
      // All descendants share the grant ID, so replay also invalidates the current credential.
      await revocations.revoke({ ...receipt, tokenId: claims.grant_id, kind: "grant" });
    }
  } catch (error) {
    if (error instanceof CloudDomainError) throw error;
    throw new CloudDomainError("RUNTIME_NOT_READY", "PM credential status could not be persisted", 503);
  }
  throw new CloudDomainError("ACCESS_TOKEN_NOT_AUTHORIZED", "PM refresh credential was not accepted", 401);
}

/** Validates only PlanLoop-issued native bearer claims; upstream credentials never pass here. */
export async function validateNativePlanLoopHumanBearer(token: string, runtime: NativeHumanAuthRuntime): Promise<ValidatedCloudIdentity> {
  const identity = await readNativeHumanBearer(token, runtime);
  const claims = identity.claims as NativeHumanBearerClaims;
  if (claims.human_client_id !== undefined) {
    await resolveNativeHumanPrincipalFromValidatedBearer(runtime, identity);
    await assertNativeHumanPasswordVersion(runtime, claims.pl_user as string, claims.human_password_changed_at ?? null);
    const revocations = runtime.humanTokenRevocations;
    if (!revocations) throw new CloudDomainError("RUNTIME_NOT_READY", "native token revocation status is not configured", 503);
    let revoked: boolean[];
    try {
      revoked = await Promise.all([
        revocations.isRevoked(claims.jti as string),
        ...(claims.human_grant_id ? [revocations.isRevoked(claims.human_grant_id)] : []),
      ]);
    } catch {
      throw new CloudDomainError("RUNTIME_NOT_READY", "native token revocation status could not be read", 503);
    }
    if (revoked.some(Boolean)) throw new CloudDomainError("ACCESS_TOKEN_NOT_AUTHORIZED", "PlanLoop native human credential was revoked", 401);
  }
  return identity;
}

async function readNativeHumanBearer(token: string, runtime: NativeHumanAuthRuntime, pmResources?: string[]): Promise<ValidatedCloudIdentity> {
  assertEnabled(runtime);
  assertConfigured(runtime);
  const pm = pmResources !== undefined;
  try {
    const result = await jwtVerify(token, keyFor(runtime, pm ? "pm-bearer" : "bearer"), {
      algorithms: ["HS256"], issuer: runtime.config.issuer, audience: pmResources ?? runtime.config.audience,
      currentDate: new Date(nowMs(runtime)),
      ...(pm ? { requiredClaims: ["jti", "iat", "exp"] } : {}),
    });
    const payload = result.payload as Partial<NativeHumanBearerClaims>;
    const userId = payload.pl_user;
    const membershipId = payload.pl_membership;
    const subject = typeof payload.pl_identity_sub === "string" ? payload.pl_identity_sub : "";
    if (
      payload.typ !== (pm ? NATIVE_PM_BEARER_KIND : PLANLOOP_NATIVE_HUMAN_AUTH_TOKEN_KIND) || payload.pl_org !== runtime.config.organizationId
      || payload.pl_provider !== PLANLOOP_NATIVE_HUMAN_AUTH_PROVIDER_ID || payload.pl_identity_authority !== NATIVE_IDENTITY_AUTHORITY
      || payload.pl_identity_iss !== runtime.config.issuer || !isUuid(userId) || !isUuid(membershipId)
      || subject !== nativeSubject(userId) || payload.sub !== subject
      || (pm && (typeof payload.aud !== "string" || !pmResources.includes(payload.aud) || !payload.scope
        || payload.scope !== scopeForMcpResource(runtime, payload.aud) || !isUuid(payload.jti)))
      || (payload.pm_client_id !== undefined && (!pm || !isNativePmClientId(payload.pm_client_id)))
      || (payload.pm_grant_id !== undefined && (!pm || !isUuid(payload.pm_grant_id)))
      || (payload.human_client_id !== undefined && (pm || payload.human_client_id !== PLANLOOP_NATIVE_HUMAN_AUTH_CLIENT_ID || !isUuid(payload.jti)))
      || (payload.human_grant_id !== undefined && (pm || payload.human_client_id !== PLANLOOP_NATIVE_HUMAN_AUTH_CLIENT_ID || !isUuid(payload.human_grant_id) || !isUuid(payload.jti)))
      || (payload.human_password_changed_at !== undefined
        && (pm || payload.human_client_id !== PLANLOOP_NATIVE_HUMAN_AUTH_CLIENT_ID
          || !(payload.human_password_changed_at === null || (typeof payload.human_password_changed_at === "number" && Number.isSafeInteger(payload.human_password_changed_at)))))
    ) throw new Error("invalid bearer");
    return {
      subject, normalizedIssuer: runtime.config.issuer, organizationId: runtime.config.organizationId,
      providerBindingId: PLANLOOP_NATIVE_HUMAN_AUTH_PROVIDER_ID, tenantClaimValue: null,
      subjectHashIssuer: runtime.config.issuer, subjectHashSubject: subject, claims: result.payload,
    };
  } catch {
    throw new CloudDomainError("ACCESS_TOKEN_NOT_AUTHORIZED", "PlanLoop native human credential was not accepted", 401);
  }
}

function requirePmBearerConfiguration(runtime: NativeHumanAuthRuntime, scope?: NativeMcpScope): { resources: string[]; revocations: NativePmTokenRevocations } {
  const resources = [runtime.config.pmOAuthResource, runtime.config.workspaceMcpOAuthResource]
    .filter((resource): resource is string => Boolean(resource) && (scope === undefined || scopeForMcpResource(runtime, resource) === scope));
  const revocations = runtime.pmTokenRevocations;
  if (!resources.length || !revocations || !runtime.passwordAuth) throw new CloudDomainError("PM_OAUTH_NOT_CONFIGURED", "PlanLoop MCP OAuth is not configured", 404);
  return { resources, revocations };
}

export async function validateNativePmBearer(token: string, runtime: NativeHumanAuthRuntime, scope?: NativeMcpScope): Promise<ValidatedCloudIdentity> {
  const { resources, revocations } = requirePmBearerConfiguration(runtime, scope);
  const identity = await readNativeHumanBearer(token, runtime, resources);
  const grantId = identity.claims.pm_grant_id;
  const checks = [revocations.isRevoked(identity.claims.jti as string)];
  if (isUuid(grantId)) checks.push(revocations.isRevoked(grantId));
  const revoked = await Promise.all(checks).catch(() => {
    throw new CloudDomainError("RUNTIME_NOT_READY", "PM credential status could not be read", 503);
  });
  if (revoked.some(Boolean)) {
    throw new CloudDomainError("ACCESS_TOKEN_NOT_AUTHORIZED", "the PM credential was revoked", 401);
  }
  await resolveNativeHumanPrincipalFromValidatedBearer(runtime, identity);
  if (identity.claims.scope === WORKSPACE_MCP_OAUTH_SCOPE) {
    const version = identity.claims.workspace_password_changed_at;
    if (version !== null && (typeof version !== "number" || !Number.isSafeInteger(version))) {
      throw new CloudDomainError("ACCESS_TOKEN_NOT_AUTHORIZED", "MCP consent lacks a current password version", 401);
    }
    await assertPmPasswordVersion(runtime, identity.claims.pl_user as string, version);
  }
  return identity;
}

export function isNativePmIdentity(identity: ValidatedCloudIdentity): boolean {
  return identity.claims.typ === NATIVE_PM_BEARER_KIND;
}

export async function revokeNativePmBearer(runtime: NativeHumanAuthRuntime, clientId: string, token: string): Promise<void> {
  if (!isNativePmClientId(clientId)) return;
  const { resources, revocations } = requirePmBearerConfiguration(runtime);
  let receipt: NativePmTokenReceipt & { kind?: "grant" };
  try {
    if (token.split(".").length === 5) {
      const refresh = await readNativePmRefresh(runtime, token, resources);
      if (refresh.client_id !== clientId) return;
      receipt = { tokenId: refresh.grant_id, organizationId: refresh.pl_org, userId: refresh.pl_user, kind: "grant" };
    } else {
      const identity = await readNativeHumanBearer(token, runtime, resources);
      const tokenClientId = identity.claims.pm_client_id;
      if (tokenClientId !== clientId && !(tokenClientId === undefined && clientId === CHATGPT_PM_CLIENT_ID)) return;
      const grantId = identity.claims.pm_grant_id;
      receipt = {
        tokenId: isUuid(grantId) ? grantId : identity.claims.jti as string,
        organizationId: identity.organizationId, userId: identity.claims.pl_user as string,
        ...(isUuid(grantId) ? { kind: "grant" } : {}),
      };
    }
  } catch (error) {
    if (error instanceof CloudDomainError && error.code === "ACCESS_TOKEN_NOT_AUTHORIZED") return;
    throw error;
  }
  await revocations.revoke(receipt);
}
function nativePrincipalIdsFromValidatedIdentity(identity: ValidatedCloudIdentity): { userId: string; membershipId: string } | null {
  const userId = identity.claims.pl_user;
  const membershipId = identity.claims.pl_membership;
  if (
    identity.providerBindingId !== PLANLOOP_NATIVE_HUMAN_AUTH_PROVIDER_ID || identity.claims.pl_identity_authority !== NATIVE_IDENTITY_AUTHORITY
    || identity.claims.pl_org !== identity.organizationId || !isUuid(userId) || !isUuid(membershipId) || identity.subject !== nativeSubject(userId)
  ) return null;
  return { userId, membershipId };
}
/** Rechecks a bearer against current existing User/Membership rows. */
export async function resolveNativeHumanPrincipalFromValidatedBearer(runtime: NativeHumanAuthRuntime, identity: ValidatedCloudIdentity): Promise<NativeHumanPrincipal> {
  assertEnabled(runtime);
  assertConfigured(runtime);
  const ids = nativePrincipalIdsFromValidatedIdentity(identity);
  if (!ids || identity.organizationId !== runtime.config.organizationId) throw new CloudDomainError("ACCESS_TOKEN_NOT_AUTHORIZED", "PlanLoop native human credential was not accepted", 401);
  const principal = await runtime.identityStore.findNativePrincipal({ organizationId: runtime.config.organizationId, userId: ids.userId, membershipId: ids.membershipId });
  if (!principal || !principalIsCanonical(principal, runtime.config.organizationId) || principal.userId !== ids.userId || principal.membershipId !== ids.membershipId) {
    throw new CloudDomainError("ACCESS_TOKEN_NOT_AUTHORIZED", "PlanLoop native human credential was not accepted", 401);
  }
  return principal;
}
export async function resolveNativeHumanOperatorPrincipal(input: {
  token: string;
  runtime: NativeHumanAuthRuntime;
  workspaceId: string;
  resolveMembership: NativeHumanAuthMembershipResolver["resolveMembership"];
}): Promise<AuthenticatedOperatorPrincipal> {
  const workspaceId = assertSafeText(input.workspaceId, "workspace_id", 256);
  const identity = await validateNativePlanLoopHumanBearer(input.token, input.runtime);
  const membership = await input.resolveMembership(identity, workspaceId);
  const roles: readonly OperatorRole[] = ["platform_operator", "workspace_owner", "workspace_admin"];
  if (!membership.membershipActive || typeof membership.userId !== "string" || !membership.userId.trim() || !roles.includes(membership.role as OperatorRole)) {
    throw new CloudDomainError("AUTHENTICATED_CLOUD_OPERATOR_CHANNEL_MISSING", "an active PlanLoop operator membership is required", 403);
  }
  return { authenticated: true, source: "VALIDATED_HUMAN_BEARER", subject: identity.subject, organizationId: identity.organizationId, userId: membership.userId, role: membership.role as OperatorRole };
}

function cloneRecord(record: NativeHumanAuthTransactionRecord): NativeHumanAuthTransactionRecord {
  return { ...record };
}
function compoundTransactionHash(source: string, transaction: string): string {
  return `${source}.${transaction}`;
}
function transactionMatches(record: NativeHumanAuthTransactionRecord, transaction: string): boolean {
  return record.transactionHash.endsWith(`.${transaction}`);
}
export interface InMemoryNativeHumanAuthStoreState {
  records: Map<string, NativeHumanAuthTransactionRecord>;
  mutationTail: Promise<void>;
}
/** Deterministic mirror of the live HumanAuthChallenge aggregate for local contract tests. */
export class InMemoryNativeHumanAuthStore implements NativeHumanAuthStore {
  private readonly state: InMemoryNativeHumanAuthStoreState;
  constructor(state: InMemoryNativeHumanAuthStoreState = { records: new Map(), mutationTail: Promise.resolve() }) {
    this.state = state;
  }
  private async mutate<T>(operation: () => Promise<T> | T): Promise<T> {
    const previous = this.state.mutationTail;
    let release!: () => void;
    this.state.mutationTail = new Promise<void>(resolve => { release = resolve; });
    await previous;
    try { return await operation(); } finally { release(); }
  }
  async createChallengeWithRateLimit(input: Parameters<NativeHumanAuthStore["createChallengeWithRateLimit"]>[0]): Promise<NativeHumanAuthTransactionRecord> {
    return this.mutate(() => {
      if ([...this.state.records.values()].some(record => transactionMatches(record, input.transactionDigest))) throw new CloudDomainError("HUMAN_AUTH_CHALLENGE_REPLAY", "human auth challenge is already pending delivery", 409);
      const recent = [...this.state.records.values()].filter(record => record.organizationId === input.organizationId && record.createdAt >= input.now - input.windowMs && record.createdAt <= input.now);
      const subjectCount = recent.filter(record => record.emailNormalized === input.emailNormalized).length;
      const sourceCount = recent.filter(record => record.transactionHash.startsWith(`${input.sourceDigest}.`)).length;
      if (subjectCount >= input.subjectLimit || sourceCount >= input.sourceLimit) throw new CloudDomainError("HUMAN_AUTH_RATE_LIMITED", "human verification rate limit exceeded", 429);
  const record: NativeHumanAuthTransactionRecord = {
        id: input.id, organizationId: input.organizationId, authorityKind: NATIVE_IDENTITY_AUTHORITY, purpose: input.purpose ?? "LOGIN", identityBindingId: null,
        nativeUserId: input.nativeUserId, nativeMembershipId: input.nativeMembershipId, emailNormalized: input.emailNormalized,
        transactionHash: compoundTransactionHash(input.sourceDigest, input.transactionDigest), otpHash: input.otpHash,
        codeChallenge: input.codeChallenge, redirectUri: input.redirectUri ?? PLANLOOP_NATIVE_HUMAN_AUTH_REDIRECT_URI, clientId: input.clientId ?? PLANLOOP_NATIVE_HUMAN_AUTH_CLIENT_ID,
        stateHash: input.stateHash, expiresAt: input.expiresAt, attemptCount: 0, maxAttempts: input.maxAttempts, consumedAt: null,
        authorizationCodeHash: null, authorizationCodeExpiresAt: null, authorizationCodeConsumedAt: null, createdAt: input.createdAt,
      };
      this.state.records.set(record.id, record);
      return cloneRecord(record);
    });
  }
  async findChallengeByTransaction(input: Parameters<NativeHumanAuthStore["findChallengeByTransaction"]>[0]): Promise<NativeHumanAuthTransactionRecord | null> {
    const record = [...this.state.records.values()].find(candidate =>
      candidate.organizationId === input.organizationId && candidate.nativeUserId === input.nativeUserId
      && candidate.nativeMembershipId === input.nativeMembershipId && candidate.emailNormalized === input.emailNormalized
      && candidate.purpose === (input.purpose ?? "LOGIN")
      && transactionMatches(candidate, input.transactionDigest),
    );
    return record ? cloneRecord(record) : null;
  }
  async consumeChallenge(input: Parameters<NativeHumanAuthStore["consumeChallenge"]>[0]): Promise<NativeHumanAuthTransactionRecord> {
    return this.mutate(() => {
      const record = this.state.records.get(input.id);
      if (!record || record.organizationId !== input.organizationId || record.purpose !== (input.purpose ?? "LOGIN") || !transactionMatches(record, input.transactionDigest)) throw new CloudDomainError("HUMAN_AUTH_VERIFICATION_INVALID", "human verification could not be completed", 401);
      if (record.consumedAt !== null) throw new CloudDomainError(record.attemptCount >= record.maxAttempts ? "HUMAN_AUTH_CHALLENGE_LOCKED" : "HUMAN_AUTH_CHALLENGE_REPLAY", "human auth challenge was already consumed", record.attemptCount >= record.maxAttempts ? 429 : 409);
      if (record.expiresAt <= input.now) { record.consumedAt = input.now; throw new CloudDomainError("HUMAN_AUTH_CHALLENGE_EXPIRED", "human auth challenge has expired", 401); }
      if (!timingSafeStringEqual(record.otpHash, input.otpHash)) {
        record.attemptCount += 1;
        if (record.attemptCount >= record.maxAttempts) { record.consumedAt = input.now; throw new CloudDomainError("HUMAN_AUTH_CHALLENGE_LOCKED", "human auth challenge is locked", 429); }
        throw new CloudDomainError("HUMAN_AUTH_CODE_INVALID", "verification code is invalid", 401);
      }
      record.consumedAt = input.now;
      if (input.authorizationCodeHash !== undefined && input.authorizationCodeExpiresAt !== undefined) {
        record.authorizationCodeHash = input.authorizationCodeHash;
        record.authorizationCodeExpiresAt = input.authorizationCodeExpiresAt;
      }
      return cloneRecord(record);
    });
  }
  async authorizeWithPassword(input: Parameters<NativeHumanAuthStore["authorizeWithPassword"]>[0]): Promise<NativeHumanAuthTransactionRecord> {
    return this.mutate(() => {
      if ([...this.state.records.values()].some(record => transactionMatches(record, input.transactionDigest))) throw new CloudDomainError("HUMAN_AUTH_PASSWORD_REPLAY", "password authorization was already consumed", 409);
      const record: NativeHumanAuthTransactionRecord = {
        id: input.id, organizationId: input.organizationId, authorityKind: NATIVE_IDENTITY_AUTHORITY, purpose: "LOGIN", identityBindingId: null,
        nativeUserId: input.nativeUserId, nativeMembershipId: input.nativeMembershipId, emailNormalized: input.emailNormalized,
        transactionHash: compoundTransactionHash(input.sourceDigest, input.transactionDigest), otpHash: input.otpHash,
        codeChallenge: input.codeChallenge, redirectUri: input.redirectUri ?? PLANLOOP_NATIVE_HUMAN_AUTH_REDIRECT_URI, clientId: input.clientId ?? PLANLOOP_NATIVE_HUMAN_AUTH_CLIENT_ID,
        stateHash: input.stateHash, expiresAt: input.authorizationCodeExpiresAt, attemptCount: 0, maxAttempts: 1, consumedAt: input.now,
        authorizationCodeHash: input.authorizationCodeHash, authorizationCodeExpiresAt: input.authorizationCodeExpiresAt, authorizationCodeConsumedAt: null, createdAt: input.now,
      };
      this.state.records.set(record.id, record);
      return cloneRecord(record);
    });
  }
  async consumeAuthorizationCode(input: Parameters<NativeHumanAuthStore["consumeAuthorizationCode"]>[0]): Promise<NativeHumanAuthTransactionRecord> {
    return this.mutate(() => {
      const record = [...this.state.records.values()].find(candidate => candidate.authorizationCodeHash !== null && timingSafeStringEqual(candidate.authorizationCodeHash, input.authorizationCodeHash));
      if (!record) throw new CloudDomainError("HUMAN_AUTH_CODE_INVALID", "authorization code is invalid", 401);
      if (record.authorizationCodeConsumedAt !== null) throw new CloudDomainError("HUMAN_AUTH_CODE_REPLAY", "authorization code was already consumed", 409);
      if (!record.authorizationCodeExpiresAt || record.authorizationCodeExpiresAt <= input.now) throw new CloudDomainError("HUMAN_AUTH_CODE_EXPIRED", "authorization code has expired", 401);
      record.authorizationCodeConsumedAt = input.now;
      return cloneRecord(record);
    });
  }
}

/** Test-only native principal adapter. It intentionally has no subject-hash lookup mode. */
export class InMemoryNativeHumanAuthIdentityStore implements NativeHumanAuthIdentityStore {
  private readonly principals: readonly NativeHumanPrincipal[];
  constructor(principals: readonly NativeHumanPrincipal[] = []) {
    this.principals = principals.map(principal => ({ ...principal }));
  }
  async findNativePrincipalsByEmail(input: { organizationId: string; emailNormalized: string }): Promise<readonly NativeHumanPrincipal[]> {
    return this.principals.filter(principal => principal.organizationId === input.organizationId && principal.emailNormalized === input.emailNormalized).map(principal => ({ ...principal }));
  }
  async findNativePrincipal(input: { organizationId: string; userId: string; membershipId: string }): Promise<NativeHumanPrincipal | null> {
    const principal = this.principals.find(candidate => candidate.organizationId === input.organizationId && candidate.userId === input.userId && candidate.membershipId === input.membershipId);
    return principal ? { ...principal } : null;
  }
}

/** Test-only single-use refresh receipt store mirroring the production audit-event key constraints. */
export class InMemoryNativeHumanTokenRevocations implements NativeHumanTokenRevocations {
  private readonly revoked = new Set<string>();
  private readonly consumedRefreshTokens = new Set<string>();
  private readonly refreshReceipts = new Map<string, NativeHumanRefreshConsumptionReadback["receipt"]>();

  async isRevoked(tokenId: string): Promise<boolean> {
    return this.revoked.has(tokenId) || this.consumedRefreshTokens.has(tokenId);
  }

  async revoke(input: NativePmTokenReceipt & { kind?: "grant" }): Promise<void> {
    this.revoked.add(input.tokenId);
  }

  async consumeRefresh(input: NativePmTokenReceipt & { grantId: string }): Promise<boolean> {
    if (this.consumedRefreshTokens.has(input.tokenId)) return false;
    this.consumedRefreshTokens.add(input.tokenId);
    return true;
  }

  async consumeRefreshWithReceipt(input: NativePmTokenReceipt & {
    grantId: string;
    requestDigest: string | null;
    receiptCiphertext: string | null;
  }): Promise<NativeHumanRefreshConsumptionReadback> {
    const existing = this.refreshReceipts.get(input.tokenId);
    if (this.consumedRefreshTokens.has(input.tokenId)) return { created: false, receipt: existing ?? null };
    this.consumedRefreshTokens.add(input.tokenId);
    const receipt: NonNullable<NativeHumanRefreshConsumptionReadback["receipt"]> = {
      action: "NATIVE_HUMAN_OAUTH_REFRESH_CONSUMED",
      organizationId: input.organizationId,
      actorUserId: input.userId,
      resourceType: "OAUTH_REFRESH_GRANT",
      resourceId: input.grantId,
      metadata: input.requestDigest && input.receiptCiphertext ? {
        schemaVersion: 1,
        requestDigest: input.requestDigest,
        receiptCiphertext: input.receiptCiphertext,
      } : {},
    };
    this.refreshReceipts.set(input.tokenId, receipt);
    return { created: true };
  }
}
