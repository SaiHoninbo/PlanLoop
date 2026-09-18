import { createHash, createHmac, randomInt, randomUUID } from "node:crypto";
import { EncryptJWT, jwtDecrypt } from "jose";
import { CloudDomainError } from "./errors.js";
import type { PasswordAuthRuntime } from "./passwordAuthService.js";
import { authenticatePlanLoopPassword, createOrReplacePlanLoopPasswordCredential, resetPlanLoopPassword, type PasswordCredentialLifecycleStore } from "./passwordAuthService.js";
import { PLANLOOP_HUMAN_AUTH_REDIRECT_URI } from "./firstPartyHumanAuthService.js";
import type {
  FirstPartyHumanAuthConfig,
  FirstPartyHumanAuthProviderMetadata,
  HumanAuthorizationRequest,
  HumanTokenRequest,
  HumanTokenResponse,
} from "./firstPartyHumanAuthService.js";

export const PLANLOOP_EMAIL_OTP_TRANSACTION_KIND = "planloop-human-email-otp-transaction" as const;

export type HumanAuthAuthorityKind = "PLANLOOP_NATIVE" | "EXTERNAL_PROVIDER";
export type HumanAuthChallengePurpose = "LOGIN" | "ACTIVATION" | "RECOVERY";

export interface NativeHumanPrincipalRecord {
  userId: string;
  membershipId: string;
  organizationId: string;
  emailNormalized: string;
  subject: string;
  userActive: boolean;
  membershipActive: boolean;
}

export interface NativeActivationTargetRecord {
  userId: string;
  membershipId: string;
  organizationId: string;
  emailNormalized: string | null;
  userActive: boolean;
  membershipActive: boolean;
}

export function planLoopNativeSubject(userId: string): string {
  return `planloop-native-user:${userId}`;
}

export interface HumanIdentityBindingRecord {
  id: string;
  organizationId: string;
  userId: string;
  emailNormalized: string;
  subjectHashIssuer: string;
  subjectHashSubject: string;
  providerBindingId: string;
  status: "ACTIVE" | "REVOKED";
  verifiedAt: Date | null;
}

export interface HumanAuthChallengeRecord {
  id: string;
  organizationId: string;
  authorityKind: HumanAuthAuthorityKind;
  purpose: HumanAuthChallengePurpose;
  identityBindingId: string | null;
  nativeUserId: string | null;
  nativeMembershipId: string | null;
  emailNormalized: string;
  transactionHash: string;
  otpHash: string;
  codeChallenge: string;
  redirectUri: string;
  clientId: string;
  stateHash: string;
  expiresAt: Date;
  attemptCount: number;
  maxAttempts: number;
  consumedAt: Date | null;
  authorizationCodeHash: string | null;
  authorizationCodeExpiresAt: Date | null;
  authorizationCodeConsumedAt: Date | null;
  createdAt: Date;
}

export interface HumanAuthPersistence {
  findIdentityBindingsByEmail(emailNormalized: string): Promise<readonly HumanIdentityBindingRecord[]>;
  findNativePrincipalsByEmail?(emailNormalized: string, organizationId: string): Promise<readonly NativeHumanPrincipalRecord[]>;
  findNativeActivationCandidates?(emailNormalized: string, organizationId: string): Promise<readonly NativeActivationTargetRecord[]>;
  findNativePrincipal?(input: { userId: string; membershipId: string; organizationId: string }): Promise<NativeHumanPrincipalRecord | null>;
  bindNativeIdentity?(input: { organizationId: string; userId: string; membershipId: string; emailNormalized: string }): Promise<NativeHumanPrincipalRecord>;
  createChallenge(input: {
    id: string;
    organizationId: string;
    authorityKind?: HumanAuthAuthorityKind;
    purpose?: HumanAuthChallengePurpose;
    identityBindingId?: string | null;
    nativeUserId?: string | null;
    nativeMembershipId?: string | null;
    emailNormalized: string;
    transactionHash: string;
    otpHash: string;
    codeChallenge: string;
    redirectUri: string;
    clientId: string;
    stateHash: string;
    expiresAt: Date;
    maxAttempts: number;
    createdAt: Date;
  }): Promise<HumanAuthChallengeRecord>;
  findChallenge(id: string): Promise<HumanAuthChallengeRecord | null>;
  findChallengeByAuthorizationCode(authorizationCodeHash: string): Promise<HumanAuthChallengeRecord | null>;
  findLatestChallengeForEmail(emailNormalized: string): Promise<HumanAuthChallengeRecord | null>;
  /** Atomically consumes a still-valid OTP. Exactly one concurrent caller may win. */
  consumeOtp(id: string, expectedOtpHash: string, now: Date): Promise<boolean>;
  /** Atomically records a failed attempt and consumes the challenge at the limit. */
  recordFailedChallengeAttempt(id: string, now: Date): Promise<void>;
  issueAuthorizationCode(input: { challengeId: string; authorizationCodeHash: string; authorizationCodeExpiresAt: Date }): Promise<void>;
  consumeAuthorizationCode(id: string, now: Date): Promise<boolean>;
  isProviderBindingActive(id: string, organizationId: string): Promise<boolean>;
  /** Read the durable result of the one fixed native activation operation.
   * Implementations must match the exact operation id and action; callers
   * still re-authenticate both operator factors before using this readback. */
  findNativeActivationAudit?(input: { organizationId: string; operationId: string }): Promise<{
    resourceId: string | null;
    metadata: Record<string, unknown>;
  } | null>;
  recordAudit?(input: { organizationId: string; action: string; resourceId: string; metadata: Record<string, unknown> }): Promise<void>;
}

export interface EmailOtpSender {
  send(input: { to: string; otp: string; expiresAt: Date; purpose?: "LOGIN" | "ACTIVATION" | "RECOVERY"; actionUrl?: string }): Promise<void>;
}

export interface EmailOtpProviderResponse {
  ok: boolean;
  status: number;
}

export type EmailOtpFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<EmailOtpProviderResponse>;

export interface EmailOtpConfig {
  enabled: true;
  fromAddress: string;
  providerEndpoint: string;
  providerToken: string;
  challengeTtlSeconds: number;
  authorizationCodeTtlSeconds: number;
  maxAttempts: number;
  resendCooldownSeconds: number;
}

