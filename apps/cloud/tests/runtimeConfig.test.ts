import { describe, expect, it } from "vitest";
import { loadRuntimeConfig } from "../src/runtimeConfig.js";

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
    expect(loadRuntimeConfig(base).platformBootstrap?.trustRoot.normalizedIssuer).toBe("https://bootstrap-idp.example");
    expect(() => loadRuntimeConfig({ ...base, PLANLOOP_PLATFORM_BOOTSTRAP_ISSUER: "http://bootstrap-idp.example" })).toThrowError("canonical HTTPS issuer");
    expect(() => loadRuntimeConfig({ ...base, PLANLOOP_BOOTSTRAP_OIDC_TRANSPORT_ENABLED: "true", PLANLOOP_BOOTSTRAP_OIDC_COOKIE_KEY_HEX: "a".repeat(64), PLANLOOP_PLATFORM_BOOTSTRAP_PKCE_METHOD: "plain" })).toThrowError("PKCE_METHOD=S256");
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

  it("keeps provider binding cutover disabled unless explicitly configured", () => {
    expect(loadRuntimeConfig({ NODE_ENV: "test" }).providerBindingCutover).toBeNull();
  });

  it("keeps prospective provider identity preflight disabled unless explicitly configured", () => {
    expect(loadRuntimeConfig({ NODE_ENV: "test" }).prospectiveProviderIdentityPreflight).toBeNull();
    expect(() => loadRuntimeConfig({
      NODE_ENV: "test",
      PLANLOOP_PROSPECTIVE_PROVIDER_IDENTITY_PREFLIGHT_ENABLED: "true",
    })).toThrowError("requires PLANLOOP_PROVIDER_BINDING_CUTOVER_ENABLED=true");
  });

  it("keeps PlanLoop-owned account auth disabled by default", () => {
    expect(loadRuntimeConfig({ NODE_ENV: "test" }).accountAuth).toBeNull();
  });

  it("loads a credential-free Auth0 verifier configuration for PlanLoop-owned sessions", () => {
    const config = loadRuntimeConfig({
      NODE_ENV: "test",
      SUBJECT_HASH_SECRET_V1: "12345678901234567890123456789012",
      PLANLOOP_ACCOUNT_AUTH_ENABLED: "true",
      PLANLOOP_ACCOUNT_AUTH_ORGANIZATION_ID: "00000000-0000-4000-8000-000000000021",
      PLANLOOP_ACCOUNT_AUTH_ORGANIZATION_SLUG: "PlanLoop",
      PLANLOOP_AUTH0_ISSUER: "https://planloop-example.us.auth0.com/",
      PLANLOOP_AUTH0_AUTHORIZATION_ENDPOINT: "https://planloop-example.us.auth0.com/authorize",
      PLANLOOP_AUTH0_TOKEN_ENDPOINT: "https://planloop-example.us.auth0.com/oauth/token",
      PLANLOOP_AUTH0_JWKS_URI: "https://planloop-example.us.auth0.com/.well-known/jwks.json",
      PLANLOOP_ACCOUNT_AUTH_TOKEN_ENDPOINT: "https://planloop-cloud.example/v1/auth/token",
      PLANLOOP_AUTH0_CLIENT_ID: "planloop-desktop",
      PLANLOOP_AUTH0_AUDIENCE: "https://planloop-cloud.example/api",
      PLANLOOP_AUTH0_SCOPES: "openid, profile",
      PLANLOOP_AUTH_SIGNING_SECRET: "planloop-auth-signing-secret-32-bytes!",
    }).accountAuth;

    expect(config).toMatchObject({
      enabled: true,
      organizationId: "00000000-0000-4000-8000-000000000021",
      organizationSlug: "planloop",
      issuer: "https://planloop-example.us.auth0.com",
      auth0TokenEndpoint: "https://planloop-example.us.auth0.com/oauth/token",
      tokenEndpoint: "https://planloop-cloud.example/v1/auth/token",
      tokenIssuer: "PLANLOOP_CLOUD",
      tokenAudience: "planloop-desktop",
      redirectUri: "com.planloop.desktop://oauth/callback",
      scopes: ["openid", "profile"],
    });
    expect(config?.signingSecret.byteLength).toBeGreaterThanOrEqual(32);
  });

  it("rejects incomplete or unsafe Auth0 account auth configuration", () => {
    const base = {
      NODE_ENV: "test",
      SUBJECT_HASH_SECRET_V1: "12345678901234567890123456789012",
      PLANLOOP_ACCOUNT_AUTH_ENABLED: "true",
      PLANLOOP_ACCOUNT_AUTH_ORGANIZATION_ID: "00000000-0000-4000-8000-000000000021",
      PLANLOOP_ACCOUNT_AUTH_ORGANIZATION_SLUG: "planloop",
      PLANLOOP_AUTH0_ISSUER: "https://planloop-example.us.auth0.com",
      PLANLOOP_AUTH0_AUTHORIZATION_ENDPOINT: "https://planloop-example.us.auth0.com/authorize",
      PLANLOOP_AUTH0_TOKEN_ENDPOINT: "https://planloop-example.us.auth0.com/oauth/token",
      PLANLOOP_AUTH0_JWKS_URI: "https://planloop-example.us.auth0.com/.well-known/jwks.json",
      PLANLOOP_ACCOUNT_AUTH_TOKEN_ENDPOINT: "https://planloop-cloud.example/v1/auth/token",
      PLANLOOP_AUTH0_CLIENT_ID: "planloop-desktop",
      PLANLOOP_AUTH0_AUDIENCE: "https://planloop-cloud.example/api",
      PLANLOOP_AUTH0_SCOPES: "openid",
      PLANLOOP_AUTH_SIGNING_SECRET: "planloop-auth-signing-secret-32-bytes!",
    };
    expect(() => loadRuntimeConfig({ ...base, PLANLOOP_AUTH0_JWKS_URI: "http://attacker.example/jwks" })).toThrowError("credential-free HTTPS URL");
    expect(() => loadRuntimeConfig({ ...base, PLANLOOP_AUTH0_TOKEN_ENDPOINT: "https://attacker.example/oauth/token" })).toThrowError("share the Auth0 issuer origin");
    expect(() => loadRuntimeConfig({ ...base, PLANLOOP_AUTH0_SCOPES: "profile" })).toThrowError("must include openid");
    expect(() => loadRuntimeConfig({ ...base, PLANLOOP_AUTH_SIGNING_SECRET: "short" })).toThrowError("at least 256 bits");
    expect(() => loadRuntimeConfig({ ...base, SUBJECT_HASH_SECRET_V1: undefined })).toThrowError("requires SUBJECT_HASH_SECRET_V1");
  });

  it("loads a credential-free, canonical provider binding cutover configuration", () => {
    const config = loadRuntimeConfig({
      NODE_ENV: "test",
      PLANLOOP_PROVIDER_BINDING_CUTOVER_ENABLED: "true",
      PLANLOOP_PROVIDER_BINDING_CUTOVER_OPERATION_ID: "00000000-0000-4000-8000-000000000011",
      PLANLOOP_PROVIDER_BINDING_CUTOVER_OPERATOR_KEY_SHA256: "a".repeat(64),
      PLANLOOP_PROVIDER_BINDING_CUTOVER_ORGANIZATION_ID: "00000000-0000-4000-8000-000000000012",
      PLANLOOP_PROVIDER_BINDING_CUTOVER_ORGANIZATION_SLUG: "PlanLoop",
      PLANLOOP_PROVIDER_BINDING_CUTOVER_EXPECTED_BETA_PROVIDER_BINDING_ID: "00000000-0000-4000-8000-000000000013",
      PLANLOOP_PROVIDER_BINDING_CUTOVER_PRODUCTION_PROVIDER_BINDING_ID: "00000000-0000-4000-8000-000000000014",
      PLANLOOP_PROVIDER_BINDING_CUTOVER_PRODUCTION_ISSUER: "https://team.cloudflareaccess.com/cdn-cgi/access/sso/oidc/production-client/",
      PLANLOOP_PROVIDER_BINDING_CUTOVER_PRODUCTION_AUDIENCE: "planloop-cloud",
      PLANLOOP_PROVIDER_BINDING_CUTOVER_PRODUCTION_JWKS_URI: "https://team.cloudflareaccess.com/cdn-cgi/access/sso/oidc/production-client/jwks",
      PLANLOOP_PROVIDER_BINDING_CUTOVER_PRODUCTION_AUTHORIZATION_ENDPOINT: "https://team.cloudflareaccess.com/cdn-cgi/access/sso/oidc/production-client/authorize",
      PLANLOOP_PROVIDER_BINDING_CUTOVER_PRODUCTION_TOKEN_ENDPOINT: "https://team.cloudflareaccess.com/cdn-cgi/access/sso/oidc/production-client/token",
      PLANLOOP_PROVIDER_BINDING_CUTOVER_PRODUCTION_OAUTH_CLIENT_ID: "production-client",
      PLANLOOP_PROVIDER_BINDING_CUTOVER_PRODUCTION_OAUTH_SCOPES: "openid, profile",
    }).providerBindingCutover;

    expect(config).toMatchObject({
      enabled: true,
      operationId: "00000000-0000-4000-8000-000000000011",
      organizationId: "00000000-0000-4000-8000-000000000012",
      organizationSlug: "planloop",
      expectedBetaProviderBindingId: "00000000-0000-4000-8000-000000000013",
      production: {
        id: "00000000-0000-4000-8000-000000000014",
        normalizedIssuer: "https://team.cloudflareaccess.com/cdn-cgi/access/sso/oidc/production-client",
        canonicalAudience: "planloop-cloud",
        oauthScopes: ["openid", "profile"],
        redirectUri: "com.planloop.desktop://oauth/callback",
      },
    });
  });

  it("rejects unsafe or cross-origin provider cutover metadata", () => {
    const base = {
      NODE_ENV: "test",
      PLANLOOP_PROVIDER_BINDING_CUTOVER_ENABLED: "true",
      PLANLOOP_PROVIDER_BINDING_CUTOVER_OPERATION_ID: "00000000-0000-4000-8000-000000000011",
      PLANLOOP_PROVIDER_BINDING_CUTOVER_OPERATOR_KEY_SHA256: "a".repeat(64),
      PLANLOOP_PROVIDER_BINDING_CUTOVER_ORGANIZATION_ID: "00000000-0000-4000-8000-000000000012",
      PLANLOOP_PROVIDER_BINDING_CUTOVER_ORGANIZATION_SLUG: "planloop",
      PLANLOOP_PROVIDER_BINDING_CUTOVER_EXPECTED_BETA_PROVIDER_BINDING_ID: "00000000-0000-4000-8000-000000000013",
      PLANLOOP_PROVIDER_BINDING_CUTOVER_PRODUCTION_PROVIDER_BINDING_ID: "00000000-0000-4000-8000-000000000014",
      PLANLOOP_PROVIDER_BINDING_CUTOVER_PRODUCTION_ISSUER: "https://team.cloudflareaccess.com/cdn-cgi/access/sso/oidc/production-client",
      PLANLOOP_PROVIDER_BINDING_CUTOVER_PRODUCTION_AUDIENCE: "planloop-cloud",
      PLANLOOP_PROVIDER_BINDING_CUTOVER_PRODUCTION_JWKS_URI: "https://team.cloudflareaccess.com/cdn-cgi/access/sso/oidc/production-client/jwks",
      PLANLOOP_PROVIDER_BINDING_CUTOVER_PRODUCTION_AUTHORIZATION_ENDPOINT: "https://team.cloudflareaccess.com/cdn-cgi/access/sso/oidc/production-client/authorize",
      PLANLOOP_PROVIDER_BINDING_CUTOVER_PRODUCTION_TOKEN_ENDPOINT: "https://team.cloudflareaccess.com/cdn-cgi/access/sso/oidc/production-client/token",
      PLANLOOP_PROVIDER_BINDING_CUTOVER_PRODUCTION_OAUTH_CLIENT_ID: "production-client",
      PLANLOOP_PROVIDER_BINDING_CUTOVER_PRODUCTION_OAUTH_SCOPES: "openid,profile",
    };
    expect(() => loadRuntimeConfig({ ...base, PLANLOOP_PROVIDER_BINDING_CUTOVER_PRODUCTION_JWKS_URI: "http://attacker.example/jwks" })).toThrowError("credential-free HTTPS URL");
    expect(() => loadRuntimeConfig({ ...base, PLANLOOP_PROVIDER_BINDING_CUTOVER_PRODUCTION_TOKEN_ENDPOINT: "https://attacker.example/token" })).toThrowError("share the issuer origin");
    expect(() => loadRuntimeConfig({ ...base, PLANLOOP_PROVIDER_BINDING_CUTOVER_PRODUCTION_ISSUER: "https://attacker.example/issuer" })).toThrowError("Cloudflare Access issuer");
  });
});
