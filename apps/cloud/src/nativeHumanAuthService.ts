import { createHash, createHmac, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { EncryptJWT, jwtDecrypt, jwtVerify, SignJWT, type JWTPayload } from "jose";
import { CloudDomainError } from "./errors.js";
import { deriveSubjectHash } from "./subjectIdentity.js";
import { changePlanLoopPassword, createOrReplacePlanLoopPasswordCredential, passwordAuthLockSeconds, passwordAuthMaxAttempts, type PasswordAuthRuntime, type PasswordCredentialLifecycleRuntime, validatePasswordInput, verifyPlanLoopPassword } from "./passwordAuthService.js";
import type { ValidatedCloudIdentity } from "./providerBinding.js";

type OperatorRole = "platform_operator" | "workspace_owner" | "workspace_admin";

interface AuthenticatedOperatorPrincipal {
  authenticated: true;
  source: "CLOUD_OPERATOR_CHANNEL" | "VALIDATED_HUMAN_BEARER";
  subject: string;
  organizationId: string;
  userId: string;
  role: OperatorRole;
}

/**
 * PlanLoop-native human authentication is deliberately separate from the
 * legacy upstream-provider broker. The public Desktop client contract stays
 * OAuth-shaped, while the identity authority is the PlanLoop issuer itself.
 */
export const PLANLOOP_NATIVE_HUMAN_AUTH_PROVIDER_ID = "planloop-native-human" as const;
export const PLANLOOP_NATIVE_HUMAN_AUTH_TRANSACTION_KIND = "planloop-native-human-auth-code" as const;
export const PLANLOOP_NATIVE_HUMAN_AUTH_TOKEN_KIND = "planloop-native-human-bearer" as const;
export const PLANLOOP_NATIVE_HUMAN_AUTH_CLIENT_ID = "planloop-desktop" as const;
export const PLANLOOP_NATIVE_HUMAN_AUTH_REDIRECT_URI = "com.planloop.desktop://oauth/callback" as const;
export const PLANLOOP_NATIVE_HUMAN_AUTH_TOKEN_TYPE = "Bearer" as const;
export const PLANLOOP_NATIVE_HUMAN_AUTH_VERIFICATION_PATH = "/v1/auth/human/verify" as const;

const EMAIL_MAX_BYTES = 320;
const STATE_MAX_BYTES = 2_048;
const CODE_MAX_BYTES = 64;
const CODE_VERIFIER_MAX_BYTES = 512;
const DEFAULT_CHALLENGE_TTL_SECONDS = 600;
const DEFAULT_AUTHORIZATION_CODE_TTL_SECONDS = 300;
const DEFAULT_BEARER_TTL_SECONDS = 3_600;
const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_RATE_LIMIT_WINDOW_SECONDS = 900;
const DEFAULT_MAX_CHALLENGES_PER_SUBJECT = 3;
const DEFAULT_MAX_CHALLENGES_PER_SOURCE = 20;

export type NativeHumanAuthTransactionStatus =
  | "EMAIL_PENDING"
  | "CHALLENGE_PENDING"
  | "AUTHORIZED"
  | "CONSUMED"
  | "LOCKED"
  | "EXPIRED";

/**
 * Runtime configuration is intentionally secret-bearing only at the
 * deployment boundary. No secret is serialized into a transaction record or
 * returned through the HTTP contract.
 */
export interface NativeHumanAuthConfig {
  enabled: true;
  issuer: string;
  audience: string;
  organizationId: string;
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

export interface NativeHumanAuthTransactionRecord {
  id: string;
  organizationId: string;
  stateHash: string;
  clientId: typeof PLANLOOP_NATIVE_HUMAN_AUTH_CLIENT_ID;
  redirectUri: typeof PLANLOOP_NATIVE_HUMAN_AUTH_REDIRECT_URI;
  audience: string;
  codeChallenge: string;
  codeChallengeMethod: "S256";
  subjectHash: string | null;
  /** Keyed/opaque coarse source projection; raw IP/source never persists. */
  rateSourceKeyHash: string | null;
  challengeHash: string | null;
  attemptCount: number;
  maxAttempts: number;
  createdAt: number;
  expiresAt: number;
  challengeExpiresAt: number | null;
  authorizationCodeHash: string | null;
  authorizationCodeExpiresAt: number | null;
  consumedAt: number | null;
  lockedAt: number | null;
  authorizationCodeConsumedAt: number | null;
  status: NativeHumanAuthTransactionStatus;
}

export interface NativeHumanAuthStore {
  createTransaction(input: {
    id: string;
    organizationId: string;
    stateHash: string;
    audience: string;
    codeChallenge: string;
    createdAt: number;
    expiresAt: number;
    maxAttempts: number;
  }): Promise<NativeHumanAuthTransactionRecord>;
  readTransaction(id: string): Promise<NativeHumanAuthTransactionRecord | null>;
  /**
   * Atomically admit the subject/source rate limits and attach the challenge.
   * A production implementation must execute the count predicates and the
   * write in one serializable transaction (or an equivalent CAS boundary).
   */
  attachChallengeWithRateLimit(input: {
    id: string;
    stateHash: string;
    subjectHash: string;
    rateSourceKeyHash: string;
    challengeHash: string;
    challengeExpiresAt: number;
    now: number;
    windowMs: number;
    subjectLimit: number;
    sourceLimit: number;
  }): Promise<NativeHumanAuthTransactionRecord>;
  consumeChallenge(input: {
    id: string;
    stateHash: string;
    challengeHash: string;
    authorizationCodeHash?: string;
    authorizationCodeExpiresAt?: number;
    now: number;
  }): Promise<NativeHumanAuthTransactionRecord>;
  /** Atomically bind a password-authenticated subject and mint the same PKCE authorization code state. */
  authorizeWithPassword(input: {
    id: string;
    stateHash: string;
    subjectHash: string;
    authorizationCodeHash: string;
    authorizationCodeExpiresAt: number;
    now: number;
  }): Promise<NativeHumanAuthTransactionRecord>;
  consumeAuthorizationCode(input: {
    authorizationCodeHash: string;
    stateHash: string;
    clientId: typeof PLANLOOP_NATIVE_HUMAN_AUTH_CLIENT_ID;
    redirectUri: typeof PLANLOOP_NATIVE_HUMAN_AUTH_REDIRECT_URI;
    codeChallenge: string;
    now: number;
  }): Promise<NativeHumanAuthTransactionRecord>;
}

export interface NativeHumanAuthIdentityStore {
  /** Resolve only the existing User row keyed by canonical PlanLoop subject hash. */
  resolveUserBySubjectHash(input: { organizationId: string; subjectHash: string }): Promise<{ userId: string } | null>;
}

export interface NativeHumanAuthVerificationDelivery {
  /** The code is handed to infrastructure and is never returned or logged by the service. */
  sendVerificationCode(input: { recipientEmail: string; code: string; expiresAt: string }): Promise<void>;
}

export interface NativeHumanAuthRuntime {
  config: NativeHumanAuthConfig;
  store: NativeHumanAuthStore;
  identityStore: NativeHumanAuthIdentityStore;
  delivery?: NativeHumanAuthVerificationDelivery;
  now?: () => number;
  /** Test-only injection; production uses cryptographically secure random codes. */
  generateVerificationCode?: () => string;
  /** Optional primary password factor; OTP remains the activation/recovery factor. */
  passwordAuth?: PasswordAuthRuntime;
  /** Optional bounded lifecycle seam used only after bearer/OTP authority is established. */
  passwordCredentialLifecycle?: PasswordCredentialLifecycleRuntime;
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
  redirectUri: typeof PLANLOOP_NATIVE_HUMAN_AUTH_REDIRECT_URI;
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
  state: string;
}

export interface NativeHumanTokenResponse {
  access_token: string;
  token_type: typeof PLANLOOP_NATIVE_HUMAN_AUTH_TOKEN_TYPE;
  expires_in: number;
  refresh_token?: never;
  id_token?: never;
}

interface NativeHumanAuthorizationCodeClaims extends JWTPayload {
  typ: typeof PLANLOOP_NATIVE_HUMAN_AUTH_TRANSACTION_KIND;
  tx_id: string;
  pl_org: string;
  subject_hash: string;
  subject: string;
  state_hash: string;
  client_id: typeof PLANLOOP_NATIVE_HUMAN_AUTH_CLIENT_ID;
  redirect_uri: typeof PLANLOOP_NATIVE_HUMAN_AUTH_REDIRECT_URI;
  code_challenge: string;
}

interface NativeHumanBearerClaims extends JWTPayload {
  typ: typeof PLANLOOP_NATIVE_HUMAN_AUTH_TOKEN_KIND;
  pl_org: string;
  pl_provider: typeof PLANLOOP_NATIVE_HUMAN_AUTH_PROVIDER_ID;
  pl_identity_iss: string;
  pl_identity_sub: string;
  pl_subject_hash: string;
}

function nowMs(runtime: NativeHumanAuthRuntime): number {
  return runtime.now?.() ?? Date.now();
}

function assertEnabled(runtime: NativeHumanAuthRuntime): void {
  if (!runtime.config.enabled) throw new CloudDomainError("HUMAN_AUTH_DISABLED", "native human authentication is disabled", 404);
}

function boundedPositive(value: number | undefined, fallback: number, name: string, maximum: number): number {
  const result = value ?? fallback;
  if (!Number.isSafeInteger(result) || result < 1 || result > maximum) {
    throw new CloudDomainError("HUMAN_AUTH_CONFIGURATION_INVALID", `${name} is outside its bounded range`, 500);
  }
  return result;
}

function configValue(runtime: NativeHumanAuthRuntime, name: keyof NativeHumanAuthConfig): number {
  const config = runtime.config;
  switch (name) {
    case "challengeTtlSeconds": return boundedPositive(config.challengeTtlSeconds, DEFAULT_CHALLENGE_TTL_SECONDS, name, 900);
    case "authorizationCodeTtlSeconds": return boundedPositive(config.authorizationCodeTtlSeconds, DEFAULT_AUTHORIZATION_CODE_TTL_SECONDS, name, 600);
    case "bearerTtlSeconds": return boundedPositive(config.bearerTtlSeconds, DEFAULT_BEARER_TTL_SECONDS, name, 86_400);
    case "maxAttempts": return boundedPositive(config.maxAttempts, DEFAULT_MAX_ATTEMPTS, name, 10);
    case "rateLimitWindowSeconds": return boundedPositive(config.rateLimitWindowSeconds, DEFAULT_RATE_LIMIT_WINDOW_SECONDS, name, 86_400);
    case "maxChallengesPerSubject": return boundedPositive(config.maxChallengesPerSubject, DEFAULT_MAX_CHALLENGES_PER_SUBJECT, name, 100);
    case "maxChallengesPerSource": return boundedPositive(config.maxChallengesPerSource, DEFAULT_MAX_CHALLENGES_PER_SOURCE, name, 1_000);
    default: throw new CloudDomainError("HUMAN_AUTH_CONFIGURATION_INVALID", `${String(name)} is not numeric configuration`, 500);
  }
}

function assertConfigured(runtime: NativeHumanAuthRuntime): void {
  let issuer: URL;
  try { issuer = new URL(runtime.config.issuer); } catch { throw new CloudDomainError("HUMAN_AUTH_CONFIGURATION_INVALID", "native issuer is invalid", 500); }
  if (issuer.protocol !== "https:" || issuer.username || issuer.password || issuer.search || issuer.hash) {
    throw new CloudDomainError("HUMAN_AUTH_CONFIGURATION_INVALID", "native issuer must be a safe HTTPS URL", 500);
  }
  if (!runtime.config.organizationId.trim() || Buffer.byteLength(runtime.config.signingSecret, "utf8") < 32 || Buffer.byteLength(runtime.config.subjectHashSecret, "utf8") < 32) {
    throw new CloudDomainError("HUMAN_AUTH_CONFIGURATION_INVALID", "native human auth custody is incomplete", 500);
  }
  if (
    !runtime.store ||
    typeof runtime.store.createTransaction !== "function" ||
    typeof runtime.store.readTransaction !== "function" ||
    typeof runtime.store.attachChallengeWithRateLimit !== "function" ||
    typeof runtime.store.consumeChallenge !== "function" ||
    typeof runtime.store.authorizeWithPassword !== "function" ||
    typeof runtime.store.consumeAuthorizationCode !== "function" ||
    !runtime.identityStore ||
    typeof runtime.identityStore.resolveUserBySubjectHash !== "function"
  ) {
    throw new CloudDomainError("HUMAN_AUTH_PERSISTENCE_UNAVAILABLE", "native human auth persistence/identity dependencies are unavailable", 503);
  }
  // Exercise all bounded values at the boundary so invalid production config
  // cannot be discovered only after a user reaches a later state transition.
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
  if (typeof value !== "string" || value.length === 0 || Buffer.byteLength(value, "utf8") > maxBytes || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new CloudDomainError("HUMAN_AUTH_REQUEST_INVALID", `${label} is invalid`, 400);
  }
  return value;
}

function assertAuthorizationRequest(request: NativeHumanAuthorizationRequest, audience: string): void {
  if (request.responseType !== "code" || request.clientId !== PLANLOOP_NATIVE_HUMAN_AUTH_CLIENT_ID || request.redirectUri !== PLANLOOP_NATIVE_HUMAN_AUTH_REDIRECT_URI || request.codeChallengeMethod !== "S256") {
    throw new CloudDomainError("HUMAN_AUTH_REQUEST_INVALID", "the native OAuth contract is invalid", 400);
  }
  if (request.audience !== undefined && request.audience !== audience) {
    throw new CloudDomainError("HUMAN_AUTH_REQUEST_INVALID", "the native OAuth audience is invalid", 400);
  }
  assertSafeText(request.state, "state", STATE_MAX_BYTES);
  assertSafeText(request.codeChallenge, "code_challenge", 128);
  if (!/^[A-Za-z0-9_-]{43,128}$/u.test(request.codeChallenge)) {
    throw new CloudDomainError("HUMAN_AUTH_REQUEST_INVALID", "code_challenge is invalid", 400);
  }
  if (!request.scope.split(/\s+/u).includes("openid")) {
    throw new CloudDomainError("HUMAN_AUTH_REQUEST_INVALID", "openid scope is required", 400);
  }
}

function assertTokenRequest(request: NativeHumanTokenRequest): void {
  if (request.grantType !== "authorization_code" || request.clientId !== PLANLOOP_NATIVE_HUMAN_AUTH_CLIENT_ID || request.redirectUri !== PLANLOOP_NATIVE_HUMAN_AUTH_REDIRECT_URI) {
    throw new CloudDomainError("HUMAN_AUTH_TOKEN_REQUEST_INVALID", "the native token contract is invalid", 400);
  }
  assertSafeText(request.code, "code", 4_096);
  assertSafeText(request.codeVerifier, "code_verifier", CODE_VERIFIER_MAX_BYTES);
  assertSafeText(request.state, "state", 8_192);
}

/** Canonical identity policy: NFKC, trim, lowercase, and no provider-specific rewriting. */
export function normalizeCanonicalHumanEmail(value: string): string {
  const normalized = typeof value === "string" ? value.normalize("NFKC").trim().toLowerCase() : "";
  if (
    Buffer.byteLength(normalized, "utf8") > EMAIL_MAX_BYTES ||
    /[\u0000-\u001f\u007f\s]/u.test(normalized) ||
    normalized.split("@").length !== 2
  ) {
    throw new CloudDomainError("HUMAN_AUTH_EMAIL_INVALID", "email address is invalid", 400);
  }
  const [local, domain] = normalized.split("@");
  if (!local || Buffer.byteLength(local, "utf8") > 64 || !domain || Buffer.byteLength(domain, "utf8") > 255 || !domain.includes(".")) {
    throw new CloudDomainError("HUMAN_AUTH_EMAIL_INVALID", "email address is invalid", 400);
  }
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

function assertOpaqueDigest(value: string, label: string): void {
  if (!/^[A-Za-z0-9_-]{43}$/u.test(value)) {
    throw new CloudDomainError("HUMAN_AUTH_CONFIGURATION_INVALID", `${label} must be an opaque keyed digest`, 500);
  }
}

function subjectHash(runtime: NativeHumanAuthRuntime, subject: string): string {
  return deriveSubjectHash(runtime.config.issuer, subject, runtime.config.subjectHashSecret);
}

function stateHash(runtime: NativeHumanAuthRuntime, state: string): string {
  return keyedHash(runtime.config.signingSecret, "planloop-native-human-state-v1", state);
}

function challengeHash(runtime: NativeHumanAuthRuntime, code: string): string {
  return keyedHash(runtime.config.signingSecret, "planloop-native-human-challenge-v1", code);
}

function authorizationCodeHash(runtime: NativeHumanAuthRuntime, code: string): string {
  return keyedHash(runtime.config.signingSecret, "planloop-native-human-code-v1", code);
}

function nativeCodeKey(runtime: NativeHumanAuthRuntime): Uint8Array {
  return createHash("sha256").update("planloop-native-human-code-key-v1\u0000", "utf8").update(runtime.config.signingSecret, "utf8").digest();
}

function nativeBearerKey(runtime: NativeHumanAuthRuntime): Uint8Array {
  return createHash("sha256").update("planloop-native-human-bearer-key-v1\u0000", "utf8").update(runtime.config.signingSecret, "utf8").digest();
}

function verificationCode(runtime: NativeHumanAuthRuntime): string {
  const generated = runtime.generateVerificationCode?.() ?? randomInt(0, 1_000_000).toString().padStart(6, "0");
  if (!/^\d{6}$/u.test(generated)) throw new CloudDomainError("HUMAN_AUTH_CONFIGURATION_INVALID", "verification code generator returned an invalid code", 500);
  return generated;
}

function assertTransactionForState(runtime: NativeHumanAuthRuntime, transaction: NativeHumanAuthTransactionRecord | null, id: string, state: string, now: number): NativeHumanAuthTransactionRecord {
  if (!transaction || transaction.organizationId !== runtime.config.organizationId) {
    throw new CloudDomainError("HUMAN_AUTH_TRANSACTION_INVALID", "human auth transaction is invalid", 401);
  }
  if (!timingSafeStringEqual(transaction.stateHash, stateHash(runtime, state))) {
    throw new CloudDomainError("HUMAN_AUTH_STATE_INVALID", "human auth state is invalid", 401);
  }
  if (transaction.expiresAt <= now) {
    throw new CloudDomainError("HUMAN_AUTH_TRANSACTION_EXPIRED", "human auth transaction has expired", 401);
  }
  if (transaction.id !== id) throw new CloudDomainError("HUMAN_AUTH_TRANSACTION_INVALID", "human auth transaction is invalid", 401);
  return transaction;
}

function verificationUrl(runtime: NativeHumanAuthRuntime, transactionId: string, state: string): string {
  const url = new URL(PLANLOOP_NATIVE_HUMAN_AUTH_VERIFICATION_PATH, `${runtime.config.issuer.replace(/\/$/u, "")}/`);
  url.searchParams.set("transaction_id", transactionId);
  url.searchParams.set("state", state);
  return url.toString();
}

export async function startNativeHumanAuthorization(
  runtime: NativeHumanAuthRuntime,
  request: NativeHumanAuthorizationRequest,
): Promise<NativeHumanAuthorizationResult> {
  assertEnabled(runtime);
  assertConfigured(runtime);
  assertAuthorizationRequest(request, runtime.config.audience);
  const now = nowMs(runtime);
  const expiresAt = now + configValue(runtime, "challengeTtlSeconds") * 1_000;
  const transactionId = randomUUID();
  await runtime.store.createTransaction({
    id: transactionId,
    organizationId: runtime.config.organizationId,
    stateHash: stateHash(runtime, request.state),
    audience: runtime.config.audience,
    codeChallenge: request.codeChallenge,
    createdAt: now,
    expiresAt,
    maxAttempts: configValue(runtime, "maxAttempts"),
  });
  return { authorizationUrl: verificationUrl(runtime, transactionId, request.state), state: request.state, transactionId, expiresAt: new Date(expiresAt).toISOString() };
}

export async function requestNativeHumanVerificationCode(
  runtime: NativeHumanAuthRuntime,
  request: NativeHumanVerificationRequest,
): Promise<NativeHumanVerificationResult> {
  assertEnabled(runtime);
  assertConfigured(runtime);
  if (!runtime.delivery) throw new CloudDomainError("HUMAN_AUTH_DELIVERY_UNAVAILABLE", "human verification delivery is not configured", 503);
  assertSafeText(request.transactionId, "transaction_id", 256);
  assertSafeText(request.state, "state", STATE_MAX_BYTES);
  const email = normalizeCanonicalHumanEmail(request.email);
  const now = nowMs(runtime);
  const transaction = assertTransactionForState(runtime, await runtime.store.readTransaction(request.transactionId), request.transactionId, request.state, now);
  const subject = subjectHash(runtime, email);
  const source = request.sourceKey === undefined ? "unknown" : assertSafeText(request.sourceKey, "source", 256);
  const code = verificationCode(runtime);
  const expiresAt = Math.min(transaction.expiresAt, now + configValue(runtime, "challengeTtlSeconds") * 1_000);
  await runtime.store.attachChallengeWithRateLimit({
    id: transaction.id,
    stateHash: transaction.stateHash,
    subjectHash: subject,
    rateSourceKeyHash: keyedHash(runtime.config.signingSecret, "planloop-native-human-rate-source-v1", source),
    challengeHash: challengeHash(runtime, code),
    challengeExpiresAt: expiresAt,
    now,
    windowMs: configValue(runtime, "rateLimitWindowSeconds") * 1_000,
    subjectLimit: configValue(runtime, "maxChallengesPerSubject"),
    sourceLimit: configValue(runtime, "maxChallengesPerSource"),
  });
  try {
    await runtime.delivery.sendVerificationCode({ recipientEmail: email, code, expiresAt: new Date(expiresAt).toISOString() });
  } catch {
    throw new CloudDomainError("HUMAN_AUTH_DELIVERY_FAILED", "human verification delivery failed", 503);
  }
  return { transactionId: transaction.id, status: "CODE_SENT", expiresAt: new Date(expiresAt).toISOString() };
}

async function createNativeAuthorizationCode(
  runtime: NativeHumanAuthRuntime,
  transaction: NativeHumanAuthTransactionRecord,
  email: string,
  now: number,
): Promise<{ code: string; expiresAt: number }> {
  const expiresAt = Math.min(transaction.expiresAt, now + configValue(runtime, "authorizationCodeTtlSeconds") * 1_000);
  const code = await new EncryptJWT({
    typ: PLANLOOP_NATIVE_HUMAN_AUTH_TRANSACTION_KIND,
    tx_id: transaction.id,
    pl_org: runtime.config.organizationId,
    subject_hash: subjectHash(runtime, email),
    subject: email,
    state_hash: transaction.stateHash,
    client_id: transaction.clientId,
    redirect_uri: transaction.redirectUri,
    code_challenge: transaction.codeChallenge,
  } satisfies NativeHumanAuthorizationCodeClaims)
    .setProtectedHeader({ alg: "dir", enc: "A256GCM", typ: "JWT" })
    .setIssuer(runtime.config.issuer)
    .setAudience(runtime.config.audience)
    .setSubject(subjectHash(runtime, email))
    .setJti(randomUUID())
    .setIssuedAt(Math.floor(now / 1_000))
    .setExpirationTime(Math.floor(expiresAt / 1_000))
    .encrypt(nativeCodeKey(runtime));
  return { code, expiresAt };
}

export async function verifyNativeHumanChallenge(
  runtime: NativeHumanAuthRuntime,
  request: NativeHumanChallengeVerificationRequest,
): Promise<NativeHumanChallengeVerificationResult> {
  assertEnabled(runtime);
  assertConfigured(runtime);
  assertSafeText(request.transactionId, "transaction_id", 256);
  assertSafeText(request.state, "state", STATE_MAX_BYTES);
  assertSafeText(request.code, "code", CODE_MAX_BYTES);
  if (!/^\d{6}$/u.test(request.code)) throw new CloudDomainError("HUMAN_AUTH_CODE_INVALID", "verification code is invalid", 401);
  const email = normalizeCanonicalHumanEmail(request.email);
  const now = nowMs(runtime);
  const transaction = assertTransactionForState(runtime, await runtime.store.readTransaction(request.transactionId), request.transactionId, request.state, now);
  const expectedSubjectHash = subjectHash(runtime, email);
  if (!transaction.subjectHash || !timingSafeStringEqual(transaction.subjectHash, expectedSubjectHash)) {
    throw new CloudDomainError("HUMAN_AUTH_VERIFICATION_INVALID", "human verification could not be completed", 401);
  }
  const identity = await runtime.identityStore.resolveUserBySubjectHash({ organizationId: runtime.config.organizationId, subjectHash: expectedSubjectHash });
  if (!identity) {
    // Consume a correctly entered code even when no User row is bound. This
    // preserves one-time semantics without disclosing account existence.
    await runtime.store.consumeChallenge({ id: transaction.id, stateHash: transaction.stateHash, challengeHash: challengeHash(runtime, request.code), now });
    throw new CloudDomainError("HUMAN_AUTH_VERIFICATION_INVALID", "human verification could not be completed", 401);
  }
  const authorizationCode = await createNativeAuthorizationCode(runtime, transaction, email, now);
  await runtime.store.consumeChallenge({
    id: transaction.id,
    stateHash: transaction.stateHash,
    challengeHash: challengeHash(runtime, request.code),
    authorizationCodeHash: authorizationCodeHash(runtime, authorizationCode.code),
    authorizationCodeExpiresAt: authorizationCode.expiresAt,
    now,
  });
  return { code: authorizationCode.code, state: request.state, redirectUri: PLANLOOP_NATIVE_HUMAN_AUTH_REDIRECT_URI, expiresAt: new Date(authorizationCode.expiresAt).toISOString() };
}

/**
 * Primary Desktop login factor. It resolves the existing canonical User by
 * subject hash, verifies the versioned scrypt credential, and then enters the
 * same authorization-code/PKCE path used by Email OTP. No second bearer or
 * session authority is created here.
 */
export async function verifyNativeHumanPassword(
  runtime: NativeHumanAuthRuntime,
  request: NativeHumanPasswordVerificationRequest,
): Promise<NativeHumanChallengeVerificationResult> {
  assertEnabled(runtime);
  assertConfigured(runtime);
  if (!runtime.passwordAuth) throw new CloudDomainError("PASSWORD_AUTH_DISABLED", "password authentication is not configured", 404);
  assertSafeText(request.transactionId, "transaction_id", 256);
  assertSafeText(request.state, "state", STATE_MAX_BYTES);
  const email = normalizeCanonicalHumanEmail(request.email);
  const password = validatePasswordInput(request.password);
  const now = nowMs(runtime);
  const transaction = assertTransactionForState(runtime, await runtime.store.readTransaction(request.transactionId), request.transactionId, request.state, now);
  const expectedSubjectHash = subjectHash(runtime, email);
  const identity = await runtime.identityStore.resolveUserBySubjectHash({ organizationId: runtime.config.organizationId, subjectHash: expectedSubjectHash });
  const credential = identity ? await runtime.passwordAuth.store.findByUserId(identity.userId) : null;
  const locked = credential?.lockedUntil !== null && credential?.lockedUntil !== undefined && credential.lockedUntil > now;
  const valid = Boolean(credential?.active && !locked && await verifyPlanLoopPassword(password, credential.passwordHash));
  if (!identity || !credential || !valid) {
    let failureLocked = false;
    if (identity && credential && credential.active && !locked) {
      const failed = await runtime.passwordAuth.store.recordFailure({ userId: identity.userId, now, maxAttempts: passwordAuthMaxAttempts(runtime.passwordAuth.config), lockSeconds: passwordAuthLockSeconds(runtime.passwordAuth.config) });
      failureLocked = failed.lockedUntil !== null && failed.lockedUntil !== undefined && failed.lockedUntil > now;
    }
    throw new CloudDomainError(locked || failureLocked ? "PASSWORD_AUTH_LOCKED" : "PASSWORD_AUTH_INVALID", "email or password was not accepted", 401);
  }
  await runtime.passwordAuth.store.recordSuccessfulLogin({ userId: identity.userId, now });
  const authorizationCode = await createNativeAuthorizationCode(runtime, transaction, email, now);
  await runtime.store.authorizeWithPassword({
    id: transaction.id,
    stateHash: transaction.stateHash,
    subjectHash: expectedSubjectHash,
    authorizationCodeHash: authorizationCodeHash(runtime, authorizationCode.code),
    authorizationCodeExpiresAt: authorizationCode.expiresAt,
    now,
  });
  return { code: authorizationCode.code, state: request.state, redirectUri: PLANLOOP_NATIVE_HUMAN_AUTH_REDIRECT_URI, expiresAt: new Date(authorizationCode.expiresAt).toISOString() };
}

export async function changeNativeHumanPassword(
  runtime: NativeHumanAuthRuntime,
  request: NativeHumanPasswordChangeRequest,
): Promise<{ status: "PASSWORD_CHANGED" }> {
  assertEnabled(runtime);
  assertConfigured(runtime);
  if (!runtime.passwordCredentialLifecycle) throw new CloudDomainError("PASSWORD_AUTH_DISABLED", "password lifecycle is not configured", 404);
  await changePlanLoopPassword(runtime.passwordCredentialLifecycle, request);
  return { status: "PASSWORD_CHANGED" };
}

/** Bounded operator/admin wiring seam; never exposed as a public signup API. */
export async function provisionNativeHumanPassword(
  runtime: NativeHumanAuthRuntime,
  request: NativeHumanPasswordProvisionRequest,
): Promise<{ status: "PASSWORD_PROVISIONED" }> {
  assertEnabled(runtime);
  assertConfigured(runtime);
  if (!runtime.passwordCredentialLifecycle) throw new CloudDomainError("PASSWORD_AUTH_DISABLED", "password lifecycle is not configured", 404);
  await createOrReplacePlanLoopPasswordCredential(runtime.passwordCredentialLifecycle, request);
  return { status: "PASSWORD_PROVISIONED" };
}

function assertPkce(codeVerifier: string, expectedChallenge: string): void {
  const actual = createHash("sha256").update(codeVerifier, "ascii").digest("base64url");
  if (!timingSafeStringEqual(actual, expectedChallenge)) throw new CloudDomainError("HUMAN_AUTH_PKCE_INVALID", "PKCE verifier does not match the authorization request", 401);
}

async function decodeNativeAuthorizationCode(runtime: NativeHumanAuthRuntime, code: string): Promise<NativeHumanAuthorizationCodeClaims> {
  try {
    const result = await jwtDecrypt(code, nativeCodeKey(runtime), {
      keyManagementAlgorithms: ["dir"],
      contentEncryptionAlgorithms: ["A256GCM"],
      issuer: runtime.config.issuer,
      audience: runtime.config.audience,
      currentDate: new Date(nowMs(runtime)),
    });
    const payload = result.payload as Partial<NativeHumanAuthorizationCodeClaims>;
    if (
      payload.typ !== PLANLOOP_NATIVE_HUMAN_AUTH_TRANSACTION_KIND ||
      typeof payload.tx_id !== "string" ||
      payload.pl_org !== runtime.config.organizationId ||
      typeof payload.subject_hash !== "string" ||
      typeof payload.subject !== "string" ||
      typeof payload.state_hash !== "string" ||
      payload.client_id !== PLANLOOP_NATIVE_HUMAN_AUTH_CLIENT_ID ||
      payload.redirect_uri !== PLANLOOP_NATIVE_HUMAN_AUTH_REDIRECT_URI ||
      typeof payload.code_challenge !== "string"
    ) throw new Error("invalid native authorization code claims");
    return payload as NativeHumanAuthorizationCodeClaims;
  } catch {
    throw new CloudDomainError("HUMAN_AUTH_CODE_INVALID", "authorization code is invalid or expired", 401);
  }
}

export async function completeNativeHumanToken(
  runtime: NativeHumanAuthRuntime,
  request: NativeHumanTokenRequest,
): Promise<NativeHumanTokenResponse> {
  assertEnabled(runtime);
  assertConfigured(runtime);
  assertTokenRequest(request);
  const codeClaims = await decodeNativeAuthorizationCode(runtime, request.code);
  const stateDigest = stateHash(runtime, request.state);
  if (!timingSafeStringEqual(codeClaims.state_hash, stateDigest)) throw new CloudDomainError("HUMAN_AUTH_STATE_INVALID", "human auth state is invalid", 401);
  assertPkce(request.codeVerifier, codeClaims.code_challenge);
  const normalizedSubject = normalizeCanonicalHumanEmail(codeClaims.subject);
  const expectedSubjectHash = subjectHash(runtime, normalizedSubject);
  if (!timingSafeStringEqual(codeClaims.subject_hash, expectedSubjectHash)) throw new CloudDomainError("HUMAN_AUTH_CODE_INVALID", "authorization code identity is invalid", 401);
  const transaction = await runtime.store.consumeAuthorizationCode({
    authorizationCodeHash: authorizationCodeHash(runtime, request.code),
    stateHash: codeClaims.state_hash,
    clientId: codeClaims.client_id,
    redirectUri: codeClaims.redirect_uri,
    codeChallenge: codeClaims.code_challenge,
    now: nowMs(runtime),
  });
  if (!transaction.subjectHash || !timingSafeStringEqual(transaction.subjectHash, expectedSubjectHash)) throw new CloudDomainError("HUMAN_AUTH_CODE_INVALID", "authorization code identity is invalid", 401);
  const now = nowMs(runtime);
  const expiresIn = configValue(runtime, "bearerTtlSeconds");
  const token = await new SignJWT({
    typ: PLANLOOP_NATIVE_HUMAN_AUTH_TOKEN_KIND,
    pl_org: runtime.config.organizationId,
    pl_provider: PLANLOOP_NATIVE_HUMAN_AUTH_PROVIDER_ID,
    pl_identity_iss: runtime.config.issuer,
    pl_identity_sub: normalizedSubject,
    pl_subject_hash: expectedSubjectHash,
  } satisfies NativeHumanBearerClaims)
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setIssuer(runtime.config.issuer)
    .setAudience(runtime.config.audience)
    .setSubject(normalizedSubject)
    .setJti(randomUUID())
    .setIssuedAt(Math.floor(now / 1_000))
    .setExpirationTime(Math.floor(now / 1_000) + expiresIn)
    .sign(nativeBearerKey(runtime));
  return { access_token: token, token_type: PLANLOOP_NATIVE_HUMAN_AUTH_TOKEN_TYPE, expires_in: expiresIn };
}

/** Validate only Cloud-owned native human bearers; upstream provider tokens do not satisfy this validator. */
export async function validateNativePlanLoopHumanBearer(
  token: string,
  runtime: NativeHumanAuthRuntime,
): Promise<ValidatedCloudIdentity> {
  assertEnabled(runtime);
  assertConfigured(runtime);
  try {
    const result = await jwtVerify(token, nativeBearerKey(runtime), {
      algorithms: ["HS256"],
      issuer: runtime.config.issuer,
      audience: runtime.config.audience,
      currentDate: new Date(nowMs(runtime)),
    });
    const payload = result.payload as Partial<NativeHumanBearerClaims>;
    const subject = typeof payload.pl_identity_sub === "string" ? normalizeCanonicalHumanEmail(payload.pl_identity_sub) : "";
    if (
      payload.typ !== PLANLOOP_NATIVE_HUMAN_AUTH_TOKEN_KIND ||
      payload.pl_org !== runtime.config.organizationId ||
      payload.pl_provider !== PLANLOOP_NATIVE_HUMAN_AUTH_PROVIDER_ID ||
      payload.pl_identity_iss !== runtime.config.issuer ||
      typeof payload.pl_subject_hash !== "string" ||
      !subject ||
      !timingSafeStringEqual(payload.pl_subject_hash, subjectHash(runtime, subject))
    ) throw new Error("invalid native bearer claims");
    return {
      subject,
      normalizedIssuer: runtime.config.issuer,
      organizationId: runtime.config.organizationId,
      providerBindingId: PLANLOOP_NATIVE_HUMAN_AUTH_PROVIDER_ID,
      tenantClaimValue: null,
      subjectHashIssuer: runtime.config.issuer,
      subjectHashSubject: subject,
      claims: result.payload,
    };
  } catch {
    throw new CloudDomainError("ACCESS_TOKEN_NOT_AUTHORIZED", "PlanLoop native human credential was not accepted", 401);
  }
}

/**
 * Bridge a validated PlanLoop bearer into the existing bounded operator
 * principal shape. Membership/device/session authority remains owned by the
 * existing resolver; this helper only projects an already-authorized human
 * identity and never grants execution authority.
 */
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
  return {
    authenticated: true,
    source: "VALIDATED_HUMAN_BEARER",
    subject: identity.subject,
    organizationId: identity.organizationId,
    userId: membership.userId,
    role: membership.role as OperatorRole,
  };
}

function cloneRecord(record: NativeHumanAuthTransactionRecord): NativeHumanAuthTransactionRecord {
  return { ...record };
}

export interface InMemoryNativeHumanAuthStoreState {
  records: Map<string, NativeHumanAuthTransactionRecord>;
  mutationTail: Promise<void>;
}

/**
 * Deterministic store used for local state-machine and adapter-contract
 * verification. A shared state object lets tests model a restart/new adapter
 * instance while retaining the durable aggregate and its admission history.
 */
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
    try {
      return await operation();
    } finally {
      release();
    }
  }

  async createTransaction(input: Parameters<NativeHumanAuthStore["createTransaction"]>[0]): Promise<NativeHumanAuthTransactionRecord> {
    return this.mutate(() => {
      if (this.state.records.has(input.id)) throw new CloudDomainError("HUMAN_AUTH_TRANSACTION_EXISTS", "human auth transaction already exists", 409);
      const record: NativeHumanAuthTransactionRecord = {
        ...input,
        clientId: PLANLOOP_NATIVE_HUMAN_AUTH_CLIENT_ID,
        redirectUri: PLANLOOP_NATIVE_HUMAN_AUTH_REDIRECT_URI,
        codeChallengeMethod: "S256",
        subjectHash: null,
        rateSourceKeyHash: null,
        challengeHash: null,
        attemptCount: 0,
        challengeExpiresAt: null,
        authorizationCodeHash: null,
        authorizationCodeExpiresAt: null,
        consumedAt: null,
        lockedAt: null,
        authorizationCodeConsumedAt: null,
        status: "EMAIL_PENDING",
      };
      this.state.records.set(input.id, record);
      return cloneRecord(record);
    });
  }

  async readTransaction(id: string): Promise<NativeHumanAuthTransactionRecord | null> {
    const record = this.state.records.get(id);
    return record ? cloneRecord(record) : null;
  }

  async attachChallengeWithRateLimit(input: Parameters<NativeHumanAuthStore["attachChallengeWithRateLimit"]>[0]): Promise<NativeHumanAuthTransactionRecord> {
    return this.mutate(() => {
      assertOpaqueDigest(input.subjectHash, "subjectHash");
      assertOpaqueDigest(input.rateSourceKeyHash, "rateSourceKeyHash");
      const record = this.state.records.get(input.id);
      if (!record || !timingSafeStringEqual(record.stateHash, input.stateHash)) throw new CloudDomainError("HUMAN_AUTH_STATE_INVALID", "human auth state is invalid", 401);
      if (record.expiresAt <= input.now) {
        record.status = "EXPIRED";
        throw new CloudDomainError("HUMAN_AUTH_TRANSACTION_EXPIRED", "human auth transaction has expired", 401);
      }
      if (record.status === "AUTHORIZED" || record.status === "CONSUMED") throw new CloudDomainError("HUMAN_AUTH_CHALLENGE_REPLAY", "human auth challenge was already consumed", 409);
      if (record.status === "LOCKED") throw new CloudDomainError("HUMAN_AUTH_CHALLENGE_LOCKED", "human auth challenge is locked", 429);
      // A challenge is attached before the transport call. If that call is
      // uncertain, do not mint a second OTP on a retry; the existing challenge
      // remains the only one associated with this transaction.
      if (record.status === "CHALLENGE_PENDING" && record.challengeHash !== null) throw new CloudDomainError("HUMAN_AUTH_CHALLENGE_REPLAY", "human auth challenge is already pending delivery", 409);
      if (input.challengeExpiresAt <= input.now || input.challengeExpiresAt > record.expiresAt) {
        throw new CloudDomainError("HUMAN_AUTH_CONFIGURATION_INVALID", "human auth challenge expiry is outside the transaction bound", 500);
      }
      const windowStart = input.now - input.windowMs;
      const recent = [...this.state.records.values()].filter(candidate => candidate.organizationId === record.organizationId && candidate.createdAt >= windowStart && candidate.createdAt <= input.now);
      const subjectCount = recent.filter(candidate => candidate.subjectHash !== null && timingSafeStringEqual(candidate.subjectHash, input.subjectHash)).length;
      const sourceCount = recent.filter(candidate => candidate.rateSourceKeyHash !== null && timingSafeStringEqual(candidate.rateSourceKeyHash, input.rateSourceKeyHash)).length;
      if (subjectCount >= input.subjectLimit || sourceCount >= input.sourceLimit) {
        throw new CloudDomainError("HUMAN_AUTH_RATE_LIMITED", "human verification rate limit exceeded", 429);
      }
      record.subjectHash = input.subjectHash;
      record.rateSourceKeyHash = input.rateSourceKeyHash;
      record.challengeHash = input.challengeHash;
      record.attemptCount = 0;
      record.challengeExpiresAt = input.challengeExpiresAt;
      record.authorizationCodeHash = null;
      record.authorizationCodeExpiresAt = null;
      record.status = "CHALLENGE_PENDING";
      return cloneRecord(record);
    });
  }

  async consumeChallenge(input: Parameters<NativeHumanAuthStore["consumeChallenge"]>[0]): Promise<NativeHumanAuthTransactionRecord> {
    const record = this.state.records.get(input.id);
    if (!record || !timingSafeStringEqual(record.stateHash, input.stateHash)) throw new CloudDomainError("HUMAN_AUTH_STATE_INVALID", "human auth state is invalid", 401);
    if (record.status === "AUTHORIZED" || record.status === "CONSUMED") throw new CloudDomainError("HUMAN_AUTH_CHALLENGE_REPLAY", "human auth challenge was already consumed", 409);
    if (record.status === "LOCKED") throw new CloudDomainError("HUMAN_AUTH_CHALLENGE_LOCKED", "human auth challenge is locked", 429);
    if (record.status !== "CHALLENGE_PENDING" || !record.challengeHash) throw new CloudDomainError("HUMAN_AUTH_CHALLENGE_MISSING", "human auth challenge is not available", 401);
    if (record.expiresAt <= input.now || (record.challengeExpiresAt !== null && record.challengeExpiresAt <= input.now)) {
      record.status = "EXPIRED";
      throw new CloudDomainError("HUMAN_AUTH_CHALLENGE_EXPIRED", "human auth challenge has expired", 401);
    }
    if (!timingSafeStringEqual(record.challengeHash, input.challengeHash)) {
      record.attemptCount += 1;
      if (record.attemptCount >= record.maxAttempts) {
        record.status = "LOCKED";
        record.lockedAt = input.now;
        throw new CloudDomainError("HUMAN_AUTH_CHALLENGE_LOCKED", "human auth challenge is locked", 429);
      }
      throw new CloudDomainError("HUMAN_AUTH_CODE_INVALID", "verification code is invalid", 401);
    }
    if (input.authorizationCodeHash !== undefined && input.authorizationCodeExpiresAt !== undefined) {
      record.authorizationCodeHash = input.authorizationCodeHash;
      record.authorizationCodeExpiresAt = input.authorizationCodeExpiresAt;
      record.status = "AUTHORIZED";
    } else {
      record.status = "CONSUMED";
      record.consumedAt = input.now;
    }
    return cloneRecord(record);
  }

  async authorizeWithPassword(input: Parameters<NativeHumanAuthStore["authorizeWithPassword"]>[0]): Promise<NativeHumanAuthTransactionRecord> {
    return this.mutate(() => {
      const record = this.state.records.get(input.id);
      if (!record || !timingSafeStringEqual(record.stateHash, input.stateHash)) throw new CloudDomainError("HUMAN_AUTH_STATE_INVALID", "human auth state is invalid", 401);
      if (record.expiresAt <= input.now) { record.status = "EXPIRED"; throw new CloudDomainError("HUMAN_AUTH_TRANSACTION_EXPIRED", "human auth transaction has expired", 401); }
      if (record.status === "AUTHORIZED" || record.status === "CONSUMED") throw new CloudDomainError("HUMAN_AUTH_PASSWORD_REPLAY", "password authorization was already consumed", 409);
      if (record.status === "LOCKED") throw new CloudDomainError("HUMAN_AUTH_CHALLENGE_LOCKED", "human auth transaction is locked", 429);
      record.subjectHash = input.subjectHash;
      record.authorizationCodeHash = input.authorizationCodeHash;
      record.authorizationCodeExpiresAt = input.authorizationCodeExpiresAt;
      record.status = "AUTHORIZED";
      return cloneRecord(record);
    });
  }

  async consumeAuthorizationCode(input: Parameters<NativeHumanAuthStore["consumeAuthorizationCode"]>[0]): Promise<NativeHumanAuthTransactionRecord> {
    const record = [...this.state.records.values()].find(candidate => candidate.authorizationCodeHash !== null && timingSafeStringEqual(candidate.authorizationCodeHash, input.authorizationCodeHash));
    if (!record) throw new CloudDomainError("HUMAN_AUTH_CODE_INVALID", "authorization code is invalid", 401);
    if (record.status === "CONSUMED" || record.authorizationCodeConsumedAt !== null) throw new CloudDomainError("HUMAN_AUTH_CODE_REPLAY", "authorization code was already consumed", 409);
    if (record.status !== "AUTHORIZED" || !record.authorizationCodeExpiresAt || record.authorizationCodeExpiresAt <= input.now) {
      record.status = "EXPIRED";
      throw new CloudDomainError("HUMAN_AUTH_CODE_EXPIRED", "authorization code has expired", 401);
    }
    if (!timingSafeStringEqual(record.stateHash, input.stateHash) || record.clientId !== input.clientId || record.redirectUri !== input.redirectUri || !timingSafeStringEqual(record.codeChallenge, input.codeChallenge)) {
      throw new CloudDomainError("HUMAN_AUTH_CODE_INVALID", "authorization code binding is invalid", 401);
    }
    record.status = "CONSUMED";
    record.authorizationCodeConsumedAt = input.now;
    record.consumedAt = input.now;
    return cloneRecord(record);
  }
}

export class InMemoryNativeHumanAuthIdentityStore implements NativeHumanAuthIdentityStore {
  private readonly identities: ReadonlyMap<string, string>;

  constructor(identities: ReadonlyMap<string, string> | Record<string, string> = {}) {
    this.identities = identities instanceof Map ? identities : new Map(Object.entries(identities));
  }

  async resolveUserBySubjectHash(input: { organizationId: string; subjectHash: string }): Promise<{ userId: string } | null> {
    void input.organizationId;
    const userId = this.identities.get(input.subjectHash);
    return userId ? { userId } : null;
  }
}
