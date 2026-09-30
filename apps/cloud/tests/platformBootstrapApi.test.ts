import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";
import type { PlatformBootstrapRuntime } from "../src/platformBootstrapService.js";

const operationId = "00000000-0000-4000-8000-000000000015";
const operatorKey = "platform-bootstrap-api-test-key";

function runtime(prisma: PlatformBootstrapRuntime["prisma"] = {} as PlatformBootstrapRuntime["prisma"]): PlatformBootstrapRuntime {
  return {
    config: {
      enabled: true,
      operationId,
      operatorKeySha256: createHash("sha256").update(operatorKey).digest("hex"),
      trustRoot: {
        normalizedIssuer: "https://bootstrap-idp.example",
        canonicalAudience: "planloop-bootstrap",
        resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
        tenantClaimName: null,
        canonicalTenantClaimValue: null,
        jwksUri: "https://bootstrap-idp.example/.well-known/jwks.json",
        allowedAlgorithms: ["RS256"],
        authorizationEndpoint: "https://bootstrap-idp.example/authorize",
        tokenEndpoint: "https://bootstrap-idp.example/token",
        oauthClientId: "planloop-bootstrap",
        oauthScopes: ["openid"],
        pkceMethod: "S256",
        redirectUri: "https://planloop.example/bootstrap/callback",
      },
    },
    prisma,
    jwks: {} as PlatformBootstrapRuntime["jwks"],
    subjectHashSecret: "platform-bootstrap-subject-hash-secret-32-bytes",
  };
}

function app(platformBootstrap = runtime()) {
  return buildCloudApp({
    providerStore: new InMemoryProviderCandidateStore([]),
    deviceStore: new InMemoryDeviceStore(),
    platformBootstrap,
    resolveMembership: async () => ({ membershipActive: false, role: "" }),
  });
}

const payload = {
  operationId,
  organizationSlug: "planloop",
  organizationDisplayName: "PlanLoop",
  workspaceSlug: "main",
  workspaceDisplayName: "Main",
};

describe("platform authority bootstrap HTTP boundary", () => {
  it("fails closed before service access when the provider bearer is missing", async () => {
    const server = app();
    const response = await server.inject({ method: "POST", url: "/v1/operator/platform-authority-bootstrap", headers: { "x-planloop-operator-key": operatorKey }, payload });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: "MISSING_BEARER_TOKEN" });
    await server.close();
  });

  it("rejects an invalid operator key without touching persistence", async () => {
    const server = app();
    const response = await server.inject({
      method: "POST",
      url: "/v1/operator/platform-authority-bootstrap",
      headers: { authorization: "Bearer not-a-jwt", "x-planloop-operator-key": "wrong" },
      payload,
    });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ error: "OPERATOR_KEY_INVALID" });
    await server.close();
  });

  it("rejects unknown request fields at the HTTP boundary", async () => {
    const server = app();
    const response = await server.inject({
      method: "POST",
      url: "/v1/operator/platform-authority-bootstrap",
      headers: { authorization: "Bearer not-a-jwt", "x-planloop-operator-key": operatorKey },
      payload: { ...payload, unexpected: true },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "INVALID_REQUEST" });
    await server.close();
  });
});

