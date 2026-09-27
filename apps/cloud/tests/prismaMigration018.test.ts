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
    expect(migrations.at(-11)).toBe("0017_goal_lifecycle_closeout_escrow");
    expect(migrations.at(-10)).toBe("0018_goal_repo_binding_append_only");
    expect(migrations.at(-9)).toBe("0019_projects_card_persistence");
    expect(migrations.at(-8)).toBe("0020_goal_git_custody_durable");
    expect(migrations.at(-7)).toBe("0021_engineering_intent_persistence");
    expect(migrations.at(-6)).toBe("0022_capability_policy_foundation");
    expect(migrations.at(-5)).toBe("0023_proposal_decision_persistence");
    expect(migrations.at(-4)).toBe("0024_cloud_native_human_auth_email_otp");
    expect(migrations.at(-3)).toBe("0025_password_credential");
    expect(migrations.at(-2)).toBe("0026_native_human_auth_principal");
    expect(migrations.at(-1)).toBe("0027_semantic_claim_evidence_resource_core");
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
