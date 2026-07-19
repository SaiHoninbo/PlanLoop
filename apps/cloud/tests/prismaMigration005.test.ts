import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  new URL("../prisma/migrations/0005_project_ref_authority_snapshot/migration.sql", import.meta.url),
  "utf8",
);

describe("S2A 0005 migration SQL regression", () => {
  it("is executable-shaped and contains the frozen authority snapshot schema", () => {
    const normalized = migration.trimEnd();

    expect(normalized.length).toBeGreaterThan(0);
    expect(normalized.endsWith(";")).toBe(true);
    expect(normalized).not.toMatch(/,\s*$/);
    expect(normalized).toContain('ADD COLUMN "projectRef" TEXT;');
    expect(normalized).toContain('CREATE TABLE "AuthoritySnapshotNonce"');
    expect(normalized).toContain('CREATE UNIQUE INDEX "AuthoritySnapshotNonce_deviceId_nonce_key"');
    expect(normalized).toContain('ON "AuthoritySnapshotNonce"("deviceId", "nonce");');
    expect(normalized).toContain('CONSTRAINT "AuthoritySnapshotNonce_deviceId_fkey"');
    expect(normalized).toContain('REFERENCES "Device"("id") ON DELETE RESTRICT ON UPDATE CASCADE;');
  });
});
