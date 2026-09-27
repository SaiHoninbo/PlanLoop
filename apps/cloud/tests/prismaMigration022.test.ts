import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const testsDir = dirname(fileURLToPath(import.meta.url));
const cloudDir = join(testsDir, "..");
const migrationsDir = join(cloudDir, "prisma", "migrations");
const migrationName = "0022_capability_policy_foundation";
const migrationPath = join(migrationsDir, migrationName, "migration.sql");
const schemaPath = join(cloudDir, "prisma", "schema.prisma");

describe("0022 workspace capability policy foundation migration", () => {
  it("is the additive successor to the accepted 0021 lineage", () => {
    const migrations = readdirSync(migrationsDir).filter(entry => /^\d{4}_/.test(entry)).sort();
    expect(migrations.at(-7)).toBe("0021_engineering_intent_persistence");
    expect(migrations.at(-6)).toBe(migrationName);
    expect(migrations.at(-5)).toBe("0023_proposal_decision_persistence");
    expect(migrations.at(-4)).toBe("0024_cloud_native_human_auth_email_otp");
    expect(migrations.at(-3)).toBe("0025_password_credential");
    expect(migrations.at(-2)).toBe("0026_native_human_auth_principal");
    expect(migrations.at(-1)).toBe("0027_semantic_claim_evidence_resource_core");
    expect(migrations.map(entry => Number(entry.slice(0, 4)))).toEqual(Array.from({ length: 27 }, (_, index) => index + 1));
  });

  it("creates a workspace policy head and generic overrides with bounded constraints", () => {
    const sql = readFileSync(migrationPath, "utf8");
    expect(sql).toContain('CREATE TABLE "WorkspaceCapabilityPolicy"');
    expect(sql).toContain('CREATE TABLE "WorkspaceCapabilityPolicyOverride"');
    expect(sql).toContain('"WorkspaceCapabilityPolicy_workspace_scope_key"');
    expect(sql).toContain('"WorkspaceCapabilityPolicy_id_scope_key"');
    expect(sql).toContain('"WorkspaceCapabilityPolicy_organization_revision_idx"');
    expect(sql).toContain('"WorkspaceCapabilityPolicyOverride_policy_capability_key"');
    expect(sql).toContain('"WorkspaceCapabilityPolicyOverride_id_scope_key"');
    expect(sql).toContain('"WorkspaceCapabilityPolicyOverride_scope_capability_idx"');
    expect(sql).toContain('CHECK ("revision" > 0)');
    expect(sql).toContain('CHECK ("policyVersion" = 1)');
    expect(sql).toContain('CHECK ("effect" IN (\'ALLOW\', \'RESTRICT\'))');
    expect(sql).toContain('"WorkspaceCapabilityPolicy_organization_fk"');
    expect(sql).toContain('"WorkspaceCapabilityPolicy_workspace_scope_fk"');
    expect(sql).toContain('"WorkspaceCapabilityPolicyOverride_policy_scope_fk"');
    expect(sql).toContain('"capabilityId" TEXT NOT NULL');
    expect(sql).toMatch(/ON DELETE RESTRICT/g);
    expect(sql).toMatch(/no historical backfill/i);
    expect(sql).not.toMatch(/\bDROP\b|\bTRUNCATE\b|\bDELETE\s+FROM\b|\bINSERT\s+INTO\b/i);
    expect(sql).not.toMatch(/readonlyFilesystemEnabled|executionAuthorized/);
    expect(sql).not.toMatch(/CapabilityDefinition|SubjectGrant|ProviderCapability/i);
  });

  it("keeps policy persistence separate from existing authority tokens and runtime grants", () => {
    const schema = readFileSync(schemaPath, "utf8");
    expect(schema).toContain("model WorkspaceCapabilityPolicy {");
    expect(schema).toContain("model WorkspaceCapabilityPolicyOverride {");
    expect(schema).toContain("capabilityId   String");
    expect(schema).toContain("effect         String");
    expect(schema).toContain("overrides                WorkspaceCapabilityPolicyOverride[]");
    expect(schema).not.toContain("readonlyFilesystemEnabled");
    expect(schema).not.toContain("executionAuthorized");
    expect(schema).toContain('@@unique([workspaceId, organizationId], map: "WorkspaceCapabilityPolicy_workspace_scope_key")');
    expect(schema).toContain('@@unique([policyId, capabilityId], map: "WorkspaceCapabilityPolicyOverride_policy_capability_key")');
    expect(schema).toContain('@@index([organizationId, revision], map: "WorkspaceCapabilityPolicy_organization_revision_idx")');
    expect(schema).toContain("capabilityPolicy WorkspaceCapabilityPolicy?");
    expect(schema).not.toContain("model CapabilityDefinition");
    expect(schema).not.toContain("model SubjectCapabilityGrant");
  });
});
