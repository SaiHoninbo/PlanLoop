import { createHash, timingSafeEqual } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { canonicalAudience, normalizeIssuer } from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import type { ValidatedCloudIdentity } from "./providerBinding.js";

const DESKTOP_REDIRECT_URI = "com.planloop.desktop://oauth/callback";
const DESKTOP_PKCE_METHOD = "S256";
const CUTOVER_ACTION = "PROVIDER_BINDING_CUTOVER";
const CUTOVER_RESOURCE_TYPE = "ORGANIZATION_IDENTITY_PROVIDER";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/u;

export interface ProviderBindingCutoverProviderMetadata {
  id: string;
  normalizedIssuer: string;
  canonicalAudience: string;
  jwksUri: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  oauthClientId: string;
  oauthScopes: readonly string[];
  redirectUri: typeof DESKTOP_REDIRECT_URI;
}

export interface ProviderBindingCutoverConfig {
  enabled: true;
  operationId: string;
  operatorKeySha256: string;
  organizationId: string;
  organizationSlug: string;
  expectedBetaProviderBindingId: string;
  production: ProviderBindingCutoverProviderMetadata;
}

export interface ProviderBindingCutoverReadback {
  organizationId: string;
  organizationSlug: string;
  previousProviderBindingId: string;
  previousProviderDisposition: "DISABLED";
  activeProductionProviderBindingId: string;
  productionProviderDisposition: "ENABLED";
  compatibleProviderCount: 1;
  operationId: string;
  auditEventId: string;
  actorOrganizationId: string;
  actorProviderBindingId: string;
  actorIdentityDigest: string;
  idempotentReplay: boolean;
}

export interface ProviderBindingCutoverActorAttribution {
  organizationId: string;
  providerBindingId: string;
  actorIdentityDigest: string;
}

export interface ProviderBindingCutoverPersistence {
  cutoverProviderBinding(input: {
    config: ProviderBindingCutoverConfig;
    actorUserId: string | null;
    actorAttribution: ProviderBindingCutoverActorAttribution;
  }): Promise<ProviderBindingCutoverReadback>;
}

