import type { OwnerSubjectReadbackConfig, OwnerSubjectRebindConfig } from "./ownerSubjectRebindService.js";

export interface CloudRuntimeConfig {
  nodeEnv: string;
  databaseUrl: string | null;
  subjectHashSecret: string | null;
  internalBetaRecoveryHeaderFile: string | null;
  jwksCacheTtlSeconds: number;
  jwksTimeoutMs: number;
  jwksMaxResponseBytes: number;
  ownerSubjectRebind: OwnerSubjectRebindConfig | null;
  ownerSubjectReadback: OwnerSubjectReadbackConfig | null;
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

function requiredEnv(env: NodeJS.ProcessEnv, name: string, gate = "OWNER_SUBJECT_REBIND_ENABLED"): string {
  const value = env[name];
  if (!value) throw new Error(`${name} is required when ${gate}=true`);
  return value;
}

function loadOwnerSubjectReadbackConfig(env: NodeJS.ProcessEnv): OwnerSubjectReadbackConfig | null {
  if (env.OWNER_SUBJECT_REBIND_READBACK_ENABLED !== "true") return null;
  const gate = "OWNER_SUBJECT_REBIND_READBACK_ENABLED";
  return {
    operationId: assertUuid(requiredEnv(env, "OWNER_SUBJECT_REBIND_READBACK_OPERATION_ID", gate), "OWNER_SUBJECT_REBIND_READBACK_OPERATION_ID"),
    operatorKeySha256: assertSha256Hex(requiredEnv(env, "OWNER_SUBJECT_REBIND_READBACK_OPERATOR_KEY_SHA256", gate), "OWNER_SUBJECT_REBIND_READBACK_OPERATOR_KEY_SHA256"),
  };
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

function loadOwnerSubjectRebindConfig(env: NodeJS.ProcessEnv): OwnerSubjectRebindConfig | null {
  if (env.OWNER_SUBJECT_REBIND_ENABLED !== "true") return null;
  return {
    operationId: assertUuid(requiredEnv(env, "OWNER_SUBJECT_REBIND_OPERATION_ID"), "OWNER_SUBJECT_REBIND_OPERATION_ID"),
    operatorKeySha256: assertSha256Hex(requiredEnv(env, "OWNER_SUBJECT_REBIND_OPERATOR_KEY_SHA256"), "OWNER_SUBJECT_REBIND_OPERATOR_KEY_SHA256"),
    targetUserId: assertUuid(requiredEnv(env, "OWNER_SUBJECT_REBIND_TARGET_USER_ID"), "OWNER_SUBJECT_REBIND_TARGET_USER_ID"),
    targetWorkspaceId: assertUuid(requiredEnv(env, "OWNER_SUBJECT_REBIND_TARGET_WORKSPACE_ID"), "OWNER_SUBJECT_REBIND_TARGET_WORKSPACE_ID"),
    expectedHashDigest: assertSha256Hex(requiredEnv(env, "OWNER_SUBJECT_REBIND_EXPECTED_HASH_DIGEST"), "OWNER_SUBJECT_REBIND_EXPECTED_HASH_DIGEST"),
  };
}

export function loadRuntimeConfig(env: NodeJS.ProcessEnv = process.env): CloudRuntimeConfig {
  const nodeEnv = env.NODE_ENV ?? "development";
  const databaseUrl = env.DATABASE_URL ?? null;
  const subjectHashSecret = env.SUBJECT_HASH_SECRET_V1 ?? null;
  const internalBetaRecoveryHeaderFile = env.PLANLOOP_INTERNAL_BETA_RECOVERY_HEADER_FILE?.trim() || null;

  if (nodeEnv !== "test" && !databaseUrl) {
    throw new Error("DATABASE_URL is required outside test");
  }
  if (nodeEnv !== "test" && !subjectHashSecret) {
    throw new Error("SUBJECT_HASH_SECRET_V1 is required outside test");
  }
  if (subjectHashSecret && Buffer.byteLength(subjectHashSecret, "utf8") < 32) {
    throw new Error("SUBJECT_HASH_SECRET_V1 must contain at least 256 bits");
  }
  if (nodeEnv === "production" && internalBetaRecoveryHeaderFile) {
    throw new Error("internal beta recovery header is forbidden in production");
  }

  return {
    nodeEnv,
    databaseUrl,
    subjectHashSecret,
    internalBetaRecoveryHeaderFile,
    jwksCacheTtlSeconds: boundedInteger(env.JWKS_CACHE_TTL_SECONDS, DEFAULT_JWKS_CACHE_TTL_SECONDS, "JWKS_CACHE_TTL_SECONDS"),
    jwksTimeoutMs: boundedInteger(env.JWKS_TIMEOUT_MS, DEFAULT_JWKS_TIMEOUT_MS, "JWKS_TIMEOUT_MS"),
    jwksMaxResponseBytes: boundedInteger(env.JWKS_MAX_RESPONSE_BYTES, DEFAULT_JWKS_MAX_RESPONSE_BYTES, "JWKS_MAX_RESPONSE_BYTES"),
    ownerSubjectRebind: loadOwnerSubjectRebindConfig(env),
    ownerSubjectReadback: loadOwnerSubjectReadbackConfig(env),
  };
}
