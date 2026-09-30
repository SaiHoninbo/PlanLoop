import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { decodeJwt, decodeProtectedHeader, importJWK, jwtVerify, type JWK } from "jose";
import { Prisma, PrismaClient } from "@prisma/client";
import { assertProviderBindingShape, normalizeIssuer } from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import { JwksResolver } from "./jwksResolver.js";
import { deriveSubjectHash } from "./subjectIdentity.js";
import { DESKTOP_PROVIDER_REDIRECT_URI, DESKTOP_PROVIDER_PKCE_METHOD } from "./providerBindingReconciliationService.js";

export const PLATFORM_BOOTSTRAP_KEY = "PLANLOOP_PLATFORM_AUTHORITY_GENESIS_V1";
const ASYMMETRIC_BOOTSTRAP_ALGORITHMS = new Set(["RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512", "EdDSA"]);
const BOOTSTRAP_ID_TOKEN_IAT_SKEW_SECONDS = 300;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

export interface PlatformBootstrapTrustRoot {
  normalizedIssuer: string;
  canonicalAudience: string;
  resolutionMode: "ISSUER_AUDIENCE_UNIQUE" | "ISSUER_AUDIENCE_TENANT_CLAIM";
  tenantClaimName: string | null;
  canonicalTenantClaimValue: string | null;
  jwksUri: string;
  allowedAlgorithms: readonly string[];
  authorizationEndpoint: string;
  tokenEndpoint: string;
  oauthClientId: string;
  oauthScopes: readonly string[];
  pkceMethod: string;
  redirectUri: string;
}

export interface PlatformBootstrapConfig {
  enabled: true;
  operationId: string;
  /**
   * Operator bootstrap authority is optional for the normal first-user core.
   * When omitted, every operator bearer/OIDC entrypoint remains fail-closed;
   * the first-user coordinator can still use the existing first-party provider
   * metadata and the canonical graph writer.
   */
  operatorKeySha256?: string;
  trustRoot?: PlatformBootstrapTrustRoot;
  /**
   * Optional normal-user first-run orchestration.  The graph writer remains
   * the same serializable platform bootstrap writer; this only supplies the
   * canonical, pre-authorized target for a validated first-party identity.
   * It is disabled unless explicitly configured.
   */
  firstUser?: PlatformBootstrapFirstUserConfig;
}

export interface PlatformBootstrapFirstUserConfig {
  enabled: true;
  organizationId: string;
  organizationSlug: string;
  organizationDisplayName: string;
  workspaceSlug: string;
  workspaceDisplayName: string;
  /**
   * Optional, explicitly enabled preservation-first claim of one existing
   * workspace_owner membership.  This is deliberately separate from the
   * empty-platform writer above: enabling it requires an exact operation and
   * immutable target IDs, and the claim coordinator still validates every
   * target inside one transaction before it writes.
   */
  claim?: PlatformBootstrapFirstUserClaimConfig;
}

export interface PlatformBootstrapFirstUserClaimConfig {
  enabled: true;
  operationId: string;
  organizationId: string;
  workspaceId: string;
  membershipId: string;
  legacyUserId: string;
  repositoryId: string;
}

export interface PlatformBootstrapRequest {
  operationId: string;
  organizationSlug: string;
  organizationDisplayName: string;
  workspaceSlug: string;
  workspaceDisplayName: string;
}

export interface PlatformBootstrapReadback {
  created: boolean;
  guardId: string;
  operationId: string;
  organizationId: string;
  workspaceId: string;
  providerId: string;
  userId: string;
  membershipId: string;
  requestDigest: string;
  resultDigest: string;
  auditDigest: string;
  status: "CONSUMED";
  createdAt: string;
  consumedAt: string;
}

export interface PlatformBootstrapRuntime {
  config: PlatformBootstrapConfig;
  prisma: PrismaClient;
  jwks: JwksResolver;
  subjectHashSecret: string;
}

export interface PlatformBootstrapOperatorConfig {
  operatorKeySha256: string;
  trustRoot: PlatformBootstrapTrustRoot;
}

