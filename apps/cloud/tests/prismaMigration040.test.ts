import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expectCanonicalMigrationLineage } from "./helpers/canonicalMigrationLineage.js";

const testsDir = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(testsDir, "..", "prisma", "migrations");
const migrationName = "0040_approved_deployment_identity_targets";
const migrationSql = readFileSync(join(migrationsDir, migrationName, "migration.sql"), "utf8");

describe("0040 target-bound approved deployment identity", () => {
  it("extends main's forward-only migration lineage", () => {
    const migrations = readdirSync(migrationsDir).filter(entry => /^\d{4}_/.test(entry)).sort();
    const migrationIndex = migrations.indexOf(migrationName);
    expect(migrations[migrationIndex - 1]).toBe("0039_platform_capability_usage_retention");
    expectCanonicalMigrationLineage(migrations);
    expect(migrationSql.startsWith("BEGIN;")).toBe(true);
    expect(migrationSql.trimEnd().endsWith("COMMIT;")).toBe(true);
  });

  it("binds approvals to a distinct Cloud or Native MCP production target and immutable evidence", () => {
    expect(migrationSql).toContain("CHECK (\"target\" IN ('CLOUD', 'NATIVE_MCP'))");
    expect(migrationSql).toContain("\"environmentName\" = 'production'");
    expect(migrationSql).toContain("\"branch\" = 'main'");
    expect(migrationSql).toContain('"sourceTree" TEXT NOT NULL');
    expect(migrationSql).toContain('"serviceId" UUID NOT NULL');
    expect(migrationSql).toContain("ApprovedDeploymentIdentity_immutable_guard");
    expect(migrationSql).toContain("ApprovedDeploymentIdentity");
    expect(migrationSql).not.toMatch(/DROP TABLE|TRUNCATE TABLE|DELETE FROM/u);
  });
});
