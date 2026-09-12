import type { OwnerSubjectReadbackConfig, OwnerSubjectRebindConfig } from "./ownerSubjectRebindService.js";
import type { PlatformBootstrapConfig } from "./platformBootstrapService.js";
import type { BootstrapOauthConfig } from "./bootstrapOauthService.js";
import type { ProviderBindingCutoverConfig } from "./providerBindingCutoverService.js";
import type { ProspectiveProviderIdentityPreflightConfig } from "./prospectiveProviderIdentityPreflightService.js";
import type { PlanLoopAccountAuthConfig } from "./accountAuthService.js";
import { PLANLOOP_AUTH_REDIRECT_URI, PLANLOOP_AUTH_TOKEN_ISSUER } from "./accountAuthService.js";
import { canonicalAudience, normalizeIssuer } from "@planloop/shared-contracts";

const PLATFORM_BOOTSTRAP_ALLOWED_ALGORITHMS = new Set(["RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512", "EdDSA"]);

export interface CloudRuntimeConfig {
  nodeEnv: string;
  databaseUrl: string | null;
  subjectHashSecret: string | null;
  subjectHashPreviousSecret: string | null;
  /** Explicit opt-in for the transport-only subject-hash execution plane. */
  subjectHashRuntimeEnabled: boolean;
  internalBetaRecoveryHeaderFile: string | null;
  jwksCacheTtlSeconds: number;
  jwksTimeoutMs: number;
  jwksMaxResponseBytes: number;
  ownerSubjectRebind: OwnerSubjectRebindConfig | null;
  ownerSubjectReadback: OwnerSubjectReadbackConfig | null;
  providerBindingCutover: ProviderBindingCutoverConfig | null;
  prospectiveProviderIdentityPreflight: ProspectiveProviderIdentityPreflightConfig | null;
  platformBootstrap: PlatformBootstrapConfig | null;
  bootstrapOauth: BootstrapOauthConfig | null;
  accountAuth: PlanLoopAccountAuthConfig | null;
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

function loadProviderBindingCutoverConfig(env: NodeJS.ProcessEnv): ProviderBindingCutoverConfig | null {
  if (env.PLANLOOP_PROVIDER_BINDING_CUTOVER_ENABLED !== "true") return null;
  const gate = "PLANLOOP_PROVIDER_BINDING_CUTOVER_ENABLED";
  const safeHttpsUrl = (name: string): string => {
    const value = requiredEnv(env, name, gate);
    try {
      const url = new URL(value);
      if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) throw new Error("unsafe URL");
      return url.toString().replace(/\/$/u, "");
    } catch {
      throw new Error(`${name} must be a credential-free HTTPS URL`);
    }
  };
  let normalizedIssuer: string;
  try {
    normalizedIssuer = normalizeIssuer(safeHttpsUrl("PLANLOOP_PROVIDER_BINDING_CUTOVER_PRODUCTION_ISSUER"));
  } catch {
    throw new Error("PLANLOOP_PROVIDER_BINDING_CUTOVER_PRODUCTION_ISSUER must be a canonical HTTPS issuer");
  }
  const issuerURL = new URL(normalizedIssuer);
  if (!issuerURL.hostname.endsWith(".cloudflareaccess.com")) throw new Error("PLANLOOP_PROVIDER_BINDING_CUTOVER_PRODUCTION_ISSUER must be a Cloudflare Access issuer");
  const canonicalAudienceValue = canonicalAudience(requiredEnv(env, "PLANLOOP_PROVIDER_BINDING_CUTOVER_PRODUCTION_AUDIENCE", gate));
  const jwksUri = safeHttpsUrl("PLANLOOP_PROVIDER_BINDING_CUTOVER_PRODUCTION_JWKS_URI");
  const authorizationEndpoint = safeHttpsUrl("PLANLOOP_PROVIDER_BINDING_CUTOVER_PRODUCTION_AUTHORIZATION_ENDPOINT");
  const tokenEndpoint = safeHttpsUrl("PLANLOOP_PROVIDER_BINDING_CUTOVER_PRODUCTION_TOKEN_ENDPOINT");
  for (const [name, value] of [["JWKS_URI", jwksUri], ["AUTHORIZATION_ENDPOINT", authorizationEndpoint], ["TOKEN_ENDPOINT", tokenEndpoint]] as const) {
    if (new URL(value).origin !== issuerURL.origin) throw new Error(`PLANLOOP_PROVIDER_BINDING_CUTOVER_PRODUCTION_${name} must share the issuer origin`);
  }
  const organizationSlug = requiredEnv(env, "PLANLOOP_PROVIDER_BINDING_CUTOVER_ORGANIZATION_SLUG", gate).trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$/u.test(organizationSlug)) throw new Error("PLANLOOP_PROVIDER_BINDING_CUTOVER_ORGANIZATION_SLUG is invalid");
  const redirectUri = "com.planloop.desktop://oauth/callback" as const;
  const oauthScopes = requiredCsv(env, "PLANLOOP_PROVIDER_BINDING_CUTOVER_PRODUCTION_OAUTH_SCOPES", gate);
  if (!oauthScopes.includes("openid")) throw new Error("PLANLOOP_PROVIDER_BINDING_CUTOVER_PRODUCTION_OAUTH_SCOPES must include openid");
  return {
    enabled: true,
    operationId: assertUuid(requiredEnv(env, "PLANLOOP_PROVIDER_BINDING_CUTOVER_OPERATION_ID", gate), "PLANLOOP_PROVIDER_BINDING_CUTOVER_OPERATION_ID"),
    operatorKeySha256: assertSha256Hex(requiredEnv(env, "PLANLOOP_PROVIDER_BINDING_CUTOVER_OPERATOR_KEY_SHA256", gate), "PLANLOOP_PROVIDER_BINDING_CUTOVER_OPERATOR_KEY_SHA256"),
    organizationId: assertUuid(requiredEnv(env, "PLANLOOP_PROVIDER_BINDING_CUTOVER_ORGANIZATION_ID", gate), "PLANLOOP_PROVIDER_BINDING_CUTOVER_ORGANIZATION_ID"),
    organizationSlug,
    expectedBetaProviderBindingId: assertUuid(requiredEnv(env, "PLANLOOP_PROVIDER_BINDING_CUTOVER_EXPECTED_BETA_PROVIDER_BINDING_ID", gate), "PLANLOOP_PROVIDER_BINDING_CUTOVER_EXPECTED_BETA_PROVIDER_BINDING_ID"),
    production: {
      id: assertUuid(requiredEnv(env, "PLANLOOP_PROVIDER_BINDING_CUTOVER_PRODUCTION_PROVIDER_BINDING_ID", gate), "PLANLOOP_PROVIDER_BINDING_CUTOVER_PRODUCTION_PROVIDER_BINDING_ID"),
      normalizedIssuer,
      canonicalAudience: canonicalAudienceValue,
      jwksUri,
      authorizationEndpoint,
      tokenEndpoint,
      oauthClientId: requiredEnv(env, "PLANLOOP_PROVIDER_BINDING_CUTOVER_PRODUCTION_OAUTH_CLIENT_ID", gate),
      oauthScopes,
      redirectUri,
    },
  };
}

