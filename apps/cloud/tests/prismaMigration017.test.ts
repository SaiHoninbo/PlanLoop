import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const testsDir = dirname(fileURLToPath(import.meta.url));
const cloudDir = join(testsDir, "..");
const migrationsDir = join(cloudDir, "prisma", "migrations");
const migrationPath = join(migrationsDir, "0017_goal_lifecycle_closeout_escrow", "migration.sql");
const servicePath = join(cloudDir, "src", "goalLifecycleCloseoutService.ts");
const baseline = "281ad1fc9bebd465c6e006cdde43edb87c36dfdb";

describe("0017 Goal lifecycle closeout migration", () => {
  it("remains ordered in the accepted forward migration lineage", () => {
    const migrations = readdirSync(migrationsDir).filter((entry) => /^\d{4}_/.test(entry)).sort();
    expect(migrations).toHaveLength(27);
    expect(migrations[0]).toMatch(/^0001_/);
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
    expect(migrations.map((entry) => Number(entry.slice(0, 4)))).toEqual(Array.from({ length: 27 }, (_, index) => index + 1));
  });

  it("leaves 0001-0016 byte-identical and makes 0017 additive", () => {
    const oldMigrations = readdirSync(migrationsDir).filter((entry) => /^00(?:0[1-9]|1[0-6])_/.test(entry)).flatMap((entry) => [join("apps/cloud/prisma/migrations", entry, "migration.sql")]);
    const result = execFileSync("git", ["diff", "--exit-code", baseline, "--", ...oldMigrations], { cwd: join(cloudDir, "..", ".."), encoding: "utf8" });
    expect(result).toBe("");
    const sql = readFileSync(migrationPath, "utf8");
    expect(sql).toContain('CREATE TABLE "GoalLifecycleCloseout"');
    expect(sql).toContain('CREATE TRIGGER "GoalLifecycleCloseout_immutable_guard"');
    expect(sql).toContain('BEFORE UPDATE OR DELETE ON "GoalLifecycleCloseout"');
    expect(sql).toContain("ERRCODE = '55000'");
    expect(sql).toContain('"deviceId", "proofRequestId"');
    expect(sql).toContain('"deviceId", "proofNonce"');
    expect(sql).toContain('"providerAttestationId"');
    expect(sql).toContain('"providerEvidenceDigest"');
    expect(sql).toContain('"providerAttestationExpiresAt"');
    expect(sql).toContain('"baselineCommit"');
    expect(sql).toContain('"changedPathsDigest"');
    expect(sql).not.toMatch(/\bDROP\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i);
  });

  it("enforces the closeout state and custody method at the database boundary", () => {
    const sql = readFileSync(migrationPath, "utf8");
    expect(sql).toContain('"finalObservedProviderState" = \'BLOCKED\'');
    expect(sql).toContain('"rewritten" = false');
    expect(sql).toContain('"planloopClosed" = true');
    expect(sql).toContain("ENROLLED_DEVICE_ESCROW_ATTESTATION_V1");
    expect(sql).toContain('"candidateBytesPreserved" = \'VERIFIED\'');
    expect(sql).toContain('"candidateBytesPreserved" = \'NOT_PROVEN\'');
    expect(sql).toContain('"attestationExpiresAt" <= "proofIssuedAt" + INTERVAL \'5 minutes\'');
    expect(sql).toContain('GoalLifecycleCloseout_provider_attestation_fk');
    expect(sql).toContain('GoalLifecycleCloseout_membership_scope_fk');
    expect(sql).toContain('GoalLifecycleCloseout_goal_repo_binding_fk');
    expect(sql).toContain('GoalLifecycleCloseout_device_location_fk');
  });

  it("keeps Cloud authority fail-closed when attestation or independent custody is unavailable", () => {
    const service = readFileSync(servicePath, "utf8");
    expect(service).toContain("providerGoalBindingAttestation.findUnique");
    expect(service).toContain("PROVIDER_ATTESTATION_INVALID");
    expect(service).toContain("request.baselineCommit !== request.inheritedHead");
    expect(service).toContain("CUSTODY_ATTESTATION_REQUIRED");
  });
});
