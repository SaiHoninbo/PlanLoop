import { createHash } from "node:crypto";

const SOURCE_REVISION_PATTERN = /^[0-9a-f]{40}$/iu;
const SAFE_DATABASE_NAME_PATTERN = /^[A-Za-z0-9_.$-]{1,256}$/u;
const SAFE_SCHEMA_NAME_PATTERN = /^[A-Za-z0-9_.$-]{1,256}$/u;

export const RUNTIME_PROVENANCE_SCHEMA_VERSION = 1 as const;
export const DATABASE_OBSERVATION_METHOD = "POSTGRES_SYSTEM_IDENTIFIER_V1" as const;
const DATABASE_OBSERVATION_VERSION = "planloop-db-observation-v1" as const;
const DEPLOYMENT_IDENTITY_VERSION = "planloop-deployment-identity-v1" as const;
const MAX_POSTGRES_SYSTEM_IDENTIFIER = 18_446_744_073_709_551_615n;

export type RuntimeProvenanceStatus = "PROVEN" | "NOT_PROVEN";
export type RuntimeProviderDiscoveryMode = "PRISMA_PROVIDER_STORE" | "ACCOUNT_AUTH" | "NOT_PROVEN";

export interface RuntimeDatabaseIdentity {
  databaseName: string;
  schemaName: string;
}

export interface RuntimeProvenanceSnapshot {
  schemaVersion: typeof RUNTIME_PROVENANCE_SCHEMA_VERSION;
  service: "planloop-cloud";
  sourceRevision: string | null;
  sourceRevisionStatus: RuntimeProvenanceStatus;
  runtimeEnvironment: string | null;
  runtimeEnvironmentStatus: RuntimeProvenanceStatus;
  databaseBindingFingerprint: string | null;
  databaseBindingStatus: RuntimeProvenanceStatus;
  databaseObservationFingerprint: string | null;
  databaseObservationStatus: RuntimeProvenanceStatus;
  databaseObservationMethod: typeof DATABASE_OBSERVATION_METHOD;
  providerDiscoveryMode: RuntimeProviderDiscoveryMode;
  accountAuthComposed: boolean;
  deploymentIdentityDigest?: string | null;
}

export interface RuntimeProvenanceReader {
  read(): Promise<RuntimeProvenanceSnapshot>;
}

export interface RuntimeProvenanceReaderOptions {
  /** Must come from immutable build/platform metadata, never from a request. */
  sourceRevision?: string | null;
  runtimeEnvironment?: string | null;
  databaseUrl?: string | null;
  readDatabaseIdentity?: () => Promise<RuntimeDatabaseIdentity>;
  /** Reads only PostgreSQL's cluster system identifier; failures are NOT_PROVEN. */
  readDatabaseSystemIdentifier?: () => Promise<unknown>;
  providerDiscoveryMode?: RuntimeProviderDiscoveryMode;
  accountAuthComposed: boolean;
  deploymentIdentityDigest?: string | null;
}

/**
 * Accept only platform-provided deployment metadata. Generic user-configured
 * PLANLOOP_* or SOURCE_REVISION variables are deliberately ignored because a
 * manually configurable runtime SHA is not authoritative evidence.
 */
export function resolvePlatformSourceRevision(env: NodeJS.ProcessEnv = process.env): string | null {
  for (const name of ["ZEABUR_GIT_COMMIT_SHA", "ZEABUR_COMMIT_SHA"]) {
    const candidate = env[name]?.trim() ?? "";
    if (SOURCE_REVISION_PATTERN.test(candidate)) return candidate.toLowerCase();
  }
  return null;
}

export function normalizeSourceRevision(value: string | null | undefined): string | null {
  const candidate = value?.trim() ?? "";
  return SOURCE_REVISION_PATTERN.test(candidate) ? candidate.toLowerCase() : null;
}

function normalizeRuntimeEnvironment(value: string | null | undefined): string | null {
  const candidate = value?.trim() ?? "";
  if (!candidate || candidate.length > 64 || !/^[A-Za-z0-9._-]+$/u.test(candidate)) return null;
  return candidate;
}

function normalizeDatabaseIdentity(identity: RuntimeDatabaseIdentity | null | undefined): RuntimeDatabaseIdentity | null {
  if (!identity || !SAFE_DATABASE_NAME_PATTERN.test(identity.databaseName) || !SAFE_SCHEMA_NAME_PATTERN.test(identity.schemaName)) return null;
  return { databaseName: identity.databaseName, schemaName: identity.schemaName };
}

/** Produces a credential-free connection identity for hashing. */
export function canonicalDatabaseConnectionIdentity(databaseUrl: string | null | undefined): string | null {
  if (!databaseUrl) return null;
  try {
    const url = new URL(databaseUrl);
    if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") return null;
    const databaseName = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
    if (!databaseName || databaseName.length > 256 || !SAFE_DATABASE_NAME_PATTERN.test(databaseName)) return null;
    const host = url.hostname.toLowerCase();
    if (!host || host.length > 256) return null;
    const port = url.port || "5432";
    return `${url.protocol}//${host}:${port}/${databaseName}`;
  } catch {
    return null;
  }
}

/** Hash only safe connection identity plus actual DB/schema readback. */
export function computeDatabaseBindingFingerprint(
  databaseUrl: string | null | undefined,
  identity: RuntimeDatabaseIdentity | null | undefined,
): string | null {
  const connection = canonicalDatabaseConnectionIdentity(databaseUrl);
  const normalizedIdentity = normalizeDatabaseIdentity(identity);
  if (!connection || !normalizedIdentity) return null;
  const canonicalTuple = JSON.stringify({
    connection,
    databaseName: normalizedIdentity.databaseName,
    schemaName: normalizedIdentity.schemaName,
  });
  return `sha256:${createHash("sha256").update(canonicalTuple, "utf8").digest("hex")}`;
}

