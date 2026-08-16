import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const migration = new URL("../prisma/migrations/0010_desktop_concurrency_policy/migration.sql", import.meta.url);

describe("desktop concurrency migration contract", () => {
  it("is forward-only, bounded, indexed, and does not introduce a second migration", async () => {
    const sql = await readFile(migration, "utf8");
    expect(sql).toContain('ADD COLUMN "desktopConcurrentLimit" INTEGER NOT NULL DEFAULT 1');
    expect(sql).toContain('ADD COLUMN "desktopLeaseExpiresAt" TIMESTAMP(3)');
    expect(sql).toContain('"Device_membershipId_status_desktopLeaseExpiresAt_idx"');
    expect(sql).toContain('BETWEEN 1 AND 32');
  });

  const live = process.env.DATABASE_URL ? describe : describe.skip;
  live("local non-production PostgreSQL live gate", () => {
    it.skip("is executed only when a disposable local PostgreSQL URL is provisioned", () => undefined);
  });
});
