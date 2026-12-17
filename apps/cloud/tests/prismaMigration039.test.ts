import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expectCanonicalMigrationLineage } from "./helpers/canonicalMigrationLineage.js";

const testsDir = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(testsDir, "..", "prisma", "migrations");
const migrationName = "0039_platform_capability_usage_retention";
const migrationSql = readFileSync(join(migrationsDir, migrationName, "migration.sql"), "utf8");

describe("0039 capability usage retention", () => {
  it("extends the canonical main migration lineage", () => {
    const migrations = readdirSync(migrationsDir).filter(entry => /^\d{4}_/.test(entry)).sort();
    const migrationIndex = migrations.indexOf(migrationName);
    expect(migrations[migrationIndex - 1]).toBe("0038_platform_capability_lifecycle");
    expectCanonicalMigrationLineage(migrations);
    expect(migrationSql.startsWith("BEGIN;")).toBe(true);
    expect(migrationSql.trimEnd().endsWith("COMMIT;")).toBe(true);
  });

  it("expires raw identifiers while retaining only scoped daily counts", () => {
    expect(migrationSql).toContain('"expiresAt" TIMESTAMP(3) NOT NULL');
    expect(migrationSql).toContain('"expiresAt" > "occurredAt"');
    expect(migrationSql.match(/INTERVAL '365 days'/gu)).toHaveLength(2);
    expect(migrationSql).not.toContain("INTERVAL '366 days'");
    expect(migrationSql).toContain('"PlatformCapabilityUsageAggregate"');
    expect(migrationSql).toContain('"eventCount" INTEGER NOT NULL');
    const aggregateTable = migrationSql.slice(migrationSql.indexOf('CREATE TABLE "PlatformCapabilityUsageAggregate"'), migrationSql.indexOf('CREATE INDEX "PlatformCapabilityUsageAggregate_workspace_time_idx"'));
    expect(aggregateTable).not.toMatch(/actorUserId|sessionId|repositoryId|goalRef|requestId/u);
    expect(migrationSql).toContain("platform capability usage event retention has not expired");
    expect(migrationSql).toContain("capability usage aggregate retention has not expired");
  });

  it("allows Cloud-verified Companion receipts only with the exact runtime and tenant identifiers", () => {
    expect(migrationSql).toContain("\"source\" = 'PLANLOOP_CLOUD_VERIFIED_COMPANION' AND \"runtimeId\" = 'codex-companion' AND \"operationId\" = 'runtime.source_mutation' AND \"eventType\" = 'USED'");
    expect(migrationSql).toContain("\"source\" = 'PLANLOOP_CLOUD_VERIFIED_COMPANION' AND \"runtimeId\" = 'codex-companion' AND \"operationId\" = 'runtime.source_mutation' AND \"eventType\" = 'UNMET_DEMAND'");
    expect(migrationSql).toContain("\"actorUserId\" IS NOT NULL AND \"sessionId\" IS NOT NULL AND \"repositoryId\" IS NOT NULL AND \"goalRef\" IS NOT NULL AND \"requestId\" IS NOT NULL");
  });
});
