import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const migrationRoot = resolve(fileURLToPath(new URL("../prisma/migrations", import.meta.url)));
const migrationPath = resolve(migrationRoot, "0014_genesis_capability_foundation/migration.sql");
const sql = readFileSync(migrationPath, "utf8");

describe("0014 Genesis capability foundation migration", () => {
  it("is the exactly-one Genesis migration source and remains additive", () => {
    const genesisMigrations = readdirSync(migrationRoot).filter(name => name.toLowerCase().includes("genesis"));
    expect(genesisMigrations).toEqual(["0014_genesis_capability_foundation"]);
    const orderedMigrations = readdirSync(migrationRoot).filter(name => /^\d{4}_/.test(name)).sort();
    expect(orderedMigrations.indexOf("0013_video_request_ledger")).toBeLessThan(orderedMigrations.indexOf("0014_genesis_capability_foundation"));
    expect(orderedMigrations.indexOf("0014_genesis_capability_foundation")).toBeLessThan(orderedMigrations.indexOf("0015_platform_authority_bootstrap"));
    expect(orderedMigrations.filter(name => name.includes("genesis"))).toHaveLength(1);
    expect(sql).toContain('CREATE TABLE "GenesisGuard"');
    expect(sql).toContain('CREATE TABLE "GenesisBootstrap"');
    expect(sql).toContain('CREATE TABLE "GenesisAuditEvent"');
    expect(sql).toContain('GenesisGuard_workspace_repository_key');
    expect(sql).toContain('GenesisBootstrap_workspace_repository_key');
    expect(sql).toContain('"Goal_identity_check"');
    expect(sql).toContain('"Goal_planloopGoalRef_key"');
  });

  it("enforces scoped authority snapshots, digests, and append-only integrity", () => {
    for (const constraint of [
      "GenesisBootstrap_guard_scope_fkey",
      "GenesisBootstrap_session_scope_fkey",
      "GenesisBootstrap_device_scope_fkey",
      "GenesisBootstrap_membership_actor_scope_fkey",
      "GenesisBootstrap_goal_version_snapshot_fkey",
      "GenesisBootstrap_binding_snapshot_fkey",
      "GenesisBootstrap_thread_snapshot_fkey",
      "GenesisBootstrap_attestation_snapshot_fkey",
      "GenesisBootstrap_proof_nonce_fkey",
      "GenesisAuditEvent_genesis_scope_fkey",
      "GenesisAuditEvent_guard_scope_fkey",
    ]) expect(sql).toContain(`CONSTRAINT "${constraint}"`);
    expect(sql).toContain("GenesisBootstrap_digest_check");
    expect(sql).toContain("GenesisBootstrap_time_check");
    expect(sql).toContain("GenesisAuditEvent_digest_check");
    expect(sql).toContain('CREATE TRIGGER "GenesisGuard_immutable"');
    expect(sql).toContain('CREATE TRIGGER "GenesisBootstrap_immutable"');
    expect(sql).toContain('CREATE TRIGGER "GenesisAuditEvent_immutable"');
    expect(sql).toContain("ON DELETE RESTRICT ON UPDATE RESTRICT");
  });

  it("keeps the GenesisBootstrap DDL statement structurally closed", () => {
    expect(sql).toContain(
      'CONSTRAINT "GenesisBootstrap_time_check" CHECK ("deviceRepositoryObservedAt" <= "proofIssuedAt" AND "proofIssuedAt" <= "createdAt" + INTERVAL \'1 second\')\n);\n\nCREATE UNIQUE INDEX "GenesisBootstrap_guard_key"',
    );
  });
});