export function requirePlatformBootstrapOperatorConfig(config: PlatformBootstrapConfig): PlatformBootstrapOperatorConfig {
  if (!config.operatorKeySha256 || !config.trustRoot) {
    throw new CloudDomainError("PLATFORM_BOOTSTRAP_OPERATOR_DISABLED", "platform bootstrap operator authority is disabled", 404);
  }
  return { operatorKeySha256: config.operatorKeySha256, trustRoot: config.trustRoot };
}

export interface BootstrapIdentity {
  subject: string;
  normalizedIssuer: string;
  tenantClaimValue: string | null;
}

/**
 * Narrow identity returned by the existing bootstrap trust root.  This is
 * intentionally separate from a persisted provider identity: it is only used
 * by the one-time operator reconciliation path before the first provider row
 * exists.  The caller must still enforce its operation id and operator key.
 */
export interface PlatformBootstrapOperatorIdentity {
  subject: string;
  normalizedIssuer: string;
  tenantClaimValue: string | null;
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function digest(value: unknown): string {
  return sha256(stableJson(value));
}

function operatorKeyMatches(value: string, expectedHexDigest: string): boolean {
  const actual = Buffer.from(sha256(value), "hex");
  const expected = Buffer.from(expectedHexDigest, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function assertBootstrapInput(input: PlatformBootstrapRequest): void {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.operationId)) {
    throw new CloudDomainError("OPERATOR_OPERATION_ID_INVALID", "bootstrap operation id is invalid", 403);
  }
  for (const [name, value, max] of [
    ["organizationSlug", input.organizationSlug, 64],
    ["workspaceSlug", input.workspaceSlug, 64],
    ["organizationDisplayName", input.organizationDisplayName, 256],
    ["workspaceDisplayName", input.workspaceDisplayName, 256],
  ] as const) {
    if (!value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) {
      throw new CloudDomainError("INVALID_REQUEST", `${name} is invalid`, 400);
    }
  }
  for (const [name, value] of [["organizationSlug", input.organizationSlug], ["workspaceSlug", input.workspaceSlug]] as const) {
    if (!/^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$/.test(value.trim().toLowerCase())) {
      throw new CloudDomainError("INVALID_REQUEST", `${name} is invalid`, 400);
    }
  }
}

function assertFirstUserConfig(config: PlatformBootstrapFirstUserConfig): void {
  if (!config.enabled || !UUID_PATTERN.test(config.organizationId)) {
    throw new CloudDomainError("FIRST_USER_BOOTSTRAP_CONFIG_INVALID", "first-user bootstrap target is invalid", 500);
  }
  assertBootstrapInput({
    operationId: "00000000-0000-4000-8000-000000000000",
    organizationSlug: config.organizationSlug,
    organizationDisplayName: config.organizationDisplayName,
    workspaceSlug: config.workspaceSlug,
    workspaceDisplayName: config.workspaceDisplayName,
  });
  if (config.claim) {
    const claimValues: Array<[string, string]> = [
      ["claim.operationId", config.claim.operationId],
      ["claim.organizationId", config.claim.organizationId],
      ["claim.workspaceId", config.claim.workspaceId],
      ["claim.membershipId", config.claim.membershipId],
      ["claim.legacyUserId", config.claim.legacyUserId],
      ["claim.repositoryId", config.claim.repositoryId],
    ];
    if (!claimValues.every(([, value]) => UUID_PATTERN.test(value))) {
      throw new CloudDomainError("FIRST_USER_BOOTSTRAP_CONFIG_INVALID", "first-user claim target is invalid", 500);
    }
    if (config.claim.organizationId !== config.organizationId) {
      throw new CloudDomainError("FIRST_USER_BOOTSTRAP_CONFIG_INVALID", "first-user claim organization does not match the bootstrap organization", 500);
    }
  }
}

function assertTrustRoot(root: PlatformBootstrapTrustRoot): void {
  try {
    assertProviderBindingShape({
      id: randomUUID(),
      organizationId: randomUUID(),
      normalizedIssuer: root.normalizedIssuer,
      canonicalAudience: root.canonicalAudience,
      resolutionMode: root.resolutionMode,
      tenantClaimName: root.tenantClaimName,
      canonicalTenantClaimValue: root.canonicalTenantClaimValue,
      jwksUri: root.jwksUri,
      allowedAlgorithms: root.allowedAlgorithms,
      enabled: true,
    });
    for (const endpoint of [root.jwksUri, root.authorizationEndpoint, root.tokenEndpoint, root.redirectUri]) {
      const url = new URL(endpoint);
      if (url.protocol !== "https:" || url.username || url.password || url.hash) throw new Error("unsafe endpoint");
    }
    if (root.allowedAlgorithms.length === 0 || root.allowedAlgorithms.some(algorithm => !ASYMMETRIC_BOOTSTRAP_ALGORITHMS.has(algorithm))) {
      throw new Error("bootstrap trust root must use an explicit asymmetric algorithm allowlist");
    }
  } catch {
    throw new CloudDomainError("BOOTSTRAP_TRUST_ROOT_INVALID", "configured bootstrap provider trust root is invalid", 500);
  }
}

function assertFirstUserProvider(root: PlatformBootstrapTrustRoot): void {
  try {
    assertProviderBindingShape({
      id: randomUUID(),
      organizationId: randomUUID(),
      normalizedIssuer: root.normalizedIssuer,
      canonicalAudience: root.canonicalAudience,
      resolutionMode: root.resolutionMode,
      tenantClaimName: root.tenantClaimName,
      canonicalTenantClaimValue: root.canonicalTenantClaimValue,
      jwksUri: root.jwksUri,
      allowedAlgorithms: root.allowedAlgorithms,
      enabled: true,
    });
    for (const endpoint of [root.jwksUri, root.authorizationEndpoint, root.tokenEndpoint]) {
      const url = new URL(endpoint);
      if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) throw new Error("unsafe endpoint");
    }
    if (root.allowedAlgorithms.length === 0 || root.allowedAlgorithms.some(algorithm => !ASYMMETRIC_BOOTSTRAP_ALGORITHMS.has(algorithm))) throw new Error("invalid algorithms");
    if (root.pkceMethod !== DESKTOP_PROVIDER_PKCE_METHOD || root.redirectUri !== DESKTOP_PROVIDER_REDIRECT_URI) throw new Error("first-user redirect contract is invalid");
  } catch {
    throw new CloudDomainError("FIRST_USER_BOOTSTRAP_PROVIDER_INVALID", "first-user provider contract is invalid", 500);
  }
}

