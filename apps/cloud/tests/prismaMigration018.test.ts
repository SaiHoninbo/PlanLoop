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
    expect(migrations.slice(migrationIndex - 1, migrationIndex + 10)).toEqual([
      "0017_goal_lifecycle_closeout_escrow",
      "0018_goal_repo_binding_append_only",
      "0019_projects_card_persistence",
      "0020_goal_git_custody_durable",
      "0021_engineering_intent_persistence",
      "0022_capability_policy_foundation",
      "0023_proposal_decision_persistence",
      "0024_cloud_native_human_auth_email_otp",
      "0025_password_credential",
      "0026_native_human_auth_principal",
      "0027_semantic_claim_evidence_resource_core",
    ]);
    const versions = migrations.map(entry => Number(entry.slice(0, 4)));
    expect(versions).toEqual(Array.from({ length: versions.length }, (_, index) => index + 1));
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
