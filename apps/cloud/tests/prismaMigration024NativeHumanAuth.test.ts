import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migrationPath = resolve(dirname(fileURLToPath(import.meta.url)), "../prisma/migrations/0024_cloud_native_human_auth_email_otp/migration.sql");

describe("0024 native Human Auth email OTP migration", () => {
  it("contains the bounded identity binding and email OTP challenge aggregates", async () => {
    const sql = await readFile(migrationPath, "utf8");
    expect(sql).toContain('CREATE TABLE "HumanIdentityBinding"');
    expect(sql).toContain('CREATE TABLE "HumanAuthChallenge"');
    for (const field of ["organizationId", "userId", "emailNormalized", "subjectHashIssuer", "subjectHashSubject", "providerBindingId", "status", "identityBindingId", "transactionHash", "otpHash", "codeChallenge", "redirectUri", "clientId", "stateHash", "expiresAt", "attemptCount", "maxAttempts", "authorizationCodeHash", "authorizationCodeExpiresAt", "authorizationCodeConsumedAt", "createdAt"]) {
      expect(sql).toContain(`"${field}"`);
    }
    expect(sql).toContain('CREATE UNIQUE INDEX "HumanIdentityBinding_emailNormalized_key"');
    expect(sql).toContain('CREATE INDEX "HumanIdentityBinding_organizationId_status_idx"');
    expect(sql).toContain('CREATE INDEX "HumanIdentityBinding_subjectHashIssuer_subjectHashSubject_idx"');
    expect(sql).toContain('CREATE INDEX "HumanIdentityBinding_providerBindingId_idx"');
    expect(sql).toContain('CREATE UNIQUE INDEX "HumanAuthChallenge_authorizationCodeHash_key"');
    expect(sql).toContain('CREATE INDEX "HumanAuthChallenge_emailNormalized_expiresAt_consumedAt_idx"');
    expect(sql).toContain('CREATE INDEX "HumanAuthChallenge_transactionHash_idx"');
    expect(sql).toContain('CREATE INDEX "HumanAuthChallenge_authorizationCodeExpiresAt_authorizationCodeConsumedAt_idx"');
    expect(sql).toContain("HumanIdentityBinding_organizationId_fkey");
    expect(sql).toContain("HumanAuthChallenge_identityBindingId_fkey");
    expect(sql).not.toContain('"audience"');
    expect(sql).not.toContain('"codeChallengeMethod"');
    expect(sql).not.toContain('"rateSourceKeyHash"');
    expect(sql).not.toContain('"challengeHash"');
  });
});