function asAudienceList(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return Array.isArray(value) && value.every(item => typeof item === "string") ? value : [];
}

function bootstrapIdTokenClaimsAreValid(claims: ReturnType<typeof decodeJwt>, root: PlatformBootstrapTrustRoot, now: number): boolean {
  const audiences = asAudienceList(claims.aud);
  const clientId = root.oauthClientId;
  if (!audiences.includes(clientId)) return false;
  const trustedAudiences = new Set([clientId, root.canonicalAudience]);
  if (audiences.some(audience => !trustedAudiences.has(audience))) return false;
  if (audiences.length > 1 && claims.azp !== clientId) return false;
  if (claims.azp !== undefined && claims.azp !== clientId) return false;
  if (typeof claims.iat !== "number" || !Number.isFinite(claims.iat) || claims.iat < 0) return false;
  return Math.abs(claims.iat * 1_000 - now) <= BOOTSTRAP_ID_TOKEN_IAT_SKEW_SECONDS * 1_000;
}

async function validateBootstrapProviderToken(token: string, root: PlatformBootstrapTrustRoot, jwks: JwksResolver, now = Date.now(), expectedNonce?: string): Promise<BootstrapIdentity> {
  let claims: ReturnType<typeof decodeJwt>;
  let header: ReturnType<typeof decodeProtectedHeader>;
  try {
    claims = decodeJwt(token);
    header = decodeProtectedHeader(token);
  } catch {
    throw new CloudDomainError("INVALID_ACCESS_TOKEN", "bootstrap token cannot be decoded", 401);
  }
  const issuer = typeof claims.iss === "string" ? claims.iss : "";
  const audiences = asAudienceList(claims.aud);
  const expectedAudience = expectedNonce === undefined ? root.canonicalAudience : root.oauthClientId;
  if (!issuer || !audiences.includes(expectedAudience) || typeof header.alg !== "string" || typeof header.kid !== "string" || !header.kid) {
    throw new CloudDomainError("ACCESS_TOKEN_NOT_AUTHORIZED", "bootstrap token lacks trusted claims", 401);
  }
  let normalizedIssuer: string;
  try {
    normalizedIssuer = normalizeIssuer(issuer);
  } catch {
    throw new CloudDomainError("ACCESS_TOKEN_NOT_AUTHORIZED", "bootstrap token issuer is invalid", 401);
  }
  if (normalizedIssuer !== root.normalizedIssuer) {
    throw new CloudDomainError("ACCESS_TOKEN_NOT_AUTHORIZED", "bootstrap token issuer is not trusted", 401);
  }
  const keys: readonly JWK[] = await jwks.resolve(root.jwksUri, typeof header.kid === "string" ? header.kid : undefined).catch(() => {
    throw new CloudDomainError("BOOTSTRAP_TRUST_ROOT_UNAVAILABLE", "bootstrap JWKS could not be resolved", 503);
  });
  const validated: BootstrapIdentity[] = [];
  for (const key of keys) {
    try {
      const verificationKey = await importJWK(key, typeof key.alg === "string" ? key.alg : root.allowedAlgorithms[0]);
      const result = await jwtVerify(token, verificationKey, {
        algorithms: [...root.allowedAlgorithms],
        audience: expectedAudience,
        issuer: root.normalizedIssuer,
        currentDate: new Date(now),
      });
      if (typeof result.payload.sub !== "string" || typeof result.payload.exp !== "number") continue;
      if (expectedNonce !== undefined && (!bootstrapIdTokenClaimsAreValid(result.payload, root, now) || result.payload.nonce !== expectedNonce)) continue;
      let tenantClaimValue: string | null = null;
      if (root.resolutionMode === "ISSUER_AUDIENCE_TENANT_CLAIM") {
        if (!root.tenantClaimName || root.canonicalTenantClaimValue === null || result.payload[root.tenantClaimName] !== root.canonicalTenantClaimValue) continue;
        tenantClaimValue = root.canonicalTenantClaimValue;
      }
      validated.push({ subject: result.payload.sub, normalizedIssuer: root.normalizedIssuer, tenantClaimValue });
    } catch {
      // Continue through all trusted keys; no single failed key is authority.
    }
  }
  if (validated.length !== 1) throw new CloudDomainError("ACCESS_TOKEN_NOT_AUTHORIZED", "bootstrap token did not validate against exactly one trusted key", 401);
  return validated[0];
}