function loadProspectiveProviderIdentityPreflightConfig(
  env: NodeJS.ProcessEnv,
  providerBindingCutover: ProviderBindingCutoverConfig | null,
): ProspectiveProviderIdentityPreflightConfig | null {
  if (env.PLANLOOP_PROSPECTIVE_PROVIDER_IDENTITY_PREFLIGHT_ENABLED !== "true") return null;
  const gate = "PLANLOOP_PROSPECTIVE_PROVIDER_IDENTITY_PREFLIGHT_ENABLED";
  if (!providerBindingCutover) {
    throw new Error(`${gate} requires PLANLOOP_PROVIDER_BINDING_CUTOVER_ENABLED=true so approved Production metadata has one source`);
  }
  return {
    enabled: true,
    operationId: assertUuid(requiredEnv(env, "PLANLOOP_PROSPECTIVE_PROVIDER_IDENTITY_PREFLIGHT_OPERATION_ID", gate), "PLANLOOP_PROSPECTIVE_PROVIDER_IDENTITY_PREFLIGHT_OPERATION_ID"),
    operatorKeySha256: assertSha256Hex(requiredEnv(env, "PLANLOOP_PROSPECTIVE_PROVIDER_IDENTITY_PREFLIGHT_OPERATOR_KEY_SHA256", gate), "PLANLOOP_PROSPECTIVE_PROVIDER_IDENTITY_PREFLIGHT_OPERATOR_KEY_SHA256"),
    organizationId: providerBindingCutover.organizationId,
    organizationSlug: providerBindingCutover.organizationSlug,
    targetUserId: assertUuid(requiredEnv(env, "PLANLOOP_PROSPECTIVE_PROVIDER_IDENTITY_PREFLIGHT_TARGET_USER_ID", gate), "PLANLOOP_PROSPECTIVE_PROVIDER_IDENTITY_PREFLIGHT_TARGET_USER_ID"),
    targetWorkspaceId: assertUuid(requiredEnv(env, "PLANLOOP_PROSPECTIVE_PROVIDER_IDENTITY_PREFLIGHT_TARGET_WORKSPACE_ID", gate), "PLANLOOP_PROSPECTIVE_PROVIDER_IDENTITY_PREFLIGHT_TARGET_WORKSPACE_ID"),
    production: providerBindingCutover.production,
  };
}