function normalizePostgresSystemIdentifier(value: unknown): string | null {
  let candidate: bigint;
  if (typeof value === "bigint") {
    candidate = value;
  } else if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0) return null;
    candidate = BigInt(value);
  } else if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^\d{1,20}$/u.test(trimmed)) return null;
    try {
      candidate = BigInt(trimmed);
    } catch {
      return null;
    }
  } else {
    return null;
  }
  if (candidate < 0n || candidate > MAX_POSTGRES_SYSTEM_IDENTIFIER) return null;
  return candidate.toString(10);
}

/**
 * Produces a database-observable identity that an authorized PostgreSQL
 * operator can independently recompute without DATABASE_URL or platform
 * metadata. The versioned JSON tuple is delimiter-safe and length-bounded by
 * the existing database/schema normalization.
 */
export function computeDatabaseObservationFingerprint(
  systemIdentifier: unknown,
  identity: RuntimeDatabaseIdentity | null | undefined,
): string | null {
  const normalizedSystemIdentifier = normalizePostgresSystemIdentifier(systemIdentifier);
  const normalizedIdentity = normalizeDatabaseIdentity(identity);
  if (!normalizedSystemIdentifier || !normalizedIdentity) return null;
  const canonicalTuple = JSON.stringify({
    version: DATABASE_OBSERVATION_VERSION,
    systemIdentifier: normalizedSystemIdentifier,
    databaseName: normalizedIdentity.databaseName,
    schemaName: normalizedIdentity.schemaName,
  });
  return `sha256:${createHash("sha256").update(canonicalTuple, "utf8").digest("hex")}`;
}

function normalizeDigest(value: string | null | undefined): string | null {
  const candidate = (value?.trim() ?? "").replace(/^sha256:/iu, "");
  return /^[a-f0-9]{64}$/iu.test(candidate) ? `sha256:${candidate.toLowerCase()}` : null;
}

/**
 * Produces a credential-free deployment identity from immutable platform
 * metadata and the normalized runtime environment. Missing or invalid
 * inputs remain NOT_PROVEN instead of being replaced with a guessed value.
 */
export function computeDeploymentIdentityDigest(
  sourceRevision: string | null | undefined,
  runtimeEnvironment: string | null | undefined,
): string | null {
  const normalizedRevision = normalizeSourceRevision(sourceRevision);
  const normalizedEnvironment = normalizeRuntimeEnvironment(runtimeEnvironment);
  if (!normalizedRevision || !normalizedEnvironment) return null;
  const canonicalTuple = JSON.stringify({
    version: DEPLOYMENT_IDENTITY_VERSION,
    sourceRevision: normalizedRevision,
    runtimeEnvironment: normalizedEnvironment,
  });
  return `sha256:${createHash("sha256").update(canonicalTuple, "utf8").digest("hex")}`;
}

function baseSnapshot(options: RuntimeProvenanceReaderOptions): RuntimeProvenanceSnapshot {
  const sourceRevision = normalizeSourceRevision(options.sourceRevision);
  const runtimeEnvironment = normalizeRuntimeEnvironment(options.runtimeEnvironment);
  return {
    schemaVersion: RUNTIME_PROVENANCE_SCHEMA_VERSION,
    service: "planloop-cloud",
    sourceRevision,
    sourceRevisionStatus: sourceRevision ? "PROVEN" : "NOT_PROVEN",
    runtimeEnvironment,
    runtimeEnvironmentStatus: runtimeEnvironment ? "PROVEN" : "NOT_PROVEN",
    databaseBindingFingerprint: null,
    databaseBindingStatus: "NOT_PROVEN",
    databaseObservationFingerprint: null,
    databaseObservationStatus: "NOT_PROVEN",
    databaseObservationMethod: DATABASE_OBSERVATION_METHOD,
    providerDiscoveryMode: options.providerDiscoveryMode ?? "NOT_PROVEN",
    accountAuthComposed: options.accountAuthComposed,
    deploymentIdentityDigest: normalizeDigest(options.deploymentIdentityDigest),
  };
}

export function createRuntimeProvenanceReader(options: RuntimeProvenanceReaderOptions): RuntimeProvenanceReader {
  return {
    async read(): Promise<RuntimeProvenanceSnapshot> {
      const snapshot = baseSnapshot(options);
      let identity: RuntimeDatabaseIdentity | null = null;
      if (options.readDatabaseIdentity) {
        try {
          identity = await options.readDatabaseIdentity();
        } catch {
          // Database metadata failures intentionally become NOT_PROVEN and
          // never expose connection errors or credential-bearing strings.
        }
      }

      const result = { ...snapshot };
      if (options.databaseUrl && identity) {
        const fingerprint = computeDatabaseBindingFingerprint(options.databaseUrl, identity);
        if (fingerprint) {
          result.databaseBindingFingerprint = fingerprint;
          result.databaseBindingStatus = "PROVEN";
        }
      }
      if (options.readDatabaseSystemIdentifier && identity) {
        try {
          const observationFingerprint = computeDatabaseObservationFingerprint(
            await options.readDatabaseSystemIdentifier(),
            identity,
          );
          if (observationFingerprint) {
            result.databaseObservationFingerprint = observationFingerprint;
            result.databaseObservationStatus = "PROVEN";
          }
        } catch {
          // Permission, query, and driver-shape failures remain NOT_PROVEN.
        }
      }
      return result;
    },
  };
}

export function createUnavailableRuntimeProvenanceReader(
  options: Pick<RuntimeProvenanceReaderOptions, "providerDiscoveryMode" | "accountAuthComposed">,
): RuntimeProvenanceReader {
  return createRuntimeProvenanceReader({ ...options });
}
