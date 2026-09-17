import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migrationPath = resolve(dirname(fileURLToPath(import.meta.url)), "../prisma/migrations/0025_password_credential/migration.sql");

describe("0025 password credential migration", () => {
  it("is additive, one-to-one, and stores no plaintext credential fields", async () => {
    const sql = await readFile(migrationPath, "utf8");
    expect(sql).toContain('CREATE TABLE "PasswordCredential"');
    for (const field of ["id", "userId", "passwordHash", "failedAttempts", "lockedUntil", "mustChangePassword", "active", "passwordChangedAt", "createdAt", "updatedAt"]) {
      expect(sql).toContain(`"${field}"`);
    }
    expect(sql).toContain('CREATE UNIQUE INDEX "PasswordCredential_userId_key"');
    expect(sql).toContain('CREATE INDEX "PasswordCredential_active_lockedUntil_idx"');
    expect(sql).toContain('REFERENCES "User"("id") ON DELETE RESTRICT');
    expect(sql).not.toContain('"password"');
    expect(sql).not.toContain('"plaintext"');
    expect(sql).not.toContain('DROP ');
    expect(sql).not.toContain('ALTER TABLE "User"');
  });
});
