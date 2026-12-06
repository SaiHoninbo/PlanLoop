import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expectCanonicalMigrationLineage } from "./helpers/canonicalMigrationLineage.js";

const testsDir = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(testsDir, "..", "prisma", "migrations");
const migrationName = "0037_orphan_run_disposition_evidence";
const migrationSql = readFileSync(join(migrationsDir, migrationName, "migration.sql"), "utf8");

describe("0037 immutable orphan run disposition evidence", () => {
  it("extends canonical migration lineage after 0036 without rewriting history", () => {
    const migrations = readdirSync(migrationsDir).filter(entry => /^\d{4}_/.test(entry)).sort();
    const migrationIndex = migrations.indexOf(migrationName);
    expect(migrations[migrationIndex - 1]).toBe("0036_device_repository_location_revision_history");
    expectCanonicalMigrationLineage(migrations);
    expect(migrationSql.startsWith("BEGIN;")).toBe(true);
    expect(migrationSql.trimEnd().endsWith("COMMIT;")).toBe(true);
  });

  it("adds only nullable evidence, binds it to the exact existing Job identity, and makes it immutable", () => {
    expect(migrationSql).toContain('ADD COLUMN "orphanDisposition" JSONB');
    expect(migrationSql).toContain('"orphanDisposition" IS NULL');
    expect(migrationSql).toContain(") IS TRUE");
    for (const field of ["id", "organizationId", "workspaceId", "intentId", "intentRevisionId", "goalId", "goalVersionId", "repositoryBindingId", "repositoryId", "targetDeviceId", "executionRunId", "writerLeaseId"]) {
      expect(migrationSql).toContain(`"${field}"`);
    }
    expect(migrationSql).toContain("orphan disposition is immutable");
    expect(migrationSql).toContain('NEW."status" <> \'RUNNING\'');
    expect(migrationSql).toContain('NEW."terminalResult" IS NOT NULL');
    expect(migrationSql).not.toMatch(/UPDATE\s+"EngineeringExecutionJob"/u);
    expect(migrationSql).not.toMatch(/ALTER TABLE\s+"EngineeringExecutionJob"[^;]*(?:status|terminalResult|terminalAt)/u);
    expect(migrationSql).not.toMatch(/CREATE TYPE|ADD VALUE/u);
  });
});
