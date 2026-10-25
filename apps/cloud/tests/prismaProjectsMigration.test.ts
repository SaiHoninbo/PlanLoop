import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const prismaRoot = resolve(process.cwd(), "prisma");
const migrationName = "0019_projects_card_persistence";
const migrationSql = readFileSync(resolve(prismaRoot, "migrations", migrationName, "migration.sql"), "utf8");
const schema = readFileSync(resolve(prismaRoot, "schema.prisma"), "utf8");

describe("Projects Prisma persistence contract", () => {
  it("adds the Projects migration after the existing append-only migrations", () => {
    const migrations = readdirSync(resolve(prismaRoot, "migrations"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    const historicalLineage = [
      "0018_goal_repo_binding_append_only",
      migrationName,
      "0020_goal_git_custody_durable",
      "0021_engineering_intent_persistence",
      "0022_capability_policy_foundation",
      "0023_proposal_decision_persistence",
      "0024_cloud_native_human_auth_email_otp",
      "0025_password_credential",
      "0026_native_human_auth_principal",
      "0027_semantic_claim_evidence_resource_core",
    ];
    expect(migrations.filter((entry) => historicalLineage.includes(entry))).toEqual(historicalLineage);
  });

  it("creates durable Project and ProjectCard tables with isolation FKs and no destructive DDL", () => {
    expect(migrationSql).toContain('CREATE TABLE "Project"');
    expect(migrationSql).toContain('CREATE TABLE "ProjectCard"');
    expect(migrationSql).toContain('"deletedAt" TIMESTAMP(3)');
    expect(migrationSql).toContain('"ProjectCard_projectId_organizationId_workspaceId_fkey"');
    expect(migrationSql).toContain('"Project_workspaceId_organizationId_fkey"');
    expect(migrationSql.match(/ON DELETE RESTRICT/g)?.length).toBe(7);
    expect(migrationSql).toContain('"ProjectCard_projectId_workspaceId_deletedAt_createdAt_idx"');
    expect(migrationSql).not.toMatch(/DROP TABLE|TRUNCATE|DELETE FROM/i);
  });

  it("keeps the Prisma schema aligned with attribution, scope, and soft-delete fields", () => {
    expect(schema).toMatch(/model Project \{/);
    expect(schema).toMatch(/model ProjectCard \{/);
    expect(schema).toMatch(/createdByUserId\s+String\s+@db\.Uuid/);
    expect(schema).toMatch(/deletedAt\s+DateTime\?/);
    expect(schema).toContain('@@unique([id, organizationId, workspaceId], map: "Project_id_organizationId_workspaceId_key")');
    expect(schema).toContain('@@unique([id, organizationId])');
  });
});
