import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const prismaRoot = join(process.cwd(), "prisma");
const migrationsDir = join(prismaRoot, "migrations");
const migrationPath = join(migrationsDir, "0026_native_human_auth_principal", "migration.sql");

describe("0026 native human auth principal migration", () => {
  it("is the next additive migration after password credentials", () => {
    const migrations = readdirSync(migrationsDir).filter(entry => /^\d{4}_/.test(entry)).sort();
    expect(migrations.at(-2)).toBe("0025_password_credential");
    expect(migrations.at(-1)).toBe("0026_native_human_auth_principal");
    expect(migrations.map(entry => Number(entry.slice(0, 4)))).toEqual(Array.from({ length: 26 }, (_, index) => index + 1));
  });

  it("preserves legacy provider bindings and adds explicit native principal constraints", () => {
    const sql = readFileSync(migrationPath, "utf8");
    expect(sql).toContain('CREATE TYPE "HumanAuthAuthorityKind" AS ENUM');
    expect(sql).toContain('CREATE TYPE "HumanAuthChallengePurpose" AS ENUM');
    expect(sql).toContain('ADD COLUMN "authorityKind"');
    expect(sql).toContain('ADD COLUMN "purpose"');
    expect(sql).toContain('ALTER COLUMN "identityBindingId" DROP NOT NULL');
    expect(sql).toContain('ADD COLUMN "nativeUserId" UUID');
    expect(sql).toContain('ADD COLUMN "nativeMembershipId" UUID');
    expect(sql).toContain('CONSTRAINT "HumanAuthChallenge_principal_xor_check" CHECK');
    expect(sql).toContain('"authorityKind" = \'PLANLOOP_NATIVE\'');
    expect(sql).toContain('"authorityKind" = \'EXTERNAL_PROVIDER\'');
    expect(sql).toContain('"HumanAuthChallenge_nativeUserId_fkey"');
    expect(sql).toContain('"HumanAuthChallenge_nativeMembershipId_fkey"');
    expect(sql).not.toMatch(/DROP TABLE|TRUNCATE|DELETE\s+FROM|migrate resolve/i);
    expect(sql).not.toMatch(/INSERT\s+INTO|UPDATE\s+"User"/i);
  });
});
