import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migrationPath = resolve(dirname(fileURLToPath(import.meta.url)), "../prisma/migrations/0024_native_human_auth_challenge/migration.sql");

describe("0024 native Human Auth challenge migration", () => {
  it("contains exactly the bounded durable aggregate and rate-limit indexes", async () => {
    const sql = await readFile(migrationPath, "utf8");
    expect(sql).toContain('CREATE TABLE "HumanAuthChallenge"');
    for (const field of ["organizationId", "stateHash", "clientId", "redirectUri", "audience", "codeChallenge", "codeChallengeMethod", "subjectHash", "rateSourceKeyHash", "challengeHash", "attemptCount", "maxAttempts", "createdAt", "expiresAt", "challengeExpiresAt", "authorizationCodeHash", "authorizationCodeExpiresAt", "consumedAt", "lockedAt", "authorizationCodeConsumedAt", "status"]) {
      expect(sql).toContain(`"${field}"`);
    }
    expect(sql).toContain('"HumanAuthChallenge_stateHash_key"');
    expect(sql).toContain('"HumanAuthChallenge_authorizationCodeHash_key"');
    expect(sql).toContain('"HumanAuthChallenge_org_status_expiry_idx"');
    expect(sql).toContain('"HumanAuthChallenge_org_subject_created_idx"');
    expect(sql).toContain('"HumanAuthChallenge_org_source_created_idx"');
    expect(sql).toContain("SERIALIZABLE");
    expect(sql).not.toContain('"email"');
    expect(sql).not.toContain('"otp"');
    expect(sql).not.toContain('"bearer"');
    expect(sql).not.toContain('"privateKey"');
    expect(sql).not.toContain('"token"');
  });
});
