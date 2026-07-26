import type { OwnerSubjectRebindConfig } from "./ownerSubjectRebindService.js";

export interface CloudRuntimeConfig {
  nodeEnv: string;
  databaseUrl: string | null;
  subjectHashSecret: string | null;
  jwksCacheTtlSeconds: number;
  jwksTimeoutMs: number;
  jwksMaxResponseBytes: number;
  ownerSubjectRebind: OwnerSubjectRebindConfig | null;
}

const DEFAULT_JWKS_CACHE_TTL_SECONDS = 300;
const DEFAULT_JWKS_TIMEOUT_MS = 5_000;
const DEFAULT_JWKS_MAX_RESPONSE_BYTES = 1_000_000;

function boundedInteger(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error(`${name} must be a positive integer`);
  return parsed;
}

function requiredEnv(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`${name} is required when OWNER_SUBJECT_REBIND_ENABLED=true`);
  return value;
}

function assertSha256Hex(value: string, name: string): string {
  if (!/^[0-9a-f]{64}$/i.test(value)) throw new Error(`${name} must be a SHA-256 hex digest`);
  return value.toLowerCase();
}

function assertUuid(value: string, name: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new Error(`${name} must be a UUID`);
  }
  return value;
}

function requiredPositiveInteger(value: string, name: string, maximum: number): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > maximum) {
    throw new Error(`${name} must be a positive integer no greater than ${maximum}`);
  }
  return parsed;
}

function loadOwnerSubjectRebindConfig(env: NodeJS.ProcessEnv): OwnerSubjectRebindConfig | null {
  if (env.OWNER_SUBJECT_REBIND_ENABLED !== "true") return null;
  return {
    operationId: assertUuid(requiredEnv(env, "OWNER_SUBJECT_REBIND_OPERATION_ID"), "OWNER_SUBJECT_REBIND_OPERATION_ID"),
    operatorKeySha256: assertSha256Hex(requiredEnv(env, "OWNER_SUBJECT_REBIND_OPERATOR_KEY_SHA256"), "OWNER_SUBJECT_REBIND_OPERATOR_KEY_SHA256"),
    targetOrganizationSlug: requiredEnv(env, "OWNER_SUBJECT_REBIND_TARGET_ORGANIZATION_SLUG").trim().toLowerCase(),
    targetWorkspaceSlug: requiredEnv(env, "OWNER_SUBJECT_REBIND_TARGET_WORKSPACE_SLUG").trim(),
    reservationTtlSeconds: requiredPositiveInteger(requiredEnv(env, "OWNER_SUBJECT_REBIND_RESERVATION_TTL_SECONDS"), "OWNER_SUBJECT_REBIND_RESERVATION_TTL_SECONDS", 900),
  };
}

export function loadRuntimeConfig(env: NodeJS.ProcessEnv = process.env): CloudRuntimeConfig {
  const nodeEnv = env.NODE_ENV ?? "development";
  const databaseUrl = env.DATABASE_URL ?? null;
  const subjectHashSecret = env.SUBJECT_HASH_SECRET_V1 ?? null;

  if (nodeEnv !== "test" && !databaseUrl) {
    throw new Error("DATABASE_URL is required outside test");
  }
  if (nodeEnv !== "test" && !subjectHashSecret) {
    throw new Error("SUBJECT_HASH_SECRET_V1 is required outside test");
  }
  if (subjectHashSecret && Buffer.byteLength(subjectHashSecret, "utf8") < 32) {
    throw new Error("SUBJECT_HASH_SECRET_V1 must contain at least 256 bits");
  }

  return {
    nodeEnv,
    databaseUrl,
    subjectHashSecret,
    jwksCacheTtlSeconds: boundedInteger(env.JWKS_CACHE_TTL_SECONDS, DEFAULT_JWKS_CACHE_TTL_SECONDS, "JWKS_CACHE_TTL_SECONDS"),
    jwksTimeoutMs: boundedInteger(env.JWKS_TIMEOUT_MS, DEFAULT_JWKS_TIMEOUT_MS, "JWKS_TIMEOUT_MS"),
    jwksMaxResponseBytes: boundedInteger(env.JWKS_MAX_RESPONSE_BYTES, DEFAULT_JWKS_MAX_RESPONSE_BYTES, "JWKS_MAX_RESPONSE_BYTES"),
    ownerSubjectRebind: loadOwnerSubjectRebindConfig(env),
  };
}