export interface ProviderBindingCutoverRuntime {
  config: ProviderBindingCutoverConfig;
  persistence: ProviderBindingCutoverPersistence;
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

function actorAttribution(identity: ValidatedCloudIdentity, organizationId: string): ProviderBindingCutoverActorAttribution {
  if (
    identity.organizationId !== organizationId ||
    !identity.providerBindingId ||
    !identity.normalizedIssuer ||
    !identity.subject
  ) {
    throw new CloudDomainError("PROVIDER_CUTOVER_ACTOR_INVALID", "validated human actor attribution is incomplete", 403);
  }
  return {
    organizationId,
    providerBindingId: identity.providerBindingId,
    actorIdentityDigest: digest({
      organizationId,
      providerBindingId: identity.providerBindingId,
      normalizedIssuer: identity.normalizedIssuer,
      subject: identity.subject,
    }),
  };
}

function matchesDigest(actual: string, expectedHex: string): boolean {
  const left = Buffer.from(actual, "hex");
  const right = Buffer.from(expectedHex, "hex");
  return left.length === right.length && timingSafeEqual(left, right);
}

function assertSafeHttpsUrl(value: string, field: string): string {
  if (typeof value !== "string" || value.length > 2_048 || CONTROL_CHARACTER_PATTERN.test(value)) {
    throw new CloudDomainError("PROVIDER_CUTOVER_METADATA_INVALID", `${field} must be a credential-free HTTPS URL`, 400);
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new CloudDomainError("PROVIDER_CUTOVER_METADATA_INVALID", `${field} must be an absolute HTTPS URL`, 400);
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new CloudDomainError("PROVIDER_CUTOVER_METADATA_INVALID", `${field} must be a credential-free HTTPS URL`, 400);
  }
  return url.toString().replace(/\/$/u, "");
}

function canonicalProviderMetadata(metadata: ProviderBindingCutoverProviderMetadata): ProviderBindingCutoverProviderMetadata {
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
    throw new CloudDomainError("PROVIDER_CUTOVER_METADATA_INVALID", "production provider metadata is incomplete", 400);
  }
  let normalizedIssuer: string;
  try {
    normalizedIssuer = normalizeIssuer(metadata.normalizedIssuer);
  } catch {
    throw new CloudDomainError("PROVIDER_CUTOVER_METADATA_INVALID", "production issuer is invalid", 400);
  }
  if (normalizedIssuer !== metadata.normalizedIssuer) {
    throw new CloudDomainError("PROVIDER_CUTOVER_METADATA_INVALID", "production issuer must be canonical", 400);
  }
  const issuer = new URL(metadata.normalizedIssuer);
  if (issuer.hostname === "cloudflareaccess.com" || !issuer.hostname.endsWith(".cloudflareaccess.com")) {
    throw new CloudDomainError("PROVIDER_CUTOVER_METADATA_INVALID", "production issuer must be a Cloudflare Access issuer", 400);
  }
  let canonical: string;
  try {
    canonical = canonicalAudience(metadata.canonicalAudience);
  } catch {
    throw new CloudDomainError("PROVIDER_CUTOVER_METADATA_INVALID", "production audience is invalid", 400);
  }
  if (canonical !== metadata.canonicalAudience || canonical.length > 512 || CONTROL_CHARACTER_PATTERN.test(canonical)) {
    throw new CloudDomainError("PROVIDER_CUTOVER_METADATA_INVALID", "production audience must be canonical", 400);
  }
  const jwksUri = assertSafeHttpsUrl(metadata.jwksUri, "jwksUri");
  const authorizationEndpoint = assertSafeHttpsUrl(metadata.authorizationEndpoint, "authorizationEndpoint");
  const tokenEndpoint = assertSafeHttpsUrl(metadata.tokenEndpoint, "tokenEndpoint");
  for (const [name, value] of [["jwksUri", jwksUri], ["authorizationEndpoint", authorizationEndpoint], ["tokenEndpoint", tokenEndpoint]] as const) {
    if (new URL(value).origin !== issuer.origin) {
      throw new CloudDomainError("PROVIDER_CUTOVER_METADATA_INVALID", `${name} must share the issuer origin`, 400);
    }
  }
  if (metadata.redirectUri !== DESKTOP_REDIRECT_URI) {
    throw new CloudDomainError("PROVIDER_CUTOVER_METADATA_INVALID", "production redirect URI is not the PlanLoop Desktop URI", 400);
  }
  const scopes = [...new Set(metadata.oauthScopes.map((scope) => scope.trim()).filter(Boolean))];
  if (
    !scopes.includes("openid") ||
    scopes.length > 64 ||
    scopes.some((scope) => scope.length > 64 || CONTROL_CHARACTER_PATTERN.test(scope) || !/^[A-Za-z0-9._:-]+$/u.test(scope))
  ) {
    throw new CloudDomainError("PROVIDER_CUTOVER_METADATA_INVALID", "production OAuth scopes are invalid", 400);
  }
  return {
    id: metadata.id,
    normalizedIssuer,
    canonicalAudience: canonical,
    jwksUri,
    authorizationEndpoint,
    tokenEndpoint,
    oauthClientId: metadata.oauthClientId,
    oauthScopes: scopes,
    redirectUri: DESKTOP_REDIRECT_URI,
  };
}

function providerMetadataDigest(metadata: ProviderBindingCutoverProviderMetadata): string {
  return digest({
    id: metadata.id,
    normalizedIssuer: metadata.normalizedIssuer,
    canonicalAudience: metadata.canonicalAudience,
    jwksUri: metadata.jwksUri,
    authorizationEndpoint: metadata.authorizationEndpoint,
    tokenEndpoint: metadata.tokenEndpoint,
    oauthClientId: metadata.oauthClientId,
    oauthScopes: [...metadata.oauthScopes],
    pkceMethod: DESKTOP_PKCE_METHOD,
    redirectUri: DESKTOP_REDIRECT_URI,
  });
}

function isDesktopCompatible(row: Pick<ProviderBindingRow, "enabled" | "pkceMethod" | "redirectUri" | "oauthClientId">): boolean {
  return row.enabled && row.pkceMethod === DESKTOP_PKCE_METHOD && row.redirectUri === DESKTOP_REDIRECT_URI && Boolean(row.oauthClientId.trim());
}

function assertExactRow(row: ProviderBindingRow, organizationId: string, metadata: ProviderBindingCutoverProviderMetadata): void {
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
    row.pkceMethod !== DESKTOP_PKCE_METHOD ||
    row.redirectUri !== DESKTOP_REDIRECT_URI ||
    JSON.stringify(row.oauthScopes) !== JSON.stringify([...metadata.oauthScopes])
  ) {
    throw new CloudDomainError("PROVIDER_CUTOVER_TARGET_CONFLICT", "the persisted production provider does not match the approved metadata", 409);
  }
}

