import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const testsDir = dirname(fileURLToPath(import.meta.url));
const cloudDir = join(testsDir, "..");
const migrationsDir = join(cloudDir, "prisma", "migrations");
const migrationPath = join(migrationsDir, "0027_semantic_claim_evidence_resource_core", "migration.sql");
const schemaPath = join(cloudDir, "prisma", "schema.prisma");

describe("0027 semantic Claim/Evidence/Resource core migration", () => {
  it("is the additive migration after the frozen 0026 lineage", () => {
    const migrations = readdirSync(migrationsDir).filter((entry) => /^\d{4}_/.test(entry)).sort();
    const migrationIndex = migrations.indexOf("0027_semantic_claim_evidence_resource_core");
    expect(migrationIndex).toBeGreaterThan(0);
    expect(migrations.slice(migrationIndex - 1, migrationIndex + 2)).toEqual([
      "0026_native_human_auth_principal",
      "0027_semantic_claim_evidence_resource_core",
      "0028_execution_scope_approval_version",
    ]);
    const versions = migrations.map(entry => Number(entry.slice(0, 4)));
    const uniqueVersions = [...new Set(versions)];
    expect(uniqueVersions).toEqual(Array.from({ length: uniqueVersions.length }, (_, index) => index + 1));
    expect(migrations.filter(entry => entry.startsWith("0007_"))).toEqual([
      "0007_membership_authority_fk_restrict",
      "0007_zz_legacy_control_session_binding",
    ]);
    expect(versions.filter(version => version === 7)).toHaveLength(2);
    expect(versions).toHaveLength(uniqueVersions.length + 1);
  });

  it("persists only bounded semantic metadata and append-only facts", () => {
    const sql = readFileSync(migrationPath, "utf8");
    for (const table of ["Claim", "EvidenceItem", "Verification", "ClaimEvidenceEdge", "ResourceLedgerEntry"]) expect(sql).toContain(`CREATE TABLE \"${table}\"`);
    expect(sql).toContain("Claim_epistemic_state_check");
    expect(sql).toContain('"semanticRevision" INTEGER NOT NULL DEFAULT 0');
    expect(sql).toContain('"required" BOOLEAN NOT NULL DEFAULT true');
    expect(sql).toContain("Verification_epistemic_state_check");
    expect(sql).toContain("ResourceLedgerEntry_goal_idempotency_key");
    expect(sql).toContain("planloop_reject_semantic_append_mutation");
    expect(sql).not.toMatch(/\bDROP\b|\bTRUNCATE\b|\bDELETE\s+FROM\b|\bINSERT\s+INTO\b/i);
  });

  it("keeps the Prisma models Goal-scoped and separate from provider logs", () => {
    const schema = readFileSync(schemaPath, "utf8");
    expect(schema).toContain("model Claim {");
    expect(schema).toContain("model EvidenceItem {");
    expect(schema).toContain("model Verification {");
    expect(schema).toContain("model ClaimEvidenceEdge {");
    expect(schema).toContain("model ResourceLedgerEntry {");
    expect(schema).toContain("semanticRevision Int @default(0)");
    expect(schema).toContain("goalId               String   @db.Uuid");
    expect(schema).not.toContain("RawProviderLog");
  });
});
