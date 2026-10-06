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
const NATIVE_IDENTITY_AUTHORITY = "PLANLOOP_NATIVE" as const;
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
  /** Optional single, preconfigured ChatGPT staging MCP OAuth client. */
  chatgptMcpClient?: { clientId: string; redirectUri: string; resource: string };
  /** Retained for surrounding runtime compatibility; native lookup never derives it. */
  subjectHashSecret: string;
  signingSecret: string;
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
    scopes: ["openid"],
    pkceMethod: "S256",
    redirectUri: PLANLOOP_NATIVE_HUMAN_AUTH_REDIRECT_URI,
  };
}

/** Standard OAuth authorization-server discovery over the existing native auth issuer. */
export function readNativeHumanAuthorizationServerMetadata(runtime: NativeHumanAuthRuntime): Record<string, unknown> {
  assertConfigured(runtime);
  return {
    issuer: runtime.config.issuer,
    authorization_endpoint: new URL("/v1/auth/human/authorize", runtime.config.issuer).toString(),
    token_endpoint: new URL("/v1/auth/human/token", runtime.config.issuer).toString(),
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code"],
    token_endpoint_auth_methods_supported: ["none"],
    code_challenge_methods_supported: ["S256"],
    scopes_supported: ["openid", "profile"],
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
}
export interface NativeHumanPasswordVerificationRequest {
  transactionId: string;
  state: string;
  email: string;
  password: string;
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
  /** Authorization response state is already bound into the one-time code. */
  state?: string;
  resource?: string;
}
export interface NativeHumanTokenResponse {
  access_token: string;
  token_type: typeof PLANLOOP_NATIVE_HUMAN_AUTH_TOKEN_TYPE;
  expires_in: number;
  refresh_token?: never;
  id_token?: never;
}

interface NativeHumanAuthorizationTransactionClaims extends JWTPayload {
  typ: typeof NATIVE_AUTHORIZATION_TRANSACTION_KIND;
  pl_org: string;
  state_hash: string;
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  token_audience: string;
  resource?: string;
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
  token_audience: string;
  resource?: string;
}
interface NativeHumanBearerClaims extends JWTPayload {
  typ: typeof PLANLOOP_NATIVE_HUMAN_AUTH_TOKEN_KIND;
  pl_org: string;
  pl_provider: typeof PLANLOOP_NATIVE_HUMAN_AUTH_PROVIDER_ID;
  pl_identity_authority: typeof NATIVE_IDENTITY_AUTHORITY;
  pl_identity_iss: string;
  pl_identity_sub: string;
  pl_user: string;
  pl_membership: string;
}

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
  if (runtime.config.chatgptMcpClient) {
    try {
      const resource = new URL(runtime.config.chatgptMcpClient.resource);
      if (resource.protocol !== "https:" || resource.username || resource.password || resource.search || resource.hash || resource.toString() !== runtime.config.chatgptMcpClient.resource) {
        throw new Error("unsafe resource");
      }
    } catch {
      throw new CloudDomainError("HUMAN_AUTH_CONFIGURATION_INVALID", "ChatGPT MCP resource is invalid", 500);
    }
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
    || (clientId === PLANLOOP_NATIVE_HUMAN_AUTH_WEB_CLIENT_ID && redirectUri === nativeWebRedirectUri(runtime))
    || (clientId === runtime.config.chatgptMcpClient?.clientId && redirectUri === runtime.config.chatgptMcpClient.redirectUri);
}
function nativeOAuthAudience(runtime: NativeHumanAuthRuntime, clientId: string): string {
  return clientId === runtime.config.chatgptMcpClient?.clientId
    ? runtime.config.chatgptMcpClient.resource
    : runtime.config.audience;
}
function assertOAuthResource(clientId: string, resource: string | undefined, runtime: NativeHumanAuthRuntime, errorCode: string): void {
  const isConfiguredMcpClient = clientId === runtime.config.chatgptMcpClient?.clientId;
  const expectedAudience = nativeOAuthAudience(runtime, clientId);
  if ((isConfiguredMcpClient && resource !== expectedAudience) || (resource !== undefined && resource !== expectedAudience)) {
    throw new CloudDomainError(errorCode, "the OAuth resource is invalid", 400);
  }
}
function assertAuthorizationRequest(request: NativeHumanAuthorizationRequest, runtime: NativeHumanAuthRuntime): void {
  if (request.responseType !== "code" || !isNativeClientRedirect(runtime, request.clientId, request.redirectUri) || request.codeChallengeMethod !== "S256" || (request.audience !== undefined && request.audience !== nativeOAuthAudience(runtime, request.clientId))) {
    throw new CloudDomainError("HUMAN_AUTH_REQUEST_INVALID", "the native OAuth contract is invalid", 400);
  }
  assertOAuthResource(request.clientId, request.resource, runtime, "HUMAN_AUTH_REQUEST_INVALID");
  assertSafeText(request.state, "state", STATE_MAX_BYTES);
  assertSafeText(request.codeChallenge, "code_challenge", 128);
  if (!/^[A-Za-z0-9_-]{43,128}$/u.test(request.codeChallenge) || !request.scope.split(/\s+/u).includes("openid")) throw new CloudDomainError("HUMAN_AUTH_REQUEST_INVALID", "the native OAuth contract is invalid", 400);
}
function assertTokenRequest(request: NativeHumanTokenRequest, runtime: NativeHumanAuthRuntime): void {
  if (request.grantType !== "authorization_code" || !isNativeClientRedirect(runtime, request.clientId, request.redirectUri)) throw new CloudDomainError("HUMAN_AUTH_TOKEN_REQUEST_INVALID", "the native token contract is invalid", 400);
  assertOAuthResource(request.clientId, request.resource, runtime, "HUMAN_AUTH_TOKEN_REQUEST_INVALID");
  assertSafeText(request.code, "code", 4_096);
  assertSafeText(request.codeVerifier, "code_verifier", CODE_VERIFIER_MAX_BYTES);
  if (request.state !== undefined) assertSafeText(request.state, "state", STATE_MAX_BYTES);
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
function verificationUrl(runtime: NativeHumanAuthRuntime, transactionId: string, state: string): string {
  const url = new URL(PLANLOOP_NATIVE_HUMAN_AUTH_VERIFICATION_PATH, `${runtime.config.issuer.replace(/\/$/u, "")}/`);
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
    token_audience: nativeOAuthAudience(runtime, request.clientId),
    ...(request.resource ? { resource: request.resource } : {}),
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
    if (payload.typ !== NATIVE_AUTHORIZATION_TRANSACTION_KIND || payload.pl_org !== runtime.config.organizationId || typeof payload.state_hash !== "string" || typeof payload.client_id !== "string" || typeof payload.redirect_uri !== "string" || !isNativeClientRedirect(runtime, payload.client_id, payload.redirect_uri) || typeof payload.code_challenge !== "string" || payload.token_audience !== nativeOAuthAudience(runtime, payload.client_id)) throw new Error("invalid transaction");
    assertOAuthResource(payload.client_id, payload.resource, runtime, "HUMAN_AUTH_TRANSACTION_INVALID");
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
  const now = nowMs(runtime);
  const expiresAt = now + configValue(runtime, "challengeTtlSeconds") * 1_000;
  const transactionId = await createAuthorizationTransaction(runtime, request, now, expiresAt);
  return { authorizationUrl: verificationUrl(runtime, transactionId, request.state), state: request.state, transactionId, expiresAt: new Date(expiresAt).toISOString() };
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

async function createNativeAuthorizationCode(runtime: NativeHumanAuthRuntime, transaction: NativeHumanAuthorizationTransactionClaims, challengeId: string, principal: NativeHumanPrincipal, now: number, expiresAt: number): Promise<string> {
  return new EncryptJWT({
    typ: PLANLOOP_NATIVE_HUMAN_AUTH_TRANSACTION_KIND,
    challenge_id: challengeId, pl_org: runtime.config.organizationId,
    native_user_id: principal.userId, native_membership_id: principal.membershipId,
    state_hash: transaction.state_hash, client_id: transaction.client_id,
    redirect_uri: transaction.redirect_uri, code_challenge: transaction.code_challenge,
    token_audience: transaction.token_audience,
    ...(transaction.resource ? { resource: transaction.resource } : {}),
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
  const code = await createNativeAuthorizationCode(runtime, transaction, challengeId, principal, now, authorizationCodeExpiresAt);
  await runtime.store.authorizeWithPassword({
    id: challengeId, organizationId: runtime.config.organizationId,
    transactionDigest: transactionDigest(runtime, transactionId), sourceDigest: sourceDigest(runtime, `password:${principal.userId}`),
    nativeUserId: principal.userId, nativeMembershipId: principal.membershipId, emailNormalized: email,
    clientId: transaction.client_id, redirectUri: transaction.redirect_uri,
    otpHash: passwordPlaceholderHash(runtime, challengeId), codeChallenge: transaction.code_challenge, stateHash: transaction.state_hash,
    authorizationCodeHash: authorizationCodeHash(runtime, code), authorizationCodeExpiresAt, now,
  });
  return { code, state, redirectUri: transaction.redirect_uri, expiresAt: new Date(authorizationCodeExpiresAt).toISOString() };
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
      || typeof payload.client_id !== "string" || typeof payload.redirect_uri !== "string" || !isNativeClientRedirect(runtime, payload.client_id, payload.redirect_uri)
      || typeof payload.code_challenge !== "string" || payload.sub !== nativeSubject(payload.native_user_id)
      || payload.token_audience !== nativeOAuthAudience(runtime, payload.client_id)
    ) throw new Error("invalid code");
    assertOAuthResource(payload.client_id, payload.resource, runtime, "HUMAN_AUTH_CODE_INVALID");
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
  const claims = await decodeNativeAuthorizationCode(runtime, request.code);
  if (claims.token_audience !== nativeOAuthAudience(runtime, request.clientId) || claims.resource !== request.resource) {
    throw new CloudDomainError("HUMAN_AUTH_TOKEN_REQUEST_INVALID", "the OAuth resource does not match the authorization code", 400);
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
  const expiresIn = configValue(runtime, "bearerTtlSeconds");
  const subject = nativeSubject(principal.userId);
  const token = await new SignJWT({
    typ: PLANLOOP_NATIVE_HUMAN_AUTH_TOKEN_KIND, pl_org: runtime.config.organizationId,
    pl_provider: PLANLOOP_NATIVE_HUMAN_AUTH_PROVIDER_ID, pl_identity_authority: NATIVE_IDENTITY_AUTHORITY,
    pl_identity_iss: runtime.config.issuer, pl_identity_sub: subject, pl_user: principal.userId, pl_membership: principal.membershipId,
  } satisfies NativeHumanBearerClaims)
    .setProtectedHeader({ alg: "HS256", typ: "JWT" }).setIssuer(runtime.config.issuer).setAudience(claims.token_audience)
    .setSubject(subject).setJti(randomUUID()).setIssuedAt(Math.floor(now / 1_000)).setExpirationTime(Math.floor(now / 1_000) + expiresIn)
    .sign(keyFor(runtime, "bearer"));
  return { access_token: token, token_type: PLANLOOP_NATIVE_HUMAN_AUTH_TOKEN_TYPE, expires_in: expiresIn };
}

/** Validates only PlanLoop-issued native bearer claims; upstream credentials never pass here. */
export async function validateNativePlanLoopHumanBearer(token: string, runtime: NativeHumanAuthRuntime, expectedAudience = runtime.config.audience): Promise<ValidatedCloudIdentity> {
  assertEnabled(runtime);
  assertConfigured(runtime);
  try {
    const result = await jwtVerify(token, keyFor(runtime, "bearer"), {
      algorithms: ["HS256"], issuer: runtime.config.issuer, audience: expectedAudience, currentDate: new Date(nowMs(runtime)),
    });
    const payload = result.payload as Partial<NativeHumanBearerClaims>;
    const userId = payload.pl_user;
    const membershipId = payload.pl_membership;
    const subject = typeof payload.pl_identity_sub === "string" ? payload.pl_identity_sub : "";
    if (
      payload.typ !== PLANLOOP_NATIVE_HUMAN_AUTH_TOKEN_KIND || payload.pl_org !== runtime.config.organizationId
      || payload.pl_provider !== PLANLOOP_NATIVE_HUMAN_AUTH_PROVIDER_ID || payload.pl_identity_authority !== NATIVE_IDENTITY_AUTHORITY
      || payload.pl_identity_iss !== runtime.config.issuer || !isUuid(userId) || !isUuid(membershipId)
      || subject !== nativeSubject(userId) || payload.sub !== subject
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
