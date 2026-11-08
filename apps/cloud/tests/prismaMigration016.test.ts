import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migrationPath = resolve(dirname(fileURLToPath(import.meta.url)), "../prisma/migrations/0016_bootstrap_oidc_callback_transport/migration.sql");
const migrationRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../prisma/migrations");

describe("0016 bootstrap OIDC callback transport migration", () => {
  it("remains ordered after 0015 and defines durable replay guards", async () => {
    const entries = (await import("node:fs/promises")).readdir(migrationRoot, { withFileTypes: true });
    const names = (await entries).filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
    const migrationIndex = names.indexOf("0016_bootstrap_oidc_callback_transport");
    expect(migrationIndex).toBeGreaterThan(0);
    expect(names[migrationIndex - 1]).toBe("0015_platform_authority_bootstrap");
    expect(names[migrationIndex + 1]).toBe("0017_goal_lifecycle_closeout_escrow");
    expect(names.map(entry => Number(entry.slice(0, 4))))
      .toEqual(Array.from({ length: names.length }, (_, index) => index + 1));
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
