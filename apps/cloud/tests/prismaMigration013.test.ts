import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("0013 durable video request ledger migration", () => {
  const sql = readFileSync(resolve(process.cwd(), "prisma/migrations/0013_video_request_ledger/migration.sql"), "utf8");

  it("creates a forward-only authority-scoped ledger with terminal state checks", () => {
    expect(sql).toContain('CREATE TYPE "VideoRequestLedgerStatus"');
    expect(sql).toContain('CREATE TABLE "VideoRequestLedger"');
    expect(sql).toContain('VideoRequestLedger_capability_digest_check');
    expect(sql).toContain('VideoRequestLedger_state_check');
    expect(sql).toContain('VideoRequestLedger_workspace_status_expiry_idx');
    expect(sql).toContain('VideoRequestLedger_repository_scope_fkey');
    expect(sql).toContain('VideoRequestLedger_goal_version_scope_fkey');
    expect(sql.replace(/^--.*$/gm, "")).not.toMatch(/^\s*(DROP|TRUNCATE|DELETE)\s+/im);
  });

  it("does not permit an unbounded or malformed digest/state", () => {
    expect(sql).toContain("'^[0-9a-f]{64}$'");
    expect(sql).toContain('"expiresAt" > "reservedAt"');
    expect(sql).toContain('"status" = \'RESERVED\'');
    expect(sql).toContain('"status" = \'REVOKED\'');
  });
});
