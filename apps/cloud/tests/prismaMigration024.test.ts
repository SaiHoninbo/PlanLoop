import { readdir, readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const migrationRoot = new URL("../prisma/migrations/", import.meta.url);
const migrationUrl = new URL("0024_cloud_owned_account_auth/migration.sql", migrationRoot);

describe("PlanLoop Cloud-owned account migration", () => {
  it("is an additive successor to the existing migration lineage", async () => {
    const entries = (await readdir(migrationRoot)).filter((entry) => /^\d+_/u.test(entry)).sort();
    expect(entries.at(-2)).toBe("0023_proposal_decision_persistence");
    expect(entries.at(-1)).toBe("0024_cloud_owned_account_auth");
  });

  it("adds nullable legacy identity plus account, grant, and session tables without destructive SQL", async () => {
    const sql = await readFile(migrationUrl, "utf8");
    expect(sql).toMatch(/ALTER TABLE "User"\s+ALTER COLUMN "subjectHash" DROP NOT NULL/u);
    for (const type of ["PlanLoopAccountStatus", "PlanLoopAuthSessionStatus", "PlanLoopAuthGrantStatus"]) {
      expect(sql).toContain(`CREATE TYPE "${type}"`);
    }
    for (const table of ["PlanLoopAccount", "PlanLoopAccountIdentity", "PlanLoopAuthSession", "PlanLoopAuthGrant"]) {
      expect(sql).toContain(`CREATE TABLE "${table}"`);
    }
    expect(sql).toContain("PlanLoopAccountIdentity_provider_subject_key");
    expect(sql).toContain("PlanLoopAuthSession_account_status_expiry_idx");
    expect(sql).toContain("PlanLoopAuthSession_org_status_expiry_idx");
    expect(sql).toContain("PlanLoopAuthGrant_account_created_idx");
    expect(sql).toContain("PlanLoopAuthGrant_org_created_idx");
    expect(sql).toContain('"identityId" UUID NOT NULL');
    expect(sql).toContain('"issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP');
    expect(sql).toContain('"consumedAt" TIMESTAMP(3)');
    expect(sql).toContain("'ISSUED'");
    expect(sql).toMatch(/FOREIGN KEY \("identityId"\)/u);
    expect(sql).toMatch(/FOREIGN KEY \("userId"\)/u);
    expect(sql).toMatch(/FOREIGN KEY \("accountId"\)/u);
    expect(sql).toMatch(/FOREIGN KEY \("organizationId"\)/u);
    expect(sql).toContain("Raw passwords, OAuth codes, access tokens,");
    expect(sql).toContain("refresh tokens, client secrets");
    expect(sql).toContain("no historical User or");
    expect(sql).not.toMatch(/\b(?:DROP TABLE|TRUNCATE|DELETE FROM|INSERT INTO)\b/iu);
  });

  it("keeps the schema identity boundary explicit", async () => {
    const schema = await readFile(new URL("../prisma/schema.prisma", import.meta.url), "utf8");
    expect(schema).toMatch(/model PlanLoopAccount\s*\{/u);
    expect(schema).toMatch(/model PlanLoopAccountIdentity\s*\{/u);
    expect(schema).toMatch(/model PlanLoopAuthSession\s*\{/u);
    expect(schema).toMatch(/model PlanLoopAuthGrant\s*\{/u);
    expect(schema).toMatch(/subjectHash\s+String\?/u);
    expect(schema).toMatch(/identityId\s+String\s+@db\.Uuid/u);
    expect(schema).toMatch(/issuedAt\s+DateTime/u);
    expect(schema).toMatch(/consumedAt\s+DateTime\?/u);
    expect(schema).not.toMatch(/model (?:Planner|Agent|PlanLoopAuthAuthority)\s*\{/u);
  });
});
