import { describe, expect, it } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { loadRuntimeConfig } from "../src/runtimeConfig.js";
import { createNativeHumanAuthProductionWiring, createProductionServer } from "../src/server.js";

describe("cloud runtime configuration", () => {
  it("requires database and subject hash secrets outside test", () => {
    expect(() => loadRuntimeConfig({ NODE_ENV: "staging" })).toThrowError("DATABASE_URL");
    expect(() => loadRuntimeConfig({ NODE_ENV: "staging", DATABASE_URL: "postgresql://staging" })).toThrowError("SUBJECT_HASH_SECRET_V1");
  });

  it("keeps Supervisor trust roots absent by default and accepts only bounded Ed25519 public keys", () => {
    expect(loadRuntimeConfig({ NODE_ENV: "test" }).orphanDispositionSupervisorTrustedKeys).toBeNull();

    const { publicKey } = generateKeyPairSync("ed25519");
    const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const config = loadRuntimeConfig({
      NODE_ENV: "test",
      PLANLOOP_ORPHAN_DISPOSITION_SUPERVISOR_TRUST_ROOTS_JSON: JSON.stringify({
        "supervisor-key-1": { supervisorId: "supervisor-1", publicKeyPem },
      }),
    });
    expect(config.orphanDispositionSupervisorTrustedKeys).toEqual({
      "supervisor-key-1": { supervisorId: "supervisor-1", publicKeyPem: publicKeyPem.trim() },
    });

    const { privateKey } = generateKeyPairSync("ed25519");
    expect(() => loadRuntimeConfig({
      NODE_ENV: "test",
      PLANLOOP_ORPHAN_DISPOSITION_SUPERVISOR_TRUST_ROOTS_JSON: JSON.stringify({
        "supervisor-key-1": { supervisorId: "supervisor-1", publicKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString() },
      }),
    })).toThrowError("accepts public-key PEM only");

    expect(() => loadRuntimeConfig({
      NODE_ENV: "test",
      PLANLOOP_ORPHAN_DISPOSITION_SUPERVISOR_TRUST_ROOTS_JSON: "not-json",
    })).toThrowError("must be valid JSON");

    const { publicKey: otherKey } = generateKeyPairSync("ed25519");
    expect(() => loadRuntimeConfig({
      NODE_ENV: "test",
      PLANLOOP_ORPHAN_DISPOSITION_SUPERVISOR_TRUST_ROOTS_JSON: JSON.stringify({
        "supervisor-key-1": { supervisorId: "supervisor-1", publicKeyPem },
        "supervisor-key-2": { supervisorId: "supervisor-1", publicKeyPem },
      }),
    })).toThrowError("contains duplicate public keys");

    expect(() => loadRuntimeConfig({
      NODE_ENV: "test",
      PLANLOOP_ORPHAN_DISPOSITION_SUPERVISOR_TRUST_ROOTS_JSON: JSON.stringify({
        "supervisor-key-1": { supervisorId: "supervisor-1", publicKeyPem: otherKey.export({ type: "spki", format: "pem" }).toString() },
        "bad-key-2": { supervisorId: "supervisor-1", publicKeyPem: "-----BEGIN PUBLIC KEY-----\ninvalid\n-----END PUBLIC KEY-----" },
      }),
    })).toThrowError("contains an invalid public key");

    const { publicKey: ecKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    expect(() => loadRuntimeConfig({
      NODE_ENV: "test",
      PLANLOOP_ORPHAN_DISPOSITION_SUPERVISOR_TRUST_ROOTS_JSON: JSON.stringify({
        "supervisor-key-1": { supervisorId: "supervisor-1", publicKeyPem: ecKey.export({ type: "spki", format: "pem" }).toString() },
      }),
    })).toThrowError("accepts Ed25519 public keys only");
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
    expect(config.subjectHashPreviousSecret).toBeNull();
    expect(config.subjectHashRuntimeEnabled).toBe(false);
    expect(config.managedTransportBootstrap).toBeNull();
    expect(config.originalMcpCloudflareAudience).toBeNull();
    expect(config.humanAuthMode).toBe("NATIVE_ONLY");
  });

  it("loads only a valid exact original MCP Cloudflare Access audience", () => {
    const audience = "4aa93bf0c17b64d838f97585594e91aeca70bd1681ed606cde16dfdf6a04098a";
    expect(loadRuntimeConfig({ NODE_ENV: "test", PLANLOOP_ORIGINAL_MCP_CLOUDFLARE_AUDIENCE: audience }).originalMcpCloudflareAudience)
      .toBe(audience);
    expect(() => loadRuntimeConfig({ NODE_ENV: "test", PLANLOOP_ORIGINAL_MCP_CLOUDFLARE_AUDIENCE: "another-app" }))
      .toThrowError("PLANLOOP_ORIGINAL_MCP_CLOUDFLARE_AUDIENCE must be a SHA-256 hex digest");
  });

  it("requires native-only human authentication in every environment", () => {
    const production = loadRuntimeConfig({
      NODE_ENV: "production",
      DATABASE_URL: "postgresql://production",
      SUBJECT_HASH_SECRET_V1: "12345678901234567890123456789012",
    });
    expect(production.humanAuthMode).toBe("NATIVE_ONLY");
    expect(() => loadRuntimeConfig({ NODE_ENV: "test", PLANLOOP_HUMAN_AUTH_MODE: "LEGACY_COMPAT" })).toThrowError("must be NATIVE_ONLY");
    expect(loadRuntimeConfig({ NODE_ENV: "test", PLANLOOP_HUMAN_AUTH_MODE: "NATIVE_ONLY" }).humanAuthMode).toBe("NATIVE_ONLY");
    expect(() => loadRuntimeConfig({ NODE_ENV: "test", PLANLOOP_HUMAN_AUTH_MODE: "upstream" })).toThrowError("PLANLOOP_HUMAN_AUTH_MODE");
  });

  it("selects a second-stage Writer recovery only with an exact SHA-256 target", () => {
    const env = { NODE_ENV: "test" };
    const target = "a".repeat(64);
    expect(loadRuntimeConfig(env).secondStageWriterRecoveryTargetDigest).toBeUndefined();
    expect(loadRuntimeConfig({ ...env, PLANLOOP_WRITER_SECOND_STAGE_RECOVERY_TARGET_SHA256: target }).secondStageWriterRecoveryTargetDigest)
      .toBe(target);
    expect(() => loadRuntimeConfig({ ...env, PLANLOOP_WRITER_SECOND_STAGE_RECOVERY_TARGET_SHA256: "*" })).toThrowError("SHA-256 hex digest");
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
      PLANLOOP_CLOUDFLARE_EMAIL_API_TOKEN: "delivery-secret",
      PLANLOOP_CLOUDFLARE_EMAIL_ACCOUNT_ID: "account-1",
      PLANLOOP_NATIVE_HUMAN_AUTH_FROM_ADDRESS: "no-reply@example.test",
    };
    const config = loadRuntimeConfig(env);
    expect(config.nativeHumanAuth).toMatchObject({ enabled: true, audience: "planloop-desktop" });
    expect(config.nativeHumanAuthDelivery).toMatchObject({ accountId: "account-1", fromAddress: "no-reply@example.test" });
    expect(config.nativeHumanAuthDelivery).not.toHaveProperty("apiToken");

    const runtime = createNativeHumanAuthProductionWiring(config.nativeHumanAuth!, config.nativeHumanAuthDelivery, env, {} as never);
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
      PLANLOOP_PASSWORD_AUTH_ENABLED: "true",
      PLANLOOP_PASSWORD_AUTH_MAX_ATTEMPTS: "7",
      PLANLOOP_PASSWORD_AUTH_LOCK_SECONDS: "600",
    });
    expect(config.passwordAuth).toEqual({ enabled: true, maxAttempts: 7, lockSeconds: 600 });
    expect(config.nativeHumanAuthDelivery).toBeNull();
    const runtime = createNativeHumanAuthProductionWiring(config.nativeHumanAuth!, config.nativeHumanAuthDelivery, {
      PLANLOOP_NATIVE_HUMAN_AUTH_ENABLED: "true",
      PLANLOOP_PASSWORD_AUTH_ENABLED: "true",
    }, {} as never, config.passwordAuth);
    expect(runtime.passwordAuth?.config).toEqual(config.passwordAuth);
    expect(runtime.delivery).toBeUndefined();
    expect(() => loadRuntimeConfig({ NODE_ENV: "test", PLANLOOP_PASSWORD_AUTH_ENABLED: "true" })).toThrowError("requires PLANLOOP_NATIVE_HUMAN_AUTH_ENABLED=true");
  });

  it("requires an email delivery token or enabled password auth for native human auth", () => {
    const base = {
      NODE_ENV: "test",
      SUBJECT_HASH_SECRET_V1: "12345678901234567890123456789012",
      PLANLOOP_NATIVE_HUMAN_AUTH_ENABLED: "true",
      PLANLOOP_NATIVE_HUMAN_AUTH_ISSUER: "https://auth.example.test",
      PLANLOOP_NATIVE_HUMAN_AUTH_AUDIENCE: "planloop-desktop",
      PLANLOOP_NATIVE_HUMAN_AUTH_ORGANIZATION_ID: "00000000-0000-4000-8000-000000000001",
      PLANLOOP_NATIVE_HUMAN_AUTH_SIGNING_SECRET_V1: "native-signing-secret-32-bytes-long!",
    };
    expect(() => loadRuntimeConfig(base)).toThrowError("PLANLOOP_PASSWORD_AUTH_ENABLED=true");
    expect(() => loadRuntimeConfig({ ...base, PLANLOOP_CLOUDFLARE_EMAIL_API_TOKEN: "email-token" })).toThrowError("PLANLOOP_CLOUDFLARE_EMAIL_ACCOUNT_ID");
  });

  it("enables PM OAuth only for the exact HTTPS resource with native password login", async () => {
    const resource = "https://native-mcp.example.test/pm/mcp";
    const env = {
      NODE_ENV: "test",
      SUBJECT_HASH_SECRET_V1: "test-subject-hash-secret-for-local-validation",
      PLANLOOP_NATIVE_HUMAN_AUTH_ENABLED: "true",
      PLANLOOP_NATIVE_HUMAN_AUTH_ISSUER: "https://auth.example.test",
      PLANLOOP_NATIVE_HUMAN_AUTH_AUDIENCE: "planloop-desktop",
      PLANLOOP_NATIVE_HUMAN_AUTH_ORGANIZATION_ID: "00000000-0000-4000-8000-000000000001",
      PLANLOOP_NATIVE_HUMAN_AUTH_SIGNING_SECRET_V1: "native-signing-secret-32-bytes-long!",
      PLANLOOP_PASSWORD_AUTH_ENABLED: "true",
      PLANLOOP_PM_OAUTH_RESOURCE: resource,
    };
    expect(() => loadRuntimeConfig({ ...env, PLANLOOP_NATIVE_HUMAN_AUTH_ENABLED: "false" })).toThrowError();
    expect(() => loadRuntimeConfig({ ...env, PLANLOOP_PASSWORD_AUTH_ENABLED: "false" })).toThrowError("requires native password");
    expect(() => loadRuntimeConfig({ ...env, PLANLOOP_PM_OAUTH_RESOURCE: "https://native-mcp.example.test/mcp" })).toThrowError("exact public HTTPS /pm/mcp URL");
    const config = loadRuntimeConfig(env);
    expect(config.nativeHumanAuth?.pmOAuthResource).toBe(resource);
    expect(config.nativeHumanAuthDelivery).toBeNull();
    const workspaceResource = "https://workspace-mcp.example.test/mcp";
    const workspace = loadRuntimeConfig({ ...env, PLANLOOP_WORKSPACE_MCP_OAUTH_RESOURCE: workspaceResource });
    expect(workspace.nativeHumanAuth).toMatchObject({ pmOAuthResource: resource, workspaceMcpOAuthResource: workspaceResource });
    expect(() => loadRuntimeConfig({ ...env, PLANLOOP_WORKSPACE_MCP_OAUTH_RESOURCE: workspaceResource + "?other=true" }))
      .toThrowError("exact public HTTPS /mcp URL");
    const records = new Set<string>();
    const db = { auditEvent: {
      findUnique: async ({ where }: { where: { id: string } }) => records.has(where.id) ? { id: where.id } : null,
      upsert: async ({ create }: { create: { id: string; action: string } }) => {
        expect(create.action).toBe("NATIVE_PM_OAUTH_REVOKED");
        records.add(create.id);
      },
      createMany: async ({ data, skipDuplicates }: { data: { id: string; action: string }; skipDuplicates: boolean }) => {
        expect(data.action).toBe("NATIVE_PM_OAUTH_REFRESH_CONSUMED");
        expect(skipDuplicates).toBe(true);
        if (records.has(data.id)) return { count: 0 };
        records.add(data.id);
        return { count: 1 };
      },
    } } as never;
    const runtime = createNativeHumanAuthProductionWiring(config.nativeHumanAuth!, config.nativeHumanAuthDelivery, env, db, config.passwordAuth);
    const tokenId = "00000000-0000-4000-8000-000000000002";
    expect(await runtime.pmTokenRevocations?.isRevoked(tokenId)).toBe(false);
    await runtime.pmTokenRevocations?.revoke({ tokenId, organizationId: config.nativeHumanAuth!.organizationId, userId: tokenId });
    expect(await runtime.pmTokenRevocations?.isRevoked(tokenId)).toBe(true);
    const receipt = { tokenId: "00000000-0000-4000-8000-000000000003", grantId: tokenId,
      organizationId: config.nativeHumanAuth!.organizationId, userId: tokenId };
    expect(await runtime.pmTokenRevocations?.consumeRefresh(receipt)).toBe(true);
    expect(await runtime.pmTokenRevocations?.consumeRefresh(receipt)).toBe(false);
  });

  it("enables the native account route in a production server configured for password only", async () => {
    const { app } = await createProductionServer({
      NODE_ENV: "production",
      DATABASE_URL: "postgresql://127.0.0.1:1/planloop_test",
      SUBJECT_HASH_SECRET_V1: "test-subject-hash-secret-for-local-validation",
      PLANLOOP_NATIVE_HUMAN_AUTH_ENABLED: "true",
      PLANLOOP_NATIVE_HUMAN_AUTH_ISSUER: "https://auth.example.test",
      PLANLOOP_NATIVE_HUMAN_AUTH_AUDIENCE: "planloop-desktop",
      PLANLOOP_NATIVE_HUMAN_AUTH_ORGANIZATION_ID: "00000000-0000-4000-8000-000000000001",
      PLANLOOP_NATIVE_HUMAN_AUTH_SIGNING_SECRET_V1: "test-native-signing-secret-for-local-validation",
      PLANLOOP_PASSWORD_AUTH_ENABLED: "true",
    });

    try {
      const response = await app.inject({ method: "GET", url: "/v1/account" });
      expect(response.statusCode).toBe(401);
      expect(response.json()).toEqual({ error: "MISSING_BEARER_TOKEN" });
    } finally {
      await app.close();
    }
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

  it("preserves Native Initial Admin fixed scope without an upstream provider or browser claim", () => {
    const env = {
      NODE_ENV: "test",
      SUBJECT_HASH_SECRET_V1: "12345678901234567890123456789012",
      PLANLOOP_PLATFORM_BOOTSTRAP_ENABLED: "true",
      PLANLOOP_PLATFORM_BOOTSTRAP_OPERATION_ID: "00000000-0000-4000-8000-000000000015",
      PLANLOOP_PLATFORM_BOOTSTRAP_OPERATOR_KEY_SHA256: "a".repeat(64),
      PLANLOOP_FIRST_USER_BOOTSTRAP_ENABLED: "true",
      PLANLOOP_FIRST_USER_BOOTSTRAP_ORGANIZATION_ID: "00000000-0000-4000-8000-000000000017",
      PLANLOOP_FIRST_USER_BOOTSTRAP_ORGANIZATION_SLUG: "foodiebro",
      PLANLOOP_FIRST_USER_BOOTSTRAP_ORGANIZATION_DISPLAY_NAME: "Foodiebro",
      PLANLOOP_FIRST_USER_BOOTSTRAP_WORKSPACE_SLUG: "main",
      PLANLOOP_FIRST_USER_BOOTSTRAP_WORKSPACE_DISPLAY_NAME: "Main",
      PLANLOOP_NATIVE_HUMAN_AUTH_ENABLED: "true",
      PLANLOOP_NATIVE_HUMAN_AUTH_ISSUER: "https://planloop.foodiebro.tech",
      PLANLOOP_NATIVE_HUMAN_AUTH_AUDIENCE: "planloop-desktop",
      PLANLOOP_NATIVE_HUMAN_AUTH_ORGANIZATION_ID: "00000000-0000-4000-8000-000000000017",
      PLANLOOP_NATIVE_HUMAN_AUTH_SIGNING_SECRET_V1: "native-signing-secret-32-bytes-long!",
      PLANLOOP_CLOUDFLARE_EMAIL_API_TOKEN: "delivery-secret",
      PLANLOOP_CLOUDFLARE_EMAIL_ACCOUNT_ID: "account-1",
      PLANLOOP_NATIVE_HUMAN_AUTH_FROM_ADDRESS: "no-reply@example.test",
    };
    const config = loadRuntimeConfig(env);
    expect(config.platformBootstrap?.firstUser).toEqual({
      enabled: true,
      organizationId: "00000000-0000-4000-8000-000000000017",
      organizationSlug: "foodiebro",
      organizationDisplayName: "Foodiebro",
      workspaceSlug: "main",
      workspaceDisplayName: "Main",
    });
    expect(config.platformBootstrap).not.toHaveProperty("trustRoot");
    expect(config.providerBindingReconciliation).toBeNull();
    expect(config.bootstrapOauth).toBeNull();
    expect(config).not.toHaveProperty("firstPartyHumanAuth");
    expect(() => loadRuntimeConfig({ ...env, PLANLOOP_FIRST_USER_BOOTSTRAP_ORGANIZATION_ID: "00000000-0000-4000-8000-000000000099" })).toThrowError("must match the native human auth organization");
    const withoutOperatorKey = { ...env, PLANLOOP_PLATFORM_BOOTSTRAP_OPERATOR_KEY_SHA256: undefined };
    expect(loadRuntimeConfig(withoutOperatorKey).platformBootstrap).not.toHaveProperty("operatorKeySha256");
  });

  it("rejects enabled first-party login and browser first-user claim configuration", () => {
    expect(() => loadRuntimeConfig({ NODE_ENV: "test", PLANLOOP_FIRST_PARTY_HUMAN_AUTH_ENABLED: "true" })).toThrowError("retired");
    expect(() => loadRuntimeConfig({ NODE_ENV: "test", PLANLOOP_FIRST_USER_CLAIM_ENABLED: "true" })).toThrowError("retired");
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
    })).toThrowError("operator platform bootstrap trust-root configuration");
  });

  it("rejects the retired internal-beta login recovery configuration in every environment", () => {
    for (const NODE_ENV of ["development", "production"]) {
      expect(() => loadRuntimeConfig({
        NODE_ENV,
        DATABASE_URL: "postgresql://fixture",
        SUBJECT_HASH_SECRET_V1: "12345678901234567890123456789012",
        PLANLOOP_INTERNAL_BETA_RECOVERY_HEADER_FILE: "/private/tmp/recovery-header",
      })).toThrowError("retired");
    }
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
