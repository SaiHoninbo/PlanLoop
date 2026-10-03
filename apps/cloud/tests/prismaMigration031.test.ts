import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const migration = readFileSync(new URL("../prisma/migrations/0031_candidate_identity_accepted_escrow_authority/migration.sql", import.meta.url), "utf8");
const schema = readFileSync(new URL("../prisma/schema.prisma", import.meta.url), "utf8");

describe("0031 accepted candidate escrow source migration", () => {
  it("separates the V2 reviewed candidate identity from final escrow identity", () => {
    expect(migration).toContain('ADD COLUMN "reviewedCandidateSchemaVersion" INTEGER NOT NULL DEFAULT 1');
    expect(migration).toContain('ADD COLUMN "reviewedCandidateContentDigest" TEXT');
    expect(migration).toContain('ALTER COLUMN "reviewedEscrowDigest" DROP NOT NULL');
    expect(migration).toContain('"reviewedCandidateSchemaVersion" = 2');
    expect(migration).toContain('"reviewedEscrowDigest" IS NULL');
    expect(migration).toContain('"reviewedCandidateContentDigest" ~');
    expect(schema).toMatch(/reviewedCandidateSchemaVersion\s+Int\s+@default\(1\)/);
    expect(schema).toMatch(/reviewedCandidateContentDigest\s+String\?/);
  });

  it("creates a scope-bound immutable Cloud authority that cannot claim external durability", () => {
    expect(migration).toContain('CREATE TABLE "AcceptedCandidateEscrowAuthority"');
    expect(migration).toContain('"AcceptedCandidateEscrowAuthority_pm_acceptance_scope_key" UNIQUE');
    expect(migration).toContain('"AcceptedCandidateEscrowAuthority_job_run_key" UNIQUE');
    expect(migration).toContain('"durableEscrowProven" = FALSE');
    expect(migration).toContain('"AcceptedCandidateEscrowAuthority_pm_acceptance_fk" FOREIGN KEY');
    expect(migration).toContain('CREATE TRIGGER "AcceptedCandidateEscrowAuthority_immutable_guard"');
    expect(migration).toContain('BEFORE UPDATE OR DELETE ON "AcceptedCandidateEscrowAuthority"');
    expect(migration).toContain('CREATE TRIGGER "AcceptedCandidateEscrowAuthority_no_truncate_guard"');
    expect(migration).toContain('BEFORE TRUNCATE ON "AcceptedCandidateEscrowAuthority"');
    expect(schema).toContain("model AcceptedCandidateEscrowAuthority {");
    expect(schema).toMatch(/durableEscrowProven\s+Boolean\s+@default\(false\)/);
  });
});
