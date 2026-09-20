import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migrationPath = resolve(dirname(fileURLToPath(import.meta.url)), "../prisma/migrations/0024_cloud_native_human_auth_email_otp/migration.sql");

describe("0024 native Human Auth challenge migration", () => {
  it("contains exactly the bounded durable aggregate and rate-limit indexes", async () => {
    const sql = await readFile(migrationPath, "utf8");
    expect(sql).toContain('CREATE TABLE "HumanAuthChallenge"');
    for (const field of ["organizationId", "identityBindingId", "emailNormalized", "transactionHash", "otpHash", "codeChallenge", "redirectUri", "clientId", "stateHash", "expiresAt", "attemptCount", "maxAttempts", "consumedAt", "authorizationCodeHash", "authorizationCodeExpiresAt", "authorizationCodeConsumedAt", "createdAt"]) {
      expect(sql).toContain(`"${field}"`);
    }
    expect(sql).toContain('"HumanIdentityBinding_emailNormalized_key"');
    expect(sql).toContain('"HumanAuthChallenge_authorizationCodeHash_key"');
    expect(sql).toContain('"HumanAuthChallenge_emailNormalized_expiresAt_consumedAt_idx"');
    expect(sql).toContain('"HumanAuthChallenge_transactionHash_idx"');
    expect(sql).toContain('"HumanAuthChallenge_authorizationCodeExpiresAt_authorizationCodeConsumedAt_idx"');
    expect(sql).not.toContain('"audience"');
    expect(sql).not.toContain('"subjectHash"');
    expect(sql).not.toContain('"rateSourceKeyHash"');
    expect(sql).not.toContain('"challengeHash"');
    expect(sql).not.toContain('"email"');
    expect(sql).not.toContain('"otp"');
    expect(sql).not.toContain('"bearer"');
    expect(sql).not.toContain('"privateKey"');
    expect(sql).not.toContain('"token"');
  });
});