/**
 * Validate an operator bearer against the already configured platform
 * bootstrap trust root without consulting OrganizationIdentityProvider rows.
 * This is deliberately a verifier only; no bootstrap or provider mutation is
 * performed here, and operation/operator-key authorization remains with the
 * reconciliation service.
 */
export async function validatePlatformBootstrapOperatorToken(
  runtime: PlatformBootstrapRuntime,
  token: string,
): Promise<PlatformBootstrapOperatorIdentity> {
  if (!runtime.config.enabled) {
    throw new CloudDomainError("PLATFORM_BOOTSTRAP_DISABLED", "platform bootstrap is disabled", 404);
  }
  const operator = requirePlatformBootstrapOperatorConfig(runtime.config);
  assertTrustRoot(operator.trustRoot);
  return validateBootstrapProviderToken(token, operator.trustRoot, runtime.jwks, Date.now());
}

/**
 * Validate the purpose-bound operator factor for a bounded pre-graph
 * readback.  This intentionally does not require the OIDC trust root: the
 * caller is asking only for a redacted eligibility projection, and the
 * operation id binds the factor to the already approved bootstrap operation.
 * No graph writer, provider row, or bearer token is consulted here.
 */
export function validatePlatformBootstrapOperatorKey(
  runtime: PlatformBootstrapRuntime,
  operationId: string,
  operatorKey: string,
): void {
  if (!runtime.config.enabled) {
    throw new CloudDomainError("PLATFORM_BOOTSTRAP_DISABLED", "platform bootstrap is disabled", 404);
  }
  if (operationId !== runtime.config.operationId || !UUID_PATTERN.test(operationId)) {
    throw new CloudDomainError("OPERATOR_OPERATION_ID_INVALID", "bootstrap operation id is not authorized", 403);
  }
  if (!runtime.config.operatorKeySha256) {
    throw new CloudDomainError("PLATFORM_BOOTSTRAP_OPERATOR_DISABLED", "platform bootstrap operator authority is disabled", 404);
  }
  if (!operatorKey || !operatorKeyMatches(operatorKey, runtime.config.operatorKeySha256)) {
    throw new CloudDomainError("OPERATOR_KEY_INVALID", "bootstrap operator key is not authorized", 403);
  }
}

