import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const testsDir = dirname(fileURLToPath(import.meta.url));
const cloudDir = join(testsDir, "..");
const migrationsDir = join(cloudDir, "prisma", "migrations");
const migrationPath = join(migrationsDir, "0018_goal_repo_binding_append_only", "migration.sql");
const schemaPath = join(cloudDir, "prisma", "schema.prisma");

describe("0018 GoalRepoBinding append-only successor migration", () => {
  it("is the ordered forward migration after 0017", () => {
    const migrations = readdirSync(migrationsDir).filter((entry) => /^\d{4}_/.test(entry)).sort();
    const migrationIndex = migrations.indexOf("0018_goal_repo_binding_append_only");
    expect(migrationIndex).toBeGreaterThan(0);
    expect(migrations[migrationIndex - 1]).toBe("0017_goal_lifecycle_closeout_escrow");
    expect(migrations[migrationIndex + 1]).toBe("0019_projects_card_persistence");
    expect(migrations.map((entry) => Number(entry.slice(0, 4))))
      .toEqual(Array.from({ length: migrations.length }, (_, index) => index + 1));
  });

  it("drops only the legacy one-binding-per-version fence", () => {
    const sql = readFileSync(migrationPath, "utf8").trim();
    expect(sql).toContain('DROP INDEX "GoalRepoBinding_goalVersionId_key";');
    expect(sql).not.toMatch(/DROP TABLE|TRUNCATE|DELETE\s+FROM|ALTER TABLE .*DROP CONSTRAINT/i);
    expect(sql).not.toContain("GoalRepoBinding_attestation_identity_key");
  });

  it("keeps immutable snapshot identity in the Prisma model", () => {
    const schema = readFileSync(schemaPath, "utf8");
    expect(schema).not.toContain("@@unique([goalVersionId])");
    expect(schema).toContain("GoalRepoBinding_attestation_identity_key");
    expect(schema).toContain("GenesisBootstrap[]");
  });
});
