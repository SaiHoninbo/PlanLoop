import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const testsDir = dirname(fileURLToPath(import.meta.url));
const cloudDir = join(testsDir, "..");
const migrationsDir = join(cloudDir, "prisma", "migrations");
const migrationPath = join(migrationsDir, "0021_engineering_intent_persistence", "migration.sql");
const schemaPath = join(cloudDir, "prisma", "schema.prisma");

describe("0021 Engineering Intent persistence migration", () => {
  it("is the ordered additive successor to 0020", () => {
    const migrations = readdirSync(migrationsDir).filter(entry => /^\d{4}_/.test(entry)).sort();
    expect(migrations.at(-7)).toBe("0021_engineering_intent_persistence");
    expect(migrations.at(-6)).toBe("0022_capability_policy_foundation");
    expect(migrations.at(-5)).toBe("0023_proposal_decision_persistence");
    expect(migrations.at(-4)).toBe("0024_cloud_native_human_auth_email_otp");
    expect(migrations.at(-3)).toBe("0025_password_credential");
    expect(migrations.at(-2)).toBe("0026_native_human_auth_principal");
    expect(migrations.at(-1)).toBe("0027_semantic_claim_evidence_resource_core");
    expect(migrations.map(entry => Number(entry.slice(0, 4)))).toEqual(Array.from({ length: 27 }, (_, index) => index + 1));
  });

  it("creates only the approved head and immutable revision tables", () => {
    const sql = readFileSync(migrationPath, "utf8");
    expect(sql).toContain('CREATE TABLE "EngineeringIntent"');
    expect(sql).toContain('CREATE TABLE "EngineeringIntentRevision"');
    expect(sql).toContain('CREATE UNIQUE INDEX "EngineeringIntentRevision_version_key"');
    expect(sql).toContain('CREATE TRIGGER "EngineeringIntentRevision_immutable_guard"');
    expect(sql).toContain('"currentState" IN (\'INTENT_DRAFT\', \'NEEDS_ENGINEERING_READBACK\', \'NEEDS_HUMAN_DECISION\', \'INTENT_READY\')');
    expect(sql).toMatch(/no historical backfill/i);
    expect(sql).not.toMatch(/\bDROP\b|\bTRUNCATE\b|\bDELETE\s+FROM\b|\bINSERT\s+INTO\b/i);
    expect(sql).toContain('"payload" JSONB NOT NULL');
    expect(sql).toContain('"payloadDigest" TEXT NOT NULL');
    expect(sql).toContain('EngineeringIntentRevision_intent_scope_fk');
  });

  it("keeps the approved two-table model separate from GoalVersion and ControlSession", () => {
    const schema = readFileSync(schemaPath, "utf8");
    expect(schema).toContain("model EngineeringIntent {");
    expect(schema).toContain("model EngineeringIntentRevision {");
    expect(schema).toContain("goalId            String?");
    expect(schema).toContain("revisions         EngineeringIntentRevision[]");
    expect(schema).not.toContain("EngineeringIntentPayload");
  });
});