export type PlatformMigrationClassification = "APPLIED" | "PENDING" | "FAILED_OR_ROLLED_BACK";

export interface PlatformMigrationRecordReadback {
  migrationName: string;
  finishedAt: string | null;
  rolledBackAt: string | null;
  appliedStepsCount: number;
  classification: PlatformMigrationClassification;
}

export interface PlatformMigrationHistoryReadback {
  schemaVersion: 1;
  scope: "PRISMA_MIGRATION_HISTORY";
  complete: true;
  migrationCount: number;
  appliedCount: number;
  pendingCount: number;
  failedOrRolledBackCount: number;
  migrations: PlatformMigrationRecordReadback[];
  writesPerformed: 0;
}

interface PlatformMigrationHistoryRow {
  migration_name: string;
  finished_at: Date | string | null;
  rolled_back_at: Date | string | null;
  applied_steps_count: number;
}

const PLATFORM_MIGRATION_HISTORY_LIMIT = 500;
const PLATFORM_MIGRATION_HISTORY_QUERY = [
  "SELECT migration_name, finished_at, rolled_back_at, applied_steps_count",
  "FROM \"_prisma_migrations\"",
  "ORDER BY migration_name ASC, finished_at ASC NULLS FIRST, rolled_back_at ASC NULLS FIRST",
  "LIMIT 501",
].join("\n");

function migrationReadbackTimestamp(value: Date | string | null): string | null {
  if (value === null) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new CloudDomainError("PLATFORM_MIGRATION_READBACK_NOT_PROVEN", "migration timestamp is unavailable", 409);
  }
  return date.toISOString();
}

function projectPlatformMigrationHistoryRow(row: PlatformMigrationHistoryRow): PlatformMigrationRecordReadback {
  if (
    typeof row.migration_name !== "string"
    || !/^[A-Za-z0-9_-]{1,200}$/u.test(row.migration_name)
    || !Number.isSafeInteger(row.applied_steps_count)
    || row.applied_steps_count < 0
  ) {
    throw new CloudDomainError("PLATFORM_MIGRATION_READBACK_NOT_PROVEN", "migration history projection is invalid", 409);
  }
  const finishedAt = migrationReadbackTimestamp(row.finished_at);
  const rolledBackAt = migrationReadbackTimestamp(row.rolled_back_at);
  const classification: PlatformMigrationClassification = rolledBackAt !== null
    ? "FAILED_OR_ROLLED_BACK"
    : finishedAt !== null
      ? "APPLIED"
      : "PENDING";
  return {
    migrationName: row.migration_name,
    finishedAt,
    rolledBackAt,
    appliedStepsCount: row.applied_steps_count,
    classification,
  };
}

/**
 * Read only the fixed Prisma migration-history projection through the existing
 * purpose-bound operator key. PENDING describes an unfinished history row;
 * absent migration files cannot be inferred from this database-only readback.
 */
export async function readPlatformMigrationHistory(
  runtime: PlatformBootstrapRuntime,
  operationId: string,
  operatorKey: string,
): Promise<PlatformMigrationHistoryReadback> {
  validatePlatformBootstrapOperatorKey(runtime, operationId, operatorKey);
  let rows: PlatformMigrationHistoryRow[];
  try {
    rows = await runtime.prisma.$queryRaw<PlatformMigrationHistoryRow[]>(
      Prisma.raw(PLATFORM_MIGRATION_HISTORY_QUERY),
    );
  } catch {
    throw new CloudDomainError("PLATFORM_MIGRATION_READBACK_UNAVAILABLE", "migration history is unavailable", 503);
  }
  if (!Array.isArray(rows) || rows.length > PLATFORM_MIGRATION_HISTORY_LIMIT) {
    throw new CloudDomainError("PLATFORM_MIGRATION_READBACK_LIMIT_EXCEEDED", "migration history exceeds the bounded readback limit", 409);
  }
  const migrations = rows.map(projectPlatformMigrationHistoryRow);
  const appliedCount = migrations.filter(row => row.classification === "APPLIED").length;
  const pendingCount = migrations.filter(row => row.classification === "PENDING").length;
  const failedOrRolledBackCount = migrations.filter(row => row.classification === "FAILED_OR_ROLLED_BACK").length;
  return {
    schemaVersion: 1,
    scope: "PRISMA_MIGRATION_HISTORY",
    complete: true,
    migrationCount: migrations.length,
    appliedCount,
    pendingCount,
    failedOrRolledBackCount,
    migrations,
    writesPerformed: 0,
  };
}

