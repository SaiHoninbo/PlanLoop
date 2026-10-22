import { readFile, readdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { expectMigrationSequence } from "./helpers/migrationLineageAssertions.js";

const migrationRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../prisma/migrations");
const migrationPath = resolve(migrationRoot, "0035_platform_capability_lifecycle/migration.sql");
const usageMigrationPath = resolve(migrationRoot, "0036_platform_capability_usage_analytics/migration.sql");
const stagingDeploymentIdentityMigrationPath = resolve(migrationRoot, "0037_staging_approved_deployment_identity/migration.sql");
const cloudRuntimeUsageMigrationPath = resolve(migrationRoot, "0038_platform_capability_cloud_usage_source/migration.sql");
const companionTestBuildUsageMigrationPath = resolve(migrationRoot, "0039_platform_capability_companion_test_build_usage/migration.sql");

describe("0035 platform capability lifecycle migration", () => {
  it("follows the deployment identity authority migration and persists append-only evidence", async () => {
    const entries = await readdir(migrationRoot, { withFileTypes: true });
    const names = entries.filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
    expectMigrationSequence(names, [
      "0034_approved_deployment_identity_authority",
      "0034_cloud_sources_observation_store",
      "0035_platform_capability_lifecycle",
      "0036_platform_capability_usage_analytics",
      "0037_staging_approved_deployment_identity",
      "0038_platform_capability_cloud_usage_source",
      "0039_platform_capability_companion_test_build_usage",
    ]);

    const sql = await readFile(migrationPath, "utf8");
    expect(sql).toContain('CREATE TABLE "PlatformCapability"');
    expect(sql).toContain('CREATE TABLE "PlatformCapabilityRuntimeEvidence"');
    expect(sql).toContain('CREATE TABLE "PlatformCapabilityAuditEvent"');
    expect(sql).toContain('"recordDigest"');
    expect(sql).toContain('("publication"->>\'sourceRevision\')::integer = "revision" - 1');
    expect(sql).toContain("reject_platform_capability_evidence_mutation");
    expect(sql).toContain("reject_platform_capability_audit_mutation");
    expect(sql).toContain('"publicationRevision"');
  });

  it("stores only categorized runtime results and recommendations in an immutable ledger", async () => {
    const sql = await readFile(usageMigrationPath, "utf8");
    expect(sql).toContain('CREATE TABLE "PlatformCapabilityUsageEvent"');
    expect(sql).toContain("'PLANLOOP_MCP_RUNTIME'");
    expect(sql).toContain("'PLANLOOP_DESKTOP_COMPANION_BRIDGE'");
    expect(sql).toContain("'UNMET_DEMAND'");
    expect(sql).toContain("'CLOUD_CAPABILITY_RECOMMENDATION'");
    expect(sql).toContain("PlatformCapabilityUsageEvent_immutable");
    expect(sql).toContain("PlatformCapabilityUsageEvent_no_truncate");
    expect(sql).toContain("reject_platform_capability_usage_event_mutation");
  });

  it("allows only valid Cloud runtime usage outcomes emitted by the server analytics service", async () => {
    const sql = await readFile(cloudRuntimeUsageMigrationPath, "utf8");
    expect(sql).toContain('DROP CONSTRAINT "PlatformCapabilityUsageEvent_type_result_source_check"');
    expect(sql).toContain('ADD CONSTRAINT "PlatformCapabilityUsageEvent_type_result_source_check" CHECK');
    expect(sql).toContain('("source" = \'PLANLOOP_CLOUD_RUNTIME\' AND "runtimeId" = \'planloop-cloud\' AND "eventType" = \'USED\' AND "result" IN (\'SUCCEEDED\', \'FAILED\') AND "actorUserId" IS NOT NULL AND "sessionId" IS NULL AND "requestId" IS NOT NULL)');
    expect(sql).toContain('("source" = \'PLANLOOP_CLOUD_RUNTIME\' AND "runtimeId" = \'planloop-cloud\' AND "eventType" = \'UNMET_DEMAND\' AND "result" = \'DENIED\' AND "actorUserId" IS NOT NULL AND "sessionId" IS NULL AND "requestId" IS NOT NULL)');
  });

  it("allows only mapped Companion TEST_BUILD usage outcomes in a forward migration", async () => {
    const sql = await readFile(companionTestBuildUsageMigrationPath, "utf8");
    expect(sql).toContain('DROP CONSTRAINT "PlatformCapabilityUsageEvent_type_result_source_check"');
    expect(sql).toContain('ADD CONSTRAINT "PlatformCapabilityUsageEvent_type_result_source_check" CHECK');
    expect(sql).toContain('("source" = \'PLANLOOP_DESKTOP_COMPANION_BRIDGE\' AND "capabilityId" = \'TEST_BUILD\' AND "runtimeId" = \'codex-companion\' AND "operationId" = \'runtime.test_build\' AND "eventType" = \'USED\' AND "result" IN (\'SUCCEEDED\', \'FAILED\') AND "sessionId" IS NOT NULL AND "requestId" IS NOT NULL)');
    expect(sql).toContain('"operationId" = \'runtime.source_mutation\'');
    expect(sql).toContain('"source" = \'PLANLOOP_CLOUD_RUNTIME\'');
  });

  it("allows isolated production and Staging deployment identities without widening the canonical service scope", async () => {
    const sql = await readFile(stagingDeploymentIdentityMigrationPath, "utf8");
    expect(sql).toContain('DROP CONSTRAINT "ApprovedDeploymentIdentity_identity_check"');
    expect(sql).toContain('"environmentName" = \'production\' AND "serviceName" = \'planloop-cloud\' AND "branch" = \'main\'');
    expect(sql).toContain('"environmentName" = \'staging\' AND "serviceName" = \'PlanLoop\' AND "branch" = \'codex/planloop-capability-staging-20261022\'');
    expect(sql).toContain('"projectName" = \'PlanLoop-Cloud\'');
  });
});
