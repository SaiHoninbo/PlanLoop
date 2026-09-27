import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const testsDir = dirname(fileURLToPath(import.meta.url));
const cloudDir = join(testsDir, "..");
const migrationsDir = join(cloudDir, "prisma", "migrations");
const migrationPath = join(migrationsDir, "0020_goal_git_custody_durable", "migration.sql");
const schemaPath = join(cloudDir, "prisma", "schema.prisma");

describe("0020 durable Goal Git custody migration", () => {
  it("is the forward additive migration after the accepted Phase A lineage", () => {
    const migrations = readdirSync(migrationsDir).filter((entry) => /^\d{4}_/.test(entry)).sort();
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

  it("creates aggregate and append-only revision authority without historical fabrication", () => {
    const sql = readFileSync(migrationPath, "utf8");
    expect(sql).toContain('CREATE TABLE "GoalGitCustody"');
    expect(sql).toContain('CREATE TABLE "GoalGitCustodyRevision"');
    expect(sql).toContain('CREATE UNIQUE INDEX "GoalGitCustodyRevision_idempotency_key"');
    expect(sql).toContain('CREATE TRIGGER "GoalGitCustodyRevision_immutable_guard"');
    expect(sql).toContain('CREATE TRIGGER "GoalGitCustody_identity_guard"');
    expect(sql).toContain('GoalGitCustodyRevision_writer_audit_fk');
    expect(sql).toContain('ALTER TABLE "GoalLifecycleCloseout"');
    expect(sql).toContain('GoalLifecycleCloseout_custody_revision_fk');
    expect(sql).toMatch(/no historical backfill/i);
    expect(sql).not.toMatch(/\bDROP\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i);
    expect(sql).not.toMatch(/INSERT\s+INTO/i);
    expect(sql).toContain('"repositoryBindingId" UUID NOT NULL');
    expect(sql).toContain('"acceptedIdentity" JSONB');
    expect(sql).toContain('"mode" TEXT NOT NULL');
    expect(sql).toContain('"evaluationDigest" TEXT NOT NULL');
    expect(sql).toContain('GoalGitCustody_source_identity_check');
    expect(sql).toContain('GoalGitCustodyRevision_mode_check');
  });

  it("keeps the schema identity immutable while allowing current revision projection updates", () => {
    const schema = readFileSync(schemaPath, "utf8");
    expect(schema).toContain("model GoalGitCustody {");
    expect(schema).toContain("model GoalGitCustodyRevision {");
    expect(schema).toContain("writerLeaseAuditEventId");
    expect(schema).toContain("goalGitCustodyRevisionId");
    expect(schema).toContain("currentRevision");
    expect(schema).toContain("@@unique([custodyId, idempotencyKey]");
    expect(schema).toContain("repositoryBindingId");
    expect(schema).toContain("goalVersionId");
    expect(schema).toContain("acceptedIdentity");
    expect(schema).toContain("currentState");
    expect(schema).toContain("evaluationDigest");
    expect(schema).toContain("successorAdmission");
  });

  it("preserves the latest Phase A variant and authority payload as durable data", () => {
    const sql = readFileSync(migrationPath, "utf8");
    expect(sql).toContain("'SOURCE_CHANGE', 'NO_SOURCE_CHANGE'");
    expect(sql).toContain('"evaluation" JSONB NOT NULL');
    expect(sql).toContain('"decision" JSONB NOT NULL');
    expect(sql).toContain('OLD."acceptedIdentity" IS DISTINCT FROM NEW."acceptedIdentity"');
    expect(sql).toContain('OLD."repositoryBindingId" IS DISTINCT FROM NEW."repositoryBindingId"');
  });
});
