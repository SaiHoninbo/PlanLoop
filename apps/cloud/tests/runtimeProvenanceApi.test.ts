import { describe, expect, it } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";
import { createRuntimeProvenanceReader } from "../src/runtimeProvenance.js";

function baseDependencies() {
  return {
    providerStore: new InMemoryProviderCandidateStore([]),
    deviceStore: new InMemoryDeviceStore(),
    resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner" }),
  };
}

describe("runtime provenance HTTP projection", () => {
  it("returns safe runtime composition and leaves health/readiness unchanged", async () => {
    const app = buildCloudApp({
      ...baseDependencies(),
      readiness: async () => undefined,
      runtimeProvenance: createRuntimeProvenanceReader({
        sourceRevision: "a7c101df3ba9c2ddb749fb732c3e757df2abd528",
        runtimeEnvironment: "staging",
        deploymentIdentityDigest: "sha256:abcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcd",
        databaseUrl: "postgresql://user:password@db.example:5432/planloop",
        readDatabaseIdentity: async () => ({ databaseName: "planloop", schemaName: "public" }),
        readDatabaseSystemIdentifier: async () => "123456789",
        providerDiscoveryMode: "PRISMA_PROVIDER_STORE",
        accountAuthComposed: false,
      }),
    });

    const provenance = await app.inject({ method: "GET", url: "/v1/runtime/provenance" });
    expect(provenance.statusCode).toBe(200);
    expect(provenance.headers["cache-control"]).toBe("no-store");
    expect(provenance.json()).toMatchObject({
      schemaVersion: 1,
      service: "planloop-cloud",
      sourceRevisionStatus: "PROVEN",
      databaseBindingStatus: "PROVEN",
      databaseObservationStatus: "PROVEN",
      databaseObservationMethod: "POSTGRES_SYSTEM_IDENTIFIER_V1",
      providerDiscoveryMode: "PRISMA_PROVIDER_STORE",
      accountAuthComposed: false,
    });
    expect(provenance.body).not.toContain("password");
    expect(provenance.body).not.toContain("postgresql://");
    expect(provenance.body).not.toContain("db.example");
    expect(provenance.body).not.toContain("123456789");

    expect((await app.inject({ method: "GET", url: "/healthz" })).json()).toEqual({ status: "ok", service: "planloop-cloud", contractVersion: "1.1" });
    expect((await app.inject({ method: "GET", url: "/readyz" })).statusCode).toBe(200);
    await app.close();
  });

  it("returns NOT_PROVEN rather than guessing when no immutable metadata is supplied", async () => {
    const app = buildCloudApp(baseDependencies());
    const response = await app.inject({ method: "GET", url: "/v1/runtime/provenance" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      sourceRevision: null,
      sourceRevisionStatus: "NOT_PROVEN",
      databaseBindingFingerprint: null,
      databaseBindingStatus: "NOT_PROVEN",
      databaseObservationFingerprint: null,
      databaseObservationStatus: "NOT_PROVEN",
      databaseObservationMethod: "POSTGRES_SYSTEM_IDENTIFIER_V1",
      providerDiscoveryMode: "PRISMA_PROVIDER_STORE",
      accountAuthComposed: false,
    });
    await app.close();
  });

  it("keeps liveness and readiness healthy when observation is unavailable", async () => {
    const app = buildCloudApp({
      ...baseDependencies(),
      readiness: async () => undefined,
      runtimeProvenance: createRuntimeProvenanceReader({
        databaseUrl: "postgresql://user:password@db.example:5432/planloop",
        readDatabaseIdentity: async () => ({ databaseName: "planloop", schemaName: "public" }),
        readDatabaseSystemIdentifier: async () => { throw new Error("permission denied"); },
        providerDiscoveryMode: "PRISMA_PROVIDER_STORE",
        accountAuthComposed: false,
      }),
    });

    const provenance = await app.inject({ method: "GET", url: "/v1/runtime/provenance" });
    expect(provenance.statusCode).toBe(200);
    expect(provenance.json()).toMatchObject({
      databaseBindingStatus: "PROVEN",
      databaseObservationFingerprint: null,
      databaseObservationStatus: "NOT_PROVEN",
      databaseObservationMethod: "POSTGRES_SYSTEM_IDENTIFIER_V1",
    });
    expect((await app.inject({ method: "GET", url: "/healthz" })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/readyz" })).statusCode).toBe(200);
    await app.close();
  });
});