describe("platform migration history read-only HTTP boundary", () => {
  const url = "/v1/operator/platform-migration-history";

  it("fails closed when the operation ID is missing before reading persistence", async () => {
    const queryRaw = vi.fn();
    const server = app(runtime({ $queryRaw: queryRaw } as unknown as PlatformBootstrapRuntime["prisma"]));
    const response = await server.inject({ method: "GET", url, headers: { "x-planloop-operator-key": operatorKey } });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ error: "OPERATOR_OPERATION_ID_REQUIRED" });
    expect(queryRaw).not.toHaveBeenCalled();
    await server.close();
  });

  it("fails closed when the operator key is missing before reading persistence", async () => {
    const queryRaw = vi.fn();
    const server = app(runtime({ $queryRaw: queryRaw } as unknown as PlatformBootstrapRuntime["prisma"]));
    const response = await server.inject({ method: "GET", url, headers: { "x-planloop-operator-operation-id": operationId } });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ error: "OPERATOR_KEY_REQUIRED" });
    expect(queryRaw).not.toHaveBeenCalled();
    await server.close();
  });

  it("rejects an incorrect operator key before reading persistence", async () => {
    const queryRaw = vi.fn();
    const server = app(runtime({ $queryRaw: queryRaw } as unknown as PlatformBootstrapRuntime["prisma"]));
    const response = await server.inject({
      method: "GET",
      url,
      headers: { "x-planloop-operator-operation-id": operationId, "x-planloop-operator-key": "incorrect-test-key" },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ error: "OPERATOR_KEY_INVALID" });
    expect(queryRaw).not.toHaveBeenCalled();
    await server.close();
  });

  it("returns the bounded service readback with the same authorized operation ID and zero writes", async () => {
    const rows = [
      { migration_name: "0001_initial", finished_at: new Date("2026-09-01T00:00:00.000Z"), rolled_back_at: null, applied_steps_count: 3 },
      { migration_name: "0002_pending", finished_at: null, rolled_back_at: null, applied_steps_count: 0 },
      { migration_name: "0003_rolled_back", finished_at: null, rolled_back_at: new Date("2026-09-02T00:00:00.000Z"), applied_steps_count: 1 },
    ];
    const queryRaw = vi.fn(async () => rows);
    const server = app(runtime({ $queryRaw: queryRaw } as unknown as PlatformBootstrapRuntime["prisma"]));
    const response = await server.inject({
      method: "GET",
      url,
      headers: {
        "x-planloop-operator-operation-id": operationId,
        "x-planloop-operator-key": operatorKey,
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(queryRaw).toHaveBeenCalledOnce();
    expect(response.json()).toEqual({
      schemaVersion: 1,
      scope: "PRISMA_MIGRATION_HISTORY",
      complete: true,
      migrationCount: 3,
      appliedCount: 1,
      pendingCount: 1,
      failedOrRolledBackCount: 1,
      migrations: [
        { migrationName: "0001_initial", finishedAt: "2026-09-01T00:00:00.000Z", rolledBackAt: null, appliedStepsCount: 3, classification: "APPLIED" },
        { migrationName: "0002_pending", finishedAt: null, rolledBackAt: null, appliedStepsCount: 0, classification: "PENDING" },
        { migrationName: "0003_rolled_back", finishedAt: null, rolledBackAt: "2026-09-02T00:00:00.000Z", appliedStepsCount: 1, classification: "FAILED_OR_ROLLED_BACK" },
      ],
      writesPerformed: 0,
    });
    await server.close();
  });

  it("returns an unavailable response instead of success when the migration-history query fails", async () => {
    const queryRaw = vi.fn(async () => { throw new Error("controlled database query failure"); });
    const server = app(runtime({ $queryRaw: queryRaw } as unknown as PlatformBootstrapRuntime["prisma"]));
    const response = await server.inject({
      method: "GET",
      url,
      headers: {
        "x-planloop-operator-operation-id": operationId,
        "x-planloop-operator-key": operatorKey,
      },
    });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ error: "PLATFORM_MIGRATION_READBACK_UNAVAILABLE" });
    expect(queryRaw).toHaveBeenCalledOnce();
    await server.close();
  });

  it("does not expose a migration-history writer through POST", async () => {
    const queryRaw = vi.fn();
    const server = app(runtime({ $queryRaw: queryRaw } as unknown as PlatformBootstrapRuntime["prisma"]));
    const response = await server.inject({ method: "POST", url, payload: { sql: "UPDATE _prisma_migrations SET finished_at = now()" } });

    expect(response.statusCode).toBe(404);
    expect(queryRaw).not.toHaveBeenCalled();
    await server.close();
  });
});
