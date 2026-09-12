import { describe, expect, it, vi } from "vitest";
import {
  canonicalDatabaseConnectionIdentity,
  computeDatabaseBindingFingerprint,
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

  it("projects a proven source/database composition without exposing credentials", async () => {
    const reader = createRuntimeProvenanceReader({
      sourceRevision: revision,
      runtimeEnvironment: "staging",
      databaseUrl,
      readDatabaseIdentity: async () => ({ databaseName: "planloop", schemaName: "public" }),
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
      providerDiscoveryMode: "PRISMA_PROVIDER_STORE",
      accountAuthComposed: false,
    });
    expect(result.databaseBindingFingerprint).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(JSON.stringify(result)).not.toContain("super-secret");
    expect(JSON.stringify(result)).not.toContain("runtime-user");
  });

  it("fails closed when the database identity cannot be read", async () => {
    const reader = createRuntimeProvenanceReader({
      sourceRevision: revision,
      runtimeEnvironment: "production",
      databaseUrl,
      readDatabaseIdentity: vi.fn(async () => { throw new Error("connection string contains a secret"); }),
      providerDiscoveryMode: "ACCOUNT_AUTH",
      accountAuthComposed: true,
    });
    await expect(reader.read()).resolves.toMatchObject({
      sourceRevisionStatus: "PROVEN",
      databaseBindingFingerprint: null,
      databaseBindingStatus: "NOT_PROVEN",
      providerDiscoveryMode: "ACCOUNT_AUTH",
      accountAuthComposed: true,
    });
  });
});
