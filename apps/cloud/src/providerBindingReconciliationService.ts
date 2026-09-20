import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { importJWK, type JWK } from "jose";
import { canonicalAudience, normalizeIssuer } from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import type { ProviderCandidate, ProviderCandidateStore, ValidatedCloudIdentity } from "./providerBinding.js";
import { JwksResolver } from "./jwksResolver.js";

export const PROVIDER_BINDING_RECONCILIATION_ACTION = "PROVIDER_BINDING_RECONCILIATION";
export const PROVIDER_BINDING_RECONCILIATION_RESOURCE_TYPE = "ORGANIZATION_IDENTITY_PROVIDER";
export const CANONICAL_PROVIDER_ORGANIZATION_SLUG = "foodiebro" as const;
export const DESKTOP_PROVIDER_REDIRECT_URI = "com.planloop.desktop://oauth/callback" as const;
export const DESKTOP_PROVIDER_PKCE_METHOD = "S256" as const;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/u;

/**
 * The reconciliation target is deliberately server-side configuration.  The
 * request can select only the pre-authorized operation id; it cannot choose an
 * organization, issuer, audience, or provider metadata.
 */
export interface ProviderBindingReconciliationProviderMetadata {
  id: string;
  normalizedIssuer: string;
  canonicalAudience: string;
  jwksUri: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  oauthClientId: string;
  oauthScopes: readonly string[];
}

export interface ProviderBindingReconciliationConfig {
  enabled: true;
  operationId: string;
  operatorKeySha256: string;
  organizationId: string;
  organizationSlug: typeof CANONICAL_PROVIDER_ORGANIZATION_SLUG;
  production: ProviderBindingReconciliationProviderMetadata;
}

export interface ProviderBindingReconciliationActorAttribution {
  organizationId: string;
  /** Null when the request is authenticated by the pre-persistence bootstrap trust root. */
  providerBindingId: string | null;
  authoritySource: "PERSISTED_PROVIDER" | "PLATFORM_BOOTSTRAP" | "CONFIGURED_TRUST_ROOT";
  actorIdentityDigest: string;
}

export interface ProviderBindingReconciliationReadback {
  organizationId: string;
  organizationSlug: typeof CANONICAL_PROVIDER_ORGANIZATION_SLUG;
  providerBindingId: string;
  disposition: "CREATED" | "NOOP";
  compatibleProviderCount: 1;
  operationId: string;
  auditEventId: string;
  actorOrganizationId: string;
  actorProviderBindingId: string | null;
  actorAuthoritySource: "PERSISTED_PROVIDER" | "PLATFORM_BOOTSTRAP" | "CONFIGURED_TRUST_ROOT";
  actorIdentityDigest: string;
  idempotentReplay: boolean;
}

export interface ProviderBindingReconciliationPersistence {
  reconcileProviderBinding(input: {
    config: ProviderBindingReconciliationConfig;
    actorUserId: string | null;
    actorAttribution: ProviderBindingReconciliationActorAttribution;
  }): Promise<ProviderBindingReconciliationReadback>;
}

export interface ProviderBindingReconciliationRuntime {
  config: ProviderBindingReconciliationConfig;
  persistence: ProviderBindingReconciliationPersistence;
}

export interface ProviderBindingReconciliationOperatorIdentity {
  subject: string;
  normalizedIssuer: string;
  organizationId: string;
  providerBindingId: string | null;
  authoritySource: "PERSISTED_PROVIDER" | "PLATFORM_BOOTSTRAP" | "CONFIGURED_TRUST_ROOT";
}

/**
 * Candidate store for the first-provider operator request.  It is bounded to
 * the exact server-side reconciliation metadata and resolves only the
 * configured JWKS; it never reads or writes provider rows.  The operator key
 * remains a separate required factor in executeProviderBindingReconciliation.
 */
export class ConfiguredProviderReconciliationOperatorStore implements ProviderCandidateStore {
  constructor(
    private readonly config: ProviderBindingReconciliationConfig,
    private readonly jwks: JwksResolver,
  ) {}

