import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const testsDir = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(testsDir, "..", "prisma", "migrations");
const cloudDir = join(testsDir, "..");
const migrationName = "0036_device_repository_location_revision_history";
const migrationSql = readFileSync(join(migrationsDir, migrationName, "migration.sql"), "utf8");

describe("0036 immutable device repository location revisions", () => {
  it("is the additive migration after the current 0035 lineage", () => {
    const migrations = readdirSync(migrationsDir).filter(entry => /^\d{4}_/.test(entry)).sort();
    const migrationIndex = migrations.indexOf(migrationName);
    expect(migrations[migrationIndex - 1]).toBe("0035_allow_second_stage_unstarted_writer_lease");
    expect(migrationSql.startsWith("BEGIN;")).toBe(true);
    expect(migrationSql.trimEnd().endsWith("COMMIT;")).toBe(true);
  });

  it("keeps the pinned Prisma CLI available to maintenance scripts without shipping it in production", () => {
    const packageManifest = JSON.parse(readFileSync(join(cloudDir, "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
      devDependencies?: Record<string, string>;
      scripts: Record<string, string>;
    };
    const lockfile = JSON.parse(readFileSync(join(cloudDir, "package-lock.json"), "utf8")) as {
      packages: Record<string, { dependencies?: Record<string, string>; version?: string }>;
    };
    const pinnedVersion = "6.19.3";

    const pinnedCli = `npx --yes --package=prisma@${pinnedVersion} prisma`;

    expect(packageManifest.dependencies.prisma).toBeUndefined();
    expect(packageManifest.devDependencies?.prisma).toBeUndefined();
    expect(lockfile.packages[""]?.dependencies?.prisma).toBeUndefined();
    expect(lockfile.packages["node_modules/prisma"]).toBeUndefined();
    expect(lockfile.packages["node_modules/@prisma/config"]).toBeUndefined();
    expect(packageManifest.scripts["prisma:generate"]).toBe(`${pinnedCli} generate`);
    expect(packageManifest.scripts["prisma:validate"]).toBe(`${pinnedCli} validate`);
    expect(packageManifest.scripts["prisma:migrate:status"]).toBe(`${pinnedCli} migrate status`);
    expect(packageManifest.scripts["prisma:migrate:deploy"]).toBe(`${pinnedCli} migrate deploy`);
  });

  it("backfills current and referenced historical snapshots before replacing exact-snapshot FKs", () => {
    const backfillStart = migrationSql.indexOf("INSERT INTO \"DeviceRepositoryLocationRevision\"");
    const constraintMoveStart = migrationSql.indexOf("-- Move all immutable evidence relationships");
    expect(backfillStart).toBeGreaterThanOrEqual(0);
    expect(constraintMoveStart).toBeGreaterThan(backfillStart);
    const backfillSql = migrationSql.slice(backfillStart, constraintMoveStart);
    const sources = ["DeviceRepositoryLocation", "ProviderGoalBindingAttestation", "GoalLifecycleCloseout", "GenesisBootstrap"];
    for (const source of sources) {
      expect(backfillSql).toContain(`FROM \"${source}\"`);
      expect(backfillSql).toContain("ON CONFLICT (\"deviceRepositoryLocationId\", \"locationRevision\") DO NOTHING");
    }

    const newConstraints = [
      "GenesisBootstrap_location_revision_fkey",
      "ProviderGoalBindingAttestation_location_revision_fkey",
      "GoalLifecycleCloseout_device_location_revision_fk",
    ];
    const newConstraintOffsets = newConstraints.map(name => migrationSql.indexOf(`ADD CONSTRAINT \"${name}\"`));
    expect(newConstraintOffsets.every(offset => offset > constraintMoveStart)).toBe(true);
    const oldConstraintDrop = migrationSql.indexOf("DROP CONSTRAINT \"GenesisBootstrap_location_fkey\"");
    expect(oldConstraintDrop).toBeGreaterThan(Math.max(...newConstraintOffsets));
    expect(migrationSql).not.toMatch(/UPDATE\s+\"(?:GenesisBootstrap|ProviderGoalBindingAttestation|GoalLifecycleCloseout)\"/);
  });

  it("captures legacy current-location writes before enforcing history foreign keys", () => {
    const trigger = migrationSql.indexOf('CREATE TRIGGER "DeviceRepositoryLocation_capture_revision_trg"');
    const firstHistoryConstraint = migrationSql.indexOf('ADD CONSTRAINT "GenesisBootstrap_location_revision_fkey"');
    expect(trigger).toBeGreaterThan(0);
    expect(firstHistoryConstraint).toBeGreaterThan(trigger);
    expect(migrationSql).toContain('AFTER INSERT OR UPDATE ON "DeviceRepositoryLocation"');
    expect(migrationSql).toContain('ON CONFLICT ("deviceRepositoryLocationId", "locationRevision") DO NOTHING');
    expect(migrationSql).toContain("device repository location revision conflicts with immutable history");
  });
});
