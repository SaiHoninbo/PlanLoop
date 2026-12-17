import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expectCanonicalMigrationLineage } from "./helpers/canonicalMigrationLineage.js";

const testsDir = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(testsDir, "..", "prisma", "migrations");
const migrationName = "0038_platform_capability_lifecycle";
const migrationSql = readFileSync(join(migrationsDir, migrationName, "migration.sql"), "utf8");

describe("0038 platform capability lifecycle", () => {
  it("extends the formal migration lineage without rewriting 0034-0037", () => {
    const migrations = readdirSync(migrationsDir).filter(entry => /^\d{4}_/.test(entry)).sort();
    const migrationIndex = migrations.indexOf(migrationName);
    expect(migrations[migrationIndex - 1]).toBe("0037_orphan_run_disposition_evidence");
    expectCanonicalMigrationLineage(migrations);
    expect(migrationSql.startsWith("BEGIN;")).toBe(true);
    expect(migrationSql.trimEnd().endsWith("COMMIT;")).toBe(true);
  });

  it("persists retirement as a terminal catalog state and records its audit event", () => {
    expect(migrationSql).toContain("'RETIRED'");
    expect(migrationSql).toContain("'CAPABILITY_RETIRED'");
    expect(migrationSql).toContain('(("status" = \'PUBLISHED\') = ("publication" IS NOT NULL))');
    expect(migrationSql).toContain("PlatformCapabilityAuditEvent_immutable_guard");
    expect(migrationSql).toContain("PlatformCapabilityRuntimeEvidence_immutable_guard");
  });
});