  async findCandidates(input: {
    unverifiedIssuer: string;
    unverifiedAudiences: readonly string[];
    unverifiedKeyId?: string;
  }): Promise<readonly ProviderCandidate[]> {
    if (input.unverifiedIssuer !== this.config.production.normalizedIssuer || !input.unverifiedAudiences.includes(this.config.production.canonicalAudience)) {
      return [];
    }
    let keys: readonly JWK[];
    try {
      keys = await this.jwks.resolve(this.config.production.jwksUri, input.unverifiedKeyId);
    } catch {
      return [];
    }
    const candidates: ProviderCandidate[] = [];
    for (const key of keys) {
      try {
        const verificationKey = await importJWK(key, typeof key.alg === "string" ? key.alg : "RS256");
        candidates.push({
          id: this.config.production.id,
          organizationId: this.config.organizationId,
          normalizedIssuer: this.config.production.normalizedIssuer,
          canonicalAudience: this.config.production.canonicalAudience,
          resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
          tenantClaimName: null,
          canonicalTenantClaimValue: null,
          jwksUri: this.config.production.jwksUri,
          allowedAlgorithms: ["RS256"],
          enabled: true,
          verificationKey,
        });
      } catch {
        // Ignore unusable keys; validateCloudAccessToken fails closed if none verify.
      }
    }
    return candidates;
  }
}

