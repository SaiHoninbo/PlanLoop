export interface CloudRuntimeConfig {
  nodeEnv: string;
  databaseUrl: string | null;
  subjectHashSecret: string | null;
  jwksCacheTtlSeconds: number;
  jwksTimeoutMs: number;
  jwksMaxResponseBytes: number;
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
  };
}
