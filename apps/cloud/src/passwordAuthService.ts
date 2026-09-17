import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { CloudDomainError } from "./errors.js";
const PASSWORD_HASH_VERSION = "scrypt-v1" as const;
const SCRYPT_N = 16_384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEY_LENGTH = 32;
const SCRYPT_MAXMEM = 32 * 1024 * 1024;
const PASSWORD_MIN_LENGTH = 12;
const PASSWORD_MAX_BYTES = 512;

function deriveScrypt(password: string, salt: Uint8Array): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(password, salt, SCRYPT_KEY_LENGTH, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, maxmem: SCRYPT_MAXMEM }, (error, derived) => {
      if (error) reject(error);
      else resolve(derived as Buffer);
    });
  });
}

export interface PasswordCredentialRecord {
  userId: string;
  passwordHash: string;
  failedAttempts: number;
  lockedUntil: number | null;
  mustChangePassword: boolean;
  active: boolean;
  passwordChangedAt: number | null;
}

export interface PasswordCredentialStore {
  findByUserId(userId: string): Promise<PasswordCredentialRecord | null>;
  recordFailure(input: { userId: string; now: number; maxAttempts: number; lockSeconds: number }): Promise<PasswordCredentialRecord>;
  recordSuccessfulLogin(input: { userId: string; now: number }): Promise<PasswordCredentialRecord>;
}

/**
 * Lifecycle operations are deliberately narrower than a generic credential
 * CRUD surface. They are used by the bounded activation/recovery and change
 * flows only; callers still have to establish the corresponding PlanLoop
 * identity or verified OTP transaction before invoking them.
 */
export interface PasswordCredentialLifecycleStore extends PasswordCredentialStore {
  createOrReplace(input: { userId: string; passwordHash: string; mustChangePassword: boolean; now: number }): Promise<PasswordCredentialRecord>;
  changePassword(input: { userId: string; passwordHash: string; now: number }): Promise<PasswordCredentialRecord>;
}

export interface PasswordAuthConfig {
  enabled: true;
  maxAttempts?: number;
  lockSeconds?: number;
}

export interface PasswordAuthRuntime {
  config: PasswordAuthConfig;
  store: PasswordCredentialStore;
}

/** Verify a primary password factor for an already-resolved PlanLoop user.
 * Identity lookup and authorization-code issuance remain owned by the human
 * auth broker; this helper only applies the bounded credential policy. */
export async function authenticatePlanLoopPassword(
  runtime: PasswordAuthRuntime,
  input: { userId: string; password: string; now?: number },
): Promise<PasswordCredentialRecord> {
  const userId = assertUserId(input.userId);
  const password = validatePasswordInput(input.password);
  const now = input.now ?? Date.now();
  const credential = await runtime.store.findByUserId(userId);
  const locked = credential?.lockedUntil !== null && credential?.lockedUntil !== undefined && credential.lockedUntil > now;
  const valid = Boolean(credential?.active && !locked && await verifyPlanLoopPassword(password, credential.passwordHash));
  if (!credential || !valid) {
    let failureLocked = false;
    if (credential?.active && !locked) {
      const failed = await runtime.store.recordFailure({
        userId,
        now,
        maxAttempts: passwordAuthMaxAttempts(runtime.config),
        lockSeconds: passwordAuthLockSeconds(runtime.config),
      });
      failureLocked = failed.lockedUntil !== null && failed.lockedUntil !== undefined && failed.lockedUntil > now;
    }
    throw new CloudDomainError(locked || failureLocked ? "PASSWORD_AUTH_LOCKED" : "PASSWORD_AUTH_INVALID", "email or password was not accepted", 401);
  }
  return runtime.store.recordSuccessfulLogin({ userId, now });
}

export interface PasswordCredentialLifecycleRuntime {
  config: PasswordAuthConfig;
  store: PasswordCredentialLifecycleStore;
}

function boundedPositive(value: number | undefined, fallback: number, name: string, maximum: number): number {
  const result = value ?? fallback;
  if (!Number.isSafeInteger(result) || result < 1 || result > maximum) {
    throw new CloudDomainError("PASSWORD_AUTH_CONFIGURATION_INVALID", `${name} is outside its bounded range`, 500);
  }
  return result;
}