function mapAudit(row: any, created: boolean): PlatformBootstrapReadback {
  const metadata = row.metadata as Record<string, unknown>;
  return {
    created,
    guardId: row.guardId,
    operationId: row.operationId,
    organizationId: row.organizationId,
    workspaceId: row.workspaceId,
    providerId: row.providerId,
    userId: row.userId,
    membershipId: row.membershipId,
    requestDigest: row.requestDigest,
    resultDigest: row.resultDigest,
    auditDigest: row.auditDigest,
    status: "CONSUMED",
    createdAt: new Date(row.createdAt).toISOString(),
    consumedAt: typeof metadata.consumedAt === "string" ? metadata.consumedAt : new Date(row.createdAt).toISOString(),
  };
}

function assertExistingAuditIntegrity(guard: any, audit: any): void {
  if (guard.platformKey !== PLATFORM_BOOTSTRAP_KEY || guard.status !== "CONSUMED" || !guard.consumedAt || !audit || audit.action !== "PLATFORM_AUTHORITY_BOOTSTRAPPED" || audit.guardId !== guard.id || audit.operationId !== guard.operationId || audit.requestDigest !== guard.requestDigest || audit.resultDigest !== guard.resultDigest) {
    throw new CloudDomainError("PLATFORM_BOOTSTRAP_INTEGRITY_FAILURE", "platform bootstrap audit is incomplete or inconsistent", 500);
  }
  const expected = digest({
    action: audit.action,
    guardId: audit.guardId,
    operationId: audit.operationId,
    organizationId: audit.organizationId,
    workspaceId: audit.workspaceId,
    providerId: audit.providerId,
    userId: audit.userId,
    membershipId: audit.membershipId,
    actorUserId: audit.actorUserId,
    requestDigest: audit.requestDigest,
    resultDigest: audit.resultDigest,
    metadata: audit.metadata,
  });
  if (audit.auditDigest !== expected) throw new CloudDomainError("PLATFORM_BOOTSTRAP_INTEGRITY_FAILURE", "platform bootstrap audit digest is invalid", 500);
}

interface PersistPlatformBootstrapInput {
  input: PlatformBootstrapRequest;
  identity: BootstrapIdentity;
  providerId: string;
  organizationId: string;
  provider: PlatformBootstrapTrustRoot;
}

/**
 * The single canonical graph writer.  Operator bootstrap and the explicitly
 * configured first-user path both enter here; neither path owns a second
 * Organization/User/Membership persistence implementation.
 */
