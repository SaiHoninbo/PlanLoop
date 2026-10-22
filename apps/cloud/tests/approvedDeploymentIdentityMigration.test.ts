import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const migrationUrl = new URL("../prisma/migrations/0034_approved_deployment_identity_authority/migration.sql", import.meta.url);
const stagingMigrationUrl = new URL("../prisma/migrations/0037_staging_approved_deployment_identity/migration.sql", import.meta.url);

describe("approved deployment identity migration contract", () => {
  it("pins canonical scope, preserves relational ownership, and enforces append-only storage", async () => {
    const sql = await readFile(fileURLToPath(migrationUrl), "utf8");
    expect(sql).toMatch(/"providerId" = 'RAILWAY'/u);
    expect(sql).toMatch(/"projectName" = 'PlanLoop-Cloud'/u);
    expect(sql).toMatch(/"environmentName" = 'production'/u);
    expect(sql).toMatch(/"serviceName" = 'planloop-cloud'/u);
    expect(sql).toMatch(/"branch" = 'main'/u);
    expect(sql).toMatch(/FOREIGN KEY \("workspaceId", "organizationId"\).*REFERENCES "Workspace"\("id", "organizationId"\)/su);
    expect(sql).toMatch(/UNIQUE \("organizationId", "workspaceId", "identityDigest", "sourceCustodyRecordDigest"\)/u);
    expect(sql).toMatch(/BEFORE UPDATE OR DELETE ON "ApprovedDeploymentIdentity"/u);
    expect(sql).toMatch(/BEFORE TRUNCATE ON "ApprovedDeploymentIdentity"/u);
    expect(sql).toMatch(/RAISE EXCEPTION 'ApprovedDeploymentIdentity rows are immutable'/u);
  });

  it("keeps production on main while permitting only the scoped Staging service and branch", async () => {
    const sql = await readFile(fileURLToPath(stagingMigrationUrl), "utf8");
    expect(sql).toMatch(/"environmentName" = 'production' AND "serviceName" = 'planloop-cloud' AND "branch" = 'main'/u);
    expect(sql).toMatch(/"environmentName" = 'staging' AND "serviceName" = 'PlanLoop' AND "branch" = 'codex\/planloop-capability-staging-20261022'/u);
  });
});