export function passwordAuthMaxAttempts(config: PasswordAuthConfig): number {
  return boundedPositive(config.maxAttempts, 5, "maxAttempts", 20);
}

export function passwordAuthLockSeconds(config: PasswordAuthConfig): number {
  return boundedPositive(config.lockSeconds, 900, "lockSeconds", 86_400);
}

export function validatePasswordInput(password: unknown): string {
  if (typeof password !== "string" || Buffer.byteLength(password, "utf8") < PASSWORD_MIN_LENGTH || Buffer.byteLength(password, "utf8") > PASSWORD_MAX_BYTES || /[\u0000-\u001f\u007f]/u.test(password)) {
    throw new CloudDomainError("PASSWORD_AUTH_INPUT_INVALID", "password does not meet the bounded credential policy", 400);
  }
  return password;
}

function encode(value: Uint8Array): string {
  return Buffer.from(value).toString("base64url");
}

function decode(value: string): Buffer {
  return Buffer.from(value, "base64url");
}

/** Versioned scrypt format; the raw password and salt never leave this module. */
export async function hashPlanLoopPassword(passwordInput: unknown): Promise<string> {
  const password = validatePasswordInput(passwordInput);
  const salt = randomBytes(16);
  const derived = await deriveScrypt(password, salt);
  return `${PASSWORD_HASH_VERSION}$N=${SCRYPT_N},r=${SCRYPT_R},p=${SCRYPT_P}$${encode(salt)}$${encode(derived)}`;
}

function parseHash(encoded: string): { salt: Buffer; expected: Buffer } | null {
  const parts = encoded.split("$");
  if (parts.length !== 4 || parts[0] !== PASSWORD_HASH_VERSION || parts[1] !== `N=${SCRYPT_N},r=${SCRYPT_R},p=${SCRYPT_P}`) return null;
  const salt = decode(parts[2] ?? "");
  const expected = decode(parts[3] ?? "");
  if (salt.length !== 16 || expected.length !== SCRYPT_KEY_LENGTH) return null;
  return { salt, expected };
}

export async function verifyPlanLoopPassword(passwordInput: unknown, encoded: string): Promise<boolean> {
  let password: string;
  try {
    password = validatePasswordInput(passwordInput);
  } catch {
    return false;
  }
  const parsed = parseHash(encoded);
  if (!parsed) return false;
  const derived = await deriveScrypt(password, parsed.salt);
  return derived.length === parsed.expected.length && timingSafeEqual(derived, parsed.expected);
}

function assertUserId(userId: unknown): string {
  if (typeof userId !== "string" || userId.trim().length === 0 || Buffer.byteLength(userId, "utf8") > 128 || /[\u0000-\u001f\u007f]/u.test(userId)) {
    throw new CloudDomainError("PASSWORD_AUTH_USER_INVALID", "password credential user binding is invalid", 400);
  }
  return userId;
}

/** Create or replace exactly one credential for an already-authorized User. */
export async function createOrReplacePlanLoopPasswordCredential(
  runtime: PasswordCredentialLifecycleRuntime,
  input: { userId: string; password: string; mustChangePassword?: boolean },
): Promise<PasswordCredentialRecord> {
  const userId = assertUserId(input.userId);
  const passwordHash = await hashPlanLoopPassword(input.password);
  return runtime.store.createOrReplace({ userId, passwordHash, mustChangePassword: input.mustChangePassword ?? false, now: Date.now() });
}

/** Change an existing password after the caller has verified the old factor. */
export async function changePlanLoopPassword(
  runtime: PasswordCredentialLifecycleRuntime,
  input: { userId: string; currentPassword: string; newPassword: string },
): Promise<PasswordCredentialRecord> {
  const userId = assertUserId(input.userId);
  const current = await runtime.store.findByUserId(userId);
  const now = Date.now();
  const locked = current?.lockedUntil !== null && current?.lockedUntil !== undefined && current.lockedUntil > now;
  if (!current || !current.active || locked || !await verifyPlanLoopPassword(input.currentPassword, current.passwordHash)) {
    throw new CloudDomainError(locked ? "PASSWORD_AUTH_LOCKED" : "PASSWORD_AUTH_INVALID", "current password was not accepted", 401);
  }
  const passwordHash = await hashPlanLoopPassword(input.newPassword);
  return runtime.store.changePassword({ userId, passwordHash, now });
}