function mapReadback(input: {
  config: ProviderBindingCutoverConfig;
  auditEventId: string;
  actorAttribution: ProviderBindingCutoverActorAttribution;
  idempotentReplay: boolean;
  compatibleProviderCount: number;
}): ProviderBindingCutoverReadback {
  if (input.compatibleProviderCount !== 1) {
    throw new CloudDomainError("PROVIDER_CUTOVER_AMBIGUOUS", "the cutover did not leave exactly one Desktop-compatible provider", 409);
  }
  return {
    organizationId: input.config.organizationId,
    organizationSlug: input.config.organizationSlug,
    previousProviderBindingId: input.config.expectedBetaProviderBindingId,
    previousProviderDisposition: "DISABLED",
    activeProductionProviderBindingId: input.config.production.id,
    productionProviderDisposition: "ENABLED",
    compatibleProviderCount: 1,
    operationId: input.config.operationId,
    auditEventId: input.auditEventId,
    actorOrganizationId: input.actorAttribution.organizationId,
    actorProviderBindingId: input.actorAttribution.providerBindingId,
    actorIdentityDigest: input.actorAttribution.actorIdentityDigest,
    idempotentReplay: input.idempotentReplay,
  };
}

export function assertProviderBindingCutoverConfig(config: ProviderBindingCutoverConfig): void {
  if (!config || typeof config !== "object" || !config.enabled || !UUID_PATTERN.test(config.operationId) || !config.operatorKeySha256 || !UUID_PATTERN.test(config.organizationId) || !config.organizationSlug || !UUID_PATTERN.test(config.expectedBetaProviderBindingId) || !config.production || typeof config.production !== "object") {
    throw new CloudDomainError("PROVIDER_CUTOVER_CONFIG_INVALID", "provider cutover configuration is incomplete", 500);
  }
  if (!/^[0-9a-f]{64}$/iu.test(config.operatorKeySha256)) throw new CloudDomainError("PROVIDER_CUTOVER_CONFIG_INVALID", "provider cutover operator key digest is invalid", 500);
  if (!/^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$/u.test(config.organizationSlug)) throw new CloudDomainError("PROVIDER_CUTOVER_CONFIG_INVALID", "provider cutover organization slug is invalid", 500);
  if (config.expectedBetaProviderBindingId === config.production.id) throw new CloudDomainError("PROVIDER_CUTOVER_CONFIG_INVALID", "provider cutover target ids must differ", 500);
  if (!UUID_PATTERN.test(config.production.id)) throw new CloudDomainError("PROVIDER_CUTOVER_CONFIG_INVALID", "provider cutover production provider id is invalid", 500);
  canonicalProviderMetadata(config.production);
}

export async function executeProviderBindingCutover(
  runtime: ProviderBindingCutoverRuntime,
  input: { operationId: string; operatorKey: string; identity: ValidatedCloudIdentity },
): Promise<ProviderBindingCutoverReadback> {
  assertProviderBindingCutoverConfig(runtime.config);
  if (input.operationId !== runtime.config.operationId) throw new CloudDomainError("OPERATOR_OPERATION_ID_INVALID", "provider cutover operation is not authorized", 403);
  if (!input.operatorKey || !matchesDigest(sha256Hex(input.operatorKey), runtime.config.operatorKeySha256)) throw new CloudDomainError("OPERATOR_KEY_INVALID", "provider cutover operator key is not authorized", 403);
  if (input.identity.organizationId !== runtime.config.organizationId) throw new CloudDomainError("PROVIDER_CUTOVER_ORGANIZATION_MISMATCH", "operator identity is outside the target organization", 403);
  return runtime.persistence.cutoverProviderBinding({
    config: runtime.config,
    actorUserId: null,
    actorAttribution: actorAttribution(input.identity, runtime.config.organizationId),
  });
}

export class PrismaProviderBindingCutoverStore implements ProviderBindingCutoverPersistence {
  constructor(private readonly prisma: PrismaClient) {}

