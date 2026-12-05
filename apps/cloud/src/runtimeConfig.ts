import { createHash, createPublicKey } from "node:crypto";
import type { OwnerSubjectReadbackConfig, OwnerSubjectRebindConfig } from "./ownerSubjectRebindService.js";
import type { PlatformBootstrapConfig } from "./platformBootstrapService.js";
import type { BootstrapOauthConfig } from "./bootstrapOauthService.js";
import type { ProviderBindingReconciliationConfig } from "./providerBindingReconciliationService.js";
import type { NativeHumanAuthConfig } from "./nativeHumanAuthService.js";
import { parseNativePmResource, parseWorkspaceMcpResource } from "./nativePmOAuth.js";
import type { PasswordAuthConfig } from "./passwordAuthService.js";
import type { CloudflareEmailVerificationDeliveryConfig } from "./cloudflareEmailVerificationDelivery.js";
import type { OrphanDispositionSupervisorTrustedKey } from "./orphanDispositionSupervisorVerifier.js";
import { canonicalProviderReconciliationMetadata, CANONICAL_PROVIDER_ORGANIZATION_SLUG } from "./providerBindingReconciliationService.js";
import { isManagedTransportBootstrapHostname, MANAGED_TRANSPORT_BOOTSTRAP_DEFAULT_TTL_SECONDS, MANAGED_TRANSPORT_BOOTSTRAP_MAX_TTL_SECONDS } from "./managedTransportBootstrapService.js";
import { canonicalAudience, normalizeIssuer } from "@planloop/shared-contracts";
import { parseCandidateIntegrityApprovedRuntimeV1, type CandidateIntegrityApprovedRuntimeV1 } from "@planloop/shared-contracts";

const PLATFORM_BOOTSTRAP_ALLOWED_ALGORITHMS = new Set(["RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512", "EdDSA"]);

export interface CloudRuntimeConfig {
  /** Non-secret, server-owned artifact allowlist; never populated by request data. */
  candidateIntegrityApprovedRuntime?: CandidateIntegrityApprovedRuntimeV1 | null;
  /** Independently provisioned public trust roots; null keeps orphan operations fail-closed. */
  orphanDispositionSupervisorTrustedKeys: Readonly<Record<string, OrphanDispositionSupervisorTrustedKey>> | null;
  nodeEnv: string;
  databaseUrl: string | null;
  subjectHashSecret: string | null;
  subjectHashPreviousSecret: string | null;
  /** Explicit opt-in for the transport-only subject-hash execution plane. */
  subjectHashRuntimeEnabled: boolean;
  jwksCacheTtlSeconds: number;
  jwksTimeoutMs: number;
  jwksMaxResponseBytes: number;
  ownerSubjectRebind: OwnerSubjectRebindConfig | null;
  ownerSubjectReadback: OwnerSubjectReadbackConfig | null;
  platformBootstrap: PlatformBootstrapConfig | null;
  providerBindingReconciliation: ProviderBindingReconciliationConfig | null;
  nativeHumanAuth: NativeHumanAuthConfig | null;
  passwordAuth: PasswordAuthConfig | null;
  /** Non-secret delivery configuration; the API token is read only by the production wiring. */
  nativeHumanAuthDelivery: Omit<CloudflareEmailVerificationDeliveryConfig, "apiToken"> | null;
  /** Product human authentication is always PlanLoop native. */
  humanAuthMode: "NATIVE_ONLY";
  bootstrapOauth: BootstrapOauthConfig | null;
  managedTransportBootstrap: ManagedTransportBootstrapConfig | null;
  /** Exact Cloudflare Access audience for the original Plus MCP application. */
  originalMcpCloudflareAudience: string | null;
  secondStageWriterRecoveryTargetDigest?: string;
}

export interface ManagedTransportBootstrapConfig {
  enabled: true;
  tunnelHostname: string;
  ttlSeconds: number;
  /** Non-secret deployment identity used to construct the provider adapter. */
  cloudflare: {
    accountId: string;
    zoneId: string;
    managedBaseDomain: string;
  };
}

const DEFAULT_JWKS_CACHE_TTL_SECONDS = 300;
const DEFAULT_JWKS_TIMEOUT_MS = 5_000;
const DEFAULT_JWKS_MAX_RESPONSE_BYTES = 1_000_000;
const ORPHAN_SUPERVISOR_TRUST_ROOTS_ENV = "PLANLOOP_ORPHAN_DISPOSITION_SUPERVISOR_TRUST_ROOTS_JSON";
const ORPHAN_SUPERVISOR_TRUST_ROOTS_MAX_BYTES = 16_384;
const ORPHAN_SUPERVISOR_TRUST_ROOTS_MAX_KEYS = 32;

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
    targetUserId: assertUuid(requiredEnv(env, "OWNER_SUBJECT_REBIND_READBACK_TARGET_USER_ID", gate), "OWNER_SUBJECT_REBIND_READBACK_TARGET_USER_ID"),
    targetWorkspaceId: assertUuid(requiredEnv(env, "OWNER_SUBJECT_REBIND_READBACK_TARGET_WORKSPACE_ID", gate), "OWNER_SUBJECT_REBIND_READBACK_TARGET_WORKSPACE_ID"),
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

