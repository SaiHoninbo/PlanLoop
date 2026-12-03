import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expectCanonicalMigrationLineage, LEGACY_CONTROL_SESSION_BINDING_MIGRATION } from "./helpers/canonicalMigrationLineage.js";

const testsDir = dirname(fileURLToPath(import.meta.url));
const cloudDir = join(testsDir, "..");
const migrationsDir = join(cloudDir, "prisma", "migrations");
const migrationPath = join(migrationsDir, "0017_goal_lifecycle_closeout_escrow", "migration.sql");
const servicePath = join(cloudDir, "src", "goalLifecycleCloseoutService.ts");
const baseline = "281ad1fc9bebd465c6e006cdde43edb87c36dfdb";

describe("0017 Goal lifecycle closeout migration", () => {
  it("remains ordered in the accepted forward migration lineage", () => {
    const migrations = readdirSync(migrationsDir).filter((entry) => /^\d{4}_/.test(entry)).sort();
    const migrationIndex = migrations.indexOf("0017_goal_lifecycle_closeout_escrow");
    expect(migrationIndex).toBeGreaterThan(0);
    expect(migrations.slice(migrationIndex - 1, migrationIndex + 11)).toEqual([
      "0016_bootstrap_oidc_callback_transport",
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
    expectCanonicalMigrationLineage(migrations);
  });

  it("leaves 0001-0016 byte-identical and makes 0017 additive", () => {
    const oldMigrations = readdirSync(migrationsDir).filter((entry) => /^00(?:0[1-9]|1[0-6])_/.test(entry) && entry !== LEGACY_CONTROL_SESSION_BINDING_MIGRATION).flatMap((entry) => [join("apps/cloud/prisma/migrations", entry, "migration.sql")]);
    const result = execFileSync("git", ["diff", "--exit-code", baseline, "--", ...oldMigrations], { cwd: join(cloudDir, "..", ".."), encoding: "utf8" });
    expect(result).toBe("");
    const compatibilitySQL = readFileSync(join(migrationsDir, LEGACY_CONTROL_SESSION_BINDING_MIGRATION, "migration.sql"));
    expect(createHash("sha256").update(compatibilitySQL).digest("hex"))
      .toBe("55856322afe9e5d9c3c0b201f786418bb15cd75406a2ec4e803061cc0099a370");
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
