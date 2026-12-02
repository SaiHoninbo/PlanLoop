import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { expectCanonicalMigrationLineage, LEGACY_CONTROL_SESSION_BINDING_MIGRATION } from "./helpers/canonicalMigrationLineage.js";

const migrationPath = resolve(dirname(fileURLToPath(import.meta.url)), "../prisma/migrations/0016_bootstrap_oidc_callback_transport/migration.sql");
const migrationRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../prisma/migrations");

describe("0016 bootstrap OIDC callback transport migration", () => {
  it("remains ordered after 0015 and defines durable replay guards", async () => {
    const entries = (await import("node:fs/promises")).readdir(migrationRoot, { withFileTypes: true });
    const names = (await entries).filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
    expect(names.slice(0, 17)).toEqual([
      "0001_identity_foundation",
      "0002_identity_runtime_expand",
      "0003_identity_runtime_enforce",
      "0004_control_plane",
      "0005_project_ref_authority_snapshot",
      "0006_membership_device_authority",
      "0007_membership_authority_fk_restrict",
      LEGACY_CONTROL_SESSION_BINDING_MIGRATION,
      "0008_goal_binding_authority",
      "0009_repository_registry_persistence",
      "0010_desktop_concurrency_policy",
      "0011_goal_service_lifecycle",
      "0012_provider_goal_binding_attestation",
      "0013_video_request_ledger",
      "0014_genesis_capability_foundation",
      "0015_platform_authority_bootstrap",
      "0016_bootstrap_oidc_callback_transport",
    ]);
    expectCanonicalMigrationLineage(names);
    const sql = await readFile(migrationPath, "utf8");
    expect(sql).toContain('CREATE TABLE "BootstrapOidcTransaction"');
    expect(sql).toContain('"BootstrapOidcTransaction_attemptId_key"');
    expect(sql).toContain('"BootstrapOidcTransaction_operationId_key"');
    expect(sql).toContain('"operationId" UUID NOT NULL');
    expect(sql).toContain('"BootstrapOidcTransaction_stateHash_key"');
    expect(sql).toContain('"BootstrapOidcTransaction_nonceHash_key"');
    expect(sql).toContain('"nonceHash"');
    expect(sql).toContain("'PENDING'");
    expect(sql).toContain("'CONSUMED'");
    expect(sql).toContain("'EXPIRED'");
    expect(sql).toContain("'REVOKED'");
    expect(sql).toContain('"codeChallenge"');
    expect(sql).toContain("reject_bootstrap_oidc_transaction_mutation");
    expect(sql).not.toContain("codeVerifier");
    expect(sql).not.toContain("operatorKey");
  });
});
