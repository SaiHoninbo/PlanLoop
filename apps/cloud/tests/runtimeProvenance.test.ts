import { describe, expect, it, vi } from "vitest";
import {
  canonicalDatabaseConnectionIdentity,
  computeDatabaseBindingFingerprint,
  computeDatabaseObservationFingerprint,
  computeDeploymentIdentityDigest,
  createRuntimeProvenanceReader,
  normalizeSourceRevision,
  resolvePlatformSourceRevision,
} from "../src/runtimeProvenance.js";

const revision = "A7C101DF3BA9C2DDB749FB732C3E757DF2ABD528";
const databaseUrl = "postgresql://runtime-user:super-secret@db.example:5432/planloop?sslmode=require";

describe("runtime provenance projection", () => {
  it("accepts only strict source revisions and ignores manually named SHA variables", () => {
    expect(normalizeSourceRevision(revision)).toBe(revision.toLowerCase());
    expect(normalizeSourceRevision("not-a-commit")).toBeNull();
    expect(resolvePlatformSourceRevision({ SOURCE_REVISION: revision, PLANLOOP_SOURCE_REVISION: revision })).toBeNull();
    expect(resolvePlatformSourceRevision({ ZEABUR_GIT_COMMIT_SHA: revision })).toBe(revision.toLowerCase());
    expect(resolvePlatformSourceRevision({ ZEABUR_GIT_COMMIT_SHA: "invalid" })).toBeNull();
  });

  it("removes credentials and query parameters from the connection identity", () => {
    expect(canonicalDatabaseConnectionIdentity(databaseUrl)).toBe("postgresql://db.example:5432/planloop");
    expect(canonicalDatabaseConnectionIdentity("postgresql://other:other-secret@db.example:5432/planloop?sslmode=disable")).toBe("postgresql://db.example:5432/planloop");
    expect(canonicalDatabaseConnectionIdentity("https://db.example/planloop")).toBeNull();
  });

  it("computes deterministic fingerprints that distinguish database targets", () => {
    const identity = { databaseName: "planloop", schemaName: "public" };
    const first = computeDatabaseBindingFingerprint(databaseUrl, identity);
    expect(first).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(computeDatabaseBindingFingerprint(databaseUrl, identity)).toBe(first);
    expect(computeDatabaseBindingFingerprint("postgresql://other:secret@db.example:5432/other", identity)).not.toBe(first);
    expect(computeDatabaseBindingFingerprint(databaseUrl, { databaseName: "other", schemaName: "public" })).not.toBe(first);
    expect(computeDatabaseBindingFingerprint(databaseUrl, null)).toBeNull();
  });

  it("computes a deterministic database-observable fingerprint", () => {
    const identity = { databaseName: "planloop", schemaName: "public" };
    const first = computeDatabaseObservationFingerprint("123456789", identity);
    expect(first).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(computeDatabaseObservationFingerprint(123456789n, identity)).toBe(first);
    expect(computeDatabaseObservationFingerprint("000123456789", identity)).toBe(first);
    expect(computeDatabaseObservationFingerprint("123456788", identity)).not.toBe(first);
    expect(computeDatabaseObservationFingerprint("123456789", { databaseName: "other", schemaName: "public" })).not.toBe(first);
    expect(computeDatabaseObservationFingerprint("123456789", { databaseName: "planloop", schemaName: "private" })).not.toBe(first);
    expect(computeDatabaseObservationFingerprint("not-a-system-identifier", identity)).toBeNull();
    expect(computeDatabaseObservationFingerprint(1.5, identity)).toBeNull();
    expect(computeDatabaseObservationFingerprint("18446744073709551616", identity)).toBeNull();
    expect(computeDatabaseObservationFingerprint("123456789", null)).toBeNull();
  });

  it("computes a deterministic deployment identity only from valid immutable inputs", () => {
    const first = computeDeploymentIdentityDigest(revision, "production");
    expect(first).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(computeDeploymentIdentityDigest(revision, "production")).toBe(first);
    expect(computeDeploymentIdentityDigest(revision, "staging")).not.toBe(first);
    expect(computeDeploymentIdentityDigest(null, "production")).toBeNull();
    expect(computeDeploymentIdentityDigest(revision, null)).toBeNull();
    expect(computeDeploymentIdentityDigest("not-a-commit", "production")).toBeNull();
  });

  it("projects a proven source/database composition without exposing credentials", async () => {
    const reader = createRuntimeProvenanceReader({
      sourceRevision: revision,
      runtimeEnvironment: "staging",
      databaseUrl,
      readDatabaseIdentity: async () => ({ databaseName: "planloop", schemaName: "public" }),
      readDatabaseSystemIdentifier: async () => "123456789",
      providerDiscoveryMode: "PRISMA_PROVIDER_STORE",
      accountAuthComposed: false,
    });
    const result = await reader.read();
    expect(result).toMatchObject({
      schemaVersion: 1,
      service: "planloop-cloud",
      sourceRevision: revision.toLowerCase(),
      sourceRevisionStatus: "PROVEN",
      runtimeEnvironment: "staging",
      runtimeEnvironmentStatus: "PROVEN",
      databaseBindingStatus: "PROVEN",
      databaseObservationStatus: "PROVEN",
      databaseObservationMethod: "POSTGRES_SYSTEM_IDENTIFIER_V1",
      providerDiscoveryMode: "PRISMA_PROVIDER_STORE",
      accountAuthComposed: false,
    });
    expect(result.databaseBindingFingerprint).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(result.databaseObservationFingerprint).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(JSON.stringify(result)).not.toContain("super-secret");
    expect(JSON.stringify(result)).not.toContain("runtime-user");
  });

  it("fails closed when the database identity cannot be read", async () => {
    const reader = createRuntimeProvenanceReader({
      sourceRevision: revision,
      runtimeEnvironment: "production",
      databaseUrl,
      readDatabaseIdentity: vi.fn(async () => { throw new Error("connection string contains a secret"); }),
      readDatabaseSystemIdentifier: vi.fn(async () => "987654321"),
      providerDiscoveryMode: "ACCOUNT_AUTH",
      accountAuthComposed: true,
    });
    await expect(reader.read()).resolves.toMatchObject({
      sourceRevisionStatus: "PROVEN",
      databaseBindingFingerprint: null,
      databaseBindingStatus: "NOT_PROVEN",
      databaseObservationFingerprint: null,
      databaseObservationStatus: "NOT_PROVEN",
      providerDiscoveryMode: "ACCOUNT_AUTH",
      accountAuthComposed: true,
    });
  });

  it("fails closed when PostgreSQL system identity is unavailable or malformed", async () => {
    const identity = { databaseName: "planloop", schemaName: "public" };
    const permissionDenied = createRuntimeProvenanceReader({
      databaseUrl,
      readDatabaseIdentity: async () => identity,
      readDatabaseSystemIdentifier: async () => { throw new Error("permission denied"); },
      accountAuthComposed: false,
    });
    await expect(permissionDenied.read()).resolves.toMatchObject({
      databaseBindingStatus: "PROVEN",
      databaseObservationFingerprint: null,
      databaseObservationStatus: "NOT_PROVEN",
      databaseObservationMethod: "POSTGRES_SYSTEM_IDENTIFIER_V1",
    });

    const malformed = createRuntimeProvenanceReader({
      readDatabaseIdentity: async () => identity,
      readDatabaseSystemIdentifier: async () => ({ systemIdentifier: "not-a-number" }),
      accountAuthComposed: false,
    });
    await expect(malformed.read()).resolves.toMatchObject({
      databaseObservationFingerprint: null,
      databaseObservationStatus: "NOT_PROVEN",
    });
  });
});