function loadPlatformBootstrapConfig(env: NodeJS.ProcessEnv): PlatformBootstrapConfig | null {
  if (env.PLANLOOP_PLATFORM_BOOTSTRAP_ENABLED !== "true") return null;
  const gate = "PLANLOOP_PLATFORM_BOOTSTRAP_ENABLED";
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
  return {
    enabled: true,
    operationId: assertUuid(requiredEnv(env, "PLANLOOP_PLATFORM_BOOTSTRAP_OPERATION_ID", gate), "PLANLOOP_PLATFORM_BOOTSTRAP_OPERATION_ID"),
    operatorKeySha256: assertSha256Hex(requiredEnv(env, "PLANLOOP_PLATFORM_BOOTSTRAP_OPERATOR_KEY_SHA256", gate), "PLANLOOP_PLATFORM_BOOTSTRAP_OPERATOR_KEY_SHA256"),
    trustRoot: {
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
    },
  };
}

function loadBootstrapOauthConfig(env: NodeJS.ProcessEnv, platformBootstrap: PlatformBootstrapConfig | null): BootstrapOauthConfig | null {
  if (env.PLANLOOP_BOOTSTRAP_OIDC_TRANSPORT_ENABLED !== "true") return null;
  const gate = "PLANLOOP_BOOTSTRAP_OIDC_TRANSPORT_ENABLED";
  if (!platformBootstrap) throw new Error(`${gate} requires PLANLOOP_PLATFORM_BOOTSTRAP_ENABLED=true`);
  if (platformBootstrap.trustRoot.pkceMethod !== "S256") throw new Error(`${gate} requires PKCE_METHOD=S256`);
  const keyHex = requiredEnv(env, "PLANLOOP_BOOTSTRAP_OIDC_COOKIE_KEY_HEX", gate);
  if (!/^[0-9a-f]{64}$/i.test(keyHex)) throw new Error("PLANLOOP_BOOTSTRAP_OIDC_COOKIE_KEY_HEX must be a 256-bit hex key");
  const ttlSeconds = boundedInteger(env.PLANLOOP_BOOTSTRAP_OIDC_TTL_SECONDS, 300, "PLANLOOP_BOOTSTRAP_OIDC_TTL_SECONDS");
  if (ttlSeconds > 600) throw new Error("PLANLOOP_BOOTSTRAP_OIDC_TTL_SECONDS exceeds the 10 minute bound");
  return { enabled: true, cookieKey: Buffer.from(keyHex, "hex"), ttlSeconds };
}