/** Reset a native credential after the caller has completed a verified
 * recovery/activation challenge. This is intentionally narrower than CRUD:
 * it only targets the already-resolved User and always clears lockout state. */
export async function resetPlanLoopPassword(
  runtime: PasswordCredentialLifecycleRuntime,
  input: { userId: string; newPassword: string },
): Promise<PasswordCredentialRecord> {
  const userId = assertUserId(input.userId);
  const passwordHash = await hashPlanLoopPassword(input.newPassword);
  return runtime.store.changePassword({ userId, passwordHash, now: Date.now() });
}

export class InMemoryPasswordCredentialStore implements PasswordCredentialStore {
  protected readonly records: Map<string, PasswordCredentialRecord>;

  constructor(records: ReadonlyMap<string, PasswordCredentialRecord> | Record<string, PasswordCredentialRecord> = {}) {
    this.records = records instanceof Map ? new Map(records) : new Map(Object.entries(records));
  }

  async findByUserId(userId: string): Promise<PasswordCredentialRecord | null> {
    const record = this.records.get(userId);
    return record ? { ...record } : null;
  }

  async recordFailure(input: Parameters<PasswordCredentialStore["recordFailure"]>[0]): Promise<PasswordCredentialRecord> {
    const record = this.records.get(input.userId);
    if (!record) throw new CloudDomainError("PASSWORD_AUTH_INVALID", "email or password was not accepted", 401);
    if (record.lockedUntil !== null && record.lockedUntil <= input.now) {
      record.failedAttempts = 0;
      record.lockedUntil = null;
    }
    record.failedAttempts += 1;
    if (record.failedAttempts >= input.maxAttempts) record.lockedUntil = input.now + input.lockSeconds * 1_000;
    return { ...record };
  }

  async recordSuccessfulLogin(input: Parameters<PasswordCredentialStore["recordSuccessfulLogin"]>[0]): Promise<PasswordCredentialRecord> {
    const record = this.records.get(input.userId);
    if (!record) throw new CloudDomainError("PASSWORD_AUTH_INVALID", "email or password was not accepted", 401);
    record.failedAttempts = 0;
    record.lockedUntil = null;
    return { ...record };
  }
}

export class InMemoryPasswordCredentialLifecycleStore extends InMemoryPasswordCredentialStore implements PasswordCredentialLifecycleStore {
  async createOrReplace(input: Parameters<PasswordCredentialLifecycleStore["createOrReplace"]>[0]): Promise<PasswordCredentialRecord> {
    const record: PasswordCredentialRecord = {
      userId: input.userId,
      passwordHash: input.passwordHash,
      failedAttempts: 0,
      lockedUntil: null,
      mustChangePassword: input.mustChangePassword,
      active: true,
      passwordChangedAt: input.now,
    };
    // The deterministic lifecycle fake keeps mutation confined to this
    // bounded test adapter rather than exposing a generic CRUD API.
    this.seed(record);
    return { ...record };
  }

  async changePassword(input: Parameters<PasswordCredentialLifecycleStore["changePassword"]>[0]): Promise<PasswordCredentialRecord> {
    const current = await this.findByUserId(input.userId);
    if (!current) throw new CloudDomainError("PASSWORD_AUTH_INVALID", "password credential was not found", 404);
    const record: PasswordCredentialRecord = { ...current, passwordHash: input.passwordHash, failedAttempts: 0, lockedUntil: null, mustChangePassword: false, passwordChangedAt: input.now };
    this.seed(record);
    return { ...record };
  }

  /** Test-only bounded seed hook; production stores do not expose it. */
  private seed(record: PasswordCredentialRecord): void {
    this.records.set(record.userId, record);
  }
}
