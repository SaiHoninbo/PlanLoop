import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const testsDir = dirname(fileURLToPath(import.meta.url));
const cloudDir = join(testsDir, "..");
const migrationsDir = join(cloudDir, "prisma", "migrations");
const migrationName = "0023_proposal_decision_persistence";
const migrationPath = join(migrationsDir, migrationName, "migration.sql");
const schemaPath = join(cloudDir, "prisma", "schema.prisma");

describe("0023 proposal decision persistence migration", () => {
  it("is the additive successor to the accepted 0022 lineage", () => {
    const migrations = readdirSync(migrationsDir).filter(entry => /^\d{4}_/.test(entry)).sort();
    expect(migrations.at(-6)).toBe("0022_capability_policy_foundation");
    expect(migrations.at(-5)).toBe(migrationName);
    expect(migrations.at(-4)).toBe("0024_cloud_native_human_auth_email_otp");
    expect(migrations.at(-3)).toBe("0025_password_credential");
    expect(migrations.at(-2)).toBe("0026_native_human_auth_principal");
    expect(migrations.at(-1)).toBe("0027_semantic_claim_evidence_resource_core");
    expect(migrations.map(entry => Number(entry.slice(0, 4)))).toEqual(Array.from({ length: 27 }, (_, index) => index + 1));
  });

  it("stores only bounded deterministic decision metadata and keeps it append-only", () => {
    const sql = readFileSync(migrationPath, "utf8");
    expect(sql).toContain('CREATE TABLE "EngineeringProposalDecision"');
    expect(sql).toContain('"proposalDigest" TEXT NOT NULL');
    expect(sql).toContain('"frozenScopeDigest" TEXT NOT NULL');
    expect(sql).toContain('"evidenceReferences" JSONB NOT NULL');
    expect(sql).toContain('"EngineeringProposalDecision_identity_key"');
    expect(sql).toContain('"EngineeringProposalDecision_immutable"');
    expect(sql).toContain('"proposalDecisionId" UUID');
    expect(sql).toContain('"EngineeringIntentRevision_proposal_decision_fk"');
    expect(sql).toContain('"baseRevision" INTEGER NOT NULL');
    expect(sql).toContain('"decisionDigest" TEXT NOT NULL');
    expect(sql).toContain('"EngineeringProposalDecision_base_revision_check"');
    expect(sql).toContain('ADD COLUMN "frozenScopeDigest" TEXT');
    expect(sql).toContain("ON DELETE RESTRICT");
    expect(sql).toMatch(/no proposal prose/i);
    expect(sql).not.toMatch(/\bDROP\b|\bTRUNCATE\b|\bDELETE\s+FROM\b|\bINSERT\s+INTO\b/i);
  });

  it("keeps the record scoped to the existing Engineering Intent authority", () => {
    const schema = readFileSync(schemaPath, "utf8");
    expect(schema).toContain("model EngineeringProposalDecision {");
    expect(schema).toContain("frozenScopeDigest String?");
    expect(schema).toContain("baseRevision       Int");
    expect(schema).toContain("decisionDigest     String");
    expect(schema).toContain("proposalDecisions EngineeringProposalDecision[]");
    expect(schema).toContain('@@unique([intentId, intentRevision, proposalDigest, frozenScopeDigest, policyVersion], map: "EngineeringProposalDecision_identity_key")');
    expect(schema).toContain('@@index([organizationId, workspaceId, intentId, intentRevision], map: "EngineeringProposalDecision_intent_revision_idx")');
    expect(schema).not.toContain("model Proposal");
    expect(schema).not.toContain("model Planner");
    expect(schema).not.toContain("model Agent");
  });
});