function boundedConfigText(value: string, name: string, maxBytes: number): string {
  const trimmed = value.trim();
  if (!trimmed || Buffer.byteLength(trimmed, "utf8") > maxBytes || /[\u0000-\u001f\u007f]/u.test(trimmed)) {
    throw new Error(`${name} is invalid`);
  }
  return trimmed;
}

function loadOrphanDispositionSupervisorTrustedKeys(
  env: NodeJS.ProcessEnv,
): Readonly<Record<string, OrphanDispositionSupervisorTrustedKey>> | null {
  const raw = env[ORPHAN_SUPERVISOR_TRUST_ROOTS_ENV];
  if (raw === undefined || raw.trim().length === 0) return null;
  if (Buffer.byteLength(raw, "utf8") > ORPHAN_SUPERVISOR_TRUST_ROOTS_MAX_BYTES) {
    throw new Error(`${ORPHAN_SUPERVISOR_TRUST_ROOTS_ENV} exceeds its configured size bound`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`${ORPHAN_SUPERVISOR_TRUST_ROOTS_ENV} must be valid JSON`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${ORPHAN_SUPERVISOR_TRUST_ROOTS_ENV} must be a key-id object`);
  }

  const entries = Object.entries(parsed as Record<string, unknown>);
  if (entries.length === 0 || entries.length > ORPHAN_SUPERVISOR_TRUST_ROOTS_MAX_KEYS) {
    throw new Error(`${ORPHAN_SUPERVISOR_TRUST_ROOTS_ENV} must contain between 1 and ${ORPHAN_SUPERVISOR_TRUST_ROOTS_MAX_KEYS} public keys`);
  }

  const trustedKeys: Record<string, OrphanDispositionSupervisorTrustedKey> = Object.create(null) as Record<string, OrphanDispositionSupervisorTrustedKey>;
  const fingerprints = new Set<string>();
  for (const [keyId, value] of entries) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u.test(keyId)) {
      throw new Error(`${ORPHAN_SUPERVISOR_TRUST_ROOTS_ENV} contains an invalid key ID`);
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error(`${ORPHAN_SUPERVISOR_TRUST_ROOTS_ENV} contains an invalid public-key entry`);
    }
    const entry = value as Record<string, unknown>;
    if (Object.keys(entry).length !== 2 || !Object.hasOwn(entry, "supervisorId") || !Object.hasOwn(entry, "publicKeyPem")) {
      throw new Error(`${ORPHAN_SUPERVISOR_TRUST_ROOTS_ENV} entries must contain only supervisorId and publicKeyPem`);
    }
    if (typeof entry.supervisorId !== "string") {
      throw new Error(`${ORPHAN_SUPERVISOR_TRUST_ROOTS_ENV} contains an invalid Supervisor ID`);
    }
    const supervisorId = boundedConfigText(entry.supervisorId, `${ORPHAN_SUPERVISOR_TRUST_ROOTS_ENV}.supervisorId`, 512);
    if (typeof entry.publicKeyPem !== "string") {
      throw new Error(`${ORPHAN_SUPERVISOR_TRUST_ROOTS_ENV} contains an invalid public key`);
    }
    const publicKeyPem = entry.publicKeyPem.trim();
    if (Buffer.byteLength(publicKeyPem, "utf8") > 4096
      || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(publicKeyPem)
      || !/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END PUBLIC KEY-----$/u.test(publicKeyPem)
      || /PRIVATE KEY/u.test(publicKeyPem)) {
      throw new Error(`${ORPHAN_SUPERVISOR_TRUST_ROOTS_ENV} accepts public-key PEM only`);
    }

    let publicKey: ReturnType<typeof createPublicKey>;
    try {
      publicKey = createPublicKey(publicKeyPem);
    } catch {
      throw new Error(`${ORPHAN_SUPERVISOR_TRUST_ROOTS_ENV} contains an invalid public key`);
    }
    if (publicKey.asymmetricKeyType !== "ed25519" || publicKey.type !== "public") {
      throw new Error(`${ORPHAN_SUPERVISOR_TRUST_ROOTS_ENV} accepts Ed25519 public keys only`);
    }
    const fingerprint = createHash("sha256").update(publicKey.export({ type: "spki", format: "der" })).digest("hex");
    if (fingerprints.has(fingerprint)) throw new Error(`${ORPHAN_SUPERVISOR_TRUST_ROOTS_ENV} contains duplicate public keys`);
    fingerprints.add(fingerprint);
    trustedKeys[keyId] = { supervisorId, publicKeyPem };
  }
  return Object.freeze(trustedKeys);
}

function boundedConfigSlug(value: string, name: string): string {
  const slug = boundedConfigText(value, name, 64).toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$/u.test(slug)) throw new Error(`${name} is invalid`);
  return slug;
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

function requiredCsv(env: NodeJS.ProcessEnv, name: string, gate: string): string[] {
  const value = requiredEnv(env, name, gate).split(",").map(item => item.trim()).filter(Boolean);
  if (value.length === 0) throw new Error(`${name} must contain at least one value`);
  return value;
}

function loadPlatformBootstrapConfig(env: NodeJS.ProcessEnv): PlatformBootstrapConfig | null {
  if (env.PLANLOOP_PLATFORM_BOOTSTRAP_ENABLED !== "true") return null;
  const gate = "PLANLOOP_PLATFORM_BOOTSTRAP_ENABLED";
  const firstUser = env.PLANLOOP_FIRST_USER_BOOTSTRAP_ENABLED === "true"
    ? {
      enabled: true as const,
      organizationId: assertUuid(requiredEnv(env, "PLANLOOP_FIRST_USER_BOOTSTRAP_ORGANIZATION_ID", "PLANLOOP_FIRST_USER_BOOTSTRAP_ENABLED"), "PLANLOOP_FIRST_USER_BOOTSTRAP_ORGANIZATION_ID"),
      organizationSlug: boundedConfigSlug(requiredEnv(env, "PLANLOOP_FIRST_USER_BOOTSTRAP_ORGANIZATION_SLUG", "PLANLOOP_FIRST_USER_BOOTSTRAP_ENABLED"), "PLANLOOP_FIRST_USER_BOOTSTRAP_ORGANIZATION_SLUG"),
      organizationDisplayName: boundedConfigText(requiredEnv(env, "PLANLOOP_FIRST_USER_BOOTSTRAP_ORGANIZATION_DISPLAY_NAME", "PLANLOOP_FIRST_USER_BOOTSTRAP_ENABLED"), "PLANLOOP_FIRST_USER_BOOTSTRAP_ORGANIZATION_DISPLAY_NAME", 256),
      workspaceSlug: boundedConfigSlug(requiredEnv(env, "PLANLOOP_FIRST_USER_BOOTSTRAP_WORKSPACE_SLUG", "PLANLOOP_FIRST_USER_BOOTSTRAP_ENABLED"), "PLANLOOP_FIRST_USER_BOOTSTRAP_WORKSPACE_SLUG"),
      workspaceDisplayName: boundedConfigText(requiredEnv(env, "PLANLOOP_FIRST_USER_BOOTSTRAP_WORKSPACE_DISPLAY_NAME", "PLANLOOP_FIRST_USER_BOOTSTRAP_ENABLED"), "PLANLOOP_FIRST_USER_BOOTSTRAP_WORKSPACE_DISPLAY_NAME", 256),
    }
    : undefined;

  // Native Initial Admin consumes the fixed firstUser target and the operator
  // key. Its scope has no upstream identity-provider or browser dependency.
  // The separate operator OIDC transport still requires an explicit trust root.
  const operatorTrustRootFieldNames = [
    "PLANLOOP_PLATFORM_BOOTSTRAP_RESOLUTION_MODE",
    "PLANLOOP_PLATFORM_BOOTSTRAP_ISSUER",
    "PLANLOOP_PLATFORM_BOOTSTRAP_AUDIENCE",
    "PLANLOOP_PLATFORM_BOOTSTRAP_JWKS_URI",
    "PLANLOOP_PLATFORM_BOOTSTRAP_ALLOWED_ALGORITHMS",
    "PLANLOOP_PLATFORM_BOOTSTRAP_AUTHORIZATION_ENDPOINT",
    "PLANLOOP_PLATFORM_BOOTSTRAP_TOKEN_ENDPOINT",
    "PLANLOOP_PLATFORM_BOOTSTRAP_OAUTH_CLIENT_ID",
    "PLANLOOP_PLATFORM_BOOTSTRAP_OAUTH_SCOPES",
    "PLANLOOP_PLATFORM_BOOTSTRAP_PKCE_METHOD",
    "PLANLOOP_PLATFORM_BOOTSTRAP_REDIRECT_URI",
    "PLANLOOP_PLATFORM_BOOTSTRAP_TENANT_CLAIM_NAME",
    "PLANLOOP_PLATFORM_BOOTSTRAP_TENANT_CLAIM_VALUE",
  ] as const;
  const operatorTrustRootRequested = firstUser === undefined
    || env.PLANLOOP_PLATFORM_BOOTSTRAP_OPERATOR_ENABLED === "true"
    || operatorTrustRootFieldNames.some(name => env[name] !== undefined);

  const config: PlatformBootstrapConfig = {
    enabled: true,
    operationId: assertUuid(requiredEnv(env, "PLANLOOP_PLATFORM_BOOTSTRAP_OPERATION_ID", gate), "PLANLOOP_PLATFORM_BOOTSTRAP_OPERATION_ID"),
    ...(firstUser ? { firstUser } : {}),
  };
  const operatorKeySha256 = env.PLANLOOP_PLATFORM_BOOTSTRAP_OPERATOR_KEY_SHA256 === undefined
    ? undefined
    : assertSha256Hex(env.PLANLOOP_PLATFORM_BOOTSTRAP_OPERATOR_KEY_SHA256, "PLANLOOP_PLATFORM_BOOTSTRAP_OPERATOR_KEY_SHA256");
  if (operatorKeySha256) config.operatorKeySha256 = operatorKeySha256;
  if (!operatorTrustRootRequested) return config;

  const resolutionMode = requiredEnv(env, "PLANLOOP_PLATFORM_BOOTSTRAP_RESOLUTION_MODE", gate);
  if (resolutionMode !== "ISSUER_AUDIENCE_UNIQUE" && resolutionMode !== "ISSUER_AUDIENCE_TENANT_CLAIM") {
    throw new Error("PLANLOOP_PLATFORM_BOOTSTRAP_RESOLUTION_MODE is invalid");
  }
  const httpsUrl = (name: string): string => {
    const value = requiredEnv(env, name, gate);
    try {
      const url = new URL(value);
      if (url.protocol !== "https:" || url.username || url.password || url.hash) throw new Error("not a safe https URL");
      return url.toString();
    } catch {
      throw new Error(`${name} must be a safe HTTPS URL`);
    }
  };
  const jwksUri = httpsUrl("PLANLOOP_PLATFORM_BOOTSTRAP_JWKS_URI");
  let normalizedIssuer: string;
  try {
    normalizedIssuer = normalizeIssuer(requiredEnv(env, "PLANLOOP_PLATFORM_BOOTSTRAP_ISSUER", gate));
  } catch {
    throw new Error("PLANLOOP_PLATFORM_BOOTSTRAP_ISSUER must be a canonical HTTPS issuer");
  }
  const canonicalAudienceValue = canonicalAudience(requiredEnv(env, "PLANLOOP_PLATFORM_BOOTSTRAP_AUDIENCE", gate));
  const allowedAlgorithms = requiredCsv(env, "PLANLOOP_PLATFORM_BOOTSTRAP_ALLOWED_ALGORITHMS", gate);
  if (allowedAlgorithms.some(algorithm => !PLATFORM_BOOTSTRAP_ALLOWED_ALGORITHMS.has(algorithm))) {
    throw new Error("PLANLOOP_PLATFORM_BOOTSTRAP_ALLOWED_ALGORITHMS contains an unsupported algorithm");
  }
  const tenantClaimName = env.PLANLOOP_PLATFORM_BOOTSTRAP_TENANT_CLAIM_NAME?.trim() || null;
  const canonicalTenantClaimValue = env.PLANLOOP_PLATFORM_BOOTSTRAP_TENANT_CLAIM_VALUE?.trim() || null;
  if (resolutionMode === "ISSUER_AUDIENCE_TENANT_CLAIM" && (!tenantClaimName || !canonicalTenantClaimValue)) {
    throw new Error("platform bootstrap tenant claim configuration is incomplete");
  }
  config.operatorKeySha256 = operatorKeySha256 ?? assertSha256Hex(requiredEnv(env, "PLANLOOP_PLATFORM_BOOTSTRAP_OPERATOR_KEY_SHA256", gate), "PLANLOOP_PLATFORM_BOOTSTRAP_OPERATOR_KEY_SHA256");
  config.trustRoot = {
    normalizedIssuer,
    canonicalAudience: canonicalAudienceValue,
    resolutionMode,
    tenantClaimName,
    canonicalTenantClaimValue,
    jwksUri,
    allowedAlgorithms,
    authorizationEndpoint: httpsUrl("PLANLOOP_PLATFORM_BOOTSTRAP_AUTHORIZATION_ENDPOINT"),
    tokenEndpoint: httpsUrl("PLANLOOP_PLATFORM_BOOTSTRAP_TOKEN_ENDPOINT"),
    oauthClientId: requiredEnv(env, "PLANLOOP_PLATFORM_BOOTSTRAP_OAUTH_CLIENT_ID", gate),
    oauthScopes: requiredCsv(env, "PLANLOOP_PLATFORM_BOOTSTRAP_OAUTH_SCOPES", gate),
    pkceMethod: requiredEnv(env, "PLANLOOP_PLATFORM_BOOTSTRAP_PKCE_METHOD", gate),
    redirectUri: httpsUrl("PLANLOOP_PLATFORM_BOOTSTRAP_REDIRECT_URI"),
  };
  return config;
}

function loadProviderBindingReconciliationConfig(env: NodeJS.ProcessEnv): ProviderBindingReconciliationConfig | null {
  if (env.PLANLOOP_PROVIDER_BINDING_RECONCILIATION_ENABLED !== "true") return null;
  const gate = "PLANLOOP_PROVIDER_BINDING_RECONCILIATION_ENABLED";
  const httpsUrl = (name: string): string => {
    const value = requiredEnv(env, name, gate);
    try {
      const url = new URL(value);
      if (url.protocol !== "https:" || url.username || url.password || url.hash || url.search) throw new Error("not a safe https URL");
      return url.toString().replace(/\/$/u, "");
    } catch {
      throw new Error(`${name} must be a safe HTTPS URL`);
    }
  };
  let normalizedIssuer: string;
  try {
    normalizedIssuer = normalizeIssuer(requiredEnv(env, "PLANLOOP_PROVIDER_BINDING_RECONCILIATION_ISSUER", gate));
  } catch {
    throw new Error("PLANLOOP_PROVIDER_BINDING_RECONCILIATION_ISSUER must be a canonical HTTPS issuer");
  }
  let audience: string;
  try {
    audience = canonicalAudience(requiredEnv(env, "PLANLOOP_PROVIDER_BINDING_RECONCILIATION_AUDIENCE", gate));
  } catch {
    throw new Error("PLANLOOP_PROVIDER_BINDING_RECONCILIATION_AUDIENCE must be canonical");
  }
  const metadata = canonicalProviderReconciliationMetadata({
    id: assertUuid(requiredEnv(env, "PLANLOOP_PROVIDER_BINDING_RECONCILIATION_PROVIDER_ID", gate), "PLANLOOP_PROVIDER_BINDING_RECONCILIATION_PROVIDER_ID"),
    normalizedIssuer,
    canonicalAudience: audience,
    jwksUri: httpsUrl("PLANLOOP_PROVIDER_BINDING_RECONCILIATION_JWKS_URI"),
    authorizationEndpoint: httpsUrl("PLANLOOP_PROVIDER_BINDING_RECONCILIATION_AUTHORIZATION_ENDPOINT"),
    tokenEndpoint: httpsUrl("PLANLOOP_PROVIDER_BINDING_RECONCILIATION_TOKEN_ENDPOINT"),
    oauthClientId: requiredEnv(env, "PLANLOOP_PROVIDER_BINDING_RECONCILIATION_OAUTH_CLIENT_ID", gate),
    oauthScopes: requiredCsv(env, "PLANLOOP_PROVIDER_BINDING_RECONCILIATION_OAUTH_SCOPES", gate),
  });
  return {
    enabled: true,
    operationId: assertUuid(requiredEnv(env, "PLANLOOP_PROVIDER_BINDING_RECONCILIATION_OPERATION_ID", gate), "PLANLOOP_PROVIDER_BINDING_RECONCILIATION_OPERATION_ID"),
    operatorKeySha256: assertSha256Hex(requiredEnv(env, "PLANLOOP_PROVIDER_BINDING_RECONCILIATION_OPERATOR_KEY_SHA256", gate), "PLANLOOP_PROVIDER_BINDING_RECONCILIATION_OPERATOR_KEY_SHA256"),
    organizationId: assertUuid(requiredEnv(env, "PLANLOOP_PROVIDER_BINDING_RECONCILIATION_ORGANIZATION_ID", gate), "PLANLOOP_PROVIDER_BINDING_RECONCILIATION_ORGANIZATION_ID"),
    organizationSlug: CANONICAL_PROVIDER_ORGANIZATION_SLUG,
    production: metadata,
  };
}

function loadHumanAuthMode(env: NodeJS.ProcessEnv): "NATIVE_ONLY" {
  const configured = env.PLANLOOP_HUMAN_AUTH_MODE?.trim().toUpperCase();
  if (configured && configured !== "NATIVE_ONLY") {
    throw new Error("PLANLOOP_HUMAN_AUTH_MODE must be NATIVE_ONLY; upstream human login is retired");
  }
  if (env.PLANLOOP_FIRST_PARTY_HUMAN_AUTH_ENABLED === "true" || env.PLANLOOP_FIRST_USER_CLAIM_ENABLED === "true") {
    throw new Error("legacy first-party human login and first-user claim configuration are retired");
  }
  return "NATIVE_ONLY";
}

function loadNativeHumanAuthConfig(
  env: NodeJS.ProcessEnv,
  subjectHashSecret: string | null,
  passwordAuthEnabled: boolean,
): { config: NativeHumanAuthConfig; delivery: Omit<CloudflareEmailVerificationDeliveryConfig, "apiToken"> | null } | null {
  if (env.PLANLOOP_NATIVE_HUMAN_AUTH_ENABLED !== "true") return null;
  const gate = "PLANLOOP_NATIVE_HUMAN_AUTH_ENABLED";
  const issuerValue = requiredEnv(env, "PLANLOOP_NATIVE_HUMAN_AUTH_ISSUER", gate);
  let issuer: string;
  try {
    const url = new URL(issuerValue);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) throw new Error("unsafe issuer");
    issuer = url.toString().replace(/\/$/u, "");
  } catch {
    throw new Error("PLANLOOP_NATIVE_HUMAN_AUTH_ISSUER must be a safe HTTPS issuer");
  }
  const audience = requiredEnv(env, "PLANLOOP_NATIVE_HUMAN_AUTH_AUDIENCE", gate);
  const pmResource = env.PLANLOOP_PM_OAUTH_RESOURCE?.trim();
  const workspaceMcpResource = env.PLANLOOP_WORKSPACE_MCP_OAUTH_RESOURCE?.trim();
  if ((pmResource || workspaceMcpResource) && (!passwordAuthEnabled || new URL(issuer).origin !== issuer)) {
    throw new Error("PlanLoop MCP OAuth requires native password authentication and an HTTPS origin issuer");
  }
  const organizationId = assertUuid(requiredEnv(env, "PLANLOOP_NATIVE_HUMAN_AUTH_ORGANIZATION_ID", gate), "PLANLOOP_NATIVE_HUMAN_AUTH_ORGANIZATION_ID");
  const signingSecret = requiredEnv(env, "PLANLOOP_NATIVE_HUMAN_AUTH_SIGNING_SECRET_V1", gate);
  if (Buffer.byteLength(signingSecret, "utf8") < 32) throw new Error("PLANLOOP_NATIVE_HUMAN_AUTH_SIGNING_SECRET_V1 must contain at least 256 bits");
  if (!subjectHashSecret) throw new Error(`${gate} requires SUBJECT_HASH_SECRET_V1`);
  const emailApiToken = env.PLANLOOP_CLOUDFLARE_EMAIL_API_TOKEN?.trim();
  let delivery: Omit<CloudflareEmailVerificationDeliveryConfig, "apiToken"> | null = null;
  if (emailApiToken) {
    const deliveryKind = (env.PLANLOOP_NATIVE_HUMAN_AUTH_DELIVERY ?? "CLOUDFLARE_EMAIL_SERVICE_REST_V1").trim().toUpperCase();
    if (deliveryKind !== "CLOUDFLARE_EMAIL_SERVICE_REST_V1") throw new Error("PLANLOOP_NATIVE_HUMAN_AUTH_DELIVERY must be CLOUDFLARE_EMAIL_SERVICE_REST_V1");
    const accountId = requiredEnv(env, "PLANLOOP_CLOUDFLARE_EMAIL_ACCOUNT_ID", gate).trim();
    const fromAddress = requiredEnv(env, "PLANLOOP_NATIVE_HUMAN_AUTH_FROM_ADDRESS", gate).trim();
    const apiBaseUrl = env.PLANLOOP_CLOUDFLARE_EMAIL_API_BASE_URL?.trim() || undefined;
    const timeoutMs = boundedInteger(env.PLANLOOP_NATIVE_HUMAN_AUTH_DELIVERY_TIMEOUT_MS, 5_000, "PLANLOOP_NATIVE_HUMAN_AUTH_DELIVERY_TIMEOUT_MS");
    if (timeoutMs > 10_000) throw new Error("PLANLOOP_NATIVE_HUMAN_AUTH_DELIVERY_TIMEOUT_MS exceeds the 10 second bound");
    const maxResponseBytes = boundedInteger(env.PLANLOOP_NATIVE_HUMAN_AUTH_DELIVERY_MAX_RESPONSE_BYTES, 65_536, "PLANLOOP_NATIVE_HUMAN_AUTH_DELIVERY_MAX_RESPONSE_BYTES");
    if (maxResponseBytes > 1_000_000) throw new Error("PLANLOOP_NATIVE_HUMAN_AUTH_DELIVERY_MAX_RESPONSE_BYTES exceeds its bound");
    delivery = { accountId, fromAddress, ...(apiBaseUrl ? { apiBaseUrl } : {}), timeoutMs, maxResponseBytes };
  } else if (!passwordAuthEnabled) {
    throw new Error(`${gate} requires PLANLOOP_CLOUDFLARE_EMAIL_API_TOKEN or PLANLOOP_PASSWORD_AUTH_ENABLED=true`);
  }
  return {
    config: {
      enabled: true,
      issuer,
      audience,
      organizationId,
      subjectHashSecret,
      signingSecret,
      ...(pmResource ? { pmOAuthResource: parseNativePmResource(pmResource) } : {}),
      ...(workspaceMcpResource ? { workspaceMcpOAuthResource: parseWorkspaceMcpResource(workspaceMcpResource) } : {}),
    },
    delivery,
  };
}

function loadPasswordAuthConfig(env: NodeJS.ProcessEnv): PasswordAuthConfig | null {
  if (env.PLANLOOP_PASSWORD_AUTH_ENABLED !== "true") return null;
  const gate = "PLANLOOP_PASSWORD_AUTH_ENABLED";
  if (env.PLANLOOP_NATIVE_HUMAN_AUTH_ENABLED !== "true") throw new Error(`${gate} requires PLANLOOP_NATIVE_HUMAN_AUTH_ENABLED=true`);
  return {
    enabled: true,
    maxAttempts: boundedInteger(env.PLANLOOP_PASSWORD_AUTH_MAX_ATTEMPTS, 5, "PLANLOOP_PASSWORD_AUTH_MAX_ATTEMPTS"),
    lockSeconds: boundedInteger(env.PLANLOOP_PASSWORD_AUTH_LOCK_SECONDS, 900, "PLANLOOP_PASSWORD_AUTH_LOCK_SECONDS"),
  };
}

function loadBootstrapOauthConfig(env: NodeJS.ProcessEnv, platformBootstrap: PlatformBootstrapConfig | null): BootstrapOauthConfig | null {
  if (env.PLANLOOP_BOOTSTRAP_OIDC_TRANSPORT_ENABLED !== "true") return null;
  const gate = "PLANLOOP_BOOTSTRAP_OIDC_TRANSPORT_ENABLED";
  if (!platformBootstrap?.trustRoot || !platformBootstrap.operatorKeySha256) throw new Error(`${gate} requires operator platform bootstrap trust-root configuration`);
  if (platformBootstrap.trustRoot.pkceMethod !== "S256") throw new Error(`${gate} requires PKCE_METHOD=S256`);
  const keyHex = requiredEnv(env, "PLANLOOP_BOOTSTRAP_OIDC_COOKIE_KEY_HEX", gate);
  if (!/^[0-9a-f]{64}$/i.test(keyHex)) throw new Error("PLANLOOP_BOOTSTRAP_OIDC_COOKIE_KEY_HEX must be a 256-bit hex key");
  const ttlSeconds = boundedInteger(env.PLANLOOP_BOOTSTRAP_OIDC_TTL_SECONDS, 300, "PLANLOOP_BOOTSTRAP_OIDC_TTL_SECONDS");
  if (ttlSeconds > 600) throw new Error("PLANLOOP_BOOTSTRAP_OIDC_TTL_SECONDS exceeds the 10 minute bound");
  return { enabled: true, cookieKey: Buffer.from(keyHex, "hex"), ttlSeconds };
}

function loadManagedTransportBootstrapConfig(env: NodeJS.ProcessEnv): ManagedTransportBootstrapConfig | null {
  // The short alias is accepted for local development; deployments should use
  // the fully-qualified bootstrap gate so issuer availability is explicit.
  const enabledName = env.PLANLOOP_MANAGED_TRANSPORT_BOOTSTRAP_ENABLED !== undefined
    ? "PLANLOOP_MANAGED_TRANSPORT_BOOTSTRAP_ENABLED"
    : "PLANLOOP_MANAGED_TRANSPORT_ENABLED";
  if (env[enabledName] !== "true") return null;
  const gate = enabledName;
  const hostname = (env.PLANLOOP_MANAGED_TRANSPORT_BOOTSTRAP_HOSTNAME ?? env.PLANLOOP_MANAGED_TRANSPORT_HOSTNAME)?.trim();
  if (!hostname || !isManagedTransportBootstrapHostname(hostname)) {
    throw new Error(`${gate} requires a valid managed transport hostname`);
  }
  const ttlSeconds = boundedInteger(
    env.PLANLOOP_MANAGED_TRANSPORT_BOOTSTRAP_TTL_SECONDS ?? env.PLANLOOP_MANAGED_TRANSPORT_TTL_SECONDS,
    MANAGED_TRANSPORT_BOOTSTRAP_DEFAULT_TTL_SECONDS,
    "PLANLOOP_MANAGED_TRANSPORT_BOOTSTRAP_TTL_SECONDS",
  );
  if (ttlSeconds > MANAGED_TRANSPORT_BOOTSTRAP_MAX_TTL_SECONDS) {
    throw new Error(`PLANLOOP_MANAGED_TRANSPORT_BOOTSTRAP_TTL_SECONDS exceeds the ${MANAGED_TRANSPORT_BOOTSTRAP_MAX_TTL_SECONDS} second bound`);
  }
  const accountId = requiredEnv(env, "PLANLOOP_CLOUDFLARE_ACCOUNT_ID", gate).trim();
  const zoneId = requiredEnv(env, "PLANLOOP_CLOUDFLARE_ZONE_ID", gate).trim();
  const apiToken = requiredEnv(env, "PLANLOOP_CLOUDFLARE_API_TOKEN", gate).trim();
  const managedBaseDomain = requiredEnv(env, "PLANLOOP_MANAGED_TRANSPORT_BASE_DOMAIN", gate).trim();
  if (!accountId) throw new Error("PLANLOOP_CLOUDFLARE_ACCOUNT_ID must not be empty");
  if (!zoneId) throw new Error("PLANLOOP_CLOUDFLARE_ZONE_ID must not be empty");
  if (!apiToken) throw new Error("PLANLOOP_CLOUDFLARE_API_TOKEN must not be empty");
  if (!managedBaseDomain || !isManagedTransportBootstrapHostname(managedBaseDomain)) {
    throw new Error("PLANLOOP_MANAGED_TRANSPORT_BASE_DOMAIN must be a valid managed transport hostname");
  }
  return {
    enabled: true,
    tunnelHostname: hostname,
    ttlSeconds,
    cloudflare: { accountId, zoneId, managedBaseDomain },
  };
}

export function loadRuntimeConfig(env: NodeJS.ProcessEnv = process.env): CloudRuntimeConfig {
  const nodeEnv = env.NODE_ENV ?? "development";
  const databaseUrl = env.DATABASE_URL ?? null;
  const subjectHashSecret = env.SUBJECT_HASH_SECRET_V1 ?? null;
  const subjectHashPreviousSecret = env.SUBJECT_HASH_SECRET_PREVIOUS_V1 ?? null;
  const subjectHashRuntimeEnabled = env.PLANLOOP_SUBJECT_HASH_RUNTIME_ENABLED === "true";

  if (nodeEnv !== "test" && !databaseUrl) {
    throw new Error("DATABASE_URL is required outside test");
  }
  if (nodeEnv !== "test" && !subjectHashSecret) {
    throw new Error("SUBJECT_HASH_SECRET_V1 is required outside test");
  }
  if (subjectHashSecret && Buffer.byteLength(subjectHashSecret, "utf8") < 32) {
    throw new Error("SUBJECT_HASH_SECRET_V1 must contain at least 256 bits");
  }
  if (subjectHashPreviousSecret && Buffer.byteLength(subjectHashPreviousSecret, "utf8") < 32) {
    throw new Error("SUBJECT_HASH_SECRET_PREVIOUS_V1 must contain at least 256 bits");
  }
  if (subjectHashPreviousSecret && !subjectHashSecret) {
    throw new Error("SUBJECT_HASH_SECRET_PREVIOUS_V1 requires SUBJECT_HASH_SECRET_V1");
  }
  if (subjectHashSecret && subjectHashPreviousSecret && subjectHashSecret === subjectHashPreviousSecret) {
    throw new Error("SUBJECT_HASH_SECRET_PREVIOUS_V1 must differ from SUBJECT_HASH_SECRET_V1");
  }
  if (subjectHashRuntimeEnabled && !subjectHashPreviousSecret) {
    throw new Error("PLANLOOP_SUBJECT_HASH_RUNTIME_ENABLED requires SUBJECT_HASH_SECRET_PREVIOUS_V1");
  }
  if (env.PLANLOOP_INTERNAL_BETA_RECOVERY_HEADER_FILE) {
    throw new Error("internal beta membership recovery is retired");
  }

  const platformBootstrap = loadPlatformBootstrapConfig(env);
  const providerBindingReconciliation = loadProviderBindingReconciliationConfig(env);
  const humanAuthMode = loadHumanAuthMode(env);
  const passwordAuth = loadPasswordAuthConfig(env);
  const nativeHumanAuth = loadNativeHumanAuthConfig(env, subjectHashSecret, passwordAuth !== null);
  if (env.PLANLOOP_PM_OAUTH_RESOURCE?.trim() && !nativeHumanAuth) throw new Error("PLANLOOP_PM_OAUTH_RESOURCE requires native human authentication");
  if (env.PLANLOOP_WORKSPACE_MCP_OAUTH_RESOURCE?.trim() && !nativeHumanAuth) throw new Error("PLANLOOP_WORKSPACE_MCP_OAUTH_RESOURCE requires native human authentication");
  if (platformBootstrap?.firstUser && nativeHumanAuth && platformBootstrap.firstUser.organizationId !== nativeHumanAuth.config.organizationId) {
    throw new Error("PLANLOOP_FIRST_USER_BOOTSTRAP_ORGANIZATION_ID must match the native human auth organization");
  }
  const secondStageTarget = env.PLANLOOP_WRITER_SECOND_STAGE_RECOVERY_TARGET_SHA256;
  const secondStageWriterRecoveryTargetDigest = secondStageTarget === undefined ? undefined
    : assertSha256Hex(secondStageTarget, "PLANLOOP_WRITER_SECOND_STAGE_RECOVERY_TARGET_SHA256");
  const candidateRuntime = env.PLANLOOP_CANDIDATE_INTEGRITY_APPROVED_RUNTIME_V1;
  if (candidateRuntime && Buffer.byteLength(candidateRuntime, "utf8") > 4096) throw new Error("candidate integrity approved runtime exceeds its bound");
  const orphanDispositionSupervisorTrustedKeys = loadOrphanDispositionSupervisorTrustedKeys(env);
  return {
    candidateIntegrityApprovedRuntime: candidateRuntime ? parseCandidateIntegrityApprovedRuntimeV1(JSON.parse(candidateRuntime)) : null,
    orphanDispositionSupervisorTrustedKeys,
    nodeEnv,
    databaseUrl,
    subjectHashSecret,
    subjectHashPreviousSecret,
    subjectHashRuntimeEnabled,
    jwksCacheTtlSeconds: boundedInteger(env.JWKS_CACHE_TTL_SECONDS, DEFAULT_JWKS_CACHE_TTL_SECONDS, "JWKS_CACHE_TTL_SECONDS"),
    jwksTimeoutMs: boundedInteger(env.JWKS_TIMEOUT_MS, DEFAULT_JWKS_TIMEOUT_MS, "JWKS_TIMEOUT_MS"),
    jwksMaxResponseBytes: boundedInteger(env.JWKS_MAX_RESPONSE_BYTES, DEFAULT_JWKS_MAX_RESPONSE_BYTES, "JWKS_MAX_RESPONSE_BYTES"),
    ownerSubjectRebind: loadOwnerSubjectRebindConfig(env),
    ownerSubjectReadback: loadOwnerSubjectReadbackConfig(env),
    platformBootstrap,
    providerBindingReconciliation,
    nativeHumanAuth: nativeHumanAuth?.config ?? null,
    passwordAuth,
    nativeHumanAuthDelivery: nativeHumanAuth?.delivery ?? null,
    humanAuthMode,
    bootstrapOauth: loadBootstrapOauthConfig(env, platformBootstrap),
    managedTransportBootstrap: loadManagedTransportBootstrapConfig(env),
    originalMcpCloudflareAudience: env.PLANLOOP_ORIGINAL_MCP_CLOUDFLARE_AUDIENCE === undefined
      ? null
      : assertSha256Hex(env.PLANLOOP_ORIGINAL_MCP_CLOUDFLARE_AUDIENCE, "PLANLOOP_ORIGINAL_MCP_CLOUDFLARE_AUDIENCE"),
    ...(secondStageWriterRecoveryTargetDigest ? { secondStageWriterRecoveryTargetDigest } : {}),
  };
}