function loadAccountAuthConfig(env: NodeJS.ProcessEnv, subjectHashSecret: string | null): PlanLoopAccountAuthConfig | null {
  if (env.PLANLOOP_ACCOUNT_AUTH_ENABLED !== "true") return null;
  const gate = "PLANLOOP_ACCOUNT_AUTH_ENABLED";
  const required = (name: string): string => requiredEnv(env, name, gate).trim();
  const httpsUrl = (name: string): string => {
    const value = required(name);
    try {
      const url = new URL(value);
      if (url.protocol !== "https:" || url.username || url.password || url.hash || url.search) throw new Error("unsafe URL");
      return url.toString().replace(/\/$/u, "");
    } catch {
      throw new Error(`${name} must be a credential-free HTTPS URL`);
    }
  };
  const organizationId = assertUuid(required("PLANLOOP_ACCOUNT_AUTH_ORGANIZATION_ID"), "PLANLOOP_ACCOUNT_AUTH_ORGANIZATION_ID");
  const organizationSlug = required("PLANLOOP_ACCOUNT_AUTH_ORGANIZATION_SLUG").toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$/u.test(organizationSlug)) throw new Error("PLANLOOP_ACCOUNT_AUTH_ORGANIZATION_SLUG is invalid");
  const issuer = normalizeIssuer(httpsUrl("PLANLOOP_AUTH0_ISSUER"));
  const authorizationEndpoint = httpsUrl("PLANLOOP_AUTH0_AUTHORIZATION_ENDPOINT");
  const auth0TokenEndpoint = httpsUrl("PLANLOOP_AUTH0_TOKEN_ENDPOINT");
  const jwksUri = httpsUrl("PLANLOOP_AUTH0_JWKS_URI");
  const issuerOrigin = new URL(issuer).origin;
  for (const [name, value] of [["PLANLOOP_AUTH0_AUTHORIZATION_ENDPOINT", authorizationEndpoint], ["PLANLOOP_AUTH0_TOKEN_ENDPOINT", auth0TokenEndpoint], ["PLANLOOP_AUTH0_JWKS_URI", jwksUri]] as const) {
    if (new URL(value).origin !== issuerOrigin) throw new Error(`${name} must share the Auth0 issuer origin`);
  }
  const tokenEndpoint = httpsUrl("PLANLOOP_ACCOUNT_AUTH_TOKEN_ENDPOINT");
  const scopes = required("PLANLOOP_AUTH0_SCOPES").split(",").map(value => value.trim()).filter(Boolean);
  if (!scopes.includes("openid")) throw new Error("PLANLOOP_AUTH0_SCOPES must include openid");
  if (!subjectHashSecret) throw new Error(`${gate} requires SUBJECT_HASH_SECRET_V1`);
  const signingSecretValue = required("PLANLOOP_AUTH_SIGNING_SECRET");
  if (Buffer.byteLength(signingSecretValue, "utf8") < 32) throw new Error("PLANLOOP_AUTH_SIGNING_SECRET must contain at least 256 bits");
  const tokenIssuer = env.PLANLOOP_AUTH_TOKEN_ISSUER?.trim() || PLANLOOP_AUTH_TOKEN_ISSUER;
  const tokenAudience = env.PLANLOOP_AUTH_TOKEN_AUDIENCE?.trim() || "planloop-desktop";
  const providerBindingId = env.PLANLOOP_ACCOUNT_AUTH_PROVIDER_BINDING_ID?.trim() || "planloop-account-auth-v1";
  return {
    enabled: true,
    providerBindingId,
    organizationId,
    organizationSlug,
    authorizationEndpoint,
    auth0TokenEndpoint,
    tokenEndpoint,
    clientId: required("PLANLOOP_AUTH0_CLIENT_ID"),
    audience: required("PLANLOOP_AUTH0_AUDIENCE"),
    issuer,
    jwksUri,
    scopes,
    redirectUri: PLANLOOP_AUTH_REDIRECT_URI,
    tokenIssuer,
    tokenAudience,
    signingSecret: Buffer.from(signingSecretValue, "utf8"),
    subjectHashSecret,
    accessTokenTtlSeconds: boundedInteger(env.PLANLOOP_AUTH_ACCESS_TOKEN_TTL_SECONDS, 600, "PLANLOOP_AUTH_ACCESS_TOKEN_TTL_SECONDS"),
    sessionTtlSeconds: boundedInteger(env.PLANLOOP_AUTH_SESSION_TTL_SECONDS, 2_592_000, "PLANLOOP_AUTH_SESSION_TTL_SECONDS"),
    grantTtlSeconds: boundedInteger(env.PLANLOOP_AUTH_GRANT_TTL_SECONDS, 300, "PLANLOOP_AUTH_GRANT_TTL_SECONDS"),
  };
}

export function loadRuntimeConfig(env: NodeJS.ProcessEnv = process.env): CloudRuntimeConfig {
  const nodeEnv = env.NODE_ENV ?? "development";
  const databaseUrl = env.DATABASE_URL ?? null;
  const subjectHashSecret = env.SUBJECT_HASH_SECRET_V1 ?? null;
  const subjectHashPreviousSecret = env.SUBJECT_HASH_SECRET_PREVIOUS_V1 ?? null;
  const subjectHashRuntimeEnabled = env.PLANLOOP_SUBJECT_HASH_RUNTIME_ENABLED === "true";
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
  if (nodeEnv === "production" && internalBetaRecoveryHeaderFile) {
    throw new Error("internal beta recovery header is forbidden in production");
  }

  const platformBootstrap = loadPlatformBootstrapConfig(env);
  const accountAuth = loadAccountAuthConfig(env, subjectHashSecret);
  const providerBindingCutover = loadProviderBindingCutoverConfig(env);
  return {
    nodeEnv,
    databaseUrl,
    subjectHashSecret,
    subjectHashPreviousSecret,
    subjectHashRuntimeEnabled,
    internalBetaRecoveryHeaderFile,
    jwksCacheTtlSeconds: boundedInteger(env.JWKS_CACHE_TTL_SECONDS, DEFAULT_JWKS_CACHE_TTL_SECONDS, "JWKS_CACHE_TTL_SECONDS"),
    jwksTimeoutMs: boundedInteger(env.JWKS_TIMEOUT_MS, DEFAULT_JWKS_TIMEOUT_MS, "JWKS_TIMEOUT_MS"),
    jwksMaxResponseBytes: boundedInteger(env.JWKS_MAX_RESPONSE_BYTES, DEFAULT_JWKS_MAX_RESPONSE_BYTES, "JWKS_MAX_RESPONSE_BYTES"),
    ownerSubjectRebind: loadOwnerSubjectRebindConfig(env),
    ownerSubjectReadback: loadOwnerSubjectReadbackConfig(env),
    providerBindingCutover,
    prospectiveProviderIdentityPreflight: loadProspectiveProviderIdentityPreflightConfig(env, providerBindingCutover),
    platformBootstrap,
    bootstrapOauth: loadBootstrapOauthConfig(env, platformBootstrap),
    accountAuth,
  };
}