/** Deterministic test custody; production uses PrismaHumanAuthPersistence. */
export class InMemoryHumanAuthPersistence implements HumanAuthPersistence {
  readonly identities: HumanIdentityBindingRecord[] = [];
  readonly nativePrincipals: NativeHumanPrincipalRecord[] = [];
  readonly nativeActivationCandidates: NativeActivationTargetRecord[] = [];
  readonly challenges = new Map<string, HumanAuthChallengeRecord>();
  readonly audits: Array<{ organizationId: string; action: string; resourceId: string; metadata: Record<string, unknown> }> = [];
  readonly providerBindings = new Map<string, { organizationId: string; enabled: boolean }>();

  async findIdentityBindingsByEmail(emailNormalized: string): Promise<readonly HumanIdentityBindingRecord[]> {
    return this.identities.filter(item => item.emailNormalized === emailNormalized);
  }

  async findNativePrincipalsByEmail(emailNormalized: string, organizationId: string): Promise<readonly NativeHumanPrincipalRecord[]> {
    return this.nativePrincipals.filter(item => item.emailNormalized === emailNormalized && item.organizationId === organizationId);
  }

  async findNativeActivationCandidates(emailNormalized: string, organizationId: string): Promise<readonly NativeActivationTargetRecord[]> {
    if (this.nativeActivationCandidates.length > 0) {
      return this.nativeActivationCandidates.filter(item => item.organizationId === organizationId && item.emailNormalized === emailNormalized);
    }
    return this.nativePrincipals
      .filter(item => item.organizationId === organizationId && item.emailNormalized === emailNormalized)
      .map(item => ({ ...item }));
  }

  async findNativePrincipal(input: { userId: string; membershipId: string; organizationId: string }): Promise<NativeHumanPrincipalRecord | null> {
    return this.nativePrincipals.find(item => item.userId === input.userId && item.membershipId === input.membershipId && item.organizationId === input.organizationId) ?? null;
  }

  async bindNativeIdentity(input: { organizationId: string; userId: string; membershipId: string; emailNormalized: string }): Promise<NativeHumanPrincipalRecord> {
    if (this.identities.some(item => item.userId === input.userId && item.status === "ACTIVE")) {
      throw new CloudDomainError("HUMAN_AUTH_IDENTITY_CONFLICT", "the target user already has an active external identity binding", 409);
    }
    if (this.identities.some(item => item.emailNormalized === input.emailNormalized && item.status === "ACTIVE")) {
      throw new CloudDomainError("HUMAN_AUTH_IDENTITY_CONFLICT", "email is already bound to an external identity", 409);
    }
    const existing = this.nativePrincipals.filter(item => item.emailNormalized === input.emailNormalized && item.organizationId === input.organizationId);
    if (existing.some(item => item.userId !== input.userId)) throw new CloudDomainError("HUMAN_AUTH_IDENTITY_CONFLICT", "email is already bound to another native user", 409);
    const candidate = this.nativePrincipals.find(item => item.userId === input.userId && item.membershipId === input.membershipId && item.organizationId === input.organizationId);
    if (candidate) return { ...candidate };
    const principal: NativeHumanPrincipalRecord = { userId: input.userId, membershipId: input.membershipId, organizationId: input.organizationId, emailNormalized: input.emailNormalized, subject: planLoopNativeSubject(input.userId), userActive: true, membershipActive: true };
    this.nativePrincipals.push(principal);
    return { ...principal };
  }

  async createChallenge(input: Parameters<HumanAuthPersistence["createChallenge"]>[0]): Promise<HumanAuthChallengeRecord> {
    const authorityKind = input.authorityKind ?? "EXTERNAL_PROVIDER";
    const purpose = input.purpose ?? "LOGIN";
    const identityBindingId = input.identityBindingId ?? null;
    const nativeUserId = input.nativeUserId ?? null;
    const nativeMembershipId = input.nativeMembershipId ?? null;
    const nativeShape = authorityKind === "PLANLOOP_NATIVE" && identityBindingId === null && nativeUserId !== null && nativeMembershipId !== null;
    const externalShape = authorityKind === "EXTERNAL_PROVIDER" && identityBindingId !== null && nativeUserId === null && nativeMembershipId === null;
    if (!nativeShape && !externalShape) throw new CloudDomainError("HUMAN_AUTH_PRINCIPAL_INVALID", "human auth challenge principal is invalid", 400);
    const record: HumanAuthChallengeRecord = { ...input, authorityKind, purpose, identityBindingId, nativeUserId, nativeMembershipId, attemptCount: 0, consumedAt: null, authorizationCodeHash: null, authorizationCodeExpiresAt: null, authorizationCodeConsumedAt: null };
    this.challenges.set(record.id, record);
    return record;
  }

  async findChallenge(id: string): Promise<HumanAuthChallengeRecord | null> { return this.challenges.get(id) ?? null; }
  async findChallengeByAuthorizationCode(authorizationCodeHash: string): Promise<HumanAuthChallengeRecord | null> {
    return [...this.challenges.values()].find(item => item.authorizationCodeHash === authorizationCodeHash) ?? null;
  }
  async findLatestChallengeForEmail(emailNormalized: string): Promise<HumanAuthChallengeRecord | null> {
    return [...this.challenges.values()].filter(item => item.emailNormalized === emailNormalized).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0] ?? null;
  }
  async consumeOtp(id: string, expectedOtpHash: string, now: Date): Promise<boolean> {
    const record = this.challenges.get(id);
    if (!record || record.otpHash !== expectedOtpHash || record.consumedAt || record.expiresAt <= now || record.attemptCount >= record.maxAttempts) return false;
    record.consumedAt = now;
    return true;
  }
  async recordFailedChallengeAttempt(id: string, now: Date): Promise<void> {
    const record = this.challenges.get(id);
    if (!record || record.consumedAt || record.expiresAt <= now || record.attemptCount >= record.maxAttempts) return;
    record.attemptCount += 1;
    if (record.attemptCount >= record.maxAttempts) record.consumedAt = now;
  }
  async issueAuthorizationCode(input: { challengeId: string; authorizationCodeHash: string; authorizationCodeExpiresAt: Date }): Promise<void> {
    const record = this.challenges.get(input.challengeId);
    if (record) { record.authorizationCodeHash = input.authorizationCodeHash; record.authorizationCodeExpiresAt = input.authorizationCodeExpiresAt; }
  }
  async consumeAuthorizationCode(id: string, now: Date): Promise<boolean> {
    const record = this.challenges.get(id);
    if (!record || record.authorizationCodeConsumedAt || !record.authorizationCodeExpiresAt || record.authorizationCodeExpiresAt <= now) return false;
    record.authorizationCodeConsumedAt = now;
    return true;
  }
  async isProviderBindingActive(id: string, organizationId: string): Promise<boolean> {
    const provider = this.providerBindings.get(id);
    return provider?.organizationId === organizationId && provider.enabled === true;
  }

  async findNativeActivationAudit(input: { organizationId: string; operationId: string }): Promise<{ resourceId: string | null; metadata: Record<string, unknown> } | null> {
    const audit = [...this.audits].reverse().find(item => item.organizationId === input.organizationId && item.action === "HUMAN_AUTH_NATIVE_IDENTITY_BOUND" && item.metadata.operationId === input.operationId);
    return audit ? { resourceId: audit.resourceId, metadata: { ...audit.metadata } } : null;
  }
  async recordAudit(input: { organizationId: string; action: string; resourceId: string; metadata: Record<string, unknown> }): Promise<void> { this.audits.push(input); }
}