  async cutoverProviderBinding(input: { config: ProviderBindingCutoverConfig; actorUserId: string | null; actorAttribution: ProviderBindingCutoverActorAttribution }): Promise<ProviderBindingCutoverReadback> {
    const config = input.config;
    assertProviderBindingCutoverConfig(config);
    if (input.actorAttribution.organizationId !== config.organizationId || !input.actorAttribution.providerBindingId || !/^[0-9a-f]{64}$/iu.test(input.actorAttribution.actorIdentityDigest)) {
      throw new CloudDomainError("PROVIDER_CUTOVER_ACTOR_INVALID", "provider cutover actor attribution is invalid", 403);
    }
    const production = canonicalProviderMetadata(config.production);
    const productionDigest = providerMetadataDigest(production);
    const requestDigest = digest({
      operationId: config.operationId,
      organizationId: config.organizationId,
      organizationSlug: config.organizationSlug,
      expectedBetaProviderBindingId: config.expectedBetaProviderBindingId,
      production,
    });
    try {
      const result = await this.prisma.$transaction(async (tx) => {
        const organization = await tx.organization.findUnique({ where: { id: config.organizationId }, select: { id: true, slug: true, active: true } });
        if (!organization || !organization.active || organization.slug !== config.organizationSlug) throw new CloudDomainError("PROVIDER_CUTOVER_ORGANIZATION_MISMATCH", "target organization identity is not proven", 409);
        const previous = await tx.organizationIdentityProvider.findUnique({ where: { id: config.expectedBetaProviderBindingId } }) as ProviderBindingRow | null;
        if (!previous || previous.organizationId !== config.organizationId) throw new CloudDomainError("PROVIDER_CUTOVER_EXPECTED_PROVIDER_MISSING", "expected Beta provider binding is missing or outside the target organization", 409);
        const existingAudit = await tx.auditEvent.findFirst({ where: { organizationId: config.organizationId, action: CUTOVER_ACTION, resourceType: CUTOVER_RESOURCE_TYPE, resourceId: config.operationId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
        if (existingAudit) {
          const metadata = existingAudit.metadata as Record<string, unknown>;
          if (metadata.requestDigest !== requestDigest || metadata.productionProviderId !== production.id || metadata.productionProviderDigest !== productionDigest) {
            throw new CloudDomainError("PROVIDER_CUTOVER_OPERATION_CONFLICT", "provider cutover operation id was reused with different metadata", 409);
          }
          const recordedActorAttribution: ProviderBindingCutoverActorAttribution = {
            organizationId: typeof metadata.actorOrganizationId === "string" ? metadata.actorOrganizationId : "",
            providerBindingId: typeof metadata.actorProviderBindingId === "string" ? metadata.actorProviderBindingId : "",
            actorIdentityDigest: typeof metadata.actorIdentityDigest === "string" ? metadata.actorIdentityDigest : "",
          };
          if (recordedActorAttribution.organizationId !== config.organizationId || !recordedActorAttribution.providerBindingId || !/^[0-9a-f]{64}$/iu.test(recordedActorAttribution.actorIdentityDigest)) {
            throw new CloudDomainError("PROVIDER_CUTOVER_OPERATION_CONFLICT", "provider cutover audit is missing valid actor attribution", 409);
          }
          const current = await tx.organizationIdentityProvider.findMany({ where: { organizationId: config.organizationId }, select: { id: true, organizationId: true, normalizedIssuer: true, canonicalAudience: true, jwksUri: true, authorizationEndpoint: true, tokenEndpoint: true, oauthClientId: true, oauthScopes: true, pkceMethod: true, redirectUri: true, enabled: true, resolutionMode: true, tenantClaimName: true, canonicalTenantClaimValue: true, allowedAlgorithms: true }, orderBy: { id: "asc" } }) as ProviderBindingRow[];
          const productionRow = current.find((row) => row.id === production.id);
          if (!productionRow || !productionRow.enabled || previous.enabled || !isDesktopCompatible(productionRow) || current.filter(isDesktopCompatible).length !== 1) throw new CloudDomainError("PROVIDER_CUTOVER_REPLAY_STATE_INVALID", "provider cutover audit exists but the current provider state is not the recorded final state", 409);
          assertExactRow(productionRow, config.organizationId, production);
          return mapReadback({ config, auditEventId: existingAudit.id, actorAttribution: recordedActorAttribution, idempotentReplay: true, compatibleProviderCount: current.filter(isDesktopCompatible).length });
        }
        if (!previous.enabled || !isDesktopCompatible(previous)) throw new CloudDomainError("PROVIDER_CUTOVER_EXPECTED_PROVIDER_STALE", "expected Beta provider binding is not the currently enabled Desktop provider", 409);
        const current = await tx.organizationIdentityProvider.findMany({ where: { organizationId: config.organizationId }, select: { id: true, organizationId: true, normalizedIssuer: true, canonicalAudience: true, jwksUri: true, authorizationEndpoint: true, tokenEndpoint: true, oauthClientId: true, oauthScopes: true, pkceMethod: true, redirectUri: true, enabled: true, resolutionMode: true, tenantClaimName: true, canonicalTenantClaimValue: true, allowedAlgorithms: true }, orderBy: { id: "asc" } }) as ProviderBindingRow[];
        const existingProduction = current.find((row) => row.id === production.id);
        if (existingProduction) {
          assertExactRow(existingProduction, config.organizationId, production);
          if (existingProduction.enabled) throw new CloudDomainError("PROVIDER_CUTOVER_AMBIGUOUS", "the production provider is already enabled alongside the expected Beta provider", 409);
        }
        if (current.filter(isDesktopCompatible).length !== 1) throw new CloudDomainError("PROVIDER_CUTOVER_AMBIGUOUS", "more than one Desktop-compatible provider is currently enabled", 409);
        if (!existingProduction) {
          await tx.organizationIdentityProvider.create({ data: { id: production.id, organizationId: config.organizationId, normalizedIssuer: production.normalizedIssuer, canonicalAudience: production.canonicalAudience, resolutionMode: "ISSUER_AUDIENCE_UNIQUE", tenantClaimName: null, canonicalTenantClaimValue: null, jwksUri: production.jwksUri, allowedAlgorithms: ["RS256"], authorizationEndpoint: production.authorizationEndpoint, tokenEndpoint: production.tokenEndpoint, oauthClientId: production.oauthClientId, oauthScopes: [...production.oauthScopes], pkceMethod: DESKTOP_PKCE_METHOD, redirectUri: DESKTOP_REDIRECT_URI, enabled: false } });
        }
        const disabled = await tx.organizationIdentityProvider.updateMany({ where: { id: config.expectedBetaProviderBindingId, organizationId: config.organizationId, enabled: true }, data: { enabled: false } });
        if (disabled.count !== 1) throw new CloudDomainError("PROVIDER_CUTOVER_PRECONDITION_CHANGED", "the expected Beta provider changed concurrently", 409);
        const enabled = await tx.organizationIdentityProvider.updateMany({ where: { id: production.id, organizationId: config.organizationId, enabled: false }, data: { enabled: true } });
        if (enabled.count !== 1) throw new CloudDomainError("PROVIDER_CUTOVER_PRECONDITION_CHANGED", "the production provider changed concurrently", 409);
        const after = await tx.organizationIdentityProvider.findMany({ where: { organizationId: config.organizationId }, select: { id: true, organizationId: true, normalizedIssuer: true, canonicalAudience: true, jwksUri: true, authorizationEndpoint: true, tokenEndpoint: true, oauthClientId: true, oauthScopes: true, pkceMethod: true, redirectUri: true, enabled: true, resolutionMode: true, tenantClaimName: true, canonicalTenantClaimValue: true, allowedAlgorithms: true }, orderBy: { id: "asc" } }) as ProviderBindingRow[];
        const compatibleProviderCount = after.filter(isDesktopCompatible).length;
        if (compatibleProviderCount !== 1 || !after.find((row) => row.id === production.id && row.enabled) || after.find((row) => row.id === config.expectedBetaProviderBindingId)?.enabled) throw new CloudDomainError("PROVIDER_CUTOVER_AMBIGUOUS", "provider cutover did not produce exactly one Desktop-compatible provider", 409);
        const audit = await tx.auditEvent.create({ data: { organizationId: config.organizationId, actorUserId: input.actorUserId, action: CUTOVER_ACTION, resourceType: CUTOVER_RESOURCE_TYPE, resourceId: config.operationId, metadata: { schemaVersion: 1, requestDigest, productionProviderId: production.id, previousProviderId: config.expectedBetaProviderBindingId, productionProviderDigest: productionDigest, previousDisposition: "DISABLED", productionDisposition: "ENABLED", compatibleProviderCount, actorOrganizationId: input.actorAttribution.organizationId, actorProviderBindingId: input.actorAttribution.providerBindingId, actorIdentityDigest: input.actorAttribution.actorIdentityDigest }, } });
        return mapReadback({ config, auditEventId: audit.id, actorAttribution: input.actorAttribution, idempotentReplay: false, compatibleProviderCount });
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      return result;
    } catch (error) {
      if (error instanceof CloudDomainError) throw error;
      if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === "P2002" || error.code === "P2034")) {
        throw new CloudDomainError("PROVIDER_CUTOVER_CONCURRENT_CONFLICT", "provider cutover lost a concurrent precondition race", 409);
      }
      throw error;
    }
  }
}
