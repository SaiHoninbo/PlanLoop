import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const migrationRoot = fileURLToPath(new URL("../prisma/migrations", import.meta.url));
const migrationSql = readFileSync(`${migrationRoot}/0015_platform_authority_bootstrap/migration.sql`, "utf8");

describe("0015 platform authority bootstrap migration", () => {
  it("is the sole platform migration in the ordered migration lineage", () => {
    const names = readdirSync(migrationRoot).filter(name => /^\d{4}_/.test(name)).sort();
    expect(names.at(-7)).toBe("0014_genesis_capability_foundation");
    expect(names.at(-6)).toBe("0015_platform_authority_bootstrap");
    expect(names.at(-5)).toBe("0016_bootstrap_oidc_callback_transport");
    expect(names.at(-4)).toBe("0017_goal_lifecycle_closeout_escrow");
    expect(names.at(-3)).toBe("0018_goal_repo_binding_append_only");
    expect(names.at(-2)).toBe("0019_projects_card_persistence");
    expect(names.at(-1)).toBe("0020_goal_git_custody_durable");
    expect(names.filter(name => name.includes("platform_authority_bootstrap"))).toHaveLength(1);
  });

  it("creates a durable singleton guard and immutable audit with no provider request trust", () => {
    expect(migrationSql).toContain('CREATE TABLE "PlatformBootstrapGuard"');
    expect(migrationSql).toContain('CREATE UNIQUE INDEX "PlatformBootstrapGuard_platformKey_key"');
    expect(migrationSql).toContain('CREATE UNIQUE INDEX "PlatformBootstrapGuard_operationId_key"');
    expect(migrationSql).toContain('CONSTRAINT "PlatformBootstrapGuard_status_check" CHECK ("status" = \'CONSUMED\' AND "consumedAt" IS NOT NULL)');
    expect(migrationSql).toContain('CREATE TABLE "PlatformBootstrapAuditEvent"');
    expect(migrationSql).toContain('PlatformBootstrapAuditEvent_guard_fkey');
    expect(migrationSql).toContain('CREATE TRIGGER "PlatformBootstrapGuard_immutable"');
    expect(migrationSql).toContain('CREATE TRIGGER "PlatformBootstrapAuditEvent_immutable"');
    expect(migrationSql).not.toContain("request-supplied");
    expect(migrationSql).not.toContain("DATABASE_URL");
  });
});