export class MemoryEmailOtpSender implements EmailOtpSender {
  readonly deliveries: Array<{ to: string; otp: string; expiresAt: Date; purpose?: "LOGIN" | "ACTIVATION" | "RECOVERY"; actionUrl?: string }> = [];
  async send(input: { to: string; otp: string; expiresAt: Date; purpose?: "LOGIN" | "ACTIVATION" | "RECOVERY"; actionUrl?: string }): Promise<void> { this.deliveries.push(input); }
}

/**
 * Zeabur Email adapter for production. The endpoint is supplied by the
 * deployment-owned configuration and must be the documented Zeabur Email API
 * endpoint. The API credential is used only in the Authorization header and
 * is never included in errors or logs.
 */
export class ZeaburEmailOtpSender implements EmailOtpSender {
  constructor(
    private readonly config: Pick<EmailOtpConfig, "fromAddress" | "providerEndpoint" | "providerToken">,
    private readonly fetchImpl: EmailOtpFetch = fetch,
  ) {}

  async send(input: { to: string; otp: string; expiresAt: Date; purpose?: "LOGIN" | "ACTIVATION" | "RECOVERY"; actionUrl?: string }): Promise<void> {
    const expiresInMinutes = Math.max(1, Math.ceil((input.expiresAt.getTime() - Date.now()) / 60_000));
    const actionUrl = input.actionUrl ? escapeHtml(input.actionUrl) : "";
    const action = actionUrl ? ` Open ${input.actionUrl} to complete this ${input.purpose === "RECOVERY" ? "password recovery" : "account activation"}.` : "";
    const text = `Your PlanLoop verification code is ${input.otp}. It expires in ${expiresInMinutes} minute${expiresInMinutes === 1 ? "" : "s"}.${action}`;
    const html = `<p>Your PlanLoop verification code is <strong>${input.otp}</strong>.</p><p>It expires in ${expiresInMinutes} minute${expiresInMinutes === 1 ? "" : "s"}.</p>${actionUrl ? `<p><a href="${actionUrl}">Continue securely in PlanLoop</a></p>` : ""}`;
    const response = await this.fetchImpl(this.config.providerEndpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.config.providerToken}`,
      },
      body: JSON.stringify({
        from: this.config.fromAddress,
        to: [input.to],
        subject: "Your PlanLoop verification code",
        html,
        text,
      }),
    });
    if (!response.ok || response.status < 200 || response.status >= 300) {
      throw new CloudDomainError("HUMAN_AUTH_EMAIL_DELIVERY_FAILED", "verification email could not be sent", 503);
    }
  }
}

/** Production deployments must inject an approved mail-provider adapter. The
 * core auth module intentionally does not guess an external provider or send
 * credentials to an unproven endpoint. */
export class UnconfiguredEmailOtpSender implements EmailOtpSender {
  async send(): Promise<void> {
    throw new CloudDomainError("HUMAN_AUTH_EMAIL_DELIVERY_NOT_CONFIGURED", "an approved email delivery adapter is not configured", 503);
  }
}

export interface EmailOtpRuntime {
  config: FirstPartyHumanAuthConfig & { emailOtp: EmailOtpConfig };
  persistence: HumanAuthPersistence;
  sender: EmailOtpSender;
  /** Optional primary password factor; OTP remains activation/recovery. */
  passwordAuth?: PasswordAuthRuntime;
  now?: () => number;
}

export const PLANLOOP_PASSWORD_AUTH_CHALLENGE_PREFIX = "planloop-password-auth-v1:" as const;
export const PLANLOOP_PASSWORD_RECOVERY_CHALLENGE_PREFIX = "planloop-password-recovery-v1:" as const;
export const PLANLOOP_CLOUD_ADMIN_AUTH_CLIENT_ID = "planloop-cloud-admin" as const;

export function planLoopCloudAdminRedirectUri(issuer: string): string {
  return new URL("/admin/callback", issuer).toString();
}

interface EmailOtpTransactionClaims {
  typ: typeof PLANLOOP_EMAIL_OTP_TRANSACTION_KIND;
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  state: string;
  organization_id: string;
}

function nowMs(runtime: EmailOtpRuntime): number {
  return runtime.now?.() ?? Date.now();
}

function key(runtime: EmailOtpRuntime): Uint8Array {
  return createHash("sha256")
    .update("planloop-human-email-otp-transaction-v1\u0000", "utf8")
    .update(runtime.config.signingSecret, "utf8")
    .digest();
}

function hash(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function otpHash(runtime: EmailOtpRuntime, challengeId: string, emailNormalized: string, otp: string): string {
  return createHmac("sha256", runtime.config.signingSecret)
    .update(`${challengeId}\u0000${emailNormalized}\u0000${otp}`, "utf8")
    .digest("hex");
}

export function normalizeEmail(value: unknown): string {
  if (typeof value !== "string") throw new CloudDomainError("HUMAN_AUTH_EMAIL_INVALID", "email is invalid", 400);
  const normalized = value.trim().toLowerCase();
  if (normalized.length < 3 || normalized.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(normalized)) {
    throw new CloudDomainError("HUMAN_AUTH_EMAIL_INVALID", "email is invalid", 400);
  }
  return normalized;
}

function assertRequest(request: HumanAuthorizationRequest, expectedAudience: string, issuer: string): void {
  const desktopClient = request.clientId === "planloop-desktop" && request.redirectUri === "com.planloop.desktop://oauth/callback";
  const adminClient = request.clientId === PLANLOOP_CLOUD_ADMIN_AUTH_CLIENT_ID && request.redirectUri === planLoopCloudAdminRedirectUri(issuer);
  if (request.responseType !== "code" || (!desktopClient && !adminClient) || request.codeChallengeMethod !== "S256") {
    throw new CloudDomainError("HUMAN_AUTH_REQUEST_INVALID", "the first-party OAuth contract is invalid", 400);
  }
  if (request.audience !== undefined && request.audience !== expectedAudience) {
    throw new CloudDomainError("HUMAN_AUTH_REQUEST_INVALID", "the first-party OAuth audience is invalid", 400);
  }
  if (!request.scope.split(/\s+/u).includes("openid")) throw new CloudDomainError("HUMAN_AUTH_REQUEST_INVALID", "openid scope is required", 400);
  if (!request.state || request.state.length > 2_048 || !request.codeChallenge || !/^[A-Za-z0-9_-]+$/u.test(request.codeChallenge)) {
    throw new CloudDomainError("HUMAN_AUTH_REQUEST_INVALID", "OAuth state or PKCE challenge is invalid", 400);
  }
}

async function decryptTransaction(runtime: EmailOtpRuntime, transaction: string): Promise<EmailOtpTransactionClaims> {
  try {
    const result = await jwtDecrypt(transaction, key(runtime), {
      keyManagementAlgorithms: ["dir"],
      contentEncryptionAlgorithms: ["A256GCM"],
      issuer: runtime.config.issuer,
      audience: runtime.config.audience,
      currentDate: new Date(nowMs(runtime)),
    });
    const claims = result.payload as Partial<EmailOtpTransactionClaims>;
    if (claims.typ !== PLANLOOP_EMAIL_OTP_TRANSACTION_KIND || typeof claims.client_id !== "string" || typeof claims.redirect_uri !== "string" || typeof claims.code_challenge !== "string" || typeof claims.state !== "string" || claims.organization_id !== runtime.config.organizationId) throw new Error("invalid transaction");
    return claims as EmailOtpTransactionClaims;
  } catch {
    throw new CloudDomainError("HUMAN_AUTH_STATE_INVALID", "first-party OAuth state is invalid or expired", 401);
  }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/gu, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[character] ?? character);
}

function page(title: string, body: string, script = ""): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${escapeHtml(title)}</title><style>:root{font-family:Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#172033;background:#f7f8fc}*{box-sizing:border-box}body{margin:0;min-height:100vh;background:radial-gradient(circle at 15% 0,#eef0ff 0,transparent 38%),#f7f8fc}main{min-height:100vh;display:grid;place-items:center;padding:clamp(1rem,5vw,3rem)}.auth-shell{width:min(100%,460px)}.auth-card{background:#fff;border:1px solid #e5e7f0;border-radius:22px;box-shadow:0 20px 60px #25315b18;padding:clamp(1.5rem,5vw,2.5rem);display:grid;gap:1.25rem}.brand{display:flex;align-items:center;gap:.7rem;color:#4338ca;font-weight:750;letter-spacing:-.02em}.brand-mark{display:grid;place-items:center;width:2.25rem;height:2.25rem;border-radius:.75rem;background:linear-gradient(135deg,#4f46e5,#7c3aed);color:#fff;font-weight:800;box-shadow:0 8px 18px #4f46e533}.auth-card h1{margin:0;font-size:clamp(1.65rem,4vw,2rem);letter-spacing:-.035em}.auth-card .lead{margin:0;color:#667085;line-height:1.55}.auth-card form{border:0;padding:0;display:grid;gap:.85rem}label{display:grid;gap:.4rem;font-weight:600;color:#344054}input,button{font:inherit;min-height:48px;padding:.7rem .8rem;border-radius:10px;border:1px solid #cfd5e3}input:focus{outline:3px solid #c7d2fe;border-color:#6366f1}button{cursor:pointer;background:#4f46e5;color:#fff;border:0;font-weight:700}button:hover{background:#4338ca}.password-field{display:grid;grid-template-columns:1fr auto;gap:.5rem}.password-field button{background:#eef2ff;color:#3730a3;border:1px solid #c7d2fe;padding-inline:.85rem}.muted{color:#667085}.auth-help{margin:0;color:#667085;font-size:.92rem;line-height:1.5}.auth-footer{margin:0;text-align:center;color:#98a2b3;font-size:.82rem}</style></head><body><main><div class="auth-shell"><section class="auth-card" aria-labelledby="page-title"><div class="brand"><span class="brand-mark" aria-hidden="true">P</span><span>PlanLoop Cloud</span></div><h1 id="page-title">${escapeHtml(title)}</h1>${body}<p class="auth-footer">PlanLoop Cloud</p></section></div></main>${script}</body></html>`;
}

export async function beginEmailOtpAuthorization(runtime: EmailOtpRuntime, request: HumanAuthorizationRequest): Promise<{ transaction: string; html: string }> {
  if (!runtime.config.emailOtp.enabled) throw new CloudDomainError("HUMAN_AUTH_DISABLED", "first-party human authentication is disabled", 404);
  assertRequest(request, runtime.config.audience, runtime.config.issuer);
  const now = nowMs(runtime);
  const transaction = await new EncryptJWT({
    typ: PLANLOOP_EMAIL_OTP_TRANSACTION_KIND,
    client_id: request.clientId,
    redirect_uri: request.redirectUri,
    code_challenge: request.codeChallenge,
    state: request.state,
    organization_id: runtime.config.organizationId,
  } satisfies EmailOtpTransactionClaims)
    .setProtectedHeader({ alg: "dir", enc: "A256GCM", typ: "JWT" })
    .setIssuer(runtime.config.issuer)
    .setAudience(runtime.config.audience)
    .setSubject(request.state)
    .setJti(randomUUID())
    .setIssuedAt(Math.floor(now / 1_000))
    .setExpirationTime(Math.floor(now / 1_000) + runtime.config.ttlSeconds)
    .encrypt(key(runtime));
  const escaped = escapeHtml(transaction);
  return {
    transaction,
    html: page("Sign in to PlanLoop", `<p class="lead">Use your approved PlanLoop email address.</p><form method="post" action="/v1/auth/human/otp/request"><input type="hidden" name="transaction" value="${escaped}"><label>Email <input name="email" type="email" autocomplete="email" required maxlength="320"></label><button type="submit">Send verification code</button></form><p class="auth-help">New to PlanLoop or forgot your password? Ask your PlanLoop administrator to send an activation or recovery email.</p>`, `<script>document.querySelectorAll('[data-password-toggle]').forEach(button=>button.addEventListener('click',()=>{const input=document.querySelector('#'+button.dataset.passwordToggle);if(!input)return;const visible=input.type==='text';input.type=visible?'password':'text';button.textContent=visible?'Show':'Hide';button.setAttribute('aria-label',visible?'Show password':'Hide password')}));</script>`),
  };
}

/** Password is the normal Desktop factor. The existing encrypted transaction,
 * PKCE state and OTP persistence remain the shared authorization boundary. */
export async function beginPasswordAuthorization(runtime: EmailOtpRuntime, request: HumanAuthorizationRequest): Promise<{ transaction: string; html: string }> {
  const result = await beginEmailOtpAuthorization(runtime, request);
  if (!runtime.passwordAuth) throw new CloudDomainError("PASSWORD_AUTH_DISABLED", "password authentication is not configured", 404);
  return {
    transaction: result.transaction,
    html: result.html
      .replace("/v1/auth/human/otp/request", "/v1/auth/human/password/verify")
      .replace("Send verification code", "Sign in with password")
      .replace("Use your approved PlanLoop email address.", "Sign in with your PlanLoop email and password.")
      .replace('name="email" type="email"', 'name="email" type="email"')
      .replace('</label><button type="submit">Sign in with password</button>', '</label><label>Password <span class="password-field"><input id="password" name="password" type="password" autocomplete="current-password" required maxlength="512"><button type="button" data-password-toggle="password" aria-label="Show password">Show</button></span></label><button type="submit">Sign in with password</button>'),
  };
}

export async function verifyEmailPassword(
  runtime: EmailOtpRuntime,
  input: { transaction: string; email: string; password: string },
): Promise<{ redirectUrl: string }> {
  if (!runtime.passwordAuth) throw new CloudDomainError("PASSWORD_AUTH_DISABLED", "password authentication is not configured", 404);
  const transaction = await decryptTransaction(runtime, input.transaction);
  const emailNormalized = normalizeEmail(input.email);
  const nativePrincipals = runtime.persistence.findNativePrincipalsByEmail
    ? await runtime.persistence.findNativePrincipalsByEmail(emailNormalized, runtime.config.organizationId)
    : [];
  if (nativePrincipals.length > 1) throw new CloudDomainError("PASSWORD_AUTH_INVALID", "email or password was not accepted", 401);
  const native = nativePrincipals[0];
  let identity: HumanIdentityBindingRecord | null = null;
  if (native) {
    if (!native.userActive || !native.membershipActive) throw new CloudDomainError("PASSWORD_AUTH_INVALID", "email or password was not accepted", 401);
  } else {
    const bindings = await runtime.persistence.findIdentityBindingsByEmail(emailNormalized);
    if (bindings.length !== 1) throw new CloudDomainError("PASSWORD_AUTH_INVALID", "email or password was not accepted", 401);
    identity = bindings[0]!;
    if (identity.status !== "ACTIVE" || identity.organizationId !== runtime.config.organizationId || !identity.providerBindingId || !await runtime.persistence.isProviderBindingActive(identity.providerBindingId, runtime.config.organizationId)) {
      throw new CloudDomainError("PASSWORD_AUTH_INVALID", "email or password was not accepted", 401);
    }
  }
  const now = new Date(nowMs(runtime));
  await authenticatePlanLoopPassword(runtime.passwordAuth, { userId: native?.userId ?? identity!.userId, password: input.password, now: now.getTime() });
  const challengeId = randomUUID();
  const authorizationCode = randomUUID().replace(/-/gu, "") + randomUUID().replace(/-/gu, "");
  const authorizationCodeExpiresAt = new Date(now.getTime() + runtime.config.emailOtp.authorizationCodeTtlSeconds * 1_000);
  await runtime.persistence.createChallenge({
    id: challengeId,
    organizationId: native?.organizationId ?? identity!.organizationId,
    authorityKind: native ? "PLANLOOP_NATIVE" : "EXTERNAL_PROVIDER",
    identityBindingId: native ? null : identity!.id,
    nativeUserId: native?.userId ?? null,
    nativeMembershipId: native?.membershipId ?? null,
    emailNormalized,
    transactionHash: hash(input.transaction),
    otpHash: hash(`${PLANLOOP_PASSWORD_AUTH_CHALLENGE_PREFIX}${challengeId}`),
    codeChallenge: transaction.code_challenge,
    redirectUri: transaction.redirect_uri,
    clientId: transaction.client_id,
    stateHash: hash(transaction.state),
    expiresAt: authorizationCodeExpiresAt,
    maxAttempts: 1,
    createdAt: now,
  });
  await runtime.persistence.issueAuthorizationCode({ challengeId, authorizationCodeHash: hash(authorizationCode), authorizationCodeExpiresAt });
  await runtime.persistence.recordAudit?.({ organizationId: native?.organizationId ?? identity!.organizationId, action: "HUMAN_AUTH_PASSWORD_AUTHORIZED", resourceId: challengeId, metadata: { authorizationCodeIssued: true, authorityKind: native ? "PLANLOOP_NATIVE" : "EXTERNAL_PROVIDER" } });
  const redirect = new URL(transaction.redirect_uri);
  redirect.searchParams.set("code", authorizationCode);
  redirect.searchParams.set("state", transaction.state);
  return { redirectUrl: redirect.toString() };
}

export async function requestEmailOtp(runtime: EmailOtpRuntime, input: { transaction: string; email: string }): Promise<string> {
  const transaction = await decryptTransaction(runtime, input.transaction);
  const emailNormalized = normalizeEmail(input.email);
  const bindings = await runtime.persistence.findIdentityBindingsByEmail(emailNormalized);
  if (bindings.length !== 1) {
    throw new CloudDomainError(bindings.length === 0 ? "HUMAN_AUTH_IDENTITY_NOT_PROVISIONED" : "HUMAN_AUTH_IDENTITY_AMBIGUOUS", "this email is not authorized for PlanLoop", 403);
  }
  const identity = bindings[0]!;
  if (identity.status !== "ACTIVE" || identity.organizationId !== runtime.config.organizationId || !identity.providerBindingId || !await runtime.persistence.isProviderBindingActive(identity.providerBindingId, runtime.config.organizationId)) {
    throw new CloudDomainError("HUMAN_AUTH_IDENTITY_NOT_AUTHORIZED", "this email is not authorized for PlanLoop", 403);
  }
  const now = new Date(nowMs(runtime));
  const recent = await runtime.persistence.findLatestChallengeForEmail(emailNormalized);
  if (recent && !recent.consumedAt && now.getTime() - recent.createdAt.getTime() < runtime.config.emailOtp.resendCooldownSeconds * 1_000) {
    throw new CloudDomainError("HUMAN_AUTH_OTP_RATE_LIMITED", "a verification code was recently requested", 429);
  }
  const challengeId = randomUUID();
  const otp = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const expiresAt = new Date(now.getTime() + runtime.config.emailOtp.challengeTtlSeconds * 1_000);
  await runtime.persistence.createChallenge({
    id: challengeId,
    organizationId: identity.organizationId,
    identityBindingId: identity.id,
    emailNormalized,
    transactionHash: hash(input.transaction),
    otpHash: otpHash(runtime, challengeId, emailNormalized, otp),
    codeChallenge: transaction.code_challenge,
    redirectUri: transaction.redirect_uri,
    clientId: transaction.client_id,
    stateHash: hash(transaction.state),
    expiresAt,
    maxAttempts: runtime.config.emailOtp.maxAttempts,
    createdAt: now,
  });
  try {
    await runtime.sender.send({ to: emailNormalized, otp, expiresAt });
  } catch {
    throw new CloudDomainError("HUMAN_AUTH_EMAIL_DELIVERY_FAILED", "verification email could not be sent", 503);
  }
  await runtime.persistence.recordAudit?.({ organizationId: identity.organizationId, action: "HUMAN_AUTH_OTP_ISSUED", resourceId: challengeId, metadata: { emailHash: hash(emailNormalized), expiresAt: expiresAt.toISOString() } });
  const escapedTransaction = escapeHtml(input.transaction);
  return page("Verify your PlanLoop email", `<p>A verification code was sent to the approved address.</p><form method="post" action="/v1/auth/human/otp/verify"><input type="hidden" name="transaction" value="${escapedTransaction}"><input type="hidden" name="challenge_id" value="${escapeHtml(challengeId)}"><label>Code <input name="otp" inputmode="numeric" pattern="[0-9]{6}" minlength="6" maxlength="6" required autocomplete="one-time-code"></label><button type="submit">Verify</button></form>`);
}

/** Issue an OTP strictly for native password activation/recovery. It never
 * creates a login authorization code and does not consult provider bindings. */
export async function requestNativePasswordRecoveryOtp(runtime: EmailOtpRuntime, input: { email: string; membershipId?: string }): Promise<{ challengeId: string }> {
  if (!runtime.passwordAuth) throw new CloudDomainError("PASSWORD_AUTH_DISABLED", "password authentication is not configured", 404);
  if (!runtime.persistence.findNativePrincipalsByEmail) throw new CloudDomainError("HUMAN_AUTH_NATIVE_UNAVAILABLE", "native identity persistence is not configured", 503);
  const emailNormalized = normalizeEmail(input.email);
  const principals = (await runtime.persistence.findNativePrincipalsByEmail(emailNormalized, runtime.config.organizationId)).filter(principal => !input.membershipId || principal.membershipId === input.membershipId);
  if (principals.length !== 1 || !principals[0]!.userActive || !principals[0]!.membershipActive) throw new CloudDomainError("HUMAN_AUTH_IDENTITY_NOT_AUTHORIZED", "this email is not authorized for PlanLoop", 403);
  const now = new Date(nowMs(runtime));
  const recent = await runtime.persistence.findLatestChallengeForEmail(emailNormalized);
  if (recent && !recent.consumedAt && now.getTime() - recent.createdAt.getTime() < runtime.config.emailOtp.resendCooldownSeconds * 1_000) throw new CloudDomainError("HUMAN_AUTH_OTP_RATE_LIMITED", "a verification code was recently requested", 429);
  const challengeId = randomUUID();
  const otp = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const expiresAt = new Date(now.getTime() + runtime.config.emailOtp.challengeTtlSeconds * 1_000);
  await runtime.persistence.createChallenge({
    id: challengeId,
    organizationId: runtime.config.organizationId,
    authorityKind: "PLANLOOP_NATIVE",
    purpose: "RECOVERY",
    identityBindingId: null,
    nativeUserId: principals[0]!.userId,
    nativeMembershipId: principals[0]!.membershipId,
    emailNormalized,
    transactionHash: hash(`${PLANLOOP_PASSWORD_RECOVERY_CHALLENGE_PREFIX}${challengeId}`),
    otpHash: otpHash(runtime, challengeId, emailNormalized, otp),
    codeChallenge: "native-password-recovery",
    redirectUri: PLANLOOP_HUMAN_AUTH_REDIRECT_URI,
    clientId: "planloop-desktop",
    stateHash: hash(challengeId),
    expiresAt,
    maxAttempts: runtime.config.emailOtp.maxAttempts,
    createdAt: now,
  });
  await runtime.sender.send({ to: emailNormalized, otp, expiresAt, purpose: "RECOVERY", actionUrl: `${runtime.config.issuer}/recover?challenge=${encodeURIComponent(challengeId)}` });
  await runtime.persistence.recordAudit?.({ organizationId: runtime.config.organizationId, action: "HUMAN_AUTH_PASSWORD_RECOVERY_OTP_ISSUED", resourceId: challengeId, metadata: { emailHash: hash(emailNormalized), expiresAt: expiresAt.toISOString() } });
  return { challengeId };
}

/** Send the one-time activation challenge after an operator has explicitly
 * bound the email to a User/Membership. Activation never creates a bearer. */
export async function requestNativePasswordActivationOtp(runtime: EmailOtpRuntime, input: { email: string; membershipId?: string }): Promise<{ challengeId: string }> {
  if (!runtime.passwordAuth) throw new CloudDomainError("PASSWORD_AUTH_DISABLED", "password authentication is not configured", 404);
  if (!runtime.persistence.findNativePrincipalsByEmail) throw new CloudDomainError("HUMAN_AUTH_NATIVE_UNAVAILABLE", "native identity persistence is not configured", 503);
  const emailNormalized = normalizeEmail(input.email);
  const principals = (await runtime.persistence.findNativePrincipalsByEmail(emailNormalized, runtime.config.organizationId)).filter(principal => !input.membershipId || principal.membershipId === input.membershipId);
  if (principals.length !== 1 || !principals[0]!.userActive || !principals[0]!.membershipActive) throw new CloudDomainError("HUMAN_AUTH_IDENTITY_NOT_AUTHORIZED", "this email is not authorized for PlanLoop", 403);
  const now = new Date(nowMs(runtime));
  const recent = await runtime.persistence.findLatestChallengeForEmail(emailNormalized);
  if (recent && !recent.consumedAt && now.getTime() - recent.createdAt.getTime() < runtime.config.emailOtp.resendCooldownSeconds * 1_000) throw new CloudDomainError("HUMAN_AUTH_OTP_RATE_LIMITED", "a verification code was recently requested", 429);
  const challengeId = randomUUID();
  const otp = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const expiresAt = new Date(now.getTime() + runtime.config.emailOtp.challengeTtlSeconds * 1_000);
  await runtime.persistence.createChallenge({
    id: challengeId,
    organizationId: runtime.config.organizationId,
    authorityKind: "PLANLOOP_NATIVE",
    purpose: "ACTIVATION",
    identityBindingId: null,
    nativeUserId: principals[0]!.userId,
    nativeMembershipId: principals[0]!.membershipId,
    emailNormalized,
    transactionHash: hash(`${PLANLOOP_PASSWORD_RECOVERY_CHALLENGE_PREFIX}${challengeId}`),
    otpHash: otpHash(runtime, challengeId, emailNormalized, otp),
    codeChallenge: "native-password-activation",
    redirectUri: PLANLOOP_HUMAN_AUTH_REDIRECT_URI,
    clientId: "planloop-desktop",
    stateHash: hash(challengeId),
    expiresAt,
    maxAttempts: runtime.config.emailOtp.maxAttempts,
    createdAt: now,
  });
  try {
    await runtime.sender.send({ to: emailNormalized, otp, expiresAt, purpose: "ACTIVATION", actionUrl: `${runtime.config.issuer}/activate?challenge=${encodeURIComponent(challengeId)}` });
  } catch {
    throw new CloudDomainError("HUMAN_AUTH_EMAIL_DELIVERY_FAILED", "activation email could not be sent", 503);
  }
  await runtime.persistence.recordAudit?.({ organizationId: runtime.config.organizationId, action: "HUMAN_AUTH_PASSWORD_ACTIVATION_OTP_ISSUED", resourceId: challengeId, metadata: { emailHash: hash(emailNormalized), expiresAt: expiresAt.toISOString() } });
  return { challengeId };
}

/** Consume a native recovery OTP and replace only the existing User's
 * PasswordCredential. No authorization code or bearer is minted. */
async function verifyNativePasswordOtp(runtime: EmailOtpRuntime, input: { challengeId: string; otp: string; newPassword: string }, purpose: "ACTIVATION" | "RECOVERY"): Promise<void> {
  if (!runtime.passwordAuth || !("changePassword" in runtime.passwordAuth.store)) throw new CloudDomainError("PASSWORD_AUTH_RECOVERY_UNAVAILABLE", "password recovery is not configured", 503);
  const challenge = await runtime.persistence.findChallenge(input.challengeId);
  const now = new Date(nowMs(runtime));
  if (!challenge || challenge.organizationId !== runtime.config.organizationId || challenge.authorityKind !== "PLANLOOP_NATIVE" || challenge.purpose !== purpose || !challenge.nativeUserId || !challenge.nativeMembershipId || challenge.identityBindingId !== null || challenge.expiresAt <= now || challenge.consumedAt) throw new CloudDomainError("HUMAN_AUTH_OTP_INVALID", "verification code is invalid or expired", 401);
  if (!/^\d{6}$/u.test(input.otp)) throw new CloudDomainError("HUMAN_AUTH_OTP_INVALID", "verification code is invalid or expired", 401);
  const expected = otpHash(runtime, challenge.id, challenge.emailNormalized, input.otp);
  if (expected !== challenge.otpHash || !await runtime.persistence.consumeOtp(challenge.id, expected, now)) throw new CloudDomainError("HUMAN_AUTH_OTP_INVALID", "verification code is invalid or expired", 401);
  if (!runtime.persistence.findNativePrincipal) throw new CloudDomainError("HUMAN_AUTH_NATIVE_UNAVAILABLE", "native identity persistence is not configured", 503);
  const principal = await runtime.persistence.findNativePrincipal({ userId: challenge.nativeUserId, membershipId: challenge.nativeMembershipId, organizationId: runtime.config.organizationId });
  if (!principal || principal.emailNormalized !== challenge.emailNormalized || !principal.userActive || !principal.membershipActive) throw new CloudDomainError("HUMAN_AUTH_IDENTITY_NOT_AUTHORIZED", "native identity is not authorized", 401);
  if (challenge.purpose === "ACTIVATION") {
    await createOrReplacePlanLoopPasswordCredential({ config: runtime.passwordAuth.config, store: runtime.passwordAuth.store as PasswordCredentialLifecycleStore }, { userId: principal.userId, password: input.newPassword });
  } else {
    await resetPlanLoopPassword({ config: runtime.passwordAuth.config, store: runtime.passwordAuth.store as PasswordCredentialLifecycleStore }, { userId: principal.userId, newPassword: input.newPassword });
  }
  await runtime.persistence.recordAudit?.({ organizationId: runtime.config.organizationId, action: challenge.purpose === "ACTIVATION" ? "HUMAN_AUTH_PASSWORD_ACTIVATED" : "HUMAN_AUTH_PASSWORD_RECOVERED", resourceId: challenge.id, metadata: { passwordCredentialReset: challenge.purpose === "RECOVERY", passwordCredentialCreated: challenge.purpose === "ACTIVATION", authorizationCodeIssued: false } });
}

export async function verifyNativePasswordRecoveryOtp(runtime: EmailOtpRuntime, input: { challengeId: string; otp: string; newPassword: string }): Promise<void> {
  return verifyNativePasswordOtp(runtime, input, "RECOVERY");
}

export async function verifyNativePasswordActivationOtp(runtime: EmailOtpRuntime, input: { challengeId: string; otp: string; newPassword: string }): Promise<void> {
  return verifyNativePasswordOtp(runtime, input, "ACTIVATION");
}

export async function verifyEmailOtp(runtime: EmailOtpRuntime, input: { transaction: string; challengeId: string; otp: string }): Promise<{ redirectUrl: string }> {
  const transaction = await decryptTransaction(runtime, input.transaction);
  const challenge = await runtime.persistence.findChallenge(input.challengeId);
  const now = new Date(nowMs(runtime));
  if (!challenge || challenge.transactionHash !== hash(input.transaction) || challenge.consumedAt || challenge.expiresAt.getTime() <= now.getTime()) {
    throw new CloudDomainError("HUMAN_AUTH_OTP_INVALID", "verification code is invalid or expired", 401);
  }
  if (challenge.purpose !== "LOGIN") throw new CloudDomainError("HUMAN_AUTH_OTP_PURPOSE_INVALID", "this verification code is not a login challenge", 401);
  if (!/^\d{6}$/u.test(input.otp)) throw new CloudDomainError("HUMAN_AUTH_OTP_INVALID", "verification code is invalid or expired", 401);
  const expected = otpHash(runtime, challenge.id, challenge.emailNormalized, input.otp);
  if (expected !== challenge.otpHash) {
    await runtime.persistence.recordFailedChallengeAttempt(challenge.id, now);
    throw new CloudDomainError("HUMAN_AUTH_OTP_INVALID", "verification code is invalid or expired", 401);
  }
  if (!await runtime.persistence.consumeOtp(challenge.id, expected, now)) {
    throw new CloudDomainError("HUMAN_AUTH_OTP_INVALID", "verification code is invalid or expired", 401);
  }
  const authorizationCode = randomUUID().replace(/-/gu, "") + randomUUID().replace(/-/gu, "");
  await runtime.persistence.issueAuthorizationCode({
    challengeId: challenge.id,
    authorizationCodeHash: hash(authorizationCode),
    authorizationCodeExpiresAt: new Date(now.getTime() + runtime.config.emailOtp.authorizationCodeTtlSeconds * 1_000),
  });
  await runtime.persistence.recordAudit?.({ organizationId: challenge.organizationId, action: "HUMAN_AUTH_OTP_VERIFIED", resourceId: challenge.id, metadata: { authorizationCodeIssued: true } });
  const redirect = new URL(transaction.redirect_uri);
  redirect.searchParams.set("code", authorizationCode);
  redirect.searchParams.set("state", transaction.state);
  return { redirectUrl: redirect.toString() };
}

function assertTokenRequest(request: HumanTokenRequest, issuer: string): void {
  const desktopClient = request.clientId === "planloop-desktop" && request.redirectUri === "com.planloop.desktop://oauth/callback";
  const adminClient = request.clientId === PLANLOOP_CLOUD_ADMIN_AUTH_CLIENT_ID && request.redirectUri === planLoopCloudAdminRedirectUri(issuer);
  if (request.grantType !== "authorization_code" || (!desktopClient && !adminClient)) throw new CloudDomainError("HUMAN_AUTH_TOKEN_REQUEST_INVALID", "the first-party token contract is invalid", 400);
  if (!request.code || request.code.length > 4_096 || !request.codeVerifier || request.codeVerifier.length > 512 || !request.state) throw new CloudDomainError("HUMAN_AUTH_TOKEN_REQUEST_INVALID", "the first-party token request is invalid", 400);
}

function assertPkce(verifier: string, challenge: string): void {
  const actual = createHash("sha256").update(verifier, "ascii").digest("base64url");
  if (actual !== challenge) throw new CloudDomainError("HUMAN_AUTH_PKCE_INVALID", "first-party OAuth PKCE binding is invalid", 401);
}

export async function completeEmailOtpHumanToken(
  runtime: EmailOtpRuntime,
  request: HumanTokenRequest,
  issueBearer: (identity: HumanIdentityBindingRecord) => Promise<HumanTokenResponse>,
  issueNativeBearer?: (principal: NativeHumanPrincipalRecord) => Promise<HumanTokenResponse>,
): Promise<HumanTokenResponse> {
  assertTokenRequest(request, runtime.config.issuer);
  const now = new Date(nowMs(runtime));
  const challenge = await runtime.persistence.findChallengeByAuthorizationCode?.(hash(request.code));
  if (!challenge || !challenge.authorizationCodeExpiresAt || challenge.authorizationCodeExpiresAt.getTime() <= now.getTime() || challenge.authorizationCodeConsumedAt || challenge.stateHash !== hash(request.state) || challenge.clientId !== request.clientId || challenge.redirectUri !== request.redirectUri) {
    throw new CloudDomainError("HUMAN_AUTH_CODE_INVALID", "authorization code is invalid, expired, or already used", 401);
  }
  assertPkce(request.codeVerifier, challenge.codeChallenge);
  const consumed = await runtime.persistence.consumeAuthorizationCode(challenge.id, now);
  if (!consumed) throw new CloudDomainError("HUMAN_AUTH_CODE_REPLAYED", "authorization code is invalid, expired, or already used", 401);
  if (challenge.authorityKind === "PLANLOOP_NATIVE") {
    if (!challenge.nativeUserId || !challenge.nativeMembershipId || challenge.identityBindingId !== null || !runtime.persistence.findNativePrincipal || !issueNativeBearer) {
      throw new CloudDomainError("HUMAN_AUTH_PRINCIPAL_INVALID", "native human auth challenge principal is invalid", 401);
    }
    const principal = await runtime.persistence.findNativePrincipal({ userId: challenge.nativeUserId, membershipId: challenge.nativeMembershipId, organizationId: runtime.config.organizationId });
    if (!principal || principal.emailNormalized !== challenge.emailNormalized || !principal.userActive || !principal.membershipActive) {
      throw new CloudDomainError("HUMAN_AUTH_IDENTITY_NOT_AUTHORIZED", "native identity is not authorized", 401);
    }
    await runtime.persistence.recordAudit?.({ organizationId: challenge.organizationId, action: "HUMAN_AUTH_TOKEN_ISSUED", resourceId: challenge.id, metadata: { authorizationCodeConsumed: true, authorityKind: "PLANLOOP_NATIVE" } });
    return issueNativeBearer(principal);
  }
  if (challenge.authorityKind !== "EXTERNAL_PROVIDER" || !challenge.identityBindingId || challenge.nativeUserId !== null || challenge.nativeMembershipId !== null) {
    throw new CloudDomainError("HUMAN_AUTH_PRINCIPAL_INVALID", "human auth challenge principal is invalid", 401);
  }
  const bindings = await runtime.persistence.findIdentityBindingsByEmail(challenge.emailNormalized);
  if (bindings.length !== 1 || bindings[0]!.id !== challenge.identityBindingId || bindings[0]!.status !== "ACTIVE" || bindings[0]!.organizationId !== runtime.config.organizationId) {
    throw new CloudDomainError("HUMAN_AUTH_IDENTITY_NOT_AUTHORIZED", "identity binding is not authorized", 401);
  }
  await runtime.persistence.recordAudit?.({ organizationId: challenge.organizationId, action: "HUMAN_AUTH_TOKEN_ISSUED", resourceId: challenge.id, metadata: { authorizationCodeConsumed: true } });
  return issueBearer(bindings[0]!);
}

export function emailOtpProviderMetadata(baseURL: URL, audience = "planloop-desktop"): FirstPartyHumanAuthProviderMetadata {
  const origin = new URL(baseURL.toString());
  return {
    authorizationEndpoint: new URL("/v1/auth/human/authorize", origin).toString(),
    tokenEndpoint: new URL("/v1/auth/human/token", origin).toString(),
    clientId: "planloop-desktop",
    audience,
    redirectUri: "com.planloop.desktop://oauth/callback",
    scopes: ["openid"],
  };
}