async function persistPlatformBootstrap(
  runtime: PlatformBootstrapRuntime,
  admission: PersistPlatformBootstrapInput,
): Promise<PlatformBootstrapReadback> {
  const { input, identity, providerId, organizationId, provider } = admission;
  const requestDigest = digest({
    operationId: input.operationId,
    organizationSlug: input.organizationSlug.trim().toLowerCase(),
    organizationDisplayName: input.organizationDisplayName.trim(),
    workspaceSlug: input.workspaceSlug.trim().toLowerCase(),
    workspaceDisplayName: input.workspaceDisplayName.trim(),
    provider,
    subject: identity.subject,
    normalizedIssuer: identity.normalizedIssuer,
    tenantClaimValue: identity.tenantClaimValue,
  });
  try {
    return await runtime.prisma.$transaction(async (tx) => {
      const existingByOperation = await tx.platformBootstrapGuard.findUnique({ where: { operationId: input.operationId } });
      if (existingByOperation) {
        if (existingByOperation.requestDigest !== requestDigest) throw new CloudDomainError("PLATFORM_BOOTSTRAP_IDEMPOTENCY_CONFLICT", "operation id was reused with a different request", 409);
        const audit = await tx.platformBootstrapAuditEvent.findUnique({ where: { guardId: existingByOperation.id } });
        assertExistingAuditIntegrity(existingByOperation, audit);
        return mapAudit(audit, false);
      }
      const existingPlatform = await tx.platformBootstrapGuard.findUnique({ where: { platformKey: PLATFORM_BOOTSTRAP_KEY } });
      if (existingPlatform) throw new CloudDomainError("PLATFORM_ALREADY_INITIALIZED", "platform authority bootstrap has already been consumed", 409);
      const [organizationCount, workspaceCount, providerCount, userCount, membershipCount] = await Promise.all([
        tx.organization.count(),
        tx.workspace.count(),
        tx.organizationIdentityProvider.count(),
        tx.user.count(),
        tx.membership.count(),
      ]);
      if (organizationCount || workspaceCount || providerCount || userCount || membershipCount) {
        throw new CloudDomainError("PLATFORM_PARTIAL_STATE", "platform contains existing authority rows and cannot be bootstrapped", 409);
      }
      const ids = {
        guardId: randomUUID(),
        organizationId,
        workspaceId: randomUUID(),
        providerId,
        userId: randomUUID(),
        membershipId: randomUUID(),
        auditId: randomUUID(),
      };
      const createdAt = new Date();
      const consumedAt = createdAt.toISOString();
      const metadata = {
        platformKey: PLATFORM_BOOTSTRAP_KEY,
        organizationSlug: input.organizationSlug.trim().toLowerCase(),
        workspaceSlug: input.workspaceSlug.trim().toLowerCase(),
        organizationDisplayName: input.organizationDisplayName.trim(),
        workspaceDisplayName: input.workspaceDisplayName.trim(),
        providerId: ids.providerId,
        userId: ids.userId,
        membershipId: ids.membershipId,
        consumedAt,
      };
      const resultDigest = digest({ ...ids, operationId: input.operationId, requestDigest, status: "CONSUMED" });
      const auditDigest = digest({
        action: "PLATFORM_AUTHORITY_BOOTSTRAPPED",
        guardId: ids.guardId,
        operationId: input.operationId,
        organizationId: ids.organizationId,
        workspaceId: ids.workspaceId,
        providerId: ids.providerId,
        userId: ids.userId,
        membershipId: ids.membershipId,
        actorUserId: ids.userId,
        requestDigest,
        resultDigest,
        metadata,
      });
      await tx.platformBootstrapGuard.create({ data: { id: ids.guardId, platformKey: PLATFORM_BOOTSTRAP_KEY, operationId: input.operationId, requestDigest, resultDigest, status: "CONSUMED", createdAt, consumedAt: createdAt } });
      await tx.organization.create({ data: { id: ids.organizationId, slug: input.organizationSlug.trim().toLowerCase(), displayName: input.organizationDisplayName.trim() } });
      await tx.workspace.create({ data: { id: ids.workspaceId, organizationId: ids.organizationId, slug: input.workspaceSlug.trim().toLowerCase(), displayName: input.workspaceDisplayName.trim() } });
      await tx.organizationIdentityProvider.create({ data: { id: ids.providerId, organizationId: ids.organizationId, normalizedIssuer: provider.normalizedIssuer, canonicalAudience: provider.canonicalAudience, resolutionMode: provider.resolutionMode, tenantClaimName: provider.tenantClaimName, canonicalTenantClaimValue: provider.canonicalTenantClaimValue, jwksUri: provider.jwksUri, allowedAlgorithms: [...provider.allowedAlgorithms], authorizationEndpoint: provider.authorizationEndpoint, tokenEndpoint: provider.tokenEndpoint, oauthClientId: provider.oauthClientId, oauthScopes: [...provider.oauthScopes], pkceMethod: provider.pkceMethod, redirectUri: provider.redirectUri } });
      await tx.user.create({ data: { id: ids.userId, subjectHash: deriveSubjectHash(identity.normalizedIssuer, identity.subject, runtime.subjectHashSecret) } });
      await tx.membership.create({ data: { id: ids.membershipId, userId: ids.userId, workspaceId: ids.workspaceId, role: "workspace_owner", status: "ACTIVE" } });
      const audit = await tx.platformBootstrapAuditEvent.create({ data: { id: ids.auditId, guardId: ids.guardId, operationId: input.operationId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, providerId: ids.providerId, userId: ids.userId, membershipId: ids.membershipId, actorUserId: ids.userId, action: "PLATFORM_AUTHORITY_BOOTSTRAPPED", requestDigest, resultDigest, auditDigest, metadata, createdAt } });
      return mapAudit(audit, true);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  } catch (error) {
    if (error instanceof CloudDomainError) throw error;
    if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === "P2002" || error.code === "P2034")) {
      throw new CloudDomainError("PLATFORM_BOOTSTRAP_CONCURRENT_CONFLICT", "another platform bootstrap won the initialization race", 409);
    }
    throw error;
  }
}