interface ProviderBindingRow {
  id: string;
  organizationId: string;
  normalizedIssuer: string;
  canonicalAudience: string;
  jwksUri: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  oauthClientId: string;
  oauthScopes: string[];
  pkceMethod: string;
  redirectUri: string;
  enabled: boolean;
  resolutionMode: string;
  tenantClaimName: string | null;
  canonicalTenantClaimValue: string | null;
  allowedAlgorithms: string[];
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function digest(value: unknown): string {
  return sha256Hex(JSON.stringify(value));
}

function matchesDigest(value: string, expectedHex: string): boolean {
  const actual = Buffer.from(sha256Hex(value), "hex");
  const expected = Buffer.from(expectedHex, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function providerReconciliationIdentityFromValidated(
  identity: ValidatedCloudIdentity,
): ProviderBindingReconciliationOperatorIdentity {
  return {
    subject: identity.subject,
    normalizedIssuer: identity.normalizedIssuer,
    organizationId: identity.organizationId,
    providerBindingId: identity.providerBindingId,
    authoritySource: "PERSISTED_PROVIDER",
  };
}

function actorAttribution(identity: ProviderBindingReconciliationOperatorIdentity, organizationId: string): ProviderBindingReconciliationActorAttribution {
  if (
    identity.organizationId !== organizationId ||
    !identity.normalizedIssuer ||
    !identity.subject ||
    !["PERSISTED_PROVIDER", "PLATFORM_BOOTSTRAP", "CONFIGURED_TRUST_ROOT"].includes(identity.authoritySource) ||
    (identity.authoritySource === "PERSISTED_PROVIDER" && !identity.providerBindingId) ||
    (identity.authoritySource !== "PERSISTED_PROVIDER" && identity.providerBindingId !== null)
  ) {
    throw new CloudDomainError("PROVIDER_RECONCILIATION_ACTOR_INVALID", "validated operator attribution is incomplete", 403);
  }
  return {
    organizationId,
    providerBindingId: identity.providerBindingId,
    authoritySource: identity.authoritySource,
    actorIdentityDigest: digest({
      organizationId,
      providerBindingId: identity.providerBindingId,
      authoritySource: identity.authoritySource,
      normalizedIssuer: identity.normalizedIssuer,
      subject: identity.subject,
    }),
  };
}

function assertSafeHttpsUrl(value: string, field: string): string {
  if (typeof value !== "string" || value.length > 2_048 || CONTROL_CHARACTER_PATTERN.test(value)) {
    throw new CloudDomainError("PROVIDER_RECONCILIATION_METADATA_INVALID", `${field} must be a credential-free HTTPS URL`, 400);
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new CloudDomainError("PROVIDER_RECONCILIATION_METADATA_INVALID", `${field} must be an absolute HTTPS URL`, 400);
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new CloudDomainError("PROVIDER_RECONCILIATION_METADATA_INVALID", `${field} must be a credential-free HTTPS URL`, 400);
  }
  return url.toString().replace(/\/$/u, "");
}

export function canonicalProviderReconciliationMetadata(
  metadata: ProviderBindingReconciliationProviderMetadata,
): ProviderBindingReconciliationProviderMetadata {
  if (
    !metadata ||
    typeof metadata !== "object" ||
    !UUID_PATTERN.test(metadata.id) ||
    !Array.isArray(metadata.oauthScopes) ||
    !metadata.oauthScopes.length ||
    metadata.oauthScopes.some((scope) => typeof scope !== "string") ||
    typeof metadata.oauthClientId !== "string" ||
    !metadata.oauthClientId.trim() ||
    metadata.oauthClientId !== metadata.oauthClientId.trim() ||
    metadata.oauthClientId.length > 256 ||
    CONTROL_CHARACTER_PATTERN.test(metadata.oauthClientId)
  ) {
    throw new CloudDomainError("PROVIDER_RECONCILIATION_METADATA_INVALID", "production provider metadata is incomplete", 400);
  }

  let normalizedIssuer: string;
  try {
    normalizedIssuer = normalizeIssuer(metadata.normalizedIssuer);
  } catch {
    throw new CloudDomainError("PROVIDER_RECONCILIATION_METADATA_INVALID", "production issuer is invalid", 400);
  }
  if (normalizedIssuer !== metadata.normalizedIssuer) {
    throw new CloudDomainError("PROVIDER_RECONCILIATION_METADATA_INVALID", "production issuer must be canonical", 400);
  }
  const issuer = new URL(metadata.normalizedIssuer);
  if (issuer.hostname === "cloudflareaccess.com" || !issuer.hostname.endsWith(".cloudflareaccess.com")) {
    throw new CloudDomainError("PROVIDER_RECONCILIATION_METADATA_INVALID", "production issuer must be a Cloudflare Access issuer", 400);
  }

  let audience: string;
  try {
    audience = canonicalAudience(metadata.canonicalAudience);
  } catch {
    throw new CloudDomainError("PROVIDER_RECONCILIATION_METADATA_INVALID", "production audience is invalid", 400);
  }
  if (audience !== metadata.canonicalAudience || audience.length > 512 || CONTROL_CHARACTER_PATTERN.test(audience)) {
    throw new CloudDomainError("PROVIDER_RECONCILIATION_METADATA_INVALID", "production audience must be canonical", 400);
  }

  const jwksUri = assertSafeHttpsUrl(metadata.jwksUri, "jwksUri");
  const authorizationEndpoint = assertSafeHttpsUrl(metadata.authorizationEndpoint, "authorizationEndpoint");
  const tokenEndpoint = assertSafeHttpsUrl(metadata.tokenEndpoint, "tokenEndpoint");
  for (const [name, value] of [["jwksUri", jwksUri], ["authorizationEndpoint", authorizationEndpoint], ["tokenEndpoint", tokenEndpoint]] as const) {
    if (new URL(value).origin !== issuer.origin) {
      throw new CloudDomainError("PROVIDER_RECONCILIATION_METADATA_INVALID", `${name} must share the issuer origin`, 400);
    }
  }

  const scopes = [...new Set(metadata.oauthScopes.map((scope) => scope.trim()).filter(Boolean))];
  if (
    !scopes.includes("openid") ||
    scopes.length > 64 ||
    scopes.some((scope) => scope.length > 64 || CONTROL_CHARACTER_PATTERN.test(scope) || !/^[A-Za-z0-9._:-]+$/u.test(scope))
  ) {
    throw new CloudDomainError("PROVIDER_RECONCILIATION_METADATA_INVALID", "production OAuth scopes are invalid", 400);
  }

  return {
    id: metadata.id,
    normalizedIssuer,
    canonicalAudience: audience,
    jwksUri,
    authorizationEndpoint,
    tokenEndpoint,
    oauthClientId: metadata.oauthClientId,
    oauthScopes: scopes,
  };
}

function providerMetadataDigest(metadata: ProviderBindingReconciliationProviderMetadata): string {
  return digest({
    id: metadata.id,
    normalizedIssuer: metadata.normalizedIssuer,
    canonicalAudience: metadata.canonicalAudience,
    jwksUri: metadata.jwksUri,
    authorizationEndpoint: metadata.authorizationEndpoint,
    tokenEndpoint: metadata.tokenEndpoint,
    oauthClientId: metadata.oauthClientId,
    oauthScopes: [...metadata.oauthScopes],
    resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
    allowedAlgorithms: ["RS256"],
    pkceMethod: DESKTOP_PROVIDER_PKCE_METHOD,
    redirectUri: DESKTOP_PROVIDER_REDIRECT_URI,
  });
}

function requestDigest(config: ProviderBindingReconciliationConfig, metadata: ProviderBindingReconciliationProviderMetadata): string {
  return digest({
    operationId: config.operationId,
    organizationId: config.organizationId,
    organizationSlug: config.organizationSlug,
    production: metadata,
  });
}

function isDesktopCompatible(row: Pick<ProviderBindingRow, "enabled" | "pkceMethod" | "redirectUri" | "oauthClientId">): boolean {
  return row.enabled && row.pkceMethod === DESKTOP_PROVIDER_PKCE_METHOD && row.redirectUri === DESKTOP_PROVIDER_REDIRECT_URI && Boolean(row.oauthClientId.trim());
}

function assertExactRow(row: ProviderBindingRow, organizationId: string, metadata: ProviderBindingReconciliationProviderMetadata): void {
  if (
    row.organizationId !== organizationId ||
    row.normalizedIssuer !== metadata.normalizedIssuer ||
    row.canonicalAudience !== metadata.canonicalAudience ||
    row.jwksUri !== metadata.jwksUri ||
    row.authorizationEndpoint !== metadata.authorizationEndpoint ||
    row.tokenEndpoint !== metadata.tokenEndpoint ||
    row.oauthClientId !== metadata.oauthClientId ||
    row.resolutionMode !== "ISSUER_AUDIENCE_UNIQUE" ||
    row.tenantClaimName !== null ||
    row.canonicalTenantClaimValue !== null ||
    JSON.stringify(row.allowedAlgorithms) !== JSON.stringify(["RS256"]) ||
    row.pkceMethod !== DESKTOP_PROVIDER_PKCE_METHOD ||
    row.redirectUri !== DESKTOP_PROVIDER_REDIRECT_URI ||
    JSON.stringify(row.oauthScopes) !== JSON.stringify([...metadata.oauthScopes])
  ) {
    throw new CloudDomainError("PROVIDER_RECONCILIATION_TARGET_CONFLICT", "the persisted provider does not match the approved production metadata", 409);
  }
  if (!row.enabled) {
    throw new CloudDomainError("PROVIDER_RECONCILIATION_TARGET_CONFLICT", "the approved production provider is disabled", 409);
  }
}

function mapReadback(input: {
  config: ProviderBindingReconciliationConfig;
  auditEventId: string;
  actorAttribution: ProviderBindingReconciliationActorAttribution;
  disposition: "CREATED" | "NOOP";
  idempotentReplay: boolean;
}): ProviderBindingReconciliationReadback {
  return {
    organizationId: input.config.organizationId,
    organizationSlug: CANONICAL_PROVIDER_ORGANIZATION_SLUG,
    providerBindingId: input.config.production.id,
    disposition: input.disposition,
    compatibleProviderCount: 1,
    operationId: input.config.operationId,
    auditEventId: input.auditEventId,
    actorOrganizationId: input.actorAttribution.organizationId,
    actorProviderBindingId: input.actorAttribution.providerBindingId,
    actorAuthoritySource: input.actorAttribution.authoritySource,
    actorIdentityDigest: input.actorAttribution.actorIdentityDigest,
    idempotentReplay: input.idempotentReplay,
  };
}

export function assertProviderBindingReconciliationConfig(config: ProviderBindingReconciliationConfig): void {
  if (
    !config ||
    typeof config !== "object" ||
    !config.enabled ||
    !UUID_PATTERN.test(config.operationId) ||
    !UUID_PATTERN.test(config.organizationId) ||
    !config.production ||
    config.organizationSlug !== CANONICAL_PROVIDER_ORGANIZATION_SLUG
  ) {
    throw new CloudDomainError("PROVIDER_RECONCILIATION_CONFIG_INVALID", "provider reconciliation configuration is incomplete", 500);
  }
  if (!/^[0-9a-f]{64}$/iu.test(config.operatorKeySha256)) {
    throw new CloudDomainError("PROVIDER_RECONCILIATION_CONFIG_INVALID", "provider reconciliation operator key digest is invalid", 500);
  }
  canonicalProviderReconciliationMetadata(config.production);
}

export async function executeProviderBindingReconciliation(
  runtime: ProviderBindingReconciliationRuntime,
  input: { operationId: string; operatorKey: string; identity: ProviderBindingReconciliationOperatorIdentity },
): Promise<ProviderBindingReconciliationReadback> {
  assertProviderBindingReconciliationConfig(runtime.config);
  if (input.operationId !== runtime.config.operationId) {
    throw new CloudDomainError("OPERATOR_OPERATION_ID_INVALID", "provider reconciliation operation is not authorized", 403);
  }
  if (!input.operatorKey || !matchesDigest(input.operatorKey, runtime.config.operatorKeySha256)) {
    throw new CloudDomainError("OPERATOR_KEY_INVALID", "provider reconciliation operator key is not authorized", 403);
  }
  if (input.identity.organizationId !== runtime.config.organizationId) {
    throw new CloudDomainError("PROVIDER_RECONCILIATION_ORGANIZATION_MISMATCH", "operator identity is outside the target organization", 403);
  }
  return runtime.persistence.reconcileProviderBinding({
    config: runtime.config,
    actorUserId: null,
    actorAttribution: actorAttribution(input.identity, runtime.config.organizationId),
  });
}

/**
 * Reuse the configured reconciliation trust root for a second bounded
 * control-plane operation without touching provider rows.  The native
 * principal activation lane still supplies its own fixed target and audit
 * contract; this helper only checks the already-approved operator-key factor.
 */
export function assertProviderReconciliationOperatorKey(
  config: ProviderBindingReconciliationConfig,
  operatorKey: string,
): void {
  assertProviderBindingReconciliationConfig(config);
  if (!operatorKey || !matchesDigest(operatorKey, config.operatorKeySha256)) {
    throw new CloudDomainError("OPERATOR_KEY_INVALID", "provider reconciliation operator key is not authorized", 403);
  }
}

export class PrismaProviderBindingReconciliationStore implements ProviderBindingReconciliationPersistence {
  constructor(private readonly prisma: PrismaClient) {}

  async reconcileProviderBinding(input: {
    config: ProviderBindingReconciliationConfig;
    actorUserId: string | null;
    actorAttribution: ProviderBindingReconciliationActorAttribution;
  }): Promise<ProviderBindingReconciliationReadback> {
    assertProviderBindingReconciliationConfig(input.config);
    const config = input.config;
    const metadata = canonicalProviderReconciliationMetadata(config.production);
    const productionDigest = providerMetadataDigest(metadata);
    const reconciliationRequestDigest = requestDigest(config, metadata);
    if (input.actorAttribution.organizationId !== config.organizationId || !/^[0-9a-f]{64}$/iu.test(input.actorAttribution.actorIdentityDigest)) {
      throw new CloudDomainError("PROVIDER_RECONCILIATION_ACTOR_INVALID", "operator attribution is invalid", 403);
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        const organization = await tx.organization.findUnique({ where: { id: config.organizationId }, select: { id: true, slug: true, active: true } });
        if (!organization || !organization.active || organization.slug !== CANONICAL_PROVIDER_ORGANIZATION_SLUG) {
          throw new CloudDomainError("PROVIDER_RECONCILIATION_ORGANIZATION_MISMATCH", "canonical organization identity is not proven", 409);
        }

        const existingAudit = await tx.auditEvent.findFirst({
          where: {
            organizationId: config.organizationId,
            action: PROVIDER_BINDING_RECONCILIATION_ACTION,
            resourceType: PROVIDER_BINDING_RECONCILIATION_RESOURCE_TYPE,
            resourceId: config.operationId,
          },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        });
        const rows = await tx.organizationIdentityProvider.findMany({
          where: { organizationId: config.organizationId },
          select: {
            id: true,
            organizationId: true,
            normalizedIssuer: true,
            canonicalAudience: true,
            jwksUri: true,
            authorizationEndpoint: true,
            tokenEndpoint: true,
            oauthClientId: true,
            oauthScopes: true,
            pkceMethod: true,
            redirectUri: true,
            enabled: true,
            resolutionMode: true,
            tenantClaimName: true,
            canonicalTenantClaimValue: true,
            allowedAlgorithms: true,
          },
          orderBy: { id: "asc" },
        }) as ProviderBindingRow[];

        const target = rows.find((row) => row.id === metadata.id);
        const compatible = rows.filter(isDesktopCompatible);
        if (compatible.length > 1) {
          throw new CloudDomainError("PROVIDER_RECONCILIATION_AMBIGUOUS", "multiple Desktop-compatible providers exist", 409);
        }
        if (rows.some((row) => row.id !== metadata.id)) {
          throw new CloudDomainError("PROVIDER_RECONCILIATION_CONFLICT", "an undeclared provider binding exists in the canonical organization", 409);
        }
        if (target) assertExactRow(target, config.organizationId, metadata);
        if (target && compatible.length !== 1) {
          throw new CloudDomainError("PROVIDER_RECONCILIATION_STATE_INVALID", "approved provider is not the unique Desktop-compatible provider", 409);
        }

        if (existingAudit) {
          const auditMetadata = existingAudit.metadata as Record<string, unknown>;
          if (auditMetadata.requestDigest !== reconciliationRequestDigest || auditMetadata.productionProviderDigest !== productionDigest) {
            throw new CloudDomainError("PROVIDER_RECONCILIATION_OPERATION_CONFLICT", "provider reconciliation operation id was reused with different metadata", 409);
          }
          if (!target || compatible.length !== 1) {
            throw new CloudDomainError("PROVIDER_RECONCILIATION_REPLAY_STATE_INVALID", "provider reconciliation audit exists but the final provider state is not present", 409);
          }
          const recordedActorOrganizationId = typeof auditMetadata.actorOrganizationId === "string" ? auditMetadata.actorOrganizationId : "";
          const recordedActorProviderBindingId = typeof auditMetadata.actorProviderBindingId === "string" ? auditMetadata.actorProviderBindingId : null;
          const recordedActorAuthoritySource = auditMetadata.actorAuthoritySource === "PLATFORM_BOOTSTRAP" ? "PLATFORM_BOOTSTRAP" : auditMetadata.actorAuthoritySource === "CONFIGURED_TRUST_ROOT" ? "CONFIGURED_TRUST_ROOT" : auditMetadata.actorAuthoritySource === "PERSISTED_PROVIDER" ? "PERSISTED_PROVIDER" : null;
          const recordedActorIdentityDigest = typeof auditMetadata.actorIdentityDigest === "string" ? auditMetadata.actorIdentityDigest : "";
          if (recordedActorOrganizationId !== config.organizationId || !recordedActorAuthoritySource || (recordedActorAuthoritySource === "PERSISTED_PROVIDER" && !recordedActorProviderBindingId) || !/^[0-9a-f]{64}$/iu.test(recordedActorIdentityDigest)) {
            throw new CloudDomainError("PROVIDER_RECONCILIATION_OPERATION_CONFLICT", "provider reconciliation audit attribution is invalid", 409);
          }
          return mapReadback({
            config,
            auditEventId: existingAudit.id,
            actorAttribution: { organizationId: recordedActorOrganizationId, providerBindingId: recordedActorProviderBindingId, authoritySource: recordedActorAuthoritySource, actorIdentityDigest: recordedActorIdentityDigest },
            disposition: "NOOP",
            idempotentReplay: true,
          });
        }

        let disposition: "CREATED" | "NOOP" = "NOOP";
        if (!target) {
          await tx.organizationIdentityProvider.create({
            data: {
              id: metadata.id,
              organizationId: config.organizationId,
              normalizedIssuer: metadata.normalizedIssuer,
              canonicalAudience: metadata.canonicalAudience,
              resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
              tenantClaimName: null,
              canonicalTenantClaimValue: null,
              jwksUri: metadata.jwksUri,
              allowedAlgorithms: ["RS256"],
              authorizationEndpoint: metadata.authorizationEndpoint,
              tokenEndpoint: metadata.tokenEndpoint,
              oauthClientId: metadata.oauthClientId,
              oauthScopes: [...metadata.oauthScopes],
              pkceMethod: DESKTOP_PROVIDER_PKCE_METHOD,
              redirectUri: DESKTOP_PROVIDER_REDIRECT_URI,
              enabled: true,
            },
          });
          disposition = "CREATED";
        }

        const audit = await tx.auditEvent.create({
          data: {
            id: randomUUID(),
            organizationId: config.organizationId,
            actorUserId: input.actorUserId,
            action: PROVIDER_BINDING_RECONCILIATION_ACTION,
            resourceType: PROVIDER_BINDING_RECONCILIATION_RESOURCE_TYPE,
            resourceId: config.operationId,
            metadata: {
              operationId: config.operationId,
              organizationId: config.organizationId,
              organizationSlug: CANONICAL_PROVIDER_ORGANIZATION_SLUG,
              providerBindingId: metadata.id,
              productionProviderDigest: productionDigest,
              requestDigest: reconciliationRequestDigest,
              disposition,
              actorOrganizationId: input.actorAttribution.organizationId,
              actorProviderBindingId: input.actorAttribution.providerBindingId,
              actorAuthoritySource: input.actorAttribution.authoritySource,
              actorIdentityDigest: input.actorAttribution.actorIdentityDigest,
            },
          },
          select: { id: true },
        });
        return mapReadback({ config, auditEventId: audit.id, actorAttribution: input.actorAttribution, disposition, idempotentReplay: false });
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (error instanceof CloudDomainError) throw error;
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new CloudDomainError("PROVIDER_RECONCILIATION_CONCURRENT_CONFLICT", "another reconciliation won the initialization race", 409);
      }
      throw error;
    }
  }
}
