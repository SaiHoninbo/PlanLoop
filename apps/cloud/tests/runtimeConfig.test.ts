import { describe, expect, it } from "vitest";
import { loadRuntimeConfig } from "../src/runtimeConfig.js";
import { createNativeHumanAuthProductionWiring } from "../src/server.js";

describe("cloud runtime configuration", () => {
  it("requires database and subject hash secrets outside test", () => {
    expect(() => loadRuntimeConfig({ NODE_ENV: "staging" })).toThrowError("DATABASE_URL");
    expect(() => loadRuntimeConfig({ NODE_ENV: "staging", DATABASE_URL: "postgresql://staging" })).toThrowError("SUBJECT_HASH_SECRET_V1");
  });

  it("loads bounded JWKS defaults for a valid non-test environment", () => {
    const config = loadRuntimeConfig({
      NODE_ENV: "staging",
      DATABASE_URL: "postgresql://staging",
      SUBJECT_HASH_SECRET_V1: "12345678901234567890123456789012",
    });

    expect(config.jwksCacheTtlSeconds).toBe(300);
    expect(config.jwksTimeoutMs).toBe(5000);
    expect(config.jwksMaxResponseBytes).toBeGreaterThan(0);
    expect(config.internalBetaRecoveryHeaderFile).toBeNull();
    expect(config.subjectHashPreviousSecret).toBeNull();
    expect(config.subjectHashRuntimeEnabled).toBe(false);
    expect(config.managedTransportBootstrap).toBeNull();
    expect(config.humanAuthMode).toBe("LEGACY_COMPAT");
  });

  it("defaults production normal-user auth to native-only and accepts explicit legacy compatibility", () => {
    const production = loadRuntimeConfig({
      NODE_ENV: "production",
      DATABASE_URL: "postgresql://production",
      SUBJECT_HASH_SECRET_V1: "12345678901234567890123456789012",
    });
    expect(production.humanAuthMode).toBe("NATIVE_ONLY");
    expect(loadRuntimeConfig({ NODE_ENV: "test", PLANLOOP_HUMAN_AUTH_MODE: "LEGACY_COMPAT" }).humanAuthMode).toBe("LEGACY_COMPAT");
    expect(loadRuntimeConfig({ NODE_ENV: "test", PLANLOOP_HUMAN_AUTH_MODE: "NATIVE_ONLY" }).humanAuthMode).toBe("NATIVE_ONLY");
    expect(() => loadRuntimeConfig({ NODE_ENV: "test", PLANLOOP_HUMAN_AUTH_MODE: "upstream" })).toThrowError("PLANLOOP_HUMAN_AUTH_MODE");
  });

  it("loads native Human Auth without placing the delivery secret in runtime config and wires durable dependencies", () => {
    const env = {
      NODE_ENV: "staging",
      DATABASE_URL: "postgresql://staging",
      SUBJECT_HASH_SECRET_V1: "12345678901234567890123456789012",
      PLANLOOP_NATIVE_HUMAN_AUTH_ENABLED: "true",
      PLANLOOP_NATIVE_HUMAN_AUTH_ISSUER: "https://auth.planloop.example",
      PLANLOOP_NATIVE_HUMAN_AUTH_AUDIENCE: "planloop-desktop",
      PLANLOOP_NATIVE_HUMAN_AUTH_ORGANIZATION_ID: "00000000-0000-4000-8000-000000000001",
      PLANLOOP_NATIVE_HUMAN_AUTH_SIGNING_SECRET_V1: "native-signing-secret-32-bytes-long!",
      PLANLOOP_CLOUDFLARE_EMAIL_ACCOUNT_ID: "account-1",
      PLANLOOP_NATIVE_HUMAN_AUTH_FROM_ADDRESS: "no-reply@example.test",
    };
    const config = loadRuntimeConfig(env);
    expect(config.nativeHumanAuth).toMatchObject({ enabled: true, audience: "planloop-desktop" });
    expect(config.nativeHumanAuthDelivery).toMatchObject({ accountId: "account-1", fromAddress: "no-reply@example.test" });
    expect(config.nativeHumanAuthDelivery).not.toHaveProperty("apiToken");

    const runtime = createNativeHumanAuthProductionWiring(config.nativeHumanAuth!, config.nativeHumanAuthDelivery!, { ...env, PLANLOOP_CLOUDFLARE_EMAIL_API_TOKEN: "delivery-secret" }, {} as never);
    expect(runtime.store.constructor.name).toBe("PrismaNativeHumanAuthStore");
    expect(runtime.identityStore.constructor.name).toBe("PrismaNativeHumanAuthIdentityStore");
    expect(runtime.delivery?.constructor.name).toBe("CloudflareEmailVerificationDelivery");
  });

  it("loads password authentication only as an explicit native-auth factor", () => {
    const config = loadRuntimeConfig({
      NODE_ENV: "test",
      SUBJECT_HASH_SECRET_V1: "12345678901234567890123456789012",
      PLANLOOP_NATIVE_HUMAN_AUTH_ENABLED: "true",
      PLANLOOP_NATIVE_HUMAN_AUTH_ISSUER: "https://auth.example.test",
      PLANLOOP_NATIVE_HUMAN_AUTH_AUDIENCE: "planloop-desktop",
      PLANLOOP_NATIVE_HUMAN_AUTH_ORGANIZATION_ID: "00000000-0000-4000-8000-000000000001",
      PLANLOOP_NATIVE_HUMAN_AUTH_SIGNING_SECRET_V1: "native-signing-secret-32-bytes-long!",
      PLANLOOP_CLOUDFLARE_EMAIL_ACCOUNT_ID: "account-1",
      PLANLOOP_NATIVE_HUMAN_AUTH_FROM_ADDRESS: "no-reply@example.test",
      PLANLOOP_PASSWORD_AUTH_ENABLED: "true",
      PLANLOOP_PASSWORD_AUTH_MAX_ATTEMPTS: "7",
      PLANLOOP_PASSWORD_AUTH_LOCK_SECONDS: "600",
    });
    expect(config.passwordAuth).toEqual({ enabled: true, maxAttempts: 7, lockSeconds: 600 });
    expect(() => loadRuntimeConfig({ NODE_ENV: "test", PLANLOOP_PASSWORD_AUTH_ENABLED: "true" })).toThrowError("requires PLANLOOP_NATIVE_HUMAN_AUTH_ENABLED=true");
  });

  it("loads the managed transport contract without accepting provider secrets", () => {
    const config = loadRuntimeConfig({
      NODE_ENV: "staging",
      DATABASE_URL: "postgresql://staging",
      SUBJECT_HASH_SECRET_V1: "12345678901234567890123456789012",
      PLANLOOP_MANAGED_TRANSPORT_BOOTSTRAP_ENABLED: "true",
      PLANLOOP_MANAGED_TRANSPORT_BOOTSTRAP_HOSTNAME: "mcp.staging.example",
      PLANLOOP_MANAGED_TRANSPORT_BOOTSTRAP_TTL_SECONDS: "120",
      PLANLOOP_CLOUDFLARE_ACCOUNT_ID: "account-1",
      PLANLOOP_CLOUDFLARE_ZONE_ID: "zone-1",
      PLANLOOP_CLOUDFLARE_API_TOKEN: "must-not-be-read-by-config",
      PLANLOOP_MANAGED_TRANSPORT_BASE_DOMAIN: "mcp.staging.example",
      PLANLOOP_MANAGED_TRANSPORT_PROVIDER_SECRET: "must-not-be-read-by-config",
    });

    expect(config.managedTransportBootstrap).toEqual({
      enabled: true,
      tunnelHostname: "mcp.staging.example",
      ttlSeconds: 120,
      cloudflare: {
        accountId: "account-1",
        zoneId: "zone-1",
        managedBaseDomain: "mcp.staging.example",
      },
    });
    expect(config).not.toHaveProperty("managedTransportProviderSecret");
    expect(config.managedTransportBootstrap).not.toHaveProperty("cloudflare.apiToken");
  });

  it("keeps provider reconciliation disabled by default and validates its bounded target config", () => {
    expect(loadRuntimeConfig({ NODE_ENV: "test" }).providerBindingReconciliation).toBeNull();
    const config = loadRuntimeConfig({
      NODE_ENV: "test",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_ENABLED: "true",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_OPERATION_ID: "00000000-0000-4000-8000-000000000001",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_OPERATOR_KEY_SHA256: "a".repeat(64),
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_ORGANIZATION_ID: "00000000-0000-4000-8000-000000000002",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_PROVIDER_ID: "00000000-0000-4000-8000-000000000003",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_ISSUER: "https://tenant.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_AUDIENCE: "planloop-desktop",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_JWKS_URI: "https://tenant.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client/keys",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_AUTHORIZATION_ENDPOINT: "https://tenant.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client/authorize",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_TOKEN_ENDPOINT: "https://tenant.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client/token",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_OAUTH_CLIENT_ID: "client",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_OAUTH_SCOPES: "openid,profile,email",
    });
    expect(config.providerBindingReconciliation).toMatchObject({
      enabled: true,
      organizationSlug: "foodiebro",
      organizationId: "00000000-0000-4000-8000-000000000002",
      production: { id: "00000000-0000-4000-8000-000000000003", canonicalAudience: "planloop-desktop" },
    });
    expect(() => loadRuntimeConfig({
      NODE_ENV: "test",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_ENABLED: "true",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_OPERATION_ID: "00000000-0000-4000-8000-000000000001",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_OPERATOR_KEY_SHA256: "a".repeat(64),
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_ORGANIZATION_ID: "00000000-0000-4000-8000-000000000002",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_PROVIDER_ID: "00000000-0000-4000-8000-000000000003",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_ISSUER: "https://idp.example/client",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_AUDIENCE: "planloop-desktop",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_JWKS_URI: "https://idp.example/client/keys",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_AUTHORIZATION_ENDPOINT: "https://idp.example/client/authorize",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_TOKEN_ENDPOINT: "https://idp.example/client/token",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_OAUTH_CLIENT_ID: "client",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_OAUTH_SCOPES: "openid",
    })).toThrowError("Cloudflare Access issuer");
  });

  it("fails closed when managed transport is enabled without Cloudflare deployment configuration", () => {
    const base = {
      NODE_ENV: "test",
      PLANLOOP_MANAGED_TRANSPORT_BOOTSTRAP_ENABLED: "true",
      PLANLOOP_MANAGED_TRANSPORT_BOOTSTRAP_HOSTNAME: "mcp.example.test",
    };
    expect(() => loadRuntimeConfig(base)).toThrowError("PLANLOOP_CLOUDFLARE_ACCOUNT_ID");
    expect(() => loadRuntimeConfig({ ...base, PLANLOOP_CLOUDFLARE_ACCOUNT_ID: "account-1" })).toThrowError("PLANLOOP_CLOUDFLARE_ZONE_ID");
    expect(() => loadRuntimeConfig({ ...base, PLANLOOP_CLOUDFLARE_ACCOUNT_ID: "account-1", PLANLOOP_CLOUDFLARE_ZONE_ID: "zone-1" })).toThrowError("PLANLOOP_CLOUDFLARE_API_TOKEN");
    expect(() => loadRuntimeConfig({ ...base, PLANLOOP_CLOUDFLARE_ACCOUNT_ID: "account-1", PLANLOOP_CLOUDFLARE_ZONE_ID: "zone-1", PLANLOOP_CLOUDFLARE_API_TOKEN: "token" })).toThrowError("PLANLOOP_MANAGED_TRANSPORT_BASE_DOMAIN");
  });

  it("fails closed for an invalid managed transport hostname or lifetime", () => {
    const base = {
      NODE_ENV: "test",
      PLANLOOP_MANAGED_TRANSPORT_BOOTSTRAP_ENABLED: "true",
      PLANLOOP_MANAGED_TRANSPORT_BOOTSTRAP_HOSTNAME: "https://mcp.example",
    };
    expect(() => loadRuntimeConfig(base)).toThrowError("valid managed transport hostname");
    expect(() => loadRuntimeConfig({
      NODE_ENV: "test",
      PLANLOOP_MANAGED_TRANSPORT_BOOTSTRAP_ENABLED: "true",
      PLANLOOP_MANAGED_TRANSPORT_BOOTSTRAP_HOSTNAME: "mcp.example",
      PLANLOOP_MANAGED_TRANSPORT_BOOTSTRAP_TTL_SECONDS: "301",
    })).toThrowError("exceeds the 300 second bound");
  });

  it("loads and validates an optional previous subject hash secret", () => {
    const base = { NODE_ENV: "staging", DATABASE_URL: "postgresql://staging", SUBJECT_HASH_SECRET_V1: "12345678901234567890123456789012" };
    expect(loadRuntimeConfig({ ...base, SUBJECT_HASH_SECRET_PREVIOUS_V1: "previous-subject-hash-secret-32-bytes!" }).subjectHashPreviousSecret).toBe("previous-subject-hash-secret-32-bytes!");
    expect(() => loadRuntimeConfig({ NODE_ENV: "test", SUBJECT_HASH_SECRET_PREVIOUS_V1: "previous-subject-hash-secret-32-bytes!" })).toThrowError("requires SUBJECT_HASH_SECRET_V1");
    expect(() => loadRuntimeConfig({ ...base, SUBJECT_HASH_SECRET_PREVIOUS_V1: base.SUBJECT_HASH_SECRET_V1 })).toThrowError("must differ");
  });

  it("requires the previous secret for explicit subject-hash runtime opt-in", () => {
    expect(() => loadRuntimeConfig({ NODE_ENV: "test", PLANLOOP_SUBJECT_HASH_RUNTIME_ENABLED: "true" })).toThrowError("SUBJECT_HASH_SECRET_PREVIOUS_V1");
    expect(loadRuntimeConfig({ NODE_ENV: "test", SUBJECT_HASH_SECRET_V1: "12345678901234567890123456789012", SUBJECT_HASH_SECRET_PREVIOUS_V1: "previous-subject-hash-secret-32-bytes!", PLANLOOP_SUBJECT_HASH_RUNTIME_ENABLED: "true" }).subjectHashRuntimeEnabled).toBe(true);
  });

  it("requires an explicit HTTPS trust root for platform bootstrap and binds OIDC transport to it", () => {
    const base = {
      NODE_ENV: "test",
      PLANLOOP_PLATFORM_BOOTSTRAP_ENABLED: "true",
      PLANLOOP_PLATFORM_BOOTSTRAP_OPERATION_ID: "00000000-0000-4000-8000-000000000015",
      PLANLOOP_PLATFORM_BOOTSTRAP_OPERATOR_KEY_SHA256: "a".repeat(64),
      PLANLOOP_PLATFORM_BOOTSTRAP_RESOLUTION_MODE: "ISSUER_AUDIENCE_UNIQUE",
      PLANLOOP_PLATFORM_BOOTSTRAP_ISSUER: "https://bootstrap-idp.example/",
      PLANLOOP_PLATFORM_BOOTSTRAP_AUDIENCE: "planloop-bootstrap",
      PLANLOOP_PLATFORM_BOOTSTRAP_JWKS_URI: "https://bootstrap-idp.example/.well-known/jwks.json",
      PLANLOOP_PLATFORM_BOOTSTRAP_ALLOWED_ALGORITHMS: "RS256",
      PLANLOOP_PLATFORM_BOOTSTRAP_AUTHORIZATION_ENDPOINT: "https://bootstrap-idp.example/authorize",
      PLANLOOP_PLATFORM_BOOTSTRAP_TOKEN_ENDPOINT: "https://bootstrap-idp.example/token",
      PLANLOOP_PLATFORM_BOOTSTRAP_OAUTH_CLIENT_ID: "planloop-bootstrap",
      PLANLOOP_PLATFORM_BOOTSTRAP_OAUTH_SCOPES: "openid",
      PLANLOOP_PLATFORM_BOOTSTRAP_PKCE_METHOD: "S256",
      PLANLOOP_PLATFORM_BOOTSTRAP_REDIRECT_URI: "https://planloop.example/bootstrap/callback",
    };
    expect(loadRuntimeConfig(base).platformBootstrap?.trustRoot?.normalizedIssuer).toBe("https://bootstrap-idp.example");
    expect(() => loadRuntimeConfig({ ...base, PLANLOOP_PLATFORM_BOOTSTRAP_ISSUER: "http://bootstrap-idp.example" })).toThrowError("canonical HTTPS issuer");
    expect(() => loadRuntimeConfig({ ...base, PLANLOOP_BOOTSTRAP_OIDC_TRANSPORT_ENABLED: "true", PLANLOOP_BOOTSTRAP_OIDC_COOKIE_KEY_HEX: "a".repeat(64), PLANLOOP_PLATFORM_BOOTSTRAP_PKCE_METHOD: "plain" })).toThrowError("PKCE_METHOD=S256");
  });

  it("keeps first-user graph materialization opt-in and binds its target to the existing provider organization", () => {
    const env = {
      NODE_ENV: "test",
      PLANLOOP_PLATFORM_BOOTSTRAP_ENABLED: "true",
      PLANLOOP_PLATFORM_BOOTSTRAP_OPERATION_ID: "00000000-0000-4000-8000-000000000015",
      PLANLOOP_PLATFORM_BOOTSTRAP_OPERATOR_KEY_SHA256: "a".repeat(64),
      PLANLOOP_PLATFORM_BOOTSTRAP_RESOLUTION_MODE: "ISSUER_AUDIENCE_UNIQUE",
      PLANLOOP_PLATFORM_BOOTSTRAP_ISSUER: "https://bootstrap-idp.example/",
      PLANLOOP_PLATFORM_BOOTSTRAP_AUDIENCE: "planloop-bootstrap",
      PLANLOOP_PLATFORM_BOOTSTRAP_JWKS_URI: "https://bootstrap-idp.example/.well-known/jwks.json",
      PLANLOOP_PLATFORM_BOOTSTRAP_ALLOWED_ALGORITHMS: "RS256",
      PLANLOOP_PLATFORM_BOOTSTRAP_AUTHORIZATION_ENDPOINT: "https://bootstrap-idp.example/authorize",
      PLANLOOP_PLATFORM_BOOTSTRAP_TOKEN_ENDPOINT: "https://bootstrap-idp.example/token",
      PLANLOOP_PLATFORM_BOOTSTRAP_OAUTH_CLIENT_ID: "planloop-bootstrap",
      PLANLOOP_PLATFORM_BOOTSTRAP_OAUTH_SCOPES: "openid",
      PLANLOOP_PLATFORM_BOOTSTRAP_PKCE_METHOD: "S256",
      PLANLOOP_PLATFORM_BOOTSTRAP_REDIRECT_URI: "https://planloop.example/bootstrap/callback",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_ENABLED: "true",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_OPERATION_ID: "00000000-0000-4000-8000-000000000016",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_OPERATOR_KEY_SHA256: "b".repeat(64),
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_ORGANIZATION_ID: "00000000-0000-4000-8000-000000000017",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_PROVIDER_ID: "00000000-0000-4000-8000-000000000018",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_ISSUER: "https://tenant.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_AUDIENCE: "planloop-desktop",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_JWKS_URI: "https://tenant.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client/keys",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_AUTHORIZATION_ENDPOINT: "https://tenant.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client/authorize",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_TOKEN_ENDPOINT: "https://tenant.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client/token",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_OAUTH_CLIENT_ID: "planloop-desktop",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_OAUTH_SCOPES: "openid",
      PLANLOOP_FIRST_PARTY_HUMAN_AUTH_ENABLED: "true",
      PLANLOOP_FIRST_PARTY_HUMAN_AUTH_ISSUER: "https://planloop.foodiebro.tech",
      PLANLOOP_FIRST_PARTY_HUMAN_AUTH_AUDIENCE: "planloop-desktop",
      PLANLOOP_FIRST_PARTY_HUMAN_AUTH_SIGNING_SECRET_V1: "first-party-signing-secret-32-bytes-long!",
      PLANLOOP_FIRST_USER_BOOTSTRAP_ENABLED: "true",
      PLANLOOP_FIRST_USER_BOOTSTRAP_ORGANIZATION_ID: "00000000-0000-4000-8000-000000000017",
      PLANLOOP_FIRST_USER_BOOTSTRAP_ORGANIZATION_SLUG: "foodiebro",
      PLANLOOP_FIRST_USER_BOOTSTRAP_ORGANIZATION_DISPLAY_NAME: "Foodiebro",
      PLANLOOP_FIRST_USER_BOOTSTRAP_WORKSPACE_SLUG: "main",
      PLANLOOP_FIRST_USER_BOOTSTRAP_WORKSPACE_DISPLAY_NAME: "Main",
    };
    expect(loadRuntimeConfig(env).platformBootstrap?.firstUser).toEqual({
      enabled: true,
      organizationId: "00000000-0000-4000-8000-000000000017",
      organizationSlug: "foodiebro",
      organizationDisplayName: "Foodiebro",
      workspaceSlug: "main",
      workspaceDisplayName: "Main",
    });
    expect(() => loadRuntimeConfig({ ...env, PLANLOOP_FIRST_USER_BOOTSTRAP_ORGANIZATION_ID: "00000000-0000-4000-8000-000000000099" })).toThrowError("must match the provider reconciliation organization");
  });

  it("loads a preservation-first claim only with an exact immutable target", () => {
    const env = {
      NODE_ENV: "test",
      PLANLOOP_PLATFORM_BOOTSTRAP_ENABLED: "true",
      PLANLOOP_PLATFORM_BOOTSTRAP_OPERATION_ID: "00000000-0000-4000-8000-000000000015",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_ENABLED: "true",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_OPERATION_ID: "00000000-0000-4000-8000-000000000016",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_OPERATOR_KEY_SHA256: "b".repeat(64),
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_ORGANIZATION_ID: "00000000-0000-4000-8000-000000000017",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_PROVIDER_ID: "00000000-0000-4000-8000-000000000018",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_ISSUER: "https://tenant.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_AUDIENCE: "planloop-desktop",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_JWKS_URI: "https://tenant.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client/keys",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_AUTHORIZATION_ENDPOINT: "https://tenant.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client/authorize",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_TOKEN_ENDPOINT: "https://tenant.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client/token",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_OAUTH_CLIENT_ID: "planloop-desktop",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_OAUTH_SCOPES: "openid",
      PLANLOOP_FIRST_PARTY_HUMAN_AUTH_ENABLED: "true",
      PLANLOOP_FIRST_PARTY_HUMAN_AUTH_ISSUER: "https://planloop.foodiebro.tech",
      PLANLOOP_FIRST_PARTY_HUMAN_AUTH_AUDIENCE: "planloop-desktop",
      PLANLOOP_FIRST_PARTY_HUMAN_AUTH_SIGNING_SECRET_V1: "first-party-signing-secret-32-bytes-long!",
      PLANLOOP_FIRST_USER_BOOTSTRAP_ENABLED: "true",
      PLANLOOP_FIRST_USER_BOOTSTRAP_ORGANIZATION_ID: "00000000-0000-4000-8000-000000000017",
      PLANLOOP_FIRST_USER_BOOTSTRAP_ORGANIZATION_SLUG: "foodiebro",
      PLANLOOP_FIRST_USER_BOOTSTRAP_ORGANIZATION_DISPLAY_NAME: "Foodiebro",
      PLANLOOP_FIRST_USER_BOOTSTRAP_WORKSPACE_SLUG: "main",
      PLANLOOP_FIRST_USER_BOOTSTRAP_WORKSPACE_DISPLAY_NAME: "Main",
      PLANLOOP_FIRST_USER_CLAIM_ENABLED: "true",
      PLANLOOP_FIRST_USER_CLAIM_OPERATION_ID: "00000000-0000-4000-8000-000000000019",
      PLANLOOP_FIRST_USER_CLAIM_ORGANIZATION_ID: "00000000-0000-4000-8000-000000000017",
      PLANLOOP_FIRST_USER_CLAIM_WORKSPACE_ID: "00000000-0000-4000-8000-000000000020",
      PLANLOOP_FIRST_USER_CLAIM_MEMBERSHIP_ID: "00000000-0000-4000-8000-000000000021",
      PLANLOOP_FIRST_USER_CLAIM_LEGACY_USER_ID: "00000000-0000-4000-8000-000000000022",
      PLANLOOP_FIRST_USER_CLAIM_REPOSITORY_ID: "00000000-0000-4000-8000-000000000023",
    };
    expect(loadRuntimeConfig(env).platformBootstrap?.firstUser?.claim).toEqual({
      enabled: true,
      operationId: "00000000-0000-4000-8000-000000000019",
      organizationId: "00000000-0000-4000-8000-000000000017",
      workspaceId: "00000000-0000-4000-8000-000000000020",
      membershipId: "00000000-0000-4000-8000-000000000021",
      legacyUserId: "00000000-0000-4000-8000-000000000022",
      repositoryId: "00000000-0000-4000-8000-000000000023",
    });
    expect(() => loadRuntimeConfig({ ...env, PLANLOOP_FIRST_USER_CLAIM_ORGANIZATION_ID: "00000000-0000-4000-8000-000000000099" })).toThrowError("must match the first-user bootstrap organization");
  });

  it("loads first-user core without optional operator trust-root or cookie transport", () => {
    const env = {
      NODE_ENV: "test",
      PLANLOOP_PLATFORM_BOOTSTRAP_ENABLED: "true",
      PLANLOOP_PLATFORM_BOOTSTRAP_OPERATION_ID: "00000000-0000-4000-8000-000000000015",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_ENABLED: "true",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_OPERATION_ID: "00000000-0000-4000-8000-000000000016",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_OPERATOR_KEY_SHA256: "b".repeat(64),
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_ORGANIZATION_ID: "00000000-0000-4000-8000-000000000017",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_PROVIDER_ID: "00000000-0000-4000-8000-000000000018",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_ISSUER: "https://tenant.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_AUDIENCE: "planloop-desktop",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_JWKS_URI: "https://tenant.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client/keys",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_AUTHORIZATION_ENDPOINT: "https://tenant.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client/authorize",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_TOKEN_ENDPOINT: "https://tenant.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client/token",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_OAUTH_CLIENT_ID: "planloop-desktop",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_OAUTH_SCOPES: "openid",
      PLANLOOP_FIRST_PARTY_HUMAN_AUTH_ENABLED: "true",
      PLANLOOP_FIRST_PARTY_HUMAN_AUTH_ISSUER: "https://planloop.foodiebro.tech",
      PLANLOOP_FIRST_PARTY_HUMAN_AUTH_AUDIENCE: "planloop-desktop",
      PLANLOOP_FIRST_PARTY_HUMAN_AUTH_SIGNING_SECRET_V1: "first-party-signing-secret-32-bytes-long!",
      PLANLOOP_FIRST_USER_BOOTSTRAP_ENABLED: "true",
      PLANLOOP_FIRST_USER_BOOTSTRAP_ORGANIZATION_ID: "00000000-0000-4000-8000-000000000017",
      PLANLOOP_FIRST_USER_BOOTSTRAP_ORGANIZATION_SLUG: "foodiebro",
      PLANLOOP_FIRST_USER_BOOTSTRAP_ORGANIZATION_DISPLAY_NAME: "Foodiebro",
      PLANLOOP_FIRST_USER_BOOTSTRAP_WORKSPACE_SLUG: "main",
      PLANLOOP_FIRST_USER_BOOTSTRAP_WORKSPACE_DISPLAY_NAME: "Main",
    };
    const config = loadRuntimeConfig(env);

    expect(config.platformBootstrap).toMatchObject({
      enabled: true,
      operationId: "00000000-0000-4000-8000-000000000015",
      firstUser: { enabled: true, organizationId: "00000000-0000-4000-8000-000000000017" },
    });
    expect(config.platformBootstrap).not.toHaveProperty("operatorKeySha256");
    expect(config.platformBootstrap).not.toHaveProperty("trustRoot");
    expect(config.bootstrapOauth).toBeNull();

    const purposeBoundOperatorConfig = loadRuntimeConfig({
      ...env,
      PLANLOOP_PLATFORM_BOOTSTRAP_OPERATOR_KEY_SHA256: "a".repeat(64),
    });
    expect(purposeBoundOperatorConfig.platformBootstrap).toMatchObject({
      enabled: true,
      operationId: "00000000-0000-4000-8000-000000000015",
      operatorKeySha256: "a".repeat(64),
      firstUser: { enabled: true, organizationId: "00000000-0000-4000-8000-000000000017" },
    });
    expect(purposeBoundOperatorConfig.platformBootstrap).not.toHaveProperty("trustRoot");
    expect(purposeBoundOperatorConfig.bootstrapOauth).toBeNull();
  });

  it("keeps operator OIDC transport fail-closed when first-user core has no operator trust root", () => {
    expect(() => loadRuntimeConfig({
      NODE_ENV: "test",
      PLANLOOP_PLATFORM_BOOTSTRAP_ENABLED: "true",
      PLANLOOP_PLATFORM_BOOTSTRAP_OPERATION_ID: "00000000-0000-4000-8000-000000000015",
      PLANLOOP_FIRST_USER_BOOTSTRAP_ENABLED: "true",
      PLANLOOP_FIRST_USER_BOOTSTRAP_ORGANIZATION_ID: "00000000-0000-4000-8000-000000000017",
      PLANLOOP_FIRST_USER_BOOTSTRAP_ORGANIZATION_SLUG: "foodiebro",
      PLANLOOP_FIRST_USER_BOOTSTRAP_ORGANIZATION_DISPLAY_NAME: "Foodiebro",
      PLANLOOP_FIRST_USER_BOOTSTRAP_WORKSPACE_SLUG: "main",
      PLANLOOP_FIRST_USER_BOOTSTRAP_WORKSPACE_DISPLAY_NAME: "Main",
      PLANLOOP_BOOTSTRAP_OIDC_TRANSPORT_ENABLED: "true",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_ENABLED: "true",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_OPERATION_ID: "00000000-0000-4000-8000-000000000016",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_OPERATOR_KEY_SHA256: "b".repeat(64),
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_ORGANIZATION_ID: "00000000-0000-4000-8000-000000000017",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_PROVIDER_ID: "00000000-0000-4000-8000-000000000018",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_ISSUER: "https://tenant.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_AUDIENCE: "planloop-desktop",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_JWKS_URI: "https://tenant.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client/keys",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_AUTHORIZATION_ENDPOINT: "https://tenant.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client/authorize",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_TOKEN_ENDPOINT: "https://tenant.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client/token",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_OAUTH_CLIENT_ID: "planloop-desktop",
      PLANLOOP_PROVIDER_BINDING_RECONCILIATION_OAUTH_SCOPES: "openid",
      PLANLOOP_FIRST_PARTY_HUMAN_AUTH_ENABLED: "true",
      PLANLOOP_FIRST_PARTY_HUMAN_AUTH_ISSUER: "https://planloop.foodiebro.tech",
      PLANLOOP_FIRST_PARTY_HUMAN_AUTH_AUDIENCE: "planloop-desktop",
      PLANLOOP_FIRST_PARTY_HUMAN_AUTH_SIGNING_SECRET_V1: "first-party-signing-secret-32-bytes-long!",
    })).toThrowError("operator platform bootstrap trust-root configuration");
  });

  it("loads the internal-beta recovery header path only outside production", () => {
    const config = loadRuntimeConfig({
      NODE_ENV: "development",
      DATABASE_URL: "postgresql://internal-beta",
      SUBJECT_HASH_SECRET_V1: "12345678901234567890123456789012",
      PLANLOOP_INTERNAL_BETA_RECOVERY_HEADER_FILE: "/private/tmp/recovery-header",
    });

    expect(config.internalBetaRecoveryHeaderFile).toBe("/private/tmp/recovery-header");
    expect(() => loadRuntimeConfig({
      NODE_ENV: "production",
      DATABASE_URL: "postgresql://production",
      SUBJECT_HASH_SECRET_V1: "12345678901234567890123456789012",
      PLANLOOP_INTERNAL_BETA_RECOVERY_HEADER_FILE: "/private/tmp/recovery-header",
    })).toThrowError("forbidden in production");
    expect(config.ownerSubjectRebind).toBeNull();
    expect(config.ownerSubjectReadback).toBeNull();
  });

  it("keeps the owner rebind route disabled unless the complete gate is present", () => {
    expect(loadRuntimeConfig({ NODE_ENV: "test" }).ownerSubjectRebind).toBeNull();
    expect(() => loadRuntimeConfig({
      NODE_ENV: "staging",
      DATABASE_URL: "postgresql://staging",
      SUBJECT_HASH_SECRET_V1: "12345678901234567890123456789012",
      OWNER_SUBJECT_REBIND_ENABLED: "true",
    })).toThrowError("OWNER_SUBJECT_REBIND_OPERATION_ID");

    const config = loadRuntimeConfig({
      NODE_ENV: "staging",
      DATABASE_URL: "postgresql://staging",
      SUBJECT_HASH_SECRET_V1: "12345678901234567890123456789012",
      OWNER_SUBJECT_REBIND_ENABLED: "true",
      OWNER_SUBJECT_REBIND_OPERATION_ID: "00000000-0000-4000-8000-000000000001",
      OWNER_SUBJECT_REBIND_OPERATOR_KEY_SHA256: "a".repeat(64),
      OWNER_SUBJECT_REBIND_TARGET_USER_ID: "00000000-0000-4000-8000-000000000002",
      OWNER_SUBJECT_REBIND_TARGET_WORKSPACE_ID: "00000000-0000-4000-8000-000000000003",
      OWNER_SUBJECT_REBIND_EXPECTED_HASH_DIGEST: "b".repeat(64),
    });
    expect(config.ownerSubjectRebind).toEqual({
      operationId: "00000000-0000-4000-8000-000000000001",
      operatorKeySha256: "a".repeat(64),
      targetUserId: "00000000-0000-4000-8000-000000000002",
      targetWorkspaceId: "00000000-0000-4000-8000-000000000003",
      expectedHashDigest: "b".repeat(64),
    });
  });

  it("loads the readback gate only when both operation and key are present", () => {
    expect(loadRuntimeConfig({ NODE_ENV: "test" }).ownerSubjectReadback).toBeNull();
    expect(() => loadRuntimeConfig({
      NODE_ENV: "test",
      OWNER_SUBJECT_REBIND_READBACK_ENABLED: "true",
    })).toThrowError("OWNER_SUBJECT_REBIND_READBACK_OPERATION_ID");

    expect(loadRuntimeConfig({
      NODE_ENV: "test",
      OWNER_SUBJECT_REBIND_READBACK_ENABLED: "true",
      OWNER_SUBJECT_REBIND_READBACK_OPERATION_ID: "00000000-0000-4000-8000-000000000001",
      OWNER_SUBJECT_REBIND_READBACK_OPERATOR_KEY_SHA256: "c".repeat(64),
      OWNER_SUBJECT_REBIND_READBACK_TARGET_USER_ID: "00000000-0000-4000-8000-000000000002",
      OWNER_SUBJECT_REBIND_READBACK_TARGET_WORKSPACE_ID: "00000000-0000-4000-8000-000000000003",
    }).ownerSubjectReadback).toEqual({
      operationId: "00000000-0000-4000-8000-000000000001",
      operatorKeySha256: "c".repeat(64),
      targetUserId: "00000000-0000-4000-8000-000000000002",
      targetWorkspaceId: "00000000-0000-4000-8000-000000000003",
    });
  });
});