export async function admitPlatformBootstrap(
  runtime: PlatformBootstrapRuntime,
  input: PlatformBootstrapRequest,
  operatorKey: string,
  providerToken: string,
  expectedNonce?: string,
): Promise<PlatformBootstrapReadback> {
  if (!runtime.config.enabled) throw new CloudDomainError("PLATFORM_BOOTSTRAP_DISABLED", "platform bootstrap is disabled", 404);
  const operator = requirePlatformBootstrapOperatorConfig(runtime.config);
  assertTrustRoot(operator.trustRoot);
  assertBootstrapInput(input);
  if (input.operationId !== runtime.config.operationId) throw new CloudDomainError("OPERATOR_OPERATION_ID_INVALID", "bootstrap operation id is not authorized", 403);
  if (!operatorKey || !operatorKeyMatches(operatorKey, operator.operatorKeySha256)) throw new CloudDomainError("OPERATOR_KEY_INVALID", "bootstrap operator key is not authorized", 403);
  const identity = await validateBootstrapProviderToken(providerToken, operator.trustRoot, runtime.jwks, Date.now(), expectedNonce);
  return persistPlatformBootstrap(runtime, {
    input,
    identity,
    providerId: randomUUID(),
    organizationId: randomUUID(),
    provider: operator.trustRoot,
  });
}

/**
 * Normal first-party OAuth may enter the same graph writer only when the
 * explicitly configured first-user target is enabled and the validated
 * identity belongs to that exact organization/trust root.  No operator key is
 * accepted here; the upstream provider validation is the first-user factor.
 */
export async function admitFirstUserPlatformBootstrap(
  runtime: PlatformBootstrapRuntime,
  identity: { subject: string; normalizedIssuer: string; organizationId: string; providerBindingId: string; tenantClaimValue: string | null; subjectHashIssuer?: string; subjectHashSubject?: string },
  provider: PlatformBootstrapTrustRoot,
): Promise<PlatformBootstrapReadback> {
  if (!runtime.config.enabled || !runtime.config.firstUser?.enabled) {
    throw new CloudDomainError("FIRST_USER_BOOTSTRAP_DISABLED", "first-user bootstrap is not enabled", 404);
  }
  assertFirstUserProvider(provider);
  assertFirstUserConfig(runtime.config.firstUser);
  const target = runtime.config.firstUser;
  if (identity.organizationId !== target.organizationId || identity.normalizedIssuer !== provider.normalizedIssuer || !UUID_PATTERN.test(identity.providerBindingId) || !identity.subject.trim()) {
    throw new CloudDomainError("FIRST_USER_BOOTSTRAP_IDENTITY_INVALID", "validated first-user identity is outside the configured bootstrap target", 403);
  }
  const request: PlatformBootstrapRequest = {
    operationId: runtime.config.operationId,
    organizationSlug: target.organizationSlug,
    organizationDisplayName: target.organizationDisplayName,
    workspaceSlug: target.workspaceSlug,
    workspaceDisplayName: target.workspaceDisplayName,
  };
  assertBootstrapInput(request);
  const subjectHashIssuer = identity.subjectHashIssuer ?? identity.normalizedIssuer;
  const subjectHashSubject = identity.subjectHashSubject ?? identity.subject;
  return persistPlatformBootstrap(runtime, {
    input: request,
    identity: { subject: subjectHashSubject, normalizedIssuer: subjectHashIssuer, tenantClaimValue: identity.tenantClaimValue },
    providerId: identity.providerBindingId,
    organizationId: target.organizationId,
    provider,
  });
}
